import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ClipboardCheck, Copy, Plus } from 'lucide-react';
import { Alert, Badge, Button, DataTable, Dialog, EmptyState, Field, Input, LoadingBlock, PageHeader, Select, StatusBadge, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { pageOf, usePagedQuery } from '@/lib/paging';
import { fmtDateTime } from '@/lib/dates';
import { useAuth } from '@/features/authentication/AuthProvider';
import { useManagedCourses, useTeachingClasses } from '@/features/teachers/queries';
import { ASSESSMENT_SELECT, type AssessmentRow } from './queries';
import { useFeature } from '@/lib/features';
import { DuplicateAssessmentDialog } from './DuplicateAssessment';
import { WASSCE_TEMPLATE } from './mock';

/** Course/class picker values encoded as "course:<id>" or "class:<id>". */
export function useTeachingTargets() {
  const courses = useManagedCourses();
  const classes = useTeachingClasses();
  const options = [
    ...(courses.data ?? []).map((c) => ({ v: `course:${c.id}`, l: `Course · ${c.title}` })),
    ...(classes.data ?? []).map((c) => ({ v: `class:${c.id}`, l: `Class · ${c.name}${c.stream ? ` ${c.stream}` : ''}${c.school?.name ? ` — ${c.school.name}` : ''}` })),
  ];
  return { options, loading: courses.isLoading || classes.isLoading, courseIds: (courses.data ?? []).map((c) => c.id), classIds: (classes.data ?? []).map((c) => c.id) };
}

export function TeacherAssessments() {
  const { user } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const targets = useTeachingTargets();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [target, setTarget] = useState('');
  const [kind, setKind] = useState('quiz');
  const [mockOpen, setMockOpen] = useState(false);
  const mockF = useFeature('mock_exams');
  const tools = useFeature('teacher_tools');
  const [copying, setCopying] = useState<AssessmentRow | null>(null);
  const { rows, isLoading, pager } = usePagedQuery({
    queryKey: ['teacher-assessments', targets.courseIds.join(), targets.classIds.join()],
    enabled: !targets.loading,
    fetch: async (from, to) => {
      const ors = [targets.courseIds.length && `course_id.in.(${targets.courseIds.join(',')})`, targets.classIds.length && `class_id.in.(${targets.classIds.join(',')})`].filter(Boolean).join(',');
      if (!ors) return { rows: [] as AssessmentRow[], total: 0 };
      return pageOf(await supabase.from('assessments').select(ASSESSMENT_SELECT, { count: 'exact' }).or(ors).order('created_at', { ascending: false }).order('id').range(from, to)) as unknown as { rows: AssessmentRow[]; total: number };
    },
  });
  // "Needs marking" counts for the assessments on this page only.
  const ids = rows.map((r) => r.id);
  const pending = useQuery({ queryKey: ['pending-manual', ids.join()], enabled: ids.length > 0, queryFn: async () => unwrap(await supabase.from('assessment_results').select('assessment_id').eq('pending_manual', true).in('assessment_id', ids)) });
  const pendingBy = (id: string) => (pending.data ?? []).filter((p) => p.assessment_id === id).length;
  return (
    <div>
      <PageHeader title="Assessments" description="Quizzes, tests and exams with automatic and manual grading." actions={<><Link to="/teach/banks" className="self-center text-sm font-semibold text-brand-700">Question banks</Link>{mockF.visible && <Button variant="outline" onClick={() => { setTitle(''); setMockOpen(true); }} disabled={!targets.options.length} data-testid="new-mock">New WASSCE-style mock{mockF.preview ? ' (preview)' : ''}</Button>}<Button leftIcon={<Plus className="h-4 w-4" />} onClick={() => setOpen(true)} disabled={!targets.options.length}>New assessment</Button></>} />
      {isLoading || targets.loading ? <LoadingBlock /> : (
        <DataTable rows={rows} pager={pager} rowKey={(r) => r.id} empty={<EmptyState icon={<ClipboardCheck className="h-7 w-7" />} title="No assessments yet" description="Create a quiz or test for one of your courses or classes." />} columns={[
          { key: 't', header: 'Assessment', primary: true, cell: (r) => <Link to={`/teach/assessments/${r.id}`} className="font-semibold hover:text-brand-700">{r.title}</Link> },
          { key: 'c', header: 'For', cell: (r) => r.course?.title ?? r.cls?.name },
          { key: 'k', header: 'Type', cell: (r) => <Badge>{r.kind}</Badge> },
          { key: 'cl', header: 'Closes', cell: (r) => (r.closes_at ? fmtDateTime(r.closes_at) : '—') },
          { key: 'p', header: 'To mark', cell: (r) => (pendingBy(r.id) ? <Badge tone="amber">{pendingBy(r.id)}</Badge> : '—') },
          { key: 's', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
          ...(tools.visible ? [{ key: 'dup', header: <span className="sr-only">Duplicate</span>, cell: (r: AssessmentRow) => <Button size="sm" variant="ghost" leftIcon={<Copy className="h-4 w-4" />} aria-label={`Duplicate ${r.title}`} onClick={() => setCopying(r)}>Duplicate</Button> }] : []),
        ]} />
      )}
      {tools.visible && <DuplicateAssessmentDialog source={copying} onClose={() => setCopying(null)} />}
      <Dialog open={mockOpen} onOpenChange={setMockOpen} title="New WASSCE-style mock"
        description="Sets up an exam with Section A (40 objective questions, 1 mark each) and Section B (theory, answer any 4), a 3-hour timer, one attempt and results you release. It contains no questions."
        footer={<><Button variant="outline" onClick={() => setMockOpen(false)}>Cancel</Button><Button disabled={title.trim().length < 2} data-testid="create-mock" onClick={async () => {
          const [scope, id] = (target || targets.options[0]?.v || '').split(':');
          const { data: row, error } = await supabase.from('assessments').insert({ ...WASSCE_TEMPLATE, sections: WASSCE_TEMPLATE.sections as never, title: title.trim(), created_by: user!.id, course_id: scope === 'course' ? id : null, class_id: scope === 'class' ? id : null }).select('id').single();
          if (error) return toast.error('Could not create', error.message);
          nav(`/teach/assessments/${row.id}`);
        }}>Create & add questions</Button></>}>
        <div className="space-y-4">
          <Field label="Title"><Input value={title} placeholder="e.g. Integrated Science mock, Term 2" onChange={(e) => setTitle(e.target.value)} data-testid="mock-title" /></Field>
          <Field label="For"><Select value={target} onChange={(e) => setTarget(e.target.value)}>{targets.options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</Select></Field>
          <Alert tone="warning">Write your own questions or use ones you have permission to use. Do not copy WAEC past papers.</Alert>
        </div>
      </Dialog>
      <Dialog open={open} onOpenChange={setOpen} title="New assessment" footer={<><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button disabled={title.trim().length < 2} onClick={async () => {
        const [scope, id] = (target || targets.options[0]?.v || '').split(':');
        const { data: row, error } = await supabase.from('assessments').insert({ title: title.trim(), kind, created_by: user!.id, course_id: scope === 'course' ? id : null, class_id: scope === 'class' ? id : null }).select('id').single();
        if (error) return toast.error('Could not create', error.message);
        nav(`/teach/assessments/${row.id}`);
      }}>Create & add questions</Button></>}>
        <div className="space-y-4">
          <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label="For"><Select value={target} onChange={(e) => setTarget(e.target.value)}>{targets.options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</Select></Field>
          <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="quiz">Quiz</option><option value="test">Test</option><option value="exam">Exam</option><option value="practice">Practice (doesn't count towards completion)</option></Select></Field>
        </div>
      </Dialog>
    </div>
  );
}
