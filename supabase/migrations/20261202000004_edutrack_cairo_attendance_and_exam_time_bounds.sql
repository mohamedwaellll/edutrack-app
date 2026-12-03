-- Anchor the comparison to the class date: arithmetic on TIME alone wraps at midnight.
CREATE OR REPLACE FUNCTION public.classify_qr_attendance(
  p_group_id UUID, p_day DATE, p_check_in TIME
) RETURNS public.attendance_status
LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN (
    SELECT p_day + p_check_in > p_day + cs.start_time + INTERVAL '10 minutes'
    FROM public.class_sessions cs
    WHERE cs.group_id = p_group_id
      AND cs.day_of_week = EXTRACT(DOW FROM p_day)
      AND p_day + p_check_in BETWEEN p_day + cs.start_time - INTERVAL '60 minutes'
                                 AND p_day + cs.end_time + INTERVAL '60 minutes'
    ORDER BY ABS(EXTRACT(EPOCH FROM (p_check_in - cs.start_time))), cs.start_time
    LIMIT 1
  ) THEN 'Late' ELSE 'Present' END::public.attendance_status;
$$;
REVOKE ALL ON FUNCTION public.classify_qr_attendance(UUID, DATE, TIME) FROM PUBLIC, anon, authenticated;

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

  IF make_interval(mins => p_duration_minutes) > p_ends_at - p_starts_at THEN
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
