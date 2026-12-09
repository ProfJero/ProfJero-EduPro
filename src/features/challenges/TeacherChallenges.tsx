import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Target, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, ButtonLink, Card, CardBody, CardHeader, Checkbox, ConfirmDialog, EmptyState, Field, Input, LoadingBlock, Select, useToast } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { fmtDate, fmtTime } from '@/lib/dates';
import { useMyBanks } from '@/features/assessments/QuestionBanks';
import { call, useClassChallenges, type ClassChallenge } from './api';
import { Leaderboard } from './Leaderboard';

const todayIso = () => new Date(Date.now()).toISOString().slice(0, 10); // Ghana is on GMT all year

/** Teacher › class › Challenges: fill the next days from a bank, see who took part, switch emails off for the class. */
export function TeacherChallenges({ classId }: { classId: string }) {
  const emailFeature = useFeature('challenge_email');
  const list = useClassChallenges(classId);
  const banks = useMyBanks();
  const qc = useQueryClient();
  const toast = useToast();
  const [bank, setBank] = useState('');
  const [start, setStart] = useState(todayIso());
  const [days, setDays] = useState(10);
  const [count, setCount] = useState(5);
  const [weekends, setWeekends] = useState(false);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState<ClassChallenge | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['class-challenges', classId] });

  const fill = async () => {
    if (!bank) { toast.error('Choose a question bank'); return; }
    setBusy(true);
    try {
      const n = await call<number>('fill_daily_challenges', { p_class: classId, p_bank: bank, p_start: start, p_days: days, p_count: count, p_skip_weekends: !weekends });
      toast.success(n ? `${n} ${n === 1 ? 'day' : 'days'} scheduled` : 'Those days already have challenges');
      await refresh();
    } catch (e) { toast.error('Could not schedule', errorMessage(e)); } finally { setBusy(false); }
  };
  const setEmails = async (on: boolean) => {
    try { await call('set_class_challenge_emails', { p_class: classId, p_on: on }); await refresh(); toast.success(on ? 'Challenge emails on for this class' : 'Challenge emails off for this class'); }
    catch (e) { toast.error('Could not save', errorMessage(e)); }
  };

  if (list.isLoading) return <LoadingBlock />;
  if (list.error) return <Alert tone="error">{errorMessage(list.error)}</Alert>;
  const d = list.data!;
  const today = todayIso();
  return (
    <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]">
      <div className="space-y-6">
        <Card>
          <CardHeader title="Schedule daily challenges" description="Each day gets 5–10 questions picked at random from one bank (questions the computer can mark). Opens 06:00, closes 21:00. Practice only: never in the gradebook." />
          <CardBody className="space-y-4">
            {banks.data && banks.data.length === 0 ? (
              <EmptyState icon={<Target className="h-6 w-6" />} title="No question banks yet" description="Add questions to a bank first." action={<ButtonLink to="/teach/banks">Question banks</ButtonLink>} />
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Question bank"><Select value={bank} onChange={(e) => setBank(e.target.value)} data-testid="challenge-bank">
                    <option value="">Choose…</option>
                    {(banks.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
                  </Select></Field>
                  <Field label="Start on"><Input type="date" min={today} value={start} onChange={(e) => setStart(e.target.value)} /></Field>
                  <Field label="Days to fill"><Select value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 5, 10, 14].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
                  <Field label="Questions each day"><Select value={count} onChange={(e) => setCount(Number(e.target.value))}>{[5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
                </div>
                <Checkbox label="Include Saturdays and Sundays" checked={weekends} onChange={(e) => setWeekends(e.target.checked)} />
                <Button leftIcon={<CalendarPlus className="h-4 w-4" />} onClick={() => void fill()} loading={busy} data-testid="challenge-fill">Fill empty days</Button>
              </>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Challenges" description={`${d.students} students in this class`} />
          <CardBody>
            {d.challenges.length === 0 ? <p className="text-sm text-ink-500">Nothing scheduled yet.</p> : (
              <ul className="divide-y divide-ink-100" data-testid="challenge-list">
                {d.challenges.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{fmtDate(c.day, 'EEE d MMM')} · {c.title}</p>
                      <p className="text-xs text-ink-500">{c.questions} questions · {fmtTime(c.opens_at)}–{fmtTime(c.closes_at)}{c.taken ? ` · ${c.taken} took part, average ${c.average ?? 0}%` : ''}</p>
                    </div>
                    {c.day === today && <Badge tone="green">Today</Badge>}
                    <Button size="icon" variant="ghost" aria-label={`Delete ${c.title} on ${c.day}`} onClick={() => setDel(c)}><Trash2 className="h-4 w-4" /></Button>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>
      <div className="space-y-6">
        {emailFeature.on && (
          <Card>
            <CardHeader title="Challenge emails" description="Students who turned them on get one email when the day’s challenge opens. Everyone still gets the in-app notification." />
            <CardBody><Checkbox label="Send challenge emails to this class" checked={!d.emails_off} onChange={(e) => void setEmails(e.target.checked)} data-testid="class-emails" /></CardBody>
          </Card>
        )}
        <Leaderboard classId={classId} learner={false} />
      </div>
      <ConfirmDialog open={Boolean(del)} onOpenChange={(o) => !o && setDel(null)} tone="danger" title="Delete this challenge?"
        description={del?.taken ? `${del.taken} students already took it; their results for that day are removed too (it is practice only, so no grades change).` : 'It is removed from the schedule.'}
        confirmLabel="Delete" onConfirm={async () => {
          try { await call('delete_daily_challenge', { p_id: del!.id }); setDel(null); await refresh(); } catch (e) { toast.error('Could not delete', errorMessage(e)); }
        }} />
    </div>
  );
}
