-- =========================================================================
-- EduTrack Batch 1 Migration (2026-11-27)
-- 1. Rooms & Weekly Class Schedules with Server Conflict Prevention
-- 2. Teacher, Student & Parent Role-Scoped Schedule Read RPCs
-- 3. Teacher Scoped Manual & QR Attendance RPCs
-- =========================================================================

-- 1. ROOMS TABLE
CREATE TABLE IF NOT EXISTS public.rooms (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  capacity INT NOT NULL DEFAULT 30 CHECK (capacity > 0 AND capacity <= 500),
  floor_or_location TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_name_ci
  ON public.rooms (lower(btrim(name)));

ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins have full access to rooms" ON public.rooms;
CREATE POLICY "Admins have full access to rooms"
ON public.rooms FOR ALL
USING (public.is_admin())
WITH CHECK (public.is_admin());

REVOKE ALL ON public.rooms FROM PUBLIC, anon;
GRANT SELECT ON public.rooms TO authenticated;

-- 2. CLASS SESSIONS (WEEKLY TIMETABLE) TABLE
CREATE TABLE IF NOT EXISTS public.class_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  room_id UUID NOT NULL REFERENCES public.rooms(id) ON DELETE RESTRICT,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_class_session_time_order CHECK (end_time > start_time)
);

CREATE INDEX IF NOT EXISTS idx_class_sessions_group_day
  ON public.class_sessions (group_id, day_of_week, start_time);

CREATE INDEX IF NOT EXISTS idx_class_sessions_room_day
  ON public.class_sessions (room_id, day_of_week, start_time);

ALTER TABLE public.class_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins have full access to class_sessions" ON public.class_sessions;
CREATE POLICY "Admins have full access to class_sessions"
ON public.class_sessions FOR ALL
USING (public.is_admin())
WITH CHECK (public.is_admin());

REVOKE ALL ON public.class_sessions FROM PUBLIC, anon;
GRANT SELECT ON public.class_sessions TO authenticated;

-- 3. CONFLICT PREVENTION TRIGGERS
CREATE OR REPLACE FUNCTION public.validate_class_session_conflicts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_room_active BOOLEAN;
  v_group_teacher_id UUID;
BEGIN
  IF NEW.group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required for a class session.' USING ERRCODE = '22023';
  END IF;

  IF NEW.room_id IS NULL THEN
    RAISE EXCEPTION 'Room ID is required for a class session.' USING ERRCODE = '22023';
  END IF;

  IF NEW.day_of_week IS NULL OR NEW.day_of_week < 0 OR NEW.day_of_week > 6 THEN
    RAISE EXCEPTION 'Day of week must be between 0 (Sunday) and 6 (Saturday).' USING ERRCODE = '22023';
  END IF;

  IF NEW.start_time IS NULL OR NEW.end_time IS NULL OR NEW.end_time <= NEW.start_time THEN
    RAISE EXCEPTION 'End time must be strictly after start time.' USING ERRCODE = '22023';
  END IF;

  NEW.notes := NULLIF(btrim(COALESCE(NEW.notes, '')), '');
  NEW.updated_at := NOW();

  SELECT is_active INTO v_room_active
  FROM public.rooms
  WHERE id = NEW.room_id
  FOR SHARE;

  IF NOT FOUND OR v_room_active IS NOT TRUE THEN
    RAISE EXCEPTION 'INACTIVE_ROOM: Selected room is inactive or does not exist.' USING ERRCODE = '23514';
  END IF;

  SELECT teacher_id INTO v_group_teacher_id
  FROM public.groups
  WHERE id = NEW.group_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target class group does not exist.' USING ERRCODE = 'P0002';
  END IF;

  -- Check overlapping session in same room on same day
  IF EXISTS (
    SELECT 1
    FROM public.class_sessions s
    WHERE s.room_id = NEW.room_id
      AND s.day_of_week = NEW.day_of_week
      AND s.id IS DISTINCT FROM NEW.id
      AND NEW.start_time < s.end_time
      AND NEW.end_time > s.start_time
  ) THEN
    RAISE EXCEPTION 'ROOM_CONFLICT: Room is already booked during this time slot.' USING ERRCODE = '23P01';
  END IF;

  -- Check overlapping session for same student group on same day
  IF EXISTS (
    SELECT 1
    FROM public.class_sessions s
    WHERE s.group_id = NEW.group_id
      AND s.day_of_week = NEW.day_of_week
      AND s.id IS DISTINCT FROM NEW.id
      AND NEW.start_time < s.end_time
      AND NEW.end_time > s.start_time
  ) THEN
    RAISE EXCEPTION 'GROUP_CONFLICT: This group already has an overlapping session on the selected day.' USING ERRCODE = '23P01';
  END IF;

  -- Check overlapping session for the same assigned teacher across other groups
  IF v_group_teacher_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.class_sessions s
    JOIN public.groups g ON g.id = s.group_id
    WHERE g.teacher_id = v_group_teacher_id
      AND s.day_of_week = NEW.day_of_week
      AND s.id IS DISTINCT FROM NEW.id
      AND NEW.start_time < s.end_time
      AND NEW.end_time > s.start_time
  ) THEN
    RAISE EXCEPTION 'TEACHER_CONFLICT: The assigned teacher has another overlapping session during this time slot.' USING ERRCODE = '23P01';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_validate_class_session_conflicts ON public.class_sessions;
