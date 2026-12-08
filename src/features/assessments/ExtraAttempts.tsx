import { useState } from 'react';
import { History, Info } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, Checkbox, Dialog, Field, Input, Select, Textarea, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { fmtDate, fmtDateTime, localInputToIso } from '@/lib/dates';
import { errorMessage } from '@/lib/utils';

/** 1.7 Extra attempts: grant dialog, "close this attempt", and the grant log on Results & marking. */
export type Grant = { id: string; learner_id: string; learner_name: string; extra_attempts: number; new_close_at: string | null; extra_minutes: number | null; reason: string; excluded_attempt_no: number | null; granted_by_name: string; created_at: string };
export type Learner = { user_id: string; learner_name: string; attempts: { attempt_id: string; attempt_no: number; status: string; not_counted: boolean; percentage: number | null }[] };

export const grantSummary = (g: Grant) =>
  `+${g.extra_attempts} attempt${g.extra_attempts === 1 ? '' : 's'} · ${fmtDate(g.created_at, 'd MMM')} · ${g.reason}`;

export function useGrants(assessmentId: string, enabled: boolean) {
  return { key: ['assessment-grants', assessmentId], fn: async () => unwrap(await supabase.rpc('assessment_grants', { p_assessment: assessmentId })) as Grant[], enabled };
}

export function GrantDialog({ open, onOpenChange, assessment, learners, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void;
  assessment: { id: string; title: string; closes_at: string | null; duration_minutes: number | null };
  learners: Learner[];
}) {
  const toast = useToast();
  const single = learners.length === 1 ? learners[0] : null;
  const finished = single?.attempts.filter((t) => t.status !== 'void' && !t.not_counted).sort((a, b) => b.attempt_no - a.attempt_no) ?? [];
  const closed = Boolean(assessment.closes_at && new Date(assessment.closes_at).getTime() <= Date.now());
  const [extra, setExtra] = useState('1');
  const [deadline, setDeadline] = useState('');
  const [minutes, setMinutes] = useState('');
  const [reason, setReason] = useState('');
  const [dontCount, setDontCount] = useState(false);
  const [attempt, setAttempt] = useState('');
  const [busy, setBusy] = useState(false);
  const tooShort = reason.trim().length < 3;
  const deadlineIso = deadline ? localInputToIso(deadline) : null;
  const badDeadline = Boolean(deadlineIso && new Date(deadlineIso).getTime() <= Date.now());

  async function save() {
    setBusy(true);
    const { data, error } = await supabase.rpc('grant_attempts', {
      p_assessment: assessment.id, p_learners: learners.map((l) => l.user_id), p_reason: reason.trim(), p_extra: Number(extra),
      ...(deadlineIso ? { p_new_close_at: deadlineIso } : {}), ...(minutes ? { p_extra_minutes: Number(minutes) } : {}),
      p_dont_count: dontCount, ...(dontCount && single && attempt ? { p_attempt: attempt } : {}),
    });
    setBusy(false);
    if (error) { toast.error('Could not give the attempt', errorMessage(error)); return; }
    toast.success(data === 1 ? `${learners[0].learner_name} can try again` : `${data} students can try again`, 'They have been notified in the app.');
    setReason(''); setDeadline(''); setMinutes(''); setDontCount(false); setAttempt(''); setExtra('1');
    onOpenChange(false); onDone();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Give another attempt"
      description={single ? `For ${single.learner_name} only.` : `For ${learners.length} selected students.`}
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} disabled={tooShort || badDeadline} onClick={save}>Give {extra === '1' ? 'attempt' : `${extra} attempts`}</Button></>}>
      <div className="space-y-4">
        <Field label="Extra attempts"><Select value={extra} onChange={(e) => setExtra(e.target.value)}>{['1', '2', '3'].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
        {assessment.closes_at && (
          <Field label="New deadline (optional)" hint={closed ? 'The assessment has closed. Set a deadline so they can still take it.' : 'Only for these students; everyone else keeps the normal deadline.'} error={badDeadline ? 'Choose a time in the future' : undefined}>
            <Input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          </Field>
        )}
        {assessment.duration_minutes && (
          <Field label="Extra time in minutes (optional)" hint={`The time limit is ${assessment.duration_minutes} min. Extra time also applies to an attempt they are doing now.`}>
            <Input type="number" inputMode="numeric" min={1} max={240} value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="e.g. 10" />
          </Field>
        )}
        <Field label="Reason" required hint={`${reason.length}/200 · students see this`} error={reason.length > 0 && tooShort ? 'A few words, please' : undefined}>
          <Textarea rows={2} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Network dropped during quiz" />
        </Field>
        <Checkbox label="Don't count the broken attempt" checked={dontCount} onChange={(e) => setDontCount(e.target.checked)} />
        {dontCount && (single && finished.length > 1 ? (
          <Field label="Which attempt?"><Select value={attempt} onChange={(e) => setAttempt(e.target.value)}>
            <option value="">Most recent (attempt {finished[0].attempt_no})</option>
            {finished.slice(1).map((t) => <option key={t.attempt_id} value={t.attempt_id}>Attempt {t.attempt_no}{t.percentage != null ? ` · ${Math.round(Number(t.percentage))}%` : ''}</option>)}
          </Select></Field>
        ) : <p className="flex gap-2 text-sm text-ink-500"><Info className="mt-0.5 h-4 w-4 shrink-0" />{single ? 'Their most recent attempt' : 'Each student’s most recent attempt'} is kept for the record but left out of the score and best attempt. One still in progress is closed as void.</p>)}
      </div>
    </Dialog>
  );
}

