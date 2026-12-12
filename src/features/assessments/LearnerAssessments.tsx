import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, ClipboardCheck, Clock, CloudDownload, Repeat, Target, Trophy } from 'lucide-react';
import { Alert, Badge, Button, ButtonLink, Card, CardBody, DataTable, EmptyState, LoadingBlock, PageHeader, Tabs, useToast } from '@/components/ui';
import { useFeature } from '@/lib/features';
import { effectiveIntegrity, StudentNotice, useIntegrityDefaults, type IntegritySettings } from './integrity';
import { supabase, unwrap } from '@/lib/supabase';
import { fmtDateTime } from '@/lib/dates';
import { errorMessage } from '@/lib/utils';
import { allowedAttempts, myCloseAt, myWindow, useMyAssessments, ASSESSMENT_SELECT, type AssessmentRow, type MyAssessment } from './queries';
import { PenaltyNote } from './penalties';
import { useAuth } from '@/features/authentication/AuthProvider';
import { useOnline } from '@/components/app/ConnectionBanner';
import { listOfflineQuizzes, offlineCopy, setOfflineQuiz } from '@/lib/offline/store';
import { useClientPage, type PagerState } from '@/lib/paging';
import { warmOfflinePages } from '@/lib/offline/warmPages';

export function LearnerAssessments() {
  const { data, isLoading } = useMyAssessments();
  const [tab, setTab] = useState('todo');
  const todo = (data ?? []).filter((a) => myWindow(a) !== 'closed' && !a.best?.passed && (a.attempts.length < allowedAttempts(a) || a.open));
  const done = (data ?? []).filter((a) => !todo.includes(a));
  const todoPage = useClientPage(todo);
  const donePage = useClientPage(done, { param: 'dpage' });
  if (isLoading) return <LoadingBlock />;
  const table = ({ rows, pager }: { rows: MyAssessment[]; pager: PagerState }) => (
    <DataTable rows={rows} pager={pager} rowKey={(r) => r.id} caption="Assessments"
      empty={<EmptyState icon={<ClipboardCheck className="h-7 w-7" />} title="Nothing here" description="Assessments from your courses and classes will appear here." />}
      columns={[
        { key: 't', header: 'Assessment', primary: true, cell: (r) => <Link to={`/learn/assessments/${r.id}`} className="font-semibold text-ink-900 hover:text-brand-700">{r.title}</Link> },
        { key: 'c', header: 'Course / class', cell: (r) => <span className="text-ink-600">{r.course?.title ?? r.cls?.name}</span> },
        { key: 'k', header: 'Type', cell: (r) => <Badge>{r.kind}</Badge> },
        { key: 'w', header: 'Closes', cell: (r) => { const c = myCloseAt(r); return c ? fmtDateTime(c) : '—'; } },
        { key: 'a', header: 'Attempts', cell: (r) => `${r.attempts.length}/${allowedAttempts(r)}` },
        { key: 'r', header: 'My results', cell: (r) => { const t = r.best?.attempt_id ?? r.attempts.find((x) => x.status !== 'in_progress')?.id; return t ? <Link to={`/learn/assessments/attempt/${t}`} className="font-semibold text-brand-700 hover:underline">My results</Link> : <span className="text-ink-400">—</span>; } },
        { key: 's', header: 'Best', cell: (r) => r.best ? <Badge tone={r.best.passed ? 'green' : r.best.pending_manual ? 'brand' : 'amber'}>{r.best.pending_manual ? 'Marking' : `${Math.round(Number(r.best.percentage))}%`}</Badge> : r.open ? <Badge tone="brand">In progress</Badge> : <span className="text-ink-400">—</span> },
      ]} />
  );
  return (
    <div>
      <PageHeader title="Assessments" description="Quizzes, tests and exams from your courses and classes." />
      <Tabs value={tab} onValueChange={setTab} tabs={[{ value: 'todo', label: 'To do', count: todo.length, content: table(todoPage) }, { value: 'done', label: 'Completed & closed', count: done.length, content: table(donePage) }]} />
    </div>
  );
}

