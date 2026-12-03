-- =========================================================================
-- EduTrack Batch 7A Migration (2026-11-28)
-- Full Multi-Group Real-Day Support:
-- 1. Per-Group Daily Attendance Uniqueness: UNIQUE (student_id, group_id, date)
-- 2. Attendance triggers, QR scans (admin + teacher), and manual attendance
--    check public.is_student_enrolled_in_group(student_id, group_id)
-- 3. Portal attendance lists include group_id & group_name
-- 4. Assignments, assignment PDF storage/downloads, submissions, online exams,
--    learning materials, group discussion chats, and teacher grades/notes work
--    across EVERY group a student is enrolled in (primary + secondary)
-- =========================================================================

-- 1. BACKFILL ANY NULL attendance.group_id AND REPLACE DAILY UNIQUE CONSTRAINT
UPDATE public.attendance a
SET group_id = s.group_id
FROM public.students s
WHERE a.student_id = s.id
  AND a.group_id IS NULL
  AND s.group_id IS NOT NULL;

ALTER TABLE public.attendance
  DROP CONSTRAINT IF EXISTS unique_daily_attendance;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'unique_daily_group_attendance'
      AND conrelid = 'public.attendance'::regclass
  ) THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT unique_daily_group_attendance UNIQUE (student_id, group_id, date);
  END IF;
END $$;

-- 2. MULTI-GROUP ATTENDANCE VALIDATION TRIGGER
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

  IF NOT public.is_student_enrolled_in_group(NEW.student_id, NEW.group_id) THEN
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
        IF NEW.date = cairo_today THEN
          NEW.check_in_time := cairo_now_time;
        ELSE
          NEW.check_in_time := NULL;
        END IF;
      ELSIF NEW.date <> cairo_today AND NEW.check_in_time = cairo_now_time THEN
        NEW.check_in_time := NULL;
      END IF;
    ELSE
      IF NEW.check_in_time IS NULL THEN
        IF NEW.date = cairo_today THEN
          NEW.check_in_time := cairo_now_time;
        ELSE
          NEW.check_in_time := NULL;
        END IF;
      ELSIF NEW.date <> cairo_today AND NEW.check_in_time = cairo_now_time THEN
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

