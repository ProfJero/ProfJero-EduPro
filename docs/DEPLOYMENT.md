# Deployment

## Current status (20 November 2026)

| Item | Status |
|---|---|
| GitHub | `ProfJero/ProfJero-EduPro`, branch `ccr-b163a389-1cynkq` |
| Cloudflare Pages | `profjero-edupro`, **Git-connected**: the production branch is `main` (other branches build previews); each push builds (`npm run build`, output `dist`) and deploys to https://profjero-edupro.pages.dev. Compatibility flag `nodejs_compat` is set. |
| API | Same origin as the site: `/api/…` and `/lab-runner` are served by the Pages worker (`dist/_worker.js`), rebuilt from GitHub on every push, so each preview uses its own worker and the staging database. The old proxy Worker `profjero-edu-api` is no longer used (see docs/RETIRE_API_WORKER.md). |
| Supabase | Project **ProfJero EduPro** (`nhfrjayhywzsfhacftdj`, eu-west-1, org "ProfJero Hub"). All migrations up to `20261120000500` are applied. `seed.sql` (test accounts) is **never** applied to production. |
| Pages variables (plain) | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (publishable key), `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `APP_URL`, `NODE_VERSION=22` (`VITE_API_BASE` and `API_URL` are no longer needed) — set for production and preview. |

## Steps only the owner can do (dashboards)

1. **Supabase → Authentication → Sign In / Providers → Email**: turn **off** "Confirm email" (sign-up then signs people straight in; the app also handles it being on). Turn **on** "Allow anonymous sign-ins" (needed for guests joining a class).
2. **Supabase → Authentication → URL configuration**: Site URL `https://profjero-edupro.pages.dev`; redirect URL `https://profjero-edupro.pages.dev/**`.
3. **Shared worker secret** (enables push dispatch and the Zoom/Google token vault):
   - Generate a random value locally, e.g. `openssl rand -hex 32`.
   - Cloudflare → Workers & Pages → `profjero-edupro` → Settings → Variables and secrets → add **secret** `WORKER_SECRET` (production and preview).
   - Supabase → SQL editor:
     `insert into private.app_config (key, value) values ('api_url', 'https://profjero-edupro.pages.dev'), ('worker_secret', '<the same value>') on conflict (key) do update set value = excluded.value;`
4. **Push notifications**: run `npx web-push generate-vapid-keys`. Add Pages variables `VAPID_PUBLIC_KEY` and `VITE_VAPID_PUBLIC_KEY` (both the public key, plain text), secret `VAPID_PRIVATE_KEY` (the private key), optional `VAPID_SUBJECT` (e.g. `https://profjero-edupro.pages.dev`). Retry the latest deployment so the public key is built into the app.
5. **AI Companion / Resource Studio**: secret `ANTHROPIC_API_KEY` (from console.anthropic.com). Usage is billed by Anthropic; daily per-user limits come from the plan feature `ai_requests_per_day`.
6. Optional integrations: see INTEGRATIONS.md (Cloudinary, Zoom, Google Meet, JaaS, Judge0).
7. **Owner account**: sign up with **profjero947@gmail.com** — owner and platform-admin roles are granted automatically.

After changing variables, use Pages → Deployments → *Retry deployment* (build-time `VITE_` values only change on a new build).

## Capacity
See CAPACITY.md for the free-tier analysis.

## Verify
- `curl https://profjero-edupro.pages.dev/api/health` → `features` shows which integrations are configured.
- Platform console → Integrations shows the same, with what each one needs.

## Google Search Console

1. In Search Console add a **URL-prefix** property for `https://profjero-edupro.pages.dev/`.
2. Choose **HTML tag** verification and copy only the `content` value.
3. In Cloudflare → Pages → profjero-edupro → Settings → Variables, add `GOOGLE_SITE_VERIFICATION` (plain text) with that value for Production, then redeploy (push to `main`). The worker adds the tag to every page.
4. Click **Verify**, then submit `sitemap.xml` under **Sitemaps**. The sitemap updates automatically as courses are published.

## Staging and backups (Phase 0.1)

- **Staging database:** Supabase project `profjero-staging` (ref `ndmrwawsgjwdsrpgrvfd`, eu-west-1, Free plan). It has every migration and test accounts (1 admin, 2 teachers, 10 learners, 1 class `Staging Class`). The account list and password are given to the owner privately, not stored in the repo.
- **Preview deployments:** Cloudflare Pages *preview* environment variables (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) point at staging, so every branch other than `main` (e.g. `<branch>.profjero-edupro.pages.dev`) runs against staging. Production variables are unchanged. Preview has no Gemini, VAPID or Cloudinary secrets, so AI, push and uploads are off there. Note: `src/features/intelligence/aiClient.ts` calls the production API worker directly.
- **Migrations:** apply to staging first, test on the preview URL, then production.
- **Backups:** before any production migration, the owner runs `SUPABASE_DB_URL='…session pooler string…' scripts/backup.sh production` on their own computer. Files go to `~/profjero-backups` (never into the repo). To restore into a fresh project: `psql "$DB_URL" -f roles.sql`, then `-f schema.sql`, then `-f data.sql`.

### One deployer only

Cloudflare Pages' Git integration builds every push: `main` with the **Production** variables, every other branch with the **Preview** (staging) variables. The GitHub Actions workflow no longer deploys unless the repository variable `DEPLOY_WITH_ACTIONS` is `true` (it used to deploy too, racing Cloudflare's build with only some `VITE_` values — previews then pointed at the production database and production could lose `VITE_VAPID_PUBLIC_KEY` / `VITE_API_BASE`). Tests in the workflow still run on every push.
