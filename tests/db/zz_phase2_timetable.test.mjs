// 2.2 Timetable and reminders (features.timetable). Own events are private to their owner (not even teachers or
// admins); group meetings are scheduled by leaders and the teacher and seen only by the group; reminders go out
// 30 minutes before live classes and meetings, at the chosen time for own events, and respect each person's
// Settings choices. Quiet hours (limits.quiet_hours) hold reminder pushes and drop other pushes; the in-app
// notification is always created at once.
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

const TEACHER = '00000000-0000-4000-a000-000000000002'; // teacher@
const LEADER = '00000000-0000-4000-a000-000000000003'; // learner@
const MEMBER = '00000000-0000-4000-a000-000000000004'; // learner2@
const C = '00000000-0000-4000-ce00-000000000122';
const G = '00000000-0000-4000-ce00-000000000322';
const S = '00000000-0000-4000-ce00-000000000522';
let db, admin, teacher, leader, member, outsider;

const setSwitch = (on) => db.query(`update public.platform_settings set value = $1::jsonb where key = 'features.timetable'`, [JSON.stringify(on)]);
const setLimit = (k, v) => db.query(`update public.platform_settings set value = $2::jsonb where key = $1`, [`limits.${k}`, JSON.stringify(v)]);
const notes = async (user, type) => (await db.query(`select * from public.notifications where user_id = $1 and type = $2 order by created_at`, [user, type])).rows;

before(async () => {
  db = new pg.Client({ connectionString: DB_URL }); await db.connect();
  await db.query(`insert into public.courses (id, slug, title, visibility, enrolment_method, status, owner_id, published_at)
                  values ($1, 'timetable-course', 'Timetable course', 'public', 'invite', 'published', $2, now())`, [C, TEACHER]);
  for (const u of [LEADER, MEMBER]) {
    await db.query(`insert into public.course_enrolments (course_id, user_id) values ($1, $2) on conflict (course_id, user_id) do update set status = 'active'`, [C, u]);
  }
  await db.query(`insert into public.study_groups (id, course_id, name, created_by) values ($1, $2, 'Timetable group', $3)`, [G, C, TEACHER]);
  await db.query(`insert into public.study_group_members (group_id, user_id, role) values ($1, $2, 'leader'), ($1, $3, 'member') on conflict do nothing`, [G, LEADER, MEMBER]);
  [admin, teacher, leader, member, outsider] = await Promise.all(['owner@profjero.test', 'teacher@profjero.test', 'learner@profjero.test', 'learner2@profjero.test', 'student@profjero.test'].map(as));
});
after(async () => {
  await setSwitch(false);
  await setLimit('timetable', {}); await setLimit('quiet_hours', {});
  await db.query(`delete from public.personal_events where user_id in ($1, $2)`, [LEADER, MEMBER]);
  await db.query(`update public.learner_prefs set remind_live = true, remind_deadlines = true, remind_meetings = true, remind_personal = true`);
  await db.end();
});

const soon = (min) => new Date(Date.now() + min * 60_000).toISOString();

test('switched off: no own events, no meetings, nothing extra in the calendar', async () => {
  denied(await leader.from('personal_events').insert({ title: 'Revise', starts_at: soon(60) }), 'timetable off');
  denied(await leader.from('group_meetings').insert({ group_id: G, title: 'Plan', starts_at: soon(60) }), 'timetable off');
  const cal = ok(await leader.rpc('my_calendar', { p_from: soon(-60 * 24), p_to: soon(60 * 24 * 7) }));
  assert.equal(cal.filter((e) => ['personal', 'meeting', 'challenge'].includes(e.kind)).length, 0);
});

test('own events: private to the owner (not other learners, the teacher or the admin), weekly repeats, a cap of 50', async () => {
  await setSwitch(true);
  const ev = ok(await leader.from('personal_events').insert({ title: '  Maths revision  ', starts_at: soon(60), repeat_weekly: true, remind_minutes: 30 }).select().single());
  assert.equal(ev.title, 'Maths revision', 'trimmed');
  assert.equal(ev.user_id, '00000000-0000-4000-a000-000000000003');
  for (const [who, c] of [['another learner', member], ['teacher', teacher], ['admin', admin], ['outsider', outsider]]) {
    assert.equal(ok(await c.from('personal_events').select('id').eq('id', ev.id)).length, 0, `${who} cannot read it`);
    ok(await c.from('personal_events').update({ title: 'Hacked' }).eq('id', ev.id));
    ok(await c.from('personal_events').delete().eq('id', ev.id));
  }
  assert.equal((await db.query(`select title from public.personal_events where id = $1`, [ev.id])).rows[0].title, 'Maths revision', 'nobody else changed or deleted it');
  denied(await member.from('personal_events').insert({ user_id: LEADER, title: 'For you', starts_at: soon(60) }), 'cannot create one for someone else');
  // weekly: shows every week in the range
  const cal = ok(await leader.rpc('my_calendar', { p_from: soon(-5), p_to: soon(60 * 24 * 21 + 120) })).filter((e) => e.kind === 'personal');
  assert.equal(cal.length, 4, 'this week + the next three');
  assert.equal(ok(await member.rpc('my_calendar', { p_from: soon(-5), p_to: soon(60 * 24 * 21 + 120) })).filter((e) => e.kind === 'personal').length, 0);
  denied(await leader.from('personal_events').insert({ title: 'Long', starts_at: soon(60), repeat_weekly: true, repeat_until: '2099-01-01' }), 'up to a year');
  denied(await leader.from('personal_events').insert({ title: 'Odd', starts_at: soon(60), remind_minutes: 45 }), 'reminder choices only');
  // cap (editable)
  await setLimit('timetable', { max_personal: 2 });
  ok(await leader.from('personal_events').insert({ title: 'Second', starts_at: soon(120) }));
  const third = await leader.from('personal_events').insert({ title: 'Third', starts_at: soon(180) });
  denied(third); assert.match(third.error.message, /up to 2 of your own events/);
  await setLimit('timetable', {});
});

