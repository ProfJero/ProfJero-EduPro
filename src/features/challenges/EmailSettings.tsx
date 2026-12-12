import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Mail } from 'lucide-react';
import { Alert, Button, Card, CardBody, CardHeader, Checkbox, useToast } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { call, useEmailPref, type EmailPref, SENDER_EMAIL } from './api';

/** Settings › Notifications: opt in to challenge emails (confirmed by a link) and hide my name on boards. */
export function ChallengeSettings() {
  const ch = useFeature('daily_challenges');
  const pref = useEmailPref(ch.on);
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!ch.on || !pref.data) return null;
  const p = pref.data;
  const set = async (on: boolean) => {
    setBusy(true);
    try {
      const r = await call<EmailPref>('set_challenge_email', { p_on: on });
      qc.setQueryData(['challenge-email'], r);
      if (on) toast.success('Check your email', `We sent a confirmation link to ${r.email}. Emails start once you open it.`);
    } catch (e) { toast.error('Could not change this', errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Card data-testid="challenge-settings">
      <CardHeader title={<span className="inline-flex items-center gap-2"><Mail className="h-5 w-5" />Daily challenges</span>} description="Your daily challenge always shows on Home and in Notifications." />
      <CardBody className="space-y-4">
        {p.available ? (
          <div className="space-y-3 rounded-xl bg-ink-50 p-4">
            <p className="text-sm text-ink-700">
              {p.status === 'on' && <>Challenge emails are <strong className="text-growth-700">on</strong>. One email when a challenge opens, to {p.email}.</>}
              {p.status === 'pending' && <>We sent a confirmation link to <strong>{p.email}</strong>. Open it to start the emails. If it isn’t in your inbox, check Spam and tap ‘Not spam’, and add <strong className="break-all">{SENDER_EMAIL}</strong> to your contacts.</>}
              {p.status === 'off' && <>Get one email on days your class has a challenge. You can stop at any time from any email.</>}
            </p>
            <div className="flex flex-wrap gap-2">
              {p.status === 'off' && <Button loading={busy} onClick={() => void set(true)} data-testid="email-on">Email me when a challenge opens</Button>}
              {p.status === 'pending' && <Button variant="secondary" loading={busy} onClick={() => void set(true)}>Send the link again</Button>}
              {p.status !== 'off' && <Button variant="outline" loading={busy} onClick={() => void set(false)} data-testid="email-off">Stop challenge emails</Button>}
            </div>
          </div>
        ) : p.status !== 'off' ? (
          <Alert tone="info">Challenge emails are paused for now.<Button className="ml-2" size="sm" variant="outline" onClick={() => void set(false)}>Stop them</Button></Alert>
        ) : null}
        <Checkbox label="Hide my name on boards" description="Rankings, the challenge board and the Arena: classmates see “Hidden name”. Your teacher still sees it." checked={p.hide_name} disabled={busy}
          onChange={async (e) => { const v = e.target.checked; try { await call('set_hide_name', { p_hide: v }); qc.setQueryData(['challenge-email'], { ...p, hide_name: v }); void qc.invalidateQueries({ queryKey: ['challenge-board'] }); } catch (err) { toast.error('Could not save', errorMessage(err)); } }} />
      </CardBody>
    </Card>
  );
}
