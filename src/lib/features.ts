import { usePublicSettings } from '@/features/administration/settings';
import { useAuth } from '@/features/authentication/AuthProvider';

/** Phase 1+ feature switches (`features.<name>` in platform_settings, off by default).
 *  They arrive with my_context, so checking one costs no extra request. */
export const FEATURES = {
  quiz_integrity: { name: 'Quiz integrity', task: '1.8a', description: 'Question pools, copy blocking, watermark, leave warnings, and a timeline of what happened in each attempt for teachers. Events ride on the answer saves: no extra requests; 2–10 small rows per attempt, kept 90 days.' },
  quiz_pages: { name: 'Quiz pages', task: '1.8e', description: 'All-at-once quizzes in pages (teacher picks 1, 5, 10 or all per page), a question panel, Mark for review (kept on the phone) and a hand-in check listing unanswered questions. No extra requests.' },
  live_monitor: { name: 'Live monitor', task: '1.8c', description: 'A Live tab for teachers while a quiz runs: each student’s progress, flags, connection and time left. One request every 20 seconds, only while a teacher has the tab open and visible; pauses after 60 minutes without a tap. Nothing extra from students’ phones.' },
  summary_notes: { name: 'Summary notes', task: '1.2', description: 'Students write their own notes (My notes, and a My notes tab on each lesson), with autosave after 10 seconds of no typing and a Listen button using the phone’s voice. Teachers add Key points to each lesson, shown at the end with Listen and “Copy to my notes”. Only the student can see their notes. Text only; capped per student in Usage limits & switches. No extra requests on lesson pages.' },
  video_lessons: { name: 'Video lessons', task: '1.3', description: 'Videos in lessons come only from YouTube, Google Drive or Vimeo links; only the video ID is stored. Students see a thumbnail and the player loads when they tap (nothing from YouTube before that). YouTube videos can start and stop at set times. A Videos button on the course page lists every video by topic. (Video file uploads are blocked for everyone whether or not this is on; videos already uploaded keep playing.)' },
  group_calls: { name: 'Group calls', task: '1.4', description: 'Study-group leaders and the class teacher start a call on meet.jit.si; members join in a new tab or the Jitsi Meet app, with microphone and camera off. Starting posts one message in the group chat so the teacher can see it. The link is private to the group. Nothing is loaded until someone taps; no call history is stored.' },
  daily_challenges: { name: 'Daily challenges', task: '2.1', description: 'Teachers schedule a short practice quiz (5–10 auto-marked questions) per class per day, or fill the next days at random from a bank. Students see it on Home, get an in-app and phone notification when it opens, and a weekly class board shows the top 10 and their own position (“First I.” names, or hidden). Practice only: never in the gradebook. Runs in the existing 5-minute job; Home adds one small request.' },
  timetable: { name: 'Timetable and reminders', task: '2.2', description: 'A “My week” timetable (the default on phones) with live classes, deadlines, class events, today’s daily challenge, group meetings and students’ own events (only the student sees them; at most 50 each). Group leaders and the class teacher schedule group meetings. Reminders in the app and on the phone, never by email: 30 minutes before live classes and meetings, at the chosen time for own events, 24 hours before deadlines; each type can be turned off in Settings. Runs in the existing 5-minute job; the calendar still makes one request per view. Quiet hours are a separate entry in Usage limits & switches.' },
  xp_rankings: { name: 'XP and rankings', task: '2.3', description: 'XP for lessons (at most 100 a day), daily challenges, hand-ins (first submission only) and helpful answers (marked by the asker or a teacher; at most 25 a day); points and caps are in Usage limits & switches (“XP points”). A Rankings tab on each class: this week (resets Monday 00:00 Ghana time) and all time. Students see the top 10 and their own place as “First I.” or “Hidden name”; teachers see the whole class and are never ranked. One request when the tab is opened. With this off, XP works as before.' },
  revision: { name: 'Revision from mistakes', task: '2.4', description: 'Questions a student got wrong (auto-marked types only) come back for practice after 1, 2, 4, 8 and 16 days; right at 16 days and they are learned. At most 10 a day and 300 per student (Usage limits & switches, “Revision”). From quizzes, tests and practice (exams only if the teacher turns it on for that exam) and from daily challenges. Protects assessments: nothing is collected until the assessment is closed for everyone, including extended deadlines, and a question is held back while it is in any quiz not yet closed for everyone, or in a daily challenge that is open right now. Practice only. Home shows a card when something is due, with no extra request.' },
  question_analytics: { name: 'Question analytics', task: '2.5', description: 'A Questions view in each assessment’s Results & marking tab: per question, the percentage right, how many answered or left it blank, and for choice questions how many picked each option (tap to see who). First or best attempt per student; “not counted” attempts are left out. A reteach list of the 5 hardest questions, with “Add to a daily challenge” once the assessment has closed for everyone. Only teachers and admins see it. Calculated when opened (one request); nothing stored.' },
  mock_exams: { name: 'Mock exams', task: '2.6', description: 'WASSCE-style mock exams: a “New WASSCE-style mock” template (Section A objective, Section B theory, 3-hour timer, one attempt), sections with their own instructions and question pools (e.g. 40 random from a bank of 80), “answer any N” theory sections where the best N count, section subtotals, a Mock grade (A1–F9) beside the percentage, and results that open by themselves on a release date. Offline time credit (up to 10 minutes) still applies.' },
  live_activities: { name: 'Live class activities', task: '2.7', description: 'From a class’s Live activity tab, teachers start a quick question (choice, true/false or short answer), a teacher-paced quiz (practice only; questions from a bank or a quiz closed for everyone, never from one still open) or an exit ticket (1–4 understanding, one teacher question, “What should we go over again?”). Students get a notification and a Join banner. A projector view shows totals only; names only on the teacher’s device after a tap; written answers reach the projector only when the teacher shows one, without the name. Realtime only on the live pages while an activity runs; ends by itself after the time limit in Usage limits & switches. The class page adds one small request.' },
  offline_mode: { name: 'Offline mode', task: '3.1', description: 'Every enrolled student can download a lesson or a whole course: text, Key points and phone-sized pictures (about 800 px; videos stay online). The size is shown first. At most the limit in Usage limits & switches (“Offline downloads”, 50 MB) per phone, oldest removed first; listed in Settings › Offline and removed on sign-out. Practice quizzes the teacher marks “Can be answered offline” (untimed practice only) and daily challenges already opened can be answered offline and are sent when back online; a challenge that arrives after it closes is kept as practice (no points, XP or board place). Notes open and save offline; if a note also changed elsewhere, the newest edit wins and the other is kept as a “(conflict copy)”. An offline bar, and anything that needs the internet is greyed out. Low-data mode shows 10 items per page. Downloads only when a student taps; nothing polls.' },
  challenge_email: { name: 'Challenge emails', task: '2.1', description: 'Learners can opt in to an email when their daily challenge opens (confirmed by a link first; every email has a one-click unsubscribe). Teachers can switch emails off for a class. Sent from the Gmail account, at most the daily cap in Usage limits & switches (“Challenge emails”, which must also be on). Needs Daily challenges on.' },
  course_delete: { name: 'Delete courses', task: 'course bin', description: 'Platform admins can delete any course, including published ones, by typing its name. It disappears at once, stays in a bin for 30 days (Courses → Deleted, with Restore), then the nightly cleanup removes it for good. Issued certificates stay valid. No extra requests.' },
  extra_attempts: { name: 'Extra attempts', task: '1.7', description: 'Teachers give a student another attempt, a new deadline or extra time (with a reason), and close stuck attempts. A few rows per grant.' },
  grade_history: { name: 'Grade history', task: '1.1', description: 'Learners see every released result over time, with a chart per course. One request per 20 results; no new data stored.' },
  teacher_tools: { name: 'Teacher tools', task: '1.6', description: 'Import questions into a bank from a CSV file (read on the device, never stored) and duplicate an assessment to classes, including the same class for a resit. One request per import or copy.' },
  computing_sims: { name: 'Computing Lab', task: '1.5', description: 'Logic gates, the Fetch–Decode–Execute–Store cycle and a number converter. Runs on the phone; no data stored.' },
} as const;
export type FeatureName = keyof typeof FEATURES;

