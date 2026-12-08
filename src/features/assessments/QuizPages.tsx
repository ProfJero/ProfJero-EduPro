/** Phase 1.8e · Quiz pages for "All at once" quizzes (features.quiz_pages).
 *  The question panel, Mark for review and the hand-in check. Everything here runs on the phone:
 *  marks for review are kept on the phone only, and answers save exactly as before. */
import { Check, Flag } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import { cn } from '@/lib/utils';

export type PanelItem = { id: string; n: number; answered: boolean; marked: boolean; current: boolean };

/** Grid of question numbers. Colour and a symbol for each state, so it works without colour too. */
export function QuestionPanel({ items, onGo }: { items: PanelItem[]; onGo: (n: number) => void }) {
  const answered = items.filter((x) => x.answered).length;
  const marked = items.filter((x) => x.marked).length;
  return (
    <div data-testid="question-panel">
      <ol className="grid grid-cols-6 gap-2 sm:grid-cols-8 lg:grid-cols-4">
        {items.map((x) => (
          <li key={x.id}>
            <button type="button" onClick={() => onGo(x.n)} aria-current={x.current ? 'step' : undefined}
              aria-label={`Question ${x.n + 1}: ${x.answered ? 'answered' : 'not answered'}${x.marked ? ', marked for review' : ''}${x.current ? ', on this page' : ''}`}
              className={cn('relative flex h-11 w-full items-center justify-center gap-0.5 rounded-lg border text-sm font-bold',
                x.marked ? 'border-sun-500 bg-sun-50 text-sun-800' : x.answered ? 'border-growth-500/50 bg-growth-50 text-growth-800' : 'border-ink-200 bg-surface text-ink-600',
                x.current && 'ring-2 ring-brand-600 ring-offset-1')}>
              {x.n + 1}
              {x.answered && <Check aria-hidden className="h-3.5 w-3.5" />}
              {x.marked && <Flag aria-hidden className="absolute -right-1 -top-1.5 h-3.5 w-3.5 fill-sun-500 text-sun-700" />}
            </button>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-ink-600">{answered} of {items.length} answered{marked ? ` · ${marked} marked for review` : ''}</p>
      <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-ink-600" aria-label="Key">
        <li className="flex items-center gap-1.5"><span className="flex h-4 w-4 items-center justify-center rounded border border-growth-500/50 bg-growth-50"><Check className="h-3 w-3 text-growth-800" /></span>Answered</li>
        <li className="flex items-center gap-1.5"><span className="h-4 w-4 rounded border border-ink-200 bg-surface" />Not answered</li>
        <li className="flex items-center gap-1.5"><span className="flex h-4 w-4 items-center justify-center rounded border border-sun-500 bg-sun-50"><Flag className="h-3 w-3 fill-sun-500 text-sun-700" /></span>Marked for review</li>
        <li className="flex items-center gap-1.5"><span className="h-4 w-4 rounded border border-ink-200 ring-2 ring-brand-600" />On this page</li>
      </ul>
    </div>
  );
}

/** Before handing in: the unanswered and marked-for-review questions, each a jump back. */
export function HandInDialog({ open, onOpenChange, unanswered, marked, onGo, onHandIn, loading }: {
  open: boolean; onOpenChange: (o: boolean) => void; unanswered: number[]; marked: number[];
  onGo: (n: number) => void; onHandIn: () => void; loading?: boolean;
}) {
  const clean = !unanswered.length && !marked.length;
  const list = (ns: number[], tone: 'grey' | 'amber', id: string) => (
    <div className="mt-2 flex flex-wrap gap-2" data-testid={id}>
      {ns.map((n) => (
        <button key={n} type="button" onClick={() => onGo(n)} aria-label={`Go to question ${n + 1}`}
          className={cn('min-w-11 rounded-lg border px-3 py-2 text-sm font-bold', tone === 'amber' ? 'border-sun-500 bg-sun-50 text-sun-800' : 'border-ink-300 bg-surface text-ink-700')}>
          {tone === 'amber' && <Flag aria-hidden className="mr-1 inline h-3.5 w-3.5 fill-sun-500 text-sun-700" />}{n + 1}
        </button>
      ))}
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="sm" title={clean ? 'Hand in your quiz?' : 'Check before you hand in'}
      description="You can’t change your answers after handing in."
      footer={<>
        <Button variant="outline" onClick={() => onOpenChange(false)}>Go back</Button>
        <Button variant={clean ? 'success' : 'primary'} loading={loading} onClick={onHandIn} data-testid="hand-in-confirm">{clean ? 'Hand in' : 'Hand in anyway'}</Button>
      </>}>
      <div className="space-y-4" data-testid="hand-in-check">
        {clean && <p className="text-sm text-ink-700">Every question has an answer.</p>}
        {unanswered.length > 0 && <div>
          <p className="text-sm font-semibold text-ink-900">{unanswered.length} unanswered: {unanswered.map((n) => n + 1).join(', ')}</p>
          {list(unanswered, 'grey', 'unanswered-list')}
        </div>}
        {marked.length > 0 && <div>
          <p className="text-sm font-semibold text-ink-900">{marked.length} marked for review: {marked.map((n) => n + 1).join(', ')}</p>
          {list(marked, 'amber', 'marked-list')}
        </div>}
      </div>
    </Dialog>
  );
}
