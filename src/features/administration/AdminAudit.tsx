import { DataTable, EmptyState, LoadingBlock, PageHeader } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { fmtDateTime } from '@/lib/dates';
import { pageOf, usePagedQuery } from '@/lib/paging';

export function AdminAudit() {
  const { rows, isLoading, pager } = usePagedQuery({
    queryKey: ['audit-logs'],
    fetch: async (from, to) => pageOf(await supabase.from('audit_logs').select('id, actor_id, action, entity_type, entity_id, details, created_at', { count: 'exact' }).order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to)),
  });
  return (
    <div>
      <PageHeader title="Audit log" description="Every privileged action — role changes, approvals, suspensions, grants, imports and publishing — is recorded here and cannot be edited." />
      {isLoading ? <LoadingBlock /> : <DataTable rows={rows} pager={pager} rowKey={(r) => String(r.id)} empty={<EmptyState title="No entries yet" />} columns={[
        { key: 'w', header: 'When', primary: true, cell: (r) => fmtDateTime(r.created_at) },
        { key: 'a', header: 'Action', cell: (r) => <span className="font-semibold">{r.action}</span> },
        { key: 'e', header: 'Entity', cell: (r) => <span className="font-mono text-xs">{r.entity_type}:{r.entity_id?.slice(0, 12)}</span> },
        { key: 'by', header: 'Actor', cell: (r) => <span className="font-mono text-xs">{r.actor_id?.slice(0, 8) ?? 'system'}</span> },
        { key: 'd', header: 'Details', hideOnMobile: true, cell: (r) => <code className="line-clamp-2 text-xs text-ink-500">{JSON.stringify(r.details)}</code> },
      ]} />}
    </div>
  );
}
