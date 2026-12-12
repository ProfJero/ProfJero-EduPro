import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Copy, Send, Trash2, Eye } from 'lucide-react';
import { Alert, Badge, Button, Card, CardBody, CardHeader, Checkbox, DataTable, EmptyState, Field, Input, LoadingBlock, PageHeader, Select, StatusBadge, Tabs, Textarea, useToast } from '@/components/ui';
import { supabase, unwrap } from '@/lib/supabase';
import { fmtDateTime, isoToLocalInput, localInputToIso } from '@/lib/dates';
import { downloadCsv, errorMessage } from '@/lib/utils';
import { BankQuestionPicker, qtypeLabel } from './QuestionBanks';
import { LiveMonitor } from './LiveMonitor';
import { CloseAttemptDialog, GrantChip, GrantDialog, GrantLog, IntegrityNote, useGrants, type Learner } from './ExtraAttempts';
import { useFeature } from '@/lib/features';
import { effectiveIntegrity, IntegrityFields, offlineLabel, useIntegrityDefaults, type IntegritySettings } from './integrity';
import { FlagDetailsDialog } from './penalties';
import { DuplicateAssessmentDialog } from './DuplicateAssessment';
import { QuestionAnalytics } from './QuestionAnalytics';
import { MockSettings } from './MockSettings';
import { mockGrade, sectionLetter, type Section } from './mock';
import { usePagedQuery, useSearchBox, useSearchParamState } from '@/lib/paging';

type A = {
  id: string; title: string; instructions: string; kind: string; course_id: string | null; class_id: string | null; opens_at: string | null; closes_at: string | null;
  duration_minutes: number | null; pass_mark_pct: number; max_attempts: number; shuffle_questions: boolean; shuffle_options: boolean;
  results_visibility: 'immediate' | 'after_close' | 'manual'; show_correct_answers: boolean; results_released: boolean; status: 'draft' | 'in_review' | 'published' | 'unpublished' | 'archived';
  integrity?: Partial<IntegritySettings>; questions_per_page?: number; alert_teachers?: boolean; use_for_revision?: boolean | null;
  /** 2.6 */ mock?: boolean; sections?: Section[]; results_release_at?: string | null;
  /** 3.1 */ offline_ok?: boolean;
};
type AQ = { question_id: string; position: number; marks_override: number | null; section?: number | null; question: { prompt: string; type: string; marks: number } | null };

