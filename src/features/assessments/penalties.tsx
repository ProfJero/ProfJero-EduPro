/** Phase 1.8d · Flag details and teacher-applied penalties (features.quiz_integrity).
 *  Teachers: a plain-language list of what happened during one attempt, and penalties they choose to give
 *  (never automatic), each with a reason. Students: the penalty and its reason beside their score. */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Gavel, ShieldCheck, Undo2, WifiOff } from 'lucide-react';
import { Alert, Badge, Button, Dialog, Field, Input, LoadingBlock, Select, Textarea, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { errorMessage } from '@/lib/utils';
import { fmtDateTime } from '@/lib/dates';
import { SHORT_LEAVE_SECONDS, type AttemptEvent } from './integrity';

export type PenaltyKind = 'deduct' | 'zero' | 'not_counted' | 'remove_attempt';
export type Penalty = {
  id: string; kind: PenaltyKind; marks: number | null; reason: string; text: string; event_ids: number[];
  created_at: string; undone_at: string | null; undo_reason: string | null; created_by_name?: string; undone_by_name?: string | null;
};
/** What students see (in force only). */
export type PenaltyNoteItem = { text?: string; kind?: PenaltyKind; marks?: number | null; reason: string };

type Flags = {
  attempt: { id: string; attempt_no: number; status: string; submitted_at: string | null; not_counted: boolean; auto_reason: string | null; learner_name: string; questions: number };
  score: { score: number; raw_score?: number | null; max_score: number; percentage: number; pending_manual: boolean } | null;
  events: (AttemptEvent & { id: number })[];
  penalties: Penalty[];
  can_apply: boolean;
};

const KINDS: { value: PenaltyKind; label: string; hint: string }[] = [
  { value: 'deduct', label: 'Deduct marks', hint: 'Takes a number of marks off this attempt. The score never goes below 0.' },
  { value: 'zero', label: 'Score this attempt as zero', hint: 'The attempt stays on record with a score of 0.' },
  { value: 'not_counted', label: 'Don’t count this attempt', hint: 'The attempt is kept for the record but left out of the student’s grade.' },
  { value: 'remove_attempt', label: 'Remove one remaining attempt', hint: 'The student has one attempt fewer left at this quiz.' },
];

export const penaltyText = (p: PenaltyNoteItem) => p.text ?? (
  p.kind === 'deduct' ? `${Number(p.marks)} mark${Number(p.marks) === 1 ? '' : 's'} deducted`
  : p.kind === 'zero' ? 'Attempt scored as zero' : p.kind === 'not_counted' ? 'Attempt not counted' : 'One remaining attempt removed');

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const duration = (s: number) => {
  if (s < 1) return 'under a second';
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.floor(s / 60); const r = s % 60;
  return `${m} minute${m === 1 ? '' : 's'}${r ? ` ${r} second${r === 1 ? '' : 's'}` : ''}`;
};
const onQ = (e: AttemptEvent) => (e.question_no ? `, on question ${e.question_no}` : '');
const isNetwork = (e: AttemptEvent) => e.type === 'offline' || e.detail === 'While offline';

/** "Left the quiz at 10:14 for 45 seconds, on question 7". */
export function describeEvent(e: AttemptEvent): string {
  const at = clock(e.at);
  switch (e.type) {
    case 'left': return `Left the quiz at ${at} for ${duration(e.seconds)}${onQ(e)}${e.detail === 'While offline' ? ' (while offline)' : ''}`;
    case 'fullscreen_exit': return `Left full screen at ${at}${onQ(e)}`;
    case 'copy_paste': return `Tried to ${e.detail === 'paste' ? 'paste' : e.detail === 'right-click' ? 'right-click' : 'copy'} at ${at}${onQ(e)} — it was blocked`;
    case 'resize': return `Screen size changed at ${at}${onQ(e)} (split screen?)`;
    case 'offline': return `Connection lost at ${at} for ${duration(e.seconds)}${onQ(e)}`;
    case 'rejoined': return `Reopened the quiz at ${at}`;
  }
}
const whyNot = (e: AttemptEvent) => (e.type === 'left' ? `Under ${SHORT_LEAVE_SECONDS} seconds — not counted` : 'Note only — not counted');

// ---------------------------------------------------------------------------
// Teacher: flag details, penalties and undo.

export function FlagDetailsDialog({ attemptId, onClose, onChanged }: { attemptId: string; onClose: () => void; onChanged: () => void }) {
  const q = useQuery({ queryKey: ['attempt-flags', attemptId], queryFn: async () => unwrap(await supabase.rpc('attempt_flags', { p_attempt: attemptId })) as unknown as Flags });
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [giving, setGiving] = useState(false);
  const d = q.data;
  const changed = () => { void q.refetch(); setPicked(new Set()); setGiving(false); onChanged(); };
  const actions = d?.events.filter((e) => !isNetwork(e)) ?? [];
  const network = d?.events.filter(isNetwork) ?? [];
  const counted = actions.filter((e) => e.counts);
  const leaves = counted.filter((e) => e.type === 'left' || e.type === 'fullscreen_exit');
  const away = counted.filter((e) => e.type === 'left').reduce((s, e) => s + e.seconds, 0);
  const copies = counted.filter((e) => e.type === 'copy_paste').length;
  const offline = network.filter((e) => e.type === 'offline').reduce((s, e) => s + e.seconds, 0);
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="lg"
      title={<span className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-brand-600" />{d ? `${d.attempt.learner_name} · attempt ${d.attempt.attempt_no}` : 'Flag details'}</span>}
      description="Flags are evidence to judge, not proof. Phone calls and notifications can pull a student out of a quiz.">
      {!d ? <LoadingBlock /> : (
        <div className="space-y-4" data-testid="flag-details">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="flag-totals">
            <Total n={counted.length} label={counted.length === 1 ? 'flag' : 'flags'} />
            <Total n={leaves.length} label={leaves.length === 1 ? 'counted leave' : 'counted leaves'} />
            <Total n={away ? duration(away) : '0'} label="away from the quiz" />
            <Total n={copies} label={copies === 1 ? 'copy/paste try' : 'copy/paste tries'} />
          </div>
          {d.score && (
            <p className="text-sm text-ink-700" data-testid="flag-score">
              Score: <b>{Number(d.score.score)}/{Number(d.score.max_score)}</b>
              {d.score.pending_manual ? <span className="text-ink-500"> · still needs marking{d.penalties.some((p) => !p.undone_at && (p.kind === 'deduct' || p.kind === 'zero')) ? ' — penalties are taken off the final mark' : ''}</span>
                : d.score.raw_score != null && <span className="text-ink-500"> (marked {Number(d.score.raw_score)}/{Number(d.score.max_score)} before penalties)</span>}
              {d.attempt.not_counted && <Badge tone="amber" className="ml-2">Not counted</Badge>}
            </p>
          )}
          {d.attempt.auto_reason === 'leave_limit' && <Alert tone="warning">This attempt was submitted automatically at the leave limit.</Alert>}

          <section>
            <h3 className="text-sm font-bold text-ink-900">What the student did</h3>
            {!actions.length && <p className="py-2 text-sm text-ink-500">Nothing was recorded.</p>}
            <ul className="divide-y divide-ink-100">{actions.map((e) => (
              <li key={e.id} className="flex items-start gap-3 py-2 text-sm">
                {giving && e.counts
                  ? <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-brand-600)]" aria-label={describeEvent(e)} checked={picked.has(e.id)} onChange={() => toggle(e.id)} />
                  : <span className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />}
                <span className="min-w-0 flex-1 text-ink-800">{describeEvent(e)}</span>
                {e.counts ? <Badge tone="amber">Flag</Badge> : <Badge>{whyNot(e)}</Badge>}
              </li>
            ))}</ul>
          </section>

          {network.length > 0 && (
            <section className="rounded-xl bg-brand-50/60 p-3" data-testid="flag-network">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink-900"><WifiOff className="h-4 w-4" />Network issues — not the student’s fault</h3>
              <p className="text-xs text-ink-600">{duration(offline)} offline in total. These never count and can’t be used for a penalty.</p>
              <ul className="mt-1 divide-y divide-brand-100">{network.map((e) => <li key={e.id} className="py-1.5 text-sm text-ink-700">{describeEvent(e)}</li>)}</ul>
            </section>
          )}

          <PenaltyList penalties={d.penalties} onChanged={changed} />

          {d.can_apply && counted.length > 0 && !giving && (
            <Button variant="outline" leftIcon={<Gavel className="h-4 w-4" />} onClick={() => setGiving(true)} data-testid="give-penalty">Give a penalty…</Button>
          )}
          {giving && <PenaltyForm attemptId={attemptId} picked={[...picked]} attempt={d.attempt} onCancel={() => { setGiving(false); setPicked(new Set()); }} onDone={changed} />}
        </div>
      )}
    </Dialog>
  );
}

