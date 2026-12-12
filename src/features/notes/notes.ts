import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/features/authentication/AuthProvider';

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
  return useQuery({
    // An editor must open the server's latest copy: a cached one can predate a save that just finished.
    queryKey: ['note', id], enabled: Boolean(id), staleTime: 0, refetchOnMount: 'always',
    queryFn: async () => {
      const { data, error } = await supabase.from('student_notes').select(`${NOTE_LIST_COLS}, body`).eq('id', id!).maybeSingle();
      if (error) throw error;
      return data as Note | null;
    },
  });
}

export const fmt = (n: number) => n.toLocaleString('en-GB');
