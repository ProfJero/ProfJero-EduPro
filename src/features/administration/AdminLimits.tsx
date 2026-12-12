import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Coins, PauseCircle, PlayCircle, RotateCcw, ShieldCheck } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, ConfirmDialog, Input, LoadingBlock, PageHeader, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { cn, errorMessage } from '@/lib/utils';
import { EmailAdmin } from '@/features/challenges/EmailAdmin';
import { LIMIT_FEATURES, type LimitFeature } from './limitsRegistry';
import { FEATURES, type FeatureName } from '@/lib/features';
import { BUILT_IN, IntegrityFields, type IntegritySettings } from '@/features/assessments/integrity';

type Values = Record<string, number | boolean>;
type Usage = { day: string; metrics: Record<string, { today: number; week: number; users_today: number; at_limit: number }>; ai: { today: number; week: number; tokens_week: number; users_today: number }; notifications_today: number };
const PAID = ['ai', 'uploads', 'code_runner', 'email'];

/** Owner console: switch costly features on/off and edit their limits. Enforced on the server. */
/** The usage summary leaves a number empty (null) when nothing happened today; show those as 0 rather than crash. */
type Metric = { today: number; week: number; users_today: number; at_limit: number };
function metric(m: Partial<Record<keyof Metric, number | null>> | undefined): Metric | undefined {
  if (!m) return undefined;
  return { today: Number(m.today ?? 0), week: Number(m.week ?? 0), users_today: Number(m.users_today ?? 0), at_limit: Number(m.at_limit ?? 0) };
}

