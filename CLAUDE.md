# ProfJero EduPro — rules for Claude Code

The full plan is in `docs/BUILD_PLAN.md`; how the code is organised is in `docs/ARCHITECTURE.md`.

## Working rules

1. Read the repo first and write a short plan before changing code. Stop and ask if the plan touches more than one feature.
2. Every database change is a migration file in `supabase/migrations/`. Test it on the staging project (`profjero-staging`) first, then production (`nhfrjayhywzsfhacftdj`).
3. Take a database backup (`scripts/backup.sh`, which runs `supabase db dump`) before any production migration. The owner runs it; ask them first, and never start a production release until the owner has confirmed in the chat that the backup for that release is done.
4. New features go behind a feature flag in `platform_settings` (key `features.<name>`), **off by default**, switched on by the admin in the Platform console (Usage limits & switches).
5. No new paid service, no file stored per student, no new polling loop. Anything that adds requests per page load must justify them.
6. Row Level Security on every new table, with a test for learner, teacher and admin access (`tests/db/`). Learners are minors: no learner can read another learner's private data.
7. Test on Android Chrome, an iPhone on iOS 15 or 16 if available, and a slow connection (Chrome DevTools "Slow 4G").
8. Small pull requests, one feature each, with a plain-English summary for the teacher.
9. After any change to staging or production data, run a query that confirms it took effect and show the result to the owner before calling it done.

Never commit secrets. Never put service-role keys, API secrets or OAuth secrets in `VITE_` variables or front-end code. Ask before anything that costs money or deletes data.

## Free-tier guardrails

| Resource | Free limit | Now (7 Dec 2026) | Rule for every task |
|---|---|---|---|
| Database size | 500 MB | 51 MB | Store text, not files; cap text fields; delete expired data |
| File storage | 1 GB | 0 | Teachers only; students' uploads are read on the phone and discarded |
| Egress | 5 GB | 0.34 GB | Select only needed columns; cache; paginate |
| Log ingestion | 1 GB (dashboard) | 0.40 GB | Fewer requests: batch, cache, no tight polling |
| Monthly active users | 50,000 | 196 | No action |
| Realtime messages | 2 million | not measured | Subscribe only on pages that need live data |

Costly features have on/off switches and editable limits in `platform_settings` (`limits.*`), enforced on the server. Read them with `private.limit_value()` / `private.feature_on()` in SQL.

## Definition of done for every task

- [ ] Works on Android Chrome, iPhone Safari and desktop
- [ ] Request count per page load is the same or lower (check the Network tab; `node` script in docs/ARCHITECTURE.md)
- [ ] RLS tested for learner, teacher and admin
- [ ] Migration applied on staging, then production, with a backup taken
- [ ] Feature flag in place and switched off until the teacher approves

## Commands

- `npm run build` — type-check, Vite build, bundle `dist/_worker.js`
- `npm run lint`, `npm test` (unit), `npm run test:db` (needs `npx supabase start` and a fresh `npx supabase db reset --local`), `npm run test:e2e`
- `npx supabase gen types typescript --local > src/types/database.ts` after every migration
