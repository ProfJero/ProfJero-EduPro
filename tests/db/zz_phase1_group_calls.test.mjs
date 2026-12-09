// 1.4 Group calls (features.group_calls): only leaders, the course/class teacher and admins start a call; any member
// joins a running one; people outside the group never see the room link. Starting posts one chat message (at most
// once per 15 minutes). The room name lives in the private schema, not in public group data.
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

const TEACHER = '00000000-0000-4000-a000-000000000002';
const LEADER = '00000000-0000-4000-a000-000000000003'; // learner@
const MEMBER = '00000000-0000-4000-a000-000000000004'; // learner2@
const C = '00000000-0000-4000-ce00-000000000101';
const G = '00000000-0000-4000-ce00-000000000301';
let db, admin, teacher, leader, member, outsider;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.courses (id, slug, title, visibility, enrolment_method, status, owner_id, published_at)
                  values ($1, 'group-calls-course', 'Group calls course', 'public', 'invite', 'published', $2, now())`, [C, TEACHER]);
  for (const u of [LEADER, MEMBER]) {
    await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, $2) on conflict (course_id, user_id) do update set status = 'active'`, [C, u]);
  }
  await db.query(`insert into public.study_groups (id, course_id, name, created_by) values ($1, $2, 'Call group', $3)`, [G, C, TEACHER]);
  await db.query(`insert into public.study_group_members (group_id, user_id, role) values ($1, $2, 'leader'), ($1, $3, 'member') on conflict do nothing`, [G, LEADER, MEMBER]);
  [admin, teacher, leader, member, outsider] = await Promise.all(['owner@profjero.test', 'teacher@profjero.test', 'learner@profjero.test', 'learner2@profjero.test', 'student@profjero.test'].map(as));
});
after(async () => {
  await db.query(`update public.platform_settings set value = 'false' where key = 'features.group_calls'`);
  await db.end();
});
const setSwitch = async (on) => ok(await admin.from('platform_settings').update({ value: on }).eq('key', 'features.group_calls'));
const callPosts = async () => (await db.query(`select count(*)::int n from public.classroom_messages where room_type = 'group' and room_id = $1 and body like '📞%'`, [G])).rows[0].n;

test('switched off: nobody can start or join', async () => {
  denied(await leader.rpc('start_group_call', { p_group: G }));
  denied(await member.rpc('group_call', { p_group: G }));
});

test('a member cannot start a call, and sees no link while none is running', async () => {
  await setSwitch(true);
  denied(await member.rpc('start_group_call', { p_group: G }), 'members only join');
  const s = ok(await member.rpc('group_call', { p_group: G }));
  assert.equal(s.running, false); assert.equal(s.room_url, null); assert.equal(s.can_start, false);
});

test('a leader starts a call: one chat post, a hard-to-guess meet.jit.si room, members can join', async () => {
  const s = ok(await leader.rpc('start_group_call', { p_group: G }));
  assert.equal(s.running, true);
  assert.match(s.room_url, /^https:\/\/meet\.jit\.si\/ProfJeroEdu-Group-[a-z0-9]{16}$/);
  assert.equal(await callPosts(), 1);
  const m = ok(await member.rpc('group_call', { p_group: G }));
  assert.equal(m.room_url, s.room_url); assert.equal(m.started_by, 'Kwame Owusu');
  // Starting again within 15 minutes does not post again, and keeps the same room.
  const again = ok(await teacher.rpc('start_group_call', { p_group: G }));
  assert.equal(again.room_url, s.room_url);
  assert.equal(await callPosts(), 1);
});

test('people outside the group never get the link; the room is not in public data', async () => {
  denied(await outsider.rpc('group_call', { p_group: G }), 'outsider');
  denied(await outsider.rpc('start_group_call', { p_group: G }), 'outsider start');
  const g = ok(await member.from('study_groups').select('*').eq('id', G).single());
  assert.ok(!JSON.stringify(g).includes('ProfJeroEdu-Group-'), 'no room name in the group row');
  denied(await member.schema('private').from('group_call_rooms').select('room'), 'private table');
});

test('the teacher and admin can see it; a leader or teacher ends it or makes a new link', async () => {
  const t = ok(await teacher.rpc('group_call', { p_group: G }));
  assert.equal(t.running, true); assert.equal(t.can_start, true);
  const a = ok(await admin.rpc('group_call', { p_group: G }));
  assert.equal(a.running, true);
  const teacherSeesPost = ok(await teacher.from('classroom_messages').select('body').eq('room_type', 'group').eq('room_id', G));
  assert.ok(teacherSeesPost.some((m) => m.body.startsWith('📞 Kwame Owusu started a group call')));
  denied(await member.rpc('end_group_call', { p_group: G }));
  const ended = ok(await leader.rpc('end_group_call', { p_group: G }));
  assert.equal(ended.running, false); assert.equal(ended.room_url, null);
  const before = ok(await leader.rpc('start_group_call', { p_group: G })).room_url;
  denied(await member.rpc('new_group_call_link', { p_group: G }));
  ok(await teacher.rpc('new_group_call_link', { p_group: G }));
  const after = ok(await leader.rpc('start_group_call', { p_group: G })).room_url;
  assert.notEqual(after, before, 'a new room');
});
