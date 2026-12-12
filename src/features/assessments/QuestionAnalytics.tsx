import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Check, ChevronDown, ChevronUp } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, CardHeader, Dialog, EmptyState, Field, Input, LoadingBlock, Select, useToast } from '@/components/ui';

import { useFeature } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { useSearchParamState } from '@/lib/paging';
import { call as rpc, useClassChallenges } from '@/features/challenges/api';
import { qtypeLabel } from './QuestionBanks';

type Option = { id: string; label: string; correct: boolean; count: number; names: string[] };
type QStat = {
  id: string; position: number; type: string; prompt: string; marks: number; auto: boolean;
  answered: number; blank: number; correct: number; to_mark: number; pct: number | null; avg_mark_pct: number | null; manual: boolean;
  options: Option[] | null;
};
type Analytics = { mode: 'first' | 'best'; students: number; closed_for_all: boolean; classes: { id: string; name: string }[]; questions: QStat[] };

const RETEACH = 5;
const tomorrowIso = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10); // Ghana is on GMT all year
const todayIso = () => new Date(Date.now()).toISOString().slice(0, 10);
const tone = (p: number | null) => (p == null ? 'bg-ink-200' : p < 50 ? 'bg-red-500' : p < 75 ? 'bg-amber-500' : 'bg-green-600');

/** Results & marking › Questions: per question, how many got it right and what they chose. One request when opened. */
export function QuestionAnalytics({ assessment }: { assessment: { id: string; title: string } }) {
  const [modeParam, setMode] = useSearchParamState('qmode');
  const mode = modeParam === 'best' ? 'best' : 'first';
  const q = useQuery({
    queryKey: ['question-analytics', assessment.id, mode],
    queryFn: () => rpc<Analytics>('question_analytics', { p_assessment: assessment.id, p_mode: mode }),
  });
  const [adding, setAdding] = useState(false);
  const challenges = useFeature('daily_challenges');

  const modeSwitch = (
    <div className="inline-flex rounded-lg border border-ink-200 p-0.5" role="group" aria-label="Which attempt counts">
      {(['first', 'best'] as const).map((m) => (
        <button key={m} type="button" aria-pressed={mode === m} data-testid={`qa-mode-${m}`}
          className={`rounded-md px-3 py-1.5 text-sm font-semibold ${mode === m ? 'bg-brand-600 text-white' : 'text-ink-600'}`}
          onClick={() => setMode(m === 'first' ? '' : 'best')}>{m === 'first' ? 'First attempt' : 'Best attempt'}</button>
      ))}
    </div>
  );

  if (q.isLoading) return <div className="space-y-4">{modeSwitch}<LoadingBlock /></div>;
  if (q.error) return <Alert tone="error">{errorMessage(q.error)}</Alert>;
  const d = q.data!;
  const withData = d.questions.filter((x) => x.pct != null && x.answered > 0);
  const hardest = [...withData].sort((a, b) => a.pct! - b.pct! || b.answered - a.answered || a.position - b.position);
  const reteach = hardest.slice(0, RETEACH);
  const forChallenge = hardest.filter((x) => x.auto).slice(0, RETEACH);
  const sorted = [...d.questions].sort((a, b) => (a.pct ?? 101) - (b.pct ?? 101) || a.position - b.position);
  const number = (id: string) => d.questions.findIndex((x) => x.id === id) + 1;

  return (
    <div className="space-y-6" data-testid="question-analytics">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {modeSwitch}
        <p className="text-sm text-ink-500">
          {d.students} {d.students === 1 ? 'student' : 'students'} · {mode === 'first' ? 'each student’s first attempt' : 'each student’s best attempt'}. Attempts marked “not counted” are left out.
        </p>
      </div>

      {d.students === 0 ? <EmptyState title="No answers yet" description="Figures appear once students hand in." /> : (
        <>
          <Card data-testid="reteach">
            <CardHeader title="Reteach list" description={`The ${RETEACH} questions with the lowest percentage right.`} />
            <CardBody className="space-y-4">
              <ol className="space-y-2">
                {reteach.map((x) => (
                  <li key={x.id} className="flex items-start gap-3 text-sm">
                    <span className={`mt-0.5 shrink-0 rounded px-2 py-0.5 text-xs font-bold text-white ${tone(x.pct)}`}>{x.pct}%</span>
                    <span className="min-w-0"><span className="font-semibold">Q{number(x.id)}.</span> {x.prompt}</span>
                  </li>
                ))}
              </ol>
              {challenges.on && d.classes.length > 0 && (
                !d.closed_for_all ? (
                  <p className="text-sm text-ink-500" data-testid="reteach-wait">“Add to a daily challenge” appears once this assessment has closed for everyone, including any extended deadlines.</p>
                ) : forChallenge.length < RETEACH ? (
                  <p className="text-sm text-ink-500">A daily challenge needs {RETEACH} questions the computer can mark; this one has {forChallenge.length} with answers.</p>
                ) : (
                  <div className="space-y-1">
                    <Button leftIcon={<CalendarPlus className="h-4 w-4" />} onClick={() => setAdding(true)} data-testid="reteach-add">Add to a daily challenge</Button>
                    {forChallenge.some((x) => !reteach.includes(x)) && <p className="text-xs text-ink-500">Uses the {RETEACH} hardest questions the computer can mark.</p>}
                  </div>
                )
              )}
            </CardBody>
          </Card>

          <div className="space-y-3">
            <h3 className="text-base font-bold">All questions, hardest first</h3>
            {sorted.map((x) => <QuestionCard key={x.id} n={number(x.id)} q={x} />)}
          </div>
        </>
      )}
      {adding && <AddToChallenge assessment={assessment} classes={d.classes} questions={forChallenge} onClose={() => setAdding(false)} />}
    </div>
  );
}

