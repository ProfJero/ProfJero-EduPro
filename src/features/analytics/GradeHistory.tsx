import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Eye, History } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, EmptyState, ErrorState, LoadingBlock, PageHeader } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { fmtDate } from '@/lib/dates';
import { cn } from '@/lib/utils';
import { useFeature } from '@/lib/features';
import { PenaltyNote, penaltyText, type PenaltyNoteItem } from '@/features/assessments/penalties';

const PAGE = 20;
type Row = { row_key: string; kind: string; item_id: string; title: string; group_id: string | null; group_name: string | null; score: number | null; max_score: number | null; pct: number | null; absent: boolean; class_average: number | null; graded_at: string; link: string; attempts: { no: number; pct: number | null; at: string | null; not_counted: boolean; penalties?: PenaltyNoteItem[] | null }[] | null;
  /** 1.8d: penalties in force on the attempt shown as this row's score. */
  penalty?: PenaltyNoteItem[] | null };

// Validated categorical palette (light / dark), assigned in fixed order by course name — never cycled.
const SERIES = [
  { line: 'stroke-[#257de0] dark:stroke-[#338ced]', dot: 'fill-[#257de0] dark:fill-[#338ced]', key: 'bg-[#257de0] dark:bg-[#338ced]' },
  { line: 'stroke-[#f47230] dark:stroke-[#e76624]', dot: 'fill-[#f47230] dark:fill-[#e76624]', key: 'bg-[#f47230] dark:bg-[#e76624]' },
  { line: 'stroke-[#00b894] dark:stroke-[#00a888]', dot: 'fill-[#00b894] dark:fill-[#00a888]', key: 'bg-[#00b894] dark:bg-[#00a888]' },
  { line: 'stroke-[#f2a600] dark:stroke-[#d28e05]', dot: 'fill-[#f2a600] dark:fill-[#d28e05]', key: 'bg-[#f2a600] dark:bg-[#d28e05]' },
  { line: 'stroke-[#ee7fac] dark:stroke-[#e24d8b]', dot: 'fill-[#ee7fac] dark:fill-[#e24d8b]', key: 'bg-[#ee7fac] dark:bg-[#e24d8b]' },
  { line: 'stroke-[#008a17] dark:stroke-[#0aac23]', dot: 'fill-[#008a17] dark:fill-[#0aac23]', key: 'bg-[#008a17] dark:bg-[#0aac23]' },
  { line: 'stroke-[#6a4ce2] dark:stroke-[#9887ef]', dot: 'fill-[#6a4ce2] dark:fill-[#9887ef]', key: 'bg-[#6a4ce2] dark:bg-[#9887ef]' },
  { line: 'stroke-[#ec4647] dark:stroke-[#eb6263]', dot: 'fill-[#ec4647] dark:fill-[#eb6263]', key: 'bg-[#ec4647] dark:bg-[#eb6263]' },
];
const OTHER = { line: 'stroke-ink-400', dot: 'fill-ink-400', key: 'bg-ink-400' };
const KIND: Record<string, string> = { assessment: 'Quiz / test', assignment: 'Assignment', score: 'Score sheet' };
const groupOf = (r: Row) => r.group_id ?? 'other';
const pctTone = (p: number) => (p >= 70 ? 'text-growth-600' : p >= 50 ? 'text-sun-500' : 'text-red-600');

