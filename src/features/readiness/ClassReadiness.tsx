import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarPlus, Target } from 'lucide-react';
import { Button, Card, CardBody, EmptyState, LoadingBlock } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { call } from '@/features/challenges/api';
import { AddToChallenge } from '@/features/assessments/QuestionAnalytics';
import { band } from './curriculum';

type Weak = {
  id: string; code: string | null; title: string; subject: string | null; answers: number; correct: number; students: number;
  most_missed: { code: string | null; title: string; wrong: number; answers: number } | null;
  questions: { id: string; prompt: string; pct: number | null }[];
};
type Data = { students: number; strands_with_answers: number; weakest: Weak[] };
const tone = { red: 'text-red-700', amber: 'text-sun-700', green: 'text-growth-700', none: 'text-ink-600' } as const;

/** Class page › Readiness (3.4): the class's 5 weakest strands. Calculated when opened (one request). */
export function ClassReadiness({ cls }: { cls: { id: string; name: string } }) {
  const { on } = useFeature('readiness');
  const challenges = useFeature('daily_challenges').on;
  const data = useQuery({ queryKey: ['class-readiness', cls.id], enabled: on, staleTime: 60_000, retry: false, queryFn: () => call<Data>('class_readiness', { p_class: cls.id }) });
  const [adding, setAdding] = useState<Weak | null>(null);
  if (data.isLoading) return <LoadingBlock />;
  if (data.error) return <EmptyState icon={<Target className="h-6 w-6" />} title="Readiness isn’t available" description={errorMessage(data.error)} />;
  const d = data.data!;
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-600">The 5 weakest curriculum strands for this class ({d.students} student{d.students === 1 ? '' : 's'}), from each student’s latest answer to tagged questions. A strand needs 5 answers to appear. Tag questions in <Link className="font-semibold text-brand-700" to="/teach/curriculum-tags">Curriculum tags</Link>.</p>
      {!d.weakest.length ? (
        <EmptyState icon={<Target className="h-6 w-6" />} title="Not enough answers yet" description={d.strands_with_answers ? 'No strand has 5 answers yet.' : 'Once students answer tagged questions and results are out, the weakest strands appear here.'} />
      ) : d.weakest.map((w, i) => {
        const p = Math.round((100 * w.correct) / w.answers);
        const b = band(w.correct, w.answers);
        const ok = w.questions.length >= 5;
        return (
          <Card key={w.id} data-testid="class-weak-strand"><CardBody className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{i + 1} · {w.subject}{w.code ? ` · ${w.code}` : ''}</p>
                <p className="font-semibold">{w.title}</p>
              </div>
              <span className={`shrink-0 text-lg font-bold tabular-nums ${tone[b]}`}>{p}%</span>
            </div>
            <p className="text-sm text-ink-600">{w.correct} of {w.answers} answers right · {w.students} student{w.students === 1 ? '' : 's'} answered</p>
            {w.most_missed && <p className="text-sm">Most missed: <b>{w.most_missed.code ? `${w.most_missed.code} · ` : ''}{w.most_missed.title}</b> ({w.most_missed.wrong} wrong of {w.most_missed.answers})</p>}
            {challenges && (ok
              ? <Button size="sm" variant="secondary" leftIcon={<CalendarPlus className="h-4 w-4" />} onClick={() => setAdding(w)} data-testid="readiness-add-challenge">Add to a daily challenge</Button>
              : <p className="text-xs text-ink-500">“Add to a daily challenge” needs 5 tagged, computer-marked questions from your banks that aren’t in a quiz still open ({w.questions.length} now).</p>)}
          </CardBody></Card>
        );
      })}
      {adding && <AddToChallenge assessment={{ title: adding.code ? `${adding.code} ${adding.title}` : adding.title }} classes={[cls]} questions={adding.questions.slice(0, 10)} onClose={() => setAdding(null)} />}
    </div>
  );
}
