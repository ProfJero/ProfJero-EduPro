/**
 * Phase 1.3 · reads a video link a teacher pastes and keeps only what we need:
 * a YouTube video ID (+ optional start/stop seconds), a Google Drive file ID, or a Vimeo URL.
 * Nothing is fetched here; the player loads only when the student taps.
 */
export type VideoSource = 'youtube' | 'drive' | 'vimeo' | 'file';

export interface VideoContent {
  source?: VideoSource;
  id?: string;
  start?: number;
  end?: number;
  url?: string;
  caption?: string;
  transcript?: string;
}

export type ParsedVideo =
  | { source: 'youtube'; id: string; start?: number }
  | { source: 'drive'; id: string }
  | { source: 'vimeo'; url: string; vimeoId: string };

export type ParseResult = { ok: true; video: ParsedVideo } | { ok: false; error: string };

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const DRIVE_ID = /^[A-Za-z0-9_-]{20,100}$/;
export const MAX_SECONDS = 86400;

/** "90", "1:30", "1:02:03", "1m30s", "90s", "1h2m3s" → seconds; null when unreadable. */
export function parseTime(raw: string | null | undefined): number | null {
  const t = (raw ?? '').trim().toLowerCase();
  if (!t) return null;
  let n: number;
  if (/^\d+$/.test(t)) n = Number(t);
  else if (/^\d+(:\d{1,2}){1,2}$/.test(t)) {
    const parts = t.split(':').map(Number);
    if (parts.slice(1).some((p) => p > 59)) return null;
    n = parts.reduce((acc, p) => acc * 60 + p, 0);
  } else {
    const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(t);
    if (!m || (!m[1] && !m[2] && !m[3])) return null;
    n = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  }
  return Number.isFinite(n) && n <= MAX_SECONDS ? n : null;
}

/** 90 → "1:30", 3723 → "1:02:03". */
export function formatTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (x: number) => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function toUrl(raw: string): URL | null {
  let t = raw.trim();
  if (!t) return null;
  if (!/^[a-z]+:\/\//i.test(t)) t = `https://${t}`;
  try {
    const u = new URL(t);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

function youtube(u: URL): ParseResult | null {
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id: string | undefined;
  if (host === 'youtu.be') id = u.pathname.split('/')[1];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const seg = u.pathname.split('/').filter(Boolean);
    if (seg[0] === 'watch') id = u.searchParams.get('v') ?? undefined;
    else if (['embed', 'shorts', 'live', 'v', 'e'].includes(seg[0])) id = seg[1];
    else if (seg[0] === 'playlist' || u.searchParams.get('list')) {
      if (!u.searchParams.get('v')) return { ok: false, error: 'That is a YouTube playlist. Open one video and copy its link.' };
      id = u.searchParams.get('v') ?? undefined;
    } else if (seg[0]?.startsWith('@') || seg[0] === 'channel' || seg[0] === 'c' || seg[0] === 'user') {
      return { ok: false, error: 'That is a YouTube channel link. Open one video and copy its link.' };
    }
  } else return null;
  if (!id || !YT_ID.test(id)) return { ok: false, error: 'That YouTube link has no video in it. Open the video and copy its link (Share → Copy).' };
  const tRaw = u.searchParams.get('t') ?? u.searchParams.get('start') ?? (u.hash.startsWith('#t=') ? u.hash.slice(3) : null);
  const start = parseTime(tRaw);
  return { ok: true, video: start ? { source: 'youtube', id, start } : { source: 'youtube', id } };
}

function drive(u: URL): ParseResult | null {
  if (u.hostname !== 'drive.google.com' && u.hostname !== 'docs.google.com') return null;
  const seg = u.pathname.split('/').filter(Boolean);
  if (seg.includes('folders') || seg.includes('drive')) {
    return { ok: false, error: 'That is a Google Drive folder. Open the video file itself and copy its link.' };
  }
  if (u.hostname === 'docs.google.com' && !seg.includes('file')) return null;
  let id: string | undefined;
  const f = seg.indexOf('d');
  if (seg.includes('file') && f >= 0) id = seg[f + 1];
  else if (seg[0] === 'open' || seg[0] === 'uc') id = u.searchParams.get('id') ?? undefined;
  if (!id || !DRIVE_ID.test(id)) return { ok: false, error: 'That Google Drive link has no file in it. In Drive, use Share → Copy link on the video.' };
  return { ok: true, video: { source: 'drive', id } };
}

function vimeo(u: URL): ParseResult | null {
  const host = u.hostname.replace(/^www\./, '');
  if (host !== 'vimeo.com' && host !== 'player.vimeo.com') return null;
  const id = u.pathname.split('/').filter(Boolean).find((s) => /^\d+$/.test(s));
  if (!id) return { ok: false, error: 'That Vimeo link has no video in it.' };
  return { ok: true, video: { source: 'vimeo', vimeoId: id, url: `https://vimeo.com/${id}` } };
}

export function parseVideoLink(raw: string): ParseResult {
  const u = toUrl(raw);
  if (!u) return { ok: false, error: 'Paste a full link, starting with https://' };
  return (
    youtube(u) ??
    drive(u) ??
    vimeo(u) ?? { ok: false, error: 'Use a YouTube, Google Drive or Vimeo link.' }
  );
}

/** Works out the source of a stored block, including blocks saved before 1.3 (url only). */
export function videoOf(c: VideoContent): ParsedVideo | { source: 'file'; url: string } | null {
  if (c.source === 'youtube' && c.id && YT_ID.test(c.id)) return { source: 'youtube', id: c.id, start: c.start };
  if (c.source === 'drive' && c.id && DRIVE_ID.test(c.id)) return { source: 'drive', id: c.id };
  if (!c.url) return null;
  const p = parseVideoLink(c.url);
  if (p.ok) return p.video;
  return /^https:\/\//.test(c.url) ? { source: 'file', url: c.url } : null;
}

export const youtubeThumb = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

export function youtubePlayerUrl(id: string, start?: number, end?: number): string {
  const q = new URLSearchParams({ autoplay: '1', rel: '0', modestbranding: '1', playsinline: '1' });
  if (start) q.set('start', String(start));
  if (end) q.set('end', String(end));
  return `https://www.youtube-nocookie.com/embed/${id}?${q.toString()}`;
}

export const drivePlayerUrl = (id: string) => `https://drive.google.com/file/d/${id}/preview`;
export const vimeoPlayerUrl = (id: string) => `https://player.vimeo.com/video/${id}?autoplay=1&dnt=1`;

export const HELP_YOUTUBE = "Upload to YouTube as Unlisted — it won't appear in search or on your channel; only people with the link can watch";
export const HELP_DRIVE = "In Google Drive, set sharing to 'Anyone with the link — Viewer'.";