export function AssessmentStart() {
  const { assessmentId } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const [starting, setStarting] = useState(false);
  const integrityOn = useFeature('quiz_integrity').on;
  const offlineOn = useFeature('offline_mode').on;
  const integDefaults = useIntegrityDefaults();
  const { data: a, isLoading } = useQuery({
    queryKey: ['assessment', assessmentId],
    queryFn: async () => unwrap(await supabase.from('assessments').select(ASSESSMENT_SELECT).eq('id', assessmentId!).maybeSingle()) as unknown as AssessmentRow | null,
  });
  const mine = useMyAssessments();
  const me = mine.data?.find((x) => x.id === assessmentId);
  // (A question count used to be fetched here, but learners can't read the question list before
  // starting, so it always showed "0 questions". Removed: one request fewer per page load.)
  if (isLoading || mine.isLoading) return <LoadingBlock />;
  if (!a) return <EmptyState title="Assessment not available" description="It may not be published yet, or it isn't part of your courses." />;
  const grant = me?.grant ?? null;
  const closesAt = myCloseAt({ closes_at: a.closes_at, grant });
  const win = myWindow({ opens_at: a.opens_at, closes_at: a.closes_at, grant });
  const allowed = allowedAttempts({ max_attempts: a.max_attempts, grant, removed_attempts: me?.removed_attempts });
  const remaining = allowed - (me?.attempts.length ?? 0);
  const canStart = win === 'open' && (remaining > 0 || me?.open);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader back={{ to: '/learn/assessments', label: 'Assessments' }} eyebrow={a.course?.title ?? a.cls?.name} title={a.title} />
      <Card>
        <CardBody className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Info icon={<Clock className="h-4 w-4" />} label="Time limit" value={a.duration_minutes ? `${a.duration_minutes + (grant?.extra_minutes ?? 0)} min` : 'None'} />
            <Info icon={<Target className="h-4 w-4" />} label="Pass mark" value={`${Number(a.pass_mark_pct)}%`} />
            <Info icon={<Repeat className="h-4 w-4" />} label="Attempts left" value={`${Math.max(remaining, 0)} of ${allowed}`} />
            <Info icon={<CalendarClock className="h-4 w-4" />} label="Closes" value={closesAt ? fmtDateTime(closesAt) : 'Open'} />
          </div>
          {grant && <Alert tone="success" title={`Your teacher gave you ${grant.extra_attempts === 1 ? 'an extra attempt' : `${grant.extra_attempts} extra attempts`}`}>{grant.reason}{grant.close_at && closesAt === grant.close_at ? ` · your deadline is ${fmtDateTime(grant.close_at)}` : ''}{grant.extra_minutes && a.duration_minutes ? ` · ${grant.extra_minutes} min extra time` : ''}</Alert>}
          {a.instructions && <div><h2 className="font-bold">Instructions</h2><p className="mt-1 whitespace-pre-wrap text-ink-700">{a.instructions}</p></div>}
          <p className="text-sm text-ink-500">Your answers save automatically as you go, and are kept on your phone if the connection drops.</p>
          {integrityOn && canStart && <StudentNotice s={effectiveIntegrity(integDefaults, a.integrity as Partial<IntegritySettings> | null)} />}
          {a.mock && <div className="space-y-2" data-testid="mock-start">
            <p className="font-bold">Mock exam{a.sections?.length ? ` · ${a.sections.length} section${a.sections.length === 1 ? '' : 's'}` : ''}</p>
            {a.sections && a.sections.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-700">{a.sections.map((x, k) => <li key={k}>{x.title}{x.best ? ` · your best ${x.best} answers count` : ''}</li>)}</ul>}
            <p className="text-sm text-ink-600">One attempt only. {a.results_release_at ? `Results open on ${fmtDateTime(a.results_release_at)}.` : 'Your teacher releases the results.'} If your connection drops, the exam pauses and the time you were offline is added back (up to 10 minutes).</p>
          </div>}
          {a.duration_minutes && <Alert tone="warning">Once you start, the timer keeps running even if you close the page. Your attempt is submitted automatically when time runs out.</Alert>}
          {win === 'not_open' && <Alert tone="info">This assessment opens {fmtDateTime(a.opens_at)}.</Alert>}
          {win === 'closed' && <Alert tone="info">This assessment has closed.</Alert>}
          {offlineOn && a.offline_ok && canStart && <OfflineQuizDownload assessmentId={a.id} title={a.title} />}
          <div className="flex flex-wrap gap-3">
            {canStart && <Button size="lg" loading={starting} onClick={async () => {
              setStarting(true);
              const { data, error } = await supabase.rpc('start_attempt', { p_assessment: a.id });
              setStarting(false);
              if (error) toast.error('Could not start', errorMessage(error)); else nav(`/learn/assessments/attempt/${data}`);
            }}>{me?.open ? 'Resume attempt' : me?.attempts.length ? 'Start new attempt' : 'Start assessment'}</Button>}
          </div>
        </CardBody>
      </Card>
      {me && me.attempts.length > 0 && (
        <Card><CardBody>
          <h2 className="flex items-center gap-2 font-bold"><Trophy className="h-5 w-5 text-sun-500" />Your attempts</h2>
          <ul className="mt-3 divide-y divide-ink-100">{me.attempts.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
              <span className="min-w-0">Attempt {t.attempt_no} · {fmtDateTime(t.submitted_at ?? t.started_at)}{t.not_counted && <Badge tone="amber" className="ml-2">Not counted</Badge>}{t.status === 'void' && <Badge tone="red" className="ml-2">Closed by teacher</Badge>}<PenaltyNote penalties={t.penalties} className="mt-1" /></span>
              {t.status !== 'void' && <Link to={`/learn/assessments/attempt/${t.id}`} className="font-semibold text-brand-700">{t.status === 'in_progress' ? 'Continue' : 'Review'}</Link>}
            </li>
          ))}</ul>
        </CardBody></Card>
      )}
    </div>
  );
}