export function CloseAttemptDialog({ open, onOpenChange, attempt, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; attempt: { attempt_id: string; learner_name: string; attempt_no: number } | null; onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<'submit' | 'void' | null>(null);
  async function close(action: 'submit' | 'void') {
    if (!attempt) return;
    setBusy(action);
    const { error } = await supabase.rpc('close_attempt', { p_attempt: attempt.attempt_id, p_action: action });
    setBusy(null);
    if (error) { toast.error('Could not close the attempt', errorMessage(error)); return; }
    toast.success(action === 'submit' ? 'Attempt submitted with the saved answers' : 'Attempt voided');
    onOpenChange(false); onDone();
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Close this attempt" size="sm"
      description={attempt ? `${attempt.learner_name}'s attempt ${attempt.attempt_no} is still “In progress”.` : undefined}
      footer={<>
        <Button variant="outline" loading={busy === 'void'} disabled={Boolean(busy)} onClick={() => close('void')}>Void it</Button>
        <Button loading={busy === 'submit'} disabled={Boolean(busy)} onClick={() => close('submit')}>Submit saved answers</Button>
      </>}>
      <ul className="list-disc space-y-1 pl-5 text-sm text-ink-700">
        <li><b>Submit saved answers</b> marks it with whatever they had saved, as if time ran out.</li>
        <li><b>Void it</b> closes it with no score. It still uses an attempt — give another attempt if they need one.</li>
      </ul>
    </Dialog>
  );
}

export function GrantLog({ grants }: { grants: Grant[] }) {
  if (!grants.length) return null;
  return (
    <Card><CardBody>
      <h3 className="flex items-center gap-2 font-bold text-ink-900"><History className="h-4 w-4" />Extra attempts log</h3>
      <ul className="mt-2 divide-y divide-ink-100 text-sm" data-testid="grant-log">
        {grants.map((g) => (
          <li key={g.id} className="py-2">
            <p><span className="font-semibold text-ink-900">{g.learner_name}</span> · {grantSummary(g)}</p>
            <p className="text-xs text-ink-500">
              By {g.granted_by_name}, {fmtDateTime(g.created_at)}
              {g.new_close_at ? ` · new deadline ${fmtDateTime(g.new_close_at)}` : ''}{g.extra_minutes ? ` · +${g.extra_minutes} min` : ''}
              {g.excluded_attempt_no ? ` · attempt ${g.excluded_attempt_no} not counted` : ''}
            </p>
          </li>
        ))}
      </ul>
    </CardBody></Card>
  );
}

export function IntegrityNote() {
  return <Alert tone="info" title="Lost an attempt to a technical problem?">Tick students and use <b>Give another attempt</b>. Every grant is logged with its reason, and students are told in the app.</Alert>;
}

export function GrantChip({ grants }: { grants: Grant[] }) {
  if (!grants.length) return null;
  return <span className="mt-1 block max-w-full" title={grants.map(grantSummary).join('\n')}><Badge tone="brand" className="max-w-full truncate">{grantSummary(grants[0])}{grants.length > 1 ? ` (+${grants.length - 1} more)` : ''}</Badge></span>;
}
