/** Phase 1.8c · Live monitor (features.live_monitor). Teachers only.
 *  One request every 20 seconds (set by the admin), only while this tab is open and the page is visible;
 *  it pauses after 60 minutes without a tap ("Still watching?"). Students' phones send nothing new. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, CheckCircle2, Clock, PauseCircle, WifiOff } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, EmptyState, LoadingBlock } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { cn, errorMessage } from '@/lib/utils';
import { useFeature } from '@/lib/features';
import { GrantDialog, type Learner } from './ExtraAttempts';
import { offlineLabel } from './integrity';

type Row = {
  user_id: string; name: string; attempt_id: string | null; attempt_no: number | null; status: string; auto_reason: string | null;
  one_at_a_time: boolean; current: number | null; answered: number; total: number | null; flags: number; leaves: number | null; leave_limit: number | null;
  offline_seconds: number; started_at: string | null; submitted_at: string | null; last_contact: string | null; deadline_at: string | null;
};
type Reply = { server_now: string; interval_seconds: number; pause_minutes: number; rows: Row[] } | { too_soon: true; retry_in: number; interval_seconds: number };

/** No save from the phone for this long while answering = "No contact". Phones save on every page change,
 *  every few answers and when the app is switched, so a few minutes of silence is worth showing. */
const QUIET_MS = 3 * 60_000;

