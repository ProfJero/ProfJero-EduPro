# Architecture

## Overview

```
Browser (React SPA, PWA)
  │  supabase-js (anon key + user JWT)        ──►  Supabase: Postgres + RLS + RPC, Auth, Realtime
  │  fetch /api/*  (user JWT)                 ──►  Cloudflare Pages worker (worker/index.ts)
  │                                                   ├─ verifies JWT with Supabase Auth
  │                                                   ├─ asks Postgres (as the user) for permission
  │                                                   └─ signs Cloudinary uploads / private download URLs
  └─ direct signed upload                     ──►  Cloudinary
```

- **One application.** ProfJero Edu and EduPro share the codebase, database, auth and deployment. Entitlements (`plans`, `features`, `plan_features`, `subscriptions`) decide what is enabled.
- **Security lives in the database.** Every table has RLS. Multi-step or privileged operations (enrolment, grading, certificates, school approval, role changes, entitlement grants, CSV import) are `SECURITY DEFINER` RPCs that re-check `auth.uid()`. The UI's route guards are only for user experience.
- **Every new table states its grants explicitly.** Production gives new tables in `public` no automatic access for `anon`/`authenticated` (a project setting); migration 20261208000600 makes local and staging behave the same, so a missing grant fails the tests instead of failing for users. Pattern: `alter table … enable row level security; create policy …; revoke all on … from anon, authenticated; grant select on … to authenticated;` (writes only through `SECURITY DEFINER` RPCs unless a policy allows them).
- **Trusted server work** (Cloudinary secret) runs in the Pages worker, never in the browser. Supabase Edge Functions are not used: the worker covers the one server-side need without duplicating it.

## Frontend layout

```
src/
  app/App.tsx                 router (lazy routes), providers
  components/ui/              design system (Button, Field, Card, Dialog, Tabs, DataTable, Toast, …)
  components/brand/           logo (mark cropped from the supplied ProfJero artwork)
  layouts/                    PublicLayout, AuthLayout, AppShell (workspace switcher, realtime bell, mobile nav)
  pages/public/               home, catalogue, course detail, info, pricing, contact, legal, verify
  features/
    authentication/           AuthProvider (session, profile, my_context), guards, auth pages
    profiles/                 onboarding, settings
    courses/  lessons/        catalogue, course editor, block-based lesson editor + renderer
    learning/                 learner home, my learning, course home, lesson player, resources, offline sync
    classroom/                realtime classroom (board, presence, raise hand, Q&A), classes, roll call
    live/                     provider adapter registry, scheduling, session lobby
    assessments/              question banks, builder, timed attempts, review & manual grading
    assignments/              submissions, rubrics, grading, return for correction
    schools/                  school workspace (people, CSV import, classes, academic, attendance, reports)
    administration/           platform console
    subscriptions/            Edu/EduPro plan matrix and grants
    notifications/ support/ certificates/ analytics/ media/
  lib/                        supabase client, env, dates (Africa/Accra default), media, offline store
worker/                       Cloudflare Pages worker: SPA + /api/* (media signing, AI chat, push dispatch, lab runner), SEO (robots, sitemap, meta)
api/src/                      the API router used by the worker (ai.ts = Gemini via OpenAI-compatible API, push.ts = Web Push/VAPID)
supabase/migrations/          ordered SQL migrations (the only way the schema changes)
tests/db  tests/e2e  src/test unit tests
```

## Workspaces and context switching

`my_context()` returns the caller's platform roles, school memberships, pending invitations and entitlements. The shell derives workspaces from it: **Learning** (everyone), **Teaching** (instructor role or school staff), **School: name** (one per school a user administers) and **Platform console** (admins/owner). Users switch without logging out. Every query still goes through RLS, so changing a value in the browser grants nothing.

## Realtime "classroom"

- `classroom_messages` (board, discussion, Q&A) streams changes over Postgres Changes, filtered by RLS.
- Presence ("in class now", raise hand, "studying this lesson") uses **private** Realtime channels `room:<course|class|session>:<id>`. Channel access is authorised by RLS on `realtime.messages` (migration 0007).

## Offline & low bandwidth

- The PWA precaches only the app shell (~760 KB). Page chunks are cached on first use. Public Cloudinary images get `f_auto,q_auto` plus size transformations and `srcset`.
- Learners can save lessons offline. Copies are stored per user in Cache Storage and deleted on sign-out, which protects shared devices.
- Lesson completions made offline are queued and replayed on reconnect. `complete_lesson` is idempotent, so retries never create duplicates.
- Assessments are online-only by design.


## Data fetching (TanStack Query)

- One `QueryClient` in `src/app/App.tsx`. Defaults: `staleTime` 10 minutes, `refetchOnWindowFocus: false`, retries skipped for permission/not-found errors. Pages that need fresher data set their own `staleTime` (e.g. live sessions 2 minutes).
- Supabase is called directly from components/hooks with `supabase-js` (`src/lib/supabase.ts`, `unwrap()` throws on error). There is no REST layer of our own except `/api/*` in the worker.
- **Boot bundle:** `AuthProvider` calls `my_context()` once per session. It returns roles, schools, entitlements **and** the profile, public settings and unread-notification count, which are seeded into the `['profile']`, `['public-settings']` and `['notifications','unread']` caches so those queries do not run separately.
- The notification bell listens on the existing Realtime connection (`notifications` inserts for the user). It falls back to a 3-minute poll only while the tab is visible and Realtime is not connected.
- Assessment answers are kept in `localStorage` and sent in batches (`save_answers`) every 5 changed answers, on question change, on page hide and on submit. The server timer stays authoritative.
- Realtime is used only for the notification bell, classroom/group/discussion rooms (`classroom_messages`) and presence. Nothing else subscribes.

