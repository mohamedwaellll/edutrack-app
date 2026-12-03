-- =========================================================================
-- EduTrack Batch 6A Migration (2026-11-28)
-- 1. Room specs (air conditioning, board type) & group.room_id FK
-- 2. Strict Room-to-Group & Student-to-Group capacity enforcement triggers
-- 3. Admin Delete Group RPC & Admin Enriched Groups Details RPC
-- 4. Student suspension / expulsion reason columns & updated portal RPCs
-- =========================================================================

-- 1. ROOMS SPECS COLUMNS
ALTER TABLE public.rooms
  ADD COLUMN IF NOT EXISTS has_ac BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.rooms
  ADD COLUMN IF NOT EXISTS board_type TEXT NOT NULL DEFAULT 'whiteboard';

ALTER TABLE public.rooms
  DROP CONSTRAINT IF EXISTS chk_rooms_board_type;

ALTER TABLE public.rooms
  ADD CONSTRAINT chk_rooms_board_type
  CHECK (board_type IN ('whiteboard', 'smartboard', 'blackboard', 'projector_board'));

-- 2. GROUP -> ROOM FOREIGN KEY
ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS room_id UUID REFERENCES public.rooms(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_groups_room_id
  ON public.groups (room_id);

-- Grant narrow column-level UPDATE on room_id for admins (RLS public.is_admin() enforced)
GRANT UPDATE (room_id)
ON public.groups
TO authenticated;

-- 3. CAPACITY & ROOM SYNC TRIGGERS
CREATE OR REPLACE FUNCTION public.validate_group_room_and_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_room RECORD;
  v_active_count INT;
BEGIN
  IF NEW.capacity IS NULL OR NEW.capacity <= 0 THEN
    RAISE EXCEPTION 'Capacity must be a positive whole number.' USING ERRCODE = '22023';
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
    SELECT COUNT(*)::INT
    INTO v_active_count
    FROM public.students
    WHERE group_id = NEW.id
      AND COALESCE(status, 'active') = 'active';

    IF NEW.capacity < v_active_count THEN
      RAISE EXCEPTION 'GROUP_CAPACITY_BELOW_ENROLLED: Cannot reduce group capacity (%) below currently active students (%).', NEW.capacity, v_active_count
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_validate_group_room_and_capacity ON public.groups;
CREATE TRIGGER tr_validate_group_room_and_capacity
BEFORE INSERT OR UPDATE ON public.groups
FOR EACH ROW
EXECUTE FUNCTION public.validate_group_room_and_capacity();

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
      AND (
        COALESCE(g.capacity, 30) > NEW.capacity
        OR (
          SELECT COUNT(*)::INT
          FROM public.students s
          WHERE s.group_id = g.id
            AND COALESCE(s.status, 'active') = 'active'
        ) > NEW.capacity
      )
    LIMIT 1;

    IF v_conflict_group IS NOT NULL THEN
      RAISE EXCEPTION 'ROOM_CAPACITY_IN_USE: Cannot lower room capacity (%) below group "%" capacity or active enrollment.', NEW.capacity, v_conflict_group
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_validate_room_capacity_and_sync ON public.rooms;
CREATE TRIGGER tr_validate_room_capacity_and_sync
BEFORE UPDATE OF capacity ON public.rooms
FOR EACH ROW
EXECUTE FUNCTION public.validate_room_capacity_and_sync();

CREATE OR REPLACE FUNCTION public.sync_room_name_to_groups()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name THEN
    UPDATE public.groups
    SET room = NEW.name,
        updated_at = NOW()
    WHERE room_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_sync_room_name_to_groups ON public.rooms;
CREATE TRIGGER tr_sync_room_name_to_groups
AFTER UPDATE OF name ON public.rooms
FOR EACH ROW
EXECUTE FUNCTION public.sync_room_name_to_groups();

CREATE OR REPLACE FUNCTION public.enforce_student_group_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_group RECORD;
  v_max INT;
  v_active_count INT;
BEGIN
  IF NEW.group_id IS NOT NULL
     AND COALESCE(NEW.status, 'active') = 'active'
     AND (
       TG_OP = 'INSERT'
       OR NEW.group_id IS DISTINCT FROM OLD.group_id
       OR COALESCE(OLD.status, 'active') <> 'active'
     ) THEN
    SELECT
      g.id,
      g.name,
      COALESCE(g.capacity, 30) AS group_cap,
      r.capacity AS room_cap
    INTO v_group
    FROM public.groups g
    LEFT JOIN public.rooms r ON r.id = g.room_id
    WHERE g.id = NEW.group_id
    FOR UPDATE OF g;

    IF FOUND THEN
      v_max := LEAST(v_group.group_cap, COALESCE(v_group.room_cap, v_group.group_cap));

      SELECT COUNT(*)::INT
      INTO v_active_count
      FROM public.students s
      WHERE s.group_id = NEW.group_id
        AND s.id IS DISTINCT FROM NEW.id
        AND COALESCE(s.status, 'active') = 'active';

      IF v_active_count >= v_max THEN
        RAISE EXCEPTION 'GROUP_CAPACITY_FULL: Group "%" has reached its maximum capacity of % students.', v_group.name, v_max
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_enforce_student_group_capacity ON public.students;
CREATE TRIGGER tr_enforce_student_group_capacity
BEFORE INSERT OR UPDATE OF group_id, status ON public.students
FOR EACH ROW
EXECUTE FUNCTION public.enforce_student_group_capacity();

-- 4. UPDATED ROOMS RPCS
CREATE OR REPLACE FUNCTION public.admin_list_rooms()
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
        'id', r.id,
        'name', r.name,
        'capacity', r.capacity,
        'floor_or_location', r.floor_or_location,
        'is_active', r.is_active,
        'has_ac', r.has_ac,
        'board_type', r.board_type,
        'session_count', COALESCE(sc.cnt, 0),
        'group_count', COALESCE(gc.cnt, 0),
        'created_at', r.created_at,
        'updated_at', r.updated_at
      )
      ORDER BY r.is_active DESC, lower(r.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.rooms r
  LEFT JOIN (
    SELECT room_id, COUNT(*)::INT AS cnt
    FROM public.class_sessions
    GROUP BY room_id
  ) sc ON sc.room_id = r.id
  LEFT JOIN (
    SELECT room_id, COUNT(*)::INT AS cnt
    FROM public.groups
    WHERE room_id IS NOT NULL
    GROUP BY room_id
  ) gc ON gc.room_id = r.id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_rooms() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_rooms() TO authenticated;

-- Drop older 5-argument signature cleanly before recreating extended version
DROP FUNCTION IF EXISTS public.admin_upsert_room(UUID, TEXT, INT, TEXT, BOOLEAN);

CREATE OR REPLACE FUNCTION public.admin_upsert_room(
  p_id UUID DEFAULT NULL,
  p_name TEXT DEFAULT NULL,
  p_capacity INT DEFAULT 30,
  p_floor_or_location TEXT DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT TRUE,
  p_has_ac BOOLEAN DEFAULT FALSE,
  p_board_type TEXT DEFAULT 'whiteboard'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_name TEXT;
  v_location TEXT;
  v_capacity INT;
  v_active BOOLEAN;
  v_has_ac BOOLEAN;
  v_board_type TEXT;
  v_room public.rooms%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  v_name := btrim(COALESCE(p_name, ''));
  IF length(v_name) < 1 THEN
    RAISE EXCEPTION 'Room name is required.' USING ERRCODE = '22023';
  END IF;

  v_capacity := COALESCE(p_capacity, 30);
  IF v_capacity <= 0 OR v_capacity > 500 THEN
    RAISE EXCEPTION 'Room capacity must be between 1 and 500.' USING ERRCODE = '22023';
  END IF;

  v_location := NULLIF(btrim(COALESCE(p_floor_or_location, '')), '');
  v_active := COALESCE(p_is_active, TRUE);
  v_has_ac := COALESCE(p_has_ac, FALSE);
  v_board_type := LOWER(btrim(COALESCE(p_board_type, 'whiteboard')));
  IF v_board_type NOT IN ('whiteboard', 'smartboard', 'blackboard', 'projector_board') THEN
    RAISE EXCEPTION 'Invalid board type: %. Expected whiteboard, smartboard, blackboard, or projector_board.', v_board_type
      USING ERRCODE = '22023';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.rooms (name, capacity, floor_or_location, is_active, has_ac, board_type)
    VALUES (v_name, v_capacity, v_location, v_active, v_has_ac, v_board_type)
    RETURNING * INTO v_room;
  ELSE
    UPDATE public.rooms
    SET name = v_name,
        capacity = v_capacity,
        floor_or_location = v_location,
        is_active = v_active,
        has_ac = v_has_ac,
        board_type = v_board_type,
        updated_at = NOW()
    WHERE id = p_id
    RETURNING * INTO v_room;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Room record not found.' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', v_room.id,
    'name', v_room.name,
    'capacity', v_room.capacity,
    'floor_or_location', v_room.floor_or_location,
    'is_active', v_room.is_active,
    'has_ac', v_room.has_ac,
    'board_type', v_room.board_type,
    'created_at', v_room.created_at,
    'updated_at', v_room.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_room(UUID, TEXT, INT, TEXT, BOOLEAN, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_room(UUID, TEXT, INT, TEXT, BOOLEAN, BOOLEAN, TEXT) TO authenticated;

-- 5. ADMIN DELETE GROUP RPC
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

  UPDATE public.students
  SET group_id = NULL
  WHERE group_id = p_group_id;
  GET DIAGNOSTICS v_detached = ROW_COUNT;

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

-- 6. ADMIN ENRICHED GROUPS DETAILS RPC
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
      ORDER BY lower(g.name) ASC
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
    WHERE st.group_id = g.id
  ) st_list ON TRUE;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_groups_with_details() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_groups_with_details() TO authenticated;

-- 7. STUDENT SUSPENSION / EXPULSION REASON COLUMNS & UPDATED RPCS
ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS status_reason_category TEXT;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS status_reason TEXT;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMPTZ;

ALTER TABLE public.students
  DROP CONSTRAINT IF EXISTS chk_students_status_reason_category;

ALTER TABLE public.students
  ADD CONSTRAINT chk_students_status_reason_category
  CHECK (
    status_reason_category IS NULL
    OR status_reason_category IN (
      'behavioral_fight',
      'repeated_exam_failure',
      'excessive_absence',
      'fee_nonpayment',
      'parent_request',
      'other'
    )
  );

ALTER TABLE public.students
  DROP CONSTRAINT IF EXISTS chk_students_status_reason_len;

ALTER TABLE public.students
  ADD CONSTRAINT chk_students_status_reason_len
  CHECK (status_reason IS NULL OR char_length(btrim(status_reason)) <= 300);

-- Drop older 3-argument signature cleanly before recreating extended version
DROP FUNCTION IF EXISTS public.update_student_enrollment_status(UUID, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.update_student_enrollment_status(
  p_student_id UUID,
  p_new_status TEXT,
  p_expected_status TEXT DEFAULT NULL,
  p_reason_category TEXT DEFAULT NULL,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_new_status TEXT;
  v_expected_status TEXT;
  v_reason_category TEXT;
  v_reason TEXT;
  v_student RECORD;
  v_updated_id UUID;
  v_updated_status TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required to update student enrollment status.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Student ID is required.' USING ERRCODE = '22023';
  END IF;

  v_new_status := LOWER(TRIM(COALESCE(p_new_status, '')));
  IF v_new_status NOT IN ('active', 'suspended', 'graduated') THEN
    RAISE EXCEPTION 'Invalid student status: %. Must be active, suspended, or graduated.', COALESCE(p_new_status, '<null>') USING ERRCODE = '22023';
  END IF;

  v_expected_status := LOWER(TRIM(p_expected_status));
  IF v_expected_status IS NOT NULL AND v_expected_status NOT IN ('active', 'suspended', 'graduated') THEN
    RAISE EXCEPTION 'Invalid expected student status: %. Must be active, suspended, or graduated.', COALESCE(p_expected_status, '<null>') USING ERRCODE = '22023';
  END IF;

  v_reason_category := NULLIF(LOWER(TRIM(COALESCE(p_reason_category, ''))), '');
  IF v_reason_category IS NOT NULL AND v_reason_category NOT IN (
    'behavioral_fight',
    'repeated_exam_failure',
    'excessive_absence',
    'fee_nonpayment',
    'parent_request',
    'other'
  ) THEN
    RAISE EXCEPTION 'Invalid student status reason category: %.', v_reason_category USING ERRCODE = '22023';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NOT NULL AND char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'Status reason details must be 300 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  IF v_new_status = 'active' THEN
    v_reason_category := NULL;
    v_reason := NULL;
  END IF;

  SELECT id, status
  INTO v_student
  FROM public.students
  WHERE id = p_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_student.status IS DISTINCT FROM v_expected_status THEN
    RAISE EXCEPTION 'Conflict: Student enrollment status changed concurrently (current status: %). Please refresh the directory.', v_student.status USING ERRCODE = '40001';
  END IF;

  UPDATE public.students
  SET status = v_new_status,
      status_reason_category = v_reason_category,
      status_reason = v_reason,
      status_updated_at = NOW()
  WHERE id = p_student_id
    AND status IS NOT DISTINCT FROM v_expected_status
  RETURNING id, status INTO v_updated_id, v_updated_status;

  IF v_updated_id IS NULL THEN
    RAISE EXCEPTION 'Conflict: Student enrollment status changed during update. Please refresh the directory.' USING ERRCODE = '40001';
  END IF;

  IF v_reason_category IS NULL AND v_reason IS NULL THEN
    RETURN jsonb_build_object(
      'id', v_updated_id,
      'status', v_updated_status
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_updated_id,
    'status', v_updated_status,
    'status_reason_category', v_reason_category,
    'status_reason', v_reason
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_student_enrollment_status(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_student_enrollment_status(UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- Update Student & Parent detail portal RPCs to expose suspension reason ONLY when suspended with reason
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
        'id', a.id,
        'date', a.date,
        'status', a.status,
        'check_in_time', CASE
          WHEN a.check_in_time IS NULL THEN NULL
          ELSE to_char(a.check_in_time, 'HH24:MI')
        END
      )
      ORDER BY a.date DESC, a.created_at DESC, a.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_attendance
  FROM public.attendance a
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
        END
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
        'id', a.id,
        'date', a.date,
        'status', a.status,
        'check_in_time', CASE
          WHEN a.check_in_time IS NULL THEN NULL
          ELSE to_char(a.check_in_time, 'HH24:MI')
        END
      )
      ORDER BY a.date DESC, a.created_at DESC, a.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_attendance
  FROM public.attendance a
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
        END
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
