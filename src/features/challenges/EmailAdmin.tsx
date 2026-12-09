import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Mail } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, CardHeader } from '@/components/ui';
import { errorMessage } from '@/lib/utils';
import { supabase } from '@/lib/supabase';
import { call } from './api';

type Overview = { ready: boolean; cap: number; full_cap: number; warmup_from: string | null; start_day: number; step_days: number; sent_today: number; queued: number; failed_today: number; last_error: string | null; opted_in: number; pending: number; configured: boolean };
type Check = { ok: boolean; steps: string[]; error?: string; ms: number; configured?: boolean };

/** "Warm-up: 50 a day, rising to 400 by 6 Jan" — the cap doubles every step_days from the first send. */
export function warmupText(o: Pick<Overview, 'cap' | 'full_cap' | 'warmup_from' | 'start_day' | 'step_days'>) {
  if (!o.warmup_from) return `Warm-up: ${o.cap} a day for the first ${o.step_days} days, then doubling to ${o.full_cap}`;
  let periods = 0;
  while (o.start_day * 2 ** periods < o.full_cap && periods < 20) periods += 1;
  const full = new Date(`${o.warmup_from}T12:00:00Z`);
  full.setUTCDate(full.getUTCDate() + periods * o.step_days);
  return `Warm-up: ${o.cap} a day, rising to ${o.full_cap} by ${full.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
}

/** Platform console › Usage limits: challenge emails today, and a connection check (sends nothing). */
export function EmailAdmin() {
  const ov = useQuery({ queryKey: ['email-overview'], queryFn: () => call<Overview>('email_overview') });
  const [check, setCheck] = useState<Check | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const o = ov.data;
  return (
    <Card data-testid="email-admin">
      <CardHeader title={<span className="inline-flex items-center gap-2"><Mail className="h-5 w-5" />Challenge emails today</span>}
        description="Sent from the Gmail account in GMAIL_USER. Both the Challenge emails switch above and Challenge emails (Gmail) below must be on." />
      <CardBody className="space-y-3">
        {o && (
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge tone={o.ready ? 'green' : 'neutral'}>{o.ready ? 'Sending is on' : 'Sending is off'}</Badge>
            <Badge tone="brand">{o.sent_today} of {o.cap} sent</Badge>
            {o.cap < o.full_cap && <span data-testid="email-warmup"><Badge tone="amber">{warmupText(o)}</Badge></span>}
            {o.queued > 0 && <Badge tone="amber">{o.queued} waiting</Badge>}
            {o.failed_today > 0 && <Badge tone="red">{o.failed_today} failed</Badge>}
            <Badge>{o.opted_in} learners opted in{o.pending ? ` · ${o.pending} awaiting confirmation` : ''}</Badge>
            {!o.configured && <Badge tone="amber">The database has no worker address yet</Badge>}
          </div>
        )}
        {o?.last_error && <p className="text-xs text-ink-500">Last error: {o.last_error}</p>}
        <Button variant="outline" size="sm" loading={busy} data-testid="email-check" onClick={async () => {
          setBusy(true); setErr(null);
          try {
            // Same origin: the site's own worker is the one the database hands emails to.
            const { data } = await supabase.auth.getSession();
            const res = await fetch('/api/email/check', { headers: { authorization: `Bearer ${data.session?.access_token ?? ''}` } });
            const j = (await res.json().catch(() => ({}))) as Check & { error?: string };
            if (!res.ok) throw new Error(j.error ?? `Request failed (${res.status})`);
            setCheck(j);
          } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
        }}>Check Gmail connection (sends nothing)</Button>
        {err && <Alert tone="error">{err}</Alert>}
        {check && (
          <Alert tone={check.ok ? (check.configured ? 'success' : 'info') : 'error'} title={check.ok ? (check.configured ? 'Gmail accepted the sign-in' : 'Gmail is reachable') : 'The check failed'}>
            <ul className="list-disc pl-5">{check.steps.map((s) => <li key={s}>{s}</li>)}</ul>
            {check.error && <p className="mt-1">{check.error}</p>}
          </Alert>
        )}
      </CardBody>
    </Card>
  );
}
