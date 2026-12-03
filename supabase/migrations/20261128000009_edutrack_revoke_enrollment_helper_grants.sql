-- ============================================================================
-- EduTrack QA Follow-Up Migration: Revoke Direct Client Execute on Internal
-- Enrollment & Makeup Attendance Helper Functions
--
-- Purpose:
-- Databases that already applied 20261128000008 before permissions hardening
-- need a forward migration so Supabase CLI executes these REVOKE statements.
-- ============================================================================

REVOKE ALL ON FUNCTION public.is_student_enrolled_in_group(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_approved_makeup_for_date(UUID, UUID, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_student_attend_group_on_date(UUID, UUID, DATE) FROM PUBLIC, anon, authenticated;
