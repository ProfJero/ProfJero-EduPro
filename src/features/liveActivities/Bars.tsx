import { cn } from '@/lib/utils';
import { choiceKey, choiceLabel, type LiveItem } from './api';

/** Class totals as bars. Totals only: never names. `showCorrect` marks the right choice after the reveal. */
export function Bars({ item, big = false, showCorrect = false }: { item: LiveItem; big?: boolean; showCorrect?: boolean }) {
  const opts = item.options ?? [];
  const counts = item.totals?.counts ?? {};
  const total = item.totals?.total ?? 0;
  if (opts.length === 0) {
    return <p className={cn('font-semibold text-ink-600', big ? 'text-3xl' : 'text-sm')} data-testid="live-count">{total} {total === 1 ? 'answer' : 'answers'}</p>;
  }
  const max = Math.max(1, ...opts.map((o, i) => counts[choiceKey(o, i)] ?? 0));
  return (
    <ul className={cn('space-y-2', big && 'space-y-4')} data-testid="live-bars">
      {opts.map((o, i) => {
        const k = choiceKey(o, i);
        const n = counts[k] ?? 0;
        const right = showCorrect && item.correct_choice === k;
        return (
          <li key={k}>
            <div className={cn('flex items-baseline justify-between gap-3', big ? 'text-2xl' : 'text-sm')}>
              <span className={cn('font-semibold', right && 'text-growth-700')}>{choiceLabel(o)}{right && ' ✓'}</span>
              <span className="tabular-nums text-ink-500" data-testid={`bar-${i}`}>{n}{total > 0 && ` · ${Math.round((n * 100) / total)}%`}</span>
            </div>
            <div className={cn('mt-1 overflow-hidden rounded-full bg-ink-100', big ? 'h-6' : 'h-3')}>
              <div className={cn('h-full rounded-full transition-all', right ? 'bg-growth-600' : 'bg-brand-500')} style={{ width: `${(n * 100) / max}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
