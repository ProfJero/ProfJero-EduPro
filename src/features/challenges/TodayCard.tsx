import { Link } from 'react-router-dom';
import { CheckCircle2, Flame, Target } from 'lucide-react';
import { Badge, Card, CardBody, CardHeader } from '@/components/ui';
import { fmtTime } from '@/lib/dates';
import { useMyChallenges } from './api';

/** Home: today's challenges in my classes (nothing is shown, or loaded, while the switch is off). */
export function TodayChallengeCard() {
  const q = useMyChallenges();
  const today = q.data?.today ?? [];
  if (!q.data?.enabled || today.length === 0) return null;
  return (
    <Card data-testid="today-challenge">
      <CardHeader title="Today’s challenge" description="Quick practice · not in your grades"
        action={(q.data.streak ?? 0) > 0 ? <Badge tone="amber" icon={<Flame className="h-3.5 w-3.5" />}>{q.data.streak}-day streak</Badge> : undefined} />
      <CardBody className="space-y-2">
        {today.map((c) => {
          const inner = (
            <>
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-700">{c.done ? <CheckCircle2 className="h-4 w-4" /> : <Target className="h-4 w-4" />}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{c.title}</span>
                <span className="block text-xs text-ink-500">
                  {c.class_name} · {c.questions} questions · {c.done ? `done: ${c.correct}/${c.total}` : c.open ? `open until ${fmtTime(c.closes_at)}` : new Date(c.opens_at) > new Date() ? `opens at ${fmtTime(c.opens_at)}` : 'closed'}
                </span>
              </span>
            </>
          );
          return c.open || c.done
            ? <Link key={c.id} to={`/learn/challenges/${c.id}`} className="flex items-center gap-3 rounded-xl p-2 hover:bg-ink-50">{inner}</Link>
            : <div key={c.id} className="flex items-center gap-3 rounded-xl p-2 opacity-70">{inner}</div>;
        })}
      </CardBody>
    </Card>
  );
}
