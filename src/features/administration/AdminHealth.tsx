import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Apple, Bug, CheckCircle2, Laptop, MonitorSmartphone, RefreshCw, Smartphone, Trash2 } from 'lucide-react';
import { Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, LoadingBlock, PageHeader, Select, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { fmtDateTime, fromNow } from '@/lib/dates';
import { cn, errorMessage } from '@/lib/utils';

type Health = {
  total: number; devices: number; boot_failures: number;
  top: { message: string; count: number; devices: number; last_seen: string; url: string | null; stack: string | null; source: string; os: Record<string, number> | null }[];
  platforms: { os: string; version: string; errors: number; devices: number }[];
  daily: { day: string; count: number }[];
};

/** Platform console → Health: the most common errors from learners' phones and which phones they come from. */
export function AdminHealth() {
  const qc = useQueryClient();
  const toast = useToast();
  const [days, setDays] = useState(14);
  const [open, setOpen] = useState<number | null>(null);
  const [clear, setClear] = useState(false);
  const q = useQuery({ queryKey: ['client-health', days], staleTime: 60_000, queryFn: async () => unwrap(await supabase.rpc('client_health', { p_days: days })) as unknown as Health });
  const wipe = useMutation({
    mutationFn: async () => unwrap(await supabase.from('client_errors').delete().gt('id', 0)),
    onSuccess: () => { setClear(false); void qc.invalidateQueries({ queryKey: ['client-health'] }); toast.success('Reports cleared'); },
    onError: (e) => toast.error('Could not clear', errorMessage(e)),
  });
  const h = q.data;
  const maxDay = Math.max(1, ...(h?.daily ?? []).map((d) => d.count));
  const icon = (os: string) => (os === 'iOS' || os === 'macOS' ? <Apple className="h-4 w-4" /> : os === 'Android' ? <Smartphone className="h-4 w-4" /> : <Laptop className="h-4 w-4" />);
  return (
    <div className="space-y-5">
      <PageHeader title="Health" description="Crashes and loading problems reported by learners’ phones and computers. Use it each week with the monitoring checklist: look for new iPhone or Android problems first."
        actions={<div className="flex gap-2">
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period" className="w-36"><option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option><option value={14}>Last 14 days</option></Select>
          <Button variant="secondary" leftIcon={<RefreshCw className="h-4 w-4" />} loading={q.isFetching} onClick={() => void q.refetch()}>Refresh</Button>
        </div>} />
      {q.isLoading ? <LoadingBlock /> : !h ? null : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Error reports" value={h.total} />
            <Stat label="Devices affected" value={h.devices} />
            <Stat label="Couldn’t start (white screen)" value={h.boot_failures} tone={h.boot_failures ? 'bad' : undefined} />
            <Card><CardBody>
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">Per day</p>
              <div className="mt-2 flex h-12 items-end gap-0.5" aria-label="Errors per day">{h.daily.map((d) => <span key={d.day} title={`${d.day}: ${d.count}`} className="flex-1 rounded-t bg-red-400" style={{ height: `${Math.max(6, (d.count / maxDay) * 100)}%` }} />)}{!h.daily.length && <span className="text-sm text-ink-400">No errors</span>}</div>
            </CardBody></Card>
          </div>

          <Card>
            <CardHeader title={<span className="inline-flex items-center gap-2"><MonitorSmartphone className="h-5 w-5 text-brand-600" />Phones and computers with errors</span>} description="iOS and Android versions, so you can see if one kind of phone is struggling." />
            <CardBody className="p-0">
              {h.platforms.length ? (
                <table className="w-full text-sm">
                  <thead className="bg-ink-50 text-left text-xs uppercase text-ink-500"><tr><th className="px-4 py-2">System</th><th className="px-4 py-2">Version</th><th className="px-4 py-2 text-right">Errors</th><th className="px-4 py-2 text-right">Devices</th></tr></thead>
                  <tbody>{h.platforms.map((p) => (
                    <tr key={`${p.os}-${p.version}`} className="border-t border-ink-100">
                      <td className="px-4 py-2"><span className="inline-flex items-center gap-2 font-semibold">{icon(p.os)}{p.os}</span></td>
                      <td className="px-4 py-2">{p.os === 'iOS' || p.os === 'Android' ? `${p.os} ${p.version}` : '—'}{p.os === 'iOS' && Number(p.version) < 16 && <Badge tone="amber" className="ml-2">older iPhone</Badge>}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{p.errors}</td><td className="px-4 py-2 text-right tabular-nums">{p.devices}</td>
                    </tr>
                  ))}</tbody>
                </table>
              ) : <p className="p-4 text-sm text-ink-500">No reports in this period.</p>}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title={<span className="inline-flex items-center gap-2"><Bug className="h-5 w-5 text-red-600" />Top 20 errors</span>}
              action={h.total > 0 ? <Button size="sm" variant="ghost" leftIcon={<Trash2 className="h-4 w-4" />} onClick={() => setClear(true)}>Clear all</Button> : undefined} />
            <CardBody>
              {h.top.length ? (
                <ol className="space-y-2">{h.top.map((e, i) => (
                  <li key={i} className="rounded-xl border border-ink-100">
                    <button className="flex w-full items-start gap-3 p-3 text-left" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                      <span className="grid h-7 min-w-7 place-items-center rounded-lg bg-red-50 px-1.5 text-xs font-bold text-red-700">{e.count}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block break-words font-mono text-sm text-ink-900">{e.message}</span>
                        <span className="mt-1 flex flex-wrap gap-1.5 text-xs text-ink-500">
                          {e.source === 'boot' && <Badge tone="red">White screen</Badge>}
                          <span>{e.devices} device{e.devices === 1 ? '' : 's'} · last {fromNow(e.last_seen)}</span>
                          {e.os && Object.entries(e.os).map(([k, n]) => <Badge key={k}>{k}: {n}</Badge>)}
                        </span>
                      </span>
                    </button>
                    {open === i && <div className="border-t border-ink-100 bg-ink-50/60 p-3 text-xs">
                      <p><b>Page:</b> {e.url ?? '—'} · <b>Last seen:</b> {fmtDateTime(e.last_seen)}</p>
                      {e.stack && <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-ink-950 p-2 text-[0.7rem] text-ink-100" data-no-contrast>{e.stack}</pre>}
                    </div>}
                  </li>
                ))}</ol>
              ) : <EmptyState icon={<CheckCircle2 className="h-7 w-7 text-growth-600" />} title="No errors reported" description="Phones report crashes here automatically (limited per device in Usage limits)." />}
            </CardBody>
          </Card>
        </>
      )}
      <ConfirmDialog open={clear} onOpenChange={setClear} title="Clear all error reports?" tone="danger" confirmLabel="Clear" loading={wipe.isPending} onConfirm={() => wipe.mutate()}
        description="Reports are deleted automatically after 14 days anyway. Clear them after fixing a problem to see whether it comes back." />
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'bad' }) {
  return <div className="card p-4"><p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</p><p className={cn('mt-1 text-2xl font-extrabold tabular-nums', tone === 'bad' && 'text-red-600')}>{value.toLocaleString()}</p></div>;
}