test('group meetings: leaders and the teacher schedule, members are told, outsiders never see them', async () => {
  denied(await member.from('group_meetings').insert({ group_id: G, title: 'Member plan', starts_at: soon(60) }), 'members cannot schedule');
  denied(await outsider.from('group_meetings').insert({ group_id: G, title: 'Outsider plan', starts_at: soon(60) }));
  const m = ok(await leader.from('group_meetings').insert({ group_id: G, title: 'Project planning', starts_at: soon(20), duration_minutes: 45 }).select().single());
  ok(await teacher.from('group_meetings').insert({ group_id: G, title: 'Check-in with teacher', starts_at: soon(60 * 48) }));
  denied(await leader.from('group_meetings').insert({ group_id: G, title: 'Yesterday', starts_at: soon(-60 * 24) }), 'not in the past');
  assert.equal(ok(await member.from('group_meetings').select('id').eq('group_id', G)).length, 2, 'members see them');
  assert.equal(ok(await outsider.from('group_meetings').select('id').eq('group_id', G)).length, 0, 'outsiders do not');
  assert.equal(ok(await admin.from('group_meetings').select('id').eq('group_id', G)).length, 2, 'admins can');
  ok(await member.from('group_meetings').update({ title: 'Changed by member' }).eq('id', m.id));
  assert.equal((await db.query(`select title from public.group_meetings where id = $1`, [m.id])).rows[0].title, 'Project planning', 'members cannot edit');
  const told = (await notes(MEMBER, 'group_meeting')).filter((n) => n.data.meeting_id === m.id);
  assert.equal(told.length, 1, 'member told when scheduled');
  assert.equal((await notes(LEADER, 'group_meeting')).filter((n) => n.data.meeting_id === m.id).length, 0, 'not the person who scheduled it');
  const cal = ok(await member.rpc('my_calendar', { p_from: soon(-5), p_to: soon(60 * 24 * 3) })).filter((e) => e.kind === 'meeting');
  assert.equal(cal.length, 2);
  assert.equal(cal[0].link, `/connect/groups/${G}`);
});

test('reminders: 30 minutes before meetings and live classes, own events at the chosen time; each type can be turned off', async () => {
  // the member turns meeting reminders off
  const prefs = ok(await member.rpc('set_reminder_prefs', { p_meetings: false }));
  assert.equal(prefs.meetings, false); assert.equal(prefs.live, true);
  await db.query(`insert into public.live_sessions (id, course_id, title, join_url, host_id, starts_at) values ($1, $2, 'Live revision', 'https://meet.jit.si/x', $3, now() + interval '25 minutes')`, [S, C, TEACHER]);
  await db.query(`select private.timetable_tick()`);
  await db.query(`select private.timetable_tick()`); // twice: never sent twice
  assert.equal((await notes(LEADER, 'group_meeting_soon')).length, 1, 'leader reminded once');
  assert.equal((await notes(MEMBER, 'group_meeting_soon')).length, 0, 'member turned meeting reminders off');
  const live = (await notes(MEMBER, 'live_class_soon')).filter((n) => n.data.session_id === S);
  assert.equal(live.length, 1); assert.equal(live[0].data.reminder, '30'); assert.match(live[0].title, /Starting in 30 minutes/);
  // the hourly job no longer sends the "within the hour" one while the timetable is on
  await db.query(`select private.send_reminders()`);
  assert.equal((await notes(MEMBER, 'live_class_soon')).filter((n) => n.data.session_id === S).length, 1);
  // own event 60 minutes away with a 30-minute reminder: not yet; at 25 minutes away: yes, once
  assert.equal((await notes(LEADER, 'personal_reminder')).length, 0);
  await db.query(`update public.personal_events set starts_at = now() + interval '25 minutes' where user_id = $1 and title = 'Maths revision'`, [LEADER]);
  await db.query(`select private.timetable_tick()`); await db.query(`select private.timetable_tick()`);
  const mine = await notes(LEADER, 'personal_reminder');
  assert.equal(mine.length, 1); assert.match(mine[0].title, /Maths revision/);
  // learners cannot read or change someone else's choices
  assert.equal(ok(await leader.rpc('my_reminder_prefs')).meetings, true, 'the leader still has meeting reminders on');
  denied(await member.from('learner_prefs').update({ remind_live: false }).eq('user_id', LEADER).select(), 'no direct writes');
  denied(await mk().rpc('set_reminder_prefs', { p_live: false }), 'signed-in only');
});

