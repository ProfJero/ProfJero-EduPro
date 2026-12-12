import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Flame, Target, XCircle } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, ConfirmDialog, EmptyState, LoadingBlock, PageHeader, useToast } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { useAuth } from '@/features/authentication/AuthProvider';
import { useOnline } from '@/components/app/ConnectionBanner';
import { offlineCopy, queueHandIn, readHandIns } from '@/lib/offline/store';
import { errorMessage } from '@/lib/utils';
import { fmtTime } from '@/lib/dates';
import { CorrectAnswer, isAnswered, QuestionInput, type AttemptQuestion } from '@/features/assessments/AttemptPage';
import { call, type ChallengePayload } from './api';
import { Leaderboard } from './Leaderboard';
import { warmOfflinePages } from '@/lib/offline/warmPages';
import { isOnline } from '@/lib/connection';

/** "9 pm", or "9:30 pm" (Ghana time = GMT; shown in the phone's time like the rest of the app). */
const openTime = (iso?: string) => {
  if (!iso) return '9 pm';
  const d = new Date(iso); const h = d.getHours(); const m = d.getMinutes();
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
};

const asQuestion = (q: ChallengePayload['questions'][number], response?: Record<string, unknown>): AttemptQuestion =>
  ({ ...q, marks: 1, response: response ?? (q.response as Record<string, unknown> | null) ?? {}, answer_key: (q as { answer?: Record<string, unknown> | null }).answer ?? null });

