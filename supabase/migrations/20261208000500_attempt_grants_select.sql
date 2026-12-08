-- Fix for 20261208000300: production does not give new tables automatic privileges the way a
-- fresh project does, so attempt_grants had no SELECT for signed-in users and learner_work()
-- (security invoker) failed with "permission denied". Grant it explicitly; the
-- attempt_grants_read RLS policy still limits rows to the learner's own grants and to staff who
-- manage the assessment. Writes stay revoked (only security-definer functions write).
grant select on public.attempt_grants to authenticated;
