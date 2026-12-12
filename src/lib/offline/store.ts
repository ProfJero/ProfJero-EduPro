/**
 * Offline learning store.
 * - Saved lessons, courses, their phone-sized images, downloaded practice quizzes, opened daily challenges and
 *   notes live in a per-user Cache Storage bucket that is deleted on sign-out, so shared devices do not leak a
 *   previous learner's material.
 * - Lesson completions made offline are queued per user and replayed when the connection returns.
 *   complete_lesson is idempotent, so retries never create duplicate records.
 * - 3.1: downloads are listed in an index with their size; the phone keeps at most `limits.offline.max_mb`
 *   (50 MB), removing the oldest downloads first.
 */
import type { OutlineLesson, OutlineModule } from '@/features/courses/queries';

const cacheName = (uid: string) => `pje-offline-${uid}`;
const queueKey = (uid: string) => `pje:queue:${uid}`;
const handinKey = (uid: string) => `pje:handins:${uid}`;

export type OfflineBlock = { type: string; content: unknown };
export type OfflineLesson = {
  lessonId: string; courseId: string; courseTitle: string; title: string; savedAt: string;
  blocks: OfflineBlock[];
  /** 3.1 */ keyPoints?: string | null; moduleTitle?: string; summary?: string | null; meta?: OutlineLesson;
};
export type OfflineCourse = { courseId: string; title: string; savedAt: string; outline: OutlineModule[] };
/** One download as the student sees it: a lesson on its own, or a whole course. */
export type DownloadItem = {
  key: string; kind: 'lesson' | 'course'; title: string; courseId: string; courseTitle: string;
  lessonIds: string[]; images: string[]; bytes: number; savedAt: string;
};
type Index = { items: DownloadItem[] };

function hasCaches() {
  return typeof caches !== 'undefined';
}
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
async function open(uid: string) {
  return caches.open(cacheName(uid));
}
async function readJson<T>(uid: string, path: string): Promise<T | null> {
  if (!hasCaches()) return null;
  try {
    const r = await (await open(uid)).match(path);
    return r ? ((await r.json()) as T) : null;
  } catch { return null; }
}
async function writeJson(uid: string, path: string, v: unknown) {
  if (!hasCaches()) throw new Error('Offline storage is not supported in this browser.');
  await (await open(uid)).put(path, json(v));
}
async function del(uid: string, path: string) {
  if (!hasCaches()) return;
  await (await open(uid)).delete(path);
}

// ---------------------------------------------------------------------------
// Lessons (the pre-3.1 "Save for offline" uses these directly)
// ---------------------------------------------------------------------------
export async function saveLessonOffline(uid: string, lesson: OfflineLesson) {
  await writeJson(uid, `/offline/lesson/${lesson.lessonId}`, lesson);
}
export async function getOfflineLesson(uid: string, lessonId: string): Promise<OfflineLesson | null> {
  return readJson<OfflineLesson>(uid, `/offline/lesson/${lessonId}`);
}
export async function getOfflineCourse(uid: string, courseId: string): Promise<OfflineCourse | null> {
  return readJson<OfflineCourse>(uid, `/offline/course/${courseId}`);
}

