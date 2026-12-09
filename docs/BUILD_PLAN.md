# ProfJero EduPro – Build Plan for Claude Code

_Dec 7, 2026 · ProfJero Digital Studio_ (transcribed from the PDF plan)

## How to use this plan

Work through the phases in order, one task per Claude Code session. Phase 0 protects what already works; nothing new ships until it is done. Every task must keep ProfJero EduPro inside the Supabase Free plan.

**Stack:** React app built with Vite 8, TanStack Query for data, Supabase (Postgres, Auth, Realtime, Storage) in project `nhfrjayhywzsfhacftdj`, hosted on Cloudflare Pages, installable as a web app (PWA with Workbox).

## Working rules for Claude Code

1. Read the repo first and write a short plan before changing code. Stop and ask if the plan touches more than one feature.
2. Every database change is a migration file in the repo. Test it on the staging project first, then production.
3. Take a database backup (`supabase db dump`) before any production migration.
4. New features go behind a feature flag in `platform_settings`, off by default, switched on by the admin in the Platform console.
5. No new paid service, no file stored per student, no new polling loop. Anything that adds requests per page load must justify them.
6. Row Level Security on every new table, with a test for learner, teacher and admin access. Learners are minors: no learner can read another learner's private data.
7. Test on a real Android phone in Chrome, an iPhone on iOS 15 or 16 if one is available, and a slow connection (Chrome DevTools "Slow 4G").
8. Small pull requests, one feature each, with a plain-English summary for the teacher.

## Free-tier guardrails

| Resource | Free limit | Now (7 Dec 2026) | Rule for every task |
|---|---|---|---|
| Database size | 500 MB | 51 MB | Store text, not files; cap text fields; delete expired data |
| File storage | 1 GB | 0 | Teachers only; students' uploads are read on the phone and discarded |
| Egress | 5 GB | 0.34 GB | Select only needed columns; cache; paginate |
| Log ingestion | 1 GB (dashboard) | 0.40 GB | Fewer requests: batch, cache, no tight polling |
| Monthly active users | 50,000 | 196 | No action |
| Realtime messages | 2 million | not measured | Subscribe only on pages that need live data |

## Definition of done for every task

- [ ] Works on Android Chrome, iPhone Safari and desktop
- [ ] Request count per page load is the same or lower (check the Network tab)
- [ ] RLS tested for learner, teacher and admin
- [ ] Migration applied on staging, then production, with a backup taken
- [ ] Feature flag in place and switched off until the teacher approves

## Phase 0 – Stabilize (do first, about 1 week)

Phase 0 fixes the iPhone and Android problems students report and cuts log volume roughly in half. No new features until every task here is done.

### 0.1 Staging project and backups
- Create a second free Supabase project named `profjero-staging` (the Free plan allows two active projects).
- Apply all existing migrations to it and seed it with test accounts: 1 admin, 2 teachers, 10 learners, 1 class.
- Point a Cloudflare Pages preview branch at staging using separate environment variables.
- Add a `scripts/backup.sh` that runs `supabase db dump` for schema and data into a dated file kept outside the repo.

### 0.2 iPhone white screen
Cause: Vite 8 builds for Safari 16.4 and newer by default, so older iPhones (stuck on iOS 15 or early iOS 16) cannot run the JavaScript and show a blank page.
- In `vite.config`, set `build.target` to `['es2020', 'safari14', 'chrome87', 'firefox78']`, or add `@vitejs/plugin-legacy` for iOS 12 to 16.3.
- Check the code for APIs that need newer Safari (`structuredClone`, `Array.prototype.at`, `findLast`, regex lookbehind, `Intl.Segmenter`) and add guards or polyfills.
- In `index.html`, add a small inline script (plain ES5) that listens for `error` and `unhandledrejection`. If the app has not mounted after 8 seconds, it shows a message: "This page could not load on your phone. Update iOS, or open the site in Chrome. [Reload]" and the iOS version.
- Service worker: make sure a new deploy replaces old cached files (`skipWaiting`, `clientsClaim`, clean up outdated caches) so students never get a broken mix of old and new files.
- Test in Safari on an iOS 15 simulator or BrowserStack's free trial.

### 0.3 Android "Unsafe app blocked"
Cause: some non-Chrome Android browsers package the site as an app built for old Android versions, which Android 15 and 16 block. Chrome installs it safely.
- In the Install dialog, detect Android browsers that are not Chrome (Samsung Internet stays supported). Show a banner at the top: "To install, open this page in Chrome" with a copy-link button and an `intent://` link that opens Chrome.
- Add a line under the Android steps: "If you see 'Unsafe app blocked', tap OK and install from Chrome instead."

### 0.4 Cut request and log volume
API gateway logs are 92% of log volume (about 7,300 requests a day). Target: under 3,500 a day at today's traffic.

| Source of requests | Requests / day | Change |
|---|---|---|
| Preflight (OPTIONS) checks | 2,200 | Falls automatically as total requests fall |
| `rpc/save_answer` | 888 | Keep answers in local storage; send in batches every 5 answers, on question change, on page hide and on submit. Keep the server timer authoritative |
| `notifications` count (HEAD) | 490 | Poll every 3 minutes only while the tab is visible, or use the existing Realtime connection |
| `courses`, `course_enrolments`, `profiles`, `platform_settings` | 620 | TanStack Query: `staleTime` 10 minutes, `refetchOnWindowFocus: false` app-wide |
| `live_sessions` | 340 | Fetch on the timetable and class pages only; `staleTime` 2 minutes |

- Extend the `my_context` RPC to return the dashboard bundle (profile, enrolments, classes, settings, unread count) in one call.
- Add `Cache-Control` headers for static assets in Cloudflare Pages `_headers` (hashed assets: 1 year, `index.html`: no cache).

### 0.5 Error and usage monitoring (free)
- Create a table `client_errors` (message, stack (first 1,000 characters), url, user agent, app version, created_at). Insert through a rate-limited RPC: at most 5 errors per device per hour. A scheduled job deletes rows older than 14 days.
- Add a Platform console page "Health" showing the 20 most common errors and the iOS/Android version split.
- Weekly: check the Supabase usage page and log the numbers in the budget table (section "Free-tier budget").

