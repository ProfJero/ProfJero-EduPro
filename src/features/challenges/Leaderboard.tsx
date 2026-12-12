import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Trophy } from 'lucide-react';
import { Card, CardBody, CardHeader, Checkbox, EmptyState, LoadingBlock, useToast } from '@/components/ui';
import { cn, errorMessage } from '@/lib/utils';
import { fmtDate } from '@/lib/dates';
import { call, ordinal, useBoard } from './api';

/** Weekly class board: top 10 and the viewer's own place. Names are "First I." or "Hidden name". */
export function Leaderboard({ classId, learner = true }: { classId: string; learner?: boolean }) {
  const board = useBoard(classId);
  const qc = useQueryClient();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  if (board.isLoading) return <LoadingBlock rows={3} />;
  if (board.error) return <EmptyState icon={<Trophy className="h-6 w-6" />} title="The board is not available" description={errorMessage(board.error)} />;
  const b = board.data!;
  const toggle = async (hide: boolean) => {
    setSaving(true);
    qc.setQueryData(['challenge-board', classId], { ...b, hide_name: hide }); // tick at once; the server confirms below
    try { await call('set_hide_name', { p_hide: hide }); await qc.invalidateQueries({ queryKey: ['challenge-board'] }); await qc.invalidateQueries({ queryKey: ['challenge-email'] }); }
    catch (e) { qc.setQueryData(['challenge-board', classId], b); toast.error('Could not save', errorMessage(e)); } finally { setSaving(false); }
  };
  return (
    <Card data-testid="challenge-board">
      <CardHeader title="This week’s challenge board" description={`Week of ${fmtDate(b.week_start, 'd MMM')} · ${b.players} ${b.players === 1 ? 'student has' : 'students have'} played. Practice only: not in your grades.`} />
      <CardBody className="space-y-4">
        {learner && (
          <p className="rounded-xl bg-brand-50 p-3 text-sm font-semibold text-brand-800" data-testid="my-rank">
            {b.me ? `You’re ${ordinal(b.me.rank)} this week · ${b.me.points} points` : 'Take today’s challenge to join this week’s board.'}
          </p>
        )}
        {b.top.length === 0 ? <p className="text-sm text-ink-500">Nobody has played this week yet.</p> : (
          <ol className="divide-y divide-ink-100">
            {b.top.map((r) => (
              <li key={`${r.rank}-${r.name}`} className={cn('flex items-center gap-3 py-2', r.me && 'font-bold text-brand-800')}>
                <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold', r.rank === 1 ? 'bg-sun-100 text-sun-800' : 'bg-ink-100 text-ink-700')}>{r.rank}</span>
                <span className="min-w-0 flex-1 truncate">{r.name}{!learner && r.hidden && <span className="ml-1 text-xs font-normal text-ink-400">(hidden from students)</span>}</span>
                <span className="text-sm tabular-nums">{r.points} pts</span>
              </li>
            ))}
          </ol>
        )}
        {learner && (
          <Checkbox label="Hide my name" description="On every board, others see “Hidden name” instead of your first name and initial. Your teacher still sees it." checked={b.hide_name} disabled={saving}
            onChange={(e) => void toggle(e.target.checked)} data-testid="hide-name" />
        )}
      </CardBody>
    </Card>
  );
}
