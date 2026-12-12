import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, NotebookPen, Plus, Search } from 'lucide-react';
import { Alert, ButtonLink, Card, CardBody, EmptyState, Input, LoadingBlock, PageHeader, Pager, ProgressBar, Select } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { pageOf, usePagedQuery } from '@/lib/paging';
import { fromNow } from '@/lib/dates';
import { useFeature } from '@/lib/features';
import { useMyCourses } from '@/features/learning/queries';
import { NoteEditor } from './NoteEditor';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/features/authentication/AuthProvider';
import { useOnline } from '@/components/app/ConnectionBanner';
import { offlineCopy } from '@/lib/offline/store';
import { fmt, NOTE_LIST_COLS, noteWhere, useNote, useNotesUsage, type NoteListRow } from './notes';

function useDebounced<T>(v: T, ms = 350) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = window.setTimeout(() => setD(v), ms); return () => window.clearTimeout(t); }, [v, ms]);
  return d;
}

function Off() {
  return <EmptyState icon={<NotebookPen className="h-6 w-6" />} title="Notes are coming soon" description="Your teacher will let you know when you can write notes here." />;
}

export function UsageLine() {
  const usage = useNotesUsage();
  if (!usage.data) return null;
  const { used, max_total } = usage.data;
  return (
    <div className="max-w-sm" data-testid="notes-usage">
      <p className="mb-1 text-xs text-ink-500">{fmt(used)} of {fmt(max_total)} characters used</p>
      <ProgressBar value={Math.min(100, (used / max_total) * 100)} label="Notes space used" tone={used > max_total * 0.9 ? "amber" : "brand"} />
    </div>
  );
}