### 0.6 Navigation fixes from feedback
24% of surveyed students scored navigation 6/10 or lower, and the class discussion shows students cannot find scores or groups.
- Add a "My results" link on every assessment card and a "Results released" notification.
- Add a "My group" card on the class page, with "Join a group" when the teacher allows self-join and a teacher setting for the maximum group size.

## Phase 1 – Quick wins from student feedback (about 2 weeks)

Phase 1 delivers six features students asked for in the 28 November survey, plus extra attempts for students who lost one to a technical problem (1.7) and quiz integrity (1.8), each cheap on the free tier because it stores only text or links.

### 1.1 Grade history
- New learner page `/learn/grades/history`: every released result with date, assessment, score, percentage and class average, newest first.
- A line chart of percentage over time per course, drawn in the browser from the same query.
- One query with only the needed columns, paginated 20 at a time. No new table.

### 1.2 Summary notes (student-written)
- Table `student_notes`: id, owner_id, course_id, lesson_id (nullable), title (max 120 characters), body (max 20,000 characters), updated_at. RLS: only the owner reads and writes.
- Editor with autosave every 10 seconds of inactivity (not on every keystroke). Limit: 100,000 characters of notes per student in total (about 30 pages), enforced in the database.
- "My notes" page, searchable by title, filterable by course, and a "Notes" tab on each lesson.
- A "Listen" button reading the note aloud with the phone's built-in voice (shared component from 3.2).

### 1.3 Video lessons through YouTube
- Add a `video` block type to lessons storing only the YouTube video ID and an optional start time. Teachers paste a YouTube link; the app extracts the ID.
- Embed with `youtube-nocookie.com`, loaded only when the student taps the thumbnail (saves data on page load).
- Optional per-topic "Watch" list on course pages. Teachers upload videos to YouTube as Unlisted.

### 1.4 Group video calls through Jitsi
- Each study group gets a stable Jitsi room name generated from the group ID plus a random suffix stored on the group row.
- "Start group call" button for group members; posts "Call started" in the group chat with the link. Nothing else stored.
- "Schedule a group meeting" (requested in the survey): date, time and title stored on a `group_meetings` table; appears in each member's timetable (2.2).

### 1.5 Computing simulators (no backend)
Pure front-end tools under `/lab`, no database writes, so zero free-tier cost.
1. Logic gates: AND, OR, NOT, NAND, NOR, XOR with clickable inputs and a live truth table.
2. Machine cycle: steps a 3-instruction program (LOAD, ADD, STORE) through Fetch, Decode, Execute and Store, highlighting PC, MAR, MDR, the ALU and the three buses.
3. Number converter: binary, denary and hexadecimal, showing the working.

### 1.6 Teacher tools that save time now
- Bulk import questions into a bank from a CSV file (template provided): type, question, options, correct answer, marks, explanation. Validate every row before inserting; show the errors.
- Duplicate an assessment to another class.
- Results export to CSV for the gradebook.

**1.6 as built (behind `features.teacher_tools`, off by default; the results CSV export already existed, so it was skipped as agreed):** one database change (`20261208001400_teacher_tools.sql`).
- **Import questions from a CSV file** ("Import from CSV" on a question bank). A template with one example per type is made on the device. The file is read on the device and never uploaded or stored: comma, semicolon or tab separated (whichever the header row uses), UTF-8 with or without BOM, UTF-16, or the older Windows-1252 encoding Excel uses for "CSV (Comma delimited)", so £, °, – and curly quotes come through; quoted cells may contain commas, quotes and line breaks. Every row is checked and shown with its spreadsheet row number and plain-English problems; Import stays off until every row is right. `import_questions(bank, rows)` checks every row again, then adds them all in one request or none, and names the row in any error. At most `limits.question_import.max_rows` (default 200, editable in Usage limits & switches; the import can be switched off there too). File upload questions are not importable.
- **Duplicate an assessment** (on the Assessments list and in the assessment header) to one or more classes or courses the teacher can manage, including the same class for a resit or make-up. `duplicate_assessment` copies the settings (instructions, type, time, pass mark, attempts, shuffling, results settings, weight, integrity and pool) and the question list with order and marks; the copy is a draft with no dates; attempts, results, grants, penalties and lesson links are not copied. One request per copy.

### 1.7 Extra attempts for individual students
A teacher can give one student another attempt when a technical problem cost them theirs. In the CPU quiz, about 10 attempts were stuck at "In progress" and several students scored 0/30, which points to lost attempts rather than lost knowledge. Built after 1.1, before the rest of Phase 1.
- On an assessment's "Results & marking" tab, each student row gets a **Give another attempt** button. It opens a small form:
  - number of extra attempts (1 to 3, default 1);
  - optional new deadline for that student only, if the assessment has already closed;
  - optional extra time for that student, for timed tests and exams;
  - a required reason (for example "Network dropped during quiz"), max 200 characters;
  - a tick box: **Don't count the broken attempt**. The interrupted attempt is kept for the record but excluded from the score and from "best attempt".
- Select several students and grant attempts to all of them at once, for example when the whole class lost connection during a live test.
- Table `attempt_grants` (assessment_id, learner_id, extra_attempts, new_close_at, extra_minutes, reason, granted_by, created_at). Allowed attempts = the assessment's attempts + that student's grants. Checked on the server when an attempt starts, so it cannot be bypassed from a phone.
- A stuck "In progress" attempt can be closed by the teacher: **Close this attempt** submits it with the answers saved so far, or voids it.
- The student gets an in-app notification: "Your teacher gave you another attempt at <assessment>", with the new deadline if one was set.
- Every grant is shown on the student's row ("+1 attempt, 8 Dec, Network dropped") and in a log on the assessment, so you can see who gave what and why.
- RLS: only teachers of that class (and admins) can create grants. A learner can read only their own grants. DB tests cover learner, teacher, another class's teacher, and admin.
- Behind a feature switch (`features.extra_attempts`), staging first, released with the Phase 1 batch.
- Free-tier cost: a few rows per grant; no extra requests on normal page loads.

### 1.8 Quiz integrity, delivery modes and live monitoring
This task makes cheating harder, tells teachers when something suspicious happens, separates network problems from student actions, and lets the admin choose how quizzes are delivered. Everything runs on the phone or piggybacks on the answer saves from Phase 0, so it adds almost no requests. Built after 1.7.

