/** Phase 1.8a · Quiz integrity (features.quiz_integrity).
 *  Everything here runs on the phone. Events are buffered and sent with the batched answer saves
 *  (save_progress), so integrity adds no requests of its own. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, EyeOff, Maximize, ShieldCheck, WifiOff } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, Checkbox, Dialog, Field, Input } from '@/components/ui';
import { usePublicSettings } from '@/features/administration/settings';
import { cn } from '@/lib/utils';

export type IntegritySettings = {
  pool_size?: number | null; block_copy: boolean; watermark: boolean; fullscreen: boolean; hide_on_leave: boolean;
  leave_limit: number; on_limit: 'warn' | 'submit';
  /** 1.8b: all questions at once (default) or one at a time, no going back. */
  delivery: Delivery; instant_feedback: boolean;
  /** 1.8b: the modes teachers may choose (platform defaults only). */
  allowed_delivery?: Delivery[];
};
export type Delivery = 'all_at_once' | 'one_at_a_time';
export const DELIVERY_LABEL: Record<Delivery, string> = { all_at_once: 'All at once', one_at_a_time: 'One question at a time' };
export type AttemptIntegrity = Omit<IntegritySettings, 'pool_size'> & { leaves: number };
export type AttemptEvent = { id?: number; type: EventType; at: string; seconds: number; counts: boolean; detail: string | null; question_no?: number | null };
export type EventType = 'left' | 'fullscreen_exit' | 'copy_paste' | 'resize' | 'offline' | 'rejoined';
/** What the phone sends: `id` lets the server ignore a resend. */
export type PendingEvent = { id: string; type: EventType; at: string; seconds: number; offline?: boolean; detail?: string; /** question number (1-based) */ q?: number };

export const BUILT_IN: IntegritySettings = { block_copy: false, watermark: false, fullscreen: false, hide_on_leave: false, leave_limit: 3, on_limit: 'warn', delivery: 'all_at_once', instant_feedback: false };
const ALL_MODES: Delivery[] = ['all_at_once', 'one_at_a_time'];
/** A leave shorter than this (pulling down the notification bar, an accidental swipe) is shown but never counts. */
export const SHORT_LEAVE_SECONDS = 3;

export function useIntegrityDefaults(): IntegritySettings {
  const { data } = usePublicSettings();
  return { ...BUILT_IN, ...((data?.['integrity.defaults'] as Partial<IntegritySettings> | undefined) ?? {}) };
}
/** The settings in force: built-in values, then the admin's defaults, then the assessment's own choices. */
export function effectiveIntegrity(defaults: IntegritySettings, own: Partial<IntegritySettings> | null | undefined): IntegritySettings {
  const { allowed_delivery: allowed = ALL_MODES, ...d } = defaults;
  const v: IntegritySettings = { ...d, ...(own ?? {}) };
  delete v.allowed_delivery;
  // A mode the admin no longer allows falls back to the platform default (as on the server).
  if (!allowed.includes(v.delivery)) v.delivery = allowed.includes(d.delivery) ? d.delivery : allowed[0];
  return v;
}