CREATE TRIGGER tr_validate_class_session_conflicts
BEFORE INSERT OR UPDATE ON public.class_sessions
FOR EACH ROW
EXECUTE FUNCTION public.validate_class_session_conflicts();

CREATE OR REPLACE FUNCTION public.validate_group_teacher_schedule_conflict()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.teacher_id IS NOT NULL AND NEW.teacher_id IS DISTINCT FROM OLD.teacher_id THEN
    IF EXISTS (
      SELECT 1
      FROM public.class_sessions own_s
      JOIN public.class_sessions other_s
        ON own_s.day_of_week = other_s.day_of_week
       AND own_s.start_time < other_s.end_time
       AND own_s.end_time > other_s.start_time
      JOIN public.groups other_g ON other_g.id = other_s.group_id
      WHERE own_s.group_id = NEW.id
        AND other_g.id <> NEW.id
        AND other_g.teacher_id = NEW.teacher_id
    ) THEN
      RAISE EXCEPTION 'TEACHER_CONFLICT: Selected teacher already has an overlapping weekly class session in another group.' USING ERRCODE = '23P01';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_validate_group_teacher_schedule_conflict ON public.groups;
CREATE TRIGGER tr_validate_group_teacher_schedule_conflict
BEFORE UPDATE OF teacher_id ON public.groups
FOR EACH ROW
EXECUTE FUNCTION public.validate_group_teacher_schedule_conflict();

