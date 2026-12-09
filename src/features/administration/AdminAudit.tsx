import { DataTable, EmptyState, LoadingBlock, PageHeader } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { fmtDateTime } from '@/lib/dates';
import { pageOf, usePagedQuery } from '@/lib/paging';

type Json = unknown;
const detail = (d: Json, k: string, raw = false): unknown => {
  const v = d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>)[k] : undefined;
  return raw ? v : typeof v === 'string' ? v : undefined;
};
/** Old/new values of a setting, shortened for the table: on/off for switches. */
const show = (v: unknown) => (v === true ? 'on' : v === false ? 'off' : v == null ? '—' : (() => { const t = JSON.stringify(v); return t.length > 80 ? `${t.slice(0, 80)}…` : t; })());

export function AdminAudit() {
  const { rows, isLoading, pager } = usePagedQuery({
    queryKey: ['audit-logs'],
    fetch: async (from, to) => pageOf(await supabase.from('audit_logs').select('id, actor_id, action, entity_type, entity_id, details, created_at', { count: 'exact' }).order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to)),
  });
  return (
    <div>
      <PageHeader title="Audit log" description="Every privileged action — role changes, approvals, suspensions, grants, imports, publishing and every change in the Platform console (switches, limits and settings, with the old and new value) — is recorded here and cannot be edited." />
      {isLoading ? <LoadingBlock /> : <DataTable rows={rows} pager={pager} rowKey={(r) => String(r.id)} empty={<EmptyState title="No entries yet" />} columns={[
        { key: 'w', header: 'When', primary: true, cell: (r) => fmtDateTime(r.created_at) },
        { key: 'a', header: 'Action', cell: (r) => <span className="font-semibold">{r.action}</span> },
        { key: 'e', header: 'Entity', cell: (r) => <span className="font-mono text-xs">{r.entity_type === 'platform_setting' ? r.entity_id : `${r.entity_type}:${r.entity_id?.slice(0, 12) ?? ''}`}</span> },
        { key: 'by', header: 'Who', cell: (r) => { const n = detail(r.details, 'actor_name') as string | undefined; return n ? <span className="text-sm">{n}</span> : <span className="font-mono text-xs">{r.actor_id?.slice(0, 8) ?? 'system'}</span>; } },
        { key: 'd', header: 'Details', hideOnMobile: true, cell: (r) => r.entity_type === 'platform_setting'
          ? <span className="text-xs text-ink-600" data-testid="audit-setting"><code>{show(detail(r.details, 'old', true))}</code> → <code>{show(detail(r.details, 'new', true))}</code></span>
          : <code className="line-clamp-2 text-xs text-ink-500">{JSON.stringify(r.details)}</code> },
      ]} />}
    </div>
  );
}
