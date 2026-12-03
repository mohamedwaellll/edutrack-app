-- =========================================================================
-- EduTrack Batch 7R Migration (2026-11-28)
-- QA Hardening Closure for All 5 Field Findings:
-- 1. Optimistic concurrency control on `save_student_exam_draft` via
--    `p_expected_draft_version` (`STALE_DRAFT_VERSION` conflict handling).
-- 2. Date-scoped temporary makeup attendance (`has_approved_makeup_for_date`,
--    `can_student_attend_group_on_date`) across QR scan, manual save,
--    attendance validation trigger, teacher roster (`is_makeup`), and admin
--    makeup roster helper (`get_group_makeup_students_for_date`).
-- 3. Multi-group notifications (`notify_assignment_event`, `get_my_notifications`,
--    `publish_exam_schedule_notification`, `create_teacher_online_exam`) using
--    `public.is_student_enrolled_in_group(...)` for all active memberships.
-- 4. Idempotent bulk imports (`bulk_import_batches` + `p_idempotency_key`) and
--    uncoded/phoneless possible-duplicate `review` protection in
--    `admin_bulk_import_students`.
-- 5. End-of-term group archiving (`groups.is_archived`, `groups.archived_at`,
--    `admin_archive_group`, `admin_unarchive_group`) that preserves student
--    grades, attendance, assignments, and exam records while filtering
--    archived groups out of active enrollments, requests, and teacher views.
-- =========================================================================

-- =========================================================================
-- 1. EXAM DRAFT OPTIMISTIC CONCURRENCY CONTROL
-- =========================================================================
DROP FUNCTION IF EXISTS public.save_student_exam_draft(UUID, JSONB);
DROP FUNCTION IF EXISTS public.save_student_exam_draft(UUID, JSONB, INTEGER);