### Measuring requests per page

`node <script>` with Playwright against `npx wrangler pages dev dist` counting requests to `:54321` (Supabase) per page; see the Phase 0 numbers in `docs/CAPACITY.md`.

## Supabase objects used by the front end

- **Tables read directly (RLS):** courses, course_modules, lessons, lesson_blocks, course_enrolments, lesson_progress, live_sessions, assignments, assignment_submissions, submission_files, submission_grades, assessments, assessment_questions, assessment_attempts, assessment_results, question_banks, questions, profiles, platform_settings, plans, features, plan_features, subscriptions, schools, school_memberships, school_classes, class_teachers, class_enrolments, class_sections, class_leaders, class_events, class_attendance, class_courses, class_invitations, study_groups, study_group_members, classroom_messages, message_reactions, polls, pulse_checks, pulse_responses, discussion_spaces, announcements, notifications, push_subscriptions, certificates, certificate_templates, score_sheets, score_entries, feedback_forms, feedback_responses, arena_challenges, arena_questions, lab_projects, teacher_resources, curriculum_items, curriculum_frameworks, curriculum_resources, support_tickets, support_replies, contact_messages, instructor_applications, ai_conversations, ai_messages, audit_logs, app_errors, bookmarks, learning_activity, categories, academic_years, academic_terms.
- **RPCs:** `my_context`, enrolment/progress (`enrol_in_course`, `touch_lesson`, `complete_lesson`), assessments (`start_attempt`, `get_attempt`, `save_answers`, `submit_attempt`, `grade_answer`, `release_results`), classes (`join_class_by_code`, `class_roster`, `set_class_section`, `class_progress`, `assign_group_member`, `auto_group_class`, `room_members`), reporting (`my_grades`, `my_scores`, `my_calendar`, `gradebook`, `teacher_overview`, `admin_overview`, `owner_daily_stats`, `owner_system_monitor`, `client_health`), feedback (`my_open_feedback`, `feedback_results`), errors (`report_client_error`) and the admin RPCs (`admin_list_users`, `set_user_role`, `admin_instructor_applications`, …).

## Service worker (`src/sw.ts`, Workbox via vite-plugin-pwa `injectManifest`)

- Precaches only the app shell (index.html, CSS, the `index/react/supabase/query/ui` chunks, brand mark, icon). Page chunks are cached on first use (`app-chunks`, cache-first, they are content-hashed).
- `cleanupOutdatedCaches()` removes old precaches. On a new deploy the new worker calls `skipWaiting()` and `clientsClaim()`; the page reloads once when the new worker takes control, so nobody runs a mix of old and new files.
- Runtime caches: jsDelivr lab engines (cache-first), Google Fonts, public Cloudinary images. Private API responses are never cached.
- Handles Web Push (`push`, `notificationclick`).

## Vite config (`vite.config.ts`)

- React + Tailwind v4 + vite-plugin-pwa. `build.target` is `['es2020', 'safari14', 'chrome87', 'firefox78']` so iPhones on iOS 14–16 can run the app (Vite 8's default needs Safari 16.4+).
- Manual chunks: `react`, `supabase`, `query`. Lazy routes per page.
- `index.html` contains a tiny ES5 boot watchdog: if the app has not mounted within 8 seconds (or a script error stops it), it shows a "could not load on your phone" message with the iOS version and a Reload button.

## Where the plan and the code differ (checked 7 Dec 2026)

- **Edge Functions:** the plan's daily sender job (2.1) uses a Supabase Edge Function. This project has none; Web Push already runs in the Cloudflare worker (`/api/push/dispatch`) and is called by `pg_net` from database triggers. New jobs should reuse that path instead of adding Edge Functions.
- **Storage:** media goes to Cloudinary (teachers' course media, avatars, assignment files), not Supabase Storage. Supabase Storage holds 0 files.
- **0.5 client errors:** a table `app_errors` with `report_client_error()` already exists (deduplicated per error per day, 500 a day). Phase 0 extends it (stack 1,000 chars, app version, per-device 5/hour limit, 14-day cleanup) instead of adding a second `client_errors` table.
- **0.6 results:** a `results_released` notification already exists; "My results" links and the group-size setting are new.
- **0.6 groups:** learners can already join open groups (`join_study_group`) and each group has `max_members`. A class-level switch for self-join and a default maximum group size are new.
- **1.3 video:** the `video` lesson block type already exists (Cloudinary/URL). YouTube-ID storage and tap-to-load are new.
- **2.1 push:** `push_subscriptions` already exists and push works today.
- **2.3 XP:** the Arena already awards `xp_reward` and has leaderboards; there is no `xp_events` table yet.
- **3.1 offline:** saving lessons offline and low-data mode already exist (`src/lib/offline`, Settings → low data). Offline quizzes/notes and the 50 MB cap are new.
- **Phase 4 notify():** `private.notify()` already funnels every notification (and triggers push), so new channels plug in there.
- **Translations:** interface text is inline in components; there is no translation file yet.
- **Database size:** the plan's 51 MB is from the Supabase usage page; `pg_database_size` reported 34 MB on 7 Dec (the usage page includes WAL/system overhead).
