-- =========================================================================
-- EduTrack Migration (2026-12-04)
-- Group Request Anti-Crowding Caps:
--   1. Enforces max 1 pending `permanent_transfer` request per source group
--      per student (`PENDING_TRANSFER_ALREADY_EXISTS`).
--   2. Enforces max 2 total pending requests (transfers + makeups) per student
--      at any time (`MAX_PENDING_REQUESTS_REACHED`).
--   3. Preserves all existing same-grade, same-subject, capacity, and
--      notification logic cleanly under FOR UPDATE row locking.
-- =========================================================================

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
  v_from_group_id UUID;
  v_from_group RECORD;
  v_to_group RECORD;
  v_stu_num INT;
  v_from_num INT;
  v_grp_num INT;
  v_from_subj TEXT;
  v_to_subj TEXT;
  v_max INT;
  v_pending_total INT := 0;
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

  SELECT id, full_name, grade_level, status, group_id INTO v_student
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

  v_from_group_id := COALESCE(p_from_group_id, v_student.group_id);
  IF v_from_group_id IS NULL THEN
    RAISE EXCEPTION 'Source enrolled group is required.' USING ERRCODE = '22023';
  END IF;

  IF NOT public.is_student_enrolled_in_group(v_student.id, v_from_group_id) THEN
    RAISE EXCEPTION 'Student is not enrolled in the selected source group.' USING ERRCODE = '22023';
  END IF;

  SELECT id, name, grade_level, subject INTO v_from_group
  FROM public.groups
  WHERE id = v_from_group_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source group not found.' USING ERRCODE = 'P0002';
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
    g.subject,
    COALESCE(g.capacity, 30) AS group_cap,
    COALESCE(g.enrolled_count, 0) AS enrolled_count,
    COALESCE(g.is_archived, FALSE) AS is_archived,
    r.capacity AS room_cap
  INTO v_to_group
  FROM public.groups g
  LEFT JOIN public.rooms r ON r.id = g.room_id
  WHERE g.id = p_to_group_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target group not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_to_group.is_archived THEN
    RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot request transfer or makeup to archived group "%".', v_to_group.name
      USING ERRCODE = '22023';
  END IF;

  IF public.is_student_enrolled_in_group(v_student.id, p_to_group_id) THEN
    RAISE EXCEPTION 'ALREADY_ENROLLED: You are already enrolled in group "%".', v_to_group.name
      USING ERRCODE = '22023';
  END IF;

  IF p_to_group_id = v_from_group_id THEN
    RAISE EXCEPTION 'Target group must differ from current group.' USING ERRCODE = '22023';
  END IF;

  v_stu_num := public.normalize_grade_level_number(v_student.grade_level);
  v_from_num := public.normalize_grade_level_number(v_from_group.grade_level);
  v_grp_num := public.normalize_grade_level_number(v_to_group.grade_level);
  IF v_stu_num IS NULL OR v_from_num IS NULL OR v_grp_num IS NULL
     OR v_stu_num <> v_from_num OR v_stu_num <> v_grp_num THEN
    RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Transfers and makeup sessions require a matching confirmed grade level (% vs % vs %).',
      COALESCE(v_student.grade_level, 'unknown'),
      COALESCE(v_from_group.grade_level, 'unknown'),
      COALESCE(v_to_group.grade_level, 'unknown')
      USING ERRCODE = '22023';
  END IF;

  v_from_subj := public.normalize_subject_key(v_from_group.subject);
  v_to_subj := public.normalize_subject_key(v_to_group.subject);
  IF v_from_subj IS NULL OR v_to_subj IS NULL OR v_from_subj <> v_to_subj THEN
    RAISE EXCEPTION 'SUBJECT_MISMATCH: Transfers and makeup sessions are restricted to the same subject (% vs %).',
      COALESCE(v_from_group.subject, 'unknown'),
      COALESCE(v_to_group.subject, 'unknown')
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

  IF v_req_type = 'permanent_transfer' AND EXISTS (
    SELECT 1
    FROM public.student_group_requests req
    WHERE req.student_id = v_student.id
      AND req.request_type = 'permanent_transfer'
      AND req.from_group_id = v_from_group_id
      AND req.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'PENDING_TRANSFER_ALREADY_EXISTS: You already have a pending permanent transfer request for this group. Wait for an administrator to review it first.'
      USING ERRCODE = '23505';
  END IF;

  SELECT COUNT(*)::INT
  INTO v_pending_total
  FROM public.student_group_requests req
  WHERE req.student_id = v_student.id
    AND req.status = 'pending';

  IF v_pending_total >= 2 THEN
    RAISE EXCEPTION 'MAX_PENDING_REQUESTS_REACHED: You already have 2 pending group requests. Wait for an administrator to review them before submitting another request.'
      USING ERRCODE = '22023';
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
    v_from_group_id,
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
      format('%s requested %s -> %s', v_student.full_name, COALESCE(v_from_group.name, 'Group'), v_to_group.name),
      format('طلب الطالب %s (%s) الانتقال إلى %s', v_student.full_name, COALESCE(v_from_group.name, 'المجموعة'), v_to_group.name),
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
    'from_group_name', v_from_group.name,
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