/** /learn/notes — titles only (the note text loads when a note is opened). */
export function NotesPage() {
  const { on, loading } = useFeature('summary_notes');
  const courses = useMyCourses();
  const [q, setQ] = useState('');
  const [course, setCourse] = useState('all');
  const search = useDebounced(q.trim());
  const offlineMode = useFeature('offline_mode').on;
  const { rows, isLoading, pager, setPage } = usePagedQuery<NoteListRow & { body?: string }>({
    queryKey: ['notes', search, course, offlineMode], enabled: on,
    fetch: async (from, to) => {
      // 3.1: with Offline mode on, the text comes in the same request so these notes open offline too
      // (a student's notes are capped at 100,000 characters in all).
      let s = supabase.from('student_notes').select(offlineMode ? `${NOTE_LIST_COLS}, body` : NOTE_LIST_COLS, { count: 'exact' }).order('updated_at', { ascending: false }).order('id').range(from, to);
      if (search) s = s.ilike('title', `%${search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
      if (course === 'general') s = s.is('course_id', null).is('course_title', null);
      else if (course === 'removed') s = s.is('course_id', null).not('course_title', 'is', null);
      else if (course !== 'all') s = s.eq('course_id', course);
      return pageOf(await s) as unknown as { rows: (NoteListRow & { body?: string })[]; total: number };
    },
  });
  useEffect(() => { setPage(0); }, [search, course, setPage]);
  // 3.1: keep the latest list of notes on the phone, so My notes opens offline.
  const { user } = useAuth();
  const online = useOnline();
  const offlineOn = useFeature('offline_mode').on;
  const firstPage = pager.page === 0 && !search && course === 'all';
  useEffect(() => {
    if (!offlineOn || !user || isLoading || !online) return;
    for (const n of rows) if (typeof n.body === 'string') void offlineCopy.put(user.id, 'note', n.id, n);
    if (firstPage) void offlineCopy.put(user.id, 'notes', 'list', rows.map(({ body: _b, ...r }) => r));
  }, [offlineOn, user, firstPage, isLoading, online, rows]);
  const cached = useQuery({ queryKey: ['offline-notes', user?.id], enabled: Boolean(user) && offlineOn && !online, networkMode: 'always', staleTime: 0,
    queryFn: async () => (await offlineCopy.get<NoteListRow[]>(user!.id, 'notes', 'list')) ?? [] });
  if (loading) return <LoadingBlock />;
  if (!on) return <Off />;
  if (offlineOn && !online) {
    return (
      <div>
        <PageHeader title="My notes" description="Offline: notes kept on this phone. Changes are saved when you are back online."
          actions={<ButtonLink to="/learn/notes/new" leftIcon={<Plus className="h-4 w-4" />}>New note</ButtonLink>} />
        {cached.data?.length ? (
          <ul className="grid gap-3 sm:grid-cols-2" data-testid="notes-list-offline">
            {cached.data.map((n) => (
              <li key={n.id}><Link to={`/learn/notes/${n.id}`} className="block h-full"><Card className="h-full"><CardBody>
                <p className="font-semibold">{n.title}</p><p className="mt-1 text-sm text-ink-500">{noteWhere(n)} · {fromNow(n.updated_at)}</p>
              </CardBody></Card></Link></li>
            ))}
          </ul>
        ) : <EmptyState icon={<NotebookPen className="h-6 w-6" />} title="No notes on this phone yet" description="Open My notes once with internet, then they are here offline too." />}
      </div>
    );
  }
  const myCourses = (courses.data ?? []).filter((c) => c.course);
  return (
    <div>
      <PageHeader title="My notes" description="Your own summary notes. Only you can see them."
        actions={<ButtonLink to="/learn/notes/new" leftIcon={<Plus className="h-4 w-4" />}>New note</ButtonLink>} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-1 flex-col gap-2 sm:flex-row">
          <div className="relative flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search titles" className="pl-9" aria-label="Search notes by title" />
          </div>
          <Select value={course} onChange={(e) => setCourse(e.target.value)} aria-label="Course" className="sm:w-56">
            <option value="all">All notes</option>
            <option value="general">General notes</option>
            {myCourses.map((c) => <option key={c.course_id} value={c.course_id}>{c.course!.title}</option>)}
            <option value="removed">From removed courses</option>
          </Select>
        </div>
        <UsageLine />
      </div>
      {isLoading ? <LoadingBlock /> : rows.length === 0 ? (
        <EmptyState icon={<NotebookPen className="h-6 w-6" />} title={search || course !== 'all' ? 'No notes match' : 'No notes yet'}
          description={search || course !== 'all' ? 'Try another search or course.' : 'Write a note here, or from the Notes tab on any lesson.'} />
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2" data-testid="notes-list">
            {rows.map((n) => (
              <li key={n.id}>
                <Link to={`/learn/notes/${n.id}`} className="block h-full">
                  <Card className="h-full transition hover:border-brand-300"><CardBody>
                    <p className="font-semibold">{n.title}</p>
                    <p className="mt-1 text-sm text-ink-500">{noteWhere(n)} · {fromNow(n.updated_at)}</p>
                  </CardBody></Card>
                </Link>
              </li>
            ))}
          </ul>
          <Pager pager={pager} className="mt-4" />
        </>
      )}
    </div>
  );
}

/** /learn/notes/new and /learn/notes/:noteId */
export function NoteEditPage() {
  const { noteId } = useParams();
  const navigate = useNavigate();
  const { on, loading } = useFeature('summary_notes');
  const usage = useNotesUsage(on);
  const [created, setCreated] = useState<string | null>(null);
  const isNew = noteId === 'new' || noteId === created;
  const note = useNote(isNew ? null : noteId);
  if (loading) return <LoadingBlock />;
  if (!on) return <Off />;
  return (
    <div className="mx-auto max-w-3xl">
      <Link to="/learn/notes" className="mb-4 inline-flex items-center gap-1 text-sm font-semibold text-ink-500 hover:text-brand-700"><ChevronLeft className="h-4 w-4" />My notes</Link>
      {/* Wait for a fresh copy from the server: a cached one can be older than a save that just finished,
          and the editor keeps the text it opened with. */}
      {!isNew && (note.isLoading || !note.isFetchedAfterMount) ? <LoadingBlock /> : !isNew && !note.data ? (
        <Alert tone="warning">This note was not found. It may have been deleted.</Alert>
      ) : (
        <Card><CardBody>
          <NoteEditor key={isNew ? 'new' : noteId} note={isNew ? null : note.data!} maxNote={usage.data?.max_note ?? 20000} autoFocus={isNew}
            onSaved={(id) => { setCreated(id); navigate(`/learn/notes/${id}`, { replace: true }); }}
            onDeleted={() => navigate('/learn/notes', { replace: true })} />
        </CardBody></Card>
      )}
    </div>
  );
}