/** 1.1 Grade history: every released result, newest first, 20 at a time, with a chart per course. */
export function GradeHistory() {
  const flag = useFeature('grade_history');
  const [only, setOnly] = useState<string | null>(null);
  const q = useInfiniteQuery({
    queryKey: ['grade-history'], enabled: flag.visible, staleTime: 5 * 60_000,
    initialPageParam: null as null | { at: string; key: string },
    queryFn: async ({ pageParam }) => unwrap(await supabase.rpc('my_grade_history', { p_limit: PAGE, ...(pageParam ? { p_before: pageParam.at, p_before_key: pageParam.key } : {}) })) as Row[],
    getNextPageParam: (last) => (last.length === PAGE ? { at: last[last.length - 1].graded_at, key: last[last.length - 1].row_key } : undefined),
  });
  const rows = useMemo(() => q.data?.pages.flat() ?? [], [q.data]);
  // Colour follows the course: fixed slot by name, so filtering never repaints the others.
  const groups = useMemo(() => {
    const names = new Map<string, string>();
    rows.forEach((r) => names.set(groupOf(r), r.group_name ?? 'Other'));
    return [...names.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name], i) => ({ id, name, color: SERIES[i] ?? OTHER }));
  }, [rows]);
  const shown = only ? rows.filter((r) => groupOf(r) === only) : rows;

  if (flag.loading) return <LoadingBlock />;
  if (!flag.visible) return <EmptyState icon={<History className="h-7 w-7" />} title="Grade history — coming soon" description="Soon you'll see all your results over time here." action={<Link className="font-semibold text-brand-700" to="/learn/grades">Back to My grades</Link>} />;
  return (
    <div className="space-y-5">
      <PageHeader title="Grade history" description="Every released result, newest first, and how your percentage has changed over time." back={{ to: '/learn/grades', label: 'My grades' }} />
      {flag.preview && <Alert tone="warning" title="Preview — hidden from learners"><span className="inline-flex items-center gap-1.5"><Eye className="h-4 w-4" />Only platform admins can see this until “Grade history” is switched on in Usage limits & switches → New features.</span></Alert>}
      {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !rows.length ? (
        <EmptyState icon={<History className="h-8 w-8" />} title="No results yet" description="When your teachers release your marks, they appear here." />
      ) : (
        <>
          {groups.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Show a course">
              <FilterChip active={!only} onClick={() => setOnly(null)}>All courses</FilterChip>
              {groups.map((g) => <FilterChip key={g.id} active={only === g.id} onClick={() => setOnly(only === g.id ? null : g.id)}><span className={cn('h-2.5 w-2.5 rounded-full', g.color.key)} aria-hidden />{g.name}</FilterChip>)}
            </div>
          )}
          <Card><CardBody>
            <h2 className="text-base font-bold text-ink-900">Percentage over time</h2>
            <p className="mb-3 text-sm text-ink-500">Each line is one course or class. Hover or tap a point for details.</p>
            <Chart rows={shown} groups={groups} />
          </CardBody></Card>
          <Card><CardBody className="p-0">
            <ul className="divide-y divide-ink-100" data-testid="history-list">
              {shown.map((r) => <HistoryRow key={r.row_key} r={r} color={groups.find((g) => g.id === groupOf(r))?.color.key} />)}
            </ul>
          </CardBody></Card>
          {q.hasNextPage && <div className="text-center"><Button variant="outline" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Show 20 more</Button></div>}
          <p className="text-xs text-ink-500">Class averages appear only when at least 5 learners have a mark, so nobody's score can be worked out. Quizzes taken more than once show your best attempt; tap “2 attempts” to see each one.</p>
        </>
      )}
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-pressed={active} onClick={onClick} className={cn('inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-semibold transition', active ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-ink-200 bg-surface text-ink-700 hover:border-brand-300')}>{children}</button>;
}

function HistoryRow({ r, color }: { r: Row; color?: string }) {
  const pct = r.pct == null ? null : Math.round(Number(r.pct));
  const tries = r.attempts ?? [];
  const counted = tries.filter((t) => !t.not_counted && t.pct != null);
  const bestNo = counted.length ? counted.reduce((b, t) => (Number(t.pct) > Number(b.pct) ? t : b)).no : null;
  return (
    <li>{tries.length > 1 ? (
      <>
        <RowLink r={r} pct={pct} color={color} />
        <details className="group px-4 pb-3 pl-9" data-testid="attempts-note">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-full bg-ink-50 px-2.5 py-0.5 text-xs font-semibold text-ink-700 hover:bg-ink-100 [&::-webkit-details-marker]:hidden">
            {tries.length} attempts<span aria-hidden className="transition group-open:rotate-180">▾</span>
          </summary>
          <ul className="mt-2 space-y-1 text-xs text-ink-600">
            {tries.map((t) => (
              <li key={t.no} className="flex flex-wrap items-center gap-x-2">
                <span className="font-semibold text-ink-800">Attempt {t.no}</span>
                <span className={cn('tabular-nums', t.not_counted && 'text-ink-400 line-through')}>{t.pct == null ? '—' : `${Math.round(Number(t.pct))}%`}</span>
                {t.at && <span>· {fmtDate(t.at)}</span>}
                {t.no === bestNo && <Badge tone="green">Best — counts</Badge>}
                {t.not_counted && <Badge tone="amber">Not counted</Badge>}
                {t.penalties?.map((p, k) => <Badge key={k} tone="red">{penaltyText(p)}</Badge>)}
              </li>
            ))}
          </ul>
        </details>
      </>
    ) : <RowLink r={r} pct={pct} color={color} />}
    <PenaltyNote penalties={r.penalty} className="px-4 pb-3 pl-9" /></li>
  );
}

function RowLink({ r, pct, color }: { r: Row; pct: number | null; color?: string }) {
  return (
    <Link to={r.link} className="flex items-center gap-3 px-4 py-3 hover:bg-ink-50">
      <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', color ?? 'bg-ink-300')} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold text-ink-900">{r.title}</span>
        <span className="block truncate text-xs text-ink-500">{fmtDate(r.graded_at)} · {r.group_name ?? 'Other'}<span className="hidden sm:inline"> · <Badge className="align-middle">{KIND[r.kind] ?? r.kind}</Badge></span></span>
      </span>
      <span className="text-right">
        {r.absent ? <span className="font-semibold text-ink-500">Absent</span> : <>
          <span className={cn('block font-extrabold tabular-nums', pct != null && pctTone(pct))}>{pct}%</span>
          <span className="block text-xs tabular-nums text-ink-500">{Number(r.score)}/{Number(r.max_score)}</span>
        </>}
        <span className="block text-xs tabular-nums text-ink-500">{r.class_average != null ? `Class avg ${Math.round(Number(r.class_average))}%` : 'Class avg —'}</span>
      </span>
    </Link>
  );
}

const H = 220, L = 40, R = 12, T = 12, B = 28;
/** Draw at the real width so labels stay 11px on phones and desktops alike. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    setW(el.clientWidth || 600);
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width) || 600));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  return [ref, Math.max(w, 240)] as const;
}
function Chart({ rows, groups }: { rows: Row[]; groups: { id: string; name: string; color: typeof OTHER }[] }) {
  const [hover, setHover] = useState<Row | null>(null);
  const [ref, W] = useWidth();
  const pts = rows.filter((r) => !r.absent && r.pct != null).map((r) => ({ r, t: new Date(r.graded_at).getTime(), p: Math.max(0, Math.min(100, Number(r.pct))) }));
  if (!pts.length) return <div ref={ref}><p className="py-6 text-center text-sm text-ink-500">No marks to plot yet.</p></div>;
  const t0 = Math.min(...pts.map((p) => p.t)), t1 = Math.max(...pts.map((p) => p.t));
  const x = (t: number) => (t1 === t0 ? (L + W - R) / 2 : L + ((t - t0) / (t1 - t0)) * (W - L - R));
  const y = (p: number) => T + (1 - p / 100) * (H - T - B);
  const lines = groups.map((g) => ({ g, ps: pts.filter((p) => groupOf(p.r) === g.id).sort((a, b) => a.t - b.t) })).filter((l) => l.ps.length);
  const h = hover && pts.find((p) => p.r.row_key === hover.row_key);
  return (
    <div ref={ref} className="relative" data-testid="history-chart">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block max-w-full" role="img" aria-label={`Line chart of your percentage over time for ${lines.length} course${lines.length === 1 ? '' : 's'}; the list below has every value.`} onPointerLeave={() => setHover(null)}>
        {[0, 50, 100].map((v) => (
          <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="stroke-ink-100" strokeWidth={1} />
            <text x={L - 8} y={y(v) + 4} textAnchor="end" className="fill-ink-500 text-[11px]">{v}%</text></g>
        ))}
        <text x={L} y={H - 8} className="fill-ink-500 text-[11px]">{fmtDate(new Date(t0), 'd MMM')}</text>
        {t1 !== t0 && <text x={W - R} y={H - 8} textAnchor="end" className="fill-ink-500 text-[11px]">{fmtDate(new Date(t1), 'd MMM')}</text>}
        {lines.map(({ g, ps }) => ps.length > 1 && (
          <polyline key={g.id} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={g.color.line} points={ps.map((p) => `${x(p.t)},${y(p.p)}`).join(' ')} />
        ))}
        {lines.flatMap(({ g, ps }) => ps.map((p) => (
          <g key={p.r.row_key}>
            <circle cx={x(p.t)} cy={y(p.p)} r={4} className={cn(g.color.dot, 'stroke-[var(--color-surface)]')} strokeWidth={2} />
            <circle cx={x(p.t)} cy={y(p.p)} r={12} fill="transparent" onPointerEnter={() => setHover(p.r)} onClick={() => setHover(p.r)}><title>{`${p.r.title}: ${Math.round(p.p)}%`}</title></circle>
          </g>
        )))}
        {h && <line x1={x(h.t)} x2={x(h.t)} y1={T} y2={H - B} className="pointer-events-none stroke-ink-300" strokeDasharray="3 3" />}
      </svg>
      {h && (
        <div className="pointer-events-none absolute top-0 z-10 max-w-[14rem] rounded-lg border border-ink-200 bg-surface px-3 py-2 text-xs shadow-lg" style={{ left: `clamp(0px, calc(${(x(h.t) / W) * 100}% - 7rem), calc(100% - 14rem))` }}>
          <p className="truncate font-semibold text-ink-900">{h.r.title}</p>
          <p className="text-ink-500">{h.r.group_name} · {fmtDate(h.r.graded_at)}</p>
          <p className="mt-0.5 font-bold tabular-nums text-ink-900">{Math.round(h.p)}% <span className="font-normal text-ink-500">({Number(h.r.score)}/{Number(h.r.max_score)})</span></p>
        </div>
      )}
    </div>
  );
}
