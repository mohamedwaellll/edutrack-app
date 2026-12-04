-- =========================================================================
-- EduTrack Migration (2026-12-04)
-- Restore standard Supabase server-only service_role grants on public schema
-- so server-side Edge Functions (invite-teacher, invite-portal-user) can
-- verify caller admin profiles and provision/link invited accounts.
-- Does NOT grant any privilege to anon or authenticated.
-- =========================================================================

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role;
