/** What each cost control means — shown in Platform console → Usage limits & switches.
 *  The defaults and the enforcement live in the database (private.limit_defaults()). */
export type LimitField = { key: string; label: string; unit: string; min: number; max: number; step?: number; hint?: string };
export type LimitFeature = {
  id: string; name: string; costs: string; why: string; offNote: string; usageMetric?: string; defaults: Record<string, number | boolean>; fields: LimitField[];
  needsSetup?: string;
};

export const LIMIT_FEATURES: LimitFeature[] = [
  { id: 'ai', name: 'AI Companion & Resource Studio', costs: 'Gemini API usage (paid per request beyond the free quota)', usageMetric: 'ai',
    why: 'Each question sends text to Google Gemini. A few heavy users could use up the free quota or create a bill.',
    offNote: 'Learners and teachers see “The AI Companion is switched off for now.”',
    defaults: { enabled: true, per_user_day: 20, teacher_per_day: 40, platform_day: 1500, max_message_chars: 4000, max_output_tokens: 8000 },
    fields: [
      { key: 'per_user_day', label: 'Questions per learner per day', unit: 'per day', min: 0, max: 1000, hint: 'Never more than the learner’s plan allows.' },
      { key: 'teacher_per_day', label: 'Requests per teacher per day', unit: 'per day', min: 0, max: 2000 },
      { key: 'platform_day', label: 'Total for the whole platform per day', unit: 'per day', min: 0, max: 1000000, hint: 'A safety cap: AI pauses for everyone when this is reached.' },
      { key: 'max_message_chars', label: 'Longest question', unit: 'characters', min: 200, max: 20000, step: 100 },
      { key: 'max_output_tokens', label: 'Longest answer', unit: 'tokens', min: 500, max: 32000, step: 500, hint: 'Gemini’s “thinking” also uses these. Below ~4,000 answers may be cut short.' },
    ] },
  { id: 'uploads', name: 'File uploads (Cloudinary)', costs: 'Cloudinary storage and bandwidth credits', usageMetric: 'uploads',
    why: 'Uploads use your Cloudinary credits. Large or many files can use them up.',
    offNote: 'People see “File uploads are switched off for now.” Existing files still open.',
    defaults: { enabled: true, per_user_day: 20, avatar_mb: 2, course_media_mb: 50, submission_mb: 10 },
    fields: [
      { key: 'per_user_day', label: 'Uploads per person per day', unit: 'per day', min: 0, max: 500 },
      { key: 'avatar_mb', label: 'Profile photo size', unit: 'MB', min: 1, max: 10 },
      { key: 'course_media_mb', label: 'Teacher course media size', unit: 'MB', min: 1, max: 100, hint: 'Cloudinary’s free plan allows up to 100 MB per video.' },
      { key: 'submission_mb', label: 'Assignment file size', unit: 'MB', min: 1, max: 50 },
    ] },
  { id: 'code_runner', name: 'Server code runner (C, Java, Go…)', costs: 'The Judge0 code-execution service', usageMetric: 'code_runner',
    why: 'Python, JavaScript, SQL and web projects run on the phone for free. Other languages run on a paid service.',
    offNote: 'Only the server-run languages stop; in-browser languages keep working.',
    defaults: { enabled: true, per_user_day: 60 }, needsSetup: 'Only used when the JUDGE0_URL key is set in Cloudflare.',
    fields: [{ key: 'per_user_day', label: 'Server runs per person per day', unit: 'per day', min: 0, max: 2000 }] },
  { id: 'push', name: 'Phone notifications (web push)', costs: 'Cloudflare Worker requests (free up to 100,000 a day)', usageMetric: 'push',
    why: 'Every alert sent to a phone is one worker request. In-app notifications are always kept.',
    offNote: 'Alerts still appear in the bell inside the app; phones are not buzzed.',
    defaults: { enabled: true, per_user_day: 40 },
    fields: [{ key: 'per_user_day', label: 'Phone alerts per person per day', unit: 'per day', min: 0, max: 500, hint: 'Extra alerts that day stay in the app only.' }] },
  { id: 'email', name: 'Email reminders (Brevo)', costs: 'Brevo free plan: 300 emails a day', usageMetric: 'email',
    why: 'Prepared for the daily-challenge emails in the build plan. Needs a Brevo account and key first.',
    offNote: 'No emails are sent.', needsSetup: 'Not connected yet: add the Brevo API key before switching on.',
    defaults: { enabled: false, platform_day: 250 },
    fields: [{ key: 'platform_day', label: 'Emails per day (whole platform)', unit: 'per day', min: 0, max: 300 }] },
  { id: 'messages', name: 'Chat messages (classes, groups, discussions)', costs: 'Supabase database space and Realtime messages', usageMetric: 'messages',
    why: 'Every message is stored and sent live to everyone in the room.',
    offNote: 'Learners cannot post; teachers and moderators still can (e.g. to explain why).',
    defaults: { enabled: true, per_user_day: 300, max_chars: 4000 },
    fields: [
      { key: 'per_user_day', label: 'Messages per learner per day', unit: 'per day', min: 0, max: 5000, hint: 'Teachers and moderators are not capped.' },
      { key: 'max_chars', label: 'Longest message', unit: 'characters', min: 100, max: 4000, step: 100 },
    ] },
  { id: 'discussions', name: 'New discussions', costs: 'Supabase database space; notifications to members', usageMetric: 'discussions',
    why: 'Each new class or group discussion notifies every member.',
    offNote: 'Existing discussions stay open; nobody can start a new one.',
    defaults: { enabled: true, per_user_day: 5 },
    fields: [{ key: 'per_user_day', label: 'New discussions per person per day', unit: 'per day', min: 0, max: 100 }] },
  { id: 'presence', name: '“In class now” and raise-hand', costs: 'Supabase Realtime (2 million messages a month on the free plan)',
    why: 'Shows who is in the classroom live. It is the biggest user of Realtime.',
    offNote: 'The class room works without the live “who’s here” list and raise-hand.',
    defaults: { enabled: true }, fields: [] },
  { id: 'error_reports', name: 'Error reports from phones', costs: 'Supabase database space and requests',
    why: 'Phones report crashes so problems can be fixed (Health page).',
    offNote: 'Crashes are no longer reported.',
    defaults: { enabled: true, per_device_hour: 5, keep_days: 14 },
    fields: [
      { key: 'per_device_hour', label: 'Reports per phone per hour', unit: 'per hour', min: 0, max: 60 },
      { key: 'keep_days', label: 'Keep reports for', unit: 'days', min: 1, max: 90 },
    ] },
];