export function AdminLimits() {
  const qc = useQueryClient();
  const toast = useToast();
  const [pauseAll, setPauseAll] = useState(false);
  const rows = useQuery({
    queryKey: ['admin-limits'],
    queryFn: async () => Object.fromEntries(unwrap(await supabase.from('platform_settings').select('key, value').like('key', 'limits.%')).map((r) => [r.key.slice(7), (r.value ?? {}) as Values])) as Record<string, Values>,
  });
  const usage = useQuery({ queryKey: ['usage-overview'], queryFn: async () => unwrap(await supabase.rpc('usage_overview')) as unknown as Usage, staleTime: 60_000 });
  const save = useMutation({
    mutationFn: async (v: { id: string; value: Values }) => unwrap(await supabase.from('platform_settings').upsert({ key: `limits.${v.id}`, value: v.value as never, is_public: true, description: 'Usage limits & switch' })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin-limits'] }); void qc.invalidateQueries({ queryKey: ['public-settings'] }); void qc.invalidateQueries({ queryKey: ['my-context'] }); },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  if (rows.isLoading) return <LoadingBlock />;
  const current = (f: LimitFeature): Values => ({ ...f.defaults, ...(rows.data?.[f.id] ?? {}) });
  const pausedCount = PAID.filter((id) => current(LIMIT_FEATURES.find((f) => f.id === id)!).enabled === false).length;
  return (
    <div className="space-y-5">
      <PageHeader title="Usage limits & switches" description="Everything that can cost money or use up the free plans if misused. Switch a feature off at any time, or change its limits. Changes apply within a minute and are enforced on the server, so they cannot be bypassed from a phone."
        actions={<Button variant={pausedCount === PAID.length ? 'secondary' : 'danger'} leftIcon={pausedCount === PAID.length ? <PlayCircle className="h-4 w-4" /> : <PauseCircle className="h-4 w-4" />} onClick={() => setPauseAll(true)}>
          {pausedCount === PAID.length ? 'Resume paid features' : 'Pause all paid features'}</Button>} />
      {usage.data && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="AI requests today" value={usage.data.ai?.today ?? 0} sub={`${usage.data.ai?.users_today ?? 0} people · ${(usage.data.ai?.week ?? 0).toLocaleString()} this week`} />
          <Stat label="Uploads today" value={usage.data.metrics?.uploads?.today ?? 0} sub={`${usage.data.metrics?.uploads?.week ?? 0} this week`} />
          <Stat label="Chat messages today" value={usage.data.metrics?.messages?.today ?? 0} sub={`${usage.data.metrics?.messages?.users_today ?? 0} people`} />
          <Stat label="Notifications today" value={usage.data.notifications_today ?? 0} sub={`${usage.data.metrics?.push?.today ?? 0} sent to phones`} />
        </div>
      )}
      <NewFeatures />
      <IntegrityDefaults />
      <EmailAdmin />
      <h2 className="pt-2 text-lg font-extrabold">Costly features</h2>
      <div className="grid gap-4 xl:grid-cols-2">
        {LIMIT_FEATURES.map((f) => <FeatureCard key={f.id} f={f} value={current(f)} usage={metric(f.usageMetric === 'ai' ? (usage.data?.ai ? { ...usage.data.ai, at_limit: 0 } : undefined) : usage.data?.metrics?.[f.usageMetric ?? ''])}
          saving={save.isPending && save.variables?.id === f.id} onSave={(value) => save.mutate({ id: f.id, value }, { onSuccess: () => toast.success(`${f.name} saved`) })} />)}
      </div>
      <Alert tone="info" title="How limits work">Daily limits reset at midnight Ghana time. Teachers and moderators are never blocked from chatting. The AI per-learner limit can only lower — never raise — what a learner’s plan includes (Plans, prices & subscriptions).</Alert>
      <ConfirmDialog open={pauseAll} onOpenChange={setPauseAll} tone={pausedCount === PAID.length ? 'primary' : 'danger'}
        title={pausedCount === PAID.length ? 'Resume paid features?' : 'Pause all paid features?'}
        description={pausedCount === PAID.length ? 'AI, file uploads and the server code runner switch back on with their current limits. Email stays as it is set.' : 'AI, file uploads, the server code runner and email switch off immediately for everyone. Learning, classes and in-app notifications keep working.'}
        confirmLabel={pausedCount === PAID.length ? 'Resume' : 'Pause now'} loading={save.isPending}
        onConfirm={async () => {
          const resume = pausedCount === PAID.length;
          for (const id of resume ? ['ai', 'uploads', 'code_runner'] : PAID) {
            const f = LIMIT_FEATURES.find((x) => x.id === id)!;
            await save.mutateAsync({ id, value: { ...(rows.data?.[id] ?? {}), enabled: resume } }).catch(() => undefined);
            void f;
          }
          setPauseAll(false);
          toast.success(resume ? 'Paid features resumed' : 'Paid features paused');
        }} />
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: number; sub: string }) {
  return <div className="card p-4"><p className="text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</p><p className="mt-1 text-2xl font-extrabold tabular-nums">{value.toLocaleString()}</p><p className="text-xs text-ink-500">{sub}</p></div>;
}

function FeatureCard({ f, value, usage, saving, onSave }: { f: LimitFeature; value: Values; usage?: { today: number; week: number; users_today: number; at_limit: number }; saving: boolean; onSave: (v: Values) => void }) {
  const [draft, setDraft] = useState<Values>(value);
  useEffect(() => setDraft(value), [JSON.stringify(value)]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = draft.enabled !== false;
  const dirty = JSON.stringify(draft) !== JSON.stringify(value);
  const invalid = useMemo(() => f.fields.find((fl) => { const n = Number(draft[fl.key]); return !Number.isFinite(n) || n < fl.min || n > fl.max; }), [draft, f.fields]);
  const isDefault = JSON.stringify({ ...f.defaults }) === JSON.stringify(value);
  return (
    <Card className={cn(!on && 'border-dashed opacity-90')}>
      <CardBody className="space-y-4">
        <div className="flex items-start gap-3">
          <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-xl', on ? 'bg-growth-50 text-growth-700' : 'bg-ink-100 text-ink-500')}>{on ? <ShieldCheck className="h-5 w-5" /> : <PauseCircle className="h-5 w-5" />}</span>
          <div className="min-w-0 flex-1">
            <p className="font-bold">{f.name}</p>
            <p className="mt-0.5 flex items-center gap-1 text-xs text-ink-500"><Coins className="h-3.5 w-3.5" />{f.costs}</p>
          </div>
          <label className="relative inline-flex cursor-pointer items-center" aria-label={`${f.name} on or off`}>
            <input type="checkbox" className="peer sr-only" checked={on} onChange={(e) => { const next = { ...draft, enabled: e.target.checked }; setDraft(next); onSave(next); }} data-testid={`switch-${f.id}`} />
            <span className="h-7 w-12 rounded-full bg-ink-300 transition peer-checked:bg-growth-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-300" />
            <span className="absolute left-1 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
          </label>
        </div>
        <p className="text-sm text-ink-600">{f.why}</p>
        {!on && <p className="flex items-center gap-1.5 rounded-xl bg-sun-50 px-3 py-2 text-sm text-ink-700"><AlertTriangle className="h-4 w-4 text-sun-700" />Off: {f.offNote}</p>}
        {f.needsSetup && <Badge tone="amber">{f.needsSetup}</Badge>}
        {f.fields.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            {f.fields.map((fl) => {
              const n = Number(draft[fl.key]);
              const bad = !Number.isFinite(n) || n < fl.min || n > fl.max;
              return (
                <label key={fl.key} className="block text-sm">
                  <span className="font-semibold text-ink-800">{fl.label}</span>
                  <span className="mt-1 flex items-center gap-2">
                    <Input type="number" inputMode="numeric" min={fl.min} max={fl.max} step={fl.step ?? 1} value={String(draft[fl.key] ?? '')} disabled={!on}
                      onChange={(e) => setDraft({ ...draft, [fl.key]: e.target.value === '' ? ('' as unknown as number) : Number(e.target.value) })}
                      className={cn('h-10 w-32', bad && 'border-red-400')} aria-label={fl.label} />
                    <span className="text-xs text-ink-500">{fl.unit}</span>
                  </span>
                  {fl.hint && <span className="mt-1 block text-xs text-ink-500">{fl.hint}</span>}
                  {bad && <span className="mt-1 block text-xs font-semibold text-red-600">Use a number from {fl.min.toLocaleString()} to {fl.max.toLocaleString()}.</span>}
                </label>
              );
            })}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t border-ink-100 pt-3">
          {usage ? <span className="flex-1 text-xs text-ink-500">Today: <b className="text-ink-800">{usage.today.toLocaleString()}</b> by {usage.users_today} {usage.users_today === 1 ? 'person' : 'people'}{usage.at_limit ? ` · ${usage.at_limit} reached the limit` : ''} · 7 days: {usage.week.toLocaleString()}</span> : <span className="flex-1" />}
          {!isDefault && <Button size="sm" variant="ghost" leftIcon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => { setDraft(f.defaults); onSave(f.defaults); }}>Defaults</Button>}
          {f.fields.length > 0 && <Button size="sm" disabled={!dirty || Boolean(invalid)} loading={saving} onClick={() => onSave(Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, typeof v === 'boolean' ? v : Number(v)])))}>Save</Button>}
        </div>
      </CardBody>
    </Card>
  );
}

