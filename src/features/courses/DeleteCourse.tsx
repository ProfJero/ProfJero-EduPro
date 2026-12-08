import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw, Trash2 } from 'lucide-react';
import { Alert, Button, ConfirmDialog, DataTable, Dialog, EmptyState, Field, Input, LoadingBlock, StatusBadge, useToast } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { fromNow } from '@/lib/dates';
import { useFeature } from '@/lib/features';
import { useAuth } from '@/features/authentication/AuthProvider';

type Impact = { title: string; students: number; lessons: number; assessments: number; attempts: number; certificates: number; classes: number };

/** Platform admins only, while features.course_delete is on. */
export function useCanDeleteCourses() {
  const { isAdmin } = useAuth();
  const { on } = useFeature('course_delete');
  return isAdmin && on;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Type the course name to move it to the bin (restorable for 30 days). */
export function DeleteCourseDialog({ courseId, open, onOpenChange, onDeleted }: { courseId: string | null; open: boolean; onOpenChange: (o: boolean) => void; onDeleted?: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const impact = useQuery({
    queryKey: ['course-delete-impact', courseId], enabled: open && Boolean(courseId), staleTime: 0,
    queryFn: async () => { const { data, error } = await supabase.rpc('course_delete_impact', { p_course: courseId! }); if (error) throw error; return data as unknown as Impact; },
  });
  const i = impact.data;
  const matches = Boolean(i && typed.trim().toLowerCase() === i.title.trim().toLowerCase());
  const close = (o: boolean) => { if (!o) setTyped(''); onOpenChange(o); };
  const submit = async () => {
    if (!courseId || !matches) return;
    setBusy(true);
    const { error } = await supabase.rpc('delete_course', { p_course: courseId, p_confirm_title: typed });
    setBusy(false);
    if (error) { toast.error('Could not delete', error.message); return; }
    toast.success('Course moved to the bin', 'You can restore it from Courses → Deleted for 30 days.');
    for (const k of ['admin-courses', 'course-bin', 'managed-courses', 'course-edit']) void qc.invalidateQueries({ queryKey: [k] });
    close(false);
    onDeleted?.();
  };
  return (
    <Dialog open={open} onOpenChange={close} size="sm" title={i ? `Delete “${i.title}”?` : 'Delete course?'}
      description="The course disappears for students and teachers straight away. It stays in the bin for 30 days, then it is removed for good."
      footer={<>
        <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
        <Button variant="danger" leftIcon={<Trash2 className="h-4 w-4" />} disabled={!matches} loading={busy} onClick={submit} data-testid="confirm-delete-course">Delete course</Button>
      </>}>
      {impact.isLoading ? <LoadingBlock /> : impact.error ? <Alert tone="error">{(impact.error as Error).message}</Alert> : i && (
        <div className="space-y-3 text-sm">
          {(i.students + i.attempts + i.certificates + i.classes) > 0 ? (
            <Alert tone="warning" title="When it is removed for good, these go with it">
              <ul className="list-disc pl-5" data-testid="delete-impact">
                <li>{plural(i.students, 'enrolled student')} and their progress</li>
                <li>{plural(i.lessons, 'lesson')}, {plural(i.assessments, 'quiz', 'quizzes')} and {plural(i.attempts, 'quiz attempt')} with their marks</li>
                {i.classes > 0 && <li>The link to {plural(i.classes, 'class', 'classes')}</li>}
                {i.certificates > 0 && <li>{plural(i.certificates, 'issued certificate')} will <strong>stay valid</strong> and can still be checked.</li>}
              </ul>
              <p className="mt-2">Consider <strong>Archive</strong> instead if you may need these records.</p>
            </Alert>
          ) : <p className="text-ink-600">No student has enrolled or taken a quiz in this course.</p>}
          <Field label={<>Type <strong>{i.title}</strong> to confirm</>}>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" data-testid="delete-course-name" />
          </Field>
        </div>
      )}
    </Dialog>
  );
}

type BinRow = { id: string; title: string; school: string | null; prior_status: string | null; deleted_at: string; deleted_by_name: string | null; purge_on: string };

/** Admin › Courses › Deleted: restore, or delete for good now. */
export function CourseBin() {
  const toast = useToast();
  const qc = useQueryClient();
  const [purge, setPurge] = useState<BinRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const bin = useQuery({
    queryKey: ['course-bin'],
    queryFn: async () => { const { data, error } = await supabase.rpc('deleted_courses'); if (error) throw error; return (data ?? []) as BinRow[]; },
  });
  const run = async (key: string, fn: () => PromiseLike<{ error: { message: string } | null }>, ok: string) => {
    setBusy(key);
    const { error } = await fn();
    setBusy(null);
    if (error) toast.error('Action failed', error.message); else { toast.success(ok); void qc.invalidateQueries({ queryKey: ['course-bin'] }); void qc.invalidateQueries({ queryKey: ['admin-courses'] }); }
  };
  if (bin.isLoading) return <LoadingBlock />;
  if (bin.error) return <Alert tone="error">{(bin.error as Error).message}</Alert>;
  return (
    <>
      <DataTable rows={bin.data ?? []} rowKey={(r) => r.id} empty={<EmptyState title="The bin is empty" description="Deleted courses stay here for 30 days." />} columns={[
        { key: 't', header: 'Course', primary: true, cell: (r) => <span className="font-semibold">{r.title}</span> },
        { key: 'o', header: 'Owner', cell: (r) => r.school ?? 'Independent' },
        { key: 's', header: 'Was', cell: (r) => (r.prior_status ? <StatusBadge status={r.prior_status} /> : '—') },
        { key: 'd', header: 'Deleted', cell: (r) => <>{fromNow(r.deleted_at)}{r.deleted_by_name ? ` by ${r.deleted_by_name}` : ''}</> },
        { key: 'p', header: 'Removed for good', cell: (r) => new Date(r.purge_on).toLocaleDateString() },
        { key: 'x', header: '', cell: (r) => (
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="outline" leftIcon={<RotateCcw className="h-4 w-4" />} loading={busy === r.id} onClick={() => run(r.id, () => supabase.rpc('restore_course', { p_course: r.id }), 'Course restored')}>Restore</Button>
            <Button size="sm" variant="ghost" className="text-red-700" onClick={() => setPurge(r)}>Delete now</Button>
          </div>
        ) },
      ]} />
      <ConfirmDialog open={Boolean(purge)} onOpenChange={(o) => !o && setPurge(null)} tone="danger" confirmLabel="Delete for good" loading={busy === 'purge'}
        title={`Delete “${purge?.title}” for good?`} description="This cannot be undone. Lessons, enrolments, progress, quizzes and marks are removed now. Issued certificates stay valid."
        onConfirm={async () => { if (!purge) return; await run('purge', () => supabase.rpc('purge_course', { p_course: purge.id }), 'Course deleted for good'); setPurge(null); }} />
    </>
  );
}