-- 4. ADMIN ROOMS & SCHEDULES RPCS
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
        'session_count', COALESCE(sc.cnt, 0),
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
  ) sc ON sc.room_id = r.id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_rooms() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_rooms() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_upsert_room(
  p_id UUID DEFAULT NULL,
  p_name TEXT DEFAULT NULL,
  p_capacity INT DEFAULT 30,
  p_floor_or_location TEXT DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT TRUE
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

  IF p_id IS NULL THEN
    INSERT INTO public.rooms (name, capacity, floor_or_location, is_active)
    VALUES (v_name, v_capacity, v_location, v_active)
    RETURNING * INTO v_room;
  ELSE
    UPDATE public.rooms
    SET name = v_name,
        capacity = v_capacity,
        floor_or_location = v_location,
        is_active = v_active,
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
    'created_at', v_room.created_at,
    'updated_at', v_room.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_room(UUID, TEXT, INT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_room(UUID, TEXT, INT, TEXT, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_delete_room(
  p_room_id UUID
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

  IF p_room_id IS NULL THEN
    RAISE EXCEPTION 'Room ID is required.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM public.class_sessions WHERE room_id = p_room_id) THEN
    RAISE EXCEPTION 'ROOM_IN_USE: Cannot delete room while weekly class sessions are assigned to it.' USING ERRCODE = '23503';
  END IF;

  DELETE FROM public.rooms WHERE id = p_room_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room record not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('deleted', true, 'id', p_room_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_room(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_room(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_class_sessions()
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
        'id', s.id,
        'group_id', s.group_id,
        'group_name', g.name,
        'grade_level', g.grade_level,
        'subject', g.subject,
        'teacher_id', g.teacher_id,
        'teacher_name', t.full_name,
        'room_id', s.room_id,
        'room_name', r.name,
        'room_capacity', r.capacity,
        'floor_or_location', r.floor_or_location,
        'day_of_week', s.day_of_week,
        'start_time', to_char(s.start_time, 'HH24:MI'),
        'end_time', to_char(s.end_time, 'HH24:MI'),
        'notes', s.notes,
        'created_at', s.created_at,
        'updated_at', s.updated_at
      )
      ORDER BY s.day_of_week ASC, s.start_time ASC, g.name ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.class_sessions s
  JOIN public.groups g ON g.id = s.group_id
  JOIN public.rooms r ON r.id = s.room_id
  LEFT JOIN public.teachers t ON t.id = g.teacher_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_class_sessions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_class_sessions() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_upsert_class_session(
  p_id UUID DEFAULT NULL,
  p_group_id UUID DEFAULT NULL,
  p_room_id UUID DEFAULT NULL,
  p_day_of_week SMALLINT DEFAULT NULL,
  p_start_time TIME DEFAULT NULL,
  p_end_time TIME DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_session public.class_sessions%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.class_sessions (group_id, room_id, day_of_week, start_time, end_time, notes)
    VALUES (p_group_id, p_room_id, p_day_of_week, p_start_time, p_end_time, p_notes)
    RETURNING * INTO v_session;
  ELSE
    UPDATE public.class_sessions
    SET group_id = p_group_id,
        room_id = p_room_id,
        day_of_week = p_day_of_week,
        start_time = p_start_time,
        end_time = p_end_time,
        notes = p_notes,
        updated_at = NOW()
    WHERE id = p_id
    RETURNING * INTO v_session;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Class session record not found.' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', v_session.id,
    'group_id', v_session.group_id,
    'room_id', v_session.room_id,
    'day_of_week', v_session.day_of_week,
    'start_time', to_char(v_session.start_time, 'HH24:MI'),
    'end_time', to_char(v_session.end_time, 'HH24:MI'),
    'notes', v_session.notes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_class_session(UUID, UUID, UUID, SMALLINT, TIME, TIME, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_class_session(UUID, UUID, UUID, SMALLINT, TIME, TIME, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_delete_class_session(
  p_session_id UUID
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

  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'Session ID is required.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.class_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Class session record not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('deleted', true, 'id', p_session_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_class_session(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_class_session(UUID) TO authenticated;

-- 5. ROLE-SCOPED SCHEDULE READ RPCS (TEACHER / STUDENT / PARENT)
CREATE OR REPLACE FUNCTION public.get_teacher_weekly_schedule()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_teacher_id UUID;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Unauthorized: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Teacher record not linked to this account.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'group_id', s.group_id,
        'group_name', g.name,
        'grade_level', g.grade_level,
        'subject', g.subject,
        'teacher_name', t.full_name,
        'room_id', s.room_id,
        'room_name', r.name,
        'floor_or_location', r.floor_or_location,
        'day_of_week', s.day_of_week,
        'start_time', to_char(s.start_time, 'HH24:MI'),
        'end_time', to_char(s.end_time, 'HH24:MI'),
        'notes', s.notes
      )
      ORDER BY s.day_of_week ASC, s.start_time ASC, g.name ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.class_sessions s
  JOIN public.groups g ON g.id = s.group_id
  JOIN public.rooms r ON r.id = s.room_id
  JOIN public.teachers t ON t.id = g.teacher_id
  WHERE g.teacher_id = v_teacher_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_weekly_schedule() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_weekly_schedule() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_student_weekly_schedule()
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
    RAISE EXCEPTION 'Unauthorized: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student
  FROM public.students
  WHERE user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not linked to this account.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status <> 'active' OR v_student.group_id IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'group_id', s.group_id,
        'group_name', g.name,
        'grade_level', g.grade_level,
        'subject', g.subject,
        'teacher_name', t.full_name,
        'room_id', s.room_id,
        'room_name', r.name,
        'floor_or_location', r.floor_or_location,
        'day_of_week', s.day_of_week,
        'start_time', to_char(s.start_time, 'HH24:MI'),
        'end_time', to_char(s.end_time, 'HH24:MI'),
        'notes', s.notes
      )
      ORDER BY s.day_of_week ASC, s.start_time ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.class_sessions s
  JOIN public.groups g ON g.id = s.group_id
  JOIN public.rooms r ON r.id = s.room_id
  LEFT JOIN public.teachers t ON t.id = g.teacher_id
  WHERE s.group_id = v_student.group_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_weekly_schedule() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_weekly_schedule() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_parent_child_weekly_schedule(
  p_student_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_student_group_id UUID;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Student ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'parent' THEN
    RAISE EXCEPTION 'Unauthorized: Parent account required.' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.parent_student_links psl
    WHERE psl.parent_id = v_uid
      AND psl.student_id = p_student_id
  ) THEN
    RAISE EXCEPTION 'Access denied: Student is not linked to this parent account.' USING ERRCODE = '42501';
  END IF;

  SELECT group_id INTO v_student_group_id
  FROM public.students
  WHERE id = p_student_id;

  IF v_student_group_id IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'group_id', s.group_id,
        'group_name', g.name,
        'grade_level', g.grade_level,
        'subject', g.subject,
        'teacher_name', t.full_name,
        'room_id', s.room_id,
        'room_name', r.name,
        'floor_or_location', r.floor_or_location,
        'day_of_week', s.day_of_week,
        'start_time', to_char(s.start_time, 'HH24:MI'),
        'end_time', to_char(s.end_time, 'HH24:MI'),
        'notes', s.notes
      )
      ORDER BY s.day_of_week ASC, s.start_time ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.class_sessions s
  JOIN public.groups g ON g.id = s.group_id
  JOIN public.rooms r ON r.id = s.room_id
  LEFT JOIN public.teachers t ON t.id = g.teacher_id
  WHERE s.group_id = v_student_group_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_parent_child_weekly_schedule(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_parent_child_weekly_schedule(UUID) TO authenticated;

-- 6. TEACHER SCOPED MANUAL & QR ATTENDANCE RPCS
CREATE OR REPLACE FUNCTION public.get_teacher_group_attendance(
  p_group_id UUID,
  p_date DATE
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
        'group_id', st.group_id,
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
   AND a.date = v_target_date
  WHERE st.group_id = p_group_id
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

  IF NOT FOUND OR v_student.group_id IS DISTINCT FROM p_group_id THEN
    RAISE EXCEPTION 'Student does not currently belong to the selected group.' USING ERRCODE = '22023';
  END IF;

  IF v_student.status <> 'active' THEN
    RAISE EXCEPTION 'Only active students can have attendance marked.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.attendance (student_id, group_id, status, date, scan_method, scanned_by)
  VALUES (p_student_id, p_group_id, p_status, v_target_date, 'manual', v_uid)
  ON CONFLICT (student_id, date) DO UPDATE
  SET group_id = EXCLUDED.group_id,
      status = EXCLUDED.status,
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

  IF v_student.group_id IS NULL THEN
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

  IF v_student.group_id <> p_group_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GROUP_MISMATCH',
      'message', format('Student "%s" belongs to a different class group', v_student.full_name)
    );
  END IF;

  SELECT id, student_id, group_id, status, check_in_time, scan_method
  INTO v_existing
  FROM public.attendance
  WHERE student_id = v_student.id AND date = v_today;

  IF FOUND THEN
    IF v_existing.group_id <> p_group_id THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'HISTORICAL_GROUP_MISMATCH',
        'message', format('Conflict: Student %s already has attendance on %s recorded under a different group', v_student.full_name, v_today)
      );
    END IF;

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
    v_student.group_id,
    v_today,
    'Present',
    v_now_time,
    'qr',
    v_uid
  )
  ON CONFLICT (student_id, date) DO NOTHING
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
  WHERE student_id = v_student.id AND date = v_today;

  IF FOUND THEN
    IF v_existing.group_id <> p_group_id THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'HISTORICAL_GROUP_MISMATCH',
        'message', format('Conflict: Student %s already has attendance on %s recorded under a different group', v_student.full_name, v_today)
      );
    END IF;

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