export async function listOfflineLessons(uid: string): Promise<OfflineLesson[]> {
  if (!hasCaches()) return [];
  const c = await open(uid);
  const keys = await c.keys();
  const out: OfflineLesson[] = [];
  for (const k of keys) {
    if (!new URL(k.url).pathname.startsWith('/offline/lesson/')) continue;
    const r = await c.match(k);
    if (r) out.push((await r.json()) as OfflineLesson);
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function removeOfflineLesson(uid: string, lessonId: string) {
  await del(uid, `/offline/lesson/${lessonId}`);
}

// ---------------------------------------------------------------------------
// 3.1 downloads: index, size cap, images
// ---------------------------------------------------------------------------
export async function readIndex(uid: string): Promise<DownloadItem[]> {
  return (await readJson<Index>(uid, '/offline/index'))?.items ?? [];
}
async function writeIndex(uid: string, items: DownloadItem[]) {
  await writeJson(uid, '/offline/index', { items } satisfies Index);
}
export async function usedBytes(uid: string) {
  return (await readIndex(uid)).reduce((s, i) => s + i.bytes, 0);
}
/** Is this lesson (or course) downloaded? */
export async function downloadedLessonIds(uid: string): Promise<Set<string>> {
  return new Set((await readIndex(uid)).flatMap((i) => i.lessonIds));
}

/** Deletes one download, keeping lessons and images another download still uses. */
export async function removeDownload(uid: string, key: string) {
  const items = await readIndex(uid);
  const gone = items.find((i) => i.key === key);
  if (!gone) return;
  const rest = items.filter((i) => i.key !== key);
  const keepLessons = new Set(rest.flatMap((i) => i.lessonIds));
  const keepImages = new Set(rest.flatMap((i) => i.images));
  const c = await open(uid);
  for (const id of gone.lessonIds) if (!keepLessons.has(id)) await c.delete(`/offline/lesson/${id}`);
  for (const url of gone.images) if (!keepImages.has(url)) await c.delete(url);
  if (gone.kind === 'course' && !rest.some((i) => i.kind === 'course' && i.courseId === gone.courseId)) await c.delete(`/offline/course/${gone.courseId}`);
  await writeIndex(uid, rest);
}

export async function removeAllDownloads(uid: string) {
  for (const i of await readIndex(uid)) await removeDownload(uid, i.key);
}

/**
 * Makes room for `bytes` under the cap, removing the oldest downloads first (never `keepKey`).
 * Returns the titles that were removed. Throws if the download alone is bigger than the cap.
 */
export async function makeRoom(uid: string, bytes: number, capBytes: number, keepKey?: string): Promise<string[]> {
  if (bytes > capBytes) throw new Error(`This download is ${fmtMb(bytes)}, more than the ${fmtMb(capBytes)} this phone can keep. Download single lessons instead.`);
  const items = (await readIndex(uid)).filter((i) => i.key !== keepKey).sort((a, b) => a.savedAt.localeCompare(b.savedAt));
  let used = items.reduce((s, i) => s + i.bytes, 0);
  const removed: string[] = [];
  for (const i of items) {
    if (used + bytes <= capBytes) break;
    await removeDownload(uid, i.key);
    used -= i.bytes;
    removed.push(i.title);
  }
  return removed;
}

export async function addDownload(uid: string, item: DownloadItem) {
  const items = (await readIndex(uid)).filter((i) => i.key !== item.key);
  await writeIndex(uid, [...items, item]);
}
export async function saveCourseOutline(uid: string, course: OfflineCourse) {
  await writeJson(uid, `/offline/course/${course.courseId}`, course);
}
export async function putImage(uid: string, url: string, res: Response) {
  await (await open(uid)).put(url, res);
}

export function fmtMb(bytes: number) {
  if (bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb < 0.1 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

// ---------------------------------------------------------------------------
// 3.1 small copies: practice attempts, daily challenges, notes (not counted in the cap: a few KB each)
// ---------------------------------------------------------------------------
export const offlineCopy = {
  get: <T,>(uid: string, kind: 'attempt' | 'assessment' | 'challenge' | 'note' | 'notes', id: string) => readJson<T>(uid, `/offline/${kind}/${id}`),
  put: (uid: string, kind: 'attempt' | 'assessment' | 'challenge' | 'note' | 'notes', id: string, v: unknown) => writeJson(uid, `/offline/${kind}/${id}`, v).catch(() => undefined),
  remove: (uid: string, kind: 'attempt' | 'assessment' | 'challenge' | 'note' | 'notes', id: string) => del(uid, `/offline/${kind}/${id}`).catch(() => undefined),
};

/** Practice quizzes downloaded to answer offline (attempt started online; questions only, never answers). */
export type OfflineQuiz = { assessmentId: string; attemptId: string; title: string; savedAt: string };
export async function listOfflineQuizzes(uid: string) {
  return (await offlineCopy.get<OfflineQuiz[]>(uid, 'assessment', 'list')) ?? [];
}
export async function setOfflineQuiz(uid: string, q: OfflineQuiz | { assessmentId: string; remove: true }) {
  const list = (await listOfflineQuizzes(uid)).filter((x) => x.assessmentId !== q.assessmentId);
  await offlineCopy.put(uid, 'assessment', 'list', 'remove' in q ? list : [...list, q]);
}

/** Hand-ins made offline (practice quizzes and daily challenges), sent when back online. */
export type QueuedHandIn = { kind: 'attempt'; id: string; title: string; at: number } | { kind: 'challenge'; id: string; title: string; at: number; answers: Record<string, unknown> };
export function readHandIns(uid: string): QueuedHandIn[] {
  try { return JSON.parse(localStorage.getItem(handinKey(uid)) ?? '[]') as QueuedHandIn[]; } catch { return []; }
}
export function queueHandIn(uid: string, h: QueuedHandIn) {
  const list = readHandIns(uid).filter((x) => !(x.kind === h.kind && x.id === h.id));
  try { localStorage.setItem(handinKey(uid), JSON.stringify([...list, h])); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event('pje-handins'));
}
export function removeHandIn(uid: string, kind: QueuedHandIn['kind'], id: string) {
  try { localStorage.setItem(handinKey(uid), JSON.stringify(readHandIns(uid).filter((x) => !(x.kind === kind && x.id === id)))); } catch { /* ignore */ }
  window.dispatchEvent(new Event('pje-handins'));
}

// ---------------------------------------------------------------------------
// Lesson completions
// ---------------------------------------------------------------------------
export function queueCompletion(uid: string, lessonId: string) {
  const q = readQueue(uid);
  if (!q.includes(lessonId)) q.push(lessonId);
  localStorage.setItem(queueKey(uid), JSON.stringify(q));
}
export function readQueue(uid: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(queueKey(uid)) ?? '[]') as string[];
  } catch {
    return [];
  }
}
export function dequeue(uid: string, lessonId: string) {
  localStorage.setItem(queueKey(uid), JSON.stringify(readQueue(uid).filter((x) => x !== lessonId)));
}

export async function clearOfflineDataForUser(uid: string) {
  try {
    if (hasCaches()) await caches.delete(cacheName(uid));
    localStorage.removeItem(queueKey(uid));
    localStorage.removeItem(handinKey(uid));
  } catch {
    /* ignore */
  }
}