/** Phase 1+ feature flags: off by default; switch on after reviewing on staging. */
function NewFeatures() {
  const qc = useQueryClient();
  const toast = useToast();
  const flags = useQuery({
    queryKey: ['feature-flags'],
    queryFn: async () => Object.fromEntries(unwrap(await supabase.from('platform_settings').select('key, value').like('key', 'features.%')).map((r) => [r.key.slice(9), r.value === true])) as Record<string, boolean>,
  });
  const save = useMutation({
    mutationFn: async (v: { name: string; on: boolean }) => unwrap(await supabase.from('platform_settings').upsert({ key: `features.${v.name}`, value: v.on as never, is_public: true, description: `Phase ${FEATURES[v.name as FeatureName].task} · ${FEATURES[v.name as FeatureName].name}` })),
    onMutate: (v) => { const prev = qc.getQueryData<Record<string, boolean>>(['feature-flags']); qc.setQueryData(['feature-flags'], { ...prev, [v.name]: v.on }); return { prev }; },
    onSuccess: (_d, v) => { void qc.invalidateQueries({ queryKey: ['feature-flags'] }); void qc.invalidateQueries({ queryKey: ['public-settings'] }); void qc.invalidateQueries({ queryKey: ['my-context'] }); toast.success(`${FEATURES[v.name as FeatureName].name} ${v.on ? 'switched on for everyone' : 'switched off'}`); },
    onError: (e, _v, ctx) => { qc.setQueryData(['feature-flags'], ctx?.prev); toast.error('Not saved', errorMessage(e)); },
  });
  return (
    <Card>
      <CardBody className="space-y-3">
        <div><h2 className="text-lg font-extrabold">New features</h2><p className="text-sm text-ink-600">New features stay hidden from learners and teachers until you switch them on here. Platform admins can preview them while they are off.</p></div>
        <ul className="divide-y divide-ink-100">{(Object.keys(FEATURES) as FeatureName[]).map((name) => {
          const f = FEATURES[name]; const on = flags.data?.[name] === true;
          return (
            <li key={name} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1"><p className="font-bold">{f.name} <Badge className="ml-1">Task {f.task}</Badge> {on ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}</p><p className="text-sm text-ink-600">{f.description}</p></div>
              <label className="relative inline-flex cursor-pointer items-center" aria-label={`${f.name} on or off`}>
                <input type="checkbox" className="peer sr-only" checked={on} disabled={flags.isLoading} onChange={(e) => save.mutate({ name, on: e.target.checked })} data-testid={`feature-${name}`} />
                <span className="h-7 w-12 rounded-full bg-ink-300 transition peer-checked:bg-growth-600 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-300" />
                <span className="absolute left-1 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
              </label>
            </li>
          );
        })}</ul>
      </CardBody>
    </Card>
  );
}

