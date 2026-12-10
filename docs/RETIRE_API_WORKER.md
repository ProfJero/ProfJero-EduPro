# Retiring the old `profjero-edu-api` Worker

*Written 10 Dec 2026. For the owner.*

## What we found

- The Worker `profjero-edu-api` (https://profjero-edu-api.profjerodigitalstudio.workers.dev) has **no code of its own and no secrets**. It is a 14-line forwarder: every request it receives is passed on to `https://profjero-edupro.pages.dev`, the live site. It has no routes, no scheduled jobs and no variables.
- So the live site was not running old code. But every AI, live-class and Code Lab request made one extra trip, and **preview builds were sending those requests to the live site**, where a staging login is not recognised. That is why AI chat, app connections and the Code Lab server runner could not be tested on a preview.
- Neither database calls the old Worker. Production's `api_url` is `https://profjero-edupro.pages.dev`.
- Zoom and Google sign-in send teachers back to `https://profjero-edupro.pages.dev/integrations/<zoom|google>/done`, an address on the site itself and not on the Worker. **No change is needed in the Zoom or Google consoles.** (Neither is set up yet anyway: there is no `ZOOM_*` or `GOOGLE_CLIENT_*` on the Pages project.)

## What this change does

Built sites now always call their own `/api/...` and `/lab-runner`. This means:

- **Production** calls `https://profjero-edupro.pages.dev/api/...` directly. It reaches the same code as before, with one fewer trip.
- **Previews** call their own worker, which uses the staging database and the Preview variables.
- The site ignores `VITE_API_BASE` (only `npm run dev` on a computer still reads it). The site's security policy no longer lists the old Worker.

Nothing is deleted, and the old Worker keeps forwarding in the meantime. Phones that still have an older copy of the app cached keep working until they update.

## What you need to do in the Cloudflare dashboard

None of these steps is urgent, because the new code ignores these variables. Do them in this order.

1. **Preview first.** Go to Workers & Pages → `profjero-edupro` → Settings → Variables and secrets → **Preview**. Delete `VITE_API_BASE` and `API_URL`.
2. **Optional, for testing on previews.** Previews have none of the service keys, so on a preview the AI Companion, push and uploads show "not configured". To test them there, add these to **Preview**: `GEMINI_API_KEY` (the same free key works, but it shares the daily quota with the live site), `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` and `VITE_VAPID_PUBLIC_KEY`. Push on staging also needs the staging database's `api_url` to point at a preview address (see "Staging note" below).
3. **Production, after this change is merged and the live site works.** In **Production**, delete `VITE_API_BASE` and `API_URL`.
4. **After about a week** of the live site working with no problems: delete the Worker `profjero-edu-api` (Workers & Pages → `profjero-edu-api` → Settings → Delete). **Claude will ask you first and will not delete it itself.**

Before deleting the Worker, you can check that nothing still uses it: open Workers & Pages → `profjero-edu-api` → Metrics. Requests should have dropped to almost zero.

## Staging note

The staging database's `private.app_config.api_url` points at an old preview address (`https://ccr-b163a389-1cynkq.profjero-edupro.pages.dev`). Staging push dispatch and challenge emails go there. It does not involve the old Worker. To change it, set it to the preview branch you test on, for example `https://<branch>.profjero-edupro.pages.dev`.

## How it was tested

- Ran `npm run build`, `npm run lint` and `npm test` (97 tests): all passed. The built site contains no `workers.dev` address, even when `VITE_API_BASE` is still set.
- Ran the site's worker locally against staging:
  - `/api/health` answers.
  - AI and live-class routes refuse requests that have no valid login.
  - Requests from a preview address are allowed.
  - The page's security policy allows its own `/lab-runner`.
- Code Lab's web preview loads from the same site. Learner code still runs sealed off: it cannot read the site's storage or login, as before.
