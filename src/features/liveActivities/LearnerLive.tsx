import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, WifiOff, XCircle, Zap } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, EmptyState, LoadingBlock, PageHeader, Textarea, useToast } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { cn, errorMessage } from '@/lib/utils';
import { Bars } from './Bars';
import { call, choiceKey, choiceLabel, KIND_LABEL, useLiveChannel, useLiveState, type LiveItem, type LiveState } from './api';

type Answer = { choice?: string; text?: string };
const SCALE: Record<string, string> = { 1: '1 · Lost', 2: '2 · Unsure', 3: '3 · Mostly', 4: '4 · Got it' };

/** /learn/activity/:id — the student's side. Only their own answer and, after the reveal, class totals. */
export function LearnerLivePage() {
  const { id } = useParams();
  const { on, loading } = useFeature('live_activities');
  const qc = useQueryClient();
  const toast = useToast();
  const state = useLiveState(on ? id : undefined);
  const s = state.data;
  // One request when the teacher moves on or reveals; nothing while nothing changes.
  useLiveChannel(id ? `live:${id}` : null, Boolean(s?.running), () => { void state.refetch(); });
  // An answer given offline is sent when the connection returns, if that question is still open.
  const pending = useRef<{ index: number; answer: Answer } | null>(null);
  const [offline, setOffline] = useState(false);
  const send = async (index: number, answer: Answer) => {
    if (!navigator.onLine) { pending.current = { index, answer }; setOffline(true); return; }
    try {
      await call('live_answer', { p_id: id, p_index: index, p_answer: answer });
      pending.current = null; setOffline(false);
      qc.setQueryData<LiveState>(['live-state', id], (x) => x && ({ ...x, mine: { ...x.mine, [index]: { ...answer, correct: null } } }));
    } catch (e) {
      if (/fetch|network|load failed/i.test(errorMessage(e))) { pending.current = { index, answer }; setOffline(true); return; }
      toast.error('Not sent', errorMessage(e));
      void state.refetch();
    }
  };
  useEffect(() => {
    const back = async () => {
      const r = await state.refetch();
      const p = pending.current;
      if (!p) return setOffline(false);
      const now = r.data;
      if (now?.running && (now.kind === 'exit' || (now.index === p.index && !now.revealed))) await send(p.index, p.answer);
      else { pending.current = null; setOffline(false); toast.info('That question closed while you were offline'); }
    };
    const fn = () => { void back(); };
    window.addEventListener('online', fn);
    return () => window.removeEventListener('online', fn);
  });

  if (loading || state.isLoading) return <LoadingBlock />;
  if (!on) return <EmptyState icon={<Zap className="h-6 w-6" />} title="Live activities are coming soon" />;
  if (state.error || !s) return <EmptyState icon={<Zap className="h-6 w-6" />} title="Activity not available" description={errorMessage(state.error)} />;
  const header = <PageHeader back={{ to: `/learn/classes/${s.class_id}`, label: 'Class' }} eyebrow={`${KIND_LABEL[s.kind]} · practice only`} title={s.title} />;
  if (!s.running) {
    return <div className="space-y-6">{header}<EmptyState icon={<CheckCircle2 className="h-6 w-6" />} title="This activity has ended" description="Thanks for taking part." action={<Link className="text-brand-700 underline" to={`/learn/classes/${s.class_id}`}>Back to class</Link>} /></div>;
  }
  return (
    <div className="space-y-5">
      {header}
      {offline && <Alert tone="warning" title="You’re offline"><span className="inline-flex items-center gap-1.5"><WifiOff className="h-4 w-4" />Your answer will be sent when you’re back online, if the question is still open.</span></Alert>}
      {s.kind === 'quiz' && <p className="text-sm font-semibold text-ink-500">Question {s.index + 1} of {s.count}</p>}
      {s.items.map((it) => <ItemView key={`${s.index}-${it.index}`} s={s} it={it} onSend={(a) => void send(it.index, a)} />)}
      {s.kind === 'exit' && Object.keys(s.mine ?? {}).length > 0 && <p className="text-sm text-growth-700" data-testid="exit-sent">Sent. You can change an answer until your teacher ends the ticket.</p>}
    </div>
  );
}

function ItemView({ s, it, onSend }: { s: LiveState; it: LiveItem; onSend: (a: Answer) => void }) {
  const mine = s.mine?.[it.index];
  const [text, setText] = useState(mine?.text ?? '');
  const [busy, setBusy] = useState(false);
  const closed = s.kind !== 'exit' && s.revealed;
  const written = it.type === 'short' || it.type === 'text';
  const go = async (a: Answer) => { setBusy(true); try { onSend(a); } finally { setBusy(false); } };
  return (
    <Card data-testid={`live-item-${it.index}`}>
      <CardBody className="space-y-4">
        <h2 className="text-lg font-bold">{it.prompt}</h2>
        {written ? (
          <div className="space-y-2">
            <Textarea rows={3} maxLength={300} value={text} disabled={closed} onChange={(e) => setText(e.target.value)} aria-label="Your answer" data-testid="live-text" />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-ink-500">Only your teacher sees who wrote it.</span>
              <Button size="sm" disabled={!text.trim() || closed || text.trim() === mine?.text} loading={busy} onClick={() => void go({ text: text.trim() })} data-testid="live-send">{mine?.text ? 'Update' : 'Send'}</Button>
            </div>
          </div>
        ) : (
          <div className={cn('grid gap-2', it.type === 'scale' ? 'grid-cols-2 sm:grid-cols-4' : 'sm:grid-cols-2')} role="radiogroup" aria-label={it.prompt}>
            {(it.options ?? []).map((o, i) => {
              const k = choiceKey(o, i);
              const picked = mine?.choice === k;
              const right = s.revealed && it.correct_choice === k;
              return (
                <button key={k} type="button" role="radio" aria-checked={picked} disabled={closed}
                  className={cn('min-h-12 rounded-xl border-2 px-4 py-3 text-left font-semibold transition', picked ? 'border-brand-600 bg-brand-50' : 'border-ink-200 hover:border-brand-300', right && 'border-growth-600 bg-growth-50', closed && 'cursor-default')}
                  onClick={() => void go({ choice: k })} data-testid={`live-choice-${i}`}>
                  {it.type === 'scale' ? SCALE[choiceLabel(o)] : choiceLabel(o)}
                </button>
              );
            })}
          </div>
        )}
        {mine && s.kind !== 'exit' && !s.revealed && <p className="text-sm text-ink-500" data-testid="live-wait">Answer sent. Waiting for your teacher to reveal…</p>}
        {s.revealed && s.kind !== 'exit' && (
          <div className="space-y-3 border-t border-ink-100 pt-3" data-testid="live-revealed">
            {mine?.correct === true && <Badge tone="green" icon={<CheckCircle2 className="h-3.5 w-3.5" />}>You got it right</Badge>}
            {mine?.correct === false && <Badge tone="red" icon={<XCircle className="h-3.5 w-3.5" />}>Not this time</Badge>}
            {!mine && <Badge>You didn’t answer</Badge>}
            {it.totals && <Bars item={it} showCorrect />}
          </div>
        )}
      </CardBody>
    </Card>
  );
}
