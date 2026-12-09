import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ExternalLink, Phone, PhoneOff, RefreshCw, ShieldCheck } from 'lucide-react';
import { Alert, Button, Card, CardBody, CardHeader, Dialog, useToast } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { fromNow } from '@/lib/dates';
import { errorMessage } from '@/lib/utils';
import { useAuth } from '@/features/authentication/AuthProvider';

type CallState = { running: boolean; room_url: string | null; started_at: string | null; started_by: string | null; can_start: boolean };

export const CALL_NOTE = 'Calls are for study. Your teacher can see when calls start. Don’t share the link outside your group.';

/** Opens on meet.jit.si (new tab, or the Jitsi Meet app on phones) with microphone and camera off to save data. */
export function jitsiJoinUrl(roomUrl: string, displayName?: string | null) {
  const cfg = ['config.startWithAudioMuted=true', 'config.startWithVideoMuted=true', 'config.prejoinConfig.enabled=true'];
  if (displayName) cfg.push(`userInfo.displayName=${encodeURIComponent(JSON.stringify(displayName.slice(0, 60)))}`);
  return `${roomUrl}#${cfg.join('&')}`;
}

async function rpc(fn: 'group_call' | 'start_group_call' | 'end_group_call' | 'new_group_call_link', groupId: string) {
  const { data, error } = await supabase.rpc(fn, { p_group: groupId });
  if (error) throw error;
  return data as unknown as CallState;
}

/**
 * Phase 1.4 (features.group_calls). Nothing loads until someone taps: no requests on the group page itself.
 * Leaders and the class teacher start a call; any member joins one that is running.
 */
export function GroupCall({ groupId, canStart }: { groupId: string; canStart: boolean }) {
  const { profile } = useAuth();
  const toast = useToast();
  const [state, setState] = useState<CallState | null>(null);
  const act = useMutation({
    mutationFn: (fn: Parameters<typeof rpc>[0]) => rpc(fn, groupId),
    onSuccess: (s, fn) => {
      setState(s);
      if (fn === 'end_group_call') toast.success('Call ended');
      if (fn === 'new_group_call_link') toast.success('New call link made', 'The old link no longer works for this group.');
    },
    onError: (e) => toast.error('Group call', errorMessage(e)),
  });
  const name = profile?.display_name || profile?.full_name;
  return (
    <Card data-testid="group-call">
      <CardHeader title={<span className="inline-flex items-center gap-2"><Phone className="h-5 w-5 text-growth-600" />Group call</span>}
        description={canStart ? 'Start a quick call with your group on Jitsi Meet.' : 'Join when your leader or teacher starts a call.'} />
      <CardBody className="flex flex-wrap gap-2">
        {canStart && <Button size="sm" leftIcon={<Phone className="h-4 w-4" />} loading={act.isPending && act.variables === 'start_group_call'} onClick={() => act.mutate('start_group_call')}>Start group call</Button>}
        <Button size="sm" variant={canStart ? 'secondary' : 'primary'} loading={act.isPending && act.variables === 'group_call'} onClick={() => act.mutate('group_call')}>Join call</Button>
      </CardBody>
      <Dialog open={state != null} onOpenChange={(o) => !o && setState(null)} title={state?.running ? 'Join the group call' : 'No call right now'}
        footer={<Button variant="secondary" onClick={() => setState(null)}>Close</Button>}>
        {state && (state.running && state.room_url ? (
          <div className="space-y-4" data-testid="group-call-dialog">
            <p className="text-sm text-ink-600">{state.started_by ?? 'Your group'} started the call {state.started_at ? fromNow(state.started_at) : ''}.</p>
            <Alert tone="info" title="Before you join"><span className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" /><span data-testid="group-call-note">{CALL_NOTE}</span></span></Alert>
            <p className="text-xs text-ink-500">You join with your microphone and camera off, to save data. Turn them on in the call when you need them.</p>
            {state.can_start && <p className="text-xs text-ink-500">The call opens on meet.jit.si. The first person in a new call must sign in to Jitsi (with a Google, GitHub or Facebook account) to open it; until then, others wait in the lobby.</p>}
            <a href={jitsiJoinUrl(state.room_url, name)} target="_blank" rel="noopener noreferrer" data-testid="group-call-join"
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-growth-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-growth-700">
              <ExternalLink className="h-4 w-4" />Join call (opens Jitsi Meet)
            </a>
            {state.can_start && (
              <div className="flex flex-wrap gap-2 border-t border-ink-100 pt-3">
                <Button size="sm" variant="ghost" leftIcon={<PhoneOff className="h-4 w-4" />} onClick={() => act.mutate('end_group_call')}>End call</Button>
                <Button size="sm" variant="ghost" leftIcon={<RefreshCw className="h-4 w-4" />} onClick={() => act.mutate('new_group_call_link')}>New link (if it was shared)</Button>
              </div>
            )}
          </div>
        ) : (
          <p className="text-sm text-ink-600" data-testid="group-call-none">No call is running right now. {state.can_start ? 'Tap “Start group call” to begin one.' : 'Your group leader or teacher can start one; you’ll see a message in the group chat.'}</p>
        ))}
      </Dialog>
    </Card>
  );
}
