import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchLearnerWork } from '@/features/learning/learnerWork';
import { useAuth } from '@/features/authentication/AuthProvider';

export type AssignmentRow = {
  id: string; title: string; instructions: string; due_at: string | null; allow_late: boolean; max_marks: number; submission_types: string[];
  attachments: { title: string; url: string }[]; status: string; course_id: string | null; class_id: string | null; created_by: string; created_at: string;
  course: { title: string } | null; cls: { name: string } | null;
};
export type SubmissionRow = { id: string; assignment_id: string; status: string; text_response: string | null; link_url: string | null; submitted_at: string | null; is_late: boolean; revision: number; updated_at: string };
export type GradeRow = { submission_id: string; score: number; feedback: string | null; rubric_scores: Record<string, number>; graded_at: string };
export const ASSIGNMENT_SELECT = 'id, title, instructions, due_at, allow_late, max_marks, submission_types, attachments, status, course_id, class_id, created_by, created_at, course:courses(title), cls:school_classes(name)';

export function useMyAssignments() {
  const { user } = useAuth();
  const qc = useQueryClient();
  return useQuery({
    queryKey: ['my-assignments', user?.id],
    enabled: Boolean(user),
    queryFn: async () => (await fetchLearnerWork(qc, user!.id)).assignments as (AssignmentRow & { submission: SubmissionRow | null; grade: GradeRow | null })[],
  });
}
export type MyAssignment = NonNullable<ReturnType<typeof useMyAssignments>['data']>[number];
export const isPending = (a: MyAssignment) => !a.submission || a.submission.status === 'draft' || a.submission.status === 'returned';
