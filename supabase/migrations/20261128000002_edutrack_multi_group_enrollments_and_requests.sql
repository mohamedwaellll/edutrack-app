-- =========================================================================
-- EduTrack Batch 6B Migration (2026-11-28)
-- 1. Multi-group student enrollments join table (student_group_enrollments)
-- 2. Normalized grade-level matcher & strict same-grade enforcement
-- 3. Multi-group capacity enforcement, count sync & delete-group safety
-- 4. Updated Admin, Teacher, Student & Parent read/schedule RPCs
-- 5. Student group change & temporary makeup requests + Admin review RPCs
-- 6. Extended notifications category CHECK ('group_request')
-- =========================================================================

-- 1. EXTEND NOTIFICATIONS CATEGORY CHECK CONSTRAINT
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  IF to_regclass('public.notifications') IS NOT NULL THEN
    FOR v_conname IN
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a
        ON a.attrelid = c.conrelid
       AND a.attnum = ANY (c.conkey)
      WHERE c.conrelid = 'public.notifications'::regclass
        AND c.contype = 'c'
        AND a.attname = 'category'
    LOOP
      EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS %I', v_conname);
    END LOOP;

    ALTER TABLE public.notifications
      ADD CONSTRAINT notifications_category_check CHECK (
        category IN (
          'attendance_present',
          'attendance_late',
          'attendance_absent',
          'grade_posted',
          'assignment_new',
          'assignment_due_soon',
          'exam_scheduled',
          'bonus_points',
          'direct_message',
          'announcement',
          'group_request'
        )
      );
  END IF;
END $$;

-- 2. GRADE LEVEL NORMALIZER (Primary 1-6 -> 1..6, Prep 1-3 -> 7..9, Sec 1-3 -> 10..12)
CREATE OR REPLACE FUNCTION public.normalize_grade_level_number(p_grade TEXT)
RETURNS INT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_norm TEXT;
  v_num INT;
  v_match TEXT[];
BEGIN
  v_norm := lower(regexp_replace(btrim(COALESCE(p_grade, '')), '\s+', ' ', 'g'));
  IF v_norm = '' THEN
    RETURN NULL;
  END IF;

  -- Direct English / Egyptian labels
  CASE v_norm
    WHEN 'primary 1', 'grade 1', 'الصف الأول الابتدائي', 'الاول الابتدائي', 'أولى ابتدائي' THEN RETURN 1;
    WHEN 'primary 2', 'grade 2', 'الصف الثاني الابتدائي', 'الثاني الابتدائي', 'تانية ابتدائي' THEN RETURN 2;
    WHEN 'primary 3', 'grade 3', 'الصف الثالث الابتدائي', 'الثالث الابتدائي', 'تالتة ابتدائي' THEN RETURN 3;
    WHEN 'primary 4', 'grade 4', 'الصف الرابع الابتدائي', 'الرابع الابتدائي', 'رابعة ابتدائي' THEN RETURN 4;
    WHEN 'primary 5', 'grade 5', 'الصف الخامس الابتدائي', 'الخامس الابتدائي', 'خامسة ابتدائي' THEN RETURN 5;
    WHEN 'primary 6', 'grade 6', 'الصف السادس الابتدائي', 'السادس الابتدائي', 'سادسة ابتدائي' THEN RETURN 6;
    WHEN 'preparatory 1', 'prep 1', 'grade 7', 'الصف الأول الإعدادي', 'الاول الاعدادي', 'أولى إعدادي' THEN RETURN 7;
    WHEN 'preparatory 2', 'prep 2', 'grade 8', 'الصف الثاني الإعدادي', 'الثاني الاعدادي', 'تانية إعدادي' THEN RETURN 8;
    WHEN 'preparatory 3', 'prep 3', 'grade 9', 'الصف الثالث الإعدادي', 'الثالث الاعدادي', 'تالتة إعدادي' THEN RETURN 9;
    WHEN 'secondary 1', 'sec 1', 'grade 10', 'الصف الأول الثانوي', 'الاول الثانوي', 'أولى ثانوي' THEN RETURN 10;
    WHEN 'secondary 2', 'sec 2', 'grade 11', 'الصف الثاني الثانوي', 'الثاني الثانوي', 'تانية ثانوي' THEN RETURN 11;
    WHEN 'secondary 3', 'sec 3', 'grade 12', 'الصف الثالث الثانوي', 'الثالث الثانوي', 'تالتة ثانوي' THEN RETURN 12;
    ELSE NULL;
  END CASE;

  v_match := regexp_match(v_norm, '\m([0-9]{1,2})\M');
  IF v_match IS NOT NULL THEN
    v_num := v_match[1]::INT;
    IF v_num BETWEEN 1 AND 12 THEN
      IF v_norm LIKE '%prep%' OR v_norm LIKE '%إعداد%' OR v_norm LIKE '%اعداد%' THEN
        IF v_num <= 3 THEN RETURN v_num + 6; ELSE RETURN v_num; END IF;
      ELSIF v_norm LIKE '%sec%' OR v_norm LIKE '%ثانو%' THEN
        IF v_num <= 3 THEN RETURN v_num + 9; ELSE RETURN v_num; END IF;
      END IF;
      RETURN v_num;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

