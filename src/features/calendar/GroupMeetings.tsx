import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CalendarPlus, XCircle } from 'lucide-react';
import { Button, Card, CardBody, CardHeader, Dialog, Field, Input, Select, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { fmtDateTime, localInputToIso } from '@/lib/dates';
import { errorMessage } from '@/lib/utils';

type Meeting = { id: string; title: string; starts_at: string; duration_minutes: number; is_cancelled: boolean };
const db = supabase as unknown as { from: (t: 'group_meetings') => ReturnType<typeof supabase.from> };

/**
 * 2.2 (features.timetable): group leaders and the class teacher schedule a meeting; members are told, see it in
 * their timetable and get a reminder 30 minutes before. The list loads only when tapped (no extra request on the group page).
 */
export function GroupMeetings({ groupId, canManage, hasCall }: { groupId: string; canManage: boolean; hasCall: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [show, setShow] = useState(false);
  const [creating, setCreating] = useState(false);
  const [f, setF] = useState({ title: '', at: '', duration: '60' });
  const list = useQuery({
    queryKey: ['group-meetings', groupId], enabled: show, staleTime: 60_000,
    queryFn: async () => unwrap(await db.from('group_meetings').select('id, title, starts_at, duration_minutes, is_cancelled')
      .eq('group_id', groupId).gte('starts_at', new Date(Date.now() - 4 * 3600_000).toISOString()).order('starts_at').limit(10)) as unknown as Meeting[],
  });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['group-meetings', groupId] }); void qc.invalidateQueries({ queryKey: ['calendar'] }); };
  const create = useMutation({
    mutationFn: async () => unwrap(await db.from('group_meetings').insert({ group_id: groupId, title: f.title.trim(), starts_at: localInputToIso(f.at), duration_minutes: Number(f.duration) } as never)),
    onSuccess: () => { toast.success('Meeting scheduled', 'Members were told and will get a reminder 30 minutes before.'); setCreating(false); setF({ title: '', at: '', duration: '60' }); setShow(true); refresh(); },
    onError: (e) => toast.error('Not scheduled', errorMessage(e)),
  });
  const cancel = useMutation({
    mutationFn: async (id: string) => unwrap(await db.from('group_meetings').update({ is_cancelled: true } as never).eq('id', id)),
    onSuccess: () => { toast.success('Meeting cancelled', 'Members were told.'); refresh(); },
    onError: (e) => toast.error('Not cancelled', errorMessage(e)),
  });
  return (
    <Card data-testid="group-meetings">
      <CardHeader title={<span className="inline-flex items-center gap-2"><CalendarClock className="h-5 w-5 text-brand-600" />Group meetings</span>}
        description={canManage ? 'Schedule a time to meet. Members see it in their timetable and get a reminder.' : 'Meetings your leader or teacher scheduled. They are in your timetable too.'} />
      <CardBody className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {canManage && <Button size="sm" leftIcon={<CalendarPlus className="h-4 w-4" />} onClick={() => setCreating(true)}>Schedule a meeting</Button>}
          {!show && <Button size="sm" variant="secondary" onClick={() => setShow(true)} data-testid="group-meetings-show">See upcoming meetings</Button>}
        </div>
        {show && (list.isLoading ? <p className="text-sm text-ink-500">Loading…</p> : list.data?.length ? (
          <ul className="space-y-2" data-testid="group-meetings-list">
            {list.data.map((m) => (
              <li key={m.id} className={`flex items-center justify-between gap-3 rounded-xl border border-ink-200 p-3 ${m.is_cancelled ? 'opacity-60' : ''}`}>
                <span className="min-w-0"><span className={`block truncate font-semibold ${m.is_cancelled ? 'line-through' : ''}`}>{m.title}</span>
                  <span className="text-xs text-ink-500">{fmtDateTime(m.starts_at)} · {m.duration_minutes} min{m.is_cancelled ? ' · cancelled' : ''}</span></span>
                {canManage && !m.is_cancelled && <Button size="sm" variant="ghost" leftIcon={<XCircle className="h-4 w-4" />} loading={cancel.isPending && cancel.variables === m.id} onClick={() => cancel.mutate(m.id)}>Cancel</Button>}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-ink-500">No meetings scheduled.</p>)}
        {hasCall && <p className="text-xs text-ink-500">When it is time, join from the Group call card above.</p>}
      </CardBody>
      <Dialog open={creating} onOpenChange={setCreating} title="Schedule a group meeting"
        footer={<><Button variant="secondary" onClick={() => setCreating(false)}>Cancel</Button>
          <Button loading={create.isPending} disabled={f.title.trim().length < 2 || !f.at} onClick={() => create.mutate()} data-testid="meeting-save">Schedule</Button></>}>
        <div className="space-y-3">
          <Field label="What is it for?"><Input value={f.title} maxLength={100} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Plan our science project" data-testid="meeting-title" /></Field>
          <Field label="Date and time (Ghana time)"><Input type="datetime-local" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} data-testid="meeting-at" /></Field>
          <Field label="How long?"><Select value={f.duration} onChange={(e) => setF({ ...f, duration: e.target.value })}>
            {[15, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} minutes</option>)}
          </Select></Field>
        </div>
      </Dialog>
    </Card>
  );
}
