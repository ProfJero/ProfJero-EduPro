import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useFeature } from '@/lib/features';
import { call } from '@/features/challenges/api';

/** 2.7 Live class activities. Every call is an RPC; answers go to the server, which tells a teacher-only
 *  Realtime channel. Realtime is used only on the live pages, and only while an activity runs. */
export type Kind = 'quick' | 'quiz' | 'exit';
export type ItemType = 'choice' | 'true_false' | 'short' | 'scale' | 'text';
export type Totals = { total: number; correct?: number; counts: Record<string, number> };
export type QuizOption = { id: string; label: string };
export type LiveItem = {
  index: number; type: ItemType; prompt: string; options?: (string | QuizOption)[];
  correct_choice?: string | null; totals?: Totals; question_id?: string;
};
export type LiveState = {
  id: string; class_id: string; kind: Kind; title: string; teacher: boolean; running: boolean;
  index: number; count: number; revealed: boolean; items: LiveItem[];
  shown?: string | null; keep_results?: boolean; ends_at?: string; started_at?: string; students?: number;
  mine?: Record<string, { choice?: string; text?: string; correct?: boolean | null }>;
};
export type LiveAnswer = { user_id: string; name: string; choice: string | null; text: string | null; correct: boolean | null };
export type Recent = { id: string; kind: Kind; title: string; started_at: string; running: boolean; keep_results: boolean; students: number };

export const KIND_LABEL: Record<Kind, string> = { quick: 'Quick question', quiz: 'Live quiz', exit: 'Exit ticket' };
export { call };

/** The key a choice is counted under: option index for quick/exit, option id for the quiz. */
export const choiceKey = (o: string | QuizOption, i: number) => (typeof o === 'string' ? String(i) : o.id);
export const choiceLabel = (o: string | QuizOption) => (typeof o === 'string' ? o : o.label);

export function useLiveState(id?: string) {
  return useQuery({
    queryKey: ['live-state', id], enabled: Boolean(id), staleTime: 0, refetchOnMount: 'always', retry: false,
    queryFn: () => call<LiveState>('live_state', { p_id: id }),
  });
}

/** The class page's Join banner: one small request, only while the switch is on. */
export function useRunningInClass(classId?: string) {
  const { on } = useFeature('live_activities');
  return useQuery({
    queryKey: ['live-running', classId], enabled: on && Boolean(classId), staleTime: 30_000,
    queryFn: () => call<{ id: string; kind: Kind; title: string } | null>('live_running_in_class', { p_class: classId }),
  });
}

/** Subscribes to a private broadcast channel while `active`; the server decides who may listen. */
export function useLiveChannel(topic: string | null, active: boolean, onEvent: (event: string, payload: Record<string, unknown>) => void) {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => {
    if (!topic || !active) return;
    const ch = supabase.channel(topic, { config: { private: true } })
      .on('broadcast', { event: '*' }, (m) => handler.current(m.event, (m.payload ?? {}) as Record<string, unknown>))
      .subscribe();
    return () => { void supabase.removeChannel(ch); };
  }, [topic, active]);
}
