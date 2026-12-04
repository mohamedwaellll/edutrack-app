-- =========================================================================
-- EduTrack Migration (2026-12-04)
-- Full Strict Teacher Attendance Session Lock + Admin Override:
--   1. Adds internal helper public.is_teacher_attendance_window_open(group_id, target_date)
--      returning TRUE ONLY when:
--        - target_date = today in Africa/Cairo, AND
--        - the group has a scheduled class_sessions row on today's Cairo weekday
--          whose [start_time - 30 min .. end_time + 15 min] covers current Cairo time
--          (auto-extends when admin_extend_class_session_and_notify updates end_time).
--   2. Locks BOTH Teacher QR check-in (record_teacher_qr_attendance) AND Teacher
--      Manual Roll Call (save_teacher_student_attendance) whenever no active session
--      is open right now (returns/raises NO_ACTIVE_SESSION or SESSION_WINDOW_CLOSED).
--   3. Leaves Admin QR scanner (record_qr_attendance) and Admin manual roster
--      unrestricted so administrators always retain override capability.
-- =========================================================================

CREATE OR REPLACE FUNCTION public.is_teacher_attendance_window_open(
  p_group_id UUID,
  p_target_date DATE
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH cairo AS (
    SELECT
      (NOW() AT TIME ZONE 'Africa/Cairo')::DATE AS today_date,
      (NOW() AT TIME ZONE 'Africa/Cairo')::TIME AS now_time
  )
  SELECT EXISTS (
    SELECT 1
    FROM cairo c
    JOIN public.class_sessions cs
      ON cs.group_id = p_group_id
     AND cs.day_of_week = EXTRACT(DOW FROM c.today_date)::SMALLINT
    WHERE p_target_date = c.today_date
      AND (c.today_date + c.now_time)
          BETWEEN (c.today_date + cs.start_time - INTERVAL '30 minutes')
              AND (c.today_date + cs.end_time + INTERVAL '15 minutes')
  );
$$;

REVOKE ALL ON FUNCTION public.is_teacher_attendance_window_open(UUID, DATE) FROM PUBLIC, anon, authenticated;

-- 1. Strict Teacher QR Check-In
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
  v_today_windows TEXT;
  v_existing RECORD;
  v_result RECORD;
  v_qr_status public.attendance_status := 'Present';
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

  IF NOT public.is_teacher_attendance_window_open(p_group_id, v_today) THEN
    SELECT string_agg(
             substring(cs.start_time::TEXT from 1 for 5) || '-' || substring(cs.end_time::TEXT from 1 for 5),
             ', ' ORDER BY cs.start_time
           )
    INTO v_today_windows
    FROM public.class_sessions cs
    WHERE cs.group_id = p_group_id
      AND cs.day_of_week = EXTRACT(DOW FROM v_today)::SMALLINT;

    IF v_today_windows IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'NO_ACTIVE_SESSION',
        'message', 'No class session is scheduled for this group today. Teacher attendance is locked outside active sessions; contact an administrator for overrides.'
      );
    END IF;

    RETURN jsonb_build_object(
      'success', false,
      'code', 'SESSION_WINDOW_CLOSED',
      'message', format(
        'QR attendance window is closed. Today''s scheduled session(s): %s (opens 30 min before start and closes 15 min after end). Ask an administrator to extend the session or adjust attendance manually.',
        v_today_windows
      )
    );
  END IF;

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

  v_qr_status := public.classify_qr_attendance(p_group_id, v_today, v_now_time);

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
    v_qr_status,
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
        format('%s checked in via teacher QR scanner (%s) — %s', v_student.full_name, v_student.student_code, v_result.status),
        'schedule'
      );
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    RETURN jsonb_build_object(
      'success', true,
      'code', 'RECORDED',
      'message', format('Check-in confirmed for %s at %s (%s)', v_student.full_name, substring(v_result.check_in_time::TEXT from 1 for 5), v_result.status),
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

-- 2. Strict Teacher Manual Roll Call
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
  v_today DATE;
  v_target_date DATE;
  v_today_windows TEXT;
  v_saved public.attendance%ROWTYPE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id IS NULL OR p_group_id IS NULL OR p_status IS NULL THEN
    RAISE EXCEPTION 'Student ID, Group ID, and Status are required.' USING ERRCODE = '22023';
  END IF;

  v_today := (NOW() AT TIME ZONE 'Africa/Cairo')::DATE;
  v_target_date := COALESCE(p_date, v_today);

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

  IF NOT public.is_teacher_attendance_window_open(p_group_id, v_target_date) THEN
    IF v_target_date IS DISTINCT FROM v_today THEN
      RAISE EXCEPTION 'SESSION_WINDOW_CLOSED: Teachers can only mark attendance during today''s active class session. Contact an administrator for past or future dates.'
        USING ERRCODE = '22023';
    END IF;

    SELECT string_agg(
             substring(cs.start_time::TEXT from 1 for 5) || '-' || substring(cs.end_time::TEXT from 1 for 5),
             ', ' ORDER BY cs.start_time
           )
    INTO v_today_windows
    FROM public.class_sessions cs
    WHERE cs.group_id = p_group_id
      AND cs.day_of_week = EXTRACT(DOW FROM v_today)::SMALLINT;

    IF v_today_windows IS NULL THEN
      RAISE EXCEPTION 'NO_ACTIVE_SESSION: No class session is scheduled for this group today. Attendance marking is locked; contact an administrator.'
        USING ERRCODE = '22023';
    END IF;

    RAISE EXCEPTION 'SESSION_WINDOW_CLOSED: Attendance marking is closed outside today''s scheduled session window (%). Ask an administrator to extend the session or adjust attendance manually.', v_today_windows
      USING ERRCODE = '22023';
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