export function AssessmentBuilder() {
  const { assessmentId } = useParams();
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const aQ = useQuery({ queryKey: ['assessment-edit', assessmentId], queryFn: async () => unwrap(await supabase.from('assessments').select('*').eq('id', assessmentId!).maybeSingle()) as A | null });
  const qsQ = useQuery({ queryKey: ['assessment-questions', assessmentId], queryFn: async () => unwrap(await supabase.from('assessment_questions').select('question_id, position, marks_override, section, question:questions(prompt, type, marks)').eq('assessment_id', assessmentId!).order('position')) as unknown as AQ[] });
  const [form, setForm] = useState<A | null>(null);
  const integ = useFeature('quiz_integrity');
  const pages = useFeature('quiz_pages');
  const live = useFeature('live_monitor');
  const integDefaults = useIntegrityDefaults();
  const tools = useFeature('teacher_tools');
  const revision = useFeature('revision');
  const mockF = useFeature('mock_exams');
  const offlineF = useFeature('offline_mode');
  const [copying, setCopying] = useState(false);
  useEffect(() => { if (aQ.data) setForm(aQ.data); }, [aQ.data]);
  if (aQ.isLoading || !form) return aQ.isLoading ? <LoadingBlock /> : <EmptyState title="Assessment not found" />;
  const a = aQ.data!;
  const qs = qsQ.data ?? [];
  const total = qs.reduce((s, q) => s + Number(q.marks_override ?? q.question?.marks ?? 0), 0);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['assessment-edit', assessmentId] }); void qc.invalidateQueries({ queryKey: ['assessment-questions', assessmentId] }); void qc.invalidateQueries({ queryKey: ['teacher-assessments'] }); };
  const saveSettings = async () => {
    const { id: _id, integrity, ...rest } = form;
    // Integrity is saved only by someone who can see it (the switch is on, or an admin previewing).
    const { error } = await supabase.from('assessments').update({ ...rest, ...(integ.visible && integrity ? { integrity: integrity as never } : {}), duration_minutes: rest.duration_minutes || null }).eq('id', a.id);
    if (error) toast.error('Could not save', error.message); else { toast.success('Settings saved'); refresh(); }
  };
  const setStatus = async (status: A['status']) => {
    if (status === 'published' && !qs.length) return toast.error('Add questions first');
    const { error } = await supabase.from('assessments').update({ status }).eq('id', a.id);
    if (error) toast.error('Could not update', error.message); else { toast.success(status === 'published' ? 'Published — learners have been notified' : 'Updated'); refresh(); }
  };
  const reorder = async (ids: string[]) => {
    await Promise.all(ids.map((id, i) => supabase.from('assessment_questions').update({ position: i }).eq('assessment_id', a.id).eq('question_id', id)));
    refresh();
  };
  const f = <K extends keyof A>(k: K, v: A[K]) => setForm({ ...form, [k]: v });

  return (
    <div className="space-y-6">
      <PageHeader back={{ to: '/teach/assessments', label: 'Assessments' }} eyebrow={<span className="inline-flex items-center gap-2">{a.kind} <StatusBadge status={a.status} /></span>} title={a.title}
        actions={<>
          {tools.visible && <Button variant="outline" leftIcon={<Copy className="h-4 w-4" />} onClick={() => setCopying(true)}>Duplicate{tools.preview ? ' (preview)' : ''}</Button>}
          {a.status === 'published' ? <Button variant="outline" onClick={() => setStatus('unpublished')}>Unpublish</Button> : <Button variant="success" leftIcon={<Send className="h-4 w-4" />} onClick={() => setStatus('published')}>Publish</Button>}
        </>} />
      {tools.visible && <DuplicateAssessmentDialog source={copying ? a : null} onClose={() => setCopying(false)} />}
      <Tabs value={params.get('tab') ?? 'questions'} onValueChange={(v) => setParams({ tab: v }, { replace: true })} tabs={[
        { value: 'questions', label: `Questions (${qs.length})`, content: (
          <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
            <Card>
              <CardHeader title="Questions" description={(a.sections?.length ?? 0) > 0
                ? a.sections!.map((sec, k) => { const n = qs.filter((q) => Math.min(q.section ?? 1, a.sections!.length) === k + 1).length;
                    return `${sectionLetter(k + 1)}: ${n} question${n === 1 ? '' : 's'}${sec.pool_size && sec.pool_size < n ? ` (each student gets ${sec.pool_size})` : ''}${sec.best ? ` · answer any ${sec.best}` : ''}`; }).join(' · ')
                : `${qs.length} questions · ${total} marks total`} />
              <CardBody>
                {qs.length ? (
                  <ol className="space-y-2">{qs.map((q, i) => (
                    <li key={q.question_id} className="flex items-start gap-3 rounded-xl border border-ink-200 p-3">
                      <span className="mt-0.5 w-6 text-center font-bold text-ink-400">{i + 1}</span>
                      <div className="min-w-0 flex-1"><p className="line-clamp-2 text-sm font-medium">{q.question?.prompt}</p><p className="mt-1 text-xs text-ink-500">{qtypeLabel(q.question?.type ?? '')}</p></div>
                      {(a.sections?.length ?? 0) > 0 && (
                        <label className="text-xs"><span className="sr-only">Section</span>
                          <Select className="h-9 w-20" value={String(Math.min(q.section ?? 1, a.sections!.length))} data-testid="question-section"
                            onChange={async (e) => { const { error } = await supabase.from('assessment_questions').update({ section: Number(e.target.value) }).eq('assessment_id', a.id).eq('question_id', q.question_id); if (error) toast.error('Could not move', error.message); else refresh(); }}>
                            {a.sections!.map((_s, k) => <option key={k} value={k + 1}>{sectionLetter(k + 1)}</option>)}
                          </Select>
                        </label>
                      )}
                      <label className="text-xs"><span className="sr-only">Marks</span><Input type="number" min={0.5} step={0.5} className="h-9 w-20" defaultValue={Number(q.marks_override ?? q.question?.marks ?? 1)} onBlur={async (e) => { await supabase.from('assessment_questions').update({ marks_override: Number(e.target.value) }).eq('assessment_id', a.id).eq('question_id', q.question_id); refresh(); }} /></label>
                      <div className="flex flex-col">
                        <button aria-label="Move up" disabled={i === 0} className="text-ink-400 disabled:opacity-30" onClick={() => { const ids = qs.map((x) => x.question_id); [ids[i], ids[i - 1]] = [ids[i - 1], ids[i]]; void reorder(ids); }}><ArrowUp className="h-4 w-4" /></button>
                        <button aria-label="Move down" disabled={i === qs.length - 1} className="text-ink-400 disabled:opacity-30" onClick={() => { const ids = qs.map((x) => x.question_id); [ids[i], ids[i + 1]] = [ids[i + 1], ids[i]]; void reorder(ids); }}><ArrowDown className="h-4 w-4" /></button>
                      </div>
                      <button aria-label="Remove question" className="text-ink-400 hover:text-red-600" onClick={async () => { await supabase.from('assessment_questions').delete().eq('assessment_id', a.id).eq('question_id', q.question_id); refresh(); }}><Trash2 className="h-4 w-4" /></button>
                    </li>
                  ))}</ol>
                ) : <EmptyState title="No questions yet" description="Pick questions from your banks on the right." />}
              </CardBody>
            </Card>
            <div className="space-y-2">
              <p className="text-sm font-bold">Add from question banks</p>
              <BankQuestionPicker exclude={new Set(qs.map((q) => q.question_id))} onPick={async (ids) => {
                const { error } = await supabase.from('assessment_questions').insert(ids.map((id, i) => ({ assessment_id: a.id, question_id: id, position: qs.length + i })));
                if (error) toast.error('Could not add', errorMessage(error)); else refresh();
              }} />
              <Link to="/teach/banks" className="text-sm font-semibold text-brand-700">Write new questions →</Link>
            </div>
          </div>
        ) },
        { value: 'settings', label: 'Settings', content: (
          <Card className="max-w-3xl"><CardBody className="space-y-5">
            <Field label="Title"><Input value={form.title} onChange={(e) => f('title', e.target.value)} /></Field>
            <Field label="Instructions"><Textarea rows={4} value={form.instructions} onChange={(e) => f('instructions', e.target.value)} /></Field>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Opens" hint="Leave empty to open immediately"><Input type="datetime-local" value={isoToLocalInput(form.opens_at)} onChange={(e) => f('opens_at', localInputToIso(e.target.value))} /></Field>
              <Field label="Closes"><Input type="datetime-local" value={isoToLocalInput(form.closes_at)} onChange={(e) => f('closes_at', localInputToIso(e.target.value))} /></Field>
              <Field label="Time limit (minutes)" hint="Empty = untimed. Enforced on the server."><Input type="number" min={1} max={600} value={form.duration_minutes ?? ''} onChange={(e) => f('duration_minutes', e.target.value ? Number(e.target.value) : null)} /></Field>
              <Field label="Pass mark (%)"><Input type="number" min={0} max={100} value={form.pass_mark_pct} onChange={(e) => f('pass_mark_pct', Number(e.target.value))} /></Field>
              <Field label="Attempts allowed" hint={form.mock ? 'A mock has one attempt.' : undefined}><Input type="number" min={1} max={50} disabled={form.mock} value={form.mock ? 1 : form.max_attempts} onChange={(e) => f('max_attempts', Number(e.target.value))} /></Field>
              <Field label="Type"><Select value={form.mock ? 'exam' : form.kind} disabled={form.mock} onChange={(e) => setForm({ ...form, kind: e.target.value, ...(e.target.value === 'practice' && form.kind !== 'practice' ? { offline_ok: true } : {}) })}><option value="quiz">Quiz</option><option value="test">Test</option><option value="exam">Exam</option><option value="practice">Practice</option></Select></Field>
              {pages.visible && (integ.visible ? effectiveIntegrity(integDefaults, form.integrity).delivery : 'all_at_once') === 'all_at_once' && (
                <Field label="Questions per page" hint={pages.preview ? 'Preview: students see one question per screen until “Quiz pages” is switched on.' : 'Students move freely between pages and can change answers until they hand in.'}>
                  <Select value={String(form.questions_per_page ?? 5)} onChange={(e) => f('questions_per_page', Number(e.target.value))} data-testid="questions-per-page">
                    <option value="1">1</option><option value="5">5</option><option value="10">10</option><option value="0">All on one page</option>
                  </Select>
                </Field>
              )}
              <Field label="When can learners see results?"><Select value={form.results_visibility} onChange={(e) => f('results_visibility', e.target.value as A['results_visibility'])}><option value="immediate">Immediately after submitting</option><option value="after_close">After the assessment closes</option><option value="manual">When I release them</option></Select></Field>
            </div>
            <Checkbox label="Shuffle question order for each learner" checked={form.shuffle_questions} onChange={(e) => f('shuffle_questions', e.target.checked)} />
            <Checkbox label="Shuffle answer options" checked={form.shuffle_options} onChange={(e) => f('shuffle_options', e.target.checked)} />
            <Checkbox label="Show correct answers & explanations with results" checked={form.show_correct_answers} onChange={(e) => f('show_correct_answers', e.target.checked)} />
            {offlineF.on && (() => {
              const delivery = integ.visible ? effectiveIntegrity(integDefaults, form.integrity).delivery : 'all_at_once';
              const why = form.mock ? 'Mock exams are never offline.' : form.kind !== 'practice' ? 'Only practice quizzes can be answered offline.'
                : form.duration_minutes ? 'Timed quizzes can’t be answered offline.' : delivery === 'one_at_a_time' ? '“One question at a time” quizzes can’t be answered offline.' : null;
              return (
                <Checkbox label="Can be answered offline" data-testid="offline-ok" disabled={Boolean(why)}
                  description={why ?? 'Students can download it and answer without a connection; it is marked when their phone is back online. Correct answers are never downloaded.'}
                  checked={!why && (form.offline_ok ?? true)} onChange={(e) => f('offline_ok', e.target.checked)} />
              );
            })()}
            {revision.on && (
              <Checkbox label="Use wrong answers for revision" data-testid="use-for-revision"
                description={form.show_correct_answers ? 'After this closes for everyone (including extended deadlines), each student’s wrong answers come back in their Revise practice. Off by default for exams.' : 'Needs “Show correct answers” on.'}
                checked={form.use_for_revision ?? form.kind !== 'exam'} onChange={(e) => f('use_for_revision', e.target.checked)} />
            )}
            {mockF.visible && (
              <MockSettings preview={mockF.preview} counts={(form.sections ?? []).map((_, k) => qs.filter((q) => Math.min(q.section ?? 1, form.sections!.length) === k + 1).length)}
                value={{ mock: form.mock ?? false, sections: form.sections ?? [], results_release_at: form.results_release_at ?? null }}
                onChange={(v) => setForm({ ...form, ...v, ...(v.mock ? { kind: 'exam', max_attempts: 1, results_visibility: form.results_visibility === 'immediate' ? 'manual' : form.results_visibility } : {}) })} />
            )}
            {integ.visible ? (
              <section className="space-y-4 border-t border-ink-100 pt-5">
                <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-extrabold">Integrity</h2><span className="flex-1" />
                  <button type="button" className="text-sm font-semibold text-brand-700" onClick={() => f('integrity', form.integrity?.pool_size ? { pool_size: form.integrity.pool_size } : {})}>Use the platform defaults</button></div>
                <IntegrityFields preview={integ.preview} questionCount={qs.length} allowed={integDefaults.allowed_delivery} value={effectiveIntegrity(integDefaults, form.integrity)}
                  onChange={(v) => f('integrity', v)} />
                <Checkbox label="Alert me" description="An in-app and phone notification to you and the class’s other teachers when a student goes over the leave limit or their quiz is submitted automatically. At most one per student every 10 minutes."
                  checked={form.alert_teachers ?? true} onChange={(e) => f('alert_teachers', e.target.checked)} data-testid="alert-teachers" />
              </section>
            ) : <Alert tone="info">ProfJero Edu does not provide exam proctoring. Timers and attempt limits are enforced by the server.</Alert>}
            <Button onClick={saveSettings}>Save settings</Button>
          </CardBody></Card>
        ) },
        { value: 'results', label: 'Results & marking', content: <ResultsTab assessment={a} onReleased={refresh} /> },
        ...(live.visible ? [{ value: 'live', label: live.preview ? 'Live (preview)' : 'Live', content: <LiveMonitor assessment={a} /> }] : []),
      ]} />
    </div>
  );
}