function QuestionCard({ n, q }: { n: number; q: QStat }) {
  const [open, setOpen] = useState<string | null>(null);
  const total = q.answered || 1;
  return (
    <Card data-testid="qa-question">
      <CardBody className="space-y-3">
        <div className="flex items-start gap-3">
          <span className={`mt-0.5 shrink-0 rounded px-2 py-0.5 text-xs font-bold text-white ${tone(q.manual ? q.avg_mark_pct : q.pct)}`}>
            {q.manual ? (q.avg_mark_pct == null ? '—' : `${q.avg_mark_pct}%`) : q.pct == null ? '—' : `${q.pct}%`}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm"><span className="font-semibold">Q{n}.</span> {q.prompt}</p>
            <p className="mt-1 text-xs text-ink-500">
              {qtypeLabel(q.type)} ·{' '}
              {q.manual
                ? `average mark ${q.avg_mark_pct ?? '—'}% of answers marked so far${q.to_mark ? ` · ${q.to_mark} to mark` : ''}`
                : `${q.correct} of ${q.answered - q.to_mark} right`}
              {' · '}{q.answered} answered{q.blank ? ` · ${q.blank} left blank` : ''}
            </p>
          </div>
        </div>
        {q.options && (
          <ul className="space-y-1.5">
            {q.options.map((o) => {
              const pct = Math.round((100 * o.count) / total);
              return (
                <li key={o.id}>
                  <button type="button" className="w-full text-left" disabled={o.count === 0} aria-expanded={open === o.id}
                    onClick={() => setOpen(open === o.id ? null : o.id)} data-testid="qa-option">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {o.correct && <Check className="h-4 w-4 shrink-0 text-green-600" aria-label="Correct answer" />}
                        <span className={`truncate ${o.correct ? 'font-semibold' : ''}`}>{o.label}</span>
                        {o.correct && <Badge tone="green">Correct</Badge>}
                      </span>
                      <span className="flex shrink-0 items-center gap-1 text-ink-600">
                        {o.count} · {pct}%
                        {o.count > 0 && (open === o.id ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />)}
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded bg-ink-100">
                      <div className={`h-full ${o.correct ? 'bg-green-600' : 'bg-ink-400'}`} style={{ width: `${pct}%` }} />
                    </div>
                  </button>
                  {open === o.id && <p className="mt-1.5 rounded bg-ink-50 px-2 py-1.5 text-xs text-ink-700" data-testid="qa-names">{o.names.join(', ')}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

export function AddToChallenge({ assessment, classes, questions, onClose }: {
  assessment: { title: string }; classes: { id: string; name: string }[]; questions: { id: string; prompt: string; pct: number | null }[]; onClose: () => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [cls, setCls] = useState(classes[0].id);
  const [day, setDay] = useState(tomorrowIso());
  const [title, setTitle] = useState(`Reteach: ${assessment.title}`.slice(0, 120));
  const [busy, setBusy] = useState(false);
  const existing = useClassChallenges(cls);
  const clash = existing.data?.challenges.find((c) => c.day === day);
  const save = async () => {
    setBusy(true);
    try {
      await rpc('schedule_daily_challenge', { p_class: cls, p_day: day, p_title: title, p_question_ids: questions.map((x) => x.id) });
      await qc.invalidateQueries({ queryKey: ['class-challenges', cls] });
      toast.success('Daily challenge scheduled', `${classes.find((c) => c.id === cls)?.name} · ${day}`);
      onClose();
    } catch (e) { toast.error('Could not schedule', errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Add to a daily challenge"
      description={`${questions.length} questions, opens 06:00 and closes 21:00. Practice only: never in the gradebook.`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => void save()} loading={busy} disabled={!title.trim() || !day} data-testid="reteach-save">Schedule</Button></>}>
      <div className="space-y-4">
        {classes.length > 1 && (
          <Field label="Class"><Select value={cls} onChange={(e) => setCls(e.target.value)}>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        )}
        <Field label="Day"><Input type="date" min={todayIso()} value={day} onChange={(e) => setDay(e.target.value)} data-testid="reteach-day" /></Field>
        <Field label="Title"><Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} /></Field>
        {clash && <Alert tone="warning">That day already has “{clash.title}”. Scheduling replaces it{clash.taken ? ', but students have taken it, so it can’t be changed: pick another day.' : '.'}</Alert>}
        <ol className="list-decimal space-y-1 pl-5 text-sm">{questions.map((x) => <li key={x.id}>{x.prompt} <span className="text-ink-500">({x.pct}%)</span></li>)}</ol>
      </div>
    </Dialog>
  );
}
