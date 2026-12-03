-- =========================================================================
-- EduTrack Batch 7R.2 Migration (2026-11-28)
-- QA Follow-Up Closure:
-- 1. Re-verify target group `is_archived` inside `admin_review_group_request`
--    with row locking (`FOR UPDATE`) so approving either permanent_transfer
--    or temporary_makeup for a newly archived group fails with `GROUP_ARCHIVED`
--    while keeping student enrollments untouched.
-- 2. Keep archived groups' historical `class_sessions` intact while excluding
--    archived groups from active room/teacher conflict triggers and active
--    timetable/room usage queries (`validate_class_session_conflicts`,
--    `validate_group_teacher_schedule_conflict`, `admin_list_class_sessions`,
--    `admin_list_rooms`, `get_teacher_weekly_schedule`).
-- 3. Re-validate `INACTIVE_ROOM`, `ROOM_CONFLICT`, and `TEACHER_CONFLICT`
--    inside `admin_unarchive_group` against currently active groups before
--    restoring an archived group.
-- =========================================================================

-- 1. ATOMIC ARCHIVE CHECK AT APPROVAL TIME FOR GROUP REQUESTS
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

  SELECT id, name, COALESCE(is_archived, FALSE) AS is_archived
  INTO v_to_group
  FROM public.groups
  WHERE id = v_req.to_group_id
  FOR UPDATE;

  IF v_decision = 'approved' THEN
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target group not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_to_group.is_archived THEN
      RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot approve request because target group "%" is archived.', v_to_group.name
        USING ERRCODE = '22023';
    END IF;
  END IF;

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

-- 2. EXCLUDE ARCHIVED GROUPS FROM ROOM & TEACHER SCHEDULE CONFLICTS
CREATE OR REPLACE FUNCTION public.validate_class_session_conflicts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_room_active BOOLEAN;
  v_group_teacher_id UUID;
  v_group_archived BOOLEAN := FALSE;
  v_group_name TEXT;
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

  SELECT teacher_id, COALESCE(is_archived, FALSE), name
  INTO v_group_teacher_id, v_group_archived, v_group_name
  FROM public.groups
  WHERE id = NEW.group_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target class group does not exist.' USING ERRCODE = 'P0002';
  END IF;

  IF v_group_archived THEN
    RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot create or modify schedule sessions for archived group "%".', v_group_name
      USING ERRCODE = '22023';
  END IF;

  -- Check overlapping session in same room on same day ONLY against active (non-archived) groups
  IF EXISTS (
    SELECT 1
    FROM public.class_sessions s
    JOIN public.groups g ON g.id = s.group_id
    WHERE s.room_id = NEW.room_id
      AND s.day_of_week = NEW.day_of_week
      AND s.id IS DISTINCT FROM NEW.id
      AND COALESCE(g.is_archived, FALSE) = FALSE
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

  -- Check overlapping session for the same assigned teacher ONLY across active (non-archived) groups
  IF v_group_teacher_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.class_sessions s
    JOIN public.groups g ON g.id = s.group_id
    WHERE g.teacher_id = v_group_teacher_id
      AND COALESCE(g.is_archived, FALSE) = FALSE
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

CREATE OR REPLACE FUNCTION public.validate_group_teacher_schedule_conflict()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF COALESCE(NEW.is_archived, FALSE) = FALSE
     AND NEW.teacher_id IS NOT NULL
     AND NEW.teacher_id IS DISTINCT FROM OLD.teacher_id THEN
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
        AND COALESCE(other_g.is_archived, FALSE) = FALSE
        AND other_g.teacher_id = NEW.teacher_id
    ) THEN
      RAISE EXCEPTION 'TEACHER_CONFLICT: Selected teacher already has an overlapping weekly class session in another group.' USING ERRCODE = '23P01';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 3. RESTORE GROUP SCHEDULE CONFLICT CHECKS