**What a website can and cannot do** (state this on the teacher screen): a website cannot block screenshots or screen recording on phones, and iPhones do not allow full-screen mode for web pages. The platform discourages copying, records suspicious events and alerts the teacher. Flags are evidence for the teacher to judge, never an automatic penalty. No camera or microphone monitoring (costly, and invasive for minors).

**Integrity settings per assessment** (teacher chooses; admin sets the defaults):
- Shuffle question order and answer order for each student.
- Question pools: give each student N random questions from a bank, so neighbours see different papers.
- Block copy, cut, paste, text selection, right-click and printing on the quiz page.
- Watermark: the student's name and the time, faint across the questions, so a shared screenshot shows who took it.
- Full-screen request on Android and desktop. Leaving full screen counts as an event.
- Hide the questions when the student leaves the quiz page; they reappear on return.
- Warning on return: "You left the quiz (2 of 3). Your teacher can see this." After the limit the teacher chooses: warn only, or submit the attempt automatically.
  - "Warn only" is the default. "Submit automatically" carries a clear caution in the settings: phone calls, low-battery pop-ups and notifications can pull a student out of the quiz without them meaning to.
  - Brief leaves under 3 seconds (pulling down the notification bar, an accidental swipe) appear on the timeline but never count towards the leave limit. Leaves while offline never count either.
  - Students are told before they start (approved wording): "This quiz records when you leave the page or try to copy. Some phones limit what a website can detect, so your teacher reviews every flag. Flags are never an automatic penalty." When the teacher chose "Submit automatically", the last sentence is replaced by the limit.

**Event log per attempt** (table `attempt_events`: attempt_id, type, started_at, seconds, detail):

| Event | How it is detected | Counts against the student? |
|---|---|---|
| Left the quiz (switched app or tab) | Page hidden while online | Yes |
| Left full screen | Fullscreen exit | Yes |
| Copy or paste attempt | Blocked copy/paste event | Yes |
| Screen resized (split screen) | Large size change mid-quiz | Flag only |
| Connection lost | Device offline, or answer saves failing while the page is visible | No, marked "Network issue" |
| Rejoined after closing the app | New page load on the same attempt | Flag only |

- Events are buffered on the phone and sent with the batched answer saves, so no extra requests. Max 200 events per attempt; deleted after 90 days.
- Network issues show total minutes offline. The teacher sees "Network issue, 6 min offline" and a one-tap Give extra time / another attempt (uses 1.7). Answers typed while offline are kept on the phone and synced when the connection returns. A student never loses work by going offline: unsent answers stay on the phone (also if the page closes), are sent the moment the connection returns, and Submit refuses to hand in while answers are still unsent.

