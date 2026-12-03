-- =========================================================================
-- EduTrack Batch 7C Migration (2026-11-28)
-- Bulk Import RPCs for Center Onboarding (Groups & Multi-Group Students):
-- 1. `public.admin_bulk_import_groups(p_rows JSONB)`
-- 2. `public.admin_bulk_import_students(p_rows JSONB)`
-- Security:
-- - Both RPCs are SECURITY DEFINER, Admin-only (42501), bounded to 1..500 rows,
--   preserve existing same-grade, capacity, room-capacity, and Egyptian phone
--   validation triggers, and isolate failures cleanly per row via savepoints.
-- =========================================================================

CREATE OR REPLACE FUNCTION public._normalize_egyptian_mobile_key(
  p_phone TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_compact TEXT;
BEGIN
  IF p_phone IS NULL OR btrim(p_phone) = '' THEN
    RETURN NULL;
  END IF;

  v_compact := regexp_replace(
    translate(btrim(p_phone), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
    '[\s\-\(\)]+',
    '',
    'g'
  );

  IF v_compact ~ '^00201[0125][0-9]{8}$' THEN
    RETURN '0' || substr(v_compact, 5);
  ELSIF v_compact ~ '^\+201[0125][0-9]{8}$' THEN
    RETURN '0' || substr(v_compact, 4);
  END IF;

  RETURN v_compact;
END;
$$;

REVOKE ALL ON FUNCTION public._normalize_egyptian_mobile_key(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_bulk_import_groups(
  p_rows JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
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
  v_existing_id UUID;
  v_new_id UUID;
  v_imported_count INT := 0;
  v_duplicate_count INT := 0;
  v_error_count INT := 0;
  v_results JSONB := '[]'::jsonb;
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

    SELECT id INTO v_existing_id
    FROM public.groups
    WHERE lower(btrim(name)) = lower(v_name)
    LIMIT 1;

    IF FOUND THEN
      v_duplicate_count := v_duplicate_count + 1;
      v_results := v_results || jsonb_build_object(
        'row_number', v_row_num,
        'status', 'duplicate',
        'name', v_name,
        'reason', format('Group "%s" already exists.', v_name)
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

  RETURN jsonb_build_object(
    'imported_count', v_imported_count,
    'duplicate_count', v_duplicate_count,
    'error_count', v_error_count,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_bulk_import_groups(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_bulk_import_groups(JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_bulk_import_students(
  p_rows JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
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
  v_error_count INT := 0;
  v_results JSONB := '[]'::jsonb;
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

    -- Duplicate checks (student_code or exact name + normalized parent phone)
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

    -- Validate & resolve group names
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

      SELECT g.id, g.name, g.grade_level
      INTO v_grp
      FROM public.groups g
      WHERE lower(btrim(g.name)) = lower(v_gname)
      LIMIT 1;

      IF NOT FOUND THEN
        v_group_error := format('Group "%s" was not found.', v_gname);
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

  RETURN jsonb_build_object(
    'imported_count', v_imported_count,
    'duplicate_count', v_duplicate_count,
    'error_count', v_error_count,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_bulk_import_students(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_bulk_import_students(JSONB) TO authenticated;
