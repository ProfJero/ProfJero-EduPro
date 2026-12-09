// 1.3 Video lessons (features.video_lessons): a video block stores only a YouTube or Google Drive ID (plus YouTube
// start/stop seconds) or a Vimeo link. While the switch is on, no new video file can be linked, but videos uploaded
// before keep working (so re-saving an old lesson does not fail). Only the course's teachers write blocks; enrolled
// learners read them; nobody but an admin changes the switch.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const DB_URL = process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
const denied = (r, m) => assert.ok(r.error, m ?? 'expected an error');
const ok = (r, m) => { assert.ifError(r.error, m); return r.data; };

const LEARNER = '00000000-0000-4000-a000-000000000003';
const TEACHER = '00000000-0000-4000-a000-000000000002';
const C = '00000000-0000-4000-cd00-000000000101';
const M = '00000000-0000-4000-cd00-000000000121';
const L = '00000000-0000-4000-cd00-000000000111';
const YT = 'dQw4w9WgXcQ';
const DRIVE = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const OLD_UPLOAD = 'https://res.cloudinary.com/demo/video/upload/v1700000000/profjero-edu/courses/x/demo.mp4';
let db, admin, teacher, learner, learner2, pos = 0;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.courses (id, slug, title, visibility, enrolment_method, status, owner_id, published_at)
                  values ($1, 'video-links-course', 'Video course', 'public', 'invite', 'published', $2, now())`, [C, TEACHER]);
  await db.query(`insert into public.course_modules (id, course_id, title, status) values ($1, $2, 'Topic 1', 'published')`, [M, C]);
  await db.query(`insert into public.lessons (id, course_id, module_id, title, status) values ($1, $2, $3, 'Watch this', 'published')`, [L, C, M]);
  await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, $2) on conflict (course_id, user_id) do update set status = 'active'`, [C, LEARNER]);
  [admin, teacher, learner, learner2] = await Promise.all(['owner@profjero.test', 'teacher@profjero.test', 'learner@profjero.test', 'learner2@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.video_lessons'`);
  await db.end();
});
const setSwitch = async (on) => ok(await admin.from('platform_settings').update({ value: on }).eq('key', 'features.video_lessons'));
const block = (client, content) => client.from('lesson_blocks').insert({ lesson_id: L, type: 'video', position: ++pos, content }).select('content').single();

test('the switch is off by default and only an admin can change it', async () => {
  const { rows } = await db.query(`select value from public.platform_settings where key = 'features.video_lessons'`);
  assert.equal(rows[0].value, false);
  await teacher.from('platform_settings').update({ value: true }).eq('key', 'features.video_lessons');
  await learner.from('platform_settings').update({ value: true }).eq('key', 'features.video_lessons');
  const again = await db.query(`select value from public.platform_settings where key = 'features.video_lessons'`);
  assert.equal(again.rows[0].value, false, 'teacher and learner cannot switch it on');
});

test('switch off: lessons work as before (uploaded files and links), but IDs are still checked', async () => {
  ok(await block(teacher, { url: 'https://example.com/clip.mp4', caption: 'old style' }));
  denied(await block(teacher, { source: 'youtube', id: 'not-an-id' }));
});

test('switch on: YouTube stores the ID and start/stop; the link is dropped', async () => {
  await setSwitch(true);
  const b = ok(await block(teacher, { source: 'youtube', id: YT, start: 90, end: 200, url: `https://youtu.be/${YT}`, caption: 'Clip' }));
  assert.deepEqual(b.content, { source: 'youtube', id: YT, start: 90, end: 200, caption: 'Clip' });
  denied(await block(teacher, { source: 'youtube', id: YT, start: 200, end: 90 }), 'stop before start');
  denied(await block(teacher, { source: 'youtube', id: YT, start: -1 }), 'negative start');
  denied(await block(teacher, { source: 'youtube', id: YT, end: 90000 }), 'over 24 hours');
  denied(await block(teacher, { source: 'youtube', id: YT, start: '1:30' }), 'start must be seconds');
});

test('switch on: Google Drive stores only the file ID (no start/stop)', async () => {
  const b = ok(await block(teacher, { source: 'drive', id: DRIVE, start: 10, url: 'https://drive.google.com/x' }));
  assert.deepEqual(b.content, { source: 'drive', id: DRIVE });
  denied(await block(teacher, { source: 'drive', id: 'short' }));
  denied(await block(teacher, { source: 'tiktok', id: DRIVE }), 'unknown source');
});

test('switch on: Vimeo links and videos uploaded before still save; new video files do not', async () => {
  ok(await block(teacher, { source: 'vimeo', url: 'https://vimeo.com/76979871' }));
  ok(await block(teacher, { url: OLD_UPLOAD }), 'an existing upload can be re-saved');
  denied(await block(teacher, { url: 'https://example.com/clip.mp4' }), 'a video file from elsewhere');
  denied(await block(teacher, { url: 'https://res.cloudinary.com/other/video/upload/v1/clip.mp4' }), 'not our uploads');
});

test('re-saving a whole lesson keeps the old uploaded video', async () => {
  ok(await teacher.rpc('save_lesson_content', {
    p_lesson: L, p_title: 'Watch this', p_summary: null,
    p_blocks: [{ type: 'video', content: { url: OLD_UPLOAD } }, { type: 'video', content: { source: 'youtube', id: YT, start: 30 } }],
  }));
  const { rows } = await db.query(`select content from public.lesson_blocks where lesson_id = $1 order by position`, [L]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].content.url, OLD_UPLOAD);
  assert.equal(rows[1].content.id, YT);
});

test('only the course teacher writes video blocks; enrolled learners read them, others do not', async () => {
  denied(await block(learner, { source: 'youtube', id: YT }), 'learner cannot add blocks');
  const seen = ok(await learner.from('lesson_blocks').select('content').eq('lesson_id', L).eq('type', 'video'));
  assert.equal(seen.length, 2, 'enrolled learner sees the videos');
  const other = await learner2.from('lesson_blocks').select('content').eq('lesson_id', L);
  assert.equal((other.data ?? []).length, 0, 'a learner not in the course sees none');
  const asAdmin = ok(await admin.from('lesson_blocks').select('content').eq('lesson_id', L));
  assert.equal(asAdmin.length, 2, 'admin sees them');
});
