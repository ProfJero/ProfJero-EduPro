import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, ChevronLeft, ChevronRight, Eye, EyeOff, MonitorUp, Square, Users, Zap } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, CardHeader, Checkbox, EmptyState, LoadingBlock, PageHeader, useToast } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { useClassInfo } from '@/features/classroom/ClassRoom';
import { AddToChallenge } from '@/features/assessments/QuestionAnalytics';
import { Bars } from './Bars';
import { call, choiceKey, choiceLabel, KIND_LABEL, useLiveChannel, useLiveState, type LiveAnswer, type LiveItem, type LiveState, type Totals } from './api';

const SCALE_NOTE: Record<string, string> = { 1: 'Lost', 2: 'Unsure', 3: 'Mostly', 4: 'Got it' };

/** /teach/activity/:id — the teacher's device (names after a tap), or ?projector=1 (totals only, never names). */
export function LiveRunPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const projector = params.get('projector') === '1';
  const qc = useQueryClient();
  const state = useLiveState(id);
  const running = Boolean(state.data?.running);
  // Teacher channel: answers arrive as totals; the projector also follows Reveal/Next/Show.
  useLiveChannel(id ? `live:${id}:t` : null, running, (event, p) => {
    if (event === 'answer') {
      qc.setQueryData<LiveState>(['live-state', id], (s) => s && ({ ...s, items: s.items.map((it) => (it.index === p.index ? { ...it, totals: p.totals as Totals } : it)) }));
    } else if (event === 'state' && projector) void state.refetch();
  });
  if (state.isLoading) return <LoadingBlock />;
  if (state.error || !state.data) return <EmptyState icon={<Zap className="h-6 w-6" />} title="Activity not available" description={errorMessage(state.error)} />;
  const s = state.data;
  if (!s.teacher) return <EmptyState title="Only the class teacher can run this activity" />;
  return projector ? <Projector s={s} /> : <TeacherRun s={s} />;
}

function current(s: LiveState): LiveItem { return s.items[s.index] ?? s.items[0]; }

function Projector({ s }: { s: LiveState }) {
  const items = s.kind === 'exit' ? s.items : [current(s)];
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-surface p-6 sm:p-10" data-testid="projector">
      <p className="text-lg font-semibold text-ink-500">{KIND_LABEL[s.kind]}{s.kind === 'quiz' && ` · Question ${s.index + 1} of ${s.count}`}{!s.running && ' · Ended'}</p>
      <div className="mt-6 space-y-10">
        {items.map((it) => (
          <section key={it.index}>
            <h1 className="text-3xl font-extrabold leading-tight sm:text-5xl">{it.prompt}</h1>
            <div className="mt-6"><Bars item={it} big showCorrect={s.revealed} /></div>
          </section>
        ))}
        {s.shown && <blockquote className="rounded-2xl border-l-8 border-brand-500 bg-brand-50 p-6 text-3xl font-semibold" data-testid="projector-shown">“{s.shown}”</blockquote>}
      </div>
    </div>
  );
}

function TeacherRun({ s }: { s: LiveState }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (action: string, arg: Record<string, unknown> = {}) => {
    setBusy(action);
    try {
      const next = await call<LiveState>('live_control', { p_id: s.id, p_action: action, p_arg: arg });
      qc.setQueryData(['live-state', s.id], next);
      if (action === 'end') void qc.invalidateQueries({ queryKey: ['live-recent', s.class_id] });
    } catch (e) { toast.error('Could not do that', errorMessage(e)); } finally { setBusy(null); }
  };
  const item = current(s);
  const items = s.kind === 'exit' ? s.items : [item];
  return (
    <div className="space-y-5">
      <PageHeader back={{ to: `/teach/classes/${s.class_id}?tab=activity`, label: 'Class' }} eyebrow={`${KIND_LABEL[s.kind]} · practice only`} title={s.title}
        actions={s.running ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" leftIcon={<MonitorUp className="h-4 w-4" />} onClick={() => window.open(`/teach/activity/${s.id}?projector=1`, '_blank', 'noopener')} data-testid="open-projector">Projector</Button>
            <Button variant="danger" leftIcon={<Square className="h-4 w-4" />} loading={busy === 'end'} onClick={() => void act('end')} data-testid="live-end">End</Button>
          </div>
        ) : <Badge>Ended</Badge>} />
      {s.running && (
        <Alert tone="info">The projector shows totals only. Names appear only here, when you tap “Show names”. Written answers reach the projector only when you show one, without the name.</Alert>
      )}
      {s.running ? (
        <>
          {items.map((it) => <ItemCard key={it.index} s={s} it={it} onShow={(userId) => void act('show', { user_id: userId, item_index: it.index })} />)}
          {s.shown && (
            <Card><CardBody className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm">On the projector: <q className="font-semibold">{s.shown}</q></p>
              <Button size="sm" variant="outline" leftIcon={<EyeOff className="h-4 w-4" />} loading={busy === 'hide'} onClick={() => void act('hide')}>Hide</Button>
            </CardBody></Card>
          )}
          {s.kind !== 'exit' && (
            <div className="sticky bottom-20 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ink-100 bg-surface p-3 shadow-sm lg:bottom-4">
              <span className="text-sm font-semibold">{s.kind === 'quiz' ? `Question ${s.index + 1} of ${s.count}` : 'Quick question'} · {item.totals?.total ?? 0} of {s.students} answered</span>
              <div className="flex gap-2">
                {s.kind === 'quiz' && <Button variant="ghost" size="sm" leftIcon={<ChevronLeft className="h-4 w-4" />} disabled={s.index === 0} loading={busy === 'prev'} onClick={() => void act('prev')}>Back</Button>}
                {!s.revealed && <Button size="sm" leftIcon={<Eye className="h-4 w-4" />} loading={busy === 'reveal'} onClick={() => void act('reveal')} data-testid="live-reveal">Reveal</Button>}
                {s.kind === 'quiz' && s.index + 1 < s.count && <Button size="sm" variant={s.revealed ? 'primary' : 'outline'} leftIcon={<ChevronRight className="h-4 w-4" />} loading={busy === 'next'} onClick={() => void act('next')} data-testid="live-next">Next</Button>}
              </div>
            </div>
          )}
        </>
      ) : <Summary s={s} onKeep={(keep) => void act('keep', { keep })} />}
    </div>
  );
}

