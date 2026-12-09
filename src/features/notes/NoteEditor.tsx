import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { Alert, Button, ConfirmDialog, Field, Input, Textarea, useToast } from '@/components/ui';
import { ListenButton } from '@/components/ListenButton';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { useAuth } from '@/features/authentication/AuthProvider';
import { fmt, noteWhere, type Note } from './notes';

/** Save after this long without typing (not on every keystroke). */
export const AUTOSAVE_MS = 10_000;
type Status = 'saved' | 'dirty' | 'saving' | 'offline' | 'error' | 'empty';
type Draft = { title: string; body: string; at: number };

function readDraft(key: string): Draft | null {
  try { const d = JSON.parse(localStorage.getItem(key) ?? 'null') as Draft | null; return d && typeof d.body === 'string' ? d : null; } catch { return null; }
}
function writeDraft(key: string, d: Draft) { try { localStorage.setItem(key, JSON.stringify(d)); } catch { /* storage full or blocked */ } }
function clearDraft(key: string) { try { localStorage.removeItem(key); } catch { /* ignore */ } }

export function deriveTitle(body: string) {
  const line = body.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
}
const isNetwork = (m: string) => /fetch|network|load failed|timed? ?out/i.test(m);

/** Plain-text note editor with autosave. Unsaved text is kept on the phone until the server has it. */
export function NoteEditor({ note, courseId = null, lessonId = null, maxNote, onSaved, onDeleted, autoFocus }: {
  note: Note | null; courseId?: string | null; lessonId?: string | null; maxNote: number;
  onSaved?: (id: string) => void; onDeleted?: () => void; autoFocus?: boolean;
}) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const draftKey = `pje:note-draft:${user?.id}:${note?.id ?? `new:${lessonId ?? courseId ?? 'general'}`}`;
  const [initial] = useState(() => {
    const d = readDraft(draftKey);
    const savedAt = note ? Date.parse(note.updated_at) : 0;
    if (d && d.at > savedAt && (d.title !== (note?.title ?? '') || d.body !== (note?.body ?? ''))) return { title: d.title, body: d.body, restored: true };
    return { title: note?.title ?? '', body: note?.body ?? '', restored: false };
  });
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [status, setStatus] = useState<Status>(initial.restored ? 'dirty' : note ? 'saved' : 'empty');
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const id = useRef<string | null>(note?.id ?? null);
  const latest = useRef({ title: initial.title, body: initial.body });
  const dirty = useRef(initial.restored);
  const saving = useRef(false);
  const again = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const gone = useRef(false);
  // The parent's callback changes every render; keep it in a ref so `save` (and the leave-page flush) stays stable.
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const mounted = useRef(true);

  const save = useCallback(async (): Promise<void> => {
    window.clearTimeout(timer.current);
    if (!dirty.current || gone.current) return;
    if (saving.current) { again.current = true; return; }
    if (!navigator.onLine) { setStatus('offline'); return; }
    const snap = { ...latest.current };
    const t = snap.title.trim() || deriveTitle(snap.body) || 'Untitled note';
    if (!id.current && !snap.title.trim() && !snap.body.trim()) { dirty.current = false; setStatus('empty'); clearDraft(draftKey); return; }
    saving.current = true; setStatus('saving');
    const res = id.current
      ? await supabase.from('student_notes').update({ title: t, body: snap.body }).eq('id', id.current).select('id').single()
      : await supabase.from('student_notes').insert({ title: t, body: snap.body, course_id: courseId, lesson_id: lessonId }).select('id').single();
    saving.current = false;
    if (res.error) {
      if (isNetwork(res.error.message)) setStatus('offline');
      else { setStatus('error'); setError(res.error.message); }
    } else {
      const created = !id.current;
      id.current = res.data.id;
      setError(null);
      if (latest.current.title === snap.title && latest.current.body === snap.body) {
        dirty.current = false; setStatus('saved'); clearDraft(draftKey);
      } else {
        setStatus('dirty');
        timer.current = window.setTimeout(() => void save(), AUTOSAVE_MS);
      }
      void qc.invalidateQueries({ queryKey: ['notes'] });
      void qc.invalidateQueries({ queryKey: ['lesson-notes'] });
      void qc.invalidateQueries({ queryKey: ['notes-usage'] });
      qc.setQueryData(['note', res.data.id], (old: Note | undefined) => old ? { ...old, title: t, body: snap.body, updated_at: new Date().toISOString() } : old);
      // If the student already left this page, don't pull them back to the note.
      if (created && mounted.current) onSavedRef.current?.(res.data.id);
    }
    if (again.current) { again.current = false; void save(); }
  }, [courseId, lessonId, draftKey, qc]);

  const change = (next: { title?: string; body?: string }) => {
    latest.current = { ...latest.current, ...next };
    if (next.title !== undefined) setTitle(next.title);
    if (next.body !== undefined) setBody(next.body);
    dirty.current = true;
    setStatus(navigator.onLine ? 'dirty' : 'offline');
    writeDraft(draftKey, { ...latest.current, at: Date.now() });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), AUTOSAVE_MS);
  };

  // Save straight away when the student leaves the page, switches app, or comes back online.
  useEffect(() => {
    mounted.current = true;
    const flush = () => { if (document.visibilityState === 'hidden') void save(); };
    const online = () => { if (dirty.current) void save(); };
    const leave = () => void save();
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', leave);
    window.addEventListener('online', online);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('online', online);
      mounted.current = false;
      void save();
    };
  }, [save]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const remove = async () => {
    setDeleting(true);
    if (id.current) {
      const { error: e } = await supabase.from('student_notes').delete().eq('id', id.current);
      if (e) { setDeleting(false); toast.error('Could not delete', e.message); return; }
    }
    gone.current = true; dirty.current = false; clearDraft(draftKey);
    setDeleting(false); setConfirmDelete(false);
    void qc.invalidateQueries({ queryKey: ['notes'] });
    void qc.invalidateQueries({ queryKey: ['lesson-notes'] });
    void qc.invalidateQueries({ queryKey: ['notes-usage'] });
    toast.success('Note deleted');
    onDeleted?.();
  };

  const over = body.length > maxNote;
  const label: Record<Status, string> = { saved: 'Saved', dirty: 'Not saved yet — saves when you pause', saving: 'Saving…', offline: 'Not saved — offline. Kept on this phone.', error: 'Not saved', empty: 'Start typing — it saves by itself' };
  return (
    <div className="space-y-3" data-testid="note-editor">
      {initial.restored && <Alert tone="info">We found changes that hadn’t been saved, and put them back.</Alert>}
      {note && <p className="text-xs font-semibold uppercase tracking-wider text-ink-400">{noteWhere(note)}</p>}
      <Field label="Title">
        <Input value={title} maxLength={120} placeholder="e.g. Photosynthesis — key words" autoFocus={autoFocus}
          onChange={(e) => change({ title: e.target.value })} onBlur={() => void save()} data-testid="note-title" />
      </Field>
      <Field label="Your note" hint={<span className={cn(over && 'font-semibold text-red-700')}>{fmt(body.length)} of {fmt(maxNote)} characters</span>}>
        <Textarea value={body} rows={12} placeholder="Write the main ideas in your own words…" className="font-[inherit] leading-relaxed"
          onChange={(e) => change({ body: e.target.value })} onBlur={() => void save()} data-testid="note-body" />
      </Field>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" aria-live="polite" data-testid="note-status" data-state={status}
          className={cn('text-sm', status === 'saved' ? 'text-growth-700' : status === 'error' || status === 'offline' ? 'text-red-700' : 'text-ink-500')}>{label[status]}</p>
        <div className="flex flex-wrap items-center gap-2">
          <ListenButton text={[title, body].filter(Boolean).join('. ')} />
          {(status === 'dirty' || status === 'error' || status === 'offline') && <Button size="sm" onClick={() => void save()}>Save now</Button>}
          {(id.current || body || title) && <Button size="sm" variant="ghost" className="text-red-700" leftIcon={<Trash2 className="h-4 w-4" />} onClick={() => setConfirmDelete(true)}>Delete</Button>}
        </div>
      </div>
      <ConfirmDialog open={confirmDelete} onOpenChange={setConfirmDelete} tone="danger" confirmLabel="Delete note" loading={deleting}
        title="Delete this note?" description="It is removed for good. This cannot be undone." onConfirm={() => void remove()} />
    </div>
  );
}