export function LiveMonitor({ assessment }: { assessment: { id: string; title: string; closes_at: string | null; duration_minutes: number | null } }) {
  const extra = useFeature('extra_attempts');
  const [data, setData] = useState<{ rows: Row[]; serverNow: number; at: number; interval: number; pauseMin: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.visibilityState !== 'visible');
  const [now, setNow] = useState(Date.now());
  const [grantFor, setGrantFor] = useState<Learner[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTouch = useRef(Date.now());
  const lastFetch = useRef(0);
  const interval = useRef(20);
  const pauseMin = useRef(60);
  const pausedRef = useRef(false);
  const alive = useRef(true);

  const schedule = useCallback((ms: number, fn: () => void) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(fn, ms);
  }, []);

  const tick = useCallback(async () => {
    if (!alive.current || pausedRef.current || document.visibilityState !== 'visible') return;
    if (Date.now() - lastTouch.current > pauseMin.current * 60_000) { pausedRef.current = true; setPaused(true); return; }
    lastFetch.current = Date.now();
    const { data: r, error: e } = await supabase.rpc('live_monitor', { p_assessment: assessment.id });
    if (!alive.current) return;
    if (e) { setError(errorMessage(e)); schedule(interval.current * 1000, () => void tick()); return; }
    const reply = r as unknown as Reply;
    interval.current = Math.max(15, reply.interval_seconds ?? 20);
    if ('too_soon' in reply) { schedule(Math.max(1, reply.retry_in) * 1000, () => void tick()); return; }
    pauseMin.current = reply.pause_minutes ?? 60;
    setError(null);
    setData({ rows: reply.rows, serverNow: new Date(reply.server_now).getTime(), at: Date.now(), interval: interval.current, pauseMin: pauseMin.current });
    schedule(interval.current * 1000, () => void tick());
  }, [assessment.id, schedule]);

  useEffect(() => {
    alive.current = true;
    void tick();
    const touch = () => { lastTouch.current = Date.now(); };
    const onVis = () => {
      const visible = document.visibilityState === 'visible';
      setHidden(!visible);
      if (!visible) { if (timer.current) clearTimeout(timer.current); return; }
      // Back on the page: catch up straight away if the last update is older than the interval.
      schedule(Math.max(0, interval.current * 1000 - (Date.now() - lastFetch.current)), () => void tick());
    };
    const clock = setInterval(() => { if (document.visibilityState === 'visible') setNow(Date.now()); }, 1000);
    document.addEventListener('visibilitychange', onVis);
    for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) window.addEventListener(ev, touch, { passive: true });
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      clearInterval(clock);
      document.removeEventListener('visibilitychange', onVis);
      for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) window.removeEventListener(ev, touch);
    };
  }, [tick, schedule]);

  const resume = () => { lastTouch.current = Date.now(); pausedRef.current = false; setPaused(false); void tick(); };

  if (!data && !error) return <LoadingBlock />;
  const serverNow = data ? data.serverNow + (now - data.at) : now;
  const rows = data?.rows ?? [];
  const quiet = (r: Row) => r.status === 'in_progress' && r.last_contact != null && serverNow - new Date(r.last_contact).getTime() > QUIET_MS;
  const over = (r: Row) => r.leave_limit != null && (r.leaves ?? 0) > r.leave_limit;
  const done = (r: Row) => r.status !== 'in_progress' && r.status !== 'not_started';
  const totals = {
    answering: rows.filter((r) => r.status === 'in_progress' && !quiet(r)).length,
    quiet: rows.filter(quiet).length,
    submitted: rows.filter(done).length,
    notStarted: rows.filter((r) => r.status === 'not_started').length,
    over: rows.filter(over).length,
  };
  const ago = data ? Math.round((now - data.at) / 1000) : null;
  const mins = (ms: number) => Math.max(1, Math.round(ms / 60_000));
  const left = (r: Row) => {
    if (r.status !== 'in_progress' || !r.deadline_at) return null;
    const s = Math.max(0, Math.floor((new Date(r.deadline_at).getTime() - serverNow) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const learner = (r: Row): Learner => ({ user_id: r.user_id, learner_name: r.name,
    attempts: r.attempt_id ? [{ attempt_id: r.attempt_id, attempt_no: r.attempt_no ?? 1, status: r.status, not_counted: false, percentage: null }] : [] });

  return (
    <div className="space-y-4" data-testid="live-monitor">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {paused ? <Badge tone="amber" icon={<PauseCircle className="h-3 w-3" />}>Paused</Badge>
          : hidden ? <Badge icon={<PauseCircle className="h-3 w-3" />}>Paused while this page is hidden</Badge>
          : <Badge tone="green" icon={<Activity className="h-3 w-3" />}>Live · updates every {data?.interval ?? 20} s</Badge>}
        {ago != null && <span className="text-xs text-ink-500" aria-live="off">Updated {ago < 5 ? 'just now' : `${ago} s ago`}</span>}
      </div>
      {paused && (
        <Alert tone="info" title="Still watching?">
          <span>The live view paused after {data?.pauseMin ?? 60} minutes without a tap, to save data.</span>
          <div className="mt-2"><Button size="sm" onClick={resume} data-testid="still-watching">Yes, keep watching</Button></div>
        </Alert>
      )}
      {error && <Alert tone="warning" title="Could not update">{error}</Alert>}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" data-testid="live-totals">
        {[
          ['Answering', totals.answering, 'text-brand-700'], ['No contact', totals.quiet, 'text-sun-700'], ['Submitted', totals.submitted, 'text-growth-700'],
          ['Not started', totals.notStarted, 'text-ink-600'], ['Over the flag limit', totals.over, 'text-red-700'],
        ].map(([label, n, tone]) => (
          <div key={label as string} className="card p-3"><p className={cn('text-2xl font-extrabold', tone as string)}>{n as number}</p><p className="text-xs font-medium text-ink-600">{label as string}</p></div>
        ))}
      </div>

      {!rows.length ? <EmptyState title="No students yet" description="Students in this class appear here when the quiz is open." /> : (
        <Card><CardBody className="p-0">
          <ul className="divide-y divide-ink-100" data-testid="live-rows">
            {rows.map((r) => {
              const tl = left(r);
              return (
                <li key={r.user_id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3" data-testid="live-row">
                  <div className="min-w-[10rem] flex-1">
                    {r.attempt_id ? <Link to={`/teach/attempts/${r.attempt_id}`} className="font-semibold text-ink-900 hover:text-brand-700">{r.name}</Link> : <span className="font-semibold text-ink-900">{r.name}</span>}
                    <p className="text-xs text-ink-500">
                      {r.status === 'not_started' ? '—'
                        : r.one_at_a_time ? (r.total != null && (r.current ?? 0) >= r.total ? `All ${r.total} answered` : `Question ${(r.current ?? 0) + 1} of ${r.total}`)
                        : `${r.answered} of ${r.total} answered`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {r.status === 'not_started' ? <Badge>Not started</Badge>
                      : done(r) ? <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" />}>{r.auto_reason === 'leave_limit' ? 'Submitted automatically' : 'Submitted'}</Badge>
                      : quiet(r) ? <Badge tone="amber" icon={<WifiOff className="h-3 w-3" />}>No contact for {mins(serverNow - new Date(r.last_contact!).getTime())} min (offline or phone closed)</Badge>
                      : <Badge tone="brand" icon={<Activity className="h-3 w-3" />}>Answering</Badge>}
                    {r.flags > 0 && <Badge tone={over(r) ? 'red' : 'amber'} icon={over(r) ? <AlertTriangle className="h-3 w-3" /> : undefined}>{r.flags} flag{r.flags === 1 ? '' : 's'}{over(r) ? ' · over the limit' : ''}</Badge>}
                    {r.offline_seconds > 0 && <Badge tone="brand">{offlineLabel(r.offline_seconds)}</Badge>}
                    {tl && <Badge icon={<Clock className="h-3 w-3" />}>{tl} left</Badge>}
                  </div>
                  {extra.visible && r.status !== 'not_started' && (
                    <button type="button" className="text-xs font-semibold text-brand-700" onClick={() => setGrantFor([learner(r)])}>Give extra time</button>
                  )}
                </li>
              );
            })}
          </ul>
        </CardBody></Card>
      )}
      <p className="text-xs text-ink-500">A website can’t tell whether a phone is offline or closed; it only knows when the phone last reached the server. Anything that happened offline appears once the phone reconnects. No answers are shown here.</p>
      {grantFor && <GrantDialog open onOpenChange={(o) => !o && setGrantFor(null)} assessment={assessment} learners={grantFor} onDone={() => { setGrantFor(null); void tick(); }} />}
    </div>
  );
}