function Total({ n, label }: { n: number | string; label: string }) {
  return <div className="rounded-xl bg-ink-50 p-3 text-center"><div className="text-xl font-extrabold text-ink-900">{n}</div><div className="text-xs text-ink-600">{label}</div></div>;
}

function PenaltyForm({ attemptId, picked, attempt, onCancel, onDone }: { attemptId: string; picked: number[]; attempt: Flags['attempt']; onCancel: () => void; onDone: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState<PenaltyKind>('deduct');
  const [marks, setMarks] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const hint = KINDS.find((k) => k.value === kind)?.hint;
  const bad = !picked.length ? 'Tick at least one flag above that the penalty is for.'
    : reason.trim().length < 10 ? 'Write the reason the student will see (at least 10 characters).'
    : kind === 'deduct' && !(Number(marks) > 0) ? 'Enter the marks to deduct.' : null;
  const submit = async () => {
    setBusy(true);
    const { error } = await supabase.rpc('apply_penalty', { p_attempt: attemptId, p_kind: kind, p_reason: reason.trim(), p_events: picked, p_marks: kind === 'deduct' ? Number(marks) : undefined });
    setBusy(false);
    if (error) { toast.error('Could not give the penalty', errorMessage(error)); return; }
    toast.success('Penalty given', `${attempt.learner_name} has been told in the app, with your reason.`);
    onDone();
  };
  return (
    <div className="space-y-3 rounded-xl border border-ink-200 p-3" data-testid="penalty-form">
      <p className="text-sm font-semibold text-ink-900">Give a penalty <span className="font-normal text-ink-500">· {picked.length} flag{picked.length === 1 ? '' : 's'} ticked</span></p>
      <Field label="Penalty" hint={hint}>
        <Select value={kind} onChange={(e) => setKind(e.target.value as PenaltyKind)} data-testid="penalty-kind">
          {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </Select>
      </Field>
      {kind === 'deduct' && <Field label="Marks to deduct"><Input type="number" min={0.5} step="0.5" inputMode="decimal" value={marks} onChange={(e) => setMarks(e.target.value)} data-testid="penalty-marks" /></Field>}
      <Field label="Reason (the student sees this)" hint="10 to 300 characters. Network issues and leaves under 3 seconds can’t be used." required>
        <Textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="penalty-reason" />
      </Field>
      {bad && <p className="text-xs text-ink-500">{bad}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="danger" disabled={Boolean(bad)} loading={busy} onClick={() => void submit()} data-testid="penalty-submit">Give penalty</Button>
      </div>
    </div>
  );
}

function PenaltyList({ penalties, onChanged }: { penalties: Penalty[]; onChanged: () => void }) {
  const toast = useToast();
  const [undoing, setUndoing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  if (!penalties.length) return null;
  const undo = async (id: string) => {
    setBusy(true);
    const { error } = await supabase.rpc('undo_penalty', { p_penalty: id, p_reason: reason.trim() });
    setBusy(false);
    if (error) { toast.error('Could not undo', errorMessage(error)); return; }
    toast.success('Penalty undone', 'The student has been told in the app.');
    setUndoing(null); setReason(''); onChanged();
  };
  return (
    <section data-testid="penalty-list">
      <h3 className="text-sm font-bold text-ink-900">Penalties</h3>
      <ul className="divide-y divide-ink-100">{penalties.map((p) => (
        <li key={p.id} className="space-y-1 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={p.undone_at ? 'neutral' : 'red'} className={p.undone_at ? 'line-through' : undefined}>{p.text}</Badge>
            <span className="text-xs text-ink-500">{p.created_by_name} · {fmtDateTime(p.created_at)}</span>
            <span className="flex-1" />
            {!p.undone_at && undoing !== p.id && <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700" onClick={() => { setUndoing(p.id); setReason(''); }} data-testid="undo-penalty"><Undo2 className="h-3.5 w-3.5" />Undo</button>}
          </div>
          <p className="text-ink-700">Reason: {p.reason}</p>
          {p.undone_at && <p className="text-xs text-ink-500">Undone by {p.undone_by_name} · {fmtDateTime(p.undone_at)} — {p.undo_reason}</p>}
          {undoing === p.id && (
            <div className="space-y-2 rounded-lg bg-ink-50 p-2">
              <Field label="Why are you undoing it? (the student sees this)"><Textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="undo-reason" /></Field>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setUndoing(null)}>Cancel</Button>
                <Button size="sm" disabled={reason.trim().length < 10} loading={busy} onClick={() => void undo(p.id)} data-testid="undo-submit">Undo penalty</Button>
              </div>
            </div>
          )}
        </li>
      ))}</ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Student: the penalty and its reason, beside the score.

export function PenaltyNote({ penalties, className }: { penalties: PenaltyNoteItem[] | null | undefined; className?: string }) {
  if (!penalties?.length) return null;
  return (
    <div className={className} data-testid="penalty-note">
      {penalties.map((p, i) => (
        <p key={i} className="text-sm text-red-700"><b>{penaltyText(p)}</b><span className="text-ink-600"> — {p.reason}</span></p>
      ))}
    </div>
  );
}
