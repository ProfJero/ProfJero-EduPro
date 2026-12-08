import { Avatar, DataTable, EmptyState, LoadingBlock } from '@/components/ui';
import { fmtDate } from '@/lib/dates';
import { usePagedAdminUsers } from './AdminUsers';

/** Users holding a given platform role, one page at a time (the server filters by role). */
export function AdminUsersTable({ role }: { role: string }) {
  const { rows, isLoading, pager } = usePagedAdminUsers('', role);
  if (isLoading) return <LoadingBlock />;
  return <DataTable rows={rows} pager={pager} rowKey={(r) => r.user_id} empty={<EmptyState title="None yet" />} columns={[
    { key: 'n', header: 'Name', primary: true, cell: (r) => <span className="inline-flex items-center gap-2"><Avatar name={r.full_name || r.email} size={28} />{r.full_name || r.email}</span> },
    { key: 'e', header: 'Email', cell: (r) => r.email },
    { key: 'j', header: 'Joined', cell: (r) => fmtDate(r.created_at) },
  ]} />;
}
