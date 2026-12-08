// Phase 1 feature flags: only platform admins can switch them; values must be on/off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const ANON = process.env.SUPABASE_ANON_KEY;
const mk = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
async function as(email) { const c = mk(); const { error } = await c.auth.signInWithPassword({ email, password: 'DevPassw0rd!' }); if (error) throw error; return c; }
const denied = (r, m) => assert.ok(r.error, m ?? 'expected error');
let owner, learner, teacher, anon;
before(async () => { owner = await as('owner@profjero.test'); learner = await as('learner@profjero.test'); teacher = await as('teacher@profjero.test'); anon = mk(); });
after(async () => { await owner.from('platform_settings').update({ value: false }).eq('key', 'features.computing_sims'); });

test('feature switches: off by default, readable by everyone, changed only by admins', async () => {
  const read = async (c) => (await c.from('platform_settings').select('value').eq('key', 'features.computing_sims').single()).data?.value;
  assert.equal(await read(anon), false, 'off by default and public');
  assert.equal(await read(learner), false);
  denied(await learner.from('platform_settings').update({ value: true }).eq('key', 'features.computing_sims').select().single(), 'learner cannot switch on');
  denied(await teacher.from('platform_settings').update({ value: true }).eq('key', 'features.computing_sims').select().single(), 'teacher cannot switch on');
  denied(await teacher.from('platform_settings').insert({ key: 'features.sneaky', value: true, is_public: true }).select().single(), 'teacher cannot add a switch');
  assert.equal(await read(learner), false, 'still off');
  denied(await owner.from('platform_settings').update({ value: 'yes' }).eq('key', 'features.computing_sims').select().single(), 'only true/false allowed');
  denied(await owner.from('platform_settings').upsert({ key: 'features.Bad Name', value: true, is_public: true }).select().single(), 'names are checked');
  assert.ifError((await owner.from('platform_settings').update({ value: true }).eq('key', 'features.computing_sims')).error);
  assert.equal(await read(learner), true, 'learners see it once on');
  assert.equal((await learner.rpc('my_context')).data.settings['features.computing_sims'], true, 'arrives with my_context (no extra request)');
});
