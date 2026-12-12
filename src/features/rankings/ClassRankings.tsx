import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Medal } from 'lucide-react';
import { Card, CardBody, CardHeader, Checkbox, EmptyState, LoadingBlock, useToast } from '@/components/ui';
import { cn, errorMessage } from '@/lib/utils';
import { call, ordinal } from '@/features/challenges/api';

type Row = { rank: number; xp: number; me: boolean; name: string; hidden: boolean };
export type Rankings = { period: 'week' | 'all'; week_start: string; resets_at: string; players: number; manager: boolean; top: Row[]; me: { rank: number; xp: number } | null; hide_name: boolean };

/** 2.3 (features.xp_rankings): this week (resets Monday 00:00 Ghana time) and all time. One request, only when the tab is open. */
export function ClassRankings({ classId, learner = true }: { classId: string; learner?: boolean }) {
  const [period, setPeriod] = useState<'week' | 'all'>('week');
  const qc = useQueryClient();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const key = ['class-rankings', classId, period];
  const q = useQuery({ queryKey: key, queryFn: () => call<Rankings>('class_rankings', { p_class: classId, p_period: period }), staleTime: 60_000 });
  const b = q.data;
  const toggle = async (hide: boolean) => {
    if (!b) return;
    setSaving(true);
    qc.setQueryData(key, { ...b, hide_name: hide });
    try {
      await call('set_hide_name', { p_hide: hide });
      await Promise.all([qc.invalidateQueries({ queryKey: ['class-rankings'] }), qc.invalidateQueries({ queryKey: ['challenge-board'] }), qc.invalidateQueries({ queryKey: ['challenge-email'] })]);
    } catch (e) { qc.setQueryData(key, b); toast.error('Could not save', errorMessage(e)); } finally { setSaving(false); }
  };
  const when = period === 'week' ? 'this week' : 'of all time';
  return (
    <Card data-testid="class-rankings">
      <CardHeader title={<span className="inline-flex items-center gap-2"><Medal className="h-5 w-5 text-sun-600" />Rankings</span>}
        description="XP for lessons, daily challenges, hand-ins and helpful answers. XP never changes your marks." />
      <CardBody className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-ink-200 bg-surface p-1" role="group" aria-label="Period">
            {(['week', 'all'] as const).map((p) => (
              <button key={p} type="button" aria-pressed={period === p} data-testid={`rank-${p}`} onClick={() => setPeriod(p)}
                className={cn('rounded-lg px-3 py-1.5 text-sm font-semibold', period === p ? 'bg-brand-600 text-white' : 'text-ink-600 hover:bg-ink-50')}>{p === 'week' ? 'This week' : 'All time'}</button>
            ))}
          </div>
          {period === 'week' && <span className="text-xs font-semibold text-ink-500" data-testid="rank-resets">Resets Monday</span>}
        </div>
        {q.isLoading ? <LoadingBlock rows={3} /> : q.error ? (
          <EmptyState icon={<Medal className="h-6 w-6" />} title="Rankings are not available" description={errorMessage(q.error)} />
        ) : b && (
          <>
            {learner && (
              <p className="rounded-xl bg-brand-50 p-3 text-sm font-semibold text-brand-800" data-testid="my-xp-rank">
                {b.me ? `You’re ${ordinal(b.me.rank)} ${when} · ${b.me.xp} XP` : period === 'week' ? 'Complete a lesson or today’s challenge to join this week’s ranking.' : 'Earn XP to join the ranking.'}
              </p>
            )}
            {b.top.length === 0 ? <p className="text-sm text-ink-500">Nobody has earned XP {when} yet.</p> : (
              <ol className="divide-y divide-ink-100" data-testid="rank-list">
                {b.top.map((r) => (
                  <li key={`${r.rank}-${r.name}-${r.xp}`} className={cn('flex items-center gap-3 py-2', r.me && 'font-bold text-brand-800')}>
                    <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold', r.rank === 1 ? 'bg-sun-100 text-sun-800' : 'bg-ink-100 text-ink-700')}>{r.rank}</span>
                    <span className="min-w-0 flex-1 truncate">{r.name}{!learner && r.hidden && <span className="ml-1 text-xs font-normal text-ink-400">(hidden from students)</span>}</span>
                    <span className="text-sm tabular-nums">{r.xp} XP</span>
                  </li>
                ))}
              </ol>
            )}
            {!learner && <p className="text-xs text-ink-500">{b.players} {b.players === 1 ? 'student has' : 'students have'} XP {when}. Students see the top 10 and their own place. Teachers are not ranked.</p>}
            {learner && (
              <Checkbox label="Hide my name" description="On every board (rankings, challenge board and Arena), classmates see “Hidden name”. Your teacher still sees it." checked={b.hide_name} disabled={saving}
                onChange={(e) => void toggle(e.target.checked)} data-testid="rank-hide-name" />
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
