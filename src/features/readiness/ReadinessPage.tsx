import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Target } from 'lucide-react';
import { ButtonLink, Card, CardBody, EmptyState, LoadingBlock, PageHeader } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { call } from '@/features/challenges/api';
import { band } from './curriculum';

type Sub = { id: string; code: string | null; title: string; answered: number; correct: number };
type Strand = Sub & { subject: string | null; sub_strands: Sub[] | null; due: number; lessons: { id: string; title: string; course_id: string }[] };
type Mine = { min_answers: number; strands: Strand[] };

const BAND = {
  green: { bar: 'bg-growth-600', chip: 'bg-growth-50 text-growth-800 ring-growth-200', label: 'Ready' },
  amber: { bar: 'bg-sun-500', chip: 'bg-sun-50 text-sun-800 ring-sun-200', label: 'Nearly' },
  red: { bar: 'bg-red-600', chip: 'bg-red-50 text-red-800 ring-red-200', label: 'Needs work' },
  none: { bar: 'bg-ink-300', chip: 'bg-ink-50 text-ink-600 ring-ink-200', label: 'Not enough answers yet' },
} as const;
const pct = (c: number, n: number) => (n ? Math.round((100 * c) / n) : 0);

/** /learn/readiness (3.4): the student's percentage right per curriculum strand. */
export function ReadinessPage() {
  const { on, loading } = useFeature('readiness');
  const data = useQuery({ queryKey: ['my-readiness'], enabled: on, staleTime: 60_000, retry: false, queryFn: () => call<Mine>('my_readiness') });
  const [open, setOpen] = useState<string | null>(null);
  if (loading || data.isLoading) return <LoadingBlock />;
  if (!on) return <EmptyState icon={<Target className="h-6 w-6" />} title="Readiness is coming soon" />;
  if (data.error) return <EmptyState icon={<Target className="h-6 w-6" />} title="Readiness isn’t available" description={errorMessage(data.error)} />;
  const { strands, min_answers: min } = data.data!;
  return (
    <div className="space-y-6">
      <PageHeader back={{ to: '/learn', label: 'Home' }} eyebrow="Practice readiness by curriculum strand" title="Readiness"
        description={`Your latest answer to each question counts, from quizzes and tests (once results are out), daily challenges and Revise. A Revise answer counts only 2 or more days after you last saw that question’s answer. Green is 70% or more, amber 50–69%, red below 50%; a strand needs ${min} answers first.`} />
      {!strands.length ? (
        <EmptyState icon={<Target className="h-6 w-6" />} title="Nothing to show yet" description="Readiness appears once you have answered questions your teachers have tagged with the curriculum, and the results are out." />
      ) : (
        <ul className="space-y-3">
          {strands.map((s) => {
            const b = band(s.correct, s.answered, min);
            const st = BAND[b];
            const p = pct(s.correct, s.answered);
            return (
              <li key={s.id}>
                <Card data-testid="readiness-strand" data-band={b}>
                  <CardBody className="space-y-3">
                    <button type="button" className="flex w-full items-start justify-between gap-3 text-left" onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id}>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{s.subject}{s.code ? ` · ${s.code}` : ''}</p>
                        <p className="font-semibold">{s.title}</p>
                      </div>
                      <span className="flex shrink-0 items-center gap-2">
                        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${st.chip}`}>{b === 'none' ? `${s.answered} of ${min} answers` : `${p}% · ${st.label}`}</span>
                        {open === s.id ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      </span>
                    </button>
                    <div className="h-2 overflow-hidden rounded-full bg-ink-100" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} aria-label={`${s.title}: ${p}% right`}>
                      <div className={`h-full ${st.bar}`} style={{ width: `${b === 'none' ? 0 : p}%` }} />
                    </div>
                    <p className="text-xs text-ink-500">{s.correct} of {s.answered} question{s.answered === 1 ? '' : 's'} right</p>
                    {open === s.id && (
                      <ul className="space-y-1.5 border-t border-ink-100 pt-3 text-sm" data-testid="readiness-subs">
                        {(s.sub_strands ?? []).map((x) => (
                          <li key={x.id} className="flex justify-between gap-3"><span className="min-w-0">{x.code && <span className="text-ink-500">{x.code} · </span>}{x.title}</span><span className="shrink-0 tabular-nums">{x.correct}/{x.answered}</span></li>
                        ))}
                      </ul>
                    )}
                    {(b === 'red' || b === 'amber') && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-ink-100 pt-3">
                        {s.due > 0
                          ? <ButtonLink size="sm" to={`/learn/revise?strand=${s.id}`} data-testid="revise-this">Revise this ({s.due})</ButtonLink>
                          : <span className="text-xs text-ink-500">Nothing from this strand to revise today.</span>}
                        {s.lessons.map((l) => <Link key={l.id} to={`/learn/courses/${l.course_id}/lessons/${l.id}`} className="text-sm font-semibold text-brand-700">{l.title}</Link>)}
                      </div>
                    )}
                  </CardBody>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
