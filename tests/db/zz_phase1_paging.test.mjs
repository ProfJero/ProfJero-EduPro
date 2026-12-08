// 1.9a Paging: admin_list_users takes a role filter and returns the full total with each page.
// Only an admin can call it; learners and teachers are refused.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
let admin, learner, teacher;
before(async () => { [admin, learner, teacher] = await Promise.all(['owner@profjero.test', 'learner@profjero.test', 'teacher@profjero.test'].map(as)); });

test('learner and teacher cannot list users', async () => {
  for (const c of [learner, teacher]) {
    const r = await c.rpc('admin_list_users', { p_search: '', p_limit: 25, p_offset: 0 });
    assert.ok(r.error || (r.data ?? []).length === 0, 'non-admin must not see the user list');
  }
});

test('admin pages users with a stable total', async () => {
  const all = await admin.rpc('admin_list_users', { p_search: '', p_limit: 1000, p_offset: 0 });
  assert.ifError(all.error);
  const total = Number(all.data[0].total_count);
  assert.equal(all.data.length, total);
  const p1 = await admin.rpc('admin_list_users', { p_search: '', p_limit: 2, p_offset: 0 });
  const p2 = await admin.rpc('admin_list_users', { p_search: '', p_limit: 2, p_offset: 2 });
  assert.equal(p1.data.length, 2); assert.equal(Number(p2.data[0].total_count), total);
  const ids = new Set([...p1.data, ...p2.data].map((r) => r.user_id));
  assert.equal(ids.size, 4, 'pages do not overlap');
});

test('role filter returns only users with that role, and its own total', async () => {
  const r = await admin.rpc('admin_list_users', { p_search: '', p_limit: 100, p_offset: 0, p_role: 'teacher' });
  assert.ifError(r.error);
  assert.ok(r.data.length > 0);
  for (const u of r.data) assert.ok(u.roles.includes('teacher'), `${u.email} should be a teacher`);
  assert.equal(Number(r.data[0].total_count), r.data.length);
  const all = await admin.rpc('admin_list_users', { p_search: '', p_limit: 1, p_offset: 0 });
  assert.ok(Number(all.data[0].total_count) > r.data.length);
});
