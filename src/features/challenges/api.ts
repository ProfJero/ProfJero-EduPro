import { useQuery } from '@tanstack/react-query';
import { supabase, toAppError } from '@/lib/supabase';
import { useFeature } from '@/lib/features';
import type { AttemptQuestion } from '@/features/assessments/AttemptPage';

/** 2.1 Daily challenges — every call is an RPC; marking and the answer keys stay on the server. */
type LooseRpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
const rpc = async <T,>(fn: string, args: Record<string, unknown> = {}): Promise<T> => {
  const r = await (supabase.rpc.bind(supabase) as unknown as LooseRpc)(fn, args);
  if (r.error) throw toAppError(r.error);
  return r.data as T;
};
export const call = rpc;

export type TodayChallenge = { id: string; title: string; class_id: string; class_name: string; opens_at: string; closes_at: string; questions: number; open: boolean; done: boolean; correct: number | null; total: number | null };
export type MyChallenges = { enabled: boolean; streak?: number; today?: TodayChallenge[]; revision_due?: number };
export type ChallengeQuestion = AttemptQuestion & { correct?: boolean; answer?: Record<string, unknown> | null };
export type ChallengePayload = {
  id: string; title: string; class_id?: string; closes_at?: string; submitted: boolean;
  correct?: number; total?: number; points?: number; streak?: number; answers_open?: boolean; answers_open_at?: string;
  /** 3.1: handed in offline and reached the server after close (practice only). */ late?: boolean;
  /** 3.1: loaded from the copy on this phone. */ offline_copy?: boolean;
  questions: (Omit<ChallengeQuestion, 'response' | 'marks'> & { response?: Record<string, unknown> | null })[];
};
export type BoardRow = { rank: number; name: string; points: number; days: number; me: boolean; hidden: boolean };
export type Board = { week_start: string; players: number; top: BoardRow[]; me: { rank: number; points: number; days: number } | null; hide_name: boolean };
export type ClassChallenge = { id: string; title: string; day: string; opens_at: string; closes_at: string; questions: number; bank_id: string | null; taken: number; average: number | null };
export type ClassChallenges = { emails_off: boolean; students: number; challenges: ClassChallenge[] };
export type EmailPref = { available: boolean; status: 'off' | 'pending' | 'on'; email: string | null; hide_name: boolean };

/** Home cards (daily challenge, revision count): one small request, only while either switch is on. */
export function useMyChallenges() {
  const challenges = useFeature('daily_challenges');
  const revision = useFeature('revision');
  return useQuery({ queryKey: ['my-challenges'], enabled: challenges.on || revision.on, staleTime: 60_000, queryFn: () => rpc<MyChallenges>('my_daily_challenges') });
}
export function useBoard(classId: string, enabled = true) {
  return useQuery({ queryKey: ['challenge-board', classId], enabled, queryFn: () => rpc<Board>('challenge_leaderboard', { p_class: classId }) });
}
export function useClassChallenges(classId: string) {
  return useQuery({ queryKey: ['class-challenges', classId], queryFn: () => rpc<ClassChallenges>('class_daily_challenges', { p_class: classId }) });
}
export function useEmailPref(enabled = true) {
  return useQuery({ queryKey: ['challenge-email'], enabled, queryFn: () => rpc<EmailPref>('my_challenge_email') });
}

/** "23rd" */
export function ordinal(n: number) {
  const s = ['th', 'st', 'nd', 'rd']; const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

/** The Gmail account challenge emails come from (GMAIL_USER in Cloudflare). Shown so learners can add it to their contacts. */
export const SENDER_EMAIL = 'profjero.edupro.notify@gmail.com';
