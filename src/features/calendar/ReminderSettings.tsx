import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlarmClock } from 'lucide-react';
import { Card, CardBody, CardHeader, Checkbox, useToast } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/utils';
import { useFeature } from '@/lib/features';

export type ReminderPrefs = { live: boolean; deadlines: boolean; meetings: boolean; personal: boolean; quiet: { enabled?: boolean; start_hour?: number; end_hour?: number } };
type Kind = 'live' | 'deadlines' | 'meetings' | 'personal';

const ROWS: { key: Kind; label: string; hint: string }[] = [
  { key: 'live', label: 'Live classes', hint: '30 minutes before it starts' },
  { key: 'deadlines', label: 'Deadlines', hint: '24 hours before an assignment or quiz closes' },
  { key: 'meetings', label: 'Group meetings', hint: '30 minutes before your group meets' },
  { key: 'personal', label: 'My own events', hint: 'At the time you chose for each event' },
];

const hh = (h?: number) => `${String(h ?? 0).padStart(2, '0')}:00`;

async function rpc<T>(fn: string, args?: Record<string, unknown>) {
  const { data, error } = await (supabase.rpc as unknown as (f: string, a?: Record<string, unknown>) => Promise<{ data: T; error: Error | null }>)(fn, args);
  if (error) throw error;
  return data;
}

/** Settings › Notifications: which reminders to get (2.2, features.timetable). One small request when the tab opens. */
export function ReminderSettings() {
  const timetable = useFeature('timetable');
  const qc = useQueryClient();
  const toast = useToast();
  const prefs = useQuery({ queryKey: ['reminder-prefs'], enabled: timetable.on, queryFn: () => rpc<ReminderPrefs>('my_reminder_prefs') });
  const save = useMutation({
    mutationFn: (p: Partial<Record<Kind, boolean>>) => rpc<ReminderPrefs>('set_reminder_prefs', Object.fromEntries(Object.entries(p).map(([k, v]) => [`p_${k}`, v]))),
    onMutate: (p) => { qc.setQueryData<ReminderPrefs>(['reminder-prefs'], (old) => (old ? { ...old, ...p } : old)); },
    onSuccess: (d) => qc.setQueryData(['reminder-prefs'], d),
    onError: (e) => { toast.error('Not saved', errorMessage(e)); void qc.invalidateQueries({ queryKey: ['reminder-prefs'] }); },
  });
  if (!timetable.on) return null;
  const p = prefs.data;
  return (
    <Card data-testid="reminder-settings">
      <CardHeader title={<span className="inline-flex items-center gap-2"><AlarmClock className="h-5 w-5" />Reminders</span>}
        description="Reminders appear in Notifications and, if you allowed it above, on this phone. Never by email." />
      <CardBody className="space-y-3">
        {ROWS.map((r) => (
          <Checkbox key={r.key} className="rounded-xl border border-ink-200 p-3" label={r.label} description={r.hint}
            checked={p ? p[r.key] : true} disabled={!p} data-testid={`remind-${r.key}`}
            onChange={(e) => save.mutate({ [r.key]: e.currentTarget.checked })} />
        ))}
        {p?.quiet?.enabled && (
          <p className="text-xs text-ink-500" data-testid="quiet-hours-note">
            Quiet hours: no phone notifications from {hh(p.quiet.start_hour)} to {hh(p.quiet.end_hour)} (Ghana time). Reminders due then arrive on your phone at {hh(p.quiet.end_hour)}, and are in Notifications straight away.
          </p>
        )}
      </CardBody>
    </Card>
  );
}