type Row = { attempt_id: string | null; user_id: string; learner_name: string; attempt_no: number; status: string; started_at: string | null; submitted_at: string | null; score: number | null; max_score: number | null; percentage: number | null; passed: boolean | null; pending_manual: boolean | null; not_counted: boolean; allowed_attempts: number;
  flags?: number; leaves?: number; offline_seconds?: number; auto_reason?: string | null; raw_score?: number | null; penalties?: { id: string; kind: string; text: string }[] | null;
  total_count?: number; submitted_count?: number; marking_count?: number; average_pct?: number | null };

/** Results & marking: the students list, and (2.5) a Questions view that loads only when opened. */
function ResultsTab({ assessment, onReleased }: { assessment: A; onReleased: () => void }) {
  const qa = useFeature('question_analytics');
  const [view, setView] = useSearchParamState('view');
  if (!qa.visible) return <Results assessment={assessment} onReleased={onReleased} />;
  const questions = view === 'questions';
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg border border-ink-200 p-0.5" role="group" aria-label="Show results by">
        {([['', 'Students'], ['questions', qa.preview ? 'Questions (preview)' : 'Questions']] as const).map(([v, label]) => (
          <button key={label} type="button" aria-pressed={(view || '') === v} data-testid={`results-view-${v || 'students'}`}
            className={`rounded-md px-3 py-1.5 text-sm font-semibold ${(view || '') === v ? 'bg-brand-600 text-white' : 'text-ink-600'}`}
            onClick={() => setView(v)}>{label}</button>
        ))}
      </div>
      {questions ? <QuestionAnalytics assessment={assessment} /> : <Results assessment={assessment} onReleased={onReleased} />}
    </div>
  );
}