export const isIOS = () => typeof navigator !== 'undefined' && (/iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const canFullscreen = () => typeof document !== 'undefined' && Boolean(document.fullscreenEnabled) && !isIOS();
/** "12 s offline" under a minute, "6 min offline" (rounded up) from a minute on. */
export const offlineLabel = (seconds: number) => `Network issue, ${seconds < 60 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.ceil(seconds / 60)} min`} offline`;

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// ---------------------------------------------------------------------------
// Words shown to teachers and students.

export function TeacherStatement() {
  return (
    <Alert tone="info" title="What a website can and cannot do">
      A website cannot block screenshots or screen recording on phones, and iPhones do not allow full screen for web pages.
      Some phones and browsers also block or limit what the page can detect, so <b>some flags can be blocked or missed</b>, and some have innocent causes.
      These settings discourage copying, record suspicious events and show them to you. Flags are evidence for you to judge, not proof.
      No camera or microphone is used.
    </Alert>
  );
}

export function StudentNotice({ s }: { s: IntegritySettings }) {
  return (
    <Alert tone="info" title="Before you start" className="items-start">
      This quiz records when you leave the page or try to copy. Some phones limit what a website can detect, so your teacher reviews every flag.{' '}
      {s.on_limit === 'submit'
        ? <>If you leave the quiz more than {s.leave_limit} time{s.leave_limit === 1 ? '' : 's'}, it is submitted automatically. Very short interruptions and lost connections don’t count.</>
        : 'Flags are never an automatic penalty.'}
      {s.delivery === 'one_at_a_time' && <> <b>Questions come one at a time and you can’t go back</b> to a question once you have submitted its answer.</>}
    </Alert>
  );
}

// ---------------------------------------------------------------------------
// Teacher: settings on the assessment.

export function IntegrityFields({ value, onChange, questionCount, preview, allowed, admin }: {
  value: IntegritySettings; onChange: (v: IntegritySettings) => void; questionCount?: number; preview?: boolean;
  /** Teacher: the modes the admin allows. */ allowed?: Delivery[];
  /** Platform defaults: choose the allowed modes as well. */ admin?: boolean;
}) {
  const set = <K extends keyof IntegritySettings>(k: K, v: IntegritySettings[K]) => onChange({ ...value, [k]: v });
  const adminAllowed = value.allowed_delivery ?? ALL_MODES;
  const modes = admin ? ALL_MODES : (allowed ?? ALL_MODES);
  return (
    <div className="space-y-4" data-testid="integrity-settings">
      {preview && <Alert tone="warning" title="Preview — quiz integrity is switched off">Only platform admins see this until “Quiz integrity” is switched on in Usage limits & switches → New features. Nothing is applied to students yet.</Alert>}
      <TeacherStatement />
      {questionCount != null && (
        <Field label="Question pool" hint={`Each student gets this many random questions from the ${questionCount} on this assessment, so neighbours see different papers. Leave empty to give everyone all of them.`}>
          <Input type="number" min={1} max={500} value={value.pool_size ?? ''} placeholder={`All ${questionCount}`}
            onChange={(e) => set('pool_size', e.target.value ? Math.max(1, Math.round(Number(e.target.value))) : null)} />
        </Field>
      )}
      {questionCount != null && value.pool_size != null && value.pool_size >= questionCount && <p className="-mt-2 text-xs text-sun-700">The pool is not smaller than the number of questions, so every student gets all of them.</p>}
      <fieldset className="space-y-2" data-testid="delivery-settings">
        <legend className="mb-1 text-sm font-semibold text-ink-800">{admin ? 'Delivery' : 'How questions are shown'}</legend>
        {admin && <p className="text-xs text-ink-500">Tick the modes teachers may choose, and pick the default.</p>}
        {modes.map((m) => (
          <div key={m} className="flex items-start gap-3 text-sm">
            {admin && <input type="checkbox" aria-label={`Allow ${DELIVERY_LABEL[m]}`} className="mt-0.5 h-4 w-4 accent-brand-600" checked={adminAllowed.includes(m)}
              onChange={(e) => {
                const next = e.target.checked ? ALL_MODES.filter((x) => x === m || adminAllowed.includes(x)) : adminAllowed.filter((x) => x !== m);
                if (!next.length) return;
                onChange({ ...value, allowed_delivery: next, delivery: next.includes(value.delivery) ? value.delivery : next[0] });
              }} />}
            <label className="flex items-start gap-3">
              <input type="radio" name="delivery" className="mt-0.5 h-4 w-4 accent-brand-600" checked={value.delivery === m} disabled={admin && !adminAllowed.includes(m)} onChange={() => set('delivery', m)} />
              <span><b>{DELIVERY_LABEL[m]}</b>{admin && value.delivery === m && ' (default)'} — {m === 'all_at_once'
                ? 'students move freely between questions and hand in at the end.'
                : 'each answer is submitted and locked before the next question appears; no going back. Later questions stay on the server until then.'}</span>
            </label>
          </div>
        ))}
        {!admin && modes.length === 1 && <p className="text-xs text-ink-500">Your platform admin allows only this mode.</p>}
        {(admin || value.delivery === 'one_at_a_time') && (
          <div className="pl-7">
            <Checkbox label="Show right/wrong after each question" description="Shows the explanation too. The correct answer is shown only if “Show correct answers” is ticked above."
              checked={value.instant_feedback} onChange={(e) => set('instant_feedback', e.target.checked)} />
          </div>
        )}
      </fieldset>
      <Checkbox label="Block copy, paste, text selection, right-click and printing" checked={value.block_copy} onChange={(e) => set('block_copy', e.target.checked)} />
      <Checkbox label="Watermark: the student’s name and the time, faint across the questions" description="A shared screenshot shows who took it." checked={value.watermark} onChange={(e) => set('watermark', e.target.checked)} />
      <Checkbox label="Ask for full screen (Android and computers)" description="iPhones don’t allow it. Leaving full screen counts as leaving the quiz." checked={value.fullscreen} onChange={(e) => set('fullscreen', e.target.checked)} />
      <Checkbox label="Hide the questions while the student is away from the quiz" checked={value.hide_on_leave} onChange={(e) => set('hide_on_leave', e.target.checked)} />
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field label="Leave limit" hint={`Leaves under ${SHORT_LEAVE_SECONDS} seconds and leaves while offline never count.`}>
          <Input type="number" min={1} max={20} value={value.leave_limit} onChange={(e) => set('leave_limit', Math.min(20, Math.max(1, Math.round(Number(e.target.value) || 1))))} />
        </Field>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-semibold text-ink-800">After the limit</legend>
          <label className="flex items-start gap-3 text-sm"><input type="radio" name="on_limit" className="mt-0.5 h-4 w-4 accent-brand-600" checked={value.on_limit === 'warn'} onChange={() => set('on_limit', 'warn')} />
            <span><b>Warn only</b> (recommended) — the student is warned each time and you see every flag.</span></label>
          <label className="flex items-start gap-3 text-sm"><input type="radio" name="on_limit" className="mt-0.5 h-4 w-4 accent-brand-600" checked={value.on_limit === 'submit'} onChange={() => set('on_limit', 'submit')} />
            <span><b>Submit automatically</b> when the student leaves more times than the limit.</span></label>
          <Alert tone="warning" title="Caution about submitting automatically" className={cn(value.on_limit === 'submit' ? '' : 'opacity-80')}>
            Phone calls, low-battery pop-ups and notifications can pull a student out of the quiz without them meaning to.
            With “Submit automatically”, those interruptions can end their quiz early. Use it only when you are sure, and check the timeline before deciding anything.
          </Alert>
        </fieldset>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Teacher: what happened during an attempt.

const LABEL: Record<EventType, string> = {
  left: 'Left the quiz', fullscreen_exit: 'Left full screen', copy_paste: 'Tried to copy or paste', resize: 'Screen resized (split screen?)', offline: 'Connection lost', rejoined: 'Reopened the quiz',
};
const fmtSecs = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ''}`.trim() : `${s} s`);
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function IntegrityTimeline({ events }: { events: AttemptEvent[] }) {
  const network = events.filter((e) => e.type === 'offline' || e.detail === 'While offline');
  const actions = events.filter((e) => !network.includes(e));
  const offlineSec = network.filter((e) => e.type === 'offline').reduce((s, e) => s + e.seconds, 0);
  const counted = events.filter((e) => e.counts).length;
  const why = (e: AttemptEvent) => {
    if (e.counts) return <Badge tone="amber">Flag</Badge>;
    if (e.type === 'left' && e.detail !== 'While offline') return <Badge>Under {SHORT_LEAVE_SECONDS} s — not counted</Badge>;
    if (e.type === 'resize' || e.type === 'rejoined') return <Badge>Note only</Badge>;
    return <Badge tone="brand">Not counted</Badge>;
  };
  const list = (rows: AttemptEvent[]) => (
    <ol className="divide-y divide-ink-100">{rows.map((e, i) => (
      <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
        <span className="w-20 font-mono text-xs text-ink-500">{timeOf(e.at)}</span>
        <span className="min-w-0 flex-1 font-medium text-ink-800">{LABEL[e.type]}{e.seconds > 0 && <span className="font-normal text-ink-500"> · {fmtSecs(e.seconds)}</span>}{e.detail && e.detail !== 'While offline' && <span className="font-normal text-ink-500"> · {e.detail}</span>}{e.detail === 'While offline' && <span className="font-normal text-ink-500"> · while offline</span>}</span>
        {why(e)}
      </li>
    ))}</ol>
  );
  return (
    <Card data-testid="integrity-timeline">
      <CardBody className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex items-center gap-2 text-lg font-extrabold"><ShieldCheck className="h-5 w-5 text-brand-600" />What happened during this attempt</h2>
          <span className="flex-1" />
          <Badge tone={counted ? 'amber' : 'green'}>{counted} flag{counted === 1 ? '' : 's'}</Badge>
          {offlineSec > 0 && <Badge tone="brand">{offlineLabel(offlineSec)}</Badge>}
        </div>
        <p className="text-sm text-ink-600">Flags are evidence to judge, not proof. Some phones block or limit what the page can detect, and interruptions such as calls can pull a student out of the quiz.</p>
        {!events.length && <p className="text-sm text-ink-500">Nothing was recorded.</p>}
        {actions.length > 0 && <section><h3 className="text-sm font-bold text-ink-900">Student actions</h3>{list(actions)}</section>}
        {network.length > 0 && <section><h3 className="flex items-center gap-1.5 text-sm font-bold text-ink-900"><WifiOff className="h-4 w-4" />Network issues (never count against the student)</h3>{list(network)}</section>}
      </CardBody>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Student: watermark, hidden questions, warnings and full screen.

export function Watermark({ name }: { name: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  const text = `${name} · ${now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  return (
    <div aria-hidden="true" data-testid="watermark" className="pointer-events-none absolute inset-0 z-[1] select-none overflow-hidden rounded-[inherit]">
      <div className="absolute -inset-1/2 grid rotate-[-24deg] grid-cols-3 content-start gap-x-10 gap-y-16 text-sm font-bold text-ink-900 opacity-[0.07]">
        {Array.from({ length: 36 }, (_, i) => <span key={i} className="whitespace-nowrap">{text}</span>)}
      </div>
    </div>
  );
}

export function HiddenQuestions() {
  return (
    <div className="flex min-h-64 flex-col items-center justify-center gap-2 p-8 text-center" data-testid="questions-hidden">
      <EyeOff className="h-8 w-8 text-ink-400" />
      <p className="font-bold text-ink-900">Questions are hidden while you are away</p>
    </div>
  );
}

export function LeaveWarning({ open, leaves, s, onBack }: { open: boolean; leaves: number; s: AttemptIntegrity; onBack: () => void }) {
  const last = s.on_limit === 'submit' && leaves === s.leave_limit;
  const over = leaves > s.leave_limit;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onBack()} title={<span className="flex items-center gap-2"><AlertTriangle className="h-5 w-5 text-sun-600" />You left the quiz ({leaves} of {s.leave_limit})</span>}
      footer={<Button onClick={onBack} data-testid="back-to-quiz">Back to the quiz</Button>}>
      <div className="space-y-2 text-sm text-ink-700" data-testid="leave-warning">
        <p>Your teacher can see this.</p>
        {last && <p className="font-semibold text-red-700">If you leave again, your quiz will be submitted automatically.</p>}
        {over && s.on_limit === 'warn' && <p>You have passed the limit your teacher set. Stay on this page until you submit.</p>}
        <p className="text-ink-500">Your answers are safe. Very short interruptions (under {SHORT_LEAVE_SECONDS} seconds) don’t count.</p>
      </div>
    </Dialog>
  );
}

export function FullscreenPrompt({ onEnter }: { onEnter: () => void }) {
  return (
    <Alert tone="warning" title="This quiz asks for full screen" action={<Button size="sm" leftIcon={<Maximize className="h-4 w-4" />} onClick={onEnter}>Go full screen</Button>}>
      Leaving full screen counts as leaving the quiz.
    </Alert>
  );
}

// ---------------------------------------------------------------------------
// Student: the recorder. It only notices things and calls `record`; sending is the attempt page's job.

export function useIntegrityRecorder({ attemptId, s, record, onReturn, question }: {
  attemptId: string; s: AttemptIntegrity | null;
  /** The question on screen (1-based), stored when the student leaves. */
  question: () => number;
  record: (e: Omit<PendingEvent, 'id'>) => void;
  /** Called when the student comes back; `counts` says whether it used up a leave. */
  onReturn: (counts: boolean) => void;
}) {
  const [away, setAway] = useState(false);
  const [fullscreen, setFullscreen] = useState(() => typeof document !== 'undefined' && Boolean(document.fullscreenElement));
  const lastHide = useRef(0);
  const lastCopy = useRef(0);
  const leftKey = `pje:left:${attemptId}`;
  const seenKey = `pje:seen:${attemptId}`;
  const enabled = Boolean(s);
  const recordRef = useRef(record); recordRef.current = record;
  const returnRef = useRef(onReturn); returnRef.current = onReturn;
  const questionRef = useRef(question); questionRef.current = question;

  const finishLeave = useCallback((raw: string | null) => {
    if (!raw) return;
    try { localStorage.removeItem(leftKey); } catch { /* ignore */ }
    let left: { at: number; offline: boolean; q?: number };
    try { left = JSON.parse(raw) as typeof left; } catch { return; }
    const seconds = Math.max(0, Math.round((Date.now() - left.at) / 1000));
    recordRef.current({ type: 'left', at: new Date(left.at).toISOString(), seconds, offline: left.offline, ...(left.q ? { q: left.q } : {}) });
    returnRef.current(!left.offline && seconds >= SHORT_LEAVE_SECONDS);
  }, [leftKey]);

  // Reopened the quiz, or the phone closed the page while the student was away.
  useEffect(() => {
    if (!enabled) return;
    try {
      const seen = localStorage.getItem(seenKey);
      const pendingLeave = localStorage.getItem(leftKey);
      if (pendingLeave) finishLeave(pendingLeave);
      if (seen) recordRef.current({ type: 'rejoined', at: new Date().toISOString(), seconds: 0 });
      localStorage.setItem(seenKey, '1');
    } catch { /* storage blocked: nothing to compare */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  // Leaving and coming back.
  useEffect(() => {
    if (!enabled) return;
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        lastHide.current = Date.now();
        try { localStorage.setItem(leftKey, JSON.stringify({ at: Date.now(), offline: !navigator.onLine, q: questionRef.current() })); } catch { /* ignore */ }
        if (s?.hide_on_leave) setAway(true);
      } else {
        let raw: string | null = null;
        try { raw = localStorage.getItem(leftKey); } catch { /* ignore */ }
        finishLeave(raw);
        setAway(false);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [enabled, s?.hide_on_leave, leftKey, finishLeave]);

  // Copy, paste, right-click, printing.
  useEffect(() => {
    if (!s?.block_copy) return;
    const block = (e: Event) => {
      e.preventDefault();
      if (Date.now() - lastCopy.current > 5000) {
        lastCopy.current = Date.now();
        recordRef.current({ type: 'copy_paste', at: new Date().toISOString(), seconds: 0, detail: e.type === 'contextmenu' ? 'right-click' : e.type });
      }
    };
    const noSelect = (e: Event) => { const t = e.target as HTMLElement | null; if (!t?.closest?.('input, textarea, select')) e.preventDefault(); };
    const keys = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') e.preventDefault(); };
    for (const t of ['copy', 'cut', 'paste', 'contextmenu'] as const) document.addEventListener(t, block, true);
    document.addEventListener('selectstart', noSelect, true);
    document.addEventListener('keydown', keys, true);
    document.documentElement.classList.add('pje-no-print');
    return () => {
      for (const t of ['copy', 'cut', 'paste', 'contextmenu'] as const) document.removeEventListener(t, block, true);
      document.removeEventListener('selectstart', noSelect, true);
      document.removeEventListener('keydown', keys, true);
      document.documentElement.classList.remove('pje-no-print');
    };
  }, [s?.block_copy]);

  // Full screen: leaving it on purpose counts; leaving the app (which also exits full screen) is already a leave.
  useEffect(() => {
    if (!s?.fullscreen || !canFullscreen()) return;
    const onChange = () => {
      const fs = Boolean(document.fullscreenElement);
      setFullscreen(fs);
      if (fs) return;
      setTimeout(() => {
        if (document.hidden || Date.now() - lastHide.current < 2000) return;
        recordRef.current({ type: 'fullscreen_exit', at: new Date().toISOString(), seconds: 0 });
        returnRef.current(true);
      }, 800);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [s?.fullscreen]);

  // Split screen: a big size change that isn't the phone turning or the keyboard opening. Note only.
  useEffect(() => {
    if (!enabled) return;
    let base = { w: window.innerWidth, h: window.innerHeight };
    let last = 0; let timer: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const w = window.innerWidth; const h = window.innerHeight;
        const typing = document.activeElement?.matches?.('input, textarea, select');
        const turned = Math.abs(w - base.h) < 60 && Math.abs(h - base.w) < 60;
        const big = Math.abs(w - base.w) / base.w > 0.3 || Math.abs(h - base.h) / base.h > 0.3;
        if (big && !typing && !turned && Date.now() - last > 30_000) {
          last = Date.now();
          recordRef.current({ type: 'resize', at: new Date().toISOString(), seconds: 0, detail: `${base.w}×${base.h} → ${w}×${h}` });
        }
        if (!typing) base = { w, h };
      }, 800);
    };
    window.addEventListener('resize', onResize);
    return () => { clearTimeout(timer); window.removeEventListener('resize', onResize); };
  }, [enabled]);

  const enterFullscreen = useCallback(() => { void document.documentElement.requestFullscreen?.().catch(() => undefined); }, []);
  return { away, showFullscreenPrompt: Boolean(s?.fullscreen) && canFullscreen() && !fullscreen, enterFullscreen };
}
