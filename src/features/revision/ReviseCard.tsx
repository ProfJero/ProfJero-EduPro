import { Link } from 'react-router-dom';
import { RotateCcw } from 'lucide-react';
import { Card, CardBody } from '@/components/ui';
import { useMyChallenges } from '@/features/challenges/api';

/** Home (2.4): shown only when something is due. The count comes with the daily challenge request: no extra request. */
export function ReviseCard() {
  const q = useMyChallenges();
  const n = q.data?.revision_due ?? 0;
  if (!n) return null;
  return (
    <Card data-testid="revise-card"><CardBody>
      <Link to="/learn/revise" className="flex items-center gap-3 rounded-xl p-1 hover:bg-ink-50">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700"><RotateCcw className="h-5 w-5" /></span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Revise · {n} {n === 1 ? 'question' : 'questions'} today</span>
          <span className="block text-xs text-ink-500">Your past mistakes, spaced out · practice only</span>
        </span>
      </Link>
    </CardBody></Card>
  );
}