CREATE OR REPLACE FUNCTION public.save_student_exam_draft(
  p_attempt_id UUID,
  p_answers JSONB DEFAULT '{}'::jsonb,
  p_expected_draft_version INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_student RECORD;
  v_attempt public.exam_attempts%ROWTYPE;
  v_exam public.online_exams%ROWTYPE;
  v_sanitized_answers JSONB;
  v_answered_count INT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'Attempt ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'student' THEN
    RAISE EXCEPTION 'Access denied: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student FROM public.students WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Student record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_attempt
  FROM public.exam_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND OR v_attempt.student_id IS DISTINCT FROM v_student.id THEN
    RAISE EXCEPTION 'Access denied: Exam attempt does not belong to you.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_exam FROM public.online_exams WHERE id = v_attempt.exam_id FOR SHARE;

  IF v_student.status <> 'active' OR NOT public.is_student_enrolled_in_group(v_student.id, v_exam.group_id) THEN
    RAISE EXCEPTION 'Access denied: Active membership in exam group is required to save draft.' USING ERRCODE = '42501';
  END IF;

  IF v_attempt.status = 'submitted' THEN
    RETURN jsonb_build_object(
      'saved', FALSE,
      'conflict', FALSE,
      'reason', 'ALREADY_SUBMITTED',
      'status', 'submitted',
      'attempt_id', v_attempt.id,
      'submitted_at', v_attempt.submitted_at,
      'last_saved_at', v_attempt.last_saved_at,
      'draft_version', v_attempt.draft_version,
      'answers', COALESCE(v_attempt.answers, '{}'::jsonb),
      'server_now', NOW(),
      'expires_at', v_attempt.expires_at
    );
  END IF;

  IF NOW() > v_attempt.expires_at THEN
    RETURN jsonb_build_object(
      'saved', FALSE,
      'conflict', FALSE,
      'reason', 'EXPIRED',
      'status', v_attempt.status,
      'attempt_id', v_attempt.id,
      'last_saved_at', v_attempt.last_saved_at,
      'draft_version', v_attempt.draft_version,
      'answers', COALESCE(v_attempt.answers, '{}'::jsonb),
      'server_now', NOW(),
      'expires_at', v_attempt.expires_at
    );
  END IF;

  IF p_expected_draft_version IS NOT NULL
     AND p_expected_draft_version IS DISTINCT FROM COALESCE(v_attempt.draft_version, 0) THEN
    SELECT CASE
      WHEN v_attempt.answers IS NOT NULL AND jsonb_typeof(v_attempt.answers) = 'object'
        THEN (SELECT COUNT(*)::INT FROM jsonb_object_keys(v_attempt.answers))
      ELSE 0
    END INTO v_answered_count;

    RETURN jsonb_build_object(
      'saved', FALSE,
      'conflict', TRUE,
      'reason', 'STALE_DRAFT_VERSION',
      'status', v_attempt.status,
      'attempt_id', v_attempt.id,
      'last_saved_at', v_attempt.last_saved_at,
      'draft_version', v_attempt.draft_version,
      'answered_count', v_answered_count,
      'answers', COALESCE(v_attempt.answers, '{}'::jsonb),
      'server_now', NOW(),
      'expires_at', v_attempt.expires_at
    );
  END IF;

  v_sanitized_answers := public._sanitize_exam_answers(v_exam.id, p_answers);

  UPDATE public.exam_attempts
  SET answers = v_sanitized_answers,
      last_saved_at = NOW(),
      draft_version = COALESCE(draft_version, 0) + 1
  WHERE id = v_attempt.id
  RETURNING * INTO v_attempt;

  SELECT COUNT(*)::INT
  INTO v_answered_count
  FROM jsonb_object_keys(v_attempt.answers);

  RETURN jsonb_build_object(
    'saved', TRUE,
    'conflict', FALSE,
    'status', v_attempt.status,
    'attempt_id', v_attempt.id,
    'last_saved_at', v_attempt.last_saved_at,
    'draft_version', v_attempt.draft_version,
    'answered_count', v_answered_count,
    'answers', COALESCE(v_attempt.answers, '{}'::jsonb),
    'server_now', NOW(),
    'expires_at', v_attempt.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_student_exam_draft(UUID, JSONB, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_student_exam_draft(UUID, JSONB, INTEGER) TO authenticated;

-- =========================================================================
-- 2. END-OF-TERM GROUP ARCHIVING SCHEMA (BEFORE ARCHIVE-AWARE RPCS)
-- =========================================================================
ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_groups_is_archived
  ON public.groups (is_archived, lower(name));

-- =========================================================================
-- 3. DATE-SCOPED TEMPORARY MAKEUP ATTENDANCE HELPERS & ATTENDANCE RPCS
-- =========================================================================
CREATE OR REPLACE FUNCTION public.has_approved_makeup_for_date(
  p_student_id UUID,
  p_group_id UUID,
  p_date DATE
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_student_id IS NULL OR p_group_id IS NULL OR p_date IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM public.student_group_requests r
      WHERE r.student_id = p_student_id
        AND r.to_group_id = p_group_id
        AND r.request_type = 'temporary_makeup'
        AND r.status = 'approved'
        AND r.session_date = p_date
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.has_approved_makeup_for_date(UUID, UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_approved_makeup_for_date(UUID, UUID, DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.can_student_attend_group_on_date(
  p_student_id UUID,
  p_group_id UUID,
  p_date DATE
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT public.is_student_enrolled_in_group(p_student_id, p_group_id)
      OR public.has_approved_makeup_for_date(p_student_id, p_group_id, p_date);
$$;

REVOKE ALL ON FUNCTION public.can_student_attend_group_on_date(UUID, UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_student_attend_group_on_date(UUID, UUID, DATE) TO authenticated;

-- Attendance integrity trigger: accept enrolled OR date-approved temporary makeup
CREATE OR REPLACE FUNCTION public.validate_attendance_record()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  student_actual_group UUID;
  cairo_today DATE;
  cairo_now_time TIME;
  effective_date DATE;
BEGIN
  cairo_today := (NOW() AT TIME ZONE 'Africa/Cairo')::DATE;
  cairo_now_time := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;

  SELECT group_id INTO student_actual_group
  FROM public.students
  WHERE id = NEW.student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student does not exist or has no assigned group';
  END IF;

  IF NEW.group_id IS NULL THEN
    NEW.group_id := student_actual_group;
  END IF;

  IF NEW.group_id IS NULL THEN
    RAISE EXCEPTION 'Student does not exist or has no assigned group';
  END IF;

  effective_date := COALESCE(NEW.date, cairo_today);

  IF NOT public.can_student_attend_group_on_date(NEW.student_id, NEW.group_id, effective_date) THEN
    RAISE EXCEPTION 'Student does not belong to the specified group';
  END IF;

  IF NEW.status IN ('Absent', 'Excused') THEN
    NEW.check_in_time := NULL;
  ELSIF NEW.status IN ('Present', 'Late') THEN
    IF TG_OP = 'UPDATE' THEN
      IF OLD.check_in_time IS NOT NULL AND OLD.status IN ('Present', 'Late') THEN
        NEW.check_in_time := OLD.check_in_time;
      ELSIF NEW.check_in_time IS NULL AND OLD.check_in_time IS NOT NULL THEN
        NEW.check_in_time := OLD.check_in_time;
      ELSIF NEW.check_in_time IS NULL THEN
        IF effective_date = cairo_today THEN
          NEW.check_in_time := cairo_now_time;
        ELSE
          NEW.check_in_time := NULL;
        END IF;
      ELSIF effective_date <> cairo_today AND NEW.check_in_time = cairo_now_time THEN
        NEW.check_in_time := NULL;
      END IF;
    ELSE
      IF NEW.check_in_time IS NULL THEN
        IF effective_date = cairo_today THEN
          NEW.check_in_time := cairo_now_time;
        ELSE
          NEW.check_in_time := NULL;
        END IF;
      ELSIF effective_date <> cairo_today AND NEW.check_in_time = cairo_now_time THEN
        NEW.check_in_time := NULL;
      END IF;
    END IF;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.scanned_by := auth.uid();
  END IF;

  IF TG_OP = 'UPDATE' AND (NEW.scan_method IS NULL OR NEW.scan_method = '') THEN
    NEW.scan_method := OLD.scan_method;
  ELSIF NEW.scan_method IS NULL OR NEW.scan_method = '' THEN
    NEW.scan_method := 'manual';
  END IF;

  RETURN NEW;
END;
$$;

-- Admin QR Check-In: allow approved temporary makeup on v_today
CREATE OR REPLACE FUNCTION public.record_qr_attendance(
  p_qr_hash TEXT,
  p_group_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_student RECORD;
  v_today DATE;
  v_now_time TIME;
  v_existing RECORD;
  v_result RECORD;
  v_has_any_group BOOLEAN := FALSE;
  v_is_makeup BOOLEAN := FALSE;
  v_group_archived BOOLEAN := FALSE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Only administrators can record QR attendance';
  END IF;

  IF p_group_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_REQUIRED',
      'message', 'A target class group is required before scanning'
    );
  END IF;

  SELECT COALESCE(is_archived, FALSE) INTO v_group_archived
  FROM public.groups
  WHERE id = p_group_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_NOT_FOUND',
      'message', 'Selected class group was not found'
    );
  END IF;

  IF v_group_archived THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_ARCHIVED',
      'message', 'Cannot record attendance for an archived class group'
    );
  END IF;

  IF p_qr_hash IS NULL OR trim(p_qr_hash) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'EMPTY_TOKEN',
      'message', 'QR code token cannot be empty'
    );
  END IF;

  v_today := (NOW() AT TIME ZONE 'Africa/Cairo')::DATE;
  v_now_time := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;

  SELECT id, full_name, student_code, group_id, status
  INTO v_student
  FROM public.students
  WHERE qr_code_hash = trim(p_qr_hash);

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_TOKEN',
      'message', 'No student found matching this QR code'
    );
  END IF;

  v_has_any_group := (
    v_student.group_id IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM public.student_group_enrollments e WHERE e.student_id = v_student.id
    )
    OR public.has_approved_makeup_for_date(v_student.id, p_group_id, v_today)
  );

  IF NOT v_has_any_group THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'STUDENT_UNASSIGNED',
      'message', format('Student "%s" is not assigned to any class group', v_student.full_name)
    );
  END IF;

  IF v_student.status <> 'active' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INACTIVE_STUDENT',
      'message', format('Student "%s" is not active (status: %s)', v_student.full_name, v_student.status)
    );
  END IF;

  IF NOT public.can_student_attend_group_on_date(v_student.id, p_group_id, v_today) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_MISMATCH',
      'message', format('Student "%s" belongs to a different class group', v_student.full_name)
    );
  END IF;

  v_is_makeup := NOT public.is_student_enrolled_in_group(v_student.id, p_group_id);

  SELECT id, student_id, group_id, status, check_in_time, scan_method, scanned_by
  INTO v_existing
  FROM public.attendance
  WHERE student_id = v_student.id
    AND group_id = p_group_id
    AND date = v_today;

  IF FOUND THEN
    IF v_existing.status IN ('Present', 'Late') THEN
      RETURN jsonb_build_object(
        'success', true,
        'code', 'ALREADY_RECORDED',
        'message', format('Already recorded today for %s at %s (%s)', v_student.full_name, substring(v_existing.check_in_time::text from 1 for 5), v_existing.status),
        'attendance', jsonb_build_object(
          'id', v_existing.id,
          'student_id', v_existing.student_id,
          'student_name', v_student.full_name,
          'student_code', v_student.student_code,
          'group_id', v_existing.group_id,
          'status', v_existing.status,
          'check_in_time', substring(v_existing.check_in_time::text from 1 for 5),
          'date', v_today,
          'method', v_existing.scan_method,
          'is_makeup', v_is_makeup
        )
      );
    ELSE
      RETURN jsonb_build_object(
        'success', false,
        'code', 'CONFLICT_EXISTS',
        'message', format('Student %s was previously marked as "%s" today. Please use manual attendance to adjust this status.', v_student.full_name, v_existing.status)
      );
    END IF;
  END IF;

  INSERT INTO public.attendance (
    student_id,
    group_id,
    date,
    status,
    check_in_time,
    scan_method,
    scanned_by
  )
  VALUES (
    v_student.id,
    p_group_id,
    v_today,
    'Present',
    v_now_time,
    'qr',
    auth.uid()
  )
  ON CONFLICT (student_id, group_id, date) DO NOTHING
  RETURNING id, student_id, group_id, date, status, check_in_time, scan_method
  INTO v_result;

  IF v_result.id IS NOT NULL THEN
    BEGIN
      INSERT INTO public.activity_logs (title, description, type)
      VALUES (
        'QR Check-In',
        format('%s checked in via QR scanner (%s)', v_student.full_name, v_student.student_code),
        'schedule'
      );
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    RETURN jsonb_build_object(
      'success', true,
      'code', 'RECORDED',
      'message', format('Check-in confirmed for %s at %s', v_student.full_name, substring(v_result.check_in_time::text from 1 for 5)),
      'attendance', jsonb_build_object(
        'id', v_result.id,
        'student_id', v_result.student_id,
        'student_name', v_student.full_name,
        'student_code', v_student.student_code,
        'group_id', v_result.group_id,
        'status', v_result.status,
        'check_in_time', substring(v_result.check_in_time::text from 1 for 5),
        'date', v_today,
        'method', 'qr',
        'is_makeup', v_is_makeup
      )
    );
  END IF;

  SELECT id, student_id, group_id, status, check_in_time, scan_method, scanned_by
  INTO v_existing
  FROM public.attendance
  WHERE student_id = v_student.id
    AND group_id = p_group_id
    AND date = v_today;

  IF FOUND THEN
    IF v_existing.status IN ('Present', 'Late') THEN
      RETURN jsonb_build_object(
        'success', true,
        'code', 'ALREADY_RECORDED',
        'message', format('Already recorded today for %s at %s (%s)', v_student.full_name, substring(v_existing.check_in_time::text from 1 for 5), v_existing.status),
        'attendance', jsonb_build_object(
          'id', v_existing.id,
          'student_id', v_existing.student_id,
          'student_name', v_student.full_name,
          'student_code', v_student.student_code,
          'group_id', v_existing.group_id,
          'status', v_existing.status,
          'check_in_time', substring(v_existing.check_in_time::text from 1 for 5),
          'date', v_today,
          'method', v_existing.scan_method,
          'is_makeup', v_is_makeup
        )
      );
    ELSE
      RETURN jsonb_build_object(
        'success', false,
        'code', 'CONFLICT_EXISTS',
        'message', format('Student %s was previously marked as "%s" today. Please use manual attendance to adjust this status.', v_student.full_name, v_existing.status)
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'code', 'ERROR',
    'message', 'Unable to resolve attendance state for student'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_qr_attendance(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_qr_attendance(TEXT, UUID) TO authenticated;

-- Teacher Group Attendance Roster: include date-approved makeup students with is_makeup = true
CREATE OR REPLACE FUNCTION public.get_teacher_group_attendance(
  p_group_id UUID,
  p_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_teacher_id UUID;
  v_group_name TEXT;
  v_target_date DATE;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  v_target_date := COALESCE(p_date, (NOW() AT TIME ZONE 'Africa/Cairo')::DATE);

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Unauthorized: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Teacher record not linked to this account.' USING ERRCODE = '42501';
  END IF;

  SELECT name INTO v_group_name
  FROM public.groups
  WHERE id = p_group_id
    AND teacher_id = v_teacher_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: You are not currently assigned to this group.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'student_id', st.id,
        'student_name', st.full_name,
        'student_code', st.student_code,
        'group_id', p_group_id,
        'group_name', v_group_name,
        'attendance_id', a.id,
        'status', COALESCE(a.status::TEXT, 'Not marked'),
        'check_in_time', CASE WHEN a.check_in_time IS NOT NULL THEN substring(a.check_in_time::TEXT from 1 for 5) ELSE NULL END,
        'date', v_target_date,
        'is_makeup', NOT public.is_student_enrolled_in_group(st.id, p_group_id)
      )
      ORDER BY (NOT public.is_student_enrolled_in_group(st.id, p_group_id)) ASC, st.full_name ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.students st
  LEFT JOIN public.attendance a
    ON a.student_id = st.id
   AND a.group_id = p_group_id
   AND a.date = v_target_date
  WHERE public.can_student_attend_group_on_date(st.id, p_group_id, v_target_date)
    AND st.status = 'active';

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_group_attendance(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_group_attendance(UUID, DATE) TO authenticated;

-- Teacher Manual Attendance Save: allow enrolled OR approved makeup on v_target_date
CREATE OR REPLACE FUNCTION public.save_teacher_student_attendance(
  p_student_id UUID,
  p_group_id UUID,
  p_date DATE,
  p_status public.attendance_status
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_teacher_id UUID;
  v_group_teacher_id UUID;
  v_group_name TEXT;
  v_group_archived BOOLEAN := FALSE;
  v_student RECORD;
  v_target_date DATE;
  v_saved public.attendance%ROWTYPE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id IS NULL OR p_group_id IS NULL OR p_status IS NULL THEN
    RAISE EXCEPTION 'Student ID, Group ID, and Status are required.' USING ERRCODE = '22023';
  END IF;

  v_target_date := COALESCE(p_date, (NOW() AT TIME ZONE 'Africa/Cairo')::DATE);

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Unauthorized: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Teacher record not linked to this account.' USING ERRCODE = '42501';
  END IF;

  SELECT teacher_id, name, COALESCE(is_archived, FALSE)
  INTO v_group_teacher_id, v_group_name, v_group_archived
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: You are not currently assigned to this group.' USING ERRCODE = '42501';
  END IF;

  IF v_group_archived THEN
    RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot mark attendance for an archived group.' USING ERRCODE = '22023';
  END IF;

  SELECT id, full_name, student_code, group_id, status
  INTO v_student
  FROM public.students
  WHERE id = p_student_id
  FOR SHARE;

  IF NOT FOUND OR NOT public.can_student_attend_group_on_date(v_student.id, p_group_id, v_target_date) THEN
    RAISE EXCEPTION 'Student does not currently belong to the selected group.' USING ERRCODE = '22023';
  END IF;

  IF v_student.status <> 'active' THEN
    RAISE EXCEPTION 'Only active students can have attendance marked.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.attendance (student_id, group_id, status, date, scan_method, scanned_by)
  VALUES (p_student_id, p_group_id, p_status, v_target_date, 'manual', v_uid)
  ON CONFLICT (student_id, group_id, date) DO UPDATE
  SET status = EXCLUDED.status,
      scan_method = 'manual',
      scanned_by = v_uid
  RETURNING * INTO v_saved;

  RETURN jsonb_build_object(
    'id', v_saved.id,
    'student_id', v_saved.student_id,
    'student_name', v_student.full_name,
    'class_name', COALESCE(v_group_name, ''),
    'status', v_saved.status,
    'check_in_time', CASE WHEN v_saved.check_in_time IS NOT NULL THEN substring(v_saved.check_in_time::TEXT from 1 for 5) ELSE NULL END,
    'date', v_saved.date,
    'method', v_saved.scan_method,
    'is_makeup', NOT public.is_student_enrolled_in_group(v_student.id, p_group_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_teacher_student_attendance(UUID, UUID, DATE, public.attendance_status) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_teacher_student_attendance(UUID, UUID, DATE, public.attendance_status) TO authenticated;

-- Teacher QR Check-In: allow approved temporary makeup on v_today
CREATE OR REPLACE FUNCTION public.record_teacher_qr_attendance(
  p_qr_hash TEXT,
  p_group_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_teacher_id UUID;
  v_group_teacher_id UUID;
  v_group_archived BOOLEAN := FALSE;
  v_student RECORD;
  v_today DATE;
  v_now_time TIME;
  v_existing RECORD;
  v_result RECORD;
  v_has_any_group BOOLEAN := FALSE;
  v_is_makeup BOOLEAN := FALSE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_REQUIRED',
      'message', 'A target class group is required before scanning'
    );
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Unauthorized: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Teacher record not linked to this account.' USING ERRCODE = '42501';
  END IF;

  SELECT teacher_id, COALESCE(is_archived, FALSE)
  INTO v_group_teacher_id, v_group_archived
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: You are not currently assigned to this group.' USING ERRCODE = '42501';
  END IF;

  IF v_group_archived THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_ARCHIVED',
      'message', 'Cannot record attendance for an archived class group'
    );
  END IF;

  IF p_qr_hash IS NULL OR btrim(p_qr_hash) = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'EMPTY_TOKEN',
      'message', 'QR code token cannot be empty'
    );
  END IF;

  v_today := (NOW() AT TIME ZONE 'Africa/Cairo')::DATE;
  v_now_time := (NOW() AT TIME ZONE 'Africa/Cairo')::TIME;

  SELECT id, full_name, student_code, group_id, status
  INTO v_student
  FROM public.students
  WHERE qr_code_hash = btrim(p_qr_hash)
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_TOKEN',
      'message', 'No student found matching this QR code'
    );
  END IF;

  v_has_any_group := (
    v_student.group_id IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM public.student_group_enrollments e WHERE e.student_id = v_student.id
    )
    OR public.has_approved_makeup_for_date(v_student.id, p_group_id, v_today)
  );

  IF NOT v_has_any_group THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'STUDENT_UNASSIGNED',
      'message', format('Student "%s" is not assigned to any class group', v_student.full_name)
    );
  END IF;

  IF v_student.status <> 'active' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INACTIVE_STUDENT',
      'message', format('Student "%s" is not active (status: %s)', v_student.full_name, v_student.status)
    );
  END IF;

  IF NOT public.can_student_attend_group_on_date(v_student.id, p_group_id, v_today) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_MISMATCH',
      'message', format('Student "%s" belongs to a different class group', v_student.full_name)
    );
  END IF;

  v_is_makeup := NOT public.is_student_enrolled_in_group(v_student.id, p_group_id);

  SELECT id, student_id, group_id, status, check_in_time, scan_method
  INTO v_existing
  FROM public.attendance
  WHERE student_id = v_student.id
    AND group_id = p_group_id
    AND date = v_today;

  IF FOUND THEN
    IF v_existing.status IN ('Present', 'Late') THEN
      RETURN jsonb_build_object(
        'success', true,
        'code', 'ALREADY_RECORDED',
        'message', format('Already recorded today for %s at %s (%s)', v_student.full_name, substring(v_existing.check_in_time::TEXT from 1 for 5), v_existing.status),
        'attendance', jsonb_build_object(
          'id', v_existing.id,
          'student_id', v_existing.student_id,
          'student_name', v_student.full_name,
          'student_code', v_student.student_code,
          'group_id', v_existing.group_id,
          'status', v_existing.status,
          'check_in_time', substring(v_existing.check_in_time::TEXT from 1 for 5),
          'date', v_today,
          'method', v_existing.scan_method,
          'is_makeup', v_is_makeup
        )
      );
    ELSE
      RETURN jsonb_build_object(
        'success', false,
        'code', 'CONFLICT_EXISTS',
        'message', format('Student %s was previously marked as "%s" today. Please use manual attendance to adjust this status.', v_student.full_name, v_existing.status)
      );
    END IF;
  END IF;

  INSERT INTO public.attendance (
    student_id,
    group_id,
    date,
    status,
    check_in_time,
    scan_method,
    scanned_by
  )
  VALUES (
    v_student.id,
    p_group_id,
    v_today,
    'Present',
    v_now_time,
    'qr',
    v_uid
  )
  ON CONFLICT (student_id, group_id, date) DO NOTHING
  RETURNING id, student_id, group_id, date, status, check_in_time, scan_method
  INTO v_result;

  IF v_result.id IS NOT NULL THEN
    BEGIN
      INSERT INTO public.activity_logs (title, description, type)
      VALUES (
        'QR Check-In',
        format('%s checked in via teacher QR scanner (%s)', v_student.full_name, v_student.student_code),
        'schedule'
      );
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    RETURN jsonb_build_object(
      'success', true,
      'code', 'RECORDED',
      'message', format('Check-in confirmed for %s at %s', v_student.full_name, substring(v_result.check_in_time::TEXT from 1 for 5)),
      'attendance', jsonb_build_object(
        'id', v_result.id,
        'student_id', v_result.student_id,
        'student_name', v_student.full_name,
        'student_code', v_student.student_code,
        'group_id', v_result.group_id,
        'status', v_result.status,
        'check_in_time', substring(v_result.check_in_time::TEXT from 1 for 5),
        'date', v_today,
        'method', 'qr',
        'is_makeup', v_is_makeup
      )
    );
  END IF;

  SELECT id, student_id, group_id, status, check_in_time, scan_method
  INTO v_existing
  FROM public.attendance
  WHERE student_id = v_student.id
    AND group_id = p_group_id
    AND date = v_today;

  IF FOUND THEN
    IF v_existing.status IN ('Present', 'Late') THEN
      RETURN jsonb_build_object(
        'success', true,
        'code', 'ALREADY_RECORDED',
        'message', format('Already recorded today for %s at %s (%s)', v_student.full_name, substring(v_existing.check_in_time::TEXT from 1 for 5), v_existing.status),
        'attendance', jsonb_build_object(
          'id', v_existing.id,
          'student_id', v_existing.student_id,
          'student_name', v_student.full_name,
          'student_code', v_student.student_code,
          'group_id', v_existing.group_id,
          'status', v_existing.status,
          'check_in_time', substring(v_existing.check_in_time::TEXT from 1 for 5),
          'date', v_today,
          'method', v_existing.scan_method,
          'is_makeup', v_is_makeup
        )
      );
    ELSE
      RETURN jsonb_build_object(
        'success', false,
        'code', 'CONFLICT_EXISTS',
        'message', format('Student %s was previously marked as "%s" today. Please use manual attendance to adjust this status.', v_student.full_name, v_existing.status)
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'code', 'ERROR',
    'message', 'Unable to resolve attendance state for student'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_teacher_qr_attendance(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_teacher_qr_attendance(TEXT, UUID) TO authenticated;

-- Admin Makeup Roster Helper for a specific date
CREATE OR REPLACE FUNCTION public.get_group_makeup_students_for_date(
  p_group_id UUID,
  p_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_target_date DATE;
  v_result JSONB;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  v_target_date := COALESCE(p_date, (NOW() AT TIME ZONE 'Africa/Cairo')::DATE);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', st.id,
        'full_name', st.full_name,
        'student_code', st.student_code,
        'grade_level', st.grade_level,
        'group_id', st.group_id,
        'status', st.status,
        'is_makeup', TRUE
      )
      ORDER BY lower(st.full_name) ASC, st.student_code ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.students st
  WHERE st.status = 'active'
    AND NOT public.is_student_enrolled_in_group(st.id, p_group_id)
    AND public.has_approved_makeup_for_date(st.id, p_group_id, v_target_date);

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_group_makeup_students_for_date(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_group_makeup_students_for_date(UUID, DATE) TO authenticated;

-- =========================================================================
-- 4. MULTI-GROUP NOTIFICATIONS FOR SECONDARY GROUPS
-- =========================================================================
CREATE OR REPLACE FUNCTION public.notify_assignment_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_group_name TEXT;
  v_due_str TEXT;
  v_student RECORD;
  v_parent RECORD;
  v_title_en TEXT;
  v_title_ar TEXT;
  v_body_en TEXT;
  v_body_ar TEXT;
  v_dedupe TEXT;
BEGIN
  SELECT name INTO v_group_name FROM public.groups WHERE id = NEW.group_id;
  v_group_name := COALESCE(v_group_name, 'Group');
  v_due_str := to_char(NEW.due_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');

  FOR v_student IN
    SELECT DISTINCT s.id, s.full_name, s.user_id
    FROM public.students s
    WHERE s.status = 'active'
      AND public.is_student_enrolled_in_group(s.id, NEW.group_id)
  LOOP
    v_title_en := format('New assignment: %s', NEW.title);
    v_title_ar := format('واجب جديد: %s', NEW.title);
    v_body_en := format('%s (%s) — due %s Cairo time.', NEW.title, v_group_name, v_due_str);
    v_body_ar := format('%s (%s) — موعد التسليم %s بتوقيت القاهرة (%s).', NEW.title, v_group_name, v_due_str, v_student.full_name);
    v_dedupe := 'assign:' || NEW.id::TEXT || ':' || v_student.id::TEXT;

    IF v_student.user_id IS NOT NULL THEN
      PERFORM public._emit_notification(
        v_student.user_id, 'assignment_new', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, NEW.id, v_dedupe
      );
    END IF;

    FOR v_parent IN
      SELECT DISTINCT psl.parent_id
      FROM public.parent_student_links psl
      WHERE psl.student_id = v_student.id
    LOOP
      PERFORM public._emit_notification(
        v_parent.parent_id, 'assignment_new', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, NEW.id, v_dedupe
      );
    END LOOP;
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_notifications(
  p_limit INT DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_limit INT;
  v_due RECORD;
  v_due_str TEXT;
  v_unread_count INT;
  v_items JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100);

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;

  IF v_role = 'student' THEN
    FOR v_due IN
      SELECT DISTINCT ON (a.id, s.id)
        a.id AS assignment_id,
        a.title,
        a.due_at,
        g.name AS group_name,
        s.id AS student_id,
        s.full_name
      FROM public.students s
      JOIN public.assignments a
        ON a.due_at > NOW()
       AND a.due_at <= NOW() + INTERVAL '48 hours'
      JOIN public.groups g ON g.id = a.group_id
      WHERE s.user_id = v_uid
        AND s.status = 'active'
        AND public.is_student_enrolled_in_group(s.id, a.group_id)
        AND NOT EXISTS (
          SELECT 1 FROM public.assignment_submissions sub
          WHERE sub.assignment_id = a.id AND sub.student_id = s.id
        )
      ORDER BY a.id, s.id
    LOOP
      v_due_str := to_char(v_due.due_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');
      PERFORM public._emit_notification(
        v_uid,
        'assignment_due_soon',
        format('Due soon: %s', v_due.title),
        format('يقترب موعد تسليم: %s', v_due.title),
        format('Assignment "%s" (%s) is due at %s Cairo time.', v_due.title, v_due.group_name, v_due_str),
        format('الواجب "%s" (%s) ينتهي تسليمه الساعة %s بتوقيت القاهرة.', v_due.title, v_due.group_name, v_due_str),
        v_due.student_id,
        v_due.assignment_id,
        'due48:' || v_due.assignment_id::TEXT || ':' || v_due.student_id::TEXT
      );
    END LOOP;
  ELSIF v_role = 'parent' THEN
    FOR v_due IN
      SELECT DISTINCT ON (a.id, s.id)
        a.id AS assignment_id,
        a.title,
        a.due_at,
        g.name AS group_name,
        s.id AS student_id,
        s.full_name
      FROM public.parent_student_links psl
      JOIN public.students s ON s.id = psl.student_id
      JOIN public.assignments a
        ON a.due_at > NOW()
       AND a.due_at <= NOW() + INTERVAL '48 hours'
      JOIN public.groups g ON g.id = a.group_id
      WHERE psl.parent_id = v_uid
        AND s.status = 'active'
        AND public.is_student_enrolled_in_group(s.id, a.group_id)
        AND NOT EXISTS (
          SELECT 1 FROM public.assignment_submissions sub
          WHERE sub.assignment_id = a.id AND sub.student_id = s.id
        )
      ORDER BY a.id, s.id
    LOOP
      v_due_str := to_char(v_due.due_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');
      PERFORM public._emit_notification(
        v_uid,
        'assignment_due_soon',
        format('Due soon for %s: %s', v_due.full_name, v_due.title),
        format('واجب قريب لـ %s: %s', v_due.full_name, v_due.title),
        format('%s has not submitted "%s" (%s), due %s Cairo time.', v_due.full_name, v_due.title, v_due.group_name, v_due_str),
        format('لم يسلّم %s واجب "%s" (%s) وموعده %s بتوقيت القاهرة.', v_due.full_name, v_due.title, v_due.group_name, v_due_str),
        v_due.student_id,
        v_due.assignment_id,
        'due48:' || v_due.assignment_id::TEXT || ':' || v_due.student_id::TEXT
      );
    END LOOP;
  END IF;

  SELECT COUNT(*)::INT INTO v_unread_count
  FROM public.notifications
  WHERE recipient_user_id = v_uid
    AND is_read = FALSE;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', n.id,
        'category', n.category,
        'title_en', n.title_en,
        'title_ar', n.title_ar,
        'body_en', n.body_en,
        'body_ar', n.body_ar,
        'related_student_id', n.related_student_id,
        'related_entity_id', n.related_entity_id,
        'is_read', n.is_read,
        'read_at', n.read_at,
        'created_at', n.created_at
      )
      ORDER BY n.created_at DESC, n.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM (
    SELECT *
    FROM public.notifications
    WHERE recipient_user_id = v_uid
    ORDER BY created_at DESC, id DESC
    LIMIT v_limit
  ) n;

  RETURN jsonb_build_object(
    'unread_count', COALESCE(v_unread_count, 0),
    'notifications', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_notifications(INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_notifications(INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.publish_exam_schedule_notification(
  p_group_id UUID,
  p_exam_title TEXT,
  p_exam_date TIMESTAMPTZ,
  p_details TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_teacher_id UUID;
  v_group RECORD;
  v_title TEXT;
  v_details TEXT;
  v_when_str TEXT;
  v_entity_id UUID := gen_random_uuid();
  v_student RECORD;
  v_parent RECORD;
  v_title_en TEXT;
  v_title_ar TEXT;
  v_body_en TEXT;
  v_body_ar TEXT;
  v_notified_count INT := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  v_title := btrim(COALESCE(p_exam_title, ''));
  IF char_length(v_title) < 2 OR char_length(v_title) > 160 THEN
    RAISE EXCEPTION 'Exam title must be between 2 and 160 characters.' USING ERRCODE = '22023';
  END IF;

  IF p_exam_date IS NULL THEN
    RAISE EXCEPTION 'Exam date and time are required.' USING ERRCODE = '22023';
  END IF;

  v_details := NULLIF(btrim(COALESCE(p_details, '')), '');

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Verified account profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, name, teacher_id INTO v_group
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target class group not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_role = 'admin' THEN
    NULL;
  ELSIF v_role = 'teacher' THEN
    SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid FOR SHARE;
    IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher_id THEN
      RAISE EXCEPTION 'Access denied: You are not currently assigned to this group.' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unauthorized: Only administrators or assigned teachers can publish exam alerts.' USING ERRCODE = '42501';
  END IF;

  v_when_str := to_char(p_exam_date AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');

  FOR v_student IN
    SELECT DISTINCT id, full_name, user_id
    FROM public.students
    WHERE status = 'active'
      AND public.is_student_enrolled_in_group(id, p_group_id)
  LOOP
    v_title_en := format('Upcoming exam: %s', v_title);
    v_title_ar := format('موعد امتحان قادم: %s', v_title);
    v_body_en := format('%s (%s) on %s Cairo time%s.', v_title, v_group.name, v_when_str, COALESCE(' — ' || v_details, ''));
    v_body_ar := format('امتحان "%s" (%s) بتاريخ %s بتوقيت القاهرة لـ %s%s.', v_title, v_group.name, v_when_str, v_student.full_name, COALESCE(' — ' || v_details, ''));

    IF v_student.user_id IS NOT NULL THEN
      IF public._emit_notification(
        v_student.user_id, 'exam_scheduled', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, v_entity_id, 'exam:' || v_entity_id::TEXT || ':' || v_student.id::TEXT
      ) IS NOT NULL THEN
        v_notified_count := v_notified_count + 1;
      END IF;
    END IF;

    FOR v_parent IN
      SELECT DISTINCT psl.parent_id
      FROM public.parent_student_links psl
      WHERE psl.student_id = v_student.id
    LOOP
      IF public._emit_notification(
        v_parent.parent_id, 'exam_scheduled', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, v_entity_id, 'exam:' || v_entity_id::TEXT || ':' || v_student.id::TEXT
      ) IS NOT NULL THEN
        v_notified_count := v_notified_count + 1;
      END IF;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'group_id', p_group_id,
    'notified_count', v_notified_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.publish_exam_schedule_notification(UUID, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_exam_schedule_notification(UUID, TEXT, TIMESTAMPTZ, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.create_teacher_online_exam(
  p_group_id UUID,
  p_title TEXT,
  p_description TEXT,
  p_duration_minutes INT,
  p_starts_at TIMESTAMPTZ,
  p_ends_at TIMESTAMPTZ,
  p_questions JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_teacher RECORD;
  v_group RECORD;
  v_title TEXT;
  v_description TEXT;
  v_q_count INT;
  v_idx INT := 0;
  v_q JSONB;
  v_q_type TEXT;
  v_prompt TEXT;
  v_options JSONB;
  v_opt_elem TEXT;
  v_clean_options JSONB;
  v_correct_idx INT;
  v_points NUMERIC(5,2);
  v_total_points NUMERIC(6,2) := 0;
  v_exam_id UUID;
  v_when_str TEXT;
  v_student RECORD;
  v_parent RECORD;
  v_title_en TEXT;
  v_title_ar TEXT;
  v_body_en TEXT;
  v_body_ar TEXT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  v_title := btrim(COALESCE(p_title, ''));
  IF char_length(v_title) < 2 OR char_length(v_title) > 160 THEN
    RAISE EXCEPTION 'Exam title must be between 2 and 160 characters.' USING ERRCODE = '22023';
  END IF;

  v_description := NULLIF(btrim(COALESCE(p_description, '')), '');

  IF p_duration_minutes IS NULL OR p_duration_minutes < 1 OR p_duration_minutes > 300 THEN
    RAISE EXCEPTION 'Duration must be between 1 and 300 minutes.' USING ERRCODE = '22023';
  END IF;

  IF p_starts_at IS NULL OR p_ends_at IS NULL OR p_ends_at <= p_starts_at THEN
    RAISE EXCEPTION 'Exam end time must be strictly after start time.' USING ERRCODE = '22023';
  END IF;

  IF p_questions IS NULL OR jsonb_typeof(p_questions) <> 'array' THEN
    RAISE EXCEPTION 'Exam questions must be provided as an array.' USING ERRCODE = '22023';
  END IF;

  v_q_count := jsonb_array_length(p_questions);
  IF v_q_count < 1 OR v_q_count > 50 THEN
    RAISE EXCEPTION 'An online exam must include between 1 and 50 questions.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Verified teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name INTO v_teacher FROM public.teachers WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Teacher record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT id, name, teacher_id, COALESCE(is_archived, FALSE) AS is_archived
  INTO v_group
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher.id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to you.' USING ERRCODE = '42501';
  END IF;

  IF v_group.is_archived THEN
    RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot create an exam for an archived group.' USING ERRCODE = '22023';
  END IF;

  FOR v_q IN SELECT * FROM jsonb_array_elements(p_questions)
  LOOP
    v_q_type := COALESCE(v_q->>'question_type', '');
    IF v_q_type NOT IN ('mcq', 'true_false') THEN
      RAISE EXCEPTION 'Invalid question type: %. Must be mcq or true_false.', v_q_type USING ERRCODE = '22023';
    END IF;

    v_prompt := btrim(COALESCE(v_q->>'prompt', ''));
    IF char_length(v_prompt) < 1 THEN
      RAISE EXCEPTION 'Every question must have a non-empty prompt.' USING ERRCODE = '22023';
    END IF;

    v_options := v_q->'options';
    IF v_options IS NULL OR jsonb_typeof(v_options) <> 'array' THEN
      RAISE EXCEPTION 'Question options must be an array.' USING ERRCODE = '22023';
    END IF;

    IF v_q_type = 'true_false' AND jsonb_array_length(v_options) <> 2 THEN
      RAISE EXCEPTION 'True/False questions must have exactly 2 options.' USING ERRCODE = '22023';
    ELSIF v_q_type = 'mcq' AND (jsonb_array_length(v_options) < 2 OR jsonb_array_length(v_options) > 6) THEN
      RAISE EXCEPTION 'Multiple choice questions must have between 2 and 6 options.' USING ERRCODE = '22023';
    END IF;

    FOR v_opt_elem IN SELECT value FROM jsonb_array_elements_text(v_options)
    LOOP
      IF char_length(btrim(COALESCE(v_opt_elem, ''))) < 1 THEN
        RAISE EXCEPTION 'Question options cannot contain empty text.' USING ERRCODE = '22023';
      END IF;
    END LOOP;

    v_correct_idx := COALESCE((v_q->>'correct_option_index')::INT, -1);
    IF v_correct_idx < 0 OR v_correct_idx >= jsonb_array_length(v_options) THEN
      RAISE EXCEPTION 'Invalid correct_option_index for question.' USING ERRCODE = '22023';
    END IF;

    v_points := COALESCE((v_q->>'points')::NUMERIC, 0);
    IF v_points <= 0 OR v_points > 100 THEN
      RAISE EXCEPTION 'Question points must be > 0 and <= 100.' USING ERRCODE = '22023';
    END IF;

    v_total_points := v_total_points + v_points;
  END LOOP;

  IF v_total_points <= 0 OR v_total_points >= 1000 THEN
    RAISE EXCEPTION 'Total exam points must be strictly between 0 and 1000.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.online_exams (
    group_id, teacher_id, title, description, duration_minutes, starts_at, ends_at, total_points
  )
  VALUES (
    p_group_id, v_teacher.id, v_title, v_description, p_duration_minutes, p_starts_at, p_ends_at, v_total_points
  )
  RETURNING id INTO v_exam_id;

  v_idx := 0;
  FOR v_q IN SELECT * FROM jsonb_array_elements(p_questions)
  LOOP
    SELECT jsonb_agg(btrim(val)) INTO v_clean_options
    FROM jsonb_array_elements_text(v_q->'options') AS val;

    INSERT INTO public.exam_questions (
      exam_id, sort_order, question_type, prompt, options, correct_option_index, points
    )
    VALUES (
      v_exam_id,
      v_idx,
      v_q->>'question_type',
      btrim(v_q->>'prompt'),
      v_clean_options,
      (v_q->>'correct_option_index')::INT,
      (v_q->>'points')::NUMERIC
    );
    v_idx := v_idx + 1;
  END LOOP;

  v_when_str := to_char(p_starts_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');
  FOR v_student IN
    SELECT DISTINCT id, full_name, user_id
    FROM public.students
    WHERE status = 'active'
      AND public.is_student_enrolled_in_group(id, p_group_id)
  LOOP
    v_title_en := format('New online exam: %s', v_title);
    v_title_ar := format('امتحان إلكتروني جديد: %s', v_title);
    v_body_en := format('Exam "%s" (%s) opens at %s Cairo time (%s min).', v_title, v_group.name, v_when_str, p_duration_minutes);
    v_body_ar := format('يبدأ امتحان "%s" (%s) في %s بتوقيت القاهرة (المدة %s دقيقة) لـ %s.', v_title, v_group.name, v_when_str, p_duration_minutes, v_student.full_name);

    IF v_student.user_id IS NOT NULL THEN
      PERFORM public._emit_notification(
        v_student.user_id, 'exam_scheduled', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, v_exam_id, 'online_exam:' || v_exam_id::TEXT || ':' || v_student.id::TEXT
      );
    END IF;

    FOR v_parent IN
      SELECT DISTINCT parent_id FROM public.parent_student_links WHERE student_id = v_student.id
    LOOP
      PERFORM public._emit_notification(
        v_parent.parent_id, 'exam_scheduled', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, v_exam_id, 'online_exam:' || v_exam_id::TEXT || ':' || v_student.id::TEXT
      );
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'id', v_exam_id,
    'group_id', p_group_id,
    'title', v_title,
    'description', v_description,
    'duration_minutes', p_duration_minutes,
    'starts_at', p_starts_at,
    'ends_at', p_ends_at,
    'total_points', v_total_points,
    'question_count', v_q_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_teacher_online_exam(UUID, TEXT, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_teacher_online_exam(UUID, TEXT, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, JSONB) TO authenticated;

-- =========================================================================
-- 5. IDEMPOTENT BULK IMPORT & UNCODED / PHONELESS DUPLICATE REVIEW GUARD
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.bulk_import_batches (
  idempotency_key TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('students', 'groups')),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  payload_hash TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.bulk_import_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bulk_import_batches FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.admin_bulk_import_groups(JSONB);
DROP FUNCTION IF EXISTS public.admin_bulk_import_groups(JSONB, TEXT);

CREATE OR REPLACE FUNCTION public.admin_bulk_import_groups(
  p_rows JSONB,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_idem_key TEXT;
  v_payload_hash TEXT;
  v_existing_batch RECORD;
  v_total INT;
  v_idx INT := 0;
  v_item JSONB;
  v_row_num INT;
  v_name TEXT;
  v_grade TEXT;
  v_subject TEXT;
  v_cap_raw TEXT;
  v_capacity INT;
  v_teacher_ref TEXT;
  v_teacher_id UUID;
  v_room_ref TEXT;
  v_room RECORD;
  v_room_id UUID;
  v_room_text TEXT;
  v_schedule TEXT;
  v_existing_grp RECORD;
  v_new_id UUID;
  v_imported_count INT := 0;
  v_duplicate_count INT := 0;
  v_error_count INT := 0;
  v_results JSONB := '[]'::jsonb;
  v_response JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'admin' THEN
    RAISE EXCEPTION 'Access denied: Admin privileges required for bulk group import.' USING ERRCODE = '42501';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Invalid payload: rows must be a JSON array.' USING ERRCODE = '22023';
  END IF;

  v_total := jsonb_array_length(p_rows);
  IF v_total < 1 OR v_total > 500 THEN
    RAISE EXCEPTION 'Bulk import accepts between 1 and 500 group rows per batch.' USING ERRCODE = '22023';
  END IF;

  v_idem_key := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  IF v_idem_key IS NOT NULL THEN
    IF char_length(v_idem_key) > 128 THEN
      RAISE EXCEPTION 'Idempotency key must not exceed 128 characters.' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('bulk_import:' || v_idem_key));
    v_payload_hash := md5(p_rows::TEXT);

    SELECT entity_type, payload_hash, response
    INTO v_existing_batch
    FROM public.bulk_import_batches
    WHERE idempotency_key = v_idem_key;

    IF FOUND THEN
      IF v_existing_batch.entity_type <> 'groups'
         OR v_existing_batch.payload_hash IS DISTINCT FROM v_payload_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: This import batch key was already used with different payload data.' USING ERRCODE = '23505';
      END IF;
      RETURN v_existing_batch.response || jsonb_build_object('idempotent_replay', TRUE);
    END IF;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_rows) AS t(value)
  LOOP
    v_idx := v_idx + 1;
    IF jsonb_typeof(v_item) <> 'object' THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_idx,
        'status', 'error',
        'name', NULL,
        'reason', 'Malformed row object.'
      );
      CONTINUE;
    END IF;

    v_row_num := CASE
      WHEN COALESCE(v_item ->> 'row_number', '') ~ '^[0-9]+$' THEN (v_item ->> 'row_number')::INT
      ELSE v_idx
    END;
    v_name := btrim(COALESCE(v_item ->> 'name', ''));
    v_grade := btrim(COALESCE(v_item ->> 'grade_level', ''));
    v_subject := COALESCE(NULLIF(btrim(COALESCE(v_item ->> 'subject', '')), ''), 'General');
    v_cap_raw := btrim(COALESCE(v_item ->> 'capacity', ''));
    v_teacher_ref := NULLIF(btrim(COALESCE(v_item ->> 'teacher_email', '')), '');
    v_room_ref := NULLIF(btrim(COALESCE(v_item ->> 'room_name', '')), '');
    v_schedule := COALESCE(NULLIF(btrim(COALESCE(v_item ->> 'schedule', '')), ''), 'Sun - Thu: 08:00 AM - 02:00 PM');

    IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_name,
        'reason', 'Group name must be between 2 and 120 characters.'
      );
      CONTINUE;
    END IF;

    IF v_grade = '' OR public.normalize_grade_level_number(v_grade) IS NULL THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_name,
        'reason', format('Unrecognized grade level "%s".', v_grade)
      );
      CONTINUE;
    END IF;

    IF v_cap_raw = '' THEN
      v_capacity := 30;
    ELSIF v_cap_raw ~ '^[0-9]+$' THEN
      v_capacity := v_cap_raw::INT;
    ELSE
      v_capacity := -1;
    END IF;

    IF v_capacity < 1 OR v_capacity > 500 THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_name,
        'reason', 'Capacity must be a whole number between 1 and 500.'
      );
      CONTINUE;
    END IF;

    SELECT id, COALESCE(is_archived, FALSE) AS is_archived
    INTO v_existing_grp
    FROM public.groups
    WHERE lower(btrim(name)) = lower(v_name)
    LIMIT 1;

    IF FOUND THEN
      v_duplicate_count := v_duplicate_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'duplicate',
        'name', v_name,
        'reason', CASE
          WHEN v_existing_grp.is_archived THEN format('Group "%s" already exists (archived). Restore it or use another name.', v_name)
          ELSE format('Group "%s" already exists.', v_name)
        END
      );
      CONTINUE;
    END IF;

    v_teacher_id := NULL;
    IF v_teacher_ref IS NOT NULL THEN
      SELECT id INTO v_teacher_id
      FROM public.teachers
      WHERE lower(btrim(email)) = lower(v_teacher_ref)
         OR lower(btrim(full_name)) = lower(v_teacher_ref)
      LIMIT 1;

      IF NOT FOUND THEN
        v_error_count := v_error_count + 1;
        v_results := v_results || jsonb_build_object(
          'row_number', v_row_num,
          'status', 'error',
          'name', v_name,
          'reason', format('Teacher "%s" was not found.', v_teacher_ref)
        );
        CONTINUE;
      END IF;
    END IF;

    v_room_id := NULL;
    v_room_text := COALESCE(v_room_ref, 'Room 204');
    IF v_room_ref IS NOT NULL THEN
      SELECT id, name, capacity
      INTO v_room
      FROM public.rooms
      WHERE is_active = TRUE
        AND lower(btrim(name)) = lower(v_room_ref)
      LIMIT 1;

      IF FOUND THEN
        IF v_capacity > v_room.capacity THEN
          v_error_count := v_error_count + 1;
          v_results := v_results || jsonb_build_object(
            'row_number', v_row_num,
            'status', 'error',
            'name', v_name,
            'reason', format('Group capacity (%s) exceeds room "%s" capacity (%s).', v_capacity, v_room.name, v_room.capacity)
          );
          CONTINUE;
        END IF;
        v_room_id := v_room.id;
        v_room_text := v_room.name;
      END IF;
    END IF;

    BEGIN
      INSERT INTO public.groups (
        name,
        grade_level,
        subject,
        capacity,
        teacher_id,
        room_id,
        room,
        schedule
      )
      VALUES (
        v_name,
        v_grade,
        v_subject,
        v_capacity,
        v_teacher_id,
        v_room_id,
        v_room_text,
        v_schedule
      )
      RETURNING id INTO v_new_id;

      v_imported_count := v_imported_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'imported',
        'id', v_new_id,
        'name', v_name,
        'reason', NULL
      );
    EXCEPTION WHEN OTHERS THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_name,
        'reason', SQLERRM
      );
    END;
  END LOOP;

  IF v_imported_count > 0 THEN
    INSERT INTO public.activity_logs (title, description, type)
    VALUES (
      'Bulk groups imported',
      format('Imported %s group(s) via spreadsheet upload', v_imported_count),
      'schedule'
    );
  END IF;

  v_response := jsonb_build_object(
    'imported_count', v_imported_count,
    'duplicate_count', v_duplicate_count,
    'review_count', 0,
    'error_count', v_error_count,
    'idempotent_replay', FALSE,
    'results', v_results
  );

  IF v_idem_key IS NOT NULL THEN
    INSERT INTO public.bulk_import_batches (idempotency_key, entity_type, created_by, payload_hash, response)
    VALUES (v_idem_key, 'groups', v_uid, v_payload_hash, v_response)
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_bulk_import_groups(JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_bulk_import_groups(JSONB, TEXT) TO authenticated;

DROP FUNCTION IF EXISTS public.admin_bulk_import_students(JSONB);
DROP FUNCTION IF EXISTS public.admin_bulk_import_students(JSONB, TEXT);

CREATE OR REPLACE FUNCTION public.admin_bulk_import_students(
  p_rows JSONB,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_idem_key TEXT;
  v_payload_hash TEXT;
  v_existing_batch RECORD;
  v_total INT;
  v_idx INT := 0;
  v_item JSONB;
  v_row_num INT;
  v_full_name TEXT;
  v_raw_code TEXT;
  v_final_code TEXT;
  v_grade_level TEXT;
  v_stu_grade_num INT;
  v_parent_name TEXT;
  v_parent_phone TEXT;
  v_phone_key TEXT;
  v_status TEXT;
  v_allow_possible_dup BOOLEAN := FALSE;
  v_group_names_json JSONB;
  v_gname TEXT;
  v_grp RECORD;
  v_grp_grade_num INT;
  v_group_ids UUID[];
  v_dup_id UUID;
  v_group_error TEXT;
  v_student_id UUID;
  v_qr_hash TEXT;
  v_i INT;
  v_imported_count INT := 0;
  v_duplicate_count INT := 0;
  v_review_count INT := 0;
  v_error_count INT := 0;
  v_results JSONB := '[]'::jsonb;
  v_response JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'admin' THEN
    RAISE EXCEPTION 'Access denied: Admin privileges required for bulk student import.' USING ERRCODE = '42501';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Invalid payload: rows must be a JSON array.' USING ERRCODE = '22023';
  END IF;

  v_total := jsonb_array_length(p_rows);
  IF v_total < 1 OR v_total > 500 THEN
    RAISE EXCEPTION 'Bulk import accepts between 1 and 500 student rows per batch.' USING ERRCODE = '22023';
  END IF;

  v_idem_key := NULLIF(btrim(COALESCE(p_idempotency_key, '')), '');
  IF v_idem_key IS NOT NULL THEN
    IF char_length(v_idem_key) > 128 THEN
      RAISE EXCEPTION 'Idempotency key must not exceed 128 characters.' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('bulk_import:' || v_idem_key));
    v_payload_hash := md5(p_rows::TEXT);

    SELECT entity_type, payload_hash, response
    INTO v_existing_batch
    FROM public.bulk_import_batches
    WHERE idempotency_key = v_idem_key;

    IF FOUND THEN
      IF v_existing_batch.entity_type <> 'students'
         OR v_existing_batch.payload_hash IS DISTINCT FROM v_payload_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_CONFLICT: This import batch key was already used with different payload data.' USING ERRCODE = '23505';
      END IF;
      RETURN v_existing_batch.response || jsonb_build_object('idempotent_replay', TRUE);
    END IF;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_rows) AS t(value)
  LOOP
    v_idx := v_idx + 1;
    IF jsonb_typeof(v_item) <> 'object' THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_idx,
        'status', 'error',
        'name', NULL,
        'reason', 'Malformed row object.'
      );
      CONTINUE;
    END IF;

    v_row_num := CASE
      WHEN COALESCE(v_item ->> 'row_number', '') ~ '^[0-9]+$' THEN (v_item ->> 'row_number')::INT
      ELSE v_idx
    END;
    v_full_name := btrim(COALESCE(v_item ->> 'full_name', ''));
    v_raw_code := NULLIF(btrim(COALESCE(v_item ->> 'student_code', '')), '');
    v_grade_level := btrim(COALESCE(v_item ->> 'grade_level', ''));
    v_parent_name := NULLIF(btrim(COALESCE(v_item ->> 'parent_name', '')), '');
    v_parent_phone := NULLIF(btrim(COALESCE(v_item ->> 'parent_phone', '')), '');
    v_status := lower(COALESCE(NULLIF(btrim(COALESCE(v_item ->> 'status', '')), ''), 'active'));
    v_group_names_json := v_item -> 'group_names';
    v_allow_possible_dup := COALESCE((v_item ->> 'allow_possible_duplicate')::BOOLEAN, FALSE);

    IF char_length(v_full_name) < 2 OR char_length(v_full_name) > 120 THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_full_name,
        'reason', 'Student full name must be between 2 and 120 characters.'
      );
      CONTINUE;
    END IF;

    v_stu_grade_num := public.normalize_grade_level_number(v_grade_level);
    IF v_grade_level = '' OR v_stu_grade_num IS NULL THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_full_name,
        'reason', format('Unrecognized grade level "%s".', v_grade_level)
      );
      CONTINUE;
    END IF;

    IF v_status NOT IN ('active', 'suspended', 'graduated') THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_full_name,
        'reason', format('Invalid student status "%s" (allowed: active, suspended, graduated).', v_status)
      );
      CONTINUE;
    END IF;

    IF v_parent_phone IS NOT NULL AND NOT public.is_valid_egyptian_mobile(v_parent_phone) THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_full_name,
        'reason', 'Invalid Egyptian mobile number (must start with 010, 011, 012, or 015 and have 11 digits).'
      );
      CONTINUE;
    END IF;

    -- Hard duplicate check #1: student_code
    IF v_raw_code IS NOT NULL THEN
      SELECT id INTO v_dup_id
      FROM public.students
      WHERE lower(btrim(student_code)) = lower(v_raw_code)
      LIMIT 1;
      IF FOUND THEN
        v_duplicate_count := v_duplicate_count + 1;
        v_results := v_results || jsonb_build_object(
          'row_number', v_row_num,
          'status', 'duplicate',
          'name', v_full_name,
          'student_code', v_raw_code,
          'reason', format('Student code "%s" already exists.', v_raw_code)
        );
        CONTINUE;
      END IF;
    END IF;

    -- Hard duplicate check #2: full_name + normalized parent_phone
    v_phone_key := public._normalize_egyptian_mobile_key(v_parent_phone);
    IF v_phone_key IS NOT NULL THEN
      SELECT id INTO v_dup_id
      FROM public.students
      WHERE lower(btrim(full_name)) = lower(v_full_name)
        AND public._normalize_egyptian_mobile_key(parent_phone) = v_phone_key
      LIMIT 1;
      IF FOUND THEN
        v_duplicate_count := v_duplicate_count + 1;
        v_results := v_results || jsonb_build_object(
          'row_number', v_row_num,
          'status', 'duplicate',
          'name', v_full_name,
          'student_code', v_raw_code,
          'reason', format('Student "%s" with parent phone "%s" already exists.', v_full_name, v_parent_phone)
        );
        CONTINUE;
      END IF;
    END IF;

    -- Validate & resolve group names (rejecting archived groups)
    IF v_group_names_json IS NULL OR jsonb_typeof(v_group_names_json) <> 'array' OR jsonb_array_length(v_group_names_json) = 0 THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_full_name,
        'reason', 'At least one target group name is required.'
      );
      CONTINUE;
    END IF;

    v_group_ids := ARRAY[]::UUID[];
    v_group_error := NULL;

    FOR v_gname IN SELECT btrim(value::TEXT) FROM jsonb_array_elements_text(v_group_names_json) AS g(value)
    LOOP
      IF v_gname = '' THEN
        CONTINUE;
      END IF;

      SELECT g.id, g.name, g.grade_level, COALESCE(g.is_archived, FALSE) AS is_archived
      INTO v_grp
      FROM public.groups g
      WHERE lower(btrim(g.name)) = lower(v_gname)
      LIMIT 1;

      IF NOT FOUND THEN
        v_group_error := format('Group "%s" was not found.', v_gname);
        EXIT;
      END IF;

      IF v_grp.is_archived THEN
        v_group_error := format('GROUP_ARCHIVED: Group "%s" is archived and cannot accept new students.', v_grp.name);
        EXIT;
      END IF;

      v_grp_grade_num := public.normalize_grade_level_number(v_grp.grade_level);
      IF v_grp_grade_num IS NOT NULL AND v_stu_grade_num <> v_grp_grade_num THEN
        v_group_error := format('GRADE_LEVEL_MISMATCH: Student grade (%s) does not match group "%s" (%s).', v_grade_level, v_grp.name, v_grp.grade_level);
        EXIT;
      END IF;

      IF NOT (v_grp.id = ANY (v_group_ids)) THEN
        v_group_ids := array_append(v_group_ids, v_grp.id);
      END IF;
    END LOOP;

    IF v_group_error IS NOT NULL THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_full_name,
        'reason', v_group_error
      );
      CONTINUE;
    END IF;

    IF COALESCE(array_length(v_group_ids, 1), 0) = 0 THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_full_name,
        'reason', 'At least one target group name is required.'
      );
      CONTINUE;
    END IF;

    -- Possible duplicate guard when student_code AND parent_phone are both missing
    IF v_raw_code IS NULL AND v_phone_key IS NULL AND NOT v_allow_possible_dup THEN
      SELECT s.id
      INTO v_dup_id
      FROM public.students s
      WHERE lower(btrim(s.full_name)) = lower(v_full_name)
        AND public.normalize_grade_level_number(s.grade_level) = v_stu_grade_num
        AND EXISTS (
          SELECT 1
          FROM unnest(v_group_ids) AS target_gid
          WHERE public.is_student_enrolled_in_group(s.id, target_gid)
        )
      LIMIT 1;

      IF FOUND THEN
        v_review_count := v_review_count + 1;
        v_results := v_results || jsonb_build_object(
          'row_number', v_row_num,
          'status', 'review',
          'name', v_full_name,
          'student_code', NULL,
          'reason', format('POSSIBLE_DUPLICATE: Student "%s" already exists in the same grade and target group without a code or parent phone.', v_full_name)
        );
        CONTINUE;
      END IF;
    END IF;

    v_final_code := COALESCE(v_raw_code, 'ET-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)));
    v_qr_hash := gen_random_uuid()::text;

    BEGIN
      INSERT INTO public.students (
        full_name,
        student_code,
        group_id,
        grade_level,
        qr_code_hash,
        parent_name,
        parent_phone,
        status
      )
      VALUES (
        v_full_name,
        v_final_code,
        v_group_ids[1],
        v_grade_level,
        v_qr_hash,
        v_parent_name,
        v_parent_phone,
        v_status
      )
      RETURNING id INTO v_student_id;

      IF array_length(v_group_ids, 1) > 1 THEN
        FOR v_i IN 2 .. array_length(v_group_ids, 1)
        LOOP
          INSERT INTO public.student_group_enrollments (student_id, group_id)
          VALUES (v_student_id, v_group_ids[v_i])
          ON CONFLICT (student_id, group_id) DO NOTHING;
        END LOOP;
      END IF;

      v_imported_count := v_imported_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'imported',
        'id', v_student_id,
        'name', v_full_name,
        'student_code', v_final_code,
        'group_count', array_length(v_group_ids, 1),
        'reason', NULL
      );
    EXCEPTION WHEN OTHERS THEN
      v_error_count := v_error_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'error',
        'name', v_full_name,
        'reason', SQLERRM
      );
    END;
  END LOOP;

  IF v_imported_count > 0 THEN
    INSERT INTO public.activity_logs (title, description, type)
    VALUES (
      'Bulk students imported',
      format('Imported %s student(s) via spreadsheet upload', v_imported_count),
      'student'
    );
  END IF;

  v_response := jsonb_build_object(
    'imported_count', v_imported_count,
    'duplicate_count', v_duplicate_count,
    'review_count', v_review_count,
    'error_count', v_error_count,
    'idempotent_replay', FALSE,
    'results', v_results
  );

  IF v_idem_key IS NOT NULL THEN
    INSERT INTO public.bulk_import_batches (idempotency_key, entity_type, created_by, payload_hash, response)
    VALUES (v_idem_key, 'students', v_uid, v_payload_hash, v_response)
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_bulk_import_students(JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_bulk_import_students(JSONB, TEXT) TO authenticated;

-- =========================================================================
-- 6. END-OF-TERM GROUP ARCHIVING & ACTIVE-GROUP FILTERS
-- =========================================================================
CREATE OR REPLACE FUNCTION public.admin_archive_group(
  p_group_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_group RECORD;
  v_detached INT := 0;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT id, name, COALESCE(is_archived, FALSE) AS is_archived
  INTO v_group
  FROM public.groups
  WHERE id = p_group_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Class group not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_group.is_archived THEN
    RETURN jsonb_build_object(
      'archived', TRUE,
      'already_archived', TRUE,
      'id', p_group_id,
      'name', v_group.name,
      'detached_students', 0
    );
  END IF;

  SELECT COUNT(DISTINCT sid)::INT
  INTO v_detached
  FROM (
    SELECT e.student_id AS sid FROM public.student_group_enrollments e WHERE e.group_id = p_group_id
    UNION
    SELECT s.id AS sid FROM public.students s WHERE s.group_id = p_group_id
  ) affected;

  PERFORM set_config('edutrack.syncing_enrollments', '1', true);

  DELETE FROM public.student_group_enrollments
  WHERE group_id = p_group_id;

  UPDATE public.students s
  SET group_id = (
    SELECT e.group_id
    FROM public.student_group_enrollments e
    WHERE e.student_id = s.id
    ORDER BY e.enrolled_at ASC
    LIMIT 1
  )
  WHERE s.group_id = p_group_id;

  PERFORM set_config('edutrack.syncing_enrollments', '0', true);

  UPDATE public.groups
  SET is_archived = TRUE,
      archived_at = NOW(),
      enrolled_count = 0
  WHERE id = p_group_id;

  INSERT INTO public.activity_logs (title, description, type)
  VALUES (
    'Group archived',
    format('Archived group "%s" (detached %s enrollment(s), preserved records)', v_group.name, v_detached),
    'schedule'
  );

  RETURN jsonb_build_object(
    'archived', TRUE,
    'already_archived', FALSE,
    'id', p_group_id,
    'name', v_group.name,
    'detached_students', v_detached
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_archive_group(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_archive_group(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_unarchive_group(
  p_group_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_group RECORD;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT id, name, COALESCE(is_archived, FALSE) AS is_archived
  INTO v_group
  FROM public.groups
  WHERE id = p_group_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Class group not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.groups
  SET is_archived = FALSE,
      archived_at = NULL
  WHERE id = p_group_id;

  PERFORM public.recalculate_group_enrolled_count(p_group_id);

  INSERT INTO public.activity_logs (title, description, type)
  VALUES (
    'Group restored',
    format('Restored archived group "%s" to active status', v_group.name),
    'schedule'
  );

  RETURN jsonb_build_object(
    'archived', FALSE,
    'id', p_group_id,
    'name', v_group.name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_unarchive_group(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_unarchive_group(UUID) TO authenticated;

-- Include `is_archived` and `archived_at` in admin group details list
CREATE OR REPLACE FUNCTION public.admin_list_groups_with_details()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', g.id,
        'name', g.name,
        'grade_level', g.grade_level,
        'subject', g.subject,
        'teacher_id', g.teacher_id,
        'teacher_name', COALESCE(t.full_name, 'Unassigned'),
        'room_id', COALESCE(g.room_id, rm.id),
        'room', COALESCE(rm.name, g.room),
        'capacity', COALESCE(g.capacity, 30),
        'enrolled_count', COALESCE(g.enrolled_count, 0),
        'schedule', g.schedule,
        'is_archived', COALESCE(g.is_archived, FALSE),
        'archived_at', g.archived_at,
        'created_at', g.created_at,
        'updated_at', g.updated_at,
        'room_details', CASE
          WHEN rm.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', rm.id,
            'name', rm.name,
            'capacity', rm.capacity,
            'floor_or_location', rm.floor_or_location,
            'has_ac', rm.has_ac,
            'board_type', rm.board_type,
            'is_active', rm.is_active
          )
        END,
        'sessions', COALESCE(sess.items, '[]'::jsonb),
        'weekly_hours', COALESCE(sess.total_hours, 0),
        'students', COALESCE(st_list.items, '[]'::jsonb)
      )
      ORDER BY COALESCE(g.is_archived, FALSE) ASC, lower(g.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.groups g
  LEFT JOIN public.teachers t ON t.id = g.teacher_id
  LEFT JOIN LATERAL (
    SELECT r.id, r.name, r.capacity, r.floor_or_location, r.has_ac, r.board_type, r.is_active
    FROM public.rooms r
    WHERE r.id = g.room_id
       OR (g.room_id IS NULL AND g.room IS NOT NULL AND lower(btrim(r.name)) = lower(btrim(g.room)))
    ORDER BY (r.id = g.room_id) DESC
    LIMIT 1
  ) rm ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      jsonb_agg(
        jsonb_build_object(
          'id', cs.id,
          'day_of_week', cs.day_of_week,
          'start_time', to_char(cs.start_time, 'HH24:MI'),
          'end_time', to_char(cs.end_time, 'HH24:MI'),
          'room_id', cs.room_id,
          'room_name', csr.name,
          'notes', cs.notes
        )
        ORDER BY cs.day_of_week ASC, cs.start_time ASC
      ) AS items,
      ROUND(COALESCE(SUM(EXTRACT(EPOCH FROM (cs.end_time - cs.start_time)) / 3600.0), 0)::NUMERIC, 2) AS total_hours
    FROM public.class_sessions cs
    LEFT JOIN public.rooms csr ON csr.id = cs.room_id
    WHERE cs.group_id = g.id
  ) sess ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      jsonb_agg(
        jsonb_build_object(
          'id', st.id,
          'full_name', st.full_name,
          'student_code', st.student_code,
          'grade_level', st.grade_level,
          'status', st.status,
          'parent_name', st.parent_name,
          'parent_phone', st.parent_phone,
          'status_reason_category', st.status_reason_category,
          'status_reason', st.status_reason
        )
        ORDER BY lower(st.full_name) ASC, st.student_code ASC
      ) AS items
    FROM public.students st
    WHERE public.is_student_enrolled_in_group(st.id, g.id)
  ) st_list ON TRUE;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_groups_with_details() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_groups_with_details() TO authenticated;

-- Filter archived groups out of active Teacher Portal switcher
CREATE OR REPLACE FUNCTION public.get_teacher_portal_context()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_teacher RECORD;
  v_groups JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND OR v_profile_role IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Verified teacher profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name, subject
  INTO v_teacher
  FROM public.teachers
  WHERE user_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'linked', FALSE,
      'teacher', NULL,
      'groups', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', g.id,
        'name', g.name,
        'grade_level', g.grade_level,
        'student_count', (
          SELECT COUNT(*)::INT
          FROM public.students s
          WHERE public.is_student_enrolled_in_group(s.id, g.id)
        )
      )
      ORDER BY g.name ASC, g.grade_level ASC, g.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_groups
  FROM public.groups g
  WHERE g.teacher_id = v_teacher.id
    AND COALESCE(g.is_archived, FALSE) = FALSE;

  RETURN jsonb_build_object(
    'linked', TRUE,
    'teacher', jsonb_build_object(
      'id', v_teacher.id,
      'full_name', v_teacher.full_name,
      'subject', v_teacher.subject
    ),
    'groups', v_groups
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_portal_context() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_portal_context() TO authenticated;

-- Guard `admin_set_student_groups` against enrolling into archived groups
CREATE OR REPLACE FUNCTION public.admin_set_student_groups(
  p_student_id UUID,
  p_group_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_student RECORD;
  v_grp RECORD;
  v_clean_ids UUID[] := ARRAY[]::UUID[];
  v_old_ids UUID[] := ARRAY[]::UUID[];
  v_gid UUID;
  v_primary_id UUID;
  v_groups_json JSONB;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Student ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT id, grade_level, status, group_id
  INTO v_student
  FROM public.students
  WHERE id = p_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_group_ids IS NOT NULL THEN
    FOREACH v_gid IN ARRAY p_group_ids LOOP
      IF v_gid IS NOT NULL AND NOT (v_gid = ANY(v_clean_ids)) THEN
        SELECT id, name, COALESCE(is_archived, FALSE) AS is_archived
        INTO v_grp
        FROM public.groups
        WHERE id = v_gid;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Target class group (%) does not exist.', v_gid USING ERRCODE = 'P0002';
        END IF;
        IF v_grp.is_archived THEN
          RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot enroll student in archived group "%".', v_grp.name USING ERRCODE = '22023';
        END IF;
        v_clean_ids := array_append(v_clean_ids, v_gid);
      END IF;
    END LOOP;
  END IF;

  SELECT COALESCE(array_agg(DISTINCT g_id), ARRAY[]::UUID[])
  INTO v_old_ids
  FROM (
    SELECT e.group_id AS g_id FROM public.student_group_enrollments e WHERE e.student_id = p_student_id
    UNION
    SELECT v_student.group_id AS g_id WHERE v_student.group_id IS NOT NULL
  ) u;

  PERFORM set_config('edutrack.syncing_enrollments', '1', true);

  DELETE FROM public.student_group_enrollments
  WHERE student_id = p_student_id
    AND NOT (group_id = ANY(v_clean_ids));

  FOREACH v_gid IN ARRAY v_clean_ids LOOP
    INSERT INTO public.student_group_enrollments (student_id, group_id)
    VALUES (p_student_id, v_gid)
    ON CONFLICT (student_id, group_id) DO NOTHING;
  END LOOP;

  v_primary_id := CASE WHEN array_length(v_clean_ids, 1) >= 1 THEN v_clean_ids[1] ELSE NULL END;

  UPDATE public.students
  SET group_id = v_primary_id
  WHERE id = p_student_id;

  PERFORM set_config('edutrack.syncing_enrollments', '0', true);

  FOR v_gid IN
    SELECT DISTINCT gid FROM unnest(v_old_ids || v_clean_ids) AS gid WHERE gid IS NOT NULL
  LOOP
    PERFORM public.recalculate_group_enrolled_count(v_gid);
  END LOOP;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', g.id,
        'name', g.name,
        'grade_level', g.grade_level,
        'subject', g.subject
      )
      ORDER BY e.enrolled_at ASC, lower(g.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_groups_json
  FROM public.student_group_enrollments e
  JOIN public.groups g ON g.id = e.group_id
  WHERE e.student_id = p_student_id;

  RETURN jsonb_build_object(
    'student_id', p_student_id,
    'group_id', v_primary_id,
    'groups', v_groups_json
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_student_groups(UUID, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_student_groups(UUID, UUID[]) TO authenticated;

-- Filter archived groups out of available student transfer/makeup targets
CREATE OR REPLACE FUNCTION public.get_student_available_transfer_groups()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_student RECORD;
  v_stu_num INT;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'student' THEN
    RAISE EXCEPTION 'Unauthorized: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, grade_level, status INTO v_student
  FROM public.students
  WHERE user_id = v_uid;

  IF NOT FOUND THEN
    RETURN '[]'::jsonb;
  END IF;

  v_stu_num := public.normalize_grade_level_number(v_student.grade_level);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', g.id,
        'name', g.name,
        'grade_level', g.grade_level,
        'subject', g.subject,
        'room', COALESCE(rm.name, g.room),
        'capacity', LEAST(COALESCE(g.capacity, 30), COALESCE(rm.capacity, COALESCE(g.capacity, 30))),
        'enrolled_count', COALESCE(g.enrolled_count, 0),
        'schedule', g.schedule,
        'is_enrolled', public.is_student_enrolled_in_group(v_student.id, g.id)
      )
      ORDER BY lower(g.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.groups g
  LEFT JOIN public.rooms rm ON rm.id = g.room_id
  WHERE COALESCE(g.is_archived, FALSE) = FALSE
    AND (
      v_stu_num IS NULL
      OR public.normalize_grade_level_number(g.grade_level) IS NULL
      OR public.normalize_grade_level_number(g.grade_level) = v_stu_num
    );

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_available_transfer_groups() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_available_transfer_groups() TO authenticated;

-- Guard submit_student_group_request against archived target groups
CREATE OR REPLACE FUNCTION public.submit_student_group_request(
  p_request_type TEXT,
  p_from_group_id UUID,
  p_to_group_id UUID,
  p_reason TEXT,
  p_session_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_student RECORD;
  v_req_type TEXT;
  v_reason TEXT;
  v_to_group RECORD;
  v_from_group_name TEXT;
  v_stu_num INT;
  v_grp_num INT;
  v_max INT;
  v_inserted public.student_group_requests%ROWTYPE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'student' THEN
    RAISE EXCEPTION 'Unauthorized: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name, grade_level, status INTO v_student
  FROM public.students
  WHERE user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not linked to this account.' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(v_student.status, 'active') <> 'active' THEN
    RAISE EXCEPTION 'Only active students may submit group change or makeup requests.' USING ERRCODE = '42501';
  END IF;

  v_req_type := LOWER(btrim(COALESCE(p_request_type, '')));
  IF v_req_type NOT IN ('permanent_transfer', 'temporary_makeup') THEN
    RAISE EXCEPTION 'Invalid request type. Expected permanent_transfer or temporary_makeup.' USING ERRCODE = '22023';
  END IF;

  IF p_to_group_id IS NULL THEN
    RAISE EXCEPTION 'Target group is required.' USING ERRCODE = '22023';
  END IF;

  IF p_from_group_id IS NOT NULL AND p_to_group_id = p_from_group_id THEN
    RAISE EXCEPTION 'Target group must differ from current group.' USING ERRCODE = '22023';
  END IF;

  IF p_from_group_id IS NOT NULL AND NOT public.is_student_enrolled_in_group(v_student.id, p_from_group_id) THEN
    RAISE EXCEPTION 'Student is not enrolled in the selected source group.' USING ERRCODE = '22023';
  END IF;

  IF v_req_type = 'temporary_makeup' AND p_session_date IS NULL THEN
    RAISE EXCEPTION 'Session date is required for temporary makeup requests.' USING ERRCODE = '22023';
  END IF;

  v_reason := btrim(COALESCE(p_reason, ''));
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 400 THEN
    RAISE EXCEPTION 'Reason must be between 3 and 400 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT
    g.id,
    g.name,
    g.grade_level,
    COALESCE(g.capacity, 30) AS group_cap,
    COALESCE(g.enrolled_count, 0) AS enrolled_count,
    COALESCE(g.is_archived, FALSE) AS is_archived,
    r.capacity AS room_cap
  INTO v_to_group
  FROM public.groups g
  LEFT JOIN public.rooms r ON r.id = g.room_id
  WHERE g.id = p_to_group_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target group not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_to_group.is_archived THEN
    RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot request transfer or makeup to archived group "%".', v_to_group.name
      USING ERRCODE = '22023';
  END IF;

  v_stu_num := public.normalize_grade_level_number(v_student.grade_level);
  v_grp_num := public.normalize_grade_level_number(v_to_group.grade_level);
  IF v_stu_num IS NOT NULL AND v_grp_num IS NOT NULL AND v_stu_num <> v_grp_num THEN
    RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Cannot request transfer to group "%" (%) from grade (%).', v_to_group.name, v_to_group.grade_level, v_student.grade_level
      USING ERRCODE = '22023';
  END IF;

  IF public.is_student_enrolled_in_group(v_student.id, p_to_group_id) THEN
    RAISE EXCEPTION 'ALREADY_ENROLLED: You are already enrolled in group "%".', v_to_group.name
      USING ERRCODE = '22023';
  END IF;

  v_max := LEAST(v_to_group.group_cap, COALESCE(v_to_group.room_cap, v_to_group.group_cap));
  IF v_req_type = 'permanent_transfer' AND v_to_group.enrolled_count >= v_max THEN
    RAISE EXCEPTION 'GROUP_CAPACITY_FULL: Target group "%" has reached maximum capacity (%).', v_to_group.name, v_max
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.student_group_requests req
    WHERE req.student_id = v_student.id
      AND req.to_group_id = p_to_group_id
      AND req.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'A pending request for this target group already exists.' USING ERRCODE = '23505';
  END IF;

  IF p_from_group_id IS NOT NULL THEN
    SELECT name INTO v_from_group_name FROM public.groups WHERE id = p_from_group_id;
  END IF;

  INSERT INTO public.student_group_requests (
    student_id,
    requested_by_user_id,
    request_type,
    from_group_id,
    to_group_id,
    session_date,
    reason,
    status
  )
  VALUES (
    v_student.id,
    v_uid,
    v_req_type,
    p_from_group_id,
    p_to_group_id,
    CASE WHEN v_req_type = 'temporary_makeup' THEN p_session_date ELSE NULL END,
    v_reason,
    'pending'
  )
  RETURNING * INTO v_inserted;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    INSERT INTO public.notifications (
      recipient_user_id,
      category,
      title_en,
      title_ar,
      body_en,
      body_ar,
      related_student_id,
      related_entity_id,
      dedupe_key
    )
    SELECT
      adm.id,
      'group_request',
      CASE WHEN v_req_type = 'temporary_makeup' THEN 'Makeup Session Request' ELSE 'Group Transfer Request' END,
      CASE WHEN v_req_type = 'temporary_makeup' THEN 'طلب حصة تعويضية' ELSE 'طلب تغيير مجموعة' END,
      format('%s requested %s -> %s', v_student.full_name, COALESCE(v_from_group_name, 'Group'), v_to_group.name),
      format('طلب الطالب %s (%s) الانتقال إلى %s', v_student.full_name, COALESCE(v_from_group_name, 'المجموعة'), v_to_group.name),
      v_student.id,
      v_inserted.id,
      format('group_req_%s_admin_%s', v_inserted.id, adm.id)
    FROM public.profiles adm
    WHERE adm.role = 'admin'
    ON CONFLICT DO NOTHING;

    INSERT INTO public.notification_markers (user_id, revision_at)
    SELECT adm.id, NOW()
    FROM public.profiles adm
    WHERE adm.role = 'admin'
    ON CONFLICT (user_id) DO UPDATE SET revision_at = EXCLUDED.revision_at;
  END IF;

  RETURN jsonb_build_object(
    'id', v_inserted.id,
    'student_id', v_inserted.student_id,
    'request_type', v_inserted.request_type,
    'from_group_id', v_inserted.from_group_id,
    'from_group_name', v_from_group_name,
    'to_group_id', v_inserted.to_group_id,
    'to_group_name', v_to_group.name,
    'session_date', v_inserted.session_date,
    'reason', v_inserted.reason,
    'status', v_inserted.status,
    'admin_response_note', v_inserted.admin_response_note,
    'created_at', v_inserted.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_group_request(TEXT, UUID, UUID, TEXT, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_group_request(TEXT, UUID, UUID, TEXT, DATE) TO authenticated;
