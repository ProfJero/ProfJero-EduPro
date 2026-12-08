-- Make every environment treat new tables the way production does.
-- Production gives signed-in users and visitors NO automatic read/write access to new tables in
-- `public` (a project setting, not a migration), while a fresh local or staging project grants it.
-- That difference hid a missing GRANT in 20261208000300 until it reached production (fixed in
-- 20261208000500). With the same default everywhere, a new table without an explicit GRANT fails
-- the tests locally instead of failing for learners. In production this statement changes nothing.
-- Rule from now on: every new table states its grants explicitly (see docs/ARCHITECTURE.md).
alter default privileges for role postgres in schema public
  revoke select, insert, update, delete on tables from anon, authenticated, service_role;