-- 3. MULTI-GROUP ENROLLMENTS TABLE & BACKFILL
CREATE TABLE IF NOT EXISTS public.student_group_enrollments (
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (student_id, group_id)
);

CREATE INDEX IF NOT EXISTS idx_student_group_enrollments_group_id
  ON public.student_group_enrollments (group_id, student_id);

ALTER TABLE public.student_group_enrollments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins have full access to student_group_enrollments" ON public.student_group_enrollments;
CREATE POLICY "Admins have full access to student_group_enrollments"
ON public.student_group_enrollments FOR ALL
USING (public.is_admin())
WITH CHECK (public.is_admin());

REVOKE ALL ON TABLE public.student_group_enrollments FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.student_group_enrollments TO authenticated;

INSERT INTO public.student_group_enrollments (student_id, group_id)
SELECT s.id, s.group_id
FROM public.students s
WHERE s.group_id IS NOT NULL
ON CONFLICT (student_id, group_id) DO NOTHING;

-- Helper: returns true if a student belongs to a group (primary or additional)
CREATE OR REPLACE FUNCTION public.is_student_enrolled_in_group(
  p_student_id UUID,
  p_group_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.students s
    WHERE s.id = p_student_id AND s.group_id = p_group_id
  ) OR EXISTS (
    SELECT 1 FROM public.student_group_enrollments e
    WHERE e.student_id = p_student_id AND e.group_id = p_group_id
  );
$$;

