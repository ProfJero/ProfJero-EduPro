import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The site's worker gives a 404 status to any page whose first path segment is not in APP_ROOTS.
// Pages that emails and notifications link to must be listed, or mail apps get "Not found".
const worker = readFileSync(resolve(process.cwd(), 'worker/index.ts'), 'utf8');
const roots = new Set([...(worker.match(/const APP_ROOTS = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? '').matchAll(/'([^']*)'/g)].map((m) => m[1]));

describe('worker known pages', () => {
  it('reads the list', () => expect(roots.size).toBeGreaterThan(20));
  it.each(['email', 'verify', 'learn', 'teach', 'join', 'invitations', 'reset-password', 'auth'])('serves /%s/… as a real page', (seg) => {
    expect(roots.has(seg)).toBe(true);
  });
  it('lists every page linked from challenge emails', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261210000100_daily_challenges.sql'), 'utf8');
    const segs = new Set([...sql.matchAll(/'\/([a-z-]+)\/[a-z-]*(?:\?|')/g)].map((m) => m[1]));
    expect(segs.size).toBeGreaterThan(0);
    for (const s of segs) expect(roots.has(s), `/${s}/ must be in APP_ROOTS`).toBe(true);
  });
});
