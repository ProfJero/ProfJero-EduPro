import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PagerState } from '@/lib/paging';
import { cn } from '@/lib/utils';
import { Button } from './Button';

/** "26–50 of 140" with Previous / Next. Hidden when everything fits on one page. */
export function Pager({ pager, className, label = 'Pages' }: { pager: PagerState; className?: string; label?: string }) {
  const { page, size, total, onPage, busy } = pager;
  if (total <= size && page === 0) return null;
  const from = Math.min(total, page * size + 1);
  const to = Math.min(total, (page + 1) * size);
  const go = (p: number) => {
    onPage(p);
    // Back to the top of the list, so the new page starts where the eye is (matters on phones).
    requestAnimationFrame(() => { const m = document.getElementById('main'); if (m && m.getBoundingClientRect().top < 0) m.scrollIntoView({ block: 'start' }); });
  };
  return (
    <nav aria-label={label} className={cn('mt-4 flex items-center justify-center gap-3', className)} data-testid="pager">
      <Button variant="outline" size="sm" leftIcon={<ChevronLeft className="h-4 w-4" />} disabled={page === 0 || busy} onClick={() => go(page - 1)}>Previous</Button>
      <span className="text-sm tabular-nums text-ink-600" aria-live="polite" data-testid="pager-status">{from}–{to} of {total}</span>
      <Button variant="outline" size="sm" disabled={to >= total || busy} onClick={() => go(page + 1)}>Next<ChevronRight className="h-4 w-4" /></Button>
    </nav>
  );
}