-- Helper: recalculates distinct enrolled_count across join table & students.group_id
CREATE OR REPLACE FUNCTION public.recalculate_group_enrolled_count(p_group_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_group_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.groups
  SET enrolled_count = (
    SELECT COUNT(DISTINCT x.student_id)::INT
    FROM (
      SELECT s.id AS student_id FROM public.students s WHERE s.group_id = p_group_id
      UNION
      SELECT e.student_id FROM public.student_group_enrollments e WHERE e.group_id = p_group_id
    ) x
  )
  WHERE id = p_group_id;
END;
$$;

-- 4. SAME-GRADE & MULTI-GROUP CAPACITY + SYNC TRIGGERS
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

  IF NEW.group_id IS NOT NULL AND v_stu_num IS NOT NULL AND (
    TG_OP = 'INSERT'
    OR NEW.group_id IS DISTINCT FROM OLD.group_id
    OR NEW.grade_level IS DISTINCT FROM OLD.grade_level
  ) THEN
    SELECT id, name, grade_level INTO v_grp
    FROM public.groups
    WHERE id = NEW.group_id;

    IF FOUND THEN
      v_grp_num := public.normalize_grade_level_number(v_grp.grade_level);
      IF v_grp_num IS NOT NULL AND v_stu_num <> v_grp_num THEN
        RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Student grade (%) does not match group "%" (%).', NEW.grade_level, v_grp.name, v_grp.grade_level
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.grade_level IS DISTINCT FROM OLD.grade_level AND v_stu_num IS NOT NULL THEN
    SELECT g.name, g.grade_level
    INTO v_conflict
    FROM public.student_group_enrollments e
    JOIN public.groups g ON g.id = e.group_id
    WHERE e.student_id = NEW.id
      AND public.normalize_grade_level_number(g.grade_level) IS NOT NULL
      AND public.normalize_grade_level_number(g.grade_level) <> v_stu_num
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Cannot change student grade to (%) while enrolled in group "%" (%).', NEW.grade_level, v_conflict.name, v_conflict.grade_level
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_validate_student_grade_match_on_students ON public.students;
CREATE TRIGGER tr_validate_student_grade_match_on_students
BEFORE INSERT OR UPDATE OF group_id, grade_level ON public.students
FOR EACH ROW
EXECUTE FUNCTION public.validate_student_grade_match_on_students();

CREATE OR REPLACE FUNCTION public.validate_enrollment_grade_and_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_group RECORD;
  v_student RECORD;
  v_stu_num INT;
  v_grp_num INT;
  v_max INT;
  v_active_count INT;
BEGIN
  SELECT
    g.id,
    g.name,
    g.grade_level,
    COALESCE(g.capacity, 30) AS group_cap,
    r.capacity AS room_cap
  INTO v_group
  FROM public.groups g
  LEFT JOIN public.rooms r ON r.id = g.room_id
  WHERE g.id = NEW.group_id
  FOR UPDATE OF g;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target class group does not exist.' USING ERRCODE = 'P0002';
  END IF;

  SELECT id, grade_level, status INTO v_student
  FROM public.students
  WHERE id = NEW.student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.' USING ERRCODE = 'P0002';
  END IF;

  v_stu_num := public.normalize_grade_level_number(v_student.grade_level);
  v_grp_num := public.normalize_grade_level_number(v_group.grade_level);
  IF v_stu_num IS NOT NULL AND v_grp_num IS NOT NULL AND v_stu_num <> v_grp_num THEN
    RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Student grade (%) cannot enroll in group "%" (%).', v_student.grade_level, v_group.name, v_group.grade_level
      USING ERRCODE = '22023';
  END IF;

  IF COALESCE(v_student.status, 'active') = 'active' THEN
    v_max := LEAST(v_group.group_cap, COALESCE(v_group.room_cap, v_group.group_cap));

    SELECT COUNT(DISTINCT x.student_id)::INT
    INTO v_active_count
    FROM (
      SELECT s.id AS student_id
      FROM public.students s
      WHERE s.group_id = NEW.group_id
        AND s.id IS DISTINCT FROM NEW.student_id
        AND COALESCE(s.status, 'active') = 'active'
      UNION
      SELECT e.student_id
      FROM public.student_group_enrollments e
      JOIN public.students s ON s.id = e.student_id
      WHERE e.group_id = NEW.group_id
        AND e.student_id IS DISTINCT FROM NEW.student_id
        AND COALESCE(s.status, 'active') = 'active'
    ) x;

    IF v_active_count >= v_max THEN
      RAISE EXCEPTION 'GROUP_CAPACITY_FULL: Group "%" has reached its maximum capacity of % students.', v_group.name, v_max
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_validate_enrollment_grade_and_capacity ON public.student_group_enrollments;
CREATE TRIGGER tr_validate_enrollment_grade_and_capacity
BEFORE INSERT OR UPDATE ON public.student_group_enrollments
FOR EACH ROW
EXECUTE FUNCTION public.validate_enrollment_grade_and_capacity();

-- Keep Batch 6A student capacity trigger aware of multi-group enrollments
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

      SELECT COUNT(DISTINCT x.student_id)::INT
      INTO v_active_count
      FROM (
        SELECT s.id AS student_id
        FROM public.students s
        WHERE s.group_id = NEW.group_id
          AND s.id IS DISTINCT FROM NEW.id
          AND COALESCE(s.status, 'active') = 'active'
        UNION
        SELECT e.student_id
        FROM public.student_group_enrollments e
        JOIN public.students s ON s.id = e.student_id
        WHERE e.group_id = NEW.group_id
          AND e.student_id IS DISTINCT FROM NEW.id
          AND COALESCE(s.status, 'active') = 'active'
      ) x;

      IF v_active_count >= v_max THEN
        RAISE EXCEPTION 'GROUP_CAPACITY_FULL: Group "%" has reached its maximum capacity of % students.', v_group.name, v_max
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_student_primary_group_to_enrollments()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF COALESCE(current_setting('edutrack.syncing_enrollments', true), '') = '1' THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.group_id IS NOT NULL THEN
      INSERT INTO public.student_group_enrollments (student_id, group_id)
      VALUES (NEW.id, NEW.group_id)
      ON CONFLICT (student_id, group_id) DO NOTHING;
    END IF;
  ELSIF TG_OP = 'UPDATE' AND NEW.group_id IS DISTINCT FROM OLD.group_id THEN
    IF OLD.group_id IS NOT NULL THEN
      DELETE FROM public.student_group_enrollments
      WHERE student_id = NEW.id
        AND group_id = OLD.group_id;
    END IF;
    IF NEW.group_id IS NOT NULL THEN
      INSERT INTO public.student_group_enrollments (student_id, group_id)
      VALUES (NEW.id, NEW.group_id)
      ON CONFLICT (student_id, group_id) DO NOTHING;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_sync_student_primary_group_to_enrollments ON public.students;
CREATE TRIGGER tr_sync_student_primary_group_to_enrollments
AFTER INSERT OR UPDATE OF group_id ON public.students
FOR EACH ROW
EXECUTE FUNCTION public.sync_student_primary_group_to_enrollments();

CREATE OR REPLACE FUNCTION public.sync_enrollment_table_counts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.recalculate_group_enrolled_count(NEW.group_id);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public.recalculate_group_enrolled_count(OLD.group_id);
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.group_id IS DISTINCT FROM NEW.group_id THEN
      PERFORM public.recalculate_group_enrolled_count(OLD.group_id);
    END IF;
    PERFORM public.recalculate_group_enrolled_count(NEW.group_id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_sync_enrollment_table_counts ON public.student_group_enrollments;
CREATE TRIGGER tr_sync_enrollment_table_counts
AFTER INSERT OR UPDATE OR DELETE ON public.student_group_enrollments
FOR EACH ROW
EXECUTE FUNCTION public.sync_enrollment_table_counts();

CREATE OR REPLACE FUNCTION public.sync_group_enrolled_count()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.group_id IS NOT NULL THEN
    PERFORM public.recalculate_group_enrolled_count(NEW.group_id);
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.group_id IS DISTINCT FROM NEW.group_id THEN
      PERFORM public.recalculate_group_enrolled_count(OLD.group_id);
      PERFORM public.recalculate_group_enrolled_count(NEW.group_id);
    END IF;
  ELSIF TG_OP = 'DELETE' AND OLD.group_id IS NOT NULL THEN
    PERFORM public.recalculate_group_enrolled_count(OLD.group_id);
  END IF;
  RETURN NULL;
END;
$$;

-- Update admin_delete_group so multi-group students keep their remaining groups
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
  GET DIAGNOSTICS v_detached = ROW_COUNT;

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

-- 5. ADMIN MULTI-GROUP RPCS & UPDATED READ RPCS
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

  -- Preserve input order while deduplicating NULLs / duplicates
  IF p_group_ids IS NOT NULL THEN
    FOREACH v_gid IN ARRAY p_group_ids LOOP
      IF v_gid IS NOT NULL AND NOT (v_gid = ANY(v_clean_ids)) THEN
        PERFORM 1 FROM public.groups WHERE id = v_gid;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Target class group (%) does not exist.', v_gid USING ERRCODE = 'P0002';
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

CREATE OR REPLACE FUNCTION public.admin_list_student_enrollments()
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
        'student_id', s.id,
        'groups', grp_rows.groups
      )
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.students s
  JOIN LATERAL (
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', g.id,
          'name', g.name,
          'grade_level', g.grade_level,
          'subject', g.subject
        )
        ORDER BY lower(g.name) ASC
      ),
      '[]'::jsonb
    ) AS groups
    FROM public.groups g
    WHERE public.is_student_enrolled_in_group(s.id, g.id)
  ) grp_rows ON jsonb_array_length(grp_rows.groups) > 0;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_student_enrollments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_student_enrollments() TO authenticated;

