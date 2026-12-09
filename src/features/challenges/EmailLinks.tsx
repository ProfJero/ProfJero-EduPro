import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, MailX } from 'lucide-react';
import { Button, ButtonLink, EmptyState, LoadingBlock } from '@/components/ui';
import { call, SENDER_EMAIL } from './api';

/** Public pages behind the links in emails. No sign-in: the token in the link is the proof. */
function TokenPage({ fn, okTitle, okText, badTitle }: { fn: 'email_confirm' | 'email_unsubscribe'; okTitle: string; okText: React.ReactNode; badTitle: string }) {
  const [params] = useSearchParams();
  const token = params.get('t') ?? '';
  const [state, setState] = useState<'idle' | 'busy' | 'ok' | 'bad'>(fn === 'email_confirm' ? 'busy' : 'idle');
  const ran = useRef(false);
  const run = async () => {
    setState('busy');
    try { const r = await call<{ ok: boolean }>(fn, { p_token: token }); setState(r.ok ? 'ok' : 'bad'); } catch { setState('bad'); }
  };
  // Confirming runs on open; unsubscribing waits for a tap, so mail scanners that open links can't unsubscribe anyone.
  useEffect(() => { if (fn === 'email_confirm' && !ran.current) { ran.current = true; void run(); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="mx-auto max-w-lg px-4 py-16">
      {state === 'busy' ? <LoadingBlock /> : state === 'ok' ? (
        <EmptyState icon={<CheckCircle2 className="h-7 w-7" />} title={okTitle} description={okText} action={<ButtonLink to="/learn">Go to ProfJero Edu</ButtonLink>} />
      ) : state === 'bad' ? (
        <EmptyState icon={<MailX className="h-7 w-7" />} title={badTitle} description="The link may be old or already used. You can change challenge emails any time in Settings › Notifications." action={<ButtonLink to="/settings?tab=notifications">Settings</ButtonLink>} />
      ) : (
        <EmptyState icon={<MailX className="h-7 w-7" />} title="Stop challenge emails?" description="You will still see your daily challenge in the app."
          action={<Button onClick={() => void run()} data-testid="unsubscribe">Stop emails</Button>} />
      )}
    </div>
  );
}

export function EmailConfirm() {
  return <TokenPage fn="email_confirm" okTitle="Challenge emails are on" badTitle="This link didn’t work" okText={<>
    You’ll get one email on days your class has a daily challenge. Every email has a link to stop them.
    <span className="mt-3 block rounded-lg bg-brand-50 p-3 text-left text-ink-800 dark:bg-brand-950/40 dark:text-ink-100" data-testid="add-contact">
      Add <strong className="break-all">{SENDER_EMAIL}</strong> to your contacts. If our email lands in Spam, tap ‘Not spam’.
    </span>
  </>} />;
}
export function EmailUnsubscribe() {
  return <TokenPage fn="email_unsubscribe" okTitle="You won’t get challenge emails any more" okText="Your daily challenge still shows on Home. You can turn emails back on in Settings." badTitle="This link didn’t work" />;
}
