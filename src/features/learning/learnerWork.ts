import type { QueryClient } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';

/** Phase 0.4: one `learner_work` call fills the assignments, assessments and activity caches. */
export type LearnerWork = { assignments: unknown[]; assessments: unknown[]; activity: { created_at: string; kind: string }[] };
let inflight: { uid: string; at: number; p: Promise<LearnerWork> } | null = null;

export function fetchLearnerWork(qc: QueryClient, uid: string): Promise<LearnerWork> {
  if (inflight && inflight.uid === uid && Date.now() - inflight.at < 3000) return inflight.p;
  const p = (async () => {
    const w = unwrap(await supabase.rpc('learner_work')) as unknown as LearnerWork;
    qc.setQueryData(['my-assignments', uid], w.assignments);
    qc.setQueryData(['my-assessments', uid], w.assessments);
    qc.setQueryData(['activity-14', uid], w.activity);
    return w;
  })();
  inflight = { uid, at: Date.now(), p };
  return p;
}
