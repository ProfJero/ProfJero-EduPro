import { useAuth } from '@/features/authentication/AuthProvider';
import { offlineCopy, queueHandIn, readHandIns } from '@/lib/offline/store';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, CheckCircle2, ChevronLeft, ChevronRight, Clock, Flag, Loader2, Save, XCircle } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, ConfirmDialog, Dialog, EmptyState, Input, LoadingBlock, PageHeader, Select, Textarea, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { cn, errorMessage } from '@/lib/utils';
import { fmtDateTime } from '@/lib/dates';
import { env } from '@/lib/env';
import { useFeature } from '@/lib/features';
import { FullscreenPrompt, HiddenQuestions, IntegrityTimeline, LeaveWarning, newId, useIntegrityRecorder, Watermark, type AttemptEvent, type AttemptIntegrity, type PendingEvent } from './integrity';
import { PenaltyNote, type Penalty } from './penalties';
import { HandInDialog, QuestionPanel, type PanelItem } from './QuizPages';
import { mockGrade, sectionInstructions, sectionLetter, type AttemptSection, type SectionScore } from './mock';

export type AttemptQuestion = {
  id: string; type: string; prompt: string; marks: number; options: { id: string; label: string }[];
  data: { left?: { id: string; text: string }[]; right?: { id: string; text: string }[]; items?: { id: string; text: string }[] };
  response: Record<string, unknown>; awarded_marks?: number | null; is_correct?: boolean | null; needs_manual?: boolean; feedback?: string | null; explanation?: string | null; answer_key?: Record<string, unknown> | null;
  /** 1.8b: answered and locked (one question at a time). */ locked?: boolean;
  /** 2.6: the mock section this question is in (1-based). */ section?: number;
};
/** 1.8b: one question at a time — where the student is, and whether right/wrong is shown after each answer. */
export type Delivery = { mode: 'one_at_a_time'; feedback: boolean; current: number; total: number; credit_seconds: number };
type InstantFeedback = { is_correct: boolean | null; needs_manual: boolean; explanation: string | null; answer_key?: Record<string, unknown> | null };
type AnswerResult = { closed: boolean; submitted?: boolean; message?: string | null; current: number; total: number; question: AttemptQuestion | null;
  feedback: InstantFeedback | null; deadline_at: string | null; credit_seconds: number; added_seconds: number; leaves: number | null };
/** An answer the student submitted that hasn't reached the server yet (kept on the phone). */
type QueuedAnswer = { qid: string; response: Record<string, unknown>; since: number | null };
export type AttemptPayload = {
  attempt: { id: string; status: string; attempt_no: number; started_at: string; deadline_at: string | null; submitted_at: string | null; auto_submitted: boolean; user_id: string; learner_name: string; not_counted?: boolean; void?: boolean; auto_reason?: 'leave_limit' | null;
    /** 2.6: offline time already added back to a mock's timer (seconds, max 600). */ credit_seconds?: number };
  assessment: { id: string; title: string; instructions: string; kind: string; pass_mark_pct: number; max_attempts: number; closes_at: string | null; results_visibility: string; course_id: string | null; class_id: string | null;
    /** 1.8e: questions per page (0 = all), present only while quiz pages are switched on. */ questions_per_page?: number;
    /** 2.6 mock exams */ mock?: boolean; results_release_at?: string | null; sections?: AttemptSection[] };
  server_now: string; released: boolean; is_manager: boolean; questions: AttemptQuestion[];
  result: { score: number; max_score: number; percentage: number; passed: boolean; pending_manual: boolean; not_counted?: boolean; raw_score?: number | null; sections?: SectionScore[] | null } | null;
  /** 1.8d: penalties on this attempt (the student's own; managers also see undone ones). */
  penalties?: Penalty[];
  /** 1.8a: the student's own settings and leave count (only while quiz integrity is on). */
  integrity?: AttemptIntegrity;
  /** 1.8a: the timeline, for the class's teachers and admins only. */
  events?: AttemptEvent[];
  /** 1.8b: present only while a one-question-at-a-time attempt is in progress. */
  delivery?: Delivery;
  /** 3.1: downloaded to answer offline (a practice quiz the teacher allows offline); set on the phone, not by the server. */
  offline_ready?: boolean;
};
type SaveResult = { saved_at: string; leaves: number; flags: number; closed: boolean; submitted: boolean; message: string | null;
  /** 2.6 mocks: the timer after offline time was added back. */ deadline_at?: string | null; credit_seconds?: number; added_seconds?: number };
/** 2.6: when the phone lost the connection during a mock (kept so a reload still claims the time). */
const offlineKey = (attemptId: string) => `pje:offline:${attemptId}`;

export function useAttempt(attemptId?: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['attempt', attemptId],
    enabled: Boolean(attemptId),
    // 3.1: run once even offline, so a downloaded practice quiz opens from the phone.
    networkMode: 'offlineFirst',
    queryFn: async () => {
      const uid = user?.id;
      try {
        const p = await loadAttempt();
        // Downloaded to answer offline: keep the phone's copy up to date (never contains correct answers).
        if (uid && p.attempt.status === 'in_progress' && await offlineCopy.get(uid, 'attempt', attemptId!)) {
          await offlineCopy.put(uid, 'attempt', attemptId!, p);
          return { ...p, offline_ready: true } as AttemptPayload;
        }
        if (uid && p.attempt.status !== 'in_progress') void offlineCopy.remove(uid, 'attempt', attemptId!);
        return p;
      } catch (e) {
        const copy = uid ? await offlineCopy.get<AttemptPayload>(uid, 'attempt', attemptId!) : null;
        if (copy && !navigator.onLine) return { ...copy, offline_ready: true } as AttemptPayload;
        throw e;
      }
    },
    refetchOnWindowFocus: false,
  });
  async function loadAttempt() {
      // 2.6: the page was closed or reloaded during a connection problem in a mock: claim the offline time first,
      // so the attempt isn't handed in as late before the answers kept on this phone are sent.
      let since: number | null = null;
      try { since = Number(localStorage.getItem(offlineKey(attemptId!))) || null; } catch { /* ignore */ }
      if (since) {
        const { error } = await supabase.rpc('save_progress', { p_attempt: attemptId!, p_answers: {} as never, p_events: [] as never, p_offline_seconds: Math.round((Date.now() - since) / 1000) });
        if (!error) { try { localStorage.removeItem(offlineKey(attemptId!)); } catch { /* ignore */ } }
      }
      return unwrap(await supabase.rpc('get_attempt', { p_attempt: attemptId! })) as unknown as AttemptPayload;
  }
}

export function AttemptPage() {
  const { attemptId } = useParams();
  const { data, isLoading, error } = useAttempt(attemptId);
  if (isLoading) return <LoadingBlock />;
  if (error || !data) return <EmptyState title="Attempt not available" description={errorMessage(error)} />;
  return data.attempt.status === 'in_progress' ? <TakeAttempt payload={data} /> : <AttemptReview payload={data} back={{ to: `/learn/assessments/${data.assessment.id}`, label: 'Assessment' }} />;
}