function ItemCard({ s, it, onShow }: { s: LiveState; it: LiveItem; onShow?: (userId: string) => void }) {
  const [names, setNames] = useState(false);
  const answers = useQuery({ queryKey: ['live-answers', s.id, it.index, it.totals?.total], enabled: names, queryFn: () => call<LiveAnswer[]>('live_answers', { p_id: s.id, p_index: it.index }) });
  const written = it.type === 'short' || it.type === 'text';
  const label = (a: LiveAnswer) => {
    if (written) return a.text;
    const opts = it.options ?? [];
    const o = opts.find((x, i) => choiceKey(x, i) === a.choice);
    return o ? (it.type === 'scale' ? `${choiceLabel(o)} · ${SCALE_NOTE[choiceLabel(o)]}` : choiceLabel(o)) : '—';
  };
  return (
    <Card>
      <CardHeader title={it.prompt} description={it.type === 'scale' ? '1 Lost · 2 Unsure · 3 Mostly · 4 Got it' : undefined}
        action={<Button variant="ghost" size="sm" leftIcon={<Users className="h-4 w-4" />} onClick={() => setNames((v) => !v)} data-testid={`names-${it.index}`}>{names ? 'Hide names' : 'Show names'}</Button>} />
      <CardBody className="space-y-4">
        <Bars item={it} showCorrect={s.revealed || !s.running} />
        {names && (answers.isLoading ? <LoadingBlock rows={2} /> : (
          <ul className="divide-y divide-ink-100 text-sm" data-testid={`answers-${it.index}`}>
            {(answers.data ?? []).length === 0 && <li className="py-2 text-ink-500">No answers yet.</li>}
            {(answers.data ?? []).map((a) => (
              <li key={a.user_id} className="flex items-center justify-between gap-3 py-2">
                <span><span className="font-semibold">{a.name}</span>: {label(a)}{a.correct === true && ' ✓'}{a.correct === false && ' ✗'}</span>
                {written && onShow && s.running && <Button size="sm" variant="outline" onClick={() => onShow(a.user_id)} data-testid="show-answer">Show on projector</Button>}
              </li>
            ))}
          </ul>
        ))}
      </CardBody>
    </Card>
  );
}

function Summary({ s, onKeep }: { s: LiveState; onKeep: (keep: boolean) => void }) {
  const challenges = useFeature('daily_challenges');
  const cls = useClassInfo(s.class_id);
  const [adding, setAdding] = useState(false);
  const pct = (it: LiveItem) => (it.totals?.total ? Math.round(((it.totals.correct ?? 0) * 100) / it.totals.total) : null);
  const reteach = s.kind === 'quiz' ? [...s.items].filter((it) => it.totals?.total).sort((a, b) => (pct(a) ?? 0) - (pct(b) ?? 0)) : [];
  const forChallenge = reteach.slice(0, 10).map((it) => ({ id: it.question_id!, prompt: it.prompt, pct: pct(it) }));
  return (
    <div className="space-y-5">
      {s.kind === 'quick' && (
        <Card><CardBody>
          <Checkbox label="Keep results" description="Quick-question answers are removed the day after, unless you keep them." checked={Boolean(s.keep_results)} onChange={(e) => onKeep(e.target.checked)} data-testid="keep-results" />
        </CardBody></Card>
      )}
      {s.kind === 'quiz' && reteach.length > 0 && (
        <Card>
          <CardHeader title="Reteach list" description="Hardest first: the share of students who got each question right." />
          <CardBody className="space-y-3">
            <ol className="list-decimal space-y-1 pl-5 text-sm" data-testid="live-reteach">{reteach.map((it) => <li key={it.index}>{it.prompt} <span className="text-ink-500">({pct(it)}% right)</span></li>)}</ol>
            {challenges.on && forChallenge.length >= 5 && cls.data && (
              <Button leftIcon={<CalendarPlus className="h-4 w-4" />} onClick={() => setAdding(true)}>Add to a daily challenge</Button>
            )}
            {challenges.on && forChallenge.length < 5 && <p className="text-xs text-ink-500">A daily challenge needs 5 questions; this quiz had {forChallenge.length} with answers.</p>}
          </CardBody>
        </Card>
      )}
      {s.items.map((it) => <ItemCard key={it.index} s={s} it={it} />)}
      {adding && cls.data && <AddToChallenge assessment={{ title: s.title }} classes={[{ id: cls.data.id, name: cls.data.name }]} questions={forChallenge} onClose={() => setAdding(false)} />}
    </div>
  );
}
