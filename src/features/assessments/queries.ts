import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchLearnerWork } from '@/features/learning/learnerWork';
import { useAuth } from '@/features/authentication/AuthProvider';

export type AssessmentRow = {
  id: string; title: string; instructions: string; kind: string; course_id: string | null; class_id: string | null; opens_at: string | null; closes_at: string | null;
  duration_minutes: number | null; pass_mark_pct: number; max_attempts: number; results_visibility: string; status: string; created_by: string;
  course: { title: string } | null; cls: { name: string } | null;
  /** 3.1: a practice quiz that can be answered offline. */ offline_ok?: boolean;
  /** 1.8a: the teacher's integrity choices (applied only while the switch is on). */
  integrity?: Record<string, unknown> | null;
  /** 2.6 mock exams */
  mock?: boolean; sections?: { title: string; instructions?: string; pool_size?: number | null; best?: number | null }[] | null; results_release_at?: string | null;
};
export const ASSESSMENT_SELECT = 'id, title, instructions, kind, course_id, class_id, opens_at, closes_at, duration_minutes, pass_mark_pct, max_attempts, results_visibility, status, created_by, integrity, mock, sections, results_release_at, offline_ok, course:courses(title), cls:school_classes(name)';

export function useMyAssessments() {
  const { user } = useAuth();
  const qc = useQueryClient();
  return useQuery({
    queryKey: ['my-assessments', user?.id],
    enabled: Boolean(user),
    queryFn: async () => (await fetchLearnerWork(qc, user!.id)).assessments as (AssessmentRow & {
      grant?: { extra_attempts: number; close_at: string | null; extra_minutes: number | null; reason: string } | null;
      attempts: { id: string; assessment_id: string; status: string; attempt_no: number; started_at: string; submitted_at: string | null; deadline_at: string | null; not_counted?: boolean;
        penalties?: { kind: 'deduct' | 'zero' | 'not_counted' | 'remove_attempt'; marks: number | null; reason: string; /** marks hidden until results are released */ text?: string }[] | null }[];
      /** 1.8d: attempts removed by a teacher's penalty. */
      removed_attempts?: number;
      open: { id: string; assessment_id: string; status: string; attempt_no: number; started_at: string; submitted_at: string | null; deadline_at: string | null } | null;
      best: { attempt_id: string; assessment_id: string; score: number; max_score: number; percentage: number; passed: boolean; pending_manual: boolean; raw_score?: number | null } | null;
    })[],
  });
}
export type MyAssessment = NonNullable<ReturnType<typeof useMyAssessments>['data']>[number];

/** 1.7: a student's own allowance — the assessment's attempts plus their teacher's grants, and their own deadline. */
export function allowedAttempts(a: { max_attempts: number; grant?: { extra_attempts: number } | null; removed_attempts?: number }) {
  return Math.max(0, a.max_attempts + (a.grant?.extra_attempts ?? 0) - (a.removed_attempts ?? 0));
}
export function myCloseAt(a: { closes_at: string | null; grant?: { close_at: string | null } | null }) {
  if (!a.closes_at) return null;
  const g = a.grant?.close_at;
  return g && new Date(g).getTime() > new Date(a.closes_at).getTime() ? g : a.closes_at;
}
export function myWindow(a: Pick<AssessmentRow, 'opens_at' | 'closes_at'> & { grant?: { close_at: string | null } | null }, now = Date.now()) {
  return assessmentWindow({ opens_at: a.opens_at, closes_at: myCloseAt(a) }, now);
}

export function assessmentWindow(a: Pick<AssessmentRow, 'opens_at' | 'closes_at'>, now = Date.now()) {
  if (a.opens_at && new Date(a.opens_at).getTime() > now) return 'not_open' as const;
  if (a.closes_at && new Date(a.closes_at).getTime() <= now) return 'closed' as const;
  return 'open' as const;
}
