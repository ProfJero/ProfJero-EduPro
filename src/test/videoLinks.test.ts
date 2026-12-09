import { describe, expect, it } from 'vitest';
import { formatTime, parseTime, parseVideoLink, videoOf, youtubePlayerUrl, drivePlayerUrl } from '@/lib/videoLinks';
import { blockSchemas } from '@/features/lessons/blocks';

const ID = 'dQw4w9WgXcQ';
const DRIVE = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';

describe('parseVideoLink · YouTube', () => {
  const cases: [string, number | undefined][] = [
    [`https://www.youtube.com/watch?v=${ID}`, undefined],
    [`https://youtube.com/watch?v=${ID}&t=90`, 90],
    [`https://m.youtube.com/watch?v=${ID}&t=1m30s`, 90],
    [`https://youtu.be/${ID}`, undefined],
    [`https://youtu.be/${ID}?si=abc123&t=75`, 75],
    [`youtu.be/${ID}`, undefined],
    [`https://www.youtube.com/shorts/${ID}`, undefined],
    [`https://www.youtube.com/live/${ID}?feature=share`, undefined],
    [`https://www.youtube.com/embed/${ID}?start=30`, 30],
    [`https://www.youtube-nocookie.com/embed/${ID}`, undefined],
    [`https://www.youtube.com/watch?v=${ID}&list=PL123&index=2`, undefined],
    [`https://music.youtube.com/watch?v=${ID}`, undefined],
    [`https://www.youtube.com/watch?v=${ID}#t=2m`, 120],
  ];
  for (const [link, start] of cases) {
    it(link, () => {
      const r = parseVideoLink(link);
      expect(r).toEqual({ ok: true, video: start ? { source: 'youtube', id: ID, start } : { source: 'youtube', id: ID } });
    });
  }
  it('rejects channels, playlists and links without a video', () => {
    expect(parseVideoLink('https://www.youtube.com/@SomeTeacher').ok).toBe(false);
    expect(parseVideoLink('https://www.youtube.com/playlist?list=PL123').ok).toBe(false);
    expect(parseVideoLink('https://www.youtube.com/watch?v=short').ok).toBe(false);
    expect(parseVideoLink('https://youtu.be/').ok).toBe(false);
  });
});

describe('parseVideoLink · Google Drive', () => {
  it.each([
    `https://drive.google.com/file/d/${DRIVE}/view?usp=sharing`,
    `https://drive.google.com/file/d/${DRIVE}/view?usp=drive_link`,
    `https://drive.google.com/file/d/${DRIVE}/preview`,
    `https://drive.google.com/file/u/0/d/${DRIVE}/view`,
    `https://drive.google.com/open?id=${DRIVE}`,
    `https://drive.google.com/uc?id=${DRIVE}&export=download`,
  ])('%s', (link) => {
    expect(parseVideoLink(link)).toEqual({ ok: true, video: { source: 'drive', id: DRIVE } });
  });
  it('rejects folders and Docs', () => {
    const f = parseVideoLink(`https://drive.google.com/drive/folders/${DRIVE}?usp=sharing`);
    expect(f.ok).toBe(false);
    if (!f.ok) expect(f.error).toMatch(/folder/);
    expect(parseVideoLink(`https://docs.google.com/document/d/${DRIVE}/edit`).ok).toBe(false);
  });
});

describe('parseVideoLink · Vimeo and others', () => {
  it('keeps Vimeo links', () => {
    expect(parseVideoLink('https://vimeo.com/76979871')).toEqual({ ok: true, video: { source: 'vimeo', vimeoId: '76979871', url: 'https://vimeo.com/76979871' } });
    expect(parseVideoLink('https://player.vimeo.com/video/76979871')).toMatchObject({ ok: true, video: { vimeoId: '76979871' } });
  });
  it('refuses other sites and video files', () => {
    expect(parseVideoLink('https://example.com/video.mp4').ok).toBe(false);
    expect(parseVideoLink('not a link').ok).toBe(false);
    expect(parseVideoLink('javascript:alert(1)').ok).toBe(false);
  });
});

describe('times', () => {
  it('reads and writes times', () => {
    expect(parseTime('1:30')).toBe(90);
    expect(parseTime('1:02:03')).toBe(3723);
    expect(parseTime('90')).toBe(90);
    expect(parseTime('2m5s')).toBe(125);
    expect(parseTime('1:75')).toBeNull();
    expect(parseTime('abc')).toBeNull();
    expect(parseTime('999999')).toBeNull();
    expect(formatTime(90)).toBe('1:30');
    expect(formatTime(3723)).toBe('1:02:03');
  });
});

describe('players and stored blocks', () => {
  it('builds privacy-friendly player URLs', () => {
    const u = new URL(youtubePlayerUrl(ID, 90, 200));
    expect(u.hostname).toBe('www.youtube-nocookie.com');
    expect(u.searchParams.get('start')).toBe('90');
    expect(u.searchParams.get('end')).toBe('200');
    expect(u.searchParams.get('rel')).toBe('0');
    expect(drivePlayerUrl(DRIVE)).toBe(`https://drive.google.com/file/d/${DRIVE}/preview`);
  });
  it('reads blocks saved before 1.3 and uploaded files', () => {
    expect(videoOf({ url: `https://www.youtube.com/watch?v=${ID}` })).toEqual({ source: 'youtube', id: ID });
    expect(videoOf({ url: 'https://res.cloudinary.com/x/video/upload/v1/profjero-edu/courses/a/b.mp4' })).toMatchObject({ source: 'file' });
    expect(videoOf({ source: 'drive', id: DRIVE })).toEqual({ source: 'drive', id: DRIVE });
    expect(videoOf({})).toBeNull();
  });
  it('block schema checks start and stop', () => {
    expect(blockSchemas.video.safeParse({ source: 'youtube', id: ID, start: 30, end: 90 }).success).toBe(true);
    expect(blockSchemas.video.safeParse({ source: 'youtube', id: ID, start: 90, end: 30 }).success).toBe(false);
  });
});
