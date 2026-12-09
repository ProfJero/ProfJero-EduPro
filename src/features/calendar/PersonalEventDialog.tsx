import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { UserRound } from 'lucide-react';
import { Button, Checkbox, Dialog, Field, Input, Select, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { localInputToIso } from '@/lib/dates';
import { errorMessage } from '@/lib/utils';

type PersonalEvent = { id: string; title: string; starts_at: string; ends_at: string | null; repeat_weekly: boolean; repeat_until: string | null; remind_minutes: number };
const table = () => (supabase as unknown as { from: (t: 'personal_events') => ReturnType<typeof supabase.from> }).from('personal_events');

/** 2.2 (features.timetable): a student's own event. Only they can see it. Weekly ones repeat until a date (up to a year). */
export function PersonalEventDialog({ date, editId, onClose }: { date: Date; editId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ title: '', day: format(date, 'yyyy-MM-dd'), start: '16:00', end: '17:00', weekly: false, until: '', remind: 30 });
  const existing = useQuery({ queryKey: ['personal-event', editId], enabled: Boolean(editId),
    queryFn: async () => unwrap(await table().select('id, title, starts_at, ends_at, repeat_weekly, repeat_until, remind_minutes').eq('id', editId!).single()) as unknown as PersonalEvent });
  useEffect(() => {
    const e = existing.data;
    if (!e) return;
    const st = new Date(e.starts_at);
    setF({ title: e.title, day: format(st, 'yyyy-MM-dd'), start: format(st, 'HH:mm'), end: e.ends_at ? format(new Date(e.ends_at), 'HH:mm') : format(st, 'HH:mm'),
      weekly: e.repeat_weekly, until: e.repeat_until ?? '', remind: e.remind_minutes });
  }, [existing.data]);
  const save = useMutation({
    mutationFn: async () => {
      if (!f.title.trim()) throw new Error('Add a title.');
      const starts = localInputToIso(`${f.day}T${f.start}`);
      const ends = f.end > f.start ? localInputToIso(`${f.day}T${f.end}`) : null;
      const row = { title: f.title.trim(), starts_at: starts, ends_at: ends, repeat_weekly: f.weekly, repeat_until: f.weekly && f.until ? f.until : null, remind_minutes: f.remind };
      if (editId) unwrap(await table().update(row as never).eq('id', editId));
      else unwrap(await table().insert(row as never));
    },
    onSuccess: () => { toast.success(editId ? 'Event updated' : 'Added to your timetable', f.remind ? `You’ll get a reminder ${f.remind} minutes before.` : undefined); void qc.invalidateQueries({ queryKey: ['calendar'] }); onClose(); },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={editId ? 'Change my event' : 'Add my event'} description="Only you can see your own events."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={save.isPending} onClick={() => save.mutate()} leftIcon={<UserRound className="h-4 w-4" />} data-testid="my-event-save">{editId ? 'Save' : 'Add'}</Button></>}>
      <div className="space-y-4">
        <Field label="What" required><Input value={f.title} maxLength={80} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Maths revision, Football practice" data-testid="my-event-title" /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Date"><Input type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} data-testid="my-event-day" /></Field>
          <Field label="Starts"><Input type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} data-testid="my-event-start" /></Field>
          <Field label="Ends"><Input type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
        </div>
        <Field label="Reminder"><Select value={f.remind} onChange={(e) => setF({ ...f, remind: Number(e.target.value) })} data-testid="my-event-remind">
          <option value={0}>No reminder</option><option value={10}>10 minutes before</option><option value={30}>30 minutes before</option><option value={60}>1 hour before</option>
        </Select></Field>
        <Checkbox label="Repeat every week" checked={f.weekly} onChange={(e) => setF({ ...f, weekly: e.target.checked })} data-testid="my-event-weekly" />
        {f.weekly && <Field label="Until (optional, up to a year)"><Input type="date" value={f.until} min={f.day} onChange={(e) => setF({ ...f, until: e.target.value })} /></Field>}
      </div>
    </Dialog>
  );
}
