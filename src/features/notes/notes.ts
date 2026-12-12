import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/features/authentication/AuthProvider';
import { rememberedOn } from '@/lib/features';
import { offlineCopy } from '@/lib/offline/store';
import { isOnline } from '@/lib/connection';

export type NoteListRow = { id: string; title: string; course_id: string | null; lesson_id: string | null; course_title: string | null; updated_at: string };
export type Note = NoteListRow & { body: string };
export type NotesUsage = { used: number; max_total: number; max_note: number; enabled: boolean };

export const NOTE_LIST_COLS = 'id, title, course_id, lesson_id, course_title, updated_at';

/** Where a note belongs, in words. A course that was removed keeps its name. */
export function noteWhere(n: Pick<NoteListRow, 'course_id' | 'course_title'>) {
  if (n.course_id) return n.course_title ?? 'Course';
  if (n.course_title) return `From a removed course: ${n.course_title}`;
  return 'General note';
}

export function useNotesUsage(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['notes-usage', user?.id], enabled: Boolean(user) && enabled, staleTime: 30_000,
    queryFn: async () => { const { data, error } = await supabase.rpc('my_notes_usage'); if (error) throw error; return data as unknown as NotesUsage; },
  });
}

export function useNote(id: string | null | undefined) {
  const { user } = useAuth();
  return useQuery({
    // An editor must open the server's latest copy: a cached one can predate a save that just finished.
    queryKey: ['note', id], enabled: Boolean(id), staleTime: 0, refetchOnMount: 'always',
    // 3.1: runs once even offline, so a note opened before can be opened again from the phone.
    networkMode: 'offlineFirst',
    queryFn: async () => {
      const offline = Boolean(user) && rememberedOn('offline_mode');
      try {
        const { data, error } = await supabase.from('student_notes').select(`${NOTE_LIST_COLS}, body`).eq('id', id!).maybeSingle();
        if (error) throw error;
        if (offline) { if (data) void offlineCopy.put(user!.id, 'note', id!, data); else void offlineCopy.remove(user!.id, 'note', id!); }
        return data as Note | null;
      } catch (e) {
        const copy = offline && !isOnline() ? await offlineCopy.get<Note>(user!.id, 'note', id!) : null;
        if (copy) return copy;
        throw e;
      }
    },
  });
}

/** 3.1: note editors open right now (the background sync leaves their drafts to them). */
export const openNoteDrafts = new Set<string>();
/** What a note editor keeps on the phone until the server has it. */
export type NoteDraft = { title: string; body: string; at: number; id?: string | null; base?: string | null; courseId?: string | null; lessonId?: string | null; sync?: boolean };
export type SyncResult = { id: string; updated_at: string; conflict: boolean; kept?: 'phone' | 'other'; copy_id?: string; restored?: boolean };
/** Saves with a conflict check: if the note changed elsewhere, the newest edit wins and the other becomes a "(conflict copy)". */
export async function saveNoteSynced(d: NoteDraft, title: string) {
  const { data, error } = await (supabase.rpc as unknown as (fn: string, a: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>)('save_note_synced', {
    p_id: d.id ?? null, p_base: d.base ?? null, p_title: title, p_body: d.body, p_edited_at: new Date(d.at).toISOString(), p_course: d.courseId ?? null, p_lesson: d.lessonId ?? null,
  });
  if (error) throw error;
  return data as SyncResult;
}

export const fmt = (n: number) => n.toLocaleString('en-GB');