-- Update admin_list_groups_with_details to list multi-group students under every group they belong to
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
    WHERE public.is_student_enrolled_in_group(st.id, g.id)
  ) st_list ON TRUE;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_groups_with_details() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_groups_with_details() TO authenticated;

-- Update teacher read RPCs to include students enrolled via student_group_enrollments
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
  WHERE g.teacher_id = v_teacher.id;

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

CREATE OR REPLACE FUNCTION public.get_teacher_group_students(p_group_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_teacher_id UUID;
  v_group RECORD;
  v_students JSONB;
BEGIN
  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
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

  SELECT id INTO v_teacher_id
  FROM public.teachers
  WHERE user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Authenticated user is not linked to a teacher record.' USING ERRCODE = '42501';
  END IF;

  SELECT id, name, grade_level
  INTO v_group
  FROM public.groups
  WHERE id = p_group_id
    AND teacher_id = v_teacher_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Group is not assigned to the authenticated teacher.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'full_name', s.full_name,
        'student_code', s.student_code,
        'status', s.status,
        'group_id', COALESCE(s.group_id, v_group.id)
      )
      ORDER BY s.full_name ASC, s.student_code ASC, s.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_students
  FROM public.students s
  WHERE public.is_student_enrolled_in_group(s.id, v_group.id);

  RETURN jsonb_build_object(
    'group', jsonb_build_object(
      'id', v_group.id,
      'name', v_group.name,
      'grade_level', v_group.grade_level
    ),
    'students', v_students
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_group_students(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_group_students(UUID) TO authenticated;

-- Update Student & Parent portal card RPCs to return full `groups` array alongside `group`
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

CREATE OR REPLACE FUNCTION public.get_parent_portal_children()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_children JSONB;
BEGIN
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

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'full_name', s.full_name,
        'student_code', s.student_code,
        'grade_level', s.grade_level,
        'status', s.status,
        'group', CASE
          WHEN g.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', g.id,
            'name', g.name,
            'grade_level', g.grade_level
          )
        END,
        'groups', COALESCE(grp_rows.groups, '[]'::jsonb)
      )
      ORDER BY s.full_name ASC, s.student_code ASC, s.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_children
  FROM public.parent_student_links l
  JOIN public.students s ON s.id = l.student_id
  LEFT JOIN public.groups g ON g.id = s.group_id
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object(
        'id', eg.id,
        'name', eg.name,
        'grade_level', eg.grade_level,
        'subject', eg.subject
      )
      ORDER BY (eg.id = s.group_id) DESC, lower(eg.name) ASC
    ) AS groups
    FROM public.groups eg
    WHERE public.is_student_enrolled_in_group(s.id, eg.id)
  ) grp_rows ON TRUE
  WHERE l.parent_id = v_uid;

  RETURN jsonb_build_object('children', v_children);