**Teacher alerts and live monitor:**
- Live results (like Socrative's live results table): while the teacher has the assessment open, one request every 20 seconds shows each student's question number, status (Answering, Offline, Left the quiz, Submitted) and flag count. It stops when the teacher leaves the page.
- Alert when a student passes the flag limit: in-app notification and phone push to the teacher, at most one per student per assessment every 10 minutes. No email for alerts (email stays for daily challenges in 2.1, opt-in only).
- Each attempt's review page shows the event timeline, with network issues clearly separated from student actions.

**Delivery modes** (admin chooses which modes teachers may use and the default; teacher picks one per assessment):
1. All at once (current): students move freely between questions, change answers, and submit once at the end.
2. One question at a time: each answer is submitted and locked before the next question appears; no going back. Optional instant feedback after each question (right/wrong plus the explanation), for practice quizzes.
3. Teacher-paced (later, Phase 2 — see 2.7): the teacher sends one question at a time to the whole class and sees answers arrive live. Uses Realtime only while the session runs.

- Table changes: `assessments.delivery_mode`, `assessments.integrity` (JSON of the settings above), `platform_settings` for the admin defaults and allowed modes.
- In one-question-at-a-time mode, the server accepts an answer only for the current question, so skipping ahead or going back cannot be forced from the phone.
- RLS and tests: learners can write events only for their own open attempt; only the class's teachers and admins can read events. Tests for each delivery mode, shuffle per student, the flag limit, and network events not counting against the student.
- Free-tier cost: about 2 to 10 small event rows per attempt; the live monitor costs one request per 20 seconds only while a teacher watches.
- Built in three steps behind one switch, `features.quiz_integrity`: **1.8a** integrity settings, question pools (drawn from the assessment's own questions), the event log and timeline; **1.8b** one question at a time; **1.8c** live monitor (teachers only, only while the tab is visible, its own switch, at least 20 seconds between requests) and alerts.

**1.8b as built (behind `features.quiz_integrity`; migration `20261208001500_one_at_a_time.sql`):**
- The delivery is part of the assessment's integrity settings (`integrity.delivery`: `all_at_once` default or `one_at_a_time`; `integrity.instant_feedback`), so it is copied into the attempt at start and copied by Duplicate. No separate `delivery_mode` column. The admin's `integrity.defaults` holds the allowed modes (`allowed_delivery`) and the default; a mode no longer allowed falls back to the default when an attempt starts.
- `answer_current(attempt, question, response, events, offline_seconds)`: one request per answered question. It accepts only the current question, marks it, locks it and returns the next question (plus right/wrong when the teacher allows it: explanation always, the correct answer only with "Show correct answers"). A resend of the last answer returns the same reply and changes nothing. `save_answer` refuses other questions; batched drafts for other questions are ignored.
- `get_attempt` gives the student only the questions answered so far and the current one. Teachers see the whole paper.
- Owner's additions (8 Dec): waiting offline for the next question is added back to the timer (max 10 minutes per attempt, never more than the time since the last answer) and shown on the teacher's timeline as a network issue ("Waiting for the next question · N added to the timer"), never a flag. An empty answer asks "Leave this question blank? You can't come back to it." When time runs out, the typed answer on the current question (kept as a draft) is submitted.
- Switch off: every attempt is all at once, as before.

**1.8c as built (migration `20261208001700_live_monitor.sql`; owner's decisions 8 Dec):**
- **Live monitor** behind `features.live_monitor` (off by default): a Live tab on the assessment for its teachers and admins. `live_monitor(assessment)` returns one row per student (latest attempt): status, progress ("Question 7 of 10" or "6 of 10 answered"), flags and whether over the leave limit, offline time, last contact, time left. No answers. One request every 20 s (`limits.live_monitor.interval_seconds`, never under 15), only while the tab is open and the page visible; pauses after 60 min without a tap (`pause_minutes`) with "Still watching?". The server skips calls under 15 s apart per teacher per assessment (`private.monitor_calls`, not reachable through the API). "No contact for N min (offline or phone closed)" after 3 min without a save: a website can't tell which. "Give extra time" opens the 1.7 dialog.
- **Alerts** (`limits.integrity_alerts`, off until the admin switches it on; needs `features.quiz_integrity`): when a student goes over the leave limit (a new counted leave), and when a quiz is submitted automatically. To the assessment's creator and the class's teachers (or the course's instructors) — not school admins, never the student. In-app notification, which goes to phones through the existing push. At most one per student per assessment every 10 min (`minutes_between`); automatic submission always alerts. "Alert me" per assessment (`assessments.alert_teachers`, on by default). Network events never alert.
- Students' phones send nothing new: `save_progress` (now a wrapper around `private.save_progress_base`) records last contact and raises alerts.

### 1.8e Quiz pages for "All at once" quizzes (added 8 Dec, Release A)
Behind `features.quiz_pages` (off by default; off = the screen as before). Migration `20261208001600_quiz_pages.sql`.
- **Pages:** `assessments.questions_per_page` = 1, 5 (default), 10 or 0 (all). Previous / Next and "Page 2 of 4"; students move freely and change answers until they hand in. Answers save exactly as before (moving page sends what's waiting). Duplicate keeps the setting.
- **Question panel:** a grid of numbers; tapping one jumps to its page and question. Beside the questions on computers; on phones it opens from a "Questions" button.
- **States with colour and a symbol:** Answered = green ✓, Not answered = grey, Marked for review = amber 🚩, questions on this page = outlined. Each state is also named for screen readers.
- **Mark for review** (not "flag", to avoid confusion with integrity flags) on each question; kept on the phone only, survives a reload, never sent to the server.
- **Hand-in check:** "3 unanswered: 4, 11, 17" and the marked-for-review numbers, each tappable to jump back; "Go back" / "Hand in anyway".
- One question at a time (1.8b) is unchanged.

### 1.8d Flag details and teacher-applied penalties
Behind the same switch, `features.quiz_integrity`. Built after the 1.8a release and before 1.9.

1. **Clear flag details for the teacher.** Tapping a student's flags opens a plain-language list of each event — what they did, at what time, on which question and for how long (e.g. "Left the quiz at 10:14 for 45 seconds, on question 7") — with totals at the top. Network issues are shown separately as "not the student's fault".
2. **Teacher-applied penalties, never automatic:** deduct marks (a number), score the attempt as zero, don't count the attempt (reuses 1.7), or remove one remaining attempt. A typed reason is required for every penalty.
3. **Safeguards:**
   - The student sees the penalty and its reason beside their score (and in Grade history).
   - The teacher can undo it.
   - Every penalty and undo goes in the audit log.
   - The score can't go below zero.
   - Network events and leaves under 3 seconds can't be used as the reason.
4. **Owner's decisions (8 Dec):** the student is notified in the app with the reason (no phone push); before results are released the student sees the penalty and its reason but no marks (not the score before or after, not the marks deducted, not "scored as zero"), marks appear on release (migration `20261208000900`); undoing needs a reason too; penalties already given stay in force if the switch is turned off (admins can still give new ones while it is off, teachers need it on; undo always works).
5. **Settings apply only to attempts started after the switch goes on.** Each attempt keeps a copy of the settings in force when it starts (`assessment_attempts.integrity`). Switching the feature on, or a teacher changing the settings mid-quiz, never changes an attempt already running. Switching it off stops recording at once.
6. **How it is built (migration `20261208000800`):** `attempt_penalties` (read: the student's own, or the assessment's teachers and admins; writes only through `apply_penalty` / `undo_penalty`); `assessment_results.raw_score` keeps the marked score; `attempt_events.question_no`; `attempt_flags()` for the details dialog. A penalty needs at least one counted flag; "remove one attempt" is refused when the student has none left.

### 1.9 Pagination for every data table
Every table on the platform shows one page at a time instead of loading every row: less data on phones, lower egress.

- One pager in the shared `DataTable`: Previous / Next, "1–25 of 140", the page number kept in the address so Back works.
- Lists that grow (users, students, courses, results, submissions, question banks, subscriptions, support, attendance, reports) fetch only the current page from the server; their search and sort move to the server too. Short fixed-size lists page on the phone.
- No extra requests per page load. Lab, lesson and code tables (truth tables, practicals) are content, not data lists, and stay as they are.
- Built right after 1.8a, starting with the admin and teacher lists, in small pull requests (one area each) through staging. No feature switch: it changes how lists load, not what users can do.

**Owner's decisions (8 Dec 2026):**
1. 25 rows a page. The total comes back in the same request as the page (no extra request). CSV export still exports every row.
2. Whole-class forms (attendance, score entry, the class roster) stay on one page, because a teacher saves a whole class at once. Classes are large (Ctrl+Alt+Learn has 133 students), so these forms get a quick name search that jumps to a student, and the Save button stays within reach (sticky at the bottom on phones).
3. Notifications and Grade history keep "Load more"; the Audit log moves to numbered pages.
4. Lab and lesson content is left alone.

**Order:** 1.9a admin lists → 1.9b teacher lists (database changes for `my_students`, `assessment_results_overview`, `assignment_submissions_overview`; ticked students on quiz Results stay ticked across pages) → 1.9c school lists (`school_people` needs a database change) and the whole-class name search and sticky Save → 1.9d learner lists, paged on the phone.

**1.9a as built:** shared `src/lib/paging.ts` (`usePagedQuery`, `useClientPage`, page in the address) and `Pager`, used by `DataTable` and card lists. Paged on the server: Users, Teachers, Courses, Assessments, Assignments, Certificates (search now waits until typing stops), Live classes, Subscriptions, Support, Contact inbox, Audit log. These lists used to stop silently at 200 or 300 rows; now every row can be reached. Paged on the phone (already one small request): Schools tabs, Arena. One small database change: `admin_list_users` gains a role filter (`20261208001000_admin_list_users_role.sql`) so the Teachers table pages on the server instead of loading 200 users and filtering on the phone.

**1.9b as built:** one database change (`20261208001100_teacher_lists_paging.sql`): `my_students`, `assessment_results_overview` and `assignment_submissions_overview` take an optional page and name search and return the total with the page; without a page size they return everything, which CSV export uses. Quiz results are paged by student, so a student's attempts stay together; students who haven't finished come first. The summary badges (submitted, need marking, average; to mark, graded, missing, late) are counted over the whole list on every page. Paged on the server: Students (search on the server), quiz Results and assignment Submissions (each with a "Find a student" box; ticked students stay ticked across pages and searches, with a "Clear ticks" link), Assessments and Assignments lists (the "to mark" counts now load for the page only), Lessons (search on the server; the old 300-lesson cap is gone), questions in a bank (type filter on the server), Live classes "Past & cancelled" (loads only when that tab is opened; the 200-session cap is gone). Paged on the phone: My courses, Question banks. Left alone: Classes (grouped by school), Resources and Announcements (short), Gradebook (whole-class form, 1.9c).

**1.9c as built:** one database change (`20261208001200_school_people_paging.sql`): `school_people` takes an optional page and search and returns the total; class names are worked out for the page only. The search covers name and student number, and email only for school and platform administrators (teachers are never shown emails, so they cannot search by them either). School Students and Teachers page on the server with that search and "Export all"; School courses page on the server. Whole-class forms stay on one page, as decided: Roll call, Score entry and the class Students tab already had a name search (from R4); now the search row stays under the header while scrolling, and after you mark or score a student found by search, the search clears and the cursor returns to it for the next name (type a name, Enter, type the score, Enter). Roll call has a Save bar that stays above the phone's bottom navigation, showing "40 of 133 marked · 3 not saved yet"; Score entry, which saves each score as you go, has the same bar showing "entered", saving / all saved / not saved, and Release. The school class page's student list gets a "Find a student" box.

**1.9d as built:** no database change. Paged on the phone (25 a page, the page kept in the address so Back works, one page number per tab): Assessments (To do, Completed & closed), Assignments (To do, Submitted, Graded), My Learning (In progress, Completed, Left) and Certificates. Notifications and Grade history keep "Load more", as decided. Left alone: Classes and Resources (short, grouped lists), lab and lesson content. Also in this release: the roll-call fix (marks made before the day's saved register arrived on a slow connection were wiped when it arrived; the register now waits for it). That bug is on production before this release.

**1.9e Marking filters (asked for by the owner on 8 Dec, as built):** one database change (`20261208001300_marking_filters.sql`): `assessment_results_overview` and `assignment_submissions_overview` take a filter (`p_show`) and a sort (`p_sort`); unknown values fall back to the default; access checks unchanged; the summary badges still count the whole quiz or assignment. Quiz Results: Show (Everyone, Needs marking, Submitted, Not started or in progress, Flagged when integrity is on) and Sort (Needs marking first — the default, longest waiting first — Name, Latest submitted, Highest score, Lowest score), both kept in the address; the "need marking" badge is a shortcut to the filter. Marking a quiz attempt: answers still to mark come first under "To mark (n)", with their question numbers from the paper; a bar shows how many are left and "Next student to mark" (one small request, only when pressed). Assignment Submissions: Show (Everyone, To mark, Graded, Missing, Late, Returned) and Sort (To mark first — the default, longest waiting first — Name, Latest, Highest, Lowest score); the marking dialog has "Save & next to mark". No switch: it changes the order and adds filters on existing teacher pages, like paging.

## Phase 2 – Engagement (about 3 weeks)

Phase 2 gives students a reason to return daily (challenges, reminders, XP) and gives teachers insight without extra work, using notifications that cost nothing per message.

### 2.1 Scheduled daily challenges
Build on the existing Challenge Arena (`/arena`, `/teach/challenges`).
- Add `publish_at` and `close_at` to challenges. A challenge is visible when `now()` is between them, so scheduling needs no background job.
- Teacher screen "Schedule challenges": a calendar to queue a challenge for each day, pulling 5 to 10 questions from a bank, with a "fill the next 2 weeks at random from this bank" button.
- Students: a "Today's challenge" card on Home, one attempt per day, a streak counter, and a class leaderboard for the week.

**Notifications, cheapest first:**
1. In-app notification row when a challenge opens (created by the job below).
2. Web push (free, VAPID keys): works on Android Chrome and desktop, and on iPhone only when the app is installed to the Home Screen on iOS 16.4 or newer. Table `push_subscriptions` (endpoint, keys, user_id). Ask permission after a student completes their first challenge, not on first visit.
3. Email, opt-in only, through Brevo's free plan (300 emails a day). One email per student per day at most, sent in one batch at 6:00 GMT for challenges opening that day. If opted-in students exceed 250, switch to a weekly digest automatically.

**Sender job:** `pg_cron` runs every day at 05:55 GMT, calls a Supabase Edge Function with `pg_net`. The function finds challenges opening today, writes in-app notifications, sends web pushes and the email batch, and records a `sent_at` so nothing sends twice. Brevo and VAPID keys are Edge Function secrets, never in the front end.

### 2.2 Timetable and reminders
- Personal timetable view combining live classes, group meetings (1.4), assessment deadlines and daily challenges, from existing tables plus a small `personal_events` table (title, start, end, repeat weekly yes/no). Maximum 50 personal events per student.
- Reminders 30 minutes before live classes and 24 hours before deadlines, delivered by the same daily or hourly job through in-app and web push only (no email).

### 2.3 XP and rankings
- Extend the existing Leaders board. XP for: lesson completed (10), challenge completed (10, +5 if all correct), assessment submitted (20), helpful answer in discussion (5, when marked helpful by teacher or asker).
- Store XP as rows in `xp_events` (user_id, reason, points, created_at) and a weekly total per class in a view. A monthly job rolls up and deletes event rows older than 90 days to keep the table small.
- Weekly and all-time boards per class. Students can hide their name from public boards.

### 2.4 Revision from mistakes
- After results are released, every question a student got wrong goes into `revision_items` (user_id, question_id, due_on, interval_days, ease).
- "Revise" card on Home: up to 10 due items a day. Correct answer: double the interval (1, 2, 4, 8, 16 days). Wrong answer: back to 1 day. Items answered correctly at 16 days are removed.
- Shows the question's explanation after each answer.

### 2.5 Teacher question analytics
- On each assessment's "Results & marking" tab: per question, the percentage correct and, for multiple choice, how many picked each option, for example "60% chose MAR instead of PC".
- Computed by one RPC on demand when the tab opens, not stored.
- "Reteach list": the 5 questions with the lowest percentage correct, with a button to add them to a daily challenge.

### 2.6 Mock exams
- Use the existing Exam type with: sections (Objective, Theory), a strict timer, one attempt, results released by the teacher on a set date.
- A "WASSCE-style" template: 40 objective questions plus a theory section. Teachers write the questions or use ones they are allowed to use; do not copy WAEC past papers into the platform without permission.
- Readiness from mock results feeds the curriculum dashboard in 3.4.

### 2.7 Live class activities (ideas from Socrative)
Three quick activities for live lessons, all using Realtime only while the teacher has the activity running. (Not built yet.)
- Teacher-paced quiz: the delivery mode reserved in 1.8. The teacher sends one question at a time and sees a live bar chart of answers; reveal the correct answer when ready.
- Quick question: one multiple-choice, true/false or short-answer question asked on the spot, without preparing a quiz. Results show live; nothing is saved after the lesson unless the teacher keeps it.
- Exit ticket: at the end of a lesson, students answer "How well did you understand today's lesson?" (1 to 4), one question from the teacher, and "What should we go over again?". Results feed the teacher's reteach list (2.5).
- Team race: a quiz played in the class's study groups; each group's progress bar moves as members answer correctly, shown on the projector. Uses the existing groups.
- Free-tier cost: Realtime messages only during an activity (about 1 message per student per question); results stored as normal attempt rows.

## Phase 3 – Bigger builds (about 4 to 6 weeks)

Phase 3 builds the features that set ProfJero EduPro apart: working offline, the study companion with listening, and curriculum-linked readiness. All of them run on the phone or reuse existing data, so they stay free.

### 3.1 Offline mode
- "Download for offline" on each lesson and course: the service worker caches the lesson's text blocks and images (videos stay online). Show the download size first and a "Downloaded" badge.
- Offline quizzes: practice quizzes and daily challenges can be answered offline. Answers queue in IndexedDB and sync when back online. Timed assessments, tests and exams stay online-only so results stay fair.
- Offline notes: summary notes (1.2) editable offline, synced with last-edit-wins and a "conflict" copy if both changed.
- "Low data mode" setting: no images until tapped, no auto-loading videos, smaller page sizes.
- Storage cap: 50 MB of offline content per device, oldest removed first, shown in Settings.

### 3.2 Study companion (upload notes, listen, revise)
**Upload limits:** PDF, DOCX or TXT only, at most 2 MB per file, 3 uploads per student per day (counted on the server in `upload_quota`, reset daily).
- The file never leaves the phone. Text is extracted in the browser (pdf.js for PDF, mammoth for DOCX) and only the text is saved, capped at 30,000 characters, in `study_docs` (owner_id, title, text, created_at). Maximum 5 documents kept per student; the student deletes one to add more.
- Scanned PDFs or photos with no text show: "We could not read text from this file. Try a typed copy." (Photo text recognition comes later; it is too heavy for low-end phones now.)
- **Listen:** read aloud with the phone's built-in voice (Web Speech API `speechSynthesis`). Split into sections by heading or every ~1,500 characters. Play, pause, next and previous section, speed 0.75x to 1.5x, and resume where the student stopped (saved locally). Pick an English voice, preferring `en-GB` or `en-NG` when available. iPhones need the first play to start from a tap.
- **Key points (free, no AI):** an extractive summary in the browser that picks the 5 to 10 most important sentences by word frequency and headings, labelled "Auto-picked key sentences". Real AI summaries come in Phase 4.
- **Flashcards:** students turn any highlighted sentence into a flashcard that joins their revision queue (2.4).
- Copyright notice at upload: "Upload only your own notes or materials your teacher shared." Documents are private to the uploader.

### 3.3 Question drafts from lesson notes (teachers)
- In a question bank, "Draft questions from text": the teacher pastes lesson text; the app suggests fill-in-the-blank and true/false items from key sentences (rule-based, free).
- AI-written multiple-choice drafts with explanations come in Phase 4. Drafts are never saved to the bank until the teacher edits and approves each one.

### 3.4 Curriculum and WASSCE readiness
- Tag lessons and bank questions with curriculum strands and sub-strands from the existing Curriculum Library (`/curriculum`). Bulk tagging screen for teachers.
- Learner "Readiness" page: percentage correct per strand from assessments, challenges and revision, as green, amber or red, with "Revise this" links.
- Teacher view: the class's weakest 5 strands. Computed by an RPC on demand; nothing extra stored.

### 3.5 Teacher–student messaging (with safeguards)
Learners are minors, so messages follow school-safe rules.
- Only learner-to-teacher and teacher-to-learner threads within the same class. No learner-to-learner private messages.
- Text only, max 1,000 characters, 30 messages per learner per day. No images or files.
- Every thread is visible to platform admins and school admins (stated in the app). A "Report" button on every message.
- Teachers set office hours; messages outside them show "Your teacher will reply during office hours."
- Realtime subscription only while a thread is open; otherwise the unread count comes with `my_context`.
- Messages older than 180 days are deleted by a monthly job.

**Friends chat is not in this plan.** Private learner-to-learner chat with minors needs moderation the platform cannot staff yet. Study-group chats created by teachers (already in the platform) cover the need; revisit with funding.

## Phase 4 – After funding

Phase 4 holds the features that need paid services. Build the switches now (feature flags, a provider setting) so each can be turned on without rewriting the feature.

| Feature | Why it waits | What to prepare now |
|---|---|---|
| AI summaries of uploaded notes | Needs a paid or rate-limited AI API | Keep 3.2's "Summary" area with the extractive version; one Edge Function `summarize` with a per-student daily quota of 3 |
| AI question drafts with explanations | Same | Reuse 3.3's draft-review screen; drafts never auto-publish |
| Server-generated voices (natural Ghanaian English, downloadable audio for offline) | Text-to-speech API cost and audio storage | `tts_provider` setting: `device` now, `server` later; cache audio only for teacher-approved lessons, in Cloudflare R2 or Supabase Storage |
| WhatsApp and SMS reminders, weekly parent progress | Per-message cost | Store an opt-in phone number and parent contact with consent; notifications go through one `notify()` function so new channels plug in |
| Local languages (Twi, Ewe, Ga) | Needs translation quality checked by native speakers | Keep all interface text in a translation file from Phase 0 onwards |
| Play Store app (Trusted Web Activity) | One-off Google developer fee | Keep the manifest and icons valid; package with Bubblewrap when ready |
| Supabase Pro | $25 a month | Upgrade when any free limit passes 80% for two weeks running |

## Free-tier budget

At 500 active learners, Phases 0 to 3 should use about 10% of the 500 MB database in normal use, and no more than about 35% even if every student fills every cap, because only text is stored and old rows are deleted. Estimates assume 500 learners; check them against real usage after each phase.

| Feature | Main cost | Estimate at 500 learners | Cap that protects it |
|---|---|---|---|
| Summary notes (1.2) | Database | about 15 MB typical; 50 MB if every cap is filled | 100,000 characters of notes per student in total |
| Study companion text (3.2) | Database | about 20 MB typical; 75 MB if every cap is filled | 30,000 characters per document, 5 kept per student, 3 uploads a day |
| Messaging (3.5) | Database, Realtime | about 10 MB | 30 messages a day per learner, 180-day deletion |
| XP and revision rows (2.3, 2.4) | Database | about 10 MB | 90-day roll-up, items removed when learned |
| Client errors (0.5) | Database | under 1 MB | 5 per device per hour, 14-day deletion |
| Video (1.3) | none | 0 | YouTube hosts the files |
| Simulators (1.5) | none | 0 | Front end only |
| Daily challenge emails (2.1) | Dedicated Gmail account over SMTP (smtp.gmail.com:465) | up to 400 a day | Opt-in with a confirmation link; above the cap, those emailed least recently go first |
| Offline mode (3.1) | Egress | +0.5 to 1 GB a month | Download once, cached on the phone, 50 MB cap |

## Weekly monitoring checklist

- [ ] Supabase usage page: write down database size, egress, log ingestion, realtime messages
- [ ] Platform console Health page: top errors and any new iPhone or Android problems
- [ ] Requests per day in the API logs (target under 3,500 at today's traffic, rising no faster than active users)
- [ ] Any limit above 60%: find the cause before adding features; above 80% for two weeks: plan the Pro upgrade

## Prompts to paste into Claude Code

Start with prompt 0 once, then run one prompt per task (for example "Phase 1, task 1.2"), reviewing each pull request before the next.

**Prompt 0 – set up the project rules (once)**

> Read docs/BUILD_PLAN.md. Create or update CLAUDE.md in the repo root with the "Working rules for Claude Code", the "Free-tier guardrails" table and the "Definition of done" from the plan. Then explore the repo and write docs/ARCHITECTURE.md: folder structure, how data is fetched (TanStack Query setup), Supabase tables and RPCs used by the front end, the service worker setup, and the Vite config. Do not change any app code yet. List anything in the plan that does not match the code.

**Prompt for each Phase 0 task**

> We are doing Phase 0, task <0.x> from docs/BUILD_PLAN.md. Follow CLAUDE.md. First write a short plan: files to change, migrations, how you will test it, and the expected change in requests per page load. Wait for my OK. Then implement on a new branch, apply any migration to the staging Supabase project only, and give me a plain-English summary plus the steps for me to test on Android Chrome and iPhone Safari.

**Prompt for each feature in Phases 1 to 3**

> We are building Phase <n>, task <n.x> from docs/BUILD_PLAN.md. Follow CLAUDE.md. Before coding, show me: the database changes (tables, columns, caps, RLS policies, cleanup jobs), the screens for learners, teachers and admins, the feature flag name, and a free-tier estimate at 500 learners compared with the plan's budget table. Wait for my OK. Then build it behind the feature flag (off by default), add RLS tests for learner, teacher and admin, apply migrations to staging only, and list the manual test steps.

**Prompt to release a finished task to production**

> Task <n.x> passed testing on staging. Run scripts/backup.sh against production, apply the migration to production, deploy, and confirm the feature flag is still off. Then show me the request count for the main pages and the database size, so I can update the weekly monitoring numbers.

### Course bin (as built, staging) — `features.course_delete`, off by default
- Platform admins only. "Delete course" on the course editor and in Admin › Courses; the confirm box shows what would be lost and needs the course name typed.
- The course goes to a bin: archived and hidden from learners, its teachers and visitors at once (RLS, `is_enrolled`, `my_context`). Its lessons, quizzes and assignments close.
- Admin › Courses › "Deleted (bin)": Restore (back to its earlier status) or Delete now. The nightly `pje-usage-cleanup` job removes courses binned more than 30 days ago (even if the switch is later turned off).
- Certificates survive deletion (`course_id` set to null); verification still works.
- Migrations 20261208001800, 001900 and 002000 (class pages); tests `tests/db/zz_phase1_course_bin.test.mjs` and the "Course bin" browser test.

### 1.2 as built (staging) — `features.summary_notes`, off by default
- **Notes** (`student_notes`): only the student who wrote a note can read or change it, not teachers or admins. Notes can belong to a lesson, a course, or nothing (general notes). Caps are enforced in the database and editable in Usage limits & switches: 100,000 characters per student, 20,000 per note. Shortening or deleting is always allowed.
- A note keeps its course's name. If the course is removed (course bin), the note stays as "From a removed course: …".
- **My notes** (`/learn/notes`): titles only, 20 per page, search by title, filter by course / general / removed. The note text loads when a note is opened. A "My notes" menu link appears while the switch is on.
- **Lesson page**: a "Lesson | My notes" switch for enrolled students. The notes load only when that tab is opened.
- **Editor**: plain text. It saves after 10 s without typing, and also when the student leaves the page, switches app or comes back online. Unsaved text is kept on the phone until the server has it, and is put back if the page was closed. A title is made from the first line if none is typed.
- **Listen** (shared `ListenButton`, for 3.2 too): the phone's own voice, with Pause / Resume / Stop and 0.75× / 1× / 1.25×. It chooses en-GB if the phone has it, otherwise any English voice. The speed is remembered on the phone. The text is read in sentence-sized pieces, which works around Chrome stopping long speech and Android's unreliable pause.
- **Key points** (`lesson_key_points`): the course's teachers write them in the lesson editor (plain text, up to 2,000 characters). They are shown at the end of the lesson with Listen and "Copy to my notes", and readable by whoever can read the lesson. They come in the same request as the lesson content, so there are no extra requests.
- Not included yet: Key points in "Save for offline" copies, and editing notes fully offline (task 3.1).
- Migration 20261208002100. Tests: `tests/db/zz_phase1_summary_notes.test.mjs` (6), `src/test/notes.test.ts` (6), and the browser test "1.2 Summary notes".

### 1.3 as built (staging) — `features.video_lessons`, off by default
- **No video uploads, ever (not behind the switch).** A Video block always takes a YouTube, Google Drive or Vimeo link, for teachers and admins alike. The upload boxes do not offer or accept video files, and the upload worker refuses video file names and never signs video formats, so Cloudinary refuses a renamed video too. Videos uploaded before keep playing and can be re-saved. The switch controls the Videos tab on course pages and the database's check that new video URLs are YouTube, Drive or Vimeo.
- **What is stored:** `{source: 'youtube', id, start?, end?}`, `{source: 'drive', id}` or `{source: 'vimeo', url}`, plus caption and transcript. A database trigger (`private.guard_video_block`) checks the IDs, keeps start and stop (YouTube only, 0–24 h, stop after start), and drops anything else.
- **Link reader** (`src/lib/videoLinks.ts`): YouTube watch / youtu.be / m. / music. / shorts / live / embed links, with `t=` or `start=`. Drive `file/d/…`, `open?id=` and `uc?id=` links; folders are refused with a clear message. Vimeo as before.
- **Editor:** paste a link and see "YouTube video found · starts at 1:30" or the reason it was refused. YouTube links get Start at / Stop at boxes. The two help texts (YouTube Unlisted; Drive "Anyone with the link — Viewer") are shown under the box.
- **Student:** a YouTube thumbnail (i.ytimg.com, about 20 KB) with a play button; for Drive and Vimeo a plain placeholder. Nothing from youtube.com, youtube-nocookie.com, Drive or Vimeo loads before the tap. In low-data mode not even the thumbnail loads. Offline: "This video needs the internet".
- **Videos tab** on the course page lists every video by topic; it loads (one request) only when the tab is opened, and each entry opens the lesson at that video.
- `drive.google.com` added to the site's frame-src.
- Migration 20261209000100. Tests: `tests/db/zz_phase1_video_links.test.mjs` (7), `src/test/videoLinks.test.ts` (27), and the browser test "1.3 Video lessons".

### 1.4 as built (staging) — `features.group_calls`, off by default
- **Who:** group leaders (and the group's creator), the class or course teacher and admins can **Start group call**. Any member can **Join call** while a call is running (2 hours after it starts, or until a leader or teacher taps End call).
- **Where:** the call opens on meet.jit.si in a new tab, or in the Jitsi Meet app on phones, with microphone and camera off (`#config.startWithAudioMuted=true&config.startWithVideoMuted=true`). meet.jit.si asks the first person in a new call to sign in (Google, GitHub or Facebook) as moderator; everyone else waits in the lobby until then.
- **Before joining:** "Calls are for study. Your teacher can see when calls start. Don't share the link outside your group."
- **Privacy:** one room per group, `ProfJeroEdu-Group-` plus 16 random characters, kept in `private.group_call_rooms` and returned only by `public.group_call()` / `start_group_call()` to members, leaders, the teacher and admins. Leaders or the teacher can make a new link if it was shared. Starting posts one message in the group chat (at most once per 15 minutes), which the teacher can read. No call history, join lists or recordings are stored.
- **Requests:** none on the group page; one RPC when someone taps Start or Join.
- **meet.jit.si and embedding:** meet.jit.si's own config has `disableIframeAPI: true`, and its message reads "Embedding is only meant for demo purposes, so this call will disconnect in {{timeout}} minutes". So group live classes (Round 4) now always open in a new tab too, with microphone and camera off; the "Hold the call inside ProfJero Edu" option is removed for groups. Teacher live classes that use "Hold the class inside" on meet.jit.si have the same limit, but they are unchanged until the owner decides.
- Migration 20261209000200. Tests: `tests/db/zz_phase1_group_calls.test.mjs` (5), `src/test/groupCall.test.ts` (2), and the browser test "1.4 Group calls".
- **Teacher live classes (owner's decision, Release B):** every live class now opens in a new tab (or the provider's app), never inside the site, and Jitsi classes open with microphone and camera off. The "Hold the class inside ProfJero Edu" option is gone; sessions saved with it ticked also open in a new tab. The in-app Jitsi room component was removed.

### 2.1 as built (staging) — `features.daily_challenges` and `features.challenge_email`, off by default
- Migration `20261210000100_daily_challenges.sql`. Tables `daily_challenges`, `daily_challenge_attempts`, `learner_prefs`, `class_challenge_settings` (RLS: students see their class's challenges once open and only their own attempts and prefs; teachers and admins manage through RPCs). Private `email_outbox` (no address or text stored, deleted after 30 days) and hashed `email_tokens`.
- Teacher › class › Challenges: fill up to 14 empty days from one bank (5–10 auto-marked questions each, 06:00–21:00, weekends optional), list with who took part, delete, class email switch, board.
- Learner: Home card (one small request while the switch is on), `/learn/challenges/:id` (one hand-in, server marking, answers and explanations after), class tab "Challenge board" (top 10 + "You’re 23rd this week", "First I." names, Hide my name). Practice only: no assessment attempts, grades or score entries.
- Emails: Settings › Notifications → confirmation email → `/email/confirm`. Every email has `/email/unsubscribe` (tap to confirm) and RFC 8058 one-click headers (`/api/email/unsubscribe`). Cap `limits.email.platform_day` (default 400) counted in the database; rotation by `last_emailed_at`. Needs `limits.email.enabled` (Usage limits › Challenge emails (Gmail)) as well as the switch.
- Sending: `private.challenge_tick()` runs inside the existing 5-minute job (notifications at opening, queue, one batch of 25 to the worker `/api/email/send`). Worker `api/src/email.ts` speaks SMTP over `cloudflare:sockets` with TLS. Secrets `GMAIL_USER`, `GMAIL_APP_PASSWORD`; the database needs `private.app_config` `api_url` and `worker_secret` (same value as the worker's `WORKER_SECRET`). Admin check (sends nothing): Usage limits › Check Gmail connection.