/** 1.8a: the integrity settings new and untouched assessments use; teachers can change them per assessment. */
function IntegrityDefaults() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['integrity-defaults'],
    queryFn: async () => ({ ...BUILT_IN, ...((unwrap(await supabase.from('platform_settings').select('value').eq('key', 'integrity.defaults').maybeSingle())?.value ?? {}) as Partial<IntegritySettings>) }),
  });
  const [v, setV] = useState<IntegritySettings | null>(null);
  useEffect(() => { if (q.data) setV(q.data); }, [q.data]);
  const save = useMutation({
    mutationFn: async (value: IntegritySettings) => {
      const { pool_size: _p, ...rest } = value;
      return unwrap(await supabase.from('platform_settings').upsert({ key: 'integrity.defaults', value: rest as never, is_public: true, description: 'Phase 1.8 · Default quiz integrity settings' }));
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['integrity-defaults'] }); void qc.invalidateQueries({ queryKey: ['public-settings'] }); void qc.invalidateQueries({ queryKey: ['my-context'] }); toast.success('Integrity defaults saved'); },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  if (!v) return null;
  return (
    <Card>
      <CardBody className="space-y-4" data-testid="integrity-defaults">
        <div><h2 className="text-lg font-extrabold">Quiz integrity defaults</h2>
          <p className="text-sm text-ink-600">Used by every assessment whose teacher hasn’t changed them. Applied only while “Quiz integrity” is switched on above. Question pools are set on each assessment.</p></div>
        <IntegrityFields admin value={v} onChange={setV} />
        <Button loading={save.isPending} onClick={() => save.mutate(v)}>Save defaults</Button>
      </CardBody>
    </Card>
  );
}