END;
$$;

REVOKE ALL ON FUNCTION public.get_parent_portal_children() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_parent_portal_children() TO authenticated;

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

-- Update student & parent weekly schedule RPCs across ALL enrolled groups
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

  SELECT id, status INTO v_student
  FROM public.students
  WHERE user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not linked to this account.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status <> 'active' THEN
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
  WHERE public.is_student_enrolled_in_group(v_student.id, s.group_id);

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
  WHERE public.is_student_enrolled_in_group(p_student_id, s.group_id);

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_parent_child_weekly_schedule(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_parent_child_weekly_schedule(UUID) TO authenticated;

-- 6. STUDENT GROUP CHANGE & TEMPORARY MAKEUP REQUESTS TABLE + RPCS
CREATE TABLE IF NOT EXISTS public.student_group_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  requested_by_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request_type TEXT NOT NULL CHECK (request_type IN ('permanent_transfer', 'temporary_makeup')),
  from_group_id UUID REFERENCES public.groups(id) ON DELETE SET NULL,
  to_group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  session_date DATE,
  reason TEXT NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 400),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  admin_response_note TEXT CHECK (
    admin_response_note IS NULL OR char_length(btrim(admin_response_note)) <= 300
  ),
  reviewed_by_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_student_group_requests_student
  ON public.student_group_requests (student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_student_group_requests_status
  ON public.student_group_requests (status, created_at DESC);

ALTER TABLE public.student_group_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.student_group_requests FROM PUBLIC, anon, authenticated;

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
  WHERE v_stu_num IS NULL
     OR public.normalize_grade_level_number(g.grade_level) IS NULL
     OR public.normalize_grade_level_number(g.grade_level) = v_stu_num;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_available_transfer_groups() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_available_transfer_groups() TO authenticated;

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
    r.capacity AS room_cap
  INTO v_to_group
  FROM public.groups g
  LEFT JOIN public.rooms r ON r.id = g.room_id
  WHERE g.id = p_to_group_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target group not found.' USING ERRCODE = 'P0002';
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

CREATE OR REPLACE FUNCTION public.get_my_student_group_requests()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_student_id UUID;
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

  SELECT id INTO v_student_id FROM public.students WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'student_id', r.student_id,
        'request_type', r.request_type,
        'from_group_id', r.from_group_id,
        'from_group_name', fg.name,
        'to_group_id', r.to_group_id,
        'to_group_name', tg.name,
        'session_date', r.session_date,
        'reason', r.reason,
        'status', r.status,
        'admin_response_note', r.admin_response_note,
        'reviewed_at', r.reviewed_at,
        'created_at', r.created_at
      )
      ORDER BY r.created_at DESC, r.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.student_group_requests r
  LEFT JOIN public.groups fg ON fg.id = r.from_group_id
  JOIN public.groups tg ON tg.id = r.to_group_id
  WHERE r.student_id = v_student_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_student_group_requests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_student_group_requests() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_parent_child_group_requests(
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

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'student_id', r.student_id,
        'request_type', r.request_type,
        'from_group_id', r.from_group_id,
        'from_group_name', fg.name,
        'to_group_id', r.to_group_id,
        'to_group_name', tg.name,
        'session_date', r.session_date,
        'reason', r.reason,
        'status', r.status,
        'admin_response_note', r.admin_response_note,
        'reviewed_at', r.reviewed_at,
        'created_at', r.created_at
      )
      ORDER BY r.created_at DESC, r.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.student_group_requests r
  LEFT JOIN public.groups fg ON fg.id = r.from_group_id
  JOIN public.groups tg ON tg.id = r.to_group_id
  WHERE r.student_id = p_student_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_parent_child_group_requests(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_parent_child_group_requests(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_group_requests(
  p_status TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_status TEXT;
  v_result JSONB;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  v_status := NULLIF(LOWER(btrim(COALESCE(p_status, ''))), '');
  IF v_status IS NOT NULL AND v_status NOT IN ('pending', 'approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid request status filter.' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'student_id', r.student_id,
        'student_name', s.full_name,
        'student_code', s.student_code,
        'grade_level', s.grade_level,
        'request_type', r.request_type,
        'from_group_id', r.from_group_id,
        'from_group_name', fg.name,
        'to_group_id', r.to_group_id,
        'to_group_name', tg.name,
        'to_group_enrolled_count', COALESCE(tg.enrolled_count, 0),
        'to_group_capacity', LEAST(COALESCE(tg.capacity, 30), COALESCE(trm.capacity, COALESCE(tg.capacity, 30))),
        'session_date', r.session_date,
        'reason', r.reason,
        'status', r.status,
        'admin_response_note', r.admin_response_note,
        'reviewed_at', r.reviewed_at,
        'created_at', r.created_at
      )
      ORDER BY (r.status = 'pending') DESC, r.created_at DESC, r.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.student_group_requests r
  JOIN public.students s ON s.id = r.student_id
  LEFT JOIN public.groups fg ON fg.id = r.from_group_id
  JOIN public.groups tg ON tg.id = r.to_group_id
  LEFT JOIN public.rooms trm ON trm.id = tg.room_id
  WHERE v_status IS NULL OR r.status = v_status;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_group_requests(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_group_requests(TEXT) TO authenticated;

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
  v_to_group_name TEXT;
  v_from_group_name TEXT;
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

  SELECT id, user_id, full_name, group_id INTO v_student
  FROM public.students
  WHERE id = v_req.student_id
  FOR UPDATE;

  SELECT name INTO v_to_group_name FROM public.groups WHERE id = v_req.to_group_id;
  IF v_req.from_group_id IS NOT NULL THEN
    SELECT name INTO v_from_group_name FROM public.groups WHERE id = v_req.from_group_id;
  END IF;

  IF v_decision = 'approved' AND v_req.request_type = 'permanent_transfer' THEN
    PERFORM set_config('edutrack.syncing_enrollments', '1', true);

    IF v_req.from_group_id IS NOT NULL THEN
      DELETE FROM public.student_group_enrollments
      WHERE student_id = v_req.student_id
        AND group_id = v_req.from_group_id;
    END IF;

    INSERT INTO public.student_group_enrollments (student_id, group_id)
    VALUES (v_req.student_id, v_req.to_group_id)
    ON CONFLICT (student_id, group_id) DO NOTHING;

    IF v_student.group_id IS NULL OR v_student.group_id = v_req.from_group_id THEN
      v_next_primary := v_req.to_group_id;
    ELSE
      v_next_primary := v_student.group_id;
    END IF;

    UPDATE public.students
    SET group_id = v_next_primary
    WHERE id = v_req.student_id;

    PERFORM set_config('edutrack.syncing_enrollments', '0', true);

    IF v_req.from_group_id IS NOT NULL THEN
      PERFORM public.recalculate_group_enrolled_count(v_req.from_group_id);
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
        format('Your request for %s was %s%s', COALESCE(v_to_group_name, 'group'), v_decision, CASE WHEN v_note IS NOT NULL THEN ': ' || v_note ELSE '' END),
        format('تم %s طلبك لمجموعة %s%s', CASE WHEN v_decision = 'approved' THEN 'قبول' ELSE 'رفض' END, COALESCE(v_to_group_name, ''), CASE WHEN v_note IS NOT NULL THEN ': ' || v_note ELSE '' END),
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
      format('%s request for %s -> %s was %s', v_student.full_name, COALESCE(v_from_group_name, 'Group'), COALESCE(v_to_group_name, ''), v_decision),
      format('تم %s طلب %s للانتقال إلى %s', CASE WHEN v_decision = 'approved' THEN 'قبول' ELSE 'رفض' END, v_student.full_name, COALESCE(v_to_group_name, '')),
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