/** `on`: everyone sees it. `preview`: off for learners, but platform admins can open it to review. */
const KEY = 'pj-features';
function remembered(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, boolean>; } catch { return {}; }
}
function remember(name: string, on: boolean) {
  try { const all = remembered(); if (all[name] !== on) localStorage.setItem(KEY, JSON.stringify({ ...all, [name]: on })); } catch { /* storage blocked */ }
}

/** Offline (no settings loaded): the last value this device saw. */
export function rememberedOn(name: string) {
  return remembered()[name] === true;
}

/** 3.1: pages that still work offline (downloads, notes, labs, settings). Everything else is greyed out offline. */
const OFFLINE_PATHS = [/^\/learn\/?$/, /^\/learn\/courses(\/|$)/, /^\/learn\/notes(\/|$)/, /^\/learn\/resources/, /^\/learn\/challenges\//, /^\/learn\/assessments\/attempt\//, /^\/lab(\/|$)/, /^\/settings/];
export function worksOffline(path: string) {
  return OFFLINE_PATHS.some((r) => r.test(path));
}

export function useFeature(name: FeatureName) {
  const { data, isLoading } = usePublicSettings();
  const { isAdmin } = useAuth();
  const key = `features.${name}`;
  // Offline the settings can't load, so fall back to the last value this device saw (labs work offline).
  const known = data && key in data ? data[key] === true : undefined;
  if (known !== undefined) remember(name, known);
  const on = known ?? (!data ? remembered()[name] === true : false);
  return { on, preview: !on && isAdmin, visible: on || isAdmin, loading: isLoading };
}