test('deadline reminders respect the Settings choice', async () => {
  const A = '00000000-0000-4000-ce00-000000000722';
  await db.query(`insert into public.assignments (id, course_id, title, status, due_at, created_by) values ($1, $2, 'Essay', 'published', now() + interval '10 hours', $3)`, [A, C, TEACHER]);
  ok(await member.rpc('set_reminder_prefs', { p_deadlines: false }));
  await db.query(`select private.send_reminders()`);
  assert.equal((await notes(LEADER, 'assignment_deadline')).filter((n) => n.data.assignment_id === A).length, 1);
  assert.equal((await notes(MEMBER, 'assignment_deadline')).filter((n) => n.data.assignment_id === A).length, 0);
  assert.ok((await notes(LEADER, 'assignment_deadline')).find((n) => n.data.assignment_id === A).data.at, 'carries the due time');
});

test('quiet hours (learners only): reminder pushes are held and sent at the end if still useful; other pushes are dropped; the app gets them at once', async () => {
  const h = (await db.query(`select extract(hour from now() at time zone 'Africa/Accra')::int h`)).rows[0].h;
  await setLimit('quiet_hours', { enabled: true, start_hour: h, end_hour: (h + 1) % 24 });
  assert.equal((await db.query(`select private.quiet_now() q`)).rows[0].q, true);
  await db.query(`delete from private.push_held`);
  // Earlier test files may have made learner2 staff somewhere; here they are a plain learner.
  await db.query(`delete from public.user_roles where user_id = $1 and role <> 'learner'`, [MEMBER]);
  await db.query(`delete from public.school_memberships where user_id = $1 and role in ('teacher', 'school_admin')`, [MEMBER]);
  await db.query(`select private.notify($1, 'personal_reminder', 'Coming up: test', null, '/calendar', jsonb_build_object('at', now() + interval '2 hours'))`, [MEMBER]);
  await db.query(`select private.notify($1, 'personal_reminder', 'Coming up: stale', null, '/calendar', jsonb_build_object('at', now() - interval '1 minute'))`, [MEMBER]);
  await db.query(`select private.notify($1, 'message', 'New message', null, '/inbox', '{}'::jsonb)`, [MEMBER]);
  assert.equal((await notes(MEMBER, 'message')).length >= 1, true, 'in the app straight away');
  assert.equal((await db.query(`select count(*)::int n from private.push_held`)).rows[0].n, 2, 'two reminders held, the message is not');
  // Learners only: a teacher's reminder is not held, and their Settings shows no quiet hours.
  await db.query(`select private.notify($1, 'live_class_soon', 'Starting in 30 minutes: staff', null, '/teach', jsonb_build_object('at', now() + interval '30 minutes'))`, [TEACHER]);
  assert.equal((await db.query(`select count(*)::int n from private.push_held where user_id = $1`, [TEACHER])).rows[0].n, 0, 'teachers are not held');
  assert.deepEqual((await db.query(`select private.quiet_applies($1) l, private.quiet_applies($2) t`, [MEMBER, TEACHER])).rows[0], { l: true, t: false });
  const tq = ok(await teacher.rpc('my_reminder_prefs'));
  assert.equal(tq.quiet.enabled, false, 'no quiet-hours note for a teacher');
  const mq = ok(await member.rpc('my_reminder_prefs'));
  assert.equal(mq.quiet.enabled, true, 'the learner sees the note');
  assert.equal((await db.query(`select private.push_release() n`)).rows[0].n, 0, 'nothing is pushed during quiet hours');
  // quiet hours end
  await setLimit('quiet_hours', { enabled: true, start_hour: (h + 2) % 24, end_hour: (h + 3) % 24 });
  assert.equal((await db.query(`select private.push_release() n`)).rows[0].n, 1, 'the useful one is pushed; the stale one is dropped');
  assert.equal((await db.query(`select count(*)::int n from private.push_held`)).rows[0].n, 0);
  denied(await member.schema('private').from('push_held').select('*'), 'private');
  // editable hours are validated like every limit
  await assert.rejects(db.query(`update public.platform_settings set value = '{"start_hour": "nine"}' where key = 'limits.quiet_hours'`));
  await setLimit('quiet_hours', {});
  assert.equal((await db.query(`select private.quiet_now() q`)).rows[0].q, false, 'off by default');
});