/** /learn/challenges/:id — take today's challenge (practice only), then see the answers and the class board. */
export function ChallengePage() {
  const { challengeId } = useParams();
  const { on, loading } = useFeature('daily_challenges');
  const offlineOn = useFeature('offline_mode').on;
  const online = useOnline();
  const { user } = useAuth();
  const uid = user?.id;
  const qc = useQueryClient();
  const toast = useToast();
  const [answers, setAnswers] = useState<Record<string, Record<string, unknown>>>({});
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  // 3.1: a challenge opened online is kept on the phone (questions only — answers never come before close),
  // so it can be answered offline later the same day. The hand-in is sent when the phone is back online.
  const data = useQuery({
    queryKey: ['challenge', challengeId], enabled: on && Boolean(challengeId), retry: false, staleTime: Infinity, networkMode: 'offlineFirst',
    queryFn: async () => {
      try {
        const r = await call<ChallengePayload>('start_daily_challenge', { p_id: challengeId });
        if (uid && offlineOn) {
          if (r.submitted) void offlineCopy.remove(uid, 'challenge', r.id);
          else { void offlineCopy.put(uid, 'challenge', r.id, r); warmOfflinePages(); }
        }
        return r;
      } catch (e) {
        const copy = uid && !isOnline() ? await offlineCopy.get<ChallengePayload>(uid, 'challenge', challengeId!) : null;
        if (copy) return { ...copy, offline_copy: true };
        throw e;
      }
    },
  });
  const [handedOffline, setHandedOffline] = useState(false);
  useEffect(() => {
    if (!uid || !challengeId) return;
    const read = () => setHandedOffline(readHandIns(uid).some((h) => h.kind === 'challenge' && h.id === challengeId));
    read();
    window.addEventListener('pje-handins', read);
    return () => window.removeEventListener('pje-handins', read);
  }, [uid, challengeId]);
  if ((loading && online) || data.isLoading) return <LoadingBlock />;
  if (!on) return <EmptyState icon={<Target className="h-6 w-6" />} title="Daily challenges are coming soon" />;
  if (data.error || (!data.data && !online)) {
    return !online
      ? <EmptyState icon={<Target className="h-6 w-6" />} title="This challenge needs the internet" description="Open a daily challenge once while online and it can then be answered here without a connection." />
      : <EmptyState icon={<Target className="h-6 w-6" />} title="This challenge isn’t available" description={errorMessage(data.error)} />;
  }
  const p = data.data!;
  const unanswered = p.questions.filter((q) => !isAnswered(asQuestion(q), answers[q.id])).length;

  const handInOffline = () => {
    if (!uid) return;
    queueHandIn(uid, { kind: 'challenge', id: p.id, title: p.title, at: Date.now(), answers });
    setConfirm(false);
    window.scrollTo({ top: 0 });
  };
  const submit = async () => {
    if (offlineOn && uid && !isOnline()) { handInOffline(); return; }
    setBusy(true);
    try {
      const r = await call<ChallengePayload>('submit_daily_challenge', { p_id: p.id, p_answers: answers });
      qc.setQueryData(['challenge', challengeId], r);
      void qc.invalidateQueries({ queryKey: ['my-challenges'] });
      void qc.invalidateQueries({ queryKey: ['challenge-board'] });
      setConfirm(false);
      window.scrollTo({ top: 0 });
    } catch (e) {
      if (offlineOn && uid && !isOnline()) handInOffline();
      else toast.error('Could not hand in', errorMessage(e));
    } finally { setBusy(false); }
  };

  if (handedOffline && !p.submitted) {
    return (
      <div className="space-y-6">
        <PageHeader back={{ to: '/learn', label: 'Home' }} eyebrow="Daily challenge · practice only" title={p.title} />
        <Card data-testid="challenge-handed-offline"><CardBody className="space-y-2">
          <p className="text-lg font-bold text-ink-900">Handed in on this phone</p>
          <p className="text-ink-600">Your answers are kept here and sent by themselves when you are back online.
            They count if they reach us before the challenge closes{p.closes_at ? ` at ${fmtTime(p.closes_at)}` : ''}; after that they are kept as practice, with no points or board place.</p>
        </CardBody></Card>
      </div>
    );
  }

  if (p.submitted) {
    return (
      <div className="space-y-6">
        <PageHeader back={{ to: '/learn', label: 'Home' }} eyebrow="Daily challenge · practice only" title={p.title} />
        <Card data-testid="challenge-result"><CardBody className="flex flex-wrap items-center gap-4">
          <p className="text-3xl font-extrabold text-brand-700">{p.correct} / {p.total}</p>
          <div className="flex flex-wrap gap-2">
            <Badge tone="brand">{p.points} points</Badge>
            {(p.streak ?? 0) > 0 && <Badge tone="amber" icon={<Flame className="h-3.5 w-3.5" />}>{p.streak}-day streak</Badge>}
          </div>
          <p className="w-full text-sm text-ink-500">This is practice: it does not count in your grades.</p>
          {p.late && <p className="w-full text-sm font-semibold text-sun-800" data-testid="challenge-late">Your answers reached us after the challenge closed, so they’re kept as practice: no points, XP or board place.</p>}
          {!p.answers_open && <p className="w-full text-sm font-semibold text-brand-800" data-testid="answers-open-note">Answers and explanations open at {openTime(p.answers_open_at)}.</p>}
        </CardBody></Card>
        <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]">
          <div className="space-y-4">
            {p.questions.map((q, i) => {
              const aq = asQuestion(q);
              return (
                <Card key={q.id}><CardBody className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <p id={`q-${q.id}`} className="font-semibold text-ink-900"><span className="mr-1 text-ink-400">{i + 1}.</span>{q.prompt}</p>
                    {(q as { correct?: boolean }).correct ? <CheckCircle2 className="h-5 w-5 shrink-0 text-growth-600" aria-label="Correct" /> : <XCircle className="h-5 w-5 shrink-0 text-red-600" aria-label="Not correct" />}
                  </div>
                  <QuestionInput q={aq} value={aq.response} onChange={() => undefined} readOnly />
                  {p.answers_open && !(q as { correct?: boolean }).correct && <CorrectAnswer q={aq} />}
                  {q.explanation && <p className="text-sm text-ink-600">{q.explanation}</p>}
                </CardBody></Card>
              );
            })}
          </div>
          {p.class_id && <div><Leaderboard classId={p.class_id} /></div>}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader back={{ to: '/learn', label: 'Home' }} eyebrow="Daily challenge · practice only" title={p.title}
        description={`${p.questions.length} questions${p.closes_at ? ` · closes at ${fmtTime(p.closes_at)}` : ''}. It does not count in your grades.`} />
      <div className="space-y-4">
        {p.questions.map((q, i) => (
          <Card key={q.id}><CardBody className="space-y-3">
            <p id={`q-${q.id}`} className="font-semibold text-ink-900"><span className="mr-1 text-ink-400">{i + 1}.</span>{q.prompt}</p>
            <QuestionInput q={asQuestion(q, answers[q.id])} value={answers[q.id] ?? {}} onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))} />
          </CardBody></Card>
        ))}
      </div>
      {unanswered > 0 && <Alert tone="info">{unanswered} {unanswered === 1 ? 'question is' : 'questions are'} not answered yet.</Alert>}
      <Button size="lg" onClick={() => (unanswered ? setConfirm(true) : void submit())} loading={busy} data-testid="challenge-submit">Hand in</Button>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="Hand in now?" description={`${unanswered} unanswered ${unanswered === 1 ? 'question counts' : 'questions count'} as wrong. You can only hand in once.`}
        confirmLabel="Hand in" loading={busy} onConfirm={submit} />
    </div>
  );
}
