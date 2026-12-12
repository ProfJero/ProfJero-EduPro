/**
 * 3.1 Offline mode: downloading lessons and courses to the phone.
 * Text and Key points are saved as they are; images are saved as one phone-sized Cloudinary version
 * (about 800 px wide, automatic quality and format). Videos, embeds and audio stay online.
 */
import { supabase, unwrap } from '@/lib/supabase';
import { offlineImageUrl, isOfflineCapable } from '@/lib/media';
import { usePublicSettings } from '@/features/administration/settings';
import type { OutlineModule } from '@/features/courses/queries';
import { addDownload, makeRoom, putImage, saveCourseOutline, saveLessonOffline, type DownloadItem, type OfflineBlock, type OfflineLesson } from './store';
import { warmOfflinePages } from './warmPages';

/** What an <img> asks for, so Cloudinary's automatic format picks the same small format (WebP/AVIF). */
const IMG_ACCEPT = 'image/avif,image/webp,image/apng,image/*;q=0.8';
/** Used when Cloudinary doesn't say how big an image is. */
const GUESS_IMAGE_BYTES = 120 * 1024;

export type PreparedDownload = {
  item: Omit<DownloadItem, 'bytes' | 'savedAt'>;
  lessons: OfflineLesson[];
  outline?: OutlineModule[];
  textBytes: number;
  imageBytes: number;
};

export function useOfflineLimit() {
  const { data } = usePublicSettings();
  const v = (data?.['limits.offline'] ?? {}) as { enabled?: boolean; max_mb?: number };
  return { enabled: v.enabled !== false, maxMb: Number(v.max_mb) > 0 ? Number(v.max_mb) : 50 };
}

export function imagesOf(blocks: OfflineBlock[]) {
  return [...new Set(blocks.filter((b) => b.type === 'image').map((b) => String((b.content as { url?: unknown })?.url ?? '')).filter(isOfflineCapable).map(offlineImageUrl))];
}

/** Asks Cloudinary for each image's size (HEAD, a few at a time). Unknown sizes count as a typical image. */
export async function estimateImages(urls: string[]): Promise<number> {
  let total = 0; let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const url = urls[next++];
      try {
        const r = await fetch(url, { method: 'HEAD', headers: { accept: IMG_ACCEPT }, credentials: 'omit' });
        const n = Number(r.headers.get('content-length'));
        total += r.ok && n > 0 ? n : GUESS_IMAGE_BYTES;
      } catch { total += GUESS_IMAGE_BYTES; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, urls.length) }, worker));
  return total;
}

const textSize = (v: unknown) => new Blob([JSON.stringify(v)]).size;

/** One lesson the student already has open (no extra request for the text). */
export async function prepareLesson(lesson: OfflineLesson): Promise<PreparedDownload> {
  const images = imagesOf(lesson.blocks);
  return {
    item: { key: `lesson:${lesson.lessonId}`, kind: 'lesson', title: lesson.title, courseId: lesson.courseId, courseTitle: lesson.courseTitle, lessonIds: [lesson.lessonId], images },
    lessons: [lesson], textBytes: textSize(lesson), imageBytes: await estimateImages(images),
  };
}

type LessonRow = { id: string; title: string; summary: string | null; module_id: string; lesson_key_points: { body: string } | { body: string }[] | null; lesson_blocks: { type: string; content: unknown; position: number }[] };

/** A whole course: every published lesson's text and Key points in one request. */
export async function prepareCourse(courseId: string, courseTitle: string, outline: OutlineModule[]): Promise<PreparedDownload> {
  const published = outline.filter((m) => m.status === 'published').map((m) => ({ ...m, lessons: m.lessons.filter((l) => l.status === 'published') }));
  const ids = published.flatMap((m) => m.lessons.map((l) => l.id));
  const rows = ids.length ? unwrap(await supabase.from('lessons').select('id, title, summary, module_id, lesson_key_points(body), lesson_blocks(type, content, position)')
    .in('id', ids).order('position', { referencedTable: 'lesson_blocks' })) as unknown as LessonRow[] : [];
  const modTitle = new Map(published.map((m) => [m.id, m.title]));
  const now = new Date().toISOString();
  const lessons: OfflineLesson[] = rows.map((r) => {
    const kp = Array.isArray(r.lesson_key_points) ? r.lesson_key_points[0] : r.lesson_key_points;
    const meta = published.flatMap((m) => m.lessons).find((l) => l.id === r.id);
    return { lessonId: r.id, courseId, courseTitle, title: r.title, summary: r.summary, moduleTitle: modTitle.get(r.module_id), savedAt: now, meta,
      blocks: (r.lesson_blocks ?? []).map((b) => ({ type: b.type, content: b.content })), keyPoints: kp?.body ?? null };
  });
  const images = [...new Set(lessons.flatMap((l) => imagesOf(l.blocks)))];
  return {
    item: { key: `course:${courseId}`, kind: 'course', title: courseTitle, courseId, courseTitle, lessonIds: lessons.map((l) => l.lessonId), images },
    lessons, outline: published, textBytes: textSize(lessons) + textSize(published), imageBytes: await estimateImages(images),
  };
}

/** Saves a prepared download, making room under the cap first. Returns the titles of older downloads removed. */
export async function saveDownload(uid: string, p: PreparedDownload, capBytes: number, onProgress?: (done: number, total: number) => void) {
  const removed = await makeRoom(uid, p.textBytes + p.imageBytes, capBytes, p.item.key);
  let imageBytes = 0; let done = 0;
  for (const url of p.item.images) {
    try {
      const r = await fetch(url, { headers: { accept: IMG_ACCEPT }, credentials: 'omit' });
      if (r.ok) {
        const blob = await r.blob();
        imageBytes += blob.size;
        await putImage(uid, url, new Response(blob, { headers: { 'content-type': r.headers.get('content-type') ?? blob.type } }));
      }
    } catch { /* that picture shows "needs the internet" offline */ }
    onProgress?.(++done, p.item.images.length);
  }
  for (const l of p.lessons) await saveLessonOffline(uid, l);
  if (p.outline) await saveCourseOutline(uid, { courseId: p.item.courseId, title: p.item.courseTitle, savedAt: new Date().toISOString(), outline: p.outline });
  await addDownload(uid, { ...p.item, bytes: p.textBytes + imageBytes, savedAt: new Date().toISOString() });
  warmOfflinePages();
  return removed;
}