CREATE OR REPLACE FUNCTION public.admin_unarchive_group(
  p_group_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_group RECORD;
  v_inactive_room TEXT;
  v_room_conflict RECORD;
  v_teacher_conflict RECORD;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT id, name, teacher_id, COALESCE(is_archived, FALSE) AS is_archived
  INTO v_group
  FROM public.groups
  WHERE id = p_group_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Class group not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_group.is_archived THEN
    SELECT r.name
    INTO v_inactive_room
    FROM public.class_sessions own_s
    JOIN public.rooms r ON r.id = own_s.room_id
    WHERE own_s.group_id = p_group_id
      AND r.is_active IS NOT TRUE
    ORDER BY own_s.day_of_week ASC, own_s.start_time ASC
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'INACTIVE_ROOM: Cannot restore group "%" because scheduled room "%" is currently inactive.', v_group.name, v_inactive_room
        USING ERRCODE = '23514';
    END IF;

    SELECT r.name AS room_name, other_g.name AS other_group_name
    INTO v_room_conflict
    FROM public.class_sessions own_s
    JOIN public.rooms r ON r.id = own_s.room_id
    JOIN public.class_sessions other_s
      ON other_s.room_id = own_s.room_id
     AND other_s.day_of_week = own_s.day_of_week
     AND own_s.start_time < other_s.end_time
     AND own_s.end_time > other_s.start_time
     AND other_s.group_id <> p_group_id
    JOIN public.groups other_g ON other_g.id = other_s.group_id
    WHERE own_s.group_id = p_group_id
      AND COALESCE(other_g.is_archived, FALSE) = FALSE
    ORDER BY own_s.day_of_week ASC, own_s.start_time ASC
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'ROOM_CONFLICT: Cannot restore group "%" because room "%" is already booked by active group "%" during its scheduled time slot.', v_group.name, v_room_conflict.room_name, v_room_conflict.other_group_name
        USING ERRCODE = '23P01';
    END IF;

    IF v_group.teacher_id IS NOT NULL THEN
      SELECT other_g.name AS other_group_name
      INTO v_teacher_conflict
      FROM public.class_sessions own_s
      JOIN public.class_sessions other_s
        ON other_s.day_of_week = own_s.day_of_week
       AND own_s.start_time < other_s.end_time
       AND own_s.end_time > other_s.start_time
       AND other_s.group_id <> p_group_id
      JOIN public.groups other_g ON other_g.id = other_s.group_id
      WHERE own_s.group_id = p_group_id
        AND COALESCE(other_g.is_archived, FALSE) = FALSE
        AND other_g.teacher_id = v_group.teacher_id
      ORDER BY own_s.day_of_week ASC, own_s.start_time ASC
      LIMIT 1;

      IF FOUND THEN
        RAISE EXCEPTION 'TEACHER_CONFLICT: Cannot restore group "%" because its assigned teacher already has an overlapping session in active group "%".', v_group.name, v_teacher_conflict.other_group_name
          USING ERRCODE = '23P01';
      END IF;
    END IF;
  END IF;

  UPDATE public.groups
  SET is_archived = FALSE,
      archived_at = NULL
  WHERE id = p_group_id;

  PERFORM public.recalculate_group_enrolled_count(p_group_id);

  INSERT INTO public.activity_logs (title, description, type)
  VALUES (
    'Group restored',
    format('Restored archived group "%s" to active status', v_group.name),
    'schedule'
  );

  RETURN jsonb_build_object(
    'archived', FALSE,
    'id', p_group_id,
    'name', v_group.name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_unarchive_group(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_unarchive_group(UUID) TO authenticated;

-- 4. EXCLUDE ARCHIVED GROUPS FROM LIVE SCHEDULES & ACTIVE ROOM SESSION COUNTS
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
    SELECT cs.room_id, COUNT(*)::INT AS cnt
    FROM public.class_sessions cs
    JOIN public.groups g ON g.id = cs.group_id
    WHERE COALESCE(g.is_archived, FALSE) = FALSE
    GROUP BY cs.room_id
  ) sc ON sc.room_id = r.id
  LEFT JOIN (
    SELECT room_id, COUNT(*)::INT AS cnt
    FROM public.groups
    WHERE room_id IS NOT NULL
      AND COALESCE(is_archived, FALSE) = FALSE
    GROUP BY room_id
  ) gc ON gc.room_id = r.id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_rooms() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_rooms() TO authenticated;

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
  LEFT JOIN public.teachers t ON t.id = g.teacher_id
  WHERE COALESCE(g.is_archived, FALSE) = FALSE;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_class_sessions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_class_sessions() TO authenticated;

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
  WHERE g.teacher_id = v_teacher_id
    AND COALESCE(g.is_archived, FALSE) = FALSE;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_weekly_schedule() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_weekly_schedule() TO authenticated;
