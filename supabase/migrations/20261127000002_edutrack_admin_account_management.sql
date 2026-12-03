-- =========================================================================
-- EduTrack Batch 1 Migration (2026-11-27)
-- Full Admin Account, Student, Teacher & Parent Account Management RPCs
-- =========================================================================

-- 1. Update Student Record (Admin Only)
-- Automatically refreshes group enrolled_count via tr_sync_group_enrolled_count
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
    SELECT name INTO v_group_name FROM public.groups WHERE id = p_group_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target class group not found.' USING ERRCODE = 'P0002';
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

-- 2. Delete Student Record (Admin Only)
CREATE OR REPLACE FUNCTION public.admin_delete_student(
  p_student_id UUID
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

  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Student ID is required.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.students WHERE id = p_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('deleted', true, 'id', p_student_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_student(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_student(UUID) TO authenticated;

-- 3. Update Teacher Record (Admin Only)
CREATE OR REPLACE FUNCTION public.admin_update_teacher(
  p_teacher_id UUID,
  p_full_name TEXT,
  p_subject TEXT,
  p_email TEXT,
  p_phone TEXT DEFAULT NULL,
  p_room_number TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_name TEXT;
  v_subject TEXT;
  v_email TEXT;
  v_phone TEXT;
  v_room TEXT;
  v_updated public.teachers%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_teacher_id IS NULL THEN
    RAISE EXCEPTION 'Teacher ID is required.' USING ERRCODE = '22023';
  END IF;

  v_name := btrim(COALESCE(p_full_name, ''));
  v_subject := btrim(COALESCE(p_subject, ''));
  v_email := lower(btrim(COALESCE(p_email, '')));
  v_phone := NULLIF(btrim(COALESCE(p_phone, '')), '');
  v_room := NULLIF(btrim(COALESCE(p_room_number, '')), '');

  IF EXISTS (
    SELECT 1 FROM public.teachers
    WHERE lower(email) = v_email AND id <> p_teacher_id
  ) THEN
    RAISE EXCEPTION 'A teacher with this email address already exists.' USING ERRCODE = '23505';
  END IF;

  UPDATE public.teachers
  SET full_name = v_name,
      subject = v_subject,
      email = v_email,
      phone = v_phone,
      room_number = v_room
  WHERE id = p_teacher_id
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Teacher record not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'user_id', v_updated.user_id,
    'full_name', v_updated.full_name,
    'subject', v_updated.subject,
    'email', v_updated.email,
    'phone', v_updated.phone,
    'room_number', v_updated.room_number,
    'created_at', v_updated.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_teacher(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_teacher(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- 4. Delete Teacher Record (Admin Only)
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

  DELETE FROM public.teachers WHERE id = p_teacher_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Teacher record not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('deleted', true, 'id', p_teacher_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_teacher(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_teacher(UUID) TO authenticated;

-- 5. List Parent Accounts with Linked Children (Admin Only)
CREATE OR REPLACE FUNCTION public.admin_list_parent_accounts()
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
        'id', p.id,
        'email', p.email,
        'full_name', p.full_name,
        'phone', p.phone,
        'role', p.role,
        'created_at', p.created_at,
        'children', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'link_id', psl.id,
                'student_id', s.id,
                'full_name', s.full_name,
                'student_code', s.student_code,
                'grade_level', s.grade_level,
                'group_id', s.group_id,
                'group_name', g.name
              )
              ORDER BY s.full_name ASC
            )
            FROM public.parent_student_links psl
            JOIN public.students s ON s.id = psl.student_id
            LEFT JOIN public.groups g ON g.id = s.group_id
            WHERE psl.parent_id = p.id
          ),
          '[]'::jsonb
        )
      )
      ORDER BY p.created_at DESC, lower(p.full_name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.profiles p
  WHERE p.role = 'parent';

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_parent_accounts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_parent_accounts() TO authenticated;

-- 6. Update User Profile Full Name & Phone without altering role (Admin Only)
CREATE OR REPLACE FUNCTION public.admin_update_user_profile(
  p_user_id UUID,
  p_full_name TEXT,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_name TEXT;
  v_phone TEXT;
  v_updated public.profiles%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID is required.' USING ERRCODE = '22023';
  END IF;

  v_name := btrim(COALESCE(p_full_name, ''));
  IF length(v_name) < 2 THEN
    RAISE EXCEPTION 'Full name must be at least 2 characters.' USING ERRCODE = '22023';
  END IF;

  v_phone := NULLIF(btrim(COALESCE(p_phone, '')), '');

  UPDATE public.profiles
  SET full_name = v_name,
      phone = v_phone,
      updated_at = NOW()
  WHERE id = p_user_id
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'email', v_updated.email,
    'full_name', v_updated.full_name,
    'role', v_updated.role,
    'phone', v_updated.phone,
    'updated_at', v_updated.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_user_profile(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_user_profile(UUID, TEXT, TEXT) TO authenticated;
