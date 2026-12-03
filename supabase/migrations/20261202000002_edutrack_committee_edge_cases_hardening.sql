-- =========================================================================
-- EduTrack Migration (2026-12-02)
-- Graduation-Committee Edge-Case Hardening:
--   1. Auto-detect 'Late' (>10 min after matching today's class_session start_time)
--      in both record_qr_attendance and record_teacher_qr_attendance
--   2. Multi-group aware grade_level & capacity drift guards in
--      validate_group_room_and_capacity, validate_room_capacity_and_sync,
--      validate_student_grade_match_on_students, and admin_update_student
--   3. Guard admin_delete_teacher against orphaned academic records and count
--      multi-group students accurately in admin_delete_group
--   4. Require strictly later end time in admin_extend_class_session_and_notify
--   5. Harden admin_review_group_request lock ordering, active status & capacity
--   6. Harden create_teacher_online_exam against past ends_at & excessive duration
-- =========================================================================

-- 1A. AUTO-LATE DETECTION IN ADMIN QR ATTENDANCE SCAN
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
  v_sched RECORD;
  v_qr_status public.attendance_status := 'Present';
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

  -- Detect Late automatically if scanning >10 minutes past a scheduled class_session on today's Cairo weekday
  SELECT cs.start_time, cs.end_time
  INTO v_sched
  FROM public.class_sessions cs
  WHERE cs.group_id = p_group_id
    AND cs.day_of_week = EXTRACT(DOW FROM v_today)::SMALLINT
    AND v_now_time >= GREATEST('00:00:00'::TIME, cs.start_time - INTERVAL '60 minutes')
    AND v_now_time <= LEAST('23:59:59'::TIME, cs.end_time + INTERVAL '60 minutes')
  ORDER BY ABS(EXTRACT(EPOCH FROM (v_now_time - cs.start_time))) ASC
  LIMIT 1;

  IF FOUND AND v_now_time > LEAST('23:59:59'::TIME, v_sched.start_time + INTERVAL '10 minutes') THEN
    v_qr_status := 'Late';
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
    v_qr_status,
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
        format('%s checked in via QR scanner (%s) — %s', v_student.full_name, v_student.student_code, v_result.status),
        'schedule'
      );
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    RETURN jsonb_build_object(
      'success', true,
      'code', 'RECORDED',
      'message', format('Check-in confirmed for %s at %s (%s)', v_student.full_name, substring(v_result.check_in_time::text from 1 for 5), v_result.status),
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

-- 1B. AUTO-LATE DETECTION IN TEACHER QR ATTENDANCE SCAN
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
  v_sched RECORD;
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

  -- Detect Late automatically if scanning >10 minutes past a scheduled class_session on today's Cairo weekday
  SELECT cs.start_time, cs.end_time
  INTO v_sched
  FROM public.class_sessions cs
  WHERE cs.group_id = p_group_id
    AND cs.day_of_week = EXTRACT(DOW FROM v_today)::SMALLINT
    AND v_now_time >= GREATEST('00:00:00'::TIME, cs.start_time - INTERVAL '60 minutes')
    AND v_now_time <= LEAST('23:59:59'::TIME, cs.end_time + INTERVAL '60 minutes')
  ORDER BY ABS(EXTRACT(EPOCH FROM (v_now_time - cs.start_time))) ASC
  LIMIT 1;

  IF FOUND AND v_now_time > LEAST('23:59:59'::TIME, v_sched.start_time + INTERVAL '10 minutes') THEN
    v_qr_status := 'Late';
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

-- 2. MULTI-GROUP AWARE GRADE & CAPACITY DRIFT GUARDS
CREATE OR REPLACE FUNCTION public.validate_group_room_and_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_room RECORD;
  v_active_count INT;
  v_new_grade_num INT;
  v_conflict_student TEXT;
BEGIN
  IF NEW.capacity IS NULL OR NEW.capacity <= 0 THEN
    RAISE EXCEPTION 'Capacity must be a positive whole number.' USING ERRCODE = '22023';
  END IF;

  IF NEW.capacity > 500 THEN
    RAISE EXCEPTION 'GROUP_CAPACITY_MAX_EXCEEDED: Group capacity (%) cannot exceed the maximum limit of 500 students.', NEW.capacity
      USING ERRCODE = '22023';
  END IF;

  IF NEW.room_id IS NOT NULL AND (
    TG_OP = 'INSERT'
    OR NEW.room_id IS DISTINCT FROM OLD.room_id
    OR NEW.capacity IS DISTINCT FROM OLD.capacity
  ) THEN
    SELECT id, name, capacity, is_active
    INTO v_room
    FROM public.rooms
    WHERE id = NEW.room_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target room record not found.' USING ERRCODE = 'P0002';
    END IF;

    IF NEW.capacity > v_room.capacity THEN
      RAISE EXCEPTION 'ROOM_CAPACITY_EXCEEDED: Group capacity (%) exceeds room "%" maximum capacity (%).', NEW.capacity, v_room.name, v_room.capacity
        USING ERRCODE = '22023';
    END IF;

    NEW.room := v_room.name;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.capacity < OLD.capacity THEN
    SELECT COUNT(DISTINCT s.id)::INT
    INTO v_active_count
    FROM public.students s
    WHERE COALESCE(s.status, 'active') = 'active'
      AND (
        s.group_id = NEW.id
        OR EXISTS (
          SELECT 1
          FROM public.student_group_enrollments sge
          WHERE sge.student_id = s.id
            AND sge.group_id = NEW.id
        )
      );

    IF NEW.capacity < v_active_count THEN
      RAISE EXCEPTION 'GROUP_CAPACITY_BELOW_ENROLLED: Cannot reduce group capacity (%) below currently active students (%).', NEW.capacity, v_active_count
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.grade_level IS DISTINCT FROM OLD.grade_level THEN
    v_new_grade_num := public.normalize_grade_level_number(NEW.grade_level);

    SELECT s.full_name
    INTO v_conflict_student
    FROM public.students s
    WHERE COALESCE(s.status, 'active') = 'active'
      AND (
        s.group_id = NEW.id
        OR EXISTS (
          SELECT 1
          FROM public.student_group_enrollments sge
          WHERE sge.student_id = s.id
            AND sge.group_id = NEW.id
        )
      )
      AND (
        v_new_grade_num IS NULL
        OR public.normalize_grade_level_number(s.grade_level) IS NULL
        OR public.normalize_grade_level_number(s.grade_level) IS DISTINCT FROM v_new_grade_num
      )
    LIMIT 1;

    IF v_conflict_student IS NOT NULL THEN
      RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Cannot change group "%" grade level while active student "%" from another grade is enrolled.', NEW.name, v_conflict_student
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_room_capacity_and_sync()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_conflict_group TEXT;
BEGIN
  IF NEW.capacity < OLD.capacity THEN
    SELECT g.name
    INTO v_conflict_group
    FROM public.groups g
    WHERE g.room_id = NEW.id
      AND COALESCE(g.is_archived, FALSE) = FALSE
      AND (
        COALESCE(g.capacity, 30) > NEW.capacity
        OR (
          SELECT COUNT(DISTINCT s.id)::INT
          FROM public.students s
          WHERE COALESCE(s.status, 'active') = 'active'
            AND (
              s.group_id = g.id
              OR EXISTS (
                SELECT 1
                FROM public.student_group_enrollments sge
                WHERE sge.student_id = s.id
                  AND sge.group_id = g.id
              )
            )
        ) > NEW.capacity
      )
    LIMIT 1;

    IF v_conflict_group IS NOT NULL THEN
      RAISE EXCEPTION 'ROOM_CAPACITY_IN_USE: Cannot lower room capacity (%) below active group "%" capacity or enrollment.', NEW.capacity, v_conflict_group
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_student_grade_match_on_students()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_stu_num INT;
  v_grp RECORD;
  v_grp_num INT;
  v_conflict RECORD;
BEGIN
  v_stu_num := public.normalize_grade_level_number(NEW.grade_level);

  IF NEW.group_id IS NOT NULL AND (
    TG_OP = 'INSERT'
    OR NEW.group_id IS DISTINCT FROM OLD.group_id
    OR NEW.grade_level IS DISTINCT FROM OLD.grade_level
  ) THEN
    SELECT id, name, grade_level INTO v_grp
    FROM public.groups
    WHERE id = NEW.group_id;

    IF FOUND THEN
      v_grp_num := public.normalize_grade_level_number(v_grp.grade_level);
      IF v_stu_num IS NULL OR v_grp_num IS NULL OR v_stu_num <> v_grp_num THEN
        RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Student grade (%) does not match group "%" (%).', NEW.grade_level, v_grp.name, v_grp.grade_level
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.grade_level IS DISTINCT FROM OLD.grade_level THEN
    IF v_stu_num IS NULL AND EXISTS (
      SELECT 1 FROM public.student_group_enrollments e WHERE e.student_id = NEW.id
    ) THEN
      RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Student grade (%) is unrecognized while enrolled in groups.', COALESCE(NEW.grade_level, 'unknown')
        USING ERRCODE = '22023';
    END IF;

    SELECT g.name, g.grade_level
    INTO v_conflict
    FROM public.student_group_enrollments e
    JOIN public.groups g ON g.id = e.group_id
    WHERE e.student_id = NEW.id
      AND (
        public.normalize_grade_level_number(g.grade_level) IS NULL
        OR public.normalize_grade_level_number(g.grade_level) <> v_stu_num
      )
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Cannot change student grade to (%) while enrolled in group "%" (%).', NEW.grade_level, v_conflict.name, v_conflict.grade_level
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_student(
  p_student_id UUID,
  p_full_name TEXT,
  p_grade_level TEXT,
  p_group_id UUID,
  p_parent_name TEXT DEFAULT NULL,
  p_parent_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_name TEXT;
  v_grade TEXT;
  v_parent_name TEXT;
  v_parent_phone TEXT;
  v_group_name TEXT;
  v_group_archived BOOLEAN := FALSE;
  v_updated RECORD;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Student ID is required.' USING ERRCODE = '22023';
  END IF;

  v_name := btrim(COALESCE(p_full_name, ''));
  v_grade := btrim(COALESCE(p_grade_level, ''));
  IF length(v_name) < 2 THEN
    RAISE EXCEPTION 'Student full name must be at least 2 characters.' USING ERRCODE = '22023';
  END IF;
  IF length(v_grade) < 1 THEN
    RAISE EXCEPTION 'Grade level is required.' USING ERRCODE = '22023';
  END IF;

  IF p_group_id IS NOT NULL THEN
    SELECT name, COALESCE(is_archived, FALSE)
    INTO v_group_name, v_group_archived
    FROM public.groups
    WHERE id = p_group_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target class group not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_group_archived THEN
      RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot assign student to archived group "%".', v_group_name
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_parent_name := NULLIF(btrim(COALESCE(p_parent_name, '')), '');
  v_parent_phone := NULLIF(btrim(COALESCE(p_parent_phone, '')), '');

  UPDATE public.students
  SET full_name = v_name,
      grade_level = v_grade,
      group_id = p_group_id,
      parent_name = v_parent_name,
      parent_phone = v_parent_phone
  WHERE id = p_student_id
  RETURNING id, user_id, full_name, student_code, group_id, grade_level, qr_code_hash, parent_name, parent_phone, status, created_at
  INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'user_id', v_updated.user_id,
    'full_name', v_updated.full_name,
    'student_code', v_updated.student_code,
    'group_id', v_updated.group_id,
    'class_name', COALESCE(v_group_name, 'Unassigned'),
    'grade_level', v_updated.grade_level,
    'qr_code_hash', v_updated.qr_code_hash,
    'parent_name', v_updated.parent_name,
    'parent_phone', v_updated.parent_phone,
    'status', v_updated.status,
    'created_at', v_updated.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_student(UUID, TEXT, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_student(UUID, TEXT, TEXT, UUID, TEXT, TEXT) TO authenticated;

-- 3. SAFE TEACHER DELETE & MULTI-GROUP ACCURATE GROUP DELETE COUNT
CREATE OR REPLACE FUNCTION public.admin_delete_teacher(
  p_teacher_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_teacher_id IS NULL THEN
    RAISE EXCEPTION 'Teacher ID is required.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM public.assignments WHERE teacher_id = p_teacher_id)
     OR (to_regclass('public.online_exams') IS NOT NULL AND EXISTS (SELECT 1 FROM public.online_exams WHERE teacher_id = p_teacher_id))
     OR (to_regclass('public.learning_materials') IS NOT NULL AND EXISTS (SELECT 1 FROM public.learning_materials WHERE teacher_id = p_teacher_id)) THEN
    RAISE EXCEPTION 'TEACHER_HAS_ACADEMIC_RECORDS: Cannot delete teacher who has authored assignments, online exams, or learning materials.'
      USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.teachers WHERE id = p_teacher_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Teacher record not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('deleted', true, 'id', p_teacher_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_teacher(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_teacher(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_delete_group(
  p_group_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_detached INT := 0;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.groups WHERE id = p_group_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Class group not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT COUNT(*)::INT
  INTO v_detached
  FROM (
    SELECT id FROM public.students WHERE group_id = p_group_id
    UNION
    SELECT student_id FROM public.student_group_enrollments WHERE group_id = p_group_id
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

  DELETE FROM public.groups
  WHERE id = p_group_id;

  RETURN jsonb_build_object(
    'deleted', TRUE,
    'id', p_group_id,
    'detached_students', v_detached
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_group(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_group(UUID) TO authenticated;

-- 4. REQUIRE STRICTLY LATER END TIME ON SESSION EXTENSION
CREATE OR REPLACE FUNCTION public.admin_extend_class_session_and_notify(
  p_session_id UUID,
  p_new_end_time TIME,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_session RECORD;
  v_group_name TEXT;
  v_old_end_text TEXT;
  v_new_end_text TEXT;
  v_reason TEXT;
  v_notified_count INT := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_session_id IS NULL OR p_new_end_time IS NULL THEN
    RAISE EXCEPTION 'Session ID and new end time are required.' USING ERRCODE = '22023';
  END IF;

  SELECT id, group_id, start_time, end_time
  INTO v_session
  FROM public.class_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Class session not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_new_end_time <= v_session.start_time THEN
    RAISE EXCEPTION 'New end time must be after session start time.' USING ERRCODE = '22023';
  END IF;

  IF p_new_end_time <= v_session.end_time THEN
    RAISE EXCEPTION 'EXTEND_TIME_MUST_BE_LATER: New end time (%) must be later than current end time (%).',
      to_char(p_new_end_time, 'HH24:MI'),
      to_char(v_session.end_time, 'HH24:MI')
      USING ERRCODE = '22023';
  END IF;

  v_old_end_text := to_char(v_session.end_time, 'HH24:MI');
  v_new_end_text := to_char(p_new_end_time, 'HH24:MI');
  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');

  UPDATE public.class_sessions
  SET end_time = p_new_end_time,
      updated_at = NOW()
  WHERE id = p_session_id;

  SELECT name INTO v_group_name FROM public.groups WHERE id = v_session.group_id;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    WITH parent_targets AS (
      SELECT DISTINCT psl.parent_id, MIN(s.id::text)::uuid AS sample_student_id
      FROM public.parent_student_links psl
      JOIN public.students s ON s.id = psl.student_id
      WHERE COALESCE(s.status, 'active') = 'active'
        AND public.is_student_enrolled_in_group(s.id, v_session.group_id)
      GROUP BY psl.parent_id
    ),
    ins AS (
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
        pt.parent_id,
        'announcement',
        'Session End Time Extended',
        'تمديد موعد انتهاء الحصة',
        format(
          '%s session will end at %s instead of %s%s',
          COALESCE(v_group_name, 'Class'),
          v_new_end_text,
          v_old_end_text,
          CASE WHEN v_reason IS NOT NULL THEN ' — ' || v_reason ELSE '' END
        ),
        format(
          'تم تعديل موعد انتهاء حصة %s لتنتهي الساعة %s بدلاً من %s%s',
          COALESCE(v_group_name, 'المجموعة'),
          v_new_end_text,
          v_old_end_text,
          CASE WHEN v_reason IS NOT NULL THEN ' — ' || v_reason ELSE '' END
        ),
        pt.sample_student_id,
        p_session_id,
        format('session_extend_%s_%s_%s', p_session_id, pt.parent_id, extract(epoch from clock_timestamp())::bigint)
      FROM parent_targets pt
      RETURNING recipient_user_id
    )
    SELECT COUNT(*) INTO v_notified_count FROM ins;

    INSERT INTO public.notification_markers (user_id, revision_at)
    SELECT DISTINCT psl.parent_id, NOW()
    FROM public.parent_student_links psl
    JOIN public.students s ON s.id = psl.student_id
    WHERE COALESCE(s.status, 'active') = 'active'
      AND public.is_student_enrolled_in_group(s.id, v_session.group_id)
    ON CONFLICT (user_id) DO UPDATE SET revision_at = EXCLUDED.revision_at;
  END IF;

  RETURN jsonb_build_object(
    'session_id', p_session_id,
    'old_end_time', v_old_end_text,
    'new_end_time', v_new_end_text,
    'notified_parents', v_notified_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_extend_class_session_and_notify(UUID, TIME, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_extend_class_session_and_notify(UUID, TIME, TEXT) TO authenticated;

-- 5. HARDEN admin_review_group_request (LOCK ORDER, ACTIVE STATUS, CONSISTENT v_from_group_id)
CREATE OR REPLACE FUNCTION public.admin_review_group_request(
  p_request_id UUID,
  p_decision TEXT,
  p_admin_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_decision TEXT;
  v_note TEXT;
  v_req public.student_group_requests%ROWTYPE;
  v_student RECORD;
  v_to_group RECORD;
  v_from_group RECORD;
  v_from_group_id UUID;
  v_from_group_name TEXT;
  v_stu_num INT;
  v_from_num INT;
  v_to_num INT;
  v_from_subj TEXT;
  v_to_subj TEXT;
  v_next_primary UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Request ID is required.' USING ERRCODE = '22023';
  END IF;

  v_decision := LOWER(btrim(COALESCE(p_decision, '')));
  IF v_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Decision must be approved or rejected.' USING ERRCODE = '22023';
  END IF;

  v_note := NULLIF(btrim(COALESCE(p_admin_note, '')), '');
  IF v_note IS NOT NULL AND char_length(v_note) > 300 THEN
    RAISE EXCEPTION 'Response note must be 300 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_req
  FROM public.student_group_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Group request not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Conflict: Request has already been reviewed (status: %).', v_req.status USING ERRCODE = '40001';
  END IF;

  SELECT id, user_id, full_name, grade_level, status, group_id INTO v_student
  FROM public.students
  WHERE id = v_req.student_id
  FOR UPDATE;

  v_from_group_id := COALESCE(v_req.from_group_id, v_student.group_id);

  -- Acquire row locks on both groups in canonical ascending UUID order to avoid deadlocks
  IF v_from_group_id IS NOT NULL AND v_from_group_id <> v_req.to_group_id THEN
    IF v_from_group_id < v_req.to_group_id THEN
      PERFORM 1 FROM public.groups WHERE id = v_from_group_id FOR UPDATE;
      PERFORM 1 FROM public.groups WHERE id = v_req.to_group_id FOR UPDATE;
    ELSE
      PERFORM 1 FROM public.groups WHERE id = v_req.to_group_id FOR UPDATE;
      PERFORM 1 FROM public.groups WHERE id = v_from_group_id FOR UPDATE;
    END IF;
  ELSE
    PERFORM 1 FROM public.groups WHERE id = v_req.to_group_id FOR UPDATE;
  END IF;

  SELECT id, name, grade_level, subject, COALESCE(is_archived, FALSE) AS is_archived
  INTO v_to_group
  FROM public.groups
  WHERE id = v_req.to_group_id;

  IF v_from_group_id IS NOT NULL THEN
    SELECT id, name, grade_level, subject, COALESCE(is_archived, FALSE) AS is_archived
    INTO v_from_group
    FROM public.groups
    WHERE id = v_from_group_id;
    v_from_group_name := v_from_group.name;
  END IF;

  IF v_decision = 'approved' THEN
    IF COALESCE(v_student.status, 'active') <> 'active' THEN
      RAISE EXCEPTION 'STUDENT_NOT_ACTIVE: Cannot approve group request for a non-active student.'
        USING ERRCODE = '22023';
    END IF;
    IF v_to_group.id IS NULL THEN
      RAISE EXCEPTION 'Target group not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_to_group.is_archived THEN
      RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot approve request because target group "%" is archived.', v_to_group.name
        USING ERRCODE = '22023';
    END IF;
    IF v_from_group.id IS NULL THEN
      RAISE EXCEPTION 'Source group not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_from_group.is_archived THEN
      RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot approve request because source group "%" is archived.', v_from_group.name
        USING ERRCODE = '22023';
    END IF;
    IF NOT public.is_student_enrolled_in_group(v_student.id, v_from_group.id) THEN
      RAISE EXCEPTION 'STALE_ENROLLMENT: Student is no longer enrolled in source group "%".', v_from_group.name
        USING ERRCODE = '22023';
    END IF;
    IF public.is_student_enrolled_in_group(v_student.id, v_to_group.id) THEN
      RAISE EXCEPTION 'ALREADY_ENROLLED: Student is already enrolled in target group "%".', v_to_group.name
        USING ERRCODE = '22023';
    END IF;

    v_stu_num := public.normalize_grade_level_number(v_student.grade_level);
    v_from_num := public.normalize_grade_level_number(v_from_group.grade_level);
    v_to_num := public.normalize_grade_level_number(v_to_group.grade_level);
    IF v_stu_num IS NULL OR v_from_num IS NULL OR v_to_num IS NULL
       OR v_stu_num <> v_from_num OR v_stu_num <> v_to_num THEN
      RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Cannot approve request because grade levels do not match (% vs % vs %).',
        COALESCE(v_student.grade_level, 'unknown'),
        COALESCE(v_from_group.grade_level, 'unknown'),
        COALESCE(v_to_group.grade_level, 'unknown')
        USING ERRCODE = '22023';
    END IF;

    v_from_subj := public.normalize_subject_key(v_from_group.subject);
    v_to_subj := public.normalize_subject_key(v_to_group.subject);
    IF v_from_subj IS NULL OR v_to_subj IS NULL OR v_from_subj <> v_to_subj THEN
      RAISE EXCEPTION 'SUBJECT_MISMATCH: Cannot approve request across different subjects (% vs %).',
        COALESCE(v_from_group.subject, 'unknown'),
        COALESCE(v_to_group.subject, 'unknown')
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_decision = 'approved' AND v_req.request_type = 'permanent_transfer' THEN
    PERFORM set_config('edutrack.syncing_enrollments', '1', true);

    IF v_from_group_id IS NOT NULL THEN
      DELETE FROM public.student_group_enrollments
      WHERE student_id = v_req.student_id
        AND group_id = v_from_group_id;
    END IF;

    INSERT INTO public.student_group_enrollments (student_id, group_id)
    VALUES (v_req.student_id, v_req.to_group_id)
    ON CONFLICT (student_id, group_id) DO NOTHING;

    IF v_student.group_id IS NULL OR v_student.group_id = v_from_group_id THEN
      v_next_primary := v_req.to_group_id;
    ELSE
      v_next_primary := v_student.group_id;
    END IF;

    UPDATE public.students
    SET group_id = v_next_primary
    WHERE id = v_req.student_id;

    PERFORM set_config('edutrack.syncing_enrollments', '0', true);

    IF v_from_group_id IS NOT NULL THEN
      PERFORM public.recalculate_group_enrolled_count(v_from_group_id);
    END IF;
    PERFORM public.recalculate_group_enrolled_count(v_req.to_group_id);
  END IF;

  UPDATE public.student_group_requests
  SET status = v_decision,
      admin_response_note = v_note,
      reviewed_by_user_id = v_uid,
      reviewed_at = NOW()
  WHERE id = v_req.id
  RETURNING * INTO v_req;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    IF v_student.user_id IS NOT NULL THEN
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
      VALUES (
        v_student.user_id,
        'group_request',
        CASE WHEN v_decision = 'approved' THEN 'Group Request Approved' ELSE 'Group Request Rejected' END,
        CASE WHEN v_decision = 'approved' THEN 'تمت الموافقة على طلب المجموعة' ELSE 'تم رفض طلب المجموعة' END,
        format('Your request for %s was %s%s', COALESCE(v_to_group.name, 'group'), v_decision, CASE WHEN v_note IS NOT NULL THEN ': ' || v_note ELSE '' END),
        format('تم %s طلبك لمجموعة %s%s', CASE WHEN v_decision = 'approved' THEN 'قبول' ELSE 'رفض' END, COALESCE(v_to_group.name, ''), CASE WHEN v_note IS NOT NULL THEN ': ' || v_note ELSE '' END),
        v_req.student_id,
        v_req.id,
        format('group_req_%s_stu_%s', v_req.id, v_student.user_id)
      )
      ON CONFLICT DO NOTHING;

      INSERT INTO public.notification_markers (user_id, revision_at)
      VALUES (v_student.user_id, NOW())
      ON CONFLICT (user_id) DO UPDATE SET revision_at = EXCLUDED.revision_at;
    END IF;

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
      psl.parent_id,
      'group_request',
      CASE WHEN v_decision = 'approved' THEN 'Group Request Approved' ELSE 'Group Request Rejected' END,
      CASE WHEN v_decision = 'approved' THEN 'تمت الموافقة على طلب المجموعة' ELSE 'تم رفض طلب المجموعة' END,
      format('%s request for %s -> %s was %s', v_student.full_name, COALESCE(v_from_group_name, 'Group'), COALESCE(v_to_group.name, ''), v_decision),
      format('تم %s طلب %s للانتقال إلى %s', CASE WHEN v_decision = 'approved' THEN 'قبول' ELSE 'رفض' END, v_student.full_name, COALESCE(v_to_group.name, '')),
      v_req.student_id,
      v_req.id,
      format('group_req_%s_par_%s', v_req.id, psl.parent_id)
    FROM public.parent_student_links psl
    WHERE psl.student_id = v_req.student_id
    ON CONFLICT DO NOTHING;

    INSERT INTO public.notification_markers (user_id, revision_at)
    SELECT psl.parent_id, NOW()
    FROM public.parent_student_links psl
    WHERE psl.student_id = v_req.student_id
    ON CONFLICT (user_id) DO UPDATE SET revision_at = EXCLUDED.revision_at;
  END IF;

  RETURN jsonb_build_object(
    'id', v_req.id,
    'student_id', v_req.student_id,
    'request_type', v_req.request_type,
    'from_group_id', v_req.from_group_id,
    'to_group_id', v_req.to_group_id,
    'session_date', v_req.session_date,
    'reason', v_req.reason,
    'status', v_req.status,
    'admin_response_note', v_req.admin_response_note,
    'reviewed_at', v_req.reviewed_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_group_request(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_group_request(UUID, TEXT, TEXT) TO authenticated;

-- 6. HARDEN create_teacher_online_exam AGAINST PAST CLOSING & DURATION > WINDOW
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

  IF p_ends_at <= NOW() THEN
    RAISE EXCEPTION 'EXAM_END_IN_PAST: Exam closing time must be in the future.' USING ERRCODE = '22023';
  END IF;

  IF p_duration_minutes > GREATEST(1, FLOOR(EXTRACT(EPOCH FROM (p_ends_at - p_starts_at)) / 60)) THEN
    RAISE EXCEPTION 'EXAM_DURATION_EXCEEDS_WINDOW: Exam duration cannot exceed the availability window.' USING ERRCODE = '22023';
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