function Results({ assessment, onReleased }: { assessment: A; onReleased: () => void }) {
  const toast = useToast();
  const extra = useFeature('extra_attempts');
  const integ = useFeature('quiz_integrity');
  // 25 students a page (a student's attempts stay together); the summary badges count the whole quiz.
  const { q, term, setTerm } = useSearchBox();
  // Filter and sort are kept in the address. By default students with answers to mark come first, the longest waiting first.
  const [show, setShow] = useSearchParamState('show');
  const [sort, setSort] = useSearchParamState('sort');
  const [, setParams] = useSearchParams();
  const resetView = () => setParams((p) => { const n = new URLSearchParams(p); ['show', 'sort', 'page'].forEach((k) => n.delete(k)); return n; }, { replace: true });
  const { rows, data, isLoading, isFetching, refetch, pager } = usePagedQuery({
    queryKey: ['assessment-results', assessment.id, q, show, sort],
    fetch: async (from, to) => {
      const r = unwrap(await supabase.rpc('assessment_results_overview', { p_assessment: assessment.id, p_limit: to - from + 1, p_offset: from, p_search: q || undefined, p_show: show || undefined, p_sort: sort || undefined })) as Row[];
      return { rows: r, total: Number(r[0]?.total_count ?? 0) };
    },
  });
  const [summary, setSummary] = useState<{ submitted: number; marking: number; avg: number | null } | null>(null);
  useEffect(() => { const r = data?.rows[0]; if (r) setSummary({ submitted: Number(r.submitted_count ?? 0), marking: Number(r.marking_count ?? 0), avg: r.average_pct == null ? null : Math.round(Number(r.average_pct)) }); }, [data]);
  const g = useGrants(assessment.id, extra.visible);
  const grants = useQuery({ queryKey: g.key, queryFn: g.fn, enabled: g.enabled });
  // Ticked students are remembered with their attempts, so they stay ticked on other pages.
  const [picked, setPicked] = useState<Map<string, Learner>>(new Map());
  const [grantFor, setGrantFor] = useState<Learner[] | null>(null);
  const [closing, setClosing] = useState<Row | null>(null);
  const [flagsFor, setFlagsFor] = useState<string | null>(null);
  if (isLoading && !summary) return <LoadingBlock />;
  const learner = (id: string): Learner => ({
    user_id: id, learner_name: rows.find((r) => r.user_id === id)?.learner_name ?? 'Student',
    attempts: rows.filter((r) => r.user_id === id && r.attempt_id).map((r) => ({ attempt_id: r.attempt_id!, attempt_no: r.attempt_no, status: r.status, not_counted: r.not_counted, percentage: r.percentage })),
  });
  const grantsOf = (id: string) => (grants.data ?? []).filter((x) => x.learner_id === id);
  const toggle = (id: string) => setPicked((p) => { const n = new Map(p); if (n.has(id)) n.delete(id); else n.set(id, learner(id)); return n; });
  const refresh = () => { void refetch(); void grants.refetch(); setPicked(new Map()); };
  const exportCsv = async () => {
    const all = unwrap(await supabase.rpc('assessment_results_overview', { p_assessment: assessment.id })) as Row[];
    downloadCsv(`${assessment.title}-results.csv`, all.filter((r) => r.attempt_id).map((r) => ({ learner: r.learner_name, attempt: r.attempt_no, status: r.not_counted ? 'not counted' : r.status, submitted_at: r.submitted_at ?? '', score: r.score ?? '', max: r.max_score ?? '', percent: r.percentage ?? '', passed: r.passed ?? '', ...(assessment.mock ? { mock_grade: r.pending_manual ? '' : mockGrade(r.percentage)?.grade ?? '' } : {}) })));
  };
  const status = (r: Row) => {
    if (r.status === 'not_started') return <Badge>Not started</Badge>;
    if (r.status === 'void') return <Badge tone="red">Void</Badge>;
    if (r.status === 'in_progress') return <Badge tone="brand">In progress</Badge>;
    return <span>{r.submitted_at ? fmtDateTime(r.submitted_at) : '—'}{r.not_counted && <Badge tone="amber" className="ml-1.5">Not counted</Badge>}</span>;
  };
  return (
    <div className="space-y-4">
      {extra.preview && <Alert tone="warning" title="Preview — extra attempts are hidden from teachers">Only platform admins see these controls until “Extra attempts” is switched on in Usage limits & switches → New features.</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        {summary && <><Badge>{summary.submitted} submitted</Badge>{summary.marking > 0 && show !== 'marking'
          ? <button type="button" onClick={() => setShow('marking')} aria-label={`Show only the ${summary.marking} attempts that need marking`}><Badge tone="amber" className="underline decoration-dotted underline-offset-2">{summary.marking} need marking</Badge></button>
          : <Badge tone="amber">{summary.marking} need marking</Badge>}{summary.avg != null && <Badge tone="brand">Average {summary.avg}%</Badge>}</>}
        <span className="flex-1" />
        {extra.visible && picked.size > 0 && <button type="button" className="text-sm font-semibold text-ink-500 underline" onClick={() => setPicked(new Map())}>Clear ticks</button>}
        {extra.visible && <Button size="sm" variant="secondary" disabled={!picked.size} onClick={() => setGrantFor([...picked.values()])} data-testid="grant-picked">Give another attempt{picked.size ? ` (${picked.size})` : ''}</Button>}
        {assessment.results_visibility === 'manual' && (assessment.results_released ? <Badge tone="green">Results released</Badge> : <Button size="sm" variant="success" onClick={async () => {
          const { data: n, error } = await supabase.rpc('release_results', { p_assessment: assessment.id });
          if (error) toast.error('Could not release', error.message); else { toast.success(`Results released to ${n} learner(s)`); onReleased(); void refetch(); }
        }}>Release results</Button>)}
        <Button size="sm" variant="outline" disabled={!pager.total && !q} onClick={() => void exportCsv().catch((e) => toast.error('Could not export', errorMessage(e)))}>Export CSV</Button>
      </div>
      {extra.visible && <IntegrityNote />}
      <div className="flex flex-wrap items-end gap-2" data-testid="results-filters">
        <Input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Find a student" aria-label="Find a student" className="w-full sm:max-w-xs" />
        <label className="w-full text-sm sm:w-56"><span className="mb-1 block font-semibold text-ink-600">Show</span>
          <Select value={show} onChange={(e) => setShow(e.target.value)} aria-label="Show">
            <option value="">Everyone</option>
            <option value="marking">Needs marking ({summary?.marking ?? 0})</option>
            <option value="submitted">Submitted</option>
            <option value="unfinished">Not started or in progress</option>
            {integ.visible && <option value="flagged">Flagged</option>}
          </Select></label>
        <label className="w-full text-sm sm:w-56"><span className="mb-1 block font-semibold text-ink-600">Sort</span>
          <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
            <option value="">Needs marking first</option>
            <option value="name">Name (A–Z)</option>
            <option value="latest">Latest submitted</option>
            <option value="score_high">Highest score</option>
            <option value="score_low">Lowest score</option>
          </Select></label>
        {(show || sort) && <button type="button" className="pb-2 text-sm font-semibold text-ink-500 underline" onClick={resetView}>Reset</button>}
      </div>
      {show === 'marking' && !q && !isFetching && pager.total === 0 && <Alert tone="success" title="All marked">No answers are waiting to be marked.</Alert>}
      <DataTable rows={rows} pager={pager} rowKey={(r) => r.attempt_id ?? `none-${r.user_id}`} empty={<EmptyState title={q ? 'No students match' : show ? 'Nobody here' : 'No attempts yet'} />} columns={[
        ...(extra.visible ? [{ key: 'pick', header: <span className="sr-only">Select</span>, cell: (r: Row) => <input type="checkbox" className="h-4 w-4 accent-[var(--color-brand-600)]" aria-label={`Select ${r.learner_name}`} checked={picked.has(r.user_id)} onChange={() => toggle(r.user_id)} /> }] : []),
        { key: 'n', header: 'Learner', primary: true, cell: (r) => <div className="min-w-0">{r.learner_name}{extra.visible && <GrantChip grants={grantsOf(r.user_id)} />}</div> },
        { key: 'a', header: 'Attempt', cell: (r) => (r.attempt_id ? `${r.attempt_no} of ${r.allowed_attempts}` : `0 of ${r.allowed_attempts}`) },
        { key: 's', header: 'Submitted', cell: status },
        { key: 'sc', header: 'Score', cell: (r) => (r.score == null ? '—' : <span className={r.not_counted ? 'text-ink-400 line-through' : undefined}>{`${Number(r.score)}/${Number(r.max_score)} (${Math.round(Number(r.percentage))}%)`}{assessment.mock && !r.pending_manual && !r.not_counted && <span className="ml-1.5" data-testid="mock-grade"><Badge>{mockGrade(r.percentage)?.grade}</Badge></span>}{r.raw_score != null && <span className="block text-xs text-ink-500">marked {Number(r.raw_score)} before penalty</span>}</span>) },
        ...(integ.visible ? [{ key: 'flags', header: 'Integrity', cell: (r: Row) => (!r.attempt_id ? '—' : (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="integrity-cell">
            {r.flags || r.offline_seconds || r.penalties?.length
              ? <button type="button" onClick={() => setFlagsFor(r.attempt_id)} aria-label={`Flag details for ${r.learner_name}, attempt ${r.attempt_no}`} data-testid="open-flags"><Badge tone="amber" className="underline decoration-dotted underline-offset-2">{r.flags ?? 0} flag{r.flags === 1 ? '' : 's'} · details</Badge></button>
              : <Badge tone="green">No flags</Badge>}
            {r.penalties?.map((p) => <Badge key={p.id} tone="red">{p.text}</Badge>)}
            {r.auto_reason === 'leave_limit' && <Badge tone="red">Submitted at the leave limit</Badge>}
            {(r.offline_seconds ?? 0) > 0 && <Badge tone="brand">{offlineLabel(r.offline_seconds!)}</Badge>}
            {(r.offline_seconds ?? 0) > 0 && extra.visible && <button type="button" className="text-xs font-semibold text-brand-700" onClick={() => setGrantFor([learner(r.user_id)])}>Give extra time / another attempt</button>}
          </div>
        )) }] : []),
        { key: 'r', header: 'Result', cell: (r) => (r.not_counted || !r.attempt_id ? '—' : r.pending_manual ? <Badge tone="amber">Needs marking</Badge> : r.passed == null ? '—' : r.passed ? <Badge tone="green">Passed</Badge> : <Badge tone="red">Not passed</Badge>) },
        { key: 'x', header: '', cell: (r) => (
          <div className="flex flex-wrap items-center gap-3">
            {r.attempt_id && !['in_progress', 'void'].includes(r.status) && <Link to={`/teach/attempts/${r.attempt_id}`} className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700"><Eye className="h-4 w-4" />{r.pending_manual && !r.not_counted ? 'Mark' : 'Review'}</Link>}
            {extra.visible && r.status === 'in_progress' && <button type="button" className="text-sm font-semibold text-red-600" onClick={() => setClosing(r)}>Close this attempt</button>}
            {extra.visible && <button type="button" className="text-sm font-semibold text-brand-700" onClick={() => setGrantFor([learner(r.user_id)])}>Give another attempt</button>}
          </div>
        ) },
      ]} />
      {extra.visible && <GrantLog grants={grants.data ?? []} />}
      {grantFor && <GrantDialog open onOpenChange={(o) => !o && setGrantFor(null)} assessment={assessment} learners={grantFor} onDone={refresh} />}
      {flagsFor && <FlagDetailsDialog attemptId={flagsFor} onClose={() => setFlagsFor(null)} onChanged={() => void refetch()} />}
      <CloseAttemptDialog open={Boolean(closing)} onOpenChange={(o) => !o && setClosing(null)} attempt={closing?.attempt_id ? { attempt_id: closing.attempt_id, learner_name: closing.learner_name, attempt_no: closing.attempt_no } : null} onDone={refresh} />
    </div>
  );
}
