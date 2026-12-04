-- =========================================================================
-- EduTrack Migration (2026-12-04)
-- Mandatory Group Weekly Schedules & Admin Attendance Schedule Guard:
--   1. Adds atomic RPC `public.admin_create_group_with_sessions` requiring >= 1
--      valid weekly session (day_of_week, start_time < end_time, room_id) when
--      creating any class group (supports 1, 2, or more sessions per week).
--   2. Prevents `public.admin_delete_class_session` from deleting the last
--      remaining session of an active (non-archived) group.
--   3. Blocks Admin manual & QR attendance recording (`validate_attendance_record`
--      and `record_qr_attendance`) if a group has zero scheduled sessions
--      (`NO_GROUP_SCHEDULE`), while preserving Admin override anytime for
--      scheduled groups.
-- =========================================================================

-- 1. ATOMIC GROUP + SESSIONS CREATION RPC
CREATE OR REPLACE FUNCTION public.admin_create_group_with_sessions(
  p_name TEXT,
  p_grade_level TEXT,
  p_subject TEXT DEFAULT 'General',
  p_room_id UUID DEFAULT NULL,
  p_room TEXT DEFAULT NULL,
  p_capacity INTEGER DEFAULT 30,
  p_teacher_id UUID DEFAULT NULL,
  p_sessions JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_name TEXT;
  v_grade TEXT;
  v_subject TEXT;
  v_default_room_id UUID := p_room_id;
  v_default_room_name TEXT;
  v_room_rec RECORD;
  v_elem JSONB;
  v_day INT;
  v_start TIME;
  v_end TIME;
  v_sess_room_id UUID;
  v_sess_notes TEXT;
  v_schedule_summary TEXT;
  v_group public.groups%ROWTYPE;
  v_session public.class_sessions%ROWTYPE;
  v_sessions_out JSONB := '[]'::jsonb;
  v_teacher_name TEXT;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  v_name := btrim(COALESCE(p_name, ''));
  IF v_name = '' THEN
    RAISE EXCEPTION 'Group/Class name is required.' USING ERRCODE = '22023';
  END IF;

  v_grade := btrim(COALESCE(p_grade_level, ''));
  IF v_grade = '' THEN
    RAISE EXCEPTION 'Grade level is required.' USING ERRCODE = '22023';
  END IF;

  IF p_capacity IS NULL OR p_capacity <= 0 THEN
    RAISE EXCEPTION 'Capacity must be a positive whole number.' USING ERRCODE = '22023';
  END IF;

  IF p_capacity > 500 THEN
    RAISE EXCEPTION 'Capacity cannot exceed the maximum limit of 500 students.' USING ERRCODE = '22023';
  END IF;

  IF p_sessions IS NULL OR jsonb_typeof(p_sessions) <> 'array' OR jsonb_array_length(p_sessions) < 1 THEN
    RAISE EXCEPTION 'GROUP_SCHEDULE_REQUIRED: At least one weekly class session (day, start time, end time) is required to create a group.'
      USING ERRCODE = '22023';
  END IF;

  v_subject := COALESCE(NULLIF(btrim(COALESCE(p_subject, '')), ''), 'General');

  IF v_default_room_id IS NOT NULL THEN
    SELECT id, name, is_active
    INTO v_room_rec
    FROM public.rooms
    WHERE id = v_default_room_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target room record not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_room_rec.is_active IS NOT TRUE THEN
      RAISE EXCEPTION 'INACTIVE_ROOM: Selected room is inactive or does not exist.' USING ERRCODE = '23514';
    END IF;

    v_default_room_name := v_room_rec.name;
  ELSIF NULLIF(btrim(COALESCE(p_room, '')), '') IS NOT NULL THEN
    SELECT id, name, is_active
    INTO v_room_rec
    FROM public.rooms
    WHERE lower(btrim(name)) = lower(btrim(p_room))
      AND is_active IS TRUE
    LIMIT 1;

    IF FOUND THEN
      v_default_room_id := v_room_rec.id;
      v_default_room_name := v_room_rec.name;
    END IF;
  END IF;

  -- Validate every draft session before inserting the group
  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_sessions) LOOP
    IF (v_elem->>'day_of_week') IS NULL OR btrim(v_elem->>'day_of_week') = '' THEN
      RAISE EXCEPTION 'SESSION_TIME_INVALID: Each scheduled session requires a valid day of week.' USING ERRCODE = '22023';
    END IF;

    v_day := (v_elem->>'day_of_week')::INT;
    IF v_day < 0 OR v_day > 6 THEN
      RAISE EXCEPTION 'SESSION_TIME_INVALID: Day of week must be between 0 (Sunday) and 6 (Saturday).' USING ERRCODE = '22023';
    END IF;

    IF NULLIF(btrim(COALESCE(v_elem->>'start_time', '')), '') IS NULL
       OR NULLIF(btrim(COALESCE(v_elem->>'end_time', '')), '') IS NULL THEN
      RAISE EXCEPTION 'SESSION_TIME_INVALID: Session start time and end time are required.' USING ERRCODE = '22023';
    END IF;

    v_start := (v_elem->>'start_time')::TIME;
    v_end := (v_elem->>'end_time')::TIME;
    IF v_end <= v_start THEN
      RAISE EXCEPTION 'SESSION_TIME_INVALID: Session end time must be strictly after start time.' USING ERRCODE = '22023';
    END IF;

    v_sess_room_id := COALESCE(NULLIF(btrim(COALESCE(v_elem->>'room_id', '')), '')::UUID, v_default_room_id);
    IF v_sess_room_id IS NULL THEN
      RAISE EXCEPTION 'ROOM_REQUIRED: An active room must be selected to schedule class sessions.' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- Build deterministic readable weekly summary ordered by day & start_time
  SELECT string_agg(
    (ARRAY['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])[((elem->>'day_of_week')::INT + 1)]
    || ' ' || to_char((elem->>'start_time')::TIME, 'HH24:MI')
    || '-' || to_char((elem->>'end_time')::TIME, 'HH24:MI'),
    ', '
    ORDER BY (elem->>'day_of_week')::INT ASC, (elem->>'start_time')::TIME ASC
  )
  INTO v_schedule_summary
  FROM jsonb_array_elements(p_sessions) AS elem;

  INSERT INTO public.groups (
    name,
    grade_level,
    subject,
    room_id,
    room,
    capacity,
    teacher_id,
    schedule
  )
  VALUES (
    v_name,
    v_grade,
    v_subject,
    v_default_room_id,
    COALESCE(v_default_room_name, NULLIF(btrim(COALESCE(p_room, '')), ''), 'Room 204'),
    p_capacity,
    p_teacher_id,
    v_schedule_summary
  )
  RETURNING * INTO v_group;

  -- Insert all sessions atomically; trigger enforces room/teacher/group overlap rules
  FOR v_elem IN
    SELECT elem
    FROM jsonb_array_elements(p_sessions) AS elem
    ORDER BY (elem->>'day_of_week')::INT ASC, (elem->>'start_time')::TIME ASC
  LOOP
    v_day := (v_elem->>'day_of_week')::INT;
    v_start := (v_elem->>'start_time')::TIME;
    v_end := (v_elem->>'end_time')::TIME;
    v_sess_room_id := COALESCE(NULLIF(btrim(COALESCE(v_elem->>'room_id', '')), '')::UUID, v_default_room_id);
    v_sess_notes := NULLIF(btrim(COALESCE(v_elem->>'notes', '')), '');

    INSERT INTO public.class_sessions (
      group_id,
      room_id,
      day_of_week,
      start_time,
      end_time,
      notes
    )
    VALUES (
      v_group.id,
      v_sess_room_id,
      v_day::SMALLINT,
      v_start,
      v_end,
      v_sess_notes
    )
    RETURNING * INTO v_session;

    v_sessions_out := v_sessions_out || jsonb_build_array(
      jsonb_build_object(
        'id', v_session.id,
        'group_id', v_session.group_id,
        'room_id', v_session.room_id,
        'day_of_week', v_session.day_of_week,
        'start_time', to_char(v_session.start_time, 'HH24:MI'),
        'end_time', to_char(v_session.end_time, 'HH24:MI'),
        'notes', v_session.notes
      )
    );
  END LOOP;

  IF v_group.teacher_id IS NOT NULL THEN
    SELECT full_name INTO v_teacher_name FROM public.teachers WHERE id = v_group.teacher_id;
  END IF;

  BEGIN
    INSERT INTO public.activity_logs (title, description, type)
    VALUES (
      'Class group created',
      format('%s • %s', v_group.name, v_group.subject),
      'schedule'
    );
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  RETURN jsonb_build_object(
    'id', v_group.id,
    'name', v_group.name,
    'grade_level', v_group.grade_level,
    'teacher_id', v_group.teacher_id,
    'teacher_name', COALESCE(v_teacher_name, 'Unassigned'),
    'subject', v_group.subject,
    'room_id', v_group.room_id,
    'room', v_group.room,
    'capacity', v_group.capacity,
    'enrolled_count', COALESCE(v_group.enrolled_count, 0),
    'schedule', v_group.schedule,
    'is_archived', COALESCE(v_group.is_archived, FALSE),
    'created_at', v_group.created_at,
    'updated_at', v_group.updated_at,
    'sessions', v_sessions_out
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_group_with_sessions(TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_group_with_sessions(TEXT, TEXT, TEXT, UUID, TEXT, INTEGER, UUID, JSONB) TO authenticated;

-- 2. PREVENT DELETING THE LAST REMAINING SESSION OF AN ACTIVE GROUP
CREATE OR REPLACE FUNCTION public.admin_delete_class_session(
  p_session_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_group_id UUID;
  v_group_archived BOOLEAN := FALSE;
  v_session_count INT := 0;
  v_remaining_summary TEXT;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'Session ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT group_id
  INTO v_group_id
  FROM public.class_sessions
  WHERE id = p_session_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Class session record not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(is_archived, FALSE)
  INTO v_group_archived
  FROM public.groups
  WHERE id = v_group_id
  FOR UPDATE;

  SELECT COUNT(*)::INT
  INTO v_session_count
  FROM public.class_sessions
  WHERE group_id = v_group_id;

  IF NOT v_group_archived AND v_session_count <= 1 THEN
    RAISE EXCEPTION 'CANNOT_DELETE_LAST_SESSION: Active class groups must keep at least one scheduled weekly session. Edit this session or add another session before deleting it.'
      USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.class_sessions WHERE id = p_session_id;

  SELECT string_agg(
    (ARRAY['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])[cs.day_of_week + 1]
    || ' ' || to_char(cs.start_time, 'HH24:MI')
    || '-' || to_char(cs.end_time, 'HH24:MI'),
    ', '
    ORDER BY cs.day_of_week ASC, cs.start_time ASC
  )
  INTO v_remaining_summary
  FROM public.class_sessions cs
  WHERE cs.group_id = v_group_id;

  IF v_remaining_summary IS NOT NULL THEN
    UPDATE public.groups
    SET schedule = v_remaining_summary,
        updated_at = NOW()
    WHERE id = v_group_id;
  END IF;

  RETURN jsonb_build_object('deleted', true, 'id', p_session_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_class_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_class_session(UUID) TO authenticated;

-- 3. BLOCK ATTENDANCE WHEN GROUP HAS ZERO SCHEDULED SESSIONS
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

  IF NOT EXISTS (
    SELECT 1
    FROM public.class_sessions cs
    WHERE cs.group_id = NEW.group_id
  ) THEN
    RAISE EXCEPTION 'NO_GROUP_SCHEDULE: Cannot record attendance for a class group without any scheduled weekly sessions. Add at least one session in Rooms & Schedules first.'
      USING ERRCODE = '22023';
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

  IF NOT EXISTS (
    SELECT 1
    FROM public.class_sessions cs
    WHERE cs.group_id = p_group_id
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'NO_GROUP_SCHEDULE',
      'message', 'This class group has no scheduled weekly sessions. Add at least one session in Rooms & Schedules before recording attendance.'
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
