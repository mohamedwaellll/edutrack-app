-- =========================================================================
-- EduTrack Migration (2026-11-30)
-- Enforce strict Fail-Closed Same Grade Level AND Same Catalog Subject
-- on Student Permanent Transfers and Temporary Makeup Requests at:
--   1. Candidate group discovery (`get_student_available_transfer_groups`)
--   2. Student submission (`submit_student_group_request`)
--   3. Admin approval (`admin_review_group_request`)
-- =========================================================================

-- 1. CANONICAL SUBJECT KEY NORMALIZER (ENGLISH / ARABIC CATALOG + ALIASES)
CREATE OR REPLACE FUNCTION public.normalize_subject_key(p_subject TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_clean TEXT;
BEGIN
  v_clean := regexp_replace(lower(btrim(COALESCE(p_subject, ''))), '\s+', ' ', 'g');
  IF v_clean = '' THEN
    RETURN NULL;
  END IF;

  CASE v_clean
    WHEN 'physics', 'الفيزياء', 'فيزياء' THEN RETURN 'physics';
    WHEN 'chemistry', 'الكيمياء', 'كيمياء' THEN RETURN 'chemistry';
    WHEN 'biology', 'الأحياء', 'الاحياء', 'أحياء', 'احياء' THEN RETURN 'biology';
    WHEN 'mathematics', 'math', 'maths', 'الرياضيات', 'رياضيات', 'رياضة', 'رياضه' THEN RETURN 'mathematics';
    WHEN 'science', 'العلوم', 'علوم' THEN RETURN 'science';
    WHEN 'arabic', 'arabic language', 'اللغة العربية', 'اللغه العربيه', 'عربي', 'عربى' THEN RETURN 'arabic';
    WHEN 'english', 'english language', 'اللغة الإنجليزية', 'اللغة الانجليزية', 'إنجليزي', 'انجليزي' THEN RETURN 'english';
    WHEN 'french', 'french language', 'اللغة الفرنسية', 'اللغة الفرنسيه', 'فرنساوي', 'فرنسي' THEN RETURN 'french';
    WHEN 'german', 'german language', 'اللغة الألمانية', 'اللغة الالمانية', 'ألماني', 'الماني' THEN RETURN 'german';
    WHEN 'computer science', 'cs', 'ict', 'الحاسب الآلي', 'الحاسب الالي', 'حاسب آلي', 'كمبيوتر' THEN RETURN 'computer science';
    WHEN 'history', 'التاريخ', 'تاريخ' THEN RETURN 'history';
    WHEN 'geography', 'الجغرافيا', 'جغرافيا' THEN RETURN 'geography';
    WHEN 'philosophy', 'philosophy & logic', 'الفلسفة والمنطق', 'الفلسفة', 'فلسفة' THEN RETURN 'philosophy';
    WHEN 'social studies', 'الدراسات الاجتماعية', 'دراسات اجتماعية', 'دراسات' THEN RETURN 'social studies';
    WHEN 'general', 'عام' THEN RETURN 'general';
    ELSE RETURN NULL;
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_subject_key(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.normalize_subject_key(TEXT) TO authenticated;

-- 2. FAIL-CLOSED SAME-GRADE + SAME-SUBJECT GROUP DISCOVERY FOR STUDENT REQUESTS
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

  -- Fail-closed: an unrecognized/blank student grade exposes zero transfer options
  v_stu_num := public.normalize_grade_level_number(v_student.grade_level);
  IF v_stu_num IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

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
  WHERE COALESCE(g.is_archived, FALSE) = FALSE
    AND public.normalize_grade_level_number(g.grade_level) = v_stu_num
    AND (
      public.is_student_enrolled_in_group(v_student.id, g.id)
      OR (
        public.normalize_subject_key(g.subject) IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.groups eg
          WHERE public.is_student_enrolled_in_group(v_student.id, eg.id)
            AND COALESCE(eg.is_archived, FALSE) = FALSE
            AND public.normalize_grade_level_number(eg.grade_level) = v_stu_num
            AND public.normalize_subject_key(eg.subject) = public.normalize_subject_key(g.subject)
        )
      )
    );

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_available_transfer_groups() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_available_transfer_groups() TO authenticated;

-- 3. FAIL-CLOSED GRADE & SUBJECT ENFORCEMENT AT REQUEST SUBMISSION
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

-- 4. RE-VERIFY FAIL-CLOSED GRADE & SUBJECT ON ADMIN APPROVAL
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
  v_from_group RECORD;
  v_from_group_id UUID;
  v_from_group_name TEXT;
  v_stu_num INT;
  v_from_num INT;
  v_to_num INT;
  v_from_subj TEXT;
  v_to_subj TEXT;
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

  SELECT id, user_id, full_name, grade_level, group_id INTO v_student
  FROM public.students
  WHERE id = v_req.student_id
  FOR UPDATE;

  SELECT id, name, grade_level, subject, COALESCE(is_archived, FALSE) AS is_archived
  INTO v_to_group
  FROM public.groups
  WHERE id = v_req.to_group_id
  FOR UPDATE;

  v_from_group_id := COALESCE(v_req.from_group_id, v_student.group_id);
  IF v_from_group_id IS NOT NULL THEN
    SELECT id, name, grade_level, subject, COALESCE(is_archived, FALSE) AS is_archived
    INTO v_from_group
    FROM public.groups
    WHERE id = v_from_group_id
    FOR UPDATE;
    v_from_group_name := v_from_group.name;
  END IF;

  IF v_decision = 'approved' THEN
    IF v_to_group.id IS NULL THEN
      RAISE EXCEPTION 'Target group not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_to_group.is_archived THEN
      RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot approve request because target group "%" is archived.', v_to_group.name
        USING ERRCODE = '22023';
    END IF;
    IF v_from_group.id IS NULL THEN
      RAISE EXCEPTION 'Source group not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_from_group.is_archived THEN
      RAISE EXCEPTION 'GROUP_ARCHIVED: Cannot approve request because source group "%" is archived.', v_from_group.name
        USING ERRCODE = '22023';
    END IF;
    IF NOT public.is_student_enrolled_in_group(v_student.id, v_from_group.id) THEN
      RAISE EXCEPTION 'STALE_ENROLLMENT: Student is no longer enrolled in source group "%".', v_from_group.name
        USING ERRCODE = '22023';
    END IF;

    v_stu_num := public.normalize_grade_level_number(v_student.grade_level);
    v_from_num := public.normalize_grade_level_number(v_from_group.grade_level);
    v_to_num := public.normalize_grade_level_number(v_to_group.grade_level);
    IF v_stu_num IS NULL OR v_from_num IS NULL OR v_to_num IS NULL
       OR v_stu_num <> v_from_num OR v_stu_num <> v_to_num THEN
      RAISE EXCEPTION 'GRADE_LEVEL_MISMATCH: Cannot approve request because grade levels do not match (% vs % vs %).',
        COALESCE(v_student.grade_level, 'unknown'),
        COALESCE(v_from_group.grade_level, 'unknown'),
        COALESCE(v_to_group.grade_level, 'unknown')
        USING ERRCODE = '22023';
    END IF;

    v_from_subj := public.normalize_subject_key(v_from_group.subject);
    v_to_subj := public.normalize_subject_key(v_to_group.subject);
    IF v_from_subj IS NULL OR v_to_subj IS NULL OR v_from_subj <> v_to_subj THEN
      RAISE EXCEPTION 'SUBJECT_MISMATCH: Cannot approve request across different subjects (% vs %).',
        COALESCE(v_from_group.subject, 'unknown'),
        COALESCE(v_to_group.subject, 'unknown')
        USING ERRCODE = '22023';
    END IF;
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
