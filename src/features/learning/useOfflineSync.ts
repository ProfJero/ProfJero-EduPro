import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useToast } from '@/components/ui';
import { useAuth } from '@/features/authentication/AuthProvider';
import { dequeue, offlineCopy, readHandIns, readIndex, readQueue, removeHandIn, setOfflineQuiz, listOfflineQuizzes } from '@/lib/offline/store';
import { warmOfflinePages } from '@/lib/offline/warmPages';
import { rememberedOn } from '@/lib/features';
import { deriveTitle } from '@/features/notes/NoteEditor';
import { openNoteDrafts, saveNoteSynced, type NoteDraft } from '@/features/notes/notes';
import { isOnline } from '@/lib/connection';

const isNetwork = (m: string) => /fetch|network|load failed|timed? ?out/i.test(m);
type LooseRpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
const rpc = (fn: string, args: Record<string, unknown>) => (supabase.rpc.bind(supabase) as unknown as LooseRpc)(fn, args);

/**
 * Replays what was done offline when the app opens or the connection returns (no polling):
 * lesson completions (idempotent RPC), and with Offline mode on (3.1) practice quizzes and daily challenges
 * handed in offline, and notes edited offline (saved with a conflict check).
 */
export function useOfflineSync() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const toastNow = useToast();
  const toastRef = useRef(toastNow);
  toastRef.current = toastNow;
  const uid = user?.id;
  useEffect(() => {
    if (!uid) return;
    const toast = {
      success: (t: string, b?: string) => toastRef.current.success(t, b),
      error: (t: string, b?: string) => toastRef.current.error(t, b),
      info: (t: string, b?: string) => toastRef.current.info(t, b),
    };
    let running = false;
    const flush = async () => {
      if (!isOnline() || running) return;
      running = true;
      try {
        await flushCompletions(uid);
        if (rememberedOn('offline_mode')) {
          await flushHandIns(uid);
          await flushNotes(uid);
        }
      } finally { running = false; }
    };

    const flushCompletions = async (u: string) => {
      let changed = false;
      for (const lessonId of readQueue(u)) {
        const { error } = await supabase.rpc('complete_lesson', { p_lesson: lessonId });
        // Remove on success, or on a permanent rule error (it will never succeed offline-queued).
        if (!error || !/fetch|network/i.test(error.message)) {
          dequeue(u, lessonId);
          changed = true;
        }
      }
      if (changed) {
        void qc.invalidateQueries({ queryKey: ['progress'] });
        void qc.invalidateQueries({ queryKey: ['my-courses'] });
      }
    };

    const flushHandIns = async (u: string) => {
      for (const h of readHandIns(u)) {
        if (h.kind === 'attempt') {
          // Answers kept on the phone by the attempt page, then the hand-in itself.
          let answers: Record<string, unknown> = {}; let events: unknown[] = [];
          try { answers = JSON.parse(localStorage.getItem(`pje:attempt:${h.id}`) ?? '{}'); } catch { /* ignore */ }
          try { events = JSON.parse(localStorage.getItem(`pje:attempt-events:${h.id}`) ?? '[]'); } catch { /* ignore */ }
          if (Object.keys(answers).length || events.length) {
            const s = await rpc('save_progress', { p_attempt: h.id, p_answers: answers, p_events: events.slice(0, 50) });
            if (s.error && isNetwork(s.error.message)) return;
          }
          const r = await rpc('submit_attempt', { p_attempt: h.id });
          if (r.error && isNetwork(r.error.message)) return;
          for (const k of [`pje:attempt:${h.id}`, `pje:attempt-events:${h.id}`, `pje:attempt-answer:${h.id}`]) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
          removeHandIn(u, 'attempt', h.id);
          void offlineCopy.remove(u, 'attempt', h.id);
          const quiz = (await listOfflineQuizzes(u)).find((q) => q.attemptId === h.id);
          if (quiz) await setOfflineQuiz(u, { assessmentId: quiz.assessmentId, remove: true });
          void qc.invalidateQueries({ queryKey: ['attempt', h.id] });
          void qc.invalidateQueries({ queryKey: ['my-assessments'] });
          if (r.error) toast.error(`“${h.title}” could not be handed in`, r.error.message);
          else toast.success(`“${h.title}” handed in`, 'Your answers reached your teacher. Open it to see your marks.');
        } else {
          const r = await rpc('submit_daily_challenge', { p_id: h.id, p_answers: h.answers, p_offline: true });
          if (r.error && isNetwork(r.error.message)) return;
          removeHandIn(u, 'challenge', h.id);
          void offlineCopy.remove(u, 'challenge', h.id);
          if (r.data) qc.setQueryData(['challenge', h.id], r.data);
          void qc.invalidateQueries({ queryKey: ['my-challenges'] });
          void qc.invalidateQueries({ queryKey: ['challenge-board'] });
          const late = (r.data as { late?: boolean } | null)?.late;
          if (r.error) toast.error(`“${h.title}” could not be handed in`, r.error.message);
          else if (late) toast.info(`“${h.title}” saved as practice`, 'It reached us after the challenge closed, so it has no points or board place.');
          else toast.success(`“${h.title}” handed in`, 'Your daily challenge counted.');
        }
      }
    };

    const flushNotes = async (u: string) => {
      const prefix = `pje:note-draft:${u}:`;
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith(prefix)) keys.push(k); }
      let changed = false;
      for (const k of keys) {
        if (openNoteDrafts.has(k)) continue; // an open editor saves its own note
        let d: NoteDraft | null = null;
        try { d = JSON.parse(localStorage.getItem(k) ?? 'null') as NoteDraft | null; } catch { /* ignore */ }
        if (!d || !d.sync || (!d.title.trim() && !d.body.trim())) continue;
        try {
          const r = await saveNoteSynced(d, d.title.trim() || deriveTitle(d.body) || 'Untitled note');
          localStorage.removeItem(k);
          changed = true;
          if (r.conflict) toast.info('A note also changed on another device', r.kept === 'phone'
            ? 'Your newer version is kept. The other version is saved as a “(conflict copy)” note.'
            : 'The newer version from the other device is kept. Yours is saved as a “(conflict copy)” note.');
        } catch (e) {
          if (isNetwork((e as Error).message ?? '')) return;
          // A rule error (e.g. the notes limit): keep the draft; the editor shows it when the note is opened.
        }
      }
      if (changed) {
        void qc.invalidateQueries({ queryKey: ['notes'] });
        void qc.invalidateQueries({ queryKey: ['note'] });
        void qc.invalidateQueries({ queryKey: ['notes-usage'] });
      }
    };

    void flush();
    // Students with downloads keep the offline pages' code on the phone, also after an app update (a few seconds after
    // start, so it never slows the first page; afterwards these files come from the phone, not the network).
    const warm = window.setTimeout(() => {
      if (!rememberedOn('offline_mode')) return;
      void Promise.all([readIndex(uid), listOfflineQuizzes(uid)]).then(([d, q]) => { if (d.length || q.length) warmOfflinePages(); });
    }, 5000);
    window.addEventListener('online', flush);
    return () => { window.removeEventListener('online', flush); window.clearTimeout(warm); };
  }, [uid, qc]);
}