-- 3. ADMIN CONCURRENCY-SAFE PER-GROUP QR ATTENDANCE RPC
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

  IF NOT public.is_student_enrolled_in_group(v_student.id, p_group_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_MISMATCH',
      'message', format('Student "%s" belongs to a different class group', v_student.full_name)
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
          'method', v_existing.scan_method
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
        'method', 'qr'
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
          'method', v_existing.scan_method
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

-- 4. TEACHER ATTENDANCE RPCS (ROSTER, MANUAL SAVE, PER-GROUP QR SCAN)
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
        'date', v_target_date
      )
      ORDER BY st.full_name ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.students st
  LEFT JOIN public.attendance a
    ON a.student_id = st.id
   AND a.group_id = p_group_id
   AND a.date = v_target_date
  WHERE public.is_student_enrolled_in_group(st.id, p_group_id)
    AND st.status = 'active';

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_group_attendance(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_group_attendance(UUID, DATE) TO authenticated;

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

  SELECT teacher_id, name INTO v_group_teacher_id, v_group_name
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: You are not currently assigned to this group.' USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name, student_code, group_id, status
  INTO v_student
  FROM public.students
  WHERE id = p_student_id
  FOR SHARE;

  IF NOT FOUND OR NOT public.is_student_enrolled_in_group(v_student.id, p_group_id) THEN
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
    'method', v_saved.scan_method
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_teacher_student_attendance(UUID, UUID, DATE, public.attendance_status) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_teacher_student_attendance(UUID, UUID, DATE, public.attendance_status) TO authenticated;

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
  v_student RECORD;
  v_today DATE;
  v_now_time TIME;
  v_existing RECORD;
  v_result RECORD;
  v_has_any_group BOOLEAN := FALSE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Unauthorized: Teacher privileges required for teacher QR scanning.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Teacher record not linked to this account.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_REQUIRED',
      'message', 'A target class group is required before scanning'
    );
  END IF;

  SELECT teacher_id INTO v_group_teacher_id
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: You are not currently assigned to this group.' USING ERRCODE = '42501';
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

  IF NOT public.is_student_enrolled_in_group(v_student.id, p_group_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_MISMATCH',
      'message', format('Student "%s" belongs to a different class group', v_student.full_name)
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
          'method', v_existing.scan_method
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
        'method', 'qr'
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
          'method', v_existing.scan_method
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

-- 5. PORTAL ATTENDANCE WITH GROUP_ID & GROUP_NAME
CREATE OR REPLACE FUNCTION public.get_student_portal_data()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_student RECORD;
  v_groups JSONB;
  v_attendance JSONB;
  v_grades JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND OR v_profile_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Access denied: Verified student profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT
    s.id,
    s.full_name,
    s.student_code,
    s.grade_level,
    s.status,
    s.status_reason_category,
    s.status_reason,
    s.group_id,
    g.name AS group_name,
    g.grade_level AS group_grade_level
  INTO v_student
  FROM public.students s
  LEFT JOIN public.groups g ON g.id = s.group_id
  WHERE s.user_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'linked', FALSE,
      'student', NULL,
      'attendance', '[]'::jsonb,
      'grades', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', g.id,
        'name', g.name,
        'grade_level', g.grade_level,
        'subject', g.subject
      )
      ORDER BY (g.id = v_student.group_id) DESC, lower(g.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_groups
  FROM public.groups g
  WHERE public.is_student_enrolled_in_group(v_student.id, g.id);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'date', a.date,
        'status', a.status,
        'check_in_time', CASE
          WHEN a.check_in_time IS NULL THEN NULL
          ELSE to_char(a.check_in_time, 'HH24:MI')
        END,
        'group_id', a.group_id,
        'group_name', ag.name
      )
      ORDER BY a.date DESC, a.created_at DESC, a.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_attendance
  FROM public.attendance a
  LEFT JOIN public.groups ag ON ag.id = a.group_id
  WHERE a.student_id = v_student.id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', gr.id,
        'assessment_title', gr.assessment_title,
        'grade_type', gr.grade_type,
        'score', gr.score,
        'max_score', gr.max_score,
        'assessment_date', gr.assessment_date
      )
      ORDER BY gr.assessment_date DESC, gr.created_at DESC, gr.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_grades
  FROM public.grades gr
  WHERE gr.student_id = v_student.id;

  RETURN jsonb_build_object(
    'linked', TRUE,
    'student', (
      jsonb_build_object(
        'id', v_student.id,
        'full_name', v_student.full_name,
        'student_code', v_student.student_code,
        'grade_level', v_student.grade_level,
        'status', v_student.status,
        'group', CASE
          WHEN v_student.group_id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', v_student.group_id,
            'name', v_student.group_name,
            'grade_level', v_student.group_grade_level
          )
        END,
        'groups', v_groups
      ) || CASE
        WHEN v_student.status = 'suspended'
          AND (v_student.status_reason_category IS NOT NULL OR v_student.status_reason IS NOT NULL)
        THEN jsonb_build_object(
          'status_reason_category', v_student.status_reason_category,
          'status_reason', v_student.status_reason
        )
        ELSE '{}'::jsonb
      END
    ),
    'attendance', v_attendance,
    'grades', v_grades
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_portal_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_portal_data() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_parent_child_details(p_student_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_student RECORD;
  v_groups JSONB;
  v_attendance JSONB;
  v_grades JSONB;
  v_notes JSONB;
BEGIN
  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Invalid input: student_id is required.' USING ERRCODE = '22023';
  END IF;

  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND OR v_profile_role IS DISTINCT FROM 'parent' THEN
    RAISE EXCEPTION 'Access denied: Verified parent profile required.' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.parent_student_links l
  WHERE l.parent_id = v_uid
    AND l.student_id = p_student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Child is not linked to the authenticated parent account.' USING ERRCODE = '42501';
  END IF;

  SELECT
    s.id,
    s.full_name,
    s.student_code,
    s.grade_level,
    s.status,
    s.status_reason_category,
    s.status_reason,
    s.group_id,
    g.name AS group_name,
    g.grade_level AS group_grade_level
  INTO v_student
  FROM public.students s
  LEFT JOIN public.groups g ON g.id = s.group_id
  WHERE s.id = p_student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Linked child record is unavailable.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', g.id,
        'name', g.name,
        'grade_level', g.grade_level,
        'subject', g.subject
      )
      ORDER BY (g.id = v_student.group_id) DESC, lower(g.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_groups
  FROM public.groups g
  WHERE public.is_student_enrolled_in_group(v_student.id, g.id);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'date', a.date,
        'status', a.status,
        'check_in_time', CASE
          WHEN a.check_in_time IS NULL THEN NULL
          ELSE to_char(a.check_in_time, 'HH24:MI')
        END,
        'group_id', a.group_id,
        'group_name', ag.name
      )
      ORDER BY a.date DESC, a.created_at DESC, a.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_attendance
  FROM public.attendance a
  LEFT JOIN public.groups ag ON ag.id = a.group_id
  WHERE a.student_id = v_student.id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', gr.id,
        'assessment_title', gr.assessment_title,
        'grade_type', gr.grade_type,
        'score', gr.score,
        'max_score', gr.max_score,
        'assessment_date', gr.assessment_date
      )
      ORDER BY gr.assessment_date DESC, gr.created_at DESC, gr.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_grades
  FROM public.grades gr
  WHERE gr.student_id = v_student.id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', tn.id,
        'author_name', t.full_name,
        'feedback_text', tn.feedback_text,
        'note_date', to_char(tn.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
        'created_at', to_char(tn.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      )
      ORDER BY tn.created_at DESC, tn.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_notes
  FROM public.teacher_notes tn
  JOIN public.teachers t ON t.id = tn.teacher_id
  WHERE tn.student_id = v_student.id
    AND tn.is_parent_visible IS TRUE;

  RETURN jsonb_build_object(
    'child', (
      jsonb_build_object(
        'id', v_student.id,
        'full_name', v_student.full_name,
        'student_code', v_student.student_code,
        'grade_level', v_student.grade_level,
        'status', v_student.status,
        'group', CASE
          WHEN v_student.group_id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', v_student.group_id,
            'name', v_student.group_name,
            'grade_level', v_student.group_grade_level
          )
        END,
        'groups', v_groups
      ) || CASE
        WHEN v_student.status = 'suspended'
          AND (v_student.status_reason_category IS NOT NULL OR v_student.status_reason IS NOT NULL)
        THEN jsonb_build_object(
          'status_reason_category', v_student.status_reason_category,
          'status_reason', v_student.status_reason
        )
        ELSE '{}'::jsonb
      END
    ),
    'attendance', v_attendance,
    'grades', v_grades,
    'notes', v_notes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_parent_child_details(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_parent_child_details(UUID) TO authenticated;

-- 6. ASSIGNMENTS & SUBMISSION STORAGE ACCESS ACROSS ALL ENROLLED GROUPS
CREATE OR REPLACE FUNCTION public.get_student_assignments()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_student RECORD;
  v_assignments JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND OR v_profile_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Access denied: Verified student profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT s.id
  INTO v_student
  FROM public.students s
  WHERE s.user_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'linked', FALSE,
      'assignments', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'group_id', a.group_id,
        'group_name', COALESCE(g.name, ''),
        'title', a.title,
        'instructions', a.instructions,
        'due_at', a.due_at,
        'created_at', a.created_at,
        'assignment_version', a.assignment_version,
        'is_past_due', (NOW() >= a.due_at),
        'attachment', CASE
          WHEN att.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', att.id,
            'file_name', att.file_name,
            'mime_type', att.mime_type,
            'size_bytes', att.size_bytes
          )
        END,
        'submission', CASE
          WHEN sub.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', sub.id,
            'answer_text', sub.answer_text,
            'submitted_at', sub.submitted_at,
            'updated_at', sub.updated_at,
            'attachment', CASE
              WHEN sub_att.id IS NULL THEN NULL
              ELSE jsonb_build_object(
                'id', sub_att.id,
                'file_name', sub_att.file_name,
                'mime_type', sub_att.mime_type,
                'size_bytes', sub_att.size_bytes
              )
            END
          )
        END,
        'grade', CASE
          WHEN gr.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', gr.id,
            'score', gr.score,
            'max_score', gr.max_score,
            'assessment_date', gr.assessment_date,
            'updated_at', gr.updated_at,
            'grade_version', gr.grade_version
          )
        END
      )
      ORDER BY a.due_at ASC, a.created_at DESC, a.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_assignments
  FROM public.assignments a
  JOIN public.groups g ON g.id = a.group_id
  LEFT JOIN public.assignment_attachments att
    ON att.assignment_id = a.id
  LEFT JOIN public.assignment_submissions sub
    ON sub.assignment_id = a.id
   AND sub.student_id = v_student.id
  LEFT JOIN public.assignment_submission_attachments sub_att
    ON sub_att.submission_id = sub.id
  LEFT JOIN public.grades gr
    ON gr.assignment_submission_id = sub.id
  WHERE public.is_student_enrolled_in_group(v_student.id, a.group_id);

  RETURN jsonb_build_object(
    'linked', TRUE,
    'assignments', v_assignments
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_assignments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_assignments() TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_student_assignment(
  p_assignment_id UUID,
  p_answer_text TEXT DEFAULT NULL,
  p_attachment_path TEXT DEFAULT NULL,
  p_attachment_name TEXT DEFAULT NULL,
  p_attachment_size INTEGER DEFAULT NULL,
  p_attachment_mime_type TEXT DEFAULT NULL,
  p_expected_assignment_version INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_student RECORD;
  v_assignment RECORD;
  v_clean_answer TEXT;
  v_has_new_attachment BOOLEAN;
  v_clean_path TEXT;
  v_clean_name TEXT;
  v_clean_mime TEXT;
  v_obj RECORD;
  v_existing_sub_id UUID := NULL;
  v_existing_att_id UUID := NULL;
  v_existing_att_path TEXT := NULL;
  v_existing_att_name TEXT := NULL;
  v_existing_att_mime TEXT := NULL;
  v_existing_att_size INTEGER := NULL;
  v_previous_path TEXT := NULL;
  v_saved RECORD;
  v_saved_att RECORD;
  v_attachment_json JSONB := NULL;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid
  FOR SHARE;

  IF NOT FOUND OR v_profile_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Access denied: Verified student profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status
  INTO v_student
  FROM public.students
  WHERE user_id = v_uid
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Your account is not linked to a student record.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Access denied: Only active students can submit assignments.' USING ERRCODE = '42501';
  END IF;

  IF p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'Assignment is required.';
  END IF;

  SELECT id, group_id, title, instructions, due_at, assignment_version
  INTO v_assignment
  FROM public.assignments
  WHERE id = p_assignment_id
  FOR SHARE;

  IF NOT FOUND OR NOT public.is_student_enrolled_in_group(v_student.id, v_assignment.group_id) THEN
    RAISE EXCEPTION 'Access denied: This assignment does not belong to your current group.' USING ERRCODE = '42501';
  END IF;

  IF p_expected_assignment_version IS NOT NULL
     AND v_assignment.assignment_version IS DISTINCT FROM p_expected_assignment_version THEN
    RETURN jsonb_build_object(
      'saved', FALSE,
      'conflict', TRUE,
      'assignment', jsonb_build_object(
        'id', v_assignment.id,
        'title', v_assignment.title,
        'instructions', v_assignment.instructions,
        'due_at', v_assignment.due_at,
        'assignment_version', v_assignment.assignment_version,
        'is_past_due', (NOW() >= v_assignment.due_at)
      )
    );
  END IF;

  IF NOW() >= v_assignment.due_at THEN
    RAISE EXCEPTION 'Submission deadline has passed.';
  END IF;

  v_clean_answer := NULLIF(btrim(COALESCE(p_answer_text, '')), '');

  v_has_new_attachment := (
    p_attachment_path IS NOT NULL
    OR p_attachment_name IS NOT NULL
    OR p_attachment_size IS NOT NULL
    OR p_attachment_mime_type IS NOT NULL
  );

  IF v_has_new_attachment THEN
    v_clean_path := btrim(COALESCE(p_attachment_path, ''));
    v_clean_name := btrim(COALESCE(p_attachment_name, ''));
    v_clean_mime := lower(btrim(COALESCE(p_attachment_mime_type, '')));

    IF v_clean_path = '' OR v_clean_name = '' THEN
      RAISE EXCEPTION 'Attachment path and file name are required.';
    END IF;

    IF v_clean_path LIKE '%..%'
       OR v_clean_path NOT LIKE (v_student.id::text || '/' || v_assignment.id::text || '/%')
       OR lower(v_clean_path) NOT LIKE '%.pdf' THEN
      RAISE EXCEPTION 'Invalid submission attachment storage path.';
    END IF;

    IF v_clean_mime IS DISTINCT FROM 'application/pdf' THEN
      RAISE EXCEPTION 'Only PDF attachments are allowed.';
    END IF;

    IF p_attachment_size IS NULL OR p_attachment_size <= 0 OR p_attachment_size > 5242880 THEN
      RAISE EXCEPTION 'Attachment size must be between 1 byte and 5 MB.';
    END IF;

    IF to_regclass('storage.objects') IS NOT NULL THEN
      SELECT id, metadata
      INTO v_obj
      FROM storage.objects
      WHERE bucket_id = 'assignment-submissions'
        AND name = v_clean_path
        AND (owner IS NULL OR owner = v_uid);

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Uploaded submission PDF was not found in private storage.';
      END IF;

      IF COALESCE(v_obj.metadata->>'mimetype', '') IS DISTINCT FROM 'application/pdf' THEN
        RAISE EXCEPTION 'Only PDF attachments are allowed.';
      END IF;

      IF COALESCE((v_obj.metadata->>'size')::bigint, 0) <= 0 OR COALESCE((v_obj.metadata->>'size')::bigint, 0) > 5242880 THEN
        RAISE EXCEPTION 'Attachment size must be between 1 byte and 5 MB.';
      END IF;
    END IF;
  END IF;

  SELECT id
  INTO v_existing_sub_id
  FROM public.assignment_submissions
  WHERE assignment_id = v_assignment.id
    AND student_id = v_student.id
  FOR UPDATE;

  IF v_existing_sub_id IS NOT NULL THEN
    SELECT id, object_path, file_name, mime_type, size_bytes
    INTO v_existing_att_id, v_existing_att_path, v_existing_att_name, v_existing_att_mime, v_existing_att_size
    FROM public.assignment_submission_attachments
    WHERE submission_id = v_existing_sub_id
    FOR UPDATE;
  END IF;

  IF v_clean_answer IS NULL AND NOT v_has_new_attachment AND v_existing_att_id IS NULL THEN
    RAISE EXCEPTION 'Answer text is required unless a PDF attachment is provided.';
  END IF;

  INSERT INTO public.assignment_submissions (
    assignment_id,
    student_id,
    answer_text,
    submitted_at,
    updated_at
  )
  VALUES (
    v_assignment.id,
    v_student.id,
    v_clean_answer,
    NOW(),
    NOW()
  )
  ON CONFLICT (assignment_id, student_id)
  DO UPDATE SET
    answer_text = EXCLUDED.answer_text,
    updated_at = NOW()
  RETURNING id, assignment_id, student_id, answer_text, submitted_at, updated_at
  INTO v_saved;

  IF v_has_new_attachment THEN
    IF v_existing_att_id IS NOT NULL AND v_existing_att_path IS DISTINCT FROM v_clean_path THEN
      v_previous_path := v_existing_att_path;
    END IF;

    INSERT INTO public.assignment_submission_attachments (
      submission_id,
      bucket_id,
      object_path,
      file_name,
      mime_type,
      size_bytes,
      uploaded_by,
      updated_at
    )
    VALUES (
      v_saved.id,
      'assignment-submissions',
      v_clean_path,
      v_clean_name,
      'application/pdf',
      p_attachment_size,
      v_uid,
      NOW()
    )
    ON CONFLICT (submission_id)
    DO UPDATE SET
      object_path = EXCLUDED.object_path,
      file_name = EXCLUDED.file_name,
      mime_type = EXCLUDED.mime_type,
      size_bytes = EXCLUDED.size_bytes,
      uploaded_by = EXCLUDED.uploaded_by,
      updated_at = NOW()
    RETURNING id, file_name, mime_type, size_bytes
    INTO v_saved_att;

    v_attachment_json := jsonb_build_object(
      'id', v_saved_att.id,
      'file_name', v_saved_att.file_name,
      'mime_type', v_saved_att.mime_type,
      'size_bytes', v_saved_att.size_bytes
    );
  ELSIF v_existing_att_id IS NOT NULL THEN
    v_attachment_json := jsonb_build_object(
      'id', v_existing_att_id,
      'file_name', v_existing_att_name,
      'mime_type', v_existing_att_mime,
      'size_bytes', v_existing_att_size
    );
  END IF;

  RETURN jsonb_build_object(
    'saved', TRUE,
    'conflict', FALSE,
    'submission',
    jsonb_build_object(
      'id', v_saved.id,
      'assignment_id', v_saved.assignment_id,
      'answer_text', v_saved.answer_text,
      'submitted_at', v_saved.submitted_at,
      'updated_at', v_saved.updated_at,
      'attachment', v_attachment_json
    ),
    'previous_object_path', v_previous_path
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_assignment(UUID, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_assignment(UUID, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_parent_child_assignments(p_student_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_student RECORD;
  v_assignments JSONB;
BEGIN
  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Invalid input: student_id is required.' USING ERRCODE = '22023';
  END IF;

  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND OR v_profile_role IS DISTINCT FROM 'parent' THEN
    RAISE EXCEPTION 'Access denied: Verified parent profile required.' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.parent_student_links l
  WHERE l.parent_id = v_uid
    AND l.student_id = p_student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Child is not linked to the authenticated parent account.' USING ERRCODE = '42501';
  END IF;

  SELECT s.id
  INTO v_student
  FROM public.students s
  WHERE s.id = p_student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Linked child record is unavailable.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'group_id', a.group_id,
        'group_name', g.name,
        'title', a.title,
        'due_at', a.due_at,
        'is_past_due', (NOW() >= a.due_at),
        'status', CASE
          WHEN gr.id IS NOT NULL THEN 'graded'
          WHEN sub.id IS NOT NULL THEN 'pending_grading'
          WHEN NOW() >= a.due_at THEN 'missed'
          ELSE 'not_submitted'
        END,
        'grade', CASE
          WHEN gr.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'score', gr.score,
            'max_score', gr.max_score
          )
        END
      )
      ORDER BY a.due_at ASC, a.created_at DESC, a.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_assignments
  FROM public.assignments a
  JOIN public.groups g ON g.id = a.group_id
  LEFT JOIN public.assignment_submissions sub
    ON sub.assignment_id = a.id
   AND sub.student_id = v_student.id
  LEFT JOIN public.grades gr
    ON gr.assignment_submission_id = sub.id
  WHERE public.is_student_enrolled_in_group(v_student.id, a.group_id);

  RETURN jsonb_build_object(
    'student_id', v_student.id,
    'assignments', v_assignments
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_parent_child_assignments(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_parent_child_assignments(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.authorize_assignment_attachment_download(
  p_attachment_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_att RECORD;
  v_teacher_id UUID;
  v_group_teacher_id UUID;
  v_student RECORD;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_attachment_id IS NULL THEN
    RAISE EXCEPTION 'Attachment ID is required.';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Verified profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT
    att.id,
    att.assignment_id,
    att.bucket_id,
    att.object_path,
    att.file_name,
    att.mime_type,
    att.size_bytes,
    a.group_id
  INTO v_att
  FROM public.assignment_attachments att
  JOIN public.assignments a ON a.id = att.assignment_id
  WHERE att.id = p_attachment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: You are not authorized to access this attachment.' USING ERRCODE = '42501';
  END IF;

  IF v_profile_role = 'admin' THEN
    NULL;
  ELSIF v_profile_role = 'teacher' THEN
    SELECT id INTO v_teacher_id
    FROM public.teachers
    WHERE user_id = v_uid;

    SELECT teacher_id INTO v_group_teacher_id
    FROM public.groups
    WHERE id = v_att.group_id;

    IF v_teacher_id IS NULL OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
      RAISE EXCEPTION 'Access denied: This group is not assigned to your teacher account.' USING ERRCODE = '42501';
    END IF;
  ELSIF v_profile_role = 'student' THEN
    SELECT id, status INTO v_student
    FROM public.students
    WHERE user_id = v_uid;

    IF NOT FOUND
       OR v_student.status IS DISTINCT FROM 'active'
       OR NOT public.is_student_enrolled_in_group(v_student.id, v_att.group_id) THEN
      RAISE EXCEPTION 'Access denied: You are not enrolled in this assignment''s current group.' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Access denied: You are not authorized to access this attachment.' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'attachment',
    jsonb_build_object(
      'id', v_att.id,
      'assignment_id', v_att.assignment_id,
      'bucket_id', v_att.bucket_id,
      'object_path', v_att.object_path,
      'file_name', v_att.file_name,
      'mime_type', v_att.mime_type,
      'size_bytes', v_att.size_bytes
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_assignment_attachment_download(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.authorize_assignment_attachment_download(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.can_access_assignment_object(
  p_object_name TEXT,
  p_mode TEXT,
  p_metadata JSONB DEFAULT NULL,
  p_owner UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_parts TEXT[];
  v_size BIGINT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR p_object_name IS NULL OR btrim(p_object_name) = '' THEN
    RETURN FALSE;
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF p_mode = 'insert' THEN
    IF v_role IS DISTINCT FROM 'teacher' THEN
      RETURN FALSE;
    END IF;
    IF lower(p_object_name) NOT LIKE '%.pdf' OR p_object_name LIKE '%..%' THEN
      RETURN FALSE;
    END IF;
    IF COALESCE(p_metadata->>'mimetype', '') IS DISTINCT FROM 'application/pdf' THEN
      RETURN FALSE;
    END IF;
    IF p_metadata ? 'size' AND p_metadata->>'size' IS NOT NULL THEN
      IF (p_metadata->>'size') !~ '^[0-9]+$' THEN
        RETURN FALSE;
      END IF;
      v_size := (p_metadata->>'size')::bigint;
      IF v_size <= 0 OR v_size > 5242880 THEN
        RETURN FALSE;
      END IF;
    END IF;
    IF p_metadata ? 'contentLength' AND p_metadata->>'contentLength' IS NOT NULL THEN
      IF (p_metadata->>'contentLength') !~ '^[0-9]+$' THEN
        RETURN FALSE;
      END IF;
      v_size := (p_metadata->>'contentLength')::bigint;
      IF v_size <= 0 OR v_size > 5242880 THEN
        RETURN FALSE;
      END IF;
    END IF;

    v_parts := string_to_array(p_object_name, '/');
    IF array_length(v_parts, 1) < 2
       OR btrim(v_parts[1]) = ''
       OR btrim(v_parts[array_length(v_parts, 1)]) = '' THEN
      RETURN FALSE;
    END IF;

    RETURN EXISTS (
      SELECT 1
      FROM public.teachers t
      JOIN public.groups g ON g.teacher_id = t.id
      WHERE t.user_id = v_uid
        AND g.id::text = v_parts[1]
    );
  ELSIF p_mode = 'select' THEN
    IF v_role = 'admin' THEN
      RETURN TRUE;
    ELSIF v_role = 'teacher' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.assignment_attachments att
        JOIN public.assignments a ON a.id = att.assignment_id
        JOIN public.groups g ON g.id = a.group_id
        JOIN public.teachers t ON t.id = g.teacher_id
        WHERE att.object_path = p_object_name
          AND t.user_id = v_uid
      ) OR (
        p_owner = v_uid
        AND NOT EXISTS (
          SELECT 1
          FROM public.assignment_attachments att
          WHERE att.object_path = p_object_name
        )
      );
    ELSIF v_role = 'student' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.assignment_attachments att
        JOIN public.assignments a ON a.id = att.assignment_id
        JOIN public.students s ON s.user_id = v_uid
        WHERE att.object_path = p_object_name
          AND s.status = 'active'
          AND public.is_student_enrolled_in_group(s.id, a.group_id)
      );
    END IF;
    RETURN FALSE;
  ELSIF p_mode = 'delete' THEN
    IF v_role = 'admin' THEN
      RETURN TRUE;
    END IF;
    RETURN (
      p_owner = v_uid
      AND NOT EXISTS (
        SELECT 1
        FROM public.assignment_attachments att
        WHERE att.object_path = p_object_name
      )
    );
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.can_access_assignment_object(TEXT, TEXT, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_assignment_object(TEXT, TEXT, JSONB, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.can_access_submission_object(
  p_object_name TEXT,
  p_mode TEXT,
  p_metadata JSONB DEFAULT NULL,
  p_owner UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_parts TEXT[];
  v_size BIGINT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR p_object_name IS NULL OR btrim(p_object_name) = '' THEN
    RETURN FALSE;
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF p_mode = 'insert' THEN
    IF v_role IS DISTINCT FROM 'student' THEN
      RETURN FALSE;
    END IF;
    IF lower(p_object_name) NOT LIKE '%.pdf' OR p_object_name LIKE '%..%' THEN
      RETURN FALSE;
    END IF;
    IF COALESCE(p_metadata->>'mimetype', '') IS DISTINCT FROM 'application/pdf' THEN
      RETURN FALSE;
    END IF;
    IF p_metadata ? 'size' AND p_metadata->>'size' IS NOT NULL THEN
      IF (p_metadata->>'size') !~ '^[0-9]+$' THEN
        RETURN FALSE;
      END IF;
      v_size := (p_metadata->>'size')::bigint;
      IF v_size <= 0 OR v_size > 5242880 THEN
        RETURN FALSE;
      END IF;
    END IF;
    IF p_metadata ? 'contentLength' AND p_metadata->>'contentLength' IS NOT NULL THEN
      IF (p_metadata->>'contentLength') !~ '^[0-9]+$' THEN
        RETURN FALSE;
      END IF;
      v_size := (p_metadata->>'contentLength')::bigint;
      IF v_size <= 0 OR v_size > 5242880 THEN
        RETURN FALSE;
      END IF;
    END IF;

    v_parts := string_to_array(p_object_name, '/');
    IF array_length(v_parts, 1) < 3
       OR btrim(v_parts[1]) = ''
       OR btrim(v_parts[2]) = ''
       OR btrim(v_parts[array_length(v_parts, 1)]) = '' THEN
      RETURN FALSE;
    END IF;

    RETURN EXISTS (
      SELECT 1
      FROM public.students s
      JOIN public.assignments a ON a.id::text = v_parts[2]
      WHERE s.user_id = v_uid
        AND s.status = 'active'
        AND s.id::text = v_parts[1]
        AND public.is_student_enrolled_in_group(s.id, a.group_id)
        AND NOW() < a.due_at
    );
  ELSIF p_mode = 'select' THEN
    IF v_role = 'admin' THEN
      RETURN TRUE;
    ELSIF v_role = 'student' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.assignment_submission_attachments att
        JOIN public.assignment_submissions sub ON sub.id = att.submission_id
        JOIN public.students s ON s.id = sub.student_id
        WHERE att.object_path = p_object_name
          AND s.user_id = v_uid
      ) OR (
        p_owner = v_uid
        AND NOT EXISTS (
          SELECT 1
          FROM public.assignment_submission_attachments att
          WHERE att.object_path = p_object_name
        )
      );
    ELSIF v_role = 'teacher' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.assignment_submission_attachments att
        JOIN public.assignment_submissions sub ON sub.id = att.submission_id
        JOIN public.assignments a ON a.id = sub.assignment_id
        JOIN public.groups g ON g.id = a.group_id
        JOIN public.teachers t ON t.id = g.teacher_id
        WHERE att.object_path = p_object_name
          AND t.user_id = v_uid
      );
    END IF;
    RETURN FALSE;
  ELSIF p_mode = 'delete' THEN
    IF v_role = 'admin' THEN
      RETURN TRUE;
    END IF;
    RETURN (
      p_owner = v_uid
      AND NOT EXISTS (
        SELECT 1
        FROM public.assignment_submission_attachments att
        WHERE att.object_path = p_object_name
      )
    );
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.can_access_submission_object(TEXT, TEXT, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_submission_object(TEXT, TEXT, JSONB, UUID) TO authenticated;

-- 7. ONLINE EXAMS, LEARNING MATERIALS & STORAGE ACROSS ALL ENROLLED GROUPS
CREATE OR REPLACE FUNCTION public.get_teacher_exam_results(
  p_exam_id UUID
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
  v_exam RECORD;
  v_group_teacher_id UUID;
  v_avg NUMERIC(6,2);
  v_results JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Teacher record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, title, total_points INTO v_exam FROM public.online_exams WHERE id = p_exam_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT teacher_id INTO v_group_teacher_id FROM public.groups WHERE id = v_exam.group_id;
  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to you.' USING ERRCODE = '42501';
  END IF;

  SELECT ROUND(AVG(score)::NUMERIC, 2) INTO v_avg
  FROM public.exam_attempts
  WHERE exam_id = p_exam_id AND status = 'submitted';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'student_id', s.id,
        'student_name', s.full_name,
        'student_code', s.student_code,
        'attempt_status', COALESCE(a.status, 'not_started'),
        'score', a.score,
        'max_score', COALESCE(a.max_score, v_exam.total_points),
        'percentage', CASE WHEN a.status = 'submitted' AND v_exam.total_points > 0 THEN ROUND((a.score / v_exam.total_points) * 100, 1) ELSE NULL END,
        'submitted_at', a.submitted_at
      )
      ORDER BY s.full_name ASC
    ),
    '[]'::jsonb
  )
  INTO v_results
  FROM public.students s
  LEFT JOIN public.exam_attempts a
    ON a.exam_id = p_exam_id
   AND a.student_id = s.id
  WHERE public.is_student_enrolled_in_group(s.id, v_exam.group_id)
    AND s.status = 'active';

  RETURN jsonb_build_object(
    'exam_id', v_exam.id,
    'title', v_exam.title,
    'total_points', v_exam.total_points,
    'average_score', v_avg,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_exam_results(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_exam_results(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_student_online_exams()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_student RECORD;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'student' THEN
    RAISE EXCEPTION 'Access denied: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student FROM public.students WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Student record not linked.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status <> 'active' THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'group_id', e.group_id,
        'group_name', g.name,
        'title', e.title,
        'description', e.description,
        'duration_minutes', e.duration_minutes,
        'starts_at', e.starts_at,
        'ends_at', e.ends_at,
        'total_points', e.total_points,
        'question_count', (SELECT COUNT(*)::INT FROM public.exam_questions q WHERE q.exam_id = e.id),
        'attempt_id', a.id,
        'attempt_status', COALESCE(a.status, 'not_started'),
        'score', CASE WHEN a.status = 'submitted' THEN a.score ELSE NULL END,
        'max_score', CASE WHEN a.status = 'submitted' THEN a.max_score ELSE e.total_points END,
        'submitted_at', a.submitted_at,
        'expires_at', a.expires_at,
        'is_open', (NOW() >= e.starts_at AND NOW() < e.ends_at),
        'is_ended', (NOW() >= e.ends_at),
        'server_now', NOW()
      )
      ORDER BY e.starts_at DESC, e.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.online_exams e
  JOIN public.groups g ON g.id = e.group_id
  LEFT JOIN public.exam_attempts a
    ON a.exam_id = e.id
   AND a.student_id = v_student.id
  WHERE public.is_student_enrolled_in_group(v_student.id, e.group_id);

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_online_exams() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_online_exams() TO authenticated;

CREATE OR REPLACE FUNCTION public.start_student_exam_attempt(
  p_exam_id UUID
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
  v_exam RECORD;
  v_attempt public.exam_attempts%ROWTYPE;
  v_questions JSONB;
  v_expires TIMESTAMPTZ;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_exam_id IS NULL THEN
    RAISE EXCEPTION 'Exam ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'student' THEN
    RAISE EXCEPTION 'Access denied: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student FROM public.students WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Student record not linked.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status <> 'active' THEN
    RAISE EXCEPTION 'Access denied: Inactive students cannot take online exams.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_exam FROM public.online_exams WHERE id = p_exam_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Online exam not found.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.is_student_enrolled_in_group(v_student.id, v_exam.group_id) THEN
    RAISE EXCEPTION 'Access denied: This exam does not belong to your current group.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_attempt
  FROM public.exam_attempts
  WHERE exam_id = p_exam_id
    AND student_id = v_student.id
  FOR UPDATE;

  IF FOUND AND v_attempt.status = 'submitted' THEN
    RETURN jsonb_build_object(
      'attempt_id', v_attempt.id,
      'exam_id', v_exam.id,
      'title', v_exam.title,
      'description', v_exam.description,
      'duration_minutes', v_exam.duration_minutes,
      'status', 'submitted',
      'started_at', v_attempt.started_at,
      'expires_at', v_attempt.expires_at,
      'submitted_at', v_attempt.submitted_at,
      'server_now', NOW(),
      'score', v_attempt.score,
      'max_score', v_attempt.max_score,
      'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
      'questions', '[]'::jsonb,
      'review', public._build_exam_review_json(v_exam.id, v_attempt.answers)
    );
  END IF;

  IF NOT FOUND THEN
    IF NOW() < v_exam.starts_at THEN
      RAISE EXCEPTION 'EXAM_NOT_STARTED: This exam has not opened yet.' USING ERRCODE = '22023';
    END IF;
    IF NOW() >= v_exam.ends_at THEN
      RAISE EXCEPTION 'EXAM_WINDOW_CLOSED: The exam window has closed.' USING ERRCODE = '22023';
    END IF;

    v_expires := LEAST(NOW() + make_interval(mins => v_exam.duration_minutes), v_exam.ends_at);
    INSERT INTO public.exam_attempts (exam_id, student_id, started_at, expires_at, status)
    VALUES (v_exam.id, v_student.id, NOW(), v_expires, 'in_progress')
    RETURNING * INTO v_attempt;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', q.id,
        'sort_order', q.sort_order,
        'question_type', q.question_type,
        'prompt', q.prompt,
        'options', q.options,
        'points', q.points
      )
      ORDER BY q.sort_order ASC
    ),
    '[]'::jsonb
  )
  INTO v_questions
  FROM public.exam_questions q
  WHERE q.exam_id = v_exam.id;

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'exam_id', v_exam.id,
    'title', v_exam.title,
    'description', v_exam.description,
    'duration_minutes', v_exam.duration_minutes,
    'status', v_attempt.status,
    'started_at', v_attempt.started_at,
    'expires_at', v_attempt.expires_at,
    'server_now', NOW(),
    'max_score', v_exam.total_points,
    'answers', v_attempt.answers,
    'questions', v_questions,
    'review', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.start_student_exam_attempt(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_student_exam_attempt(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_student_exam_attempt(
  p_attempt_id UUID,
  p_answers JSONB DEFAULT '{}'::jsonb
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
  v_answers_obj JSONB;
  v_q RECORD;
  v_raw_ans TEXT;
  v_sel_idx INT;
  v_total_score NUMERIC(6,2) := 0;
  v_sanitized_answers JSONB := '{}'::jsonb;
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

  IF v_attempt.status = 'submitted' THEN
    RETURN jsonb_build_object(
      'attempt_id', v_attempt.id,
      'exam_id', v_exam.id,
      'status', 'submitted',
      'submitted_at', v_attempt.submitted_at,
      'score', v_attempt.score,
      'max_score', v_attempt.max_score,
      'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
      'review', public._build_exam_review_json(v_exam.id, v_attempt.answers)
    );
  END IF;

  IF v_student.status <> 'active' OR NOT public.is_student_enrolled_in_group(v_student.id, v_exam.group_id) THEN
    RAISE EXCEPTION 'Access denied: Active membership in exam group is required to submit.' USING ERRCODE = '42501';
  END IF;

  IF NOW() > (v_attempt.expires_at + INTERVAL '30 seconds') THEN
    RAISE EXCEPTION 'EXAM_TIME_EXPIRED: Your exam time window has expired.' USING ERRCODE = '22023';
  END IF;

  v_answers_obj := CASE
    WHEN p_answers IS NOT NULL AND jsonb_typeof(p_answers) = 'object' THEN p_answers
    ELSE '{}'::jsonb
  END;

  FOR v_q IN
    SELECT id, correct_option_index, points
    FROM public.exam_questions
    WHERE exam_id = v_exam.id
    ORDER BY sort_order ASC
  LOOP
    v_raw_ans := v_answers_obj ->> v_q.id::TEXT;
    IF v_raw_ans ~ '^[0-9]+$' THEN
      v_sel_idx := v_raw_ans::INT;
      v_sanitized_answers := v_sanitized_answers || jsonb_build_object(v_q.id::TEXT, v_sel_idx);
      IF v_sel_idx = v_q.correct_option_index THEN
        v_total_score := v_total_score + v_q.points;
      END IF;
    END IF;
  END LOOP;

  UPDATE public.exam_attempts
  SET status = 'submitted',
      submitted_at = NOW(),
      answers = v_sanitized_answers,
      score = v_total_score,
      max_score = v_exam.total_points
  WHERE id = v_attempt.id
  RETURNING * INTO v_attempt;

  PERFORM set_config('edutrack.exam_auto_grade_write', '1', true);
  INSERT INTO public.grades (
    student_id,
    group_id,
    teacher_id,
    assessment_title,
    grade_type,
    score,
    max_score,
    assessment_date,
    remarks,
    exam_attempt_id
  )
  VALUES (
    v_student.id,
    v_exam.group_id,
    v_exam.teacher_id,
    v_exam.title,
    'exam',
    v_total_score,
    v_exam.total_points,
    (NOW() AT TIME ZONE 'Africa/Cairo')::DATE,
    'Auto-graded online exam',
    v_attempt.id
  )
  ON CONFLICT (exam_attempt_id) DO NOTHING;
  PERFORM set_config('edutrack.exam_auto_grade_write', '', true);

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'exam_id', v_exam.id,
    'status', 'submitted',
    'submitted_at', v_attempt.submitted_at,
    'score', v_attempt.score,
    'max_score', v_attempt.max_score,
    'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
    'review', public._build_exam_review_json(v_exam.id, v_attempt.answers)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_exam_attempt(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_exam_attempt(UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_student_learning_materials()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_student RECORD;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'student' THEN
    RAISE EXCEPTION 'Access denied: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student FROM public.students WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Student record not linked.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status <> 'active' THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'group_id', m.group_id,
        'group_name', g.name,
        'title', m.title,
        'description', m.description,
        'file_name', m.file_name,
        'file_size_bytes', m.file_size_bytes,
        'mime_type', m.mime_type,
        'created_at', m.created_at
      )
      ORDER BY m.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.learning_materials m
  JOIN public.groups g ON g.id = m.group_id
  WHERE public.is_student_enrolled_in_group(v_student.id, m.group_id);

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_learning_materials() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_learning_materials() TO authenticated;

CREATE OR REPLACE FUNCTION public.authorize_learning_material_download(
  p_material_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_material RECORD;
  v_teacher_id UUID;
  v_authorized BOOLEAN := FALSE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_material_id IS NULL THEN
    RAISE EXCEPTION 'Material ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, bucket_id, object_path, file_name, mime_type
  INTO v_material
  FROM public.learning_materials
  WHERE id = p_material_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Learning material not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_role = 'admin' THEN
    v_authorized := TRUE;
  ELSIF v_role = 'teacher' THEN
    SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid FOR SHARE;
    IF FOUND THEN
      v_authorized := EXISTS (
        SELECT 1 FROM public.groups WHERE id = v_material.group_id AND teacher_id = v_teacher_id FOR SHARE
      );
    END IF;
  ELSIF v_role = 'student' THEN
    v_authorized := EXISTS (
      SELECT 1
      FROM public.students s
      WHERE s.user_id = v_uid
        AND s.status = 'active'
        AND public.is_student_enrolled_in_group(s.id, v_material.group_id)
      FOR SHARE
    );
  END IF;

  IF NOT v_authorized THEN
    RAISE EXCEPTION 'Access denied: You are not authorized to download this learning material.' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'material', jsonb_build_object(
      'id', v_material.id,
      'bucket_id', v_material.bucket_id,
      'object_path', v_material.object_path,
      'file_name', v_material.file_name,
      'mime_type', v_material.mime_type
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_learning_material_download(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.authorize_learning_material_download(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.can_access_learning_material_object(
  p_object_name TEXT,
  p_mode TEXT,
  p_metadata JSONB DEFAULT NULL,
  p_owner UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_parts TEXT[];
  v_size BIGINT;
  v_mime TEXT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR p_object_name IS NULL OR btrim(p_object_name) = '' THEN
    RETURN FALSE;
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF p_mode = 'insert' THEN
    IF v_role IS DISTINCT FROM 'teacher' THEN
      RETURN FALSE;
    END IF;
    IF p_object_name LIKE '%..%' OR NOT (lower(p_object_name) ~ '\.(pdf|png|jpe?g|webp)$') THEN
      RETURN FALSE;
    END IF;

    v_mime := COALESCE(p_metadata->>'mimetype', '');
    IF v_mime NOT IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp') THEN
      RETURN FALSE;
    END IF;

    IF p_metadata ? 'size' AND p_metadata->>'size' IS NOT NULL THEN
      IF (p_metadata->>'size') !~ '^[0-9]+$' THEN
        RETURN FALSE;
      END IF;
      v_size := (p_metadata->>'size')::bigint;
      IF v_size <= 0 OR v_size > 10485760 THEN
        RETURN FALSE;
      END IF;
    END IF;

    IF p_metadata ? 'contentLength' AND p_metadata->>'contentLength' IS NOT NULL THEN
      IF (p_metadata->>'contentLength') !~ '^[0-9]+$' THEN
        RETURN FALSE;
      END IF;
      v_size := (p_metadata->>'contentLength')::bigint;
      IF v_size <= 0 OR v_size > 10485760 THEN
        RETURN FALSE;
      END IF;
    END IF;

    v_parts := string_to_array(p_object_name, '/');
    IF array_length(v_parts, 1) < 2 OR btrim(v_parts[1]) = '' OR btrim(v_parts[array_length(v_parts, 1)]) = '' THEN
      RETURN FALSE;
    END IF;

    RETURN EXISTS (
      SELECT 1
      FROM public.teachers t
      JOIN public.groups g ON g.teacher_id = t.id
      WHERE t.user_id = v_uid
        AND g.id::TEXT = v_parts[1]
    );
  ELSIF p_mode = 'select' THEN
    IF v_role = 'admin' THEN
      RETURN TRUE;
    ELSIF v_role = 'teacher' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.learning_materials lm
        JOIN public.groups g ON g.id = lm.group_id
        JOIN public.teachers t ON t.id = g.teacher_id
        WHERE lm.object_path = p_object_name
          AND t.user_id = v_uid
      ) OR (
        p_owner = v_uid
        AND NOT EXISTS (SELECT 1 FROM public.learning_materials lm WHERE lm.object_path = p_object_name)
      );
    ELSIF v_role = 'student' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.learning_materials lm
        JOIN public.students s ON s.user_id = v_uid
        WHERE lm.object_path = p_object_name
          AND s.status = 'active'
          AND public.is_student_enrolled_in_group(s.id, lm.group_id)
      );
    END IF;
    RETURN FALSE;
  ELSIF p_mode = 'delete' THEN
    IF v_role = 'admin' THEN
      RETURN TRUE;
    ELSIF v_role = 'teacher' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.learning_materials lm
        JOIN public.groups g ON g.id = lm.group_id
        JOIN public.teachers t ON t.id = g.teacher_id
        WHERE lm.object_path = p_object_name
          AND t.user_id = v_uid
      ) OR (
        p_owner = v_uid
        AND NOT EXISTS (SELECT 1 FROM public.learning_materials lm WHERE lm.object_path = p_object_name)
      );
    END IF;
    RETURN FALSE;
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.can_access_learning_material_object(TEXT, TEXT, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_learning_material_object(TEXT, TEXT, JSONB, UUID) TO authenticated;

-- 8. GROUP DISCUSSION CHAT ACROSS ALL ENROLLED GROUPS
CREATE OR REPLACE FUNCTION public.is_group_chat_member(p_group_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
BEGIN
  IF p_group_id IS NULL THEN
    RETURN FALSE;
  END IF;

  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT role INTO v_role
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF v_role = 'teacher' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.teachers t
      JOIN public.groups g ON g.teacher_id = t.id
      WHERE t.user_id = v_uid
        AND g.id = p_group_id
    );
  END IF;

  IF v_role = 'student' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.students s
      WHERE s.user_id = v_uid
        AND s.status = 'active'
        AND public.is_student_enrolled_in_group(s.id, p_group_id)
    );
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.is_group_chat_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_group_chat_member(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.send_group_chat_message(
  p_group_id UUID,
  p_body TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_display_name TEXT;
  v_teacher_id UUID;
  v_sender_role TEXT;
  v_body TEXT;
  v_inserted RECORD;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  v_body := regexp_replace(COALESCE(p_body, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF char_length(v_body) < 1 THEN
    RAISE EXCEPTION 'Message cannot be empty.' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_body) > 1000 THEN
    RAISE EXCEPTION 'Message exceeds maximum length of 1000 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Verified account profile required.' USING ERRCODE = '42501';
  END IF;

  IF v_profile_role = 'teacher' THEN
    SELECT t.id, t.full_name
    INTO v_teacher_id, v_display_name
    FROM public.teachers t
    WHERE t.user_id = v_uid
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Access denied: A linked teacher record is required.' USING ERRCODE = '42501';
    END IF;

    PERFORM 1
    FROM public.groups
    WHERE id = p_group_id AND teacher_id = v_teacher_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Access denied: Group is not assigned to the authenticated teacher.' USING ERRCODE = '42501';
    END IF;

    v_sender_role := 'teacher';
  ELSIF v_profile_role = 'student' THEN
    SELECT s.full_name
    INTO v_display_name
    FROM public.students s
    WHERE s.user_id = v_uid
      AND s.status = 'active'
      AND public.is_student_enrolled_in_group(s.id, p_group_id)
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Access denied: Only active students currently in this group may send messages.' USING ERRCODE = '42501';
    END IF;

    v_sender_role := 'student';
  ELSE
    RAISE EXCEPTION 'Access denied: Only assigned teachers and active students may participate in group chat.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.group_chat_messages (
    group_id,
    sender_user_id,
    sender_role,
    sender_display_name,
    body
  )
  VALUES (
    p_group_id,
    v_uid,
    v_sender_role,
    v_display_name,
    v_body
  )
  RETURNING id, group_id, sender_display_name, sender_role, body, created_at
  INTO v_inserted;

  INSERT INTO public.group_chat_markers (group_id, revision_at)
  VALUES (p_group_id, NOW())
  ON CONFLICT (group_id) DO UPDATE
    SET revision_at = EXCLUDED.revision_at;

  RETURN jsonb_build_object(
    'id', v_inserted.id,
    'group_id', v_inserted.group_id,
    'sender_display_name', v_inserted.sender_display_name,
    'sender_role', v_inserted.sender_role,
    'body', v_inserted.body,
    'created_at', v_inserted.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.send_group_chat_message(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_group_chat_message(UUID, TEXT) TO authenticated;

-- 9. TEACHER GRADING & NOTES ACROSS ALL ENROLLED GROUPS
CREATE OR REPLACE FUNCTION public.validate_grade_record()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_caller_role TEXT;
  v_is_admin_or_maint BOOLEAN := FALSE;
  v_is_scoped_teacher BOOLEAN := FALSE;
  v_is_exam_auto_grade BOOLEAN := FALSE;
  v_uid UUID;
  v_profile_role public.user_role;
  v_linked_teacher_id UUID;
  v_group_teacher_id UUID;
  student_status TEXT;
BEGIN
  v_caller_role := COALESCE(NULLIF(NULLIF(current_setting('role', true), 'none'), ''), session_user);
  v_is_admin_or_maint := (
    v_caller_role IN ('postgres', 'supabase_admin', 'service_role')
    OR COALESCE(public.is_admin(), FALSE) = TRUE
  );

  IF NOT v_is_admin_or_maint THEN
    IF (
      (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.assignment_submission_id IS NOT NULL AND OLD.assignment_submission_id = NEW.assignment_submission_id))
      AND current_setting('edutrack.teacher_portal_write', true) = '1'
    ) THEN
      v_uid := auth.uid();
      IF v_uid IS NOT NULL THEN
        SELECT role INTO v_profile_role
        FROM public.profiles
        WHERE id = v_uid
        FOR SHARE;

        IF FOUND AND v_profile_role = 'teacher' THEN
          SELECT id INTO v_linked_teacher_id
          FROM public.teachers
          WHERE user_id = v_uid
          FOR SHARE;

          IF FOUND AND NEW.teacher_id IS NOT NULL AND NEW.teacher_id = v_linked_teacher_id THEN
            SELECT teacher_id INTO v_group_teacher_id
            FROM public.groups
            WHERE id = NEW.group_id
            FOR SHARE;

            IF FOUND AND v_group_teacher_id = v_linked_teacher_id THEN
              v_is_scoped_teacher := TRUE;
            END IF;
          END IF;
        END IF;
      END IF;
    ELSIF (
      TG_OP = 'INSERT'
      AND NEW.exam_attempt_id IS NOT NULL
      AND current_setting('edutrack.exam_auto_grade_write', true) = '1'
    ) THEN
      IF EXISTS (
        SELECT 1
        FROM public.exam_attempts ea
        JOIN public.online_exams oe ON oe.id = ea.exam_id
        WHERE ea.id = NEW.exam_attempt_id
          AND ea.status = 'submitted'
          AND ea.student_id = NEW.student_id
          AND oe.group_id = NEW.group_id
          AND oe.teacher_id = NEW.teacher_id
          AND NEW.grade_type = 'exam'
      ) THEN
        v_is_exam_auto_grade := TRUE;
      END IF;
    END IF;

    IF NOT v_is_scoped_teacher AND NOT v_is_exam_auto_grade THEN
      RAISE EXCEPTION 'Unauthorized: Only administrators or assigned teachers can save assessments or feedback'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.assessment_title IS NULL OR btrim(NEW.assessment_title) = '' THEN
    RAISE EXCEPTION 'Assessment title is required';
  END IF;

  IF NEW.score IS NULL OR NEW.max_score IS NULL OR NOT (
    NEW.max_score > 0 AND NEW.max_score < 1000 AND NEW.score >= 0 AND NEW.score <= NEW.max_score
  ) THEN
    RAISE EXCEPTION 'Invalid score: expected 0 <= score <= maximum, with 0 < maximum < 1000';
  END IF;

  IF NEW.assessment_date IS NULL OR NEW.assessment_date > (NOW() AT TIME ZONE 'Africa/Cairo')::DATE THEN
    RAISE EXCEPTION 'Assessment date must not be in the future';
  END IF;

  IF NEW.assignment_submission_id IS NULL AND NEW.exam_attempt_id IS NULL THEN
    SELECT status INTO student_status
    FROM public.students
    WHERE id = NEW.student_id
    FOR SHARE;

    IF NOT FOUND OR NEW.group_id IS NULL OR NOT public.is_student_enrolled_in_group(NEW.student_id, NEW.group_id) THEN
      RAISE EXCEPTION 'Student must belong to the selected group';
    END IF;

    IF student_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'Only active students can receive new assessments';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.student_id IS DISTINCT FROM OLD.student_id OR NEW.group_id IS DISTINCT FROM OLD.group_id THEN
      RAISE EXCEPTION 'Cannot reassign student or group on an existing grade';
    END IF;
  END IF;

  NEW.assessment_title := btrim(NEW.assessment_title);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_teacher_note()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_caller_role TEXT;
  v_is_admin_or_maint BOOLEAN := FALSE;
  v_is_scoped_teacher BOOLEAN := FALSE;
  v_uid UUID;
  v_profile_role public.user_role;
  v_linked_teacher_id UUID;
  student_group UUID;
  student_status TEXT;
  v_has_any_group BOOLEAN := FALSE;
BEGIN
  v_caller_role := COALESCE(NULLIF(NULLIF(current_setting('role', true), 'none'), ''), session_user);
  v_is_admin_or_maint := (
    v_caller_role IN ('postgres', 'supabase_admin', 'service_role')
    OR COALESCE(public.is_admin(), FALSE) = TRUE
  );

  SELECT group_id, status INTO student_group, student_status
  FROM public.students
  WHERE id = NEW.student_id
  FOR SHARE;

  IF FOUND THEN
    v_has_any_group := (
      student_group IS NOT NULL
      OR EXISTS (
        SELECT 1 FROM public.student_group_enrollments e WHERE e.student_id = NEW.student_id
      )
    );
  END IF;

  IF NOT FOUND OR NOT v_has_any_group OR student_status IS DISTINCT FROM 'active' THEN
    IF NOT v_is_admin_or_maint AND TG_OP = 'INSERT' AND current_setting('edutrack.teacher_portal_write', true) = '1' THEN
      NULL;
    ELSE
      RAISE EXCEPTION 'Feedback requires an active student assigned to a group';
    END IF;
  END IF;

  IF NOT v_is_admin_or_maint THEN
    IF TG_OP = 'INSERT' AND current_setting('edutrack.teacher_portal_write', true) = '1' THEN
      v_uid := auth.uid();
      IF v_uid IS NOT NULL THEN
        SELECT role INTO v_profile_role
        FROM public.profiles
        WHERE id = v_uid
        FOR SHARE;

        IF FOUND AND v_profile_role = 'teacher' THEN
          SELECT id INTO v_linked_teacher_id
          FROM public.teachers
          WHERE user_id = v_uid
          FOR SHARE;

          IF FOUND AND NEW.teacher_id IS NOT NULL AND NEW.teacher_id = v_linked_teacher_id AND v_has_any_group THEN
            IF EXISTS (
              SELECT 1
              FROM public.groups g
              WHERE g.teacher_id = v_linked_teacher_id
                AND public.is_student_enrolled_in_group(NEW.student_id, g.id)
            ) THEN
              v_is_scoped_teacher := TRUE;
            END IF;
          END IF;
        END IF;
      END IF;
    END IF;

    IF NOT v_is_scoped_teacher THEN
      RAISE EXCEPTION 'Unauthorized: Only administrators or assigned teachers can save assessments or feedback'
        USING ERRCODE = '42501';
    END IF;

    IF NOT v_has_any_group OR student_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'Feedback requires an active student assigned to a group';
    END IF;
  END IF;

  IF NEW.feedback_text IS NULL OR btrim(NEW.feedback_text) = '' THEN
    RAISE EXCEPTION 'Feedback text is required';
  END IF;

  IF NEW.is_parent_visible IS NULL THEN
    RAISE EXCEPTION 'Feedback visibility is required';
  END IF;

  NEW.feedback_text := btrim(NEW.feedback_text);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_teacher_student_records(
  p_group_id UUID,
  p_student_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_teacher RECORD;
  v_group RECORD;
  v_student RECORD;
  v_grades JSONB;
  v_notes JSONB;
BEGIN
  IF p_group_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'Group ID and student ID are required.' USING ERRCODE = '22023';
  END IF;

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

  SELECT id, full_name INTO v_teacher
  FROM public.teachers
  WHERE user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Authenticated user is not linked to a teacher record.' USING ERRCODE = '42501';
  END IF;

  SELECT id, name, grade_level INTO v_group
  FROM public.groups
  WHERE id = p_group_id
    AND teacher_id = v_teacher.id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Group is not assigned to the authenticated teacher.' USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name, student_code, status, group_id INTO v_student
  FROM public.students
  WHERE id = p_student_id
    AND public.is_student_enrolled_in_group(id, v_group.id);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Student does not belong to the selected assigned group.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', g.id,
        'student_id', g.student_id,
        'group_id', g.group_id,
        'teacher_id', g.teacher_id,
        'author_name', v_teacher.full_name,
        'assessment_title', g.assessment_title,
        'grade_type', g.grade_type,
        'score', g.score,
        'max_score', g.max_score,
        'assessment_date', g.assessment_date,
        'remarks', g.remarks,
        'created_at', g.created_at
      )
      ORDER BY g.assessment_date DESC, g.created_at DESC, g.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_grades
  FROM public.grades g
  WHERE g.student_id = v_student.id
    AND g.group_id = v_group.id
    AND g.teacher_id = v_teacher.id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', tn.id,
        'student_id', tn.student_id,
        'teacher_id', tn.teacher_id,
        'author_name', v_teacher.full_name,
        'feedback_text', tn.feedback_text,
        'is_parent_visible', tn.is_parent_visible,
        'note_date', (tn.created_at AT TIME ZONE 'Africa/Cairo')::DATE,
        'created_at', tn.created_at
      )
      ORDER BY tn.created_at DESC, tn.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_notes
  FROM public.teacher_notes tn
  WHERE tn.student_id = v_student.id
    AND tn.teacher_id = v_teacher.id;

  RETURN jsonb_build_object(
    'student', jsonb_build_object(
      'id', v_student.id,
      'full_name', v_student.full_name,
      'student_code', v_student.student_code,
      'status', v_student.status,
      'group_id', v_group.id
    ),
    'grades', v_grades,
    'notes', v_notes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_student_records(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_student_records(UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.save_teacher_student_grade(
  p_group_id UUID,
  p_student_id UUID,
  p_assessment_title TEXT,
  p_grade_type public.grade_category,
  p_score NUMERIC,
  p_max_score NUMERIC,
  p_assessment_date DATE,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_teacher RECORD;
  v_group RECORD;
  v_student RECORD;
  v_inserted public.grades%ROWTYPE;
BEGIN
  IF p_group_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'Group ID and student ID are required.' USING ERRCODE = '22023';
  END IF;

  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid
  FOR SHARE;

  IF NOT FOUND OR v_profile_role IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Verified teacher profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name INTO v_teacher
  FROM public.teachers
  WHERE user_id = v_uid
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Authenticated user is not linked to a teacher record.' USING ERRCODE = '42501';
  END IF;

  SELECT id, teacher_id INTO v_group
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher.id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to the authenticated teacher.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student
  FROM public.students
  WHERE id = p_student_id
  FOR SHARE;

  IF NOT FOUND OR NOT public.is_student_enrolled_in_group(v_student.id, v_group.id) THEN
    RAISE EXCEPTION 'Access denied: Student does not currently belong to the selected group.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Only active students can receive new assessments.';
  END IF;

  PERFORM set_config('edutrack.teacher_portal_write', '1', true);
  INSERT INTO public.grades (
    student_id,
    group_id,
    teacher_id,
    assessment_title,
    grade_type,
    score,
    max_score,
    assessment_date,
    remarks
  )
  VALUES (
    v_student.id,
    v_group.id,
    v_teacher.id,
    btrim(COALESCE(p_assessment_title, '')),
    COALESCE(p_grade_type, 'exam'::public.grade_category),
    p_score,
    p_max_score,
    p_assessment_date,
    NULLIF(btrim(COALESCE(p_notes, '')), '')
  )
  RETURNING * INTO v_inserted;
  PERFORM set_config('edutrack.teacher_portal_write', '0', true);

  RETURN jsonb_build_object(
    'grade', jsonb_build_object(
      'id', v_inserted.id,
      'student_id', v_inserted.student_id,
      'group_id', v_inserted.group_id,
      'teacher_id', v_inserted.teacher_id,
      'author_name', v_teacher.full_name,
      'assessment_title', v_inserted.assessment_title,
      'grade_type', v_inserted.grade_type,
      'score', v_inserted.score,
      'max_score', v_inserted.max_score,
      'assessment_date', v_inserted.assessment_date,
      'remarks', v_inserted.remarks,
      'created_at', v_inserted.created_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_teacher_student_grade(UUID, UUID, TEXT, public.grade_category, NUMERIC, NUMERIC, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_teacher_student_grade(UUID, UUID, TEXT, public.grade_category, NUMERIC, NUMERIC, DATE, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.save_teacher_student_note(
  p_group_id UUID,
  p_student_id UUID,
  p_feedback_text TEXT,
  p_is_parent_visible BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_teacher RECORD;
  v_group RECORD;
  v_student RECORD;
  v_inserted public.teacher_notes%ROWTYPE;
BEGIN
  IF p_group_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'Group ID and student ID are required.' USING ERRCODE = '22023';
  END IF;

  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_profile_role
  FROM public.profiles
  WHERE id = v_uid
  FOR SHARE;

  IF NOT FOUND OR v_profile_role IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Verified teacher profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name INTO v_teacher
  FROM public.teachers
  WHERE user_id = v_uid
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Authenticated user is not linked to a teacher record.' USING ERRCODE = '42501';
  END IF;

  SELECT id, teacher_id INTO v_group
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher.id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to the authenticated teacher.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student
  FROM public.students
  WHERE id = p_student_id
  FOR SHARE;

  IF NOT FOUND OR NOT public.is_student_enrolled_in_group(v_student.id, v_group.id) THEN
    RAISE EXCEPTION 'Access denied: Student does not currently belong to the selected group.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Feedback requires an active student assigned to a group.';
  END IF;

  PERFORM set_config('edutrack.teacher_portal_write', '1', true);
  INSERT INTO public.teacher_notes (
    teacher_id,
    student_id,
    feedback_text,
    is_parent_visible
  )
  VALUES (
    v_teacher.id,
    v_student.id,
    btrim(COALESCE(p_feedback_text, '')),
    COALESCE(p_is_parent_visible, FALSE)
  )
  RETURNING * INTO v_inserted;
  PERFORM set_config('edutrack.teacher_portal_write', '0', true);

  RETURN jsonb_build_object(
    'note', jsonb_build_object(
      'id', v_inserted.id,
      'student_id', v_inserted.student_id,
      'teacher_id', v_inserted.teacher_id,
      'author_name', v_teacher.full_name,
      'feedback_text', v_inserted.feedback_text,
      'is_parent_visible', v_inserted.is_parent_visible,
      'note_date', (v_inserted.created_at AT TIME ZONE 'Africa/Cairo')::DATE,
      'created_at', v_inserted.created_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_teacher_student_note(UUID, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_teacher_student_note(UUID, UUID, TEXT, BOOLEAN) TO authenticated;