// ---------------------------------------------------------------------------
function TakeAttempt({ payload }: { payload: AttemptPayload }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { attempt, assessment } = payload;
  // 1.8b: one at a time — the server sends the answered questions and the current one; the next arrives with each answer.
  const one = payload.delivery ?? null;
  const [questions, setQuestions] = useState(payload.questions);
  const questionsRef = useRef(questions); questionsRef.current = questions;
  const [answers, setAnswers] = useState<Record<string, Record<string, unknown>>>(() => Object.fromEntries(payload.questions.map((q) => [q.id, q.response ?? {}])));
  const [i, setI] = useState(one ? one.current : 0);
  const total = one ? one.total : questions.length;
  const iRef = useRef(0); iRef.current = i;
  const [flags, setFlags] = useState<Set<string>>(new Set());
  // 1.8e: pages for "All at once" quizzes (switch on, set by the teacher). Marks for review stay on this phone.
  const perPageSetting = one ? undefined : payload.assessment.questions_per_page;
  const paged = perPageSetting != null;
  const perPage = paged ? (perPageSetting || Math.max(questions.length, 1)) : 1;
  // 2.6: in a mock with sections, each section starts on a new page.
  const pages = useMemo(() => {
    const out: number[][] = []; let cur: number[] = [];
    const sectioned = Boolean(payload.assessment.sections?.length);
    questions.forEach((qq, n) => {
      const newSection = sectioned && n > 0 && (qq.section ?? 1) !== (questions[n - 1].section ?? 1);
      if (cur.length && (cur.length >= perPage || newSection)) { out.push(cur); cur = []; }
      cur.push(n);
    });
    if (cur.length) out.push(cur);
    return out.length ? out : [[]];
  }, [questions, perPage, payload.assessment.sections]);
  const pageCount = pages.length;
  const pageOf = (n: number) => Math.max(0, pages.findIndex((pp) => pp.includes(n)));
  const [page, setPage] = useState(0);
  const markedKey = `pje:marked:${attempt.id}`;
  const [marked, setMarked] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(markedKey) ?? '[]') as string[]); } catch { return new Set(); } });
  const toggleMarked = (id: string) => setMarked((m) => {
    const n = new Set(m); if (n.has(id)) n.delete(id); else n.add(id);
    try { localStorage.setItem(markedKey, JSON.stringify([...n])); } catch { /* ignore */ }
    return n;
  });
  const [panelOpen, setPanelOpen] = useState(false);
  const scrollTo = useRef<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [confirm, setConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const { user } = useAuth();
  const [handedOffline, setHandedOffline] = useState(() => Boolean(user && readHandIns(user.id).some((h) => h.kind === 'attempt' && h.id === payload.attempt.id)));
  const pending = useRef<Record<string, Record<string, unknown>>>({});
  const skew = useMemo(() => new Date(payload.server_now).getTime() - Date.now(), [payload.server_now]);
  // The deadline can move: time spent waiting offline for the next question is added back by the server.
  const [deadlineIso, setDeadlineIso] = useState(attempt.deadline_at);
  const deadline = deadlineIso ? new Date(deadlineIso).getTime() : null;
  const [left, setLeft] = useState<number | null>(deadline ? deadline - (Date.now() + skew) : null);
  // 2.6: mocks shown all at once or in pages. While the connection is lost the questions are covered and the timer
  // pauses; the server adds the offline time back when the phone reconnects (max 10 minutes per attempt).
  const mockCredit = Boolean(assessment.mock) && !one && attempt.deadline_at != null;
  const [creditUsed, setCreditUsed] = useState(attempt.credit_seconds ?? 0);
  const creditSince = useRef<number | null>((() => { try { return Number(localStorage.getItem(offlineKey(attempt.id))) || null; } catch { return null; } })());
  const [offlineAt, setOfflineAt] = useState<number | null>(creditSince.current);
  const markOffline = () => {
    if (!mockCredit || creditSince.current != null) return;
    creditSince.current = Date.now(); setOfflineAt(creditSince.current);
    try { localStorage.setItem(offlineKey(attempt.id), String(creditSince.current)); } catch { /* ignore */ }
  };
  const paused = mockCredit && offlineAt != null && creditUsed + (Date.now() - offlineAt) / 1000 < 600;
  const pausedRef = useRef(paused); pausedRef.current = paused;

  // Phase 0.4: answers are kept on the phone and sent in batches — every 5 changed answers,
  // on question change, when the page is hidden and on submit. The server timer stays in charge.
  // 1.8a: integrity events ride along in the same call (save_progress); nothing is lost offline:
  // unsent answers and events stay on the phone and go as soon as the connection returns.
  const storeKey = `pje:attempt:${attempt.id}`;
  const eventsKey = `pje:attempt-events:${attempt.id}`;
  // 3.1: a practice quiz downloaded to answer offline is meant to be left and opened again later, so leaving the page
  // is not tracked or counted for it (only untimed practice quizzes can be downloaded).
  const integ = payload.offline_ready ? null : (payload.integrity ?? null);
  const token = useRef<string | null>(null);
  const sending = useRef<Promise<void> | null>(null);
  const events = useRef<PendingEvent[]>((() => { try { return JSON.parse(localStorage.getItem(eventsKey) ?? '[]') as PendingEvent[]; } catch { return []; } })());
  const offlineSince = useRef<number | null>(typeof navigator !== 'undefined' && !navigator.onLine ? Date.now() : null);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  const [leaves, setLeaves] = useState(integ?.leaves ?? 0);
  const [warn, setWarn] = useState(false);
  const persist = () => { try { localStorage.setItem(storeKey, JSON.stringify(pending.current)); } catch { /* storage full or blocked */ } };
  const persistEvents = () => { try { localStorage.setItem(eventsKey, JSON.stringify(events.current)); } catch { /* ignore */ } };
  const answerKey = `pje:attempt-answer:${attempt.id}`;
  const queued = useRef<QueuedAnswer | null>(null);
  const answering = useRef<Promise<void> | null>(null);
  const [sendState, setSendState] = useState<'idle' | 'sending' | 'waiting'>('idle');
  const [feedback, setFeedback] = useState<{ q: AttemptQuestion; response: Record<string, unknown>; fb: InstantFeedback; last: boolean } | null>(null);
  const [blankAsk, setBlankAsk] = useState(false);
  const persistQueued = () => { try { if (queued.current) localStorage.setItem(answerKey, JSON.stringify(queued.current)); else localStorage.removeItem(answerKey); } catch { /* ignore */ } };
  const forget = () => { for (const k of [storeKey, eventsKey, answerKey, markedKey, `pje:left:${attempt.id}`, `pje:seen:${attempt.id}`]) { try { localStorage.removeItem(k); } catch { /* ignore */ } } };
  const record = (e: Omit<PendingEvent, 'id'>) => {
    if (!integ) return;
    events.current = [...events.current, { id: newId(), q: iRef.current + 1, ...e }].slice(-200);
    persistEvents();
  };
  const endOffline = () => {
    if (offlineSince.current == null) return;
    const at = offlineSince.current; offlineSince.current = null;
    record({ type: 'offline', at: new Date(at).toISOString(), seconds: Math.max(1, Math.round((Date.now() - at) / 1000)) });
  };

  const flushAll = useCallback(async (): Promise<void> => {
    if (sending.current) await sending.current;
    const batch = pending.current;
    const evs = events.current.slice(0, 50);
    const since = creditSince.current;
    const off = since != null ? Math.round((Date.now() - since) / 1000) : 0;
    if (!Object.keys(batch).length && !evs.length && since == null) return;
    pending.current = {};
    setSaveState('saving');
    sending.current = (async () => {
      const { data, error } = await supabase.rpc('save_progress', { p_attempt: attempt.id, p_answers: batch as never, p_events: evs as never, p_offline_seconds: off });
      if (error && !error.code) markOffline();
      if (error) {
        pending.current = { ...batch, ...pending.current }; // keep for the next try
        persist();
        setSaveState('error');
        // No answer from the server while the page is open = a network problem, never the student's fault.
        if (!error.code && offlineSince.current == null) offlineSince.current = Date.now();
        return;
      }
      const sent = new Set(evs.map((e) => e.id));
      events.current = events.current.filter((e) => !sent.has(e.id));
      persistEvents();
      if (navigator.onLine) endOffline();
      const r = data as unknown as SaveResult;
      if (since != null && creditSince.current === since) {
        creditSince.current = null; setOfflineAt(null);
        try { localStorage.removeItem(offlineKey(attempt.id)); } catch { /* ignore */ }
      }
      if (r.deadline_at !== undefined) setDeadlineIso(r.deadline_at);
      if (r.credit_seconds != null) setCreditUsed(r.credit_seconds);
      if (r.added_seconds) toast.info('Time added back', `${fmtLeft(r.added_seconds * 1000)} for the time you were offline.`);
      if (integ) setLeaves(r.leaves);
      if (r.closed) {
        toast.info(r.submitted ? 'Quiz submitted' : 'Attempt submitted', r.message ?? undefined);
        forget();
        void qc.invalidateQueries({ queryKey: ['attempt', attempt.id] });
        void qc.invalidateQueries({ queryKey: ['my-assessments'] });
        return;
      }
      setSaveState('saved');
      persist();
      if (events.current.length) setTimeout(() => void flushAll(), 0); // e.g. the "connection lost" note just recorded
    })();
    await sending.current;
    sending.current = null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt.id, qc, toast]);

  const setAnswer = (qid: string, resp: Record<string, unknown>) => {
    setAnswers((a) => ({ ...a, [qid]: resp }));
    pending.current[qid] = resp;
    persist();
    setSaveState('idle');
    if (Object.keys(pending.current).length >= 5) void flushAll();
  };

  // 1.8b: send the submitted answer; the reply locks it and brings the next question. If there is no connection,
  // the answer stays on the phone and goes when the connection returns (online event, the safety timer or "Try again").
  // The time spent waiting is sent along and added back to the timer by the server (max 10 minutes per attempt).
  const sendAnswer = useCallback(async (): Promise<void> => {
    if (answering.current) return answering.current;
    const qa = queued.current;
    if (!qa) return;
    answering.current = (async () => {
      setSendState('sending');
      const evs = events.current.slice(0, 50);
      const waited = qa.since != null ? Math.round((Date.now() - qa.since) / 1000) : 0;
      const { data, error } = await supabase.rpc('answer_current', { p_attempt: attempt.id, p_question: qa.qid, p_response: qa.response as never, p_events: evs as never, p_offline_seconds: waited });
      if (error) {
        if (!error.code) { // no reply: a network problem
          if (qa.since == null) { qa.since = Date.now(); persistQueued(); }
          if (offlineSince.current == null) offlineSince.current = Date.now();
          setSendState('waiting');
          return;
        }
        queued.current = null; persistQueued(); setSendState('idle');
        toast.error('Answer not accepted', errorMessage(error));
        void qc.invalidateQueries({ queryKey: ['attempt', attempt.id] });
        return;
      }
      const sent = new Set(evs.map((e) => e.id));
      events.current = events.current.filter((e) => !sent.has(e.id));
      persistEvents();
      queued.current = null; persistQueued();
      delete pending.current[qa.qid]; persist();
      if (navigator.onLine) endOffline();
      const r = data as unknown as AnswerResult;
      setSendState('idle');
      if (r.closed) {
        toast.info(r.submitted ? 'Quiz submitted' : 'Attempt submitted', r.message ?? undefined);
        forget();
        void qc.invalidateQueries({ queryKey: ['attempt', attempt.id] });
        void qc.invalidateQueries({ queryKey: ['my-assessments'] });
        return;
      }
      if (r.leaves != null) setLeaves(r.leaves);
      setDeadlineIso(r.deadline_at);
      if (r.added_seconds > 0) toast.info('Time added back', `${fmtLeft(r.added_seconds * 1000)} was added to your timer for the time you waited offline.`);
      const answered = questionsRef.current.find((q) => q.id === qa.qid);
      setQuestions((l) => [...l.slice(0, r.current), ...(r.question ? [r.question] : [])]);
      if (r.question) setAnswers((a) => ({ ...a, [r.question!.id]: a[r.question!.id] ?? r.question!.response ?? {} }));
      setI(r.current);
      if (r.feedback && answered) setFeedback({ q: answered, response: qa.response, fb: r.feedback, last: !r.question });
    })();
    await answering.current;
    answering.current = null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt.id, qc, toast]);
  const sendAnswerRef = useRef(sendAnswer); sendAnswerRef.current = sendAnswer;

  const submitAnswer = (blankOk = false) => {
    const q = questions[i];
    if (!q || queued.current) return;
    let response = answers[q.id] ?? {};
    // An ordering question shows a starting order; submitting it untouched submits that order.
    if (q.type === 'ordering' && !isAnswered(q, response) && q.data.items?.length) response = { order: q.data.items.map((x) => x.id) };
    if (!blankOk && !isAnswered(q, response)) { setBlankAsk(true); return; }
    setBlankAsk(false);
    queued.current = { qid: q.id, response, since: typeof navigator !== 'undefined' && !navigator.onLine ? Date.now() : null };
    persistQueued();
    void sendAnswer();
  };

  const rec = useIntegrityRecorder({
    attemptId: attempt.id, s: integ, record, question: () => iRef.current + 1,
    onReturn: (counts) => {
      if (counts) { setLeaves((l) => l + 1); setWarn(true); }
      void flushAll();
    },
  });

  // Restore answers that were not sent (e.g. the phone lost signal or the tab closed).
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey) ?? '{}') as Record<string, Record<string, unknown>>;
      const ids = new Set(one ? [questions[i]?.id].filter(Boolean) : questions.map((qq) => qq.id));
      const keep = Object.fromEntries(Object.entries(saved).filter(([k]) => ids.has(k)));
      if (Object.keys(keep).length) {
        pending.current = { ...keep, ...pending.current };
        setAnswers((a) => ({ ...a, ...keep }));
      }
    } catch { /* ignore */ }
    if (Object.keys(pending.current).length || events.current.length) void flushAll();
    // 1.8b: an answer submitted but not yet sent (the phone lost signal or the page closed): send it now.
    if (one) {
      try {
        const qa = JSON.parse(localStorage.getItem(answerKey) ?? 'null') as QueuedAnswer | null;
        if (qa && qa.qid === questions[i]?.id) {
          queued.current = { ...qa, since: qa.since ?? Date.now() };
          setAnswers((a) => ({ ...a, [qa.qid]: qa.response }));
          void sendAnswerRef.current();
        } else localStorage.removeItem(answerKey);
      } catch { /* ignore */ }
    }
    void supabase.auth.getSession().then(({ data }) => { token.current = data.session?.access_token ?? null; });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, sess) => { token.current = sess?.access_token ?? null; });
    // Send when the learner switches app or locks the phone; keepalive survives the page closing.
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flushAll();
    };
    const onPageHide = () => {
      const batch = pending.current;
      const evs = events.current.slice(0, 50);
      if ((!Object.keys(batch).length && !evs.length) || !token.current) return;
      try {
        void fetch(`${env.supabaseUrl}/rest/v1/rpc/save_progress`, {
          method: 'POST', keepalive: true,
          headers: { apikey: env.supabaseAnonKey, authorization: `Bearer ${token.current}`, 'content-type': 'application/json' },
          body: JSON.stringify({ p_attempt: attempt.id, p_answers: batch, p_events: evs }),
        });
      } catch { /* the local copy is restored next time */ }
    };
    // Back online: send what was kept on the phone straight away.
    // The connection-lost note is recorded here too, so it is kept even when no answers were waiting to be sent.
    const onOnline = () => { setOnline(true); void sendAnswerRef.current(); endOffline(); void flushAll(); };
    const onOffline = () => { setOnline(false); if (offlineSince.current == null) offlineSince.current = Date.now(); markOffline(); };
    const safety = setInterval(() => {
      if (queued.current) void sendAnswerRef.current();
      if (Object.keys(pending.current).length || events.current.length || creditSince.current != null) void flushAll();
    }, 60_000);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      clearInterval(safety); sub.subscription.unsubscribe();
      document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt.id]);

  const submit = useCallback(async (auto = false) => {
    // 3.1: a downloaded practice quiz handed in without internet waits on the phone and is sent when back online.
    const queueOffline = () => {
      persist(); persistEvents();
      if (user) queueHandIn(user.id, { kind: 'attempt', id: attempt.id, title: assessment.title, at: Date.now() });
      setSubmitting(false); setConfirm(false); setHandedOffline(true);
      window.scrollTo({ top: 0 });
    };
    if (payload.offline_ready && !navigator.onLine) return queueOffline();
    setSubmitting(true);
    // 1.8b: an answer waiting on the phone goes first; whatever is typed on the current question is saved as a draft
    // below, so when time runs out it is submitted with the attempt.
    if (queued.current) await sendAnswerRef.current();
    await flushAll();
    // Never submit over answers that haven't reached the server.
    if (Object.keys(pending.current).length) {
      if (payload.offline_ready) return queueOffline();
      if (!auto) {
        setSubmitting(false);
        setConfirm(false);
        return toast.error('Not submitted yet', 'Your answers are kept on this phone but could not be sent. Check your connection, then press Submit again.');
      }
      // Time is up: keep trying during the server's grace period before handing in.
      for (let k = 0; k < 3 && Object.keys(pending.current).length; k++) {
        await new Promise((r) => setTimeout(r, 6000));
        await flushAll();
      }
    }
    const { error } = await supabase.rpc('submit_attempt', { p_attempt: attempt.id });
    setSubmitting(false);
    setConfirm(false);
    if (error) return toast.error('Submission failed', errorMessage(error));
    forget();
    toast.success('Submitted', 'Your answers have been submitted.');
    void qc.invalidateQueries({ queryKey: ['attempt', attempt.id] });
    void qc.invalidateQueries({ queryKey: ['my-assessments'] });
    void qc.invalidateQueries({ queryKey: ['progress'] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt.id]);

  useEffect(() => {
    if (!deadline) return;
    const t = setInterval(() => {
      const ms = deadline - (Date.now() + skew);
      setLeft(ms);
      if (ms <= 0 && !pausedRef.current) {
        clearInterval(t);
        void submit(true);
      }
    }, 1000);
    return () => clearInterval(t);
  }, [deadline, skew, submit]);

  useEffect(() => {
    const warnUnload = (e: BeforeUnloadEvent) => {
      if ((Object.keys(pending.current).length || queued.current) && !navigator.onLine) e.preventDefault();
    };
    window.addEventListener('beforeunload', warnUnload);
    return () => window.removeEventListener('beforeunload', warnUnload);
  }, []);

  useEffect(() => {
    const id = scrollTo.current;
    if (!id) return;
    scrollTo.current = null;
    requestAnimationFrame(() => {
      const el = document.getElementById(`qcard-${id}`);
      el?.scrollIntoView({ block: 'start' });
      el?.focus({ preventScroll: true });
    });
  }, [page, confirm, panelOpen]);

  const q = questions[i];
  const answered = (qq: AttemptQuestion) => isAnswered(qq, answers[qq.id]);
  const unanswered = questions.filter((qq) => !answered(qq)).length;
  // 1.8e: move to a page (answers on screen are sent first, as when changing question) and jump to a question.
  const goPage = (pg: number) => { void flushAll(); const to = Math.min(Math.max(pg, 0), pageCount - 1); iRef.current = pages[to]?.[0] ?? 0; setPage(to); if (!scrollTo.current) window.scrollTo({ top: 0 }); };
  const goQuestion = (n: number) => {
    scrollTo.current = questions[n]?.id ?? null;
    setPanelOpen(false); setConfirm(false);
    goPage(pageOf(n));
  };
  const pageQs = paged ? (pages[page] ?? []).map((n) => questions[n]) : [];
  const panelItems: PanelItem[] = questions.map((qq, n) => ({ id: qq.id, n, answered: answered(qq), marked: marked.has(qq.id), current: pageOf(n) === page }));
  if (handedOffline) {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <PageHeader back={{ to: '/settings?tab=offline', label: 'My downloads' }} eyebrow="Practice quiz" title={assessment.title} />
        <Card data-testid="handed-in-offline"><CardBody className="space-y-2">
          <p className="text-lg font-bold text-ink-900">Handed in on this phone</p>
          <p className="text-ink-600">Your answers are kept here and sent by themselves when you are back online. Your marks appear then.</p>
        </CardBody></Card>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-5xl">
      <div className="sticky top-16 z-10 -mx-4 mb-6 border-b border-ink-200 bg-surface/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-2xl sm:border">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0"><p className="truncate font-bold text-ink-900">{assessment.title}</p><p className="text-xs text-ink-500">Attempt {attempt.attempt_no} · {paged ? `Page ${page + 1} of ${pageCount} · ${questions.length - unanswered} of ${questions.length} answered` : feedback ? `Question ${i} of ${total} · your result` : i < total ? `Question ${i + 1} of ${total}` : `All ${total} answered`}</p></div>
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium text-ink-500" aria-live="polite">{payload.offline_ready && !online ? <span data-testid="saved-on-phone"><Save className="mr-1 inline h-3 w-3" />Saved on this phone</span> : saveState === 'saving' ? <><Loader2 className="mr-1 inline h-3 w-3 animate-spin" />Saving</> : saveState === 'saved' ? <><Save className="mr-1 inline h-3 w-3" />Saved</> : saveState === 'error' ? <span className="text-red-600">Not saved — retrying</span> : null}</span>
            {left != null && <span role="timer" aria-label="Time remaining" className={cn('inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-mono text-sm font-bold', left < 60_000 ? 'bg-red-50 text-red-700' : left < 300_000 ? 'bg-sun-50 text-sun-700' : 'bg-ink-100 text-ink-800')}><Clock className="h-4 w-4" />{paused ? 'Paused' : fmtLeft(left)}</span>}
            {paged && <Button size="sm" variant="outline" className="lg:hidden" onClick={() => setPanelOpen(true)} data-testid="open-question-panel">Questions</Button>}
            <Button size="sm" onClick={() => setConfirm(true)}>Submit</Button>
          </div>
        </div>
      </div>

      {paused && (
        <Alert tone="warning" className="mb-4" title="Connection lost — your exam is paused">
          <span data-testid="mock-paused">Your answers are kept on this phone. The questions come back as soon as you’re online again, and the time you were offline is added back to your timer (up to 10 minutes in total).</span>
          <div className="mt-2"><Button size="sm" variant="outline" onClick={() => void flushAll()} data-testid="mock-retry">Try again now</Button></div>
        </Alert>
      )}
      {!paused && (!online || saveState === 'error') && sendState !== 'waiting' && (
        <Alert tone="warning" className="mb-4" title={online ? 'Saving is not working right now' : 'You are offline'}>
          <span data-testid="offline-note">Your answers are kept on this phone and sent automatically when the connection returns. Keep this page open if you can; if it closes, open the quiz again on this phone.</span>
        </Alert>
      )}
      {rec.showFullscreenPrompt && <div className="mb-4"><FullscreenPrompt onEnter={rec.enterFullscreen} /></div>}

      {one ? (
        <Card className={cn('relative mx-auto max-w-3xl overflow-hidden', integ?.block_copy && 'pje-protect')} data-testid="one-at-a-time">
          {integ?.watermark && <Watermark name={attempt.learner_name} />}
          {rec.away ? <HiddenQuestions /> : <CardBody className="space-y-5">
            <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-ink-100"><div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${Math.round((i / Math.max(total, 1)) * 100)}%` }} /></div>
            {feedback ? (
              <div className="space-y-4" data-testid="instant-feedback">
                <div className="flex flex-wrap items-center gap-2">
                  {feedback.fb.needs_manual ? <Badge tone="brand">Your teacher will mark this one</Badge>
                    : feedback.fb.is_correct ? <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" />}>Correct</Badge>
                    : <Badge tone="red" icon={<XCircle className="h-3 w-3" />}>Not quite</Badge>}
                </div>
                <p className="whitespace-pre-wrap font-semibold text-ink-900">{feedback.q.prompt}</p>
                <QuestionInput q={feedback.q} value={feedback.response} onChange={() => undefined} readOnly />
                {feedback.fb.answer_key && <CorrectAnswer q={{ ...feedback.q, answer_key: feedback.fb.answer_key }} />}
                {feedback.fb.explanation && <p className="rounded-xl bg-ink-50 p-3 text-sm text-ink-700"><strong>Explanation: </strong>{feedback.fb.explanation}</p>}
                <div className="flex justify-end border-t border-ink-100 pt-4">
                  <Button onClick={() => setFeedback(null)}>{feedback.last ? 'Finish' : 'Next question'}<ChevronRight className="h-4 w-4" /></Button>
                </div>
              </div>
            ) : i < total && questions[i] ? (() => { const cq = questions[i]; return (
              <>
                <SectionHead sections={assessment.sections} questions={questions} n={i} />
                <p className="text-xs font-bold uppercase tracking-wider text-brand-600" data-testid="question-of">Question {i + 1} of {total} · {Number(cq.marks)} mark{Number(cq.marks) === 1 ? '' : 's'}</p>
                <h2 id={`q-${cq.id}`} className="whitespace-pre-wrap text-lg font-semibold text-ink-900">{cq.prompt}</h2>
                <QuestionInput q={cq} value={answers[cq.id] ?? {}} readOnly={sendState !== 'idle'} onChange={(v) => setAnswer(cq.id, v)} />
                {sendState === 'waiting' && (
                  <Alert tone="warning" title="Saved on this phone — sending when you’re back online">
                    <span data-testid="answer-waiting">Keep this page open. The next question appears as soon as your answer reaches the server, and the time you wait is added back to your timer (up to 10 minutes).</span>
                    <div className="mt-2"><Button size="sm" variant="outline" onClick={() => void sendAnswer()}>Try again now</Button></div>
                  </Alert>
                )}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-100 pt-4">
                  <p className="text-xs text-ink-500">You can’t come back to a question after submitting its answer.</p>
                  <Button onClick={() => submitAnswer()} loading={sendState === 'sending'} disabled={sendState !== 'idle'} data-testid="submit-answer">Submit answer</Button>
                </div>
              </>
            ); })() : (
              <div className="space-y-4 py-4 text-center" data-testid="hand-in">
                <CheckCircle2 className="mx-auto h-10 w-10 text-growth-600" />
                <p className="text-lg font-bold text-ink-900">You’ve answered all {total} questions.</p>
                <p className="text-sm text-ink-600">Hand in your quiz to finish.</p>
                <Button variant="success" onClick={() => setConfirm(true)}>Hand in</Button>
              </div>
            )}
          </CardBody>}
        </Card>
      ) : paged ? (
      <div className="grid gap-6 lg:grid-cols-[1fr_15rem]" data-testid="quiz-pages">
        <div className="min-w-0 space-y-4">
          {paused ? <Card><CardBody><p className="py-8 text-center text-sm text-ink-500">Questions are hidden until you’re back online.</p></CardBody></Card> : rec.away ? <Card><HiddenQuestions /></Card> : pageQs.map((qq, k) => {
            const n = pages[page][k];
            const isMarked = marked.has(qq.id);
            return (
              <Card key={qq.id} id={`qcard-${qq.id}`} tabIndex={-1} className={cn('relative scroll-mt-36 overflow-hidden outline-none', integ?.block_copy && 'pje-protect', isMarked && 'border-sun-500')}>
                {integ?.watermark && <Watermark name={attempt.learner_name} />}
                <CardBody className="space-y-4">
                  <SectionHead sections={assessment.sections} questions={questions} n={n} />
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-brand-600">Question {n + 1} of {questions.length} · {Number(qq.marks)} mark{Number(qq.marks) === 1 ? '' : 's'}</p>
                    <button type="button" onClick={() => toggleMarked(qq.id)} aria-pressed={isMarked} data-testid="mark-for-review"
                      className={cn('inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold', isMarked ? 'border-sun-500 bg-sun-50 text-sun-800' : 'border-ink-200 text-ink-600 hover:border-ink-300')}>
                      <Flag className={cn('h-3.5 w-3.5', isMarked && 'fill-sun-500 text-sun-700')} />{isMarked ? 'Marked for review' : 'Mark for review'}
                    </button>
                  </div>
                  <h2 id={`q-${qq.id}`} className="whitespace-pre-wrap text-lg font-semibold text-ink-900">{qq.prompt}</h2>
                  <QuestionInput q={qq} value={answers[qq.id] ?? {}} onChange={(v) => { iRef.current = n; setAnswer(qq.id, v); }} />
                </CardBody>
              </Card>
            );
          })}
          <div className="flex items-center justify-between gap-3">
            <Button variant="outline" disabled={page === 0} onClick={() => goPage(page - 1)} leftIcon={<ChevronLeft className="h-4 w-4" />}>Previous</Button>
            <span className="text-sm font-medium text-ink-600" data-testid="page-of">Page {page + 1} of {pageCount}</span>
            {page < pageCount - 1 ? <Button onClick={() => goPage(page + 1)}>Next<ChevronRight className="h-4 w-4" /></Button> : <Button variant="success" onClick={() => { void flushAll(); setConfirm(true); }}>Hand in</Button>}
          </div>
        </div>
        <nav aria-label="Questions" className="card sticky top-36 hidden h-fit p-4 lg:block">
          <p className="mb-3 text-xs font-bold uppercase tracking-wider text-ink-400">Questions</p>
          <QuestionPanel items={panelItems} onGo={goQuestion} />
        </nav>
      </div>
      ) : (
      <div className="grid gap-6 lg:grid-cols-[1fr_14rem]">
        <Card className={cn('relative overflow-hidden', integ?.block_copy && 'pje-protect')}>
          {integ?.watermark && <Watermark name={attempt.learner_name} />}
          {paused ? <CardBody><p className="py-8 text-center text-sm text-ink-500">Questions are hidden until you’re back online.</p></CardBody> : rec.away ? <HiddenQuestions /> : <CardBody className="space-y-5">
            <SectionHead sections={assessment.sections} questions={questions} n={i} />
            <div className="flex items-start justify-between gap-3">
              <p className="text-xs font-bold uppercase tracking-wider text-brand-600">Question {i + 1} · {Number(q.marks)} mark{Number(q.marks) === 1 ? '' : 's'}</p>
              <button onClick={() => setFlags((f) => { const n = new Set(f); if (n.has(q.id)) n.delete(q.id); else n.add(q.id); return n; })} className={cn('inline-flex items-center gap-1 text-xs font-semibold', flags.has(q.id) ? 'text-sun-700' : 'text-ink-400 hover:text-ink-700')} aria-pressed={flags.has(q.id)}><Flag className="h-3.5 w-3.5" />{flags.has(q.id) ? 'Flagged' : 'Flag for review'}</button>
            </div>
            <h2 id={`q-${q.id}`} className="whitespace-pre-wrap text-lg font-semibold text-ink-900">{q.prompt}</h2>
            <QuestionInput q={q} value={answers[q.id] ?? {}} onChange={(v) => setAnswer(q.id, v)} />
            <div className="flex justify-between border-t border-ink-100 pt-4">
              <Button variant="outline" disabled={i === 0} onClick={() => { void flushAll(); setI(i - 1); }} leftIcon={<ChevronLeft className="h-4 w-4" />}>Previous</Button>
              {i < questions.length - 1 ? <Button onClick={() => { void flushAll(); setI(i + 1); }}>Next<ChevronRight className="h-4 w-4" /></Button> : <Button variant="success" onClick={() => setConfirm(true)}>Review & submit</Button>}
            </div>
          </CardBody>}
        </Card>
        <nav aria-label="Questions" className="card h-fit p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-ink-400">Questions</p>
          <ol className="mt-3 grid grid-cols-6 gap-2 lg:grid-cols-4">
            {questions.map((qq, j) => (
              <li key={qq.id}><button onClick={() => { void flushAll(); setI(j); }} aria-current={j === i ? 'step' : undefined} aria-label={`Question ${j + 1}${answered(qq) ? ', answered' : ''}${flags.has(qq.id) ? ', flagged' : ''}`}
                className={cn('relative flex h-10 w-full items-center justify-center rounded-lg border text-sm font-bold', j === i ? 'border-brand-600 bg-brand-600 text-white' : answered(qq) ? 'border-growth-500/40 bg-growth-50 text-growth-700' : 'border-ink-200 text-ink-600 hover:border-ink-300')}>
                {j + 1}{flags.has(qq.id) && <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-sun-500" />}
              </button></li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-ink-500">{questions.length - unanswered} of {questions.length} answered</p>
        </nav>
      </div>
      )}

      {integ && <LeaveWarning open={warn} leaves={leaves} s={integ} onBack={() => setWarn(false)} />}
      {paged && <>
        <Dialog open={panelOpen} onOpenChange={setPanelOpen} title="Questions" size="sm"><QuestionPanel items={panelItems} onGo={goQuestion} /></Dialog>
        <HandInDialog open={confirm} onOpenChange={setConfirm} loading={submitting} onGo={goQuestion} onHandIn={() => void submit()}
          unanswered={questions.flatMap((qq, n) => (answered(qq) ? [] : [n]))} marked={questions.flatMap((qq, n) => (marked.has(qq.id) ? [n] : []))} />
      </>}
      <ConfirmDialog open={confirm && !paged} onOpenChange={setConfirm} title="Submit your answers?" confirmLabel="Submit now" loading={submitting} onConfirm={() => void submit()}
        description={one
          ? (total - i > 0 ? `${total - i} question${total - i === 1 ? '' : 's'} not answered yet will be left blank. You cannot change answers after submitting.` : 'You cannot change your answers after submitting.')
          : unanswered ? `You have ${unanswered} unanswered question${unanswered === 1 ? '' : 's'}. You cannot change answers after submitting.` : 'You cannot change your answers after submitting.'} />
      <ConfirmDialog open={blankAsk} onOpenChange={setBlankAsk} title="Leave this question blank?" description="You can’t come back to it." confirmLabel="Leave it blank"
        onConfirm={() => submitAnswer(true)} />
    </div>
  );
}

/** 2.6: a mock section's title and instructions, above the first question of each section. */
function SectionHead({ sections, questions, n }: { sections?: AttemptSection[]; questions: AttemptQuestion[]; n: number }) {
  if (!sections?.length) return null;
  const sec = questions[n]?.section ?? 1;
  if (n > 0 && (questions[n - 1]?.section ?? 1) === sec) return null;
  const s = sections.find((x) => x.section === sec);
  if (!s) return null;
  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50 p-3" data-testid="section-head">
      <p className="font-bold text-brand-800">{s.title}</p>
      <p className="text-xs text-brand-700">{s.count} question{s.count === 1 ? '' : 's'}{s.best ? ` · your best ${s.best} count` : ''}</p>
      <p className="mt-1 whitespace-pre-wrap text-sm text-ink-700">{sectionInstructions(s, s.count)}</p>
    </div>
  );
}

function fmtLeft(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(ss).padStart(2, '0')}`;
}

export function isAnswered(q: AttemptQuestion, v: Record<string, unknown> | undefined) {
  if (!v) return false;
  switch (q.type) {
    case 'multiple_choice': case 'true_false': return Boolean(v.option_id);
    case 'multiple_select': return Array.isArray(v.option_ids) && v.option_ids.length > 0;
    case 'matching': return Boolean(v.pairs && Object.keys(v.pairs as object).length);
    case 'ordering': return Array.isArray(v.order) && v.order.length > 0;
    case 'file_upload': return Boolean(v.url);
    default: return typeof v.text === 'string' && v.text.trim().length > 0;
  }
}

export function QuestionInput({ q, value, onChange, readOnly }: { q: AttemptQuestion; value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; readOnly?: boolean }) {
  const labelled = { 'aria-labelledby': `q-${q.id}` };
  switch (q.type) {
    case 'multiple_choice':
    case 'true_false':
      return (
        <div role="radiogroup" {...labelled} className="space-y-2.5">
          {q.options.map((o) => (
            <label key={o.id} className={cn('flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3.5 transition', value.option_id === o.id ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-100' : 'border-ink-200 hover:border-ink-300')}>
              <input type="radio" name={q.id} className="h-4 w-4 accent-brand-600" checked={value.option_id === o.id} disabled={readOnly} onChange={() => onChange({ option_id: o.id })} />
              <span className="text-ink-800">{o.label}</span>
            </label>
          ))}
        </div>
      );
    case 'multiple_select': {
      const sel = new Set((value.option_ids as string[]) ?? []);
      return (
        <fieldset {...labelled} className="space-y-2.5">
          <p className="text-sm text-ink-500">Select all that apply.</p>
          {q.options.map((o) => (
            <label key={o.id} className={cn('flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3.5', sel.has(o.id) ? 'border-brand-600 bg-brand-50' : 'border-ink-200 hover:border-ink-300')}>
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={sel.has(o.id)} disabled={readOnly} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(o.id); else n.delete(o.id); onChange({ option_ids: [...n] }); }} />
              <span>{o.label}</span>
            </label>
          ))}
        </fieldset>
      );
    }
    case 'fill_blank':
    case 'short_answer':
      return <Input {...labelled} value={(value.text as string) ?? ''} disabled={readOnly} maxLength={500} onChange={(e) => onChange({ text: e.target.value })} placeholder="Type your answer" />;
    case 'essay':
      return <Textarea {...labelled} rows={10} value={(value.text as string) ?? ''} disabled={readOnly} maxLength={20000} onChange={(e) => onChange({ text: e.target.value })} placeholder="Write your answer…" />;
    case 'file_upload':
      return (
        <div className="space-y-2">
          <Input {...labelled} type="url" value={(value.url as string) ?? ''} disabled={readOnly} onChange={(e) => onChange({ url: e.target.value })} placeholder="https:// link to your file (e.g. Google Drive, shared with your teacher)" />
          <p className="text-xs text-ink-500">Share a secure link to your work. Make sure your teacher has permission to open it.</p>
        </div>
      );
    case 'matching': {
      const pairs = (value.pairs as Record<string, string>) ?? {};
      return (
        <div className="space-y-3" {...labelled} role="group">
          {(q.data.left ?? []).map((l) => (
            <div key={l.id} className="grid items-center gap-2 rounded-xl border border-ink-200 p-3 sm:grid-cols-2">
              <span className="font-medium text-ink-800">{l.text}</span>
              <Select aria-label={`Match for ${l.text}`} value={pairs[l.id] ?? ''} disabled={readOnly} onChange={(e) => onChange({ pairs: { ...pairs, [l.id]: e.target.value } })}>
                <option value="">Choose a match…</option>
                {(q.data.right ?? []).map((r) => <option key={r.id} value={r.id}>{r.text}</option>)}
              </Select>
            </div>
          ))}
        </div>
      );
    }
    case 'ordering': {
      const items = q.data.items ?? [];
      const order = ((value.order as string[])?.length ? (value.order as string[]) : items.map((x) => x.id));
      const move = (idx: number, d: -1 | 1) => { const n = [...order]; const j = idx + d; [n[idx], n[j]] = [n[j], n[idx]]; onChange({ order: n }); };
      return (
        <ol className="space-y-2" {...labelled}>
          <p className="text-sm text-ink-500">Put the items in the correct order using the arrows.</p>
          {order.map((id, idx) => (
            <li key={id} className="flex items-center gap-3 rounded-xl border border-ink-200 bg-surface px-3 py-2.5">
              <span className="w-6 text-center text-sm font-bold text-ink-400">{idx + 1}</span>
              <span className="flex-1">{items.find((x) => x.id === id)?.text}</span>
              {!readOnly && <>
                <Button size="icon" variant="ghost" disabled={idx === 0} onClick={() => move(idx, -1)} aria-label="Move up" className="h-8 w-8"><ArrowUp className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" disabled={idx === order.length - 1} onClick={() => move(idx, 1)} aria-label="Move down" className="h-8 w-8"><ArrowDown className="h-4 w-4" /></Button>
              </>}
            </li>
          ))}
        </ol>
      );
    }
    default:
      return <p className="text-sm text-ink-500">Unsupported question type.</p>;
  }
}

// ---------------------------------------------------------------------------
export function AttemptReview({ payload, back, grader }: { payload: AttemptPayload; back: { to: string; label: string }; grader?: React.ReactNode }) {
  const { attempt, assessment, result, released, questions } = payload;
  const integrityVisible = useFeature('quiz_integrity').visible;
  const activePenalties = (payload.penalties ?? []).filter((p) => !p.undone_at);
  // Teachers see the answers still to mark first (question numbers stay as on the paper); learners see the paper order.
  const numbered = questions.map((q, i) => ({ q, n: i }));
  const waiting = numbered.filter(({ q }) => toMark(q));
  const ordered: { q: AttemptQuestion; n: number; head?: { id: string; text: string } }[] = payload.is_manager && waiting.length
    ? [...waiting.map((x, i) => (i === 0 ? { ...x, head: { id: 'to-mark-heading', text: `To mark (${waiting.length})` } } : x)),
       ...numbered.filter(({ q }) => !toMark(q)).map((x, i) => (i === 0 ? { ...x, head: { id: 'marked-heading', text: 'Already marked' } } : x))]
    : numbered;
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader back={back} eyebrow={`Attempt ${attempt.attempt_no}${payload.is_manager ? ` · ${attempt.learner_name}` : ''}`} title={assessment.title}
        description={`Submitted ${fmtDateTime(attempt.submitted_at)}${attempt.auto_submitted ? (attempt.auto_reason === 'leave_limit' ? ' (automatically after leaving the quiz more times than allowed)' : ' (automatically when time ran out)') : ''}`} />
      {grader}
      {payload.is_manager && payload.events && (payload.events.length > 0 || integrityVisible) && <IntegrityTimeline events={payload.events} />}
      {attempt.not_counted && <Alert tone="warning" title="This attempt is not counted">Your teacher kept it for the record but left it out of your score and best attempt.</Alert>}
      {attempt.void && <Alert tone="info" title="Closed by your teacher">This attempt was closed without a score.</Alert>}
      {activePenalties.length > 0 && <Alert tone="error" title={payload.is_manager ? 'Penalties on this attempt' : 'Your teacher gave a penalty on this attempt'}><PenaltyNote penalties={activePenalties} /></Alert>}
      {!released ? (
        <Alert tone="info" title="Submitted — results not released yet">{assessment.results_release_at ? <span data-testid="results-on">Results open on {fmtDateTime(assessment.results_release_at)}.</span> : assessment.results_visibility === 'after_close' ? `Results are released after the assessment closes${assessment.closes_at ? ` (${fmtDateTime(assessment.closes_at)})` : ''}.` : 'Your teacher will release results after marking.'}</Alert>
      ) : result && (
        <Card className={cn('overflow-hidden', result.passed ? 'ring-2 ring-growth-500/30' : '')}>
          <CardBody className="flex flex-wrap items-center gap-6">
            <div className={cn('flex h-20 w-20 items-center justify-center rounded-2xl text-2xl font-extrabold', result.pending_manual ? 'bg-brand-50 text-brand-700' : result.passed ? 'bg-growth-50 text-growth-700' : 'bg-sun-50 text-sun-700')}>{Math.round(Number(result.percentage))}%</div>
            <div>
              <p className="text-xl font-extrabold">{result.pending_manual ? 'Awaiting teacher marking' : result.passed ? 'Passed 🎉' : 'Not passed yet'}</p>
              <p className="text-ink-600">Score {Number(result.score)} / {Number(result.max_score)} · pass mark {Number(assessment.pass_mark_pct)}%</p>
              {assessment.mock && !result.pending_manual && !result.not_counted && mockGrade(Number(result.percentage)) && <p className="mt-1 font-bold text-ink-900" data-testid="mock-grade">Mock grade: {mockGrade(Number(result.percentage))!.grade}</p>}
              {result.sections && result.sections.length > 0 && <ul className="mt-2 flex flex-wrap gap-2" data-testid="section-scores">{result.sections.map((x) => (
                <li key={x.section}><Badge tone="neutral">{assessment.sections?.find((y) => y.section === x.section)?.title ?? `Section ${sectionLetter(x.section)}`}: {Number(x.score)} / {Number(x.max)}</Badge></li>
              ))}</ul>}
              {result.raw_score != null && (result.pending_manual
                ? <p className="text-sm text-red-700" data-testid="raw-score">The penalty will be taken off once your teacher has marked every answer</p>
                : <p className="text-sm text-red-700" data-testid="raw-score">Marked {Number(result.raw_score)} / {Number(result.max_score)} before the penalty</p>)}
            </div>
            {!payload.is_manager && <Link to={`/learn/assessments/${assessment.id}`} className="ml-auto text-sm font-semibold text-brand-700">Back to assessment</Link>}
          </CardBody>
        </Card>
      )}
      {(released || payload.is_manager) && ordered.map(({ q, n, head }) => (
        <div key={q.id} className="space-y-3">
        {head && <h2 id={head.id} className="scroll-mt-20 pt-2 text-sm font-bold uppercase tracking-wider text-ink-500" data-testid={head.id}>{head.text}</h2>}
        <Card>
          <CardBody className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wider text-ink-400">Question {n + 1} · {q.type.replace(/_/g, ' ')}</p>
              {q.needs_manual && q.awarded_marks == null ? <Badge tone="brand">Needs marking</Badge> : q.is_correct ? <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" />}>{Number(q.awarded_marks)}/{Number(q.marks)}</Badge> : <Badge tone={Number(q.awarded_marks) > 0 ? 'amber' : 'red'} icon={<XCircle className="h-3 w-3" />}>{Number(q.awarded_marks ?? 0)}/{Number(q.marks)}</Badge>}
            </div>
            <p id={`q-${q.id}`} className="whitespace-pre-wrap font-semibold text-ink-900">{q.prompt}</p>
            <QuestionInput q={q} value={q.response ?? {}} onChange={() => undefined} readOnly />
            {q.answer_key && <CorrectAnswer q={q} />}
            {q.feedback && <Alert tone="info" title="Teacher feedback">{q.feedback}</Alert>}
            {q.explanation && <p className="rounded-xl bg-ink-50 p-3 text-sm text-ink-700"><strong>Explanation: </strong>{q.explanation}</p>}
            {payload.is_manager && q.needs_manual && <GradeQuestion attemptId={attempt.id} assessmentId={payload.assessment.id} q={q} />}
          </CardBody>
        </Card>
        </div>
      ))}
    </div>
  );
}

/** After a mark is saved: refresh this attempt and, straight away, every list and count that shows
 *  "needs marking" for this quiz, so the student leaves "Needs marking" before the teacher goes back. */
export function markingChanged(qc: ReturnType<typeof useQueryClient>, attemptId: string, assessmentId: string) {
  void qc.invalidateQueries({ queryKey: ['attempt', attemptId] });
  void qc.invalidateQueries({ queryKey: ['assessment-results', assessmentId], refetchType: 'all' });
  void qc.invalidateQueries({ queryKey: ['pending-manual'], refetchType: 'all' });
  void qc.invalidateQueries({ queryKey: ['teacher-assessments'] });
}
const toMark = (q: AttemptQuestion) => Boolean(q.needs_manual) && q.awarded_marks == null;

export function CorrectAnswer({ q }: { q: AttemptQuestion }) {
  const k = q.answer_key ?? {};
  let text = '';
  if (Array.isArray(k.correct)) text = q.options.filter((o) => (k.correct as string[]).includes(o.id)).map((o) => o.label).join(', ');
  else if (Array.isArray(k.accepted)) text = (k.accepted as string[]).join(' / ');
  else if (k.pairs) text = Object.entries(k.pairs as Record<string, string>).map(([l, r]) => `${q.data.left?.find((x) => x.id === l)?.text} → ${q.data.right?.find((x) => x.id === r)?.text}`).join('; ');
  else if (Array.isArray(k.order)) text = (k.order as string[]).map((id) => q.data.items?.find((x) => x.id === id)?.text).join(' → ');
  if (!text) return null;
  return <p className="rounded-xl bg-growth-50 p-3 text-sm text-growth-700"><strong>Correct answer: </strong>{text}</p>;
}

function GradeQuestion({ attemptId, assessmentId, q }: { attemptId: string; assessmentId: string; q: AttemptQuestion }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [marks, setMarks] = useState(q.awarded_marks != null ? String(q.awarded_marks) : '');
  const [fb, setFb] = useState(q.feedback ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50/40 p-4">
      <p className="text-sm font-bold text-ink-900">Mark this answer</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-[8rem_1fr]">
        <label className="text-sm"><span className="mb-1 block font-semibold">Marks (max {Number(q.marks)})</span><Input type="number" min={0} max={Number(q.marks)} step="0.5" value={marks} onChange={(e) => setMarks(e.target.value)} /></label>
        <label className="text-sm"><span className="mb-1 block font-semibold">Feedback</span><Textarea rows={2} value={fb} onChange={(e) => setFb(e.target.value)} /></label>
      </div>
      <Button size="sm" className="mt-3" loading={busy} disabled={marks === ''} onClick={async () => {
        setBusy(true);
        const { error } = await supabase.rpc('grade_answer', { p_attempt: attemptId, p_question: q.id, p_marks: Number(marks), p_feedback: fb || null as never });
        setBusy(false);
        if (error) toast.error('Could not save mark', error.message); else { toast.success('Mark saved'); markingChanged(qc, attemptId, assessmentId); }
      }}>Save mark</Button>
    </div>
  );
}

/** Teacher view of a learner's attempt with manual grading. */
export function GradeAttemptPage() {
  const { attemptId } = useParams();
  const { data, isLoading, error } = useAttempt(attemptId);
  if (isLoading) return <LoadingBlock />;
  if (error || !data) return <EmptyState title="Attempt not available" description={errorMessage(error)} />;
  if (data.attempt.status === 'in_progress') return <Alert tone="info">This attempt is still in progress.</Alert>;
  return <AttemptReview payload={data} back={{ to: `/teach/assessments/${data.assessment.id}?tab=results`, label: 'Results' }} grader={<MarkingBar payload={data} />} />;
}

/** On the marking page: how many answers are left here, and a jump to the next student waiting to be marked. */
function MarkingBar({ payload }: { payload: AttemptPayload }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const left = payload.questions.filter(toMark).length;
  const manual = payload.questions.some((q) => q.needs_manual);
  if (!manual) return null;
  const next = async () => {
    setBusy(true);
    try {
      // Two students at most: the first one waiting may be this one.
      const rows = unwrap(await supabase.rpc('assessment_results_overview', { p_assessment: payload.assessment.id, p_limit: 2, p_offset: 0, p_show: 'marking' })) as { attempt_id: string | null; pending_manual: boolean | null; not_counted: boolean }[];
      const to = rows.find((r) => r.attempt_id && r.attempt_id !== payload.attempt.id && r.pending_manual && !r.not_counted);
      if (to?.attempt_id) { navigate(`/teach/attempts/${to.attempt_id}`); window.scrollTo(0, 0); }
      else toast.success('Nothing else to mark', 'Every other attempt on this quiz is marked.');
    } catch (e) { toast.error('Could not find the next student', errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="card flex flex-wrap items-center gap-3 p-4" data-testid="marking-bar">
      <p className="flex-1 text-sm font-semibold">{left ? <>{left} answer{left === 1 ? '' : 's'} to mark on this attempt — shown first below.</> : <span className="text-growth-700">Every answer on this attempt is marked.</span>}</p>
      {left > 0 && <Button size="sm" variant="ghost" onClick={() => document.getElementById('to-mark-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Go to answers</Button>}
      <Button size="sm" variant={left ? 'outline' : 'primary'} loading={busy} onClick={() => void next()}>Next student to mark<ChevronRight className="h-4 w-4" /></Button>
    </div>
  );
}
