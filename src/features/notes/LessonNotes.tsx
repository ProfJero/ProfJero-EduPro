import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ClipboardCopy, Lightbulb, NotebookPen, Plus } from 'lucide-react';
import { Button, ButtonLink, Card, CardBody, EmptyState, LoadingBlock, useToast } from '@/components/ui';
import { ListenButton } from '@/components/ListenButton';
import { supabase } from '@/lib/supabase';
import { fromNow } from '@/lib/dates';
import { useAuth } from '@/features/authentication/AuthProvider';
import { NoteEditor } from './NoteEditor';
import { NOTE_LIST_COLS, useNotesUsage, type Note } from './notes';
import { UsageLine } from './NotesPage';

/** The "My notes" tab on a lesson. Loads only when the tab is opened. */
export function LessonNotes({ courseId, lessonId, openNoteId, onOpenNote }: {
  courseId: string; lessonId: string; openNoteId: string | null; onOpenNote: (id: string | null) => void;
}) {
  const { user } = useAuth();
  const usage = useNotesUsage();
  const list = useQuery({
    queryKey: ['lesson-notes', lessonId, user?.id], enabled: Boolean(user),
    queryFn: async () => {
      const { data, error } = await supabase.from('student_notes').select(`${NOTE_LIST_COLS}, body`).eq('lesson_id', lessonId).order('updated_at', { ascending: false }).limit(50);
      if (error) throw error;
      return (data ?? []) as Note[];
    },
  });
  const maxNote = usage.data?.max_note ?? 20000;
  if (list.isLoading) return <LoadingBlock rows={2} />;
  const notes = list.data ?? [];

  if (openNoteId) {
    const isNew = openNoteId === 'new';
    const note = isNew ? null : notes.find((n) => n.id === openNoteId) ?? null;
    // A note just copied from Key points may not be in the list yet: wait for it rather than open a blank note.
    // Also wait while the list is refreshing after a save, so the editor never opens an older copy.
    if (!isNew && note && list.isFetching) return <LoadingBlock rows={2} />;
    if (!isNew && !note) return list.isFetching ? <LoadingBlock rows={2} /> : <EmptyState title="Note not found" action={<Button size="sm" onClick={() => onOpenNote(null)}>Back</Button>} />;
    return (
      <div className="space-y-3">
        <Button size="sm" variant="ghost" leftIcon={<ChevronLeft className="h-4 w-4" />} onClick={() => onOpenNote(null)}>All notes for this lesson</Button>
        <Card><CardBody>
          <NoteEditor key={openNoteId} note={note} courseId={courseId} lessonId={lessonId} maxNote={maxNote} autoFocus={isNew}
            onSaved={() => undefined} onDeleted={() => onOpenNote(null)} />
        </CardBody></Card>
      </div>
    );
  }
  return (
    <div className="space-y-4" data-testid="lesson-notes">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Button leftIcon={<Plus className="h-4 w-4" />} onClick={() => onOpenNote('new')}>New note for this lesson</Button>
        <UsageLine />
      </div>
      {notes.length === 0 ? (
        <EmptyState icon={<NotebookPen className="h-6 w-6" />} title="No notes for this lesson yet" description="Write the main ideas in your own words. Only you can see your notes." />
      ) : (
        <ul className="space-y-2">
          {notes.map((n) => (
            <li key={n.id}>
              <button type="button" onClick={() => onOpenNote(n.id)} className="w-full rounded-xl border border-ink-200 bg-surface p-4 text-left transition hover:border-brand-300">
                <p className="font-semibold">{n.title}</p>
                <p className="mt-1 line-clamp-2 text-sm text-ink-500">{n.body || 'Empty note'}</p>
                <p className="mt-1 text-xs text-ink-400">{fromNow(n.updated_at)}</p>
              </button>
            </li>
          ))}
        </ul>
      )}
      <ButtonLink to="/learn/notes" variant="ghost" size="sm">All my notes</ButtonLink>
    </div>
  );
}

/** The teacher's Key points, shown at the end of the lesson. */
export function KeyPointsBox({ text, lessonTitle, courseId, lessonId, canCopy, onCopied }: {
  text: string; lessonTitle: string; courseId: string; lessonId: string; canCopy: boolean; onCopied: (noteId: string) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    const { data, error } = await supabase.from('student_notes')
      .insert({ course_id: courseId, lesson_id: lessonId, title: `Key points: ${lessonTitle}`.slice(0, 120), body: text })
      .select('id').single();
    setBusy(false);
    if (error) { toast.error('Could not copy', error.message); return; }
    void qc.invalidateQueries({ queryKey: ['lesson-notes', lessonId] });
    void qc.invalidateQueries({ queryKey: ['notes'] });
    void qc.invalidateQueries({ queryKey: ['notes-usage'] });
    toast.success('Copied to your notes', 'Add your own words to it.');
    onCopied(data.id);
  };
  return (
    <section className="mt-10 rounded-2xl border border-sun-200 bg-sun-50/60 p-5 dark:border-sun-900/40 dark:bg-sun-950/20" aria-labelledby="key-points-h" data-testid="key-points">
      <h2 id="key-points-h" className="flex items-center gap-2 text-lg font-bold"><Lightbulb className="h-5 w-5 text-sun-600" />Key points</h2>
      <p className="mt-3 whitespace-pre-wrap leading-relaxed text-ink-800">{text}</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <ListenButton text={`Key points. ${text}`} />
        {canCopy && <Button size="sm" variant="secondary" loading={busy} leftIcon={<ClipboardCopy className="h-4 w-4" />} onClick={() => void copy()}>Copy to my notes</Button>}
      </div>
    </section>
  );
}
