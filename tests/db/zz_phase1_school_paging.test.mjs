// 1.9c Paging for school lists: school_people returns one page with the total for the search.
// School admins can search by email; teachers see no emails and cannot search by them; learners and
// another school's admin are refused. Without a page size everyone comes back (export).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
const ok = (r) => { assert.ifError(r.error); return r.data; };
const SCHOOL = '00000000-0000-4000-b000-000000000001';
const STUDENT = '00000000-0000-4000-a000-000000000007';
let admin, teacher, student, otherAdmin;
before(async () => { [admin, teacher, student, otherAdmin] = await Promise.all(['schooladmin@profjero.test', 'schoolteacher@profjero.test', 'student@profjero.test', 'otheradmin@profjero.test'].map(as)); });

test('school admin: pages with a total, every member reachable, search by name, number and email', async () => {
  const all = ok(await admin.rpc('school_people', { p_school: SCHOOL }));
  assert.ok(all.length >= 3);
  assert.equal(Number(all[0].total_count), all.length);
  const seen = [];
  for (let i = 0; i < all.length; i++) {
    const page = ok(await admin.rpc('school_people', { p_school: SCHOOL, p_limit: 1, p_offset: i }));
    assert.equal(page.length, 1); assert.equal(Number(page[0].total_count), all.length);
    seen.push(page[0].membership_id);
  }
  assert.deepEqual(seen, all.map((r) => r.membership_id), 'pages follow the same order with no gaps or repeats');
  const kofi = all.find((r) => r.user_id === STUDENT);
  const byName = ok(await admin.rpc('school_people', { p_school: SCHOOL, p_role: 'student', p_search: kofi.full_name.slice(0, 4).toLowerCase(), p_limit: 25 }));
  assert.ok(byName.some((r) => r.user_id === STUDENT));
  const byEmail = ok(await admin.rpc('school_people', { p_school: SCHOOL, p_search: 'student@profjero', p_limit: 25 }));
  assert.deepEqual(byEmail.map((r) => r.user_id), [STUDENT]); assert.equal(Number(byEmail[0].total_count), 1);
  assert.equal(ok(await admin.rpc('school_people', { p_school: SCHOOL, p_search: '%', p_limit: 25 })).length, 0, 'a % is searched for literally');
  const students = ok(await admin.rpc('school_people', { p_school: SCHOOL, p_role: 'student', p_limit: 25 }));
  assert.ok(students.every((r) => r.role === 'student'));
});

test('teacher: no emails shown and no search by email', async () => {
  const rows = ok(await teacher.rpc('school_people', { p_school: SCHOOL, p_role: 'student', p_limit: 25 }));
  assert.ok(rows.length > 0); assert.ok(rows.every((r) => r.email === null));
  assert.equal(ok(await teacher.rpc('school_people', { p_school: SCHOOL, p_search: 'student@profjero', p_limit: 25 })).length, 0);
});

test('learners and another school are refused', async () => {
  assert.ok((await student.rpc('school_people', { p_school: SCHOOL, p_limit: 25 })).error);
  assert.ok((await otherAdmin.rpc('school_people', { p_school: SCHOOL, p_limit: 25 })).error);
});