function Info({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return <div className="rounded-xl bg-ink-50 p-3"><p className="flex items-center gap-1.5 text-xs font-semibold text-ink-500">{icon}{label}</p><p className="mt-0.5 font-bold text-ink-900">{value}</p></div>;
}

/** 3.1: starts (or resumes) the attempt now and keeps its questions on the phone, so it can be answered and
 *  handed in without internet. Correct answers never come to the phone: the server marks it when it arrives. */
function OfflineQuizDownload({ assessmentId, title }: { assessmentId: string; title: string }) {
  const { user } = useAuth();
  const toast = useToast();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const saved = useQuery({ queryKey: ['offline-quiz', assessmentId, user?.id], enabled: Boolean(user), networkMode: 'always',
    queryFn: async () => (await listOfflineQuizzes(user!.id)).find((q) => q.assessmentId === assessmentId) ?? null });
  if (!user) return null;
  if (saved.data) {
    return (
      <Alert tone="success" title="Ready to answer offline" action={<ButtonLink size="sm" to={`/learn/assessments/attempt/${saved.data.attemptId}`}>Open</ButtonLink>}>
        This practice quiz is on your phone. Answer it any time, even without internet; it is sent when you are back online.
      </Alert>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-ink-200 p-3">
      <CloudDownload className="h-5 w-5 text-brand-600" />
      <p className="min-w-0 flex-1 text-sm text-ink-700">This practice quiz can be answered offline. Downloading starts your attempt now.</p>
      <Button size="sm" variant="secondary" loading={busy} disabled={!online} data-online-only data-testid="download-quiz" onClick={async () => {
        setBusy(true);
        try {
          const { data: attemptId, error } = await supabase.rpc('start_attempt', { p_assessment: assessmentId });
          if (error) throw error;
          const p = unwrap(await supabase.rpc('get_attempt', { p_attempt: attemptId as string }));
          await offlineCopy.put(user.id, 'attempt', attemptId as string, p);
          await setOfflineQuiz(user.id, { assessmentId, attemptId: attemptId as string, title, savedAt: new Date().toISOString() });
          warmOfflinePages();
          void saved.refetch();
          toast.success('Ready to answer offline', 'Open it any time, even without internet.');
        } catch (e) { toast.error('Could not download', errorMessage(e)); }
        finally { setBusy(false); }
      }}>Download to answer offline</Button>
    </div>
  );
}
