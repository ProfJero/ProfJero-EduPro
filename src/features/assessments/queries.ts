import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchLearnerWork } from '@/features/learning/learnerWork';
import { useAuth } from '@/features/authentication/AuthProvider';

export type AssessmentRow = {
  id: string; title: string; instructions: string; kind: string; course_id: string | null; class_id: string | null; opens_at: string | null; closes_at: string | null;
  duration_minutes: number | null; pass_mark_pct: number; max_attempts: number; results_visibility: string; status: string; created_by: string;
  course: { title: string } | null; cls: { name: string } | null;
};
export const ASSESSMENT_SELECT = 'id, title, instructions, kind, course_id, class_id, opens_at, closes_at, duration_minutes, pass_mark_pct, max_attempts, results_visibility, status, created_by, course:courses(title), cls:school_classes(name)';

export function useMyAssessments() {
  const { user } = useAuth();
  const qc = useQueryClient();
  return useQuery({
    queryKey: ['my-assessments', user?.id],
    enabled: Boolean(user),
    queryFn: async () => (await fetchLearnerWork(qc, user!.id)).assessments as (AssessmentRow & {
      attempts: { id: string; assessment_id: string; status: string; attempt_no: number; started_at: string; submitted_at: string | null; deadline_at: string | null }[];
      open: { id: string; assessment_id: string; status: string; attempt_no: number; started_at: string; submitted_at: string | null; deadline_at: string | null } | null;
      best: { attempt_id: string; assessment_id: string; score: number; max_score: number; percentage: number; passed: boolean; pending_manual: boolean } | null;
    })[],
  });
}
export type MyAssessment = NonNullable<ReturnType<typeof useMyAssessments>['data']>[number];

export function assessmentWindow(a: Pick<AssessmentRow, 'opens_at' | 'closes_at'>, now = Date.now()) {
  if (a.opens_at && new Date(a.opens_at).getTime() > now) return 'not_open' as const;
  if (a.closes_at && new Date(a.closes_at).getTime() <= now) return 'closed' as const;
  return 'open' as const;
}
