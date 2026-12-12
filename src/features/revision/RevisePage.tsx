import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, RotateCcw, XCircle } from 'lucide-react';
import { Button, ButtonLink, Card, CardBody, EmptyState, LoadingBlock, PageHeader, useToast } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { CorrectAnswer, isAnswered, QuestionInput, type AttemptQuestion } from '@/features/assessments/AttemptPage';
import { call } from '@/features/challenges/api';

type RevQ = Omit<AttemptQuestion, 'marks' | 'response'> & { step: number; source: 'assessment' | 'challenge' };
type Today = { total: number; questions: RevQ[]; strand?: { id: string; code: string | null; title: string } | null };
type Checked = { correct: boolean; answer: Record<string, unknown> | null; explanation: string | null; learned: boolean; next_in_days: number | null };

const asQuestion = (q: RevQ, response: Record<string, unknown>, key?: Record<string, unknown> | null): AttemptQuestion =>
  ({ ...q, marks: 1, response, answer_key: key ?? null });
const when = (r: Checked) => r.learned ? 'Learned! It won’t come back.' : r.next_in_days === 1 ? 'It comes back tomorrow.' : `It comes back in ${r.next_in_days} days.`;

/** /learn/revise (2.4, features.revision): today's due questions, one at a time, checked on the server. Practice only. */
export function RevisePage() {
  const { on, loading } = useFeature('revision');
  const qc = useQueryClient();
  const toast = useToast();
  const [i, setI] = useState(0);
  const [answer, setAnswer] = useState<Record<string, unknown>>({});
  const [checked, setChecked] = useState<Checked | null>(null);
  const [busy, setBusy] = useState(false);
  const [right, setRight] = useState(0);
  const strand = useSearchParams()[0].get('strand');
  const data = useQuery({ queryKey: ['revision-today', strand], enabled: on, staleTime: Infinity, retry: false, queryFn: () => call<Today>('revision_today', strand ? { p_strand: strand } : {}) });
  if (loading || data.isLoading) return <LoadingBlock />;
  if (!on) return <EmptyState icon={<RotateCcw className="h-6 w-6" />} title="Revision is coming soon" />;
  if (data.error) return <EmptyState icon={<RotateCcw className="h-6 w-6" />} title="Revision isn’t available" description={errorMessage(data.error)} />;
  const qs = data.data!.questions;
  const header = <PageHeader back={strand ? { to: '/learn/readiness', label: 'Readiness' } : { to: '/learn', label: 'Home' }} eyebrow={data.data?.strand ? `Practice only · ${data.data.strand.code ? `${data.data.strand.code} · ` : ''}${data.data.strand.title}` : 'Practice only · not in your grades'} title="Revise your mistakes"
    description="Questions you got wrong come back after 1, 2, 4, 8 and 16 days. Get one right at 16 days and it’s learned." />;
  if (qs.length === 0) return <div className="space-y-6">{header}<EmptyState icon={<CheckCircle2 className="h-6 w-6" />} title="Nothing to revise today" description="New questions appear after your quizzes close." action={<ButtonLink to="/learn">Back to Home</ButtonLink>} /></div>;
  if (i >= qs.length) {
    return (
      <div className="space-y-6">{header}
        <Card data-testid="revise-done"><CardBody className="space-y-3 text-center">
          <CheckCircle2 className="mx-auto h-10 w-10 text-growth-600" />
          <p className="text-lg font-bold">Done for today: {right} of {qs.length} right</p>
          <p className="text-sm text-ink-600">Come back tomorrow for the next ones.</p>
          <Link to="/learn" className="text-sm font-semibold text-brand-700">Back to Home</Link>
        </CardBody></Card>
      </div>
    );
  }
  const q = qs[i];
  const check = async () => {
    setBusy(true);
    try {
      const r = await call<Checked>('revision_answer', { p_question: q.id, p_response: answer });
      setChecked(r); if (r.correct) setRight((n) => n + 1);
      void qc.invalidateQueries({ queryKey: ['my-challenges'] });
    } catch (e) { toast.error('Not checked', errorMessage(e)); } finally { setBusy(false); }
  };
  const next = () => { setChecked(null); setAnswer({}); setI((n) => n + 1); };
  const aq = asQuestion(q, answer, checked?.answer);
  return (
    <div className="space-y-6">{header}
      <p className="text-sm font-semibold text-ink-500" data-testid="revise-progress">Question {i + 1} of {qs.length}</p>
      <Card data-testid="revise-question"><CardBody className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <p className="font-semibold text-ink-900">{q.prompt}</p>
          {checked && (checked.correct ? <CheckCircle2 className="h-5 w-5 shrink-0 text-growth-600" aria-label="Correct" /> : <XCircle className="h-5 w-5 shrink-0 text-red-600" aria-label="Not correct" />)}
        </div>
        <QuestionInput q={aq} value={answer} onChange={setAnswer} readOnly={Boolean(checked)} />
        {checked ? (
          <div className="space-y-2" data-testid="revise-result">
            <p className={checked.correct ? 'font-bold text-growth-700' : 'font-bold text-red-700'}>{checked.correct ? 'Right!' : 'Not quite.'} <span className="font-normal text-ink-600">{when(checked)}</span></p>
            {!checked.correct && <CorrectAnswer q={aq} />}
            {checked.explanation && <p className="text-sm text-ink-600">{checked.explanation}</p>}
            <Button onClick={next} data-testid="revise-next">{i + 1 < qs.length ? 'Next question' : 'Finish'}</Button>
          </div>
        ) : (
          <Button onClick={() => void check()} loading={busy} disabled={!isAnswered(aq, answer)} data-testid="revise-check">Check</Button>
        )}
      </CardBody></Card>
    </div>
  );
}
