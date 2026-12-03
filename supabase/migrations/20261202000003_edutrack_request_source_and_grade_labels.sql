-- Keep academic grade labels consistent across discovery, membership and request review.
CREATE OR REPLACE FUNCTION public.normalize_grade_level_number(p_grade TEXT)
RETURNS INT LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE lower(regexp_replace(btrim(translate(p_grade, '٠١٢٣٤٥٦٧٨٩', '0123456789')), '\s+', ' ', 'g'))
    WHEN 'primary 1' THEN 1
    WHEN 'grade 1' THEN 1
    WHEN 'الصف الأول الابتدائي' THEN 1
    WHEN 'الاول الابتدائي' THEN 1
    WHEN 'أولى ابتدائي' THEN 1
    WHEN '1' THEN 1
    WHEN 'primary 1 (grade 1)' THEN 1
    WHEN 'primary 2' THEN 2
    WHEN 'grade 2' THEN 2
    WHEN 'الصف الثاني الابتدائي' THEN 2
    WHEN 'الثاني الابتدائي' THEN 2
    WHEN 'تانية ابتدائي' THEN 2
    WHEN '2' THEN 2
    WHEN 'primary 2 (grade 2)' THEN 2
    WHEN 'primary 3' THEN 3
    WHEN 'grade 3' THEN 3
    WHEN 'الصف الثالث الابتدائي' THEN 3
    WHEN 'الثالث الابتدائي' THEN 3
    WHEN 'تالتة ابتدائي' THEN 3
    WHEN '3' THEN 3
    WHEN 'primary 3 (grade 3)' THEN 3
    WHEN 'primary 4' THEN 4
    WHEN 'grade 4' THEN 4
    WHEN 'الصف الرابع الابتدائي' THEN 4
    WHEN 'الرابع الابتدائي' THEN 4
    WHEN 'رابعة ابتدائي' THEN 4
    WHEN '4' THEN 4
    WHEN 'primary 4 (grade 4)' THEN 4
    WHEN 'primary 5' THEN 5
    WHEN 'grade 5' THEN 5
    WHEN 'الصف الخامس الابتدائي' THEN 5
    WHEN 'الخامس الابتدائي' THEN 5
    WHEN 'خامسة ابتدائي' THEN 5
    WHEN '5' THEN 5
    WHEN 'primary 5 (grade 5)' THEN 5
    WHEN 'primary 6' THEN 6
    WHEN 'grade 6' THEN 6
    WHEN 'الصف السادس الابتدائي' THEN 6
    WHEN 'السادس الابتدائي' THEN 6
    WHEN 'سادسة ابتدائي' THEN 6
    WHEN '6' THEN 6
    WHEN 'primary 6 (grade 6)' THEN 6
    WHEN 'preparatory 1' THEN 7
    WHEN 'prep 1' THEN 7
    WHEN 'grade 7' THEN 7
    WHEN 'الصف الأول الإعدادي' THEN 7
    WHEN 'الاول الاعدادي' THEN 7
    WHEN 'أولى إعدادي' THEN 7
    WHEN '7' THEN 7
    WHEN 'preparatory 1 (grade 7)' THEN 7
    WHEN 'preparatory 2' THEN 8
    WHEN 'prep 2' THEN 8
    WHEN 'grade 8' THEN 8
    WHEN 'الصف الثاني الإعدادي' THEN 8
    WHEN 'الثاني الاعدادي' THEN 8
    WHEN 'تانية إعدادي' THEN 8
    WHEN '8' THEN 8
    WHEN 'preparatory 2 (grade 8)' THEN 8
    WHEN 'preparatory 3' THEN 9
    WHEN 'prep 3' THEN 9
    WHEN 'grade 9' THEN 9
    WHEN 'الصف الثالث الإعدادي' THEN 9
    WHEN 'الثالث الاعدادي' THEN 9
    WHEN 'تالتة إعدادي' THEN 9
    WHEN '9' THEN 9
    WHEN 'preparatory 3 (grade 9)' THEN 9
    WHEN 'secondary 1' THEN 10
    WHEN 'sec 1' THEN 10
    WHEN 'grade 10' THEN 10
    WHEN 'الصف الأول الثانوي' THEN 10
    WHEN 'الاول الثانوي' THEN 10
    WHEN 'أولى ثانوي' THEN 10
    WHEN '10' THEN 10
    WHEN 'secondary 1 (grade 10)' THEN 10
    WHEN 'secondary 2' THEN 11
    WHEN 'sec 2' THEN 11
    WHEN 'grade 11' THEN 11
    WHEN 'الصف الثاني الثانوي' THEN 11
    WHEN 'الثاني الثانوي' THEN 11
    WHEN 'تانية ثانوي' THEN 11
    WHEN '11' THEN 11
    WHEN 'secondary 2 (grade 11)' THEN 11
    WHEN 'secondary 3' THEN 12
    WHEN 'sec 3' THEN 12
    WHEN 'grade 12' THEN 12
    WHEN 'الصف الثالث الثانوي' THEN 12
    WHEN 'الثالث الثانوي' THEN 12
    WHEN 'تالتة ثانوي' THEN 12
    WHEN '12' THEN 12
    WHEN 'secondary 3 (grade 12)' THEN 12
  END;
$$;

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

  SELECT id, user_id, full_name, grade_level, status, group_id INTO v_student
  FROM public.students
  WHERE id = v_req.student_id
  FOR UPDATE;

  v_from_group_id := v_req.from_group_id;
  IF v_decision = 'approved' AND v_from_group_id IS NULL THEN
    RAISE EXCEPTION 'STALE_ENROLLMENT: The original group for this request no longer exists.' USING ERRCODE = '22023';
  END IF;

  -- Acquire row locks on both groups in canonical ascending UUID order to avoid deadlocks
  IF v_from_group_id IS NOT NULL AND v_from_group_id <> v_req.to_group_id THEN
    IF v_from_group_id < v_req.to_group_id THEN
      PERFORM 1 FROM public.groups WHERE id = v_from_group_id FOR UPDATE;
      PERFORM 1 FROM public.groups WHERE id = v_req.to_group_id FOR UPDATE;
    ELSE
      PERFORM 1 FROM public.groups WHERE id = v_req.to_group_id FOR UPDATE;
      PERFORM 1 FROM public.groups WHERE id = v_from_group_id FOR UPDATE;
    END IF;
  ELSE
    PERFORM 1 FROM public.groups WHERE id = v_req.to_group_id FOR UPDATE;
  END IF;

  SELECT id, name, grade_level, subject, COALESCE(is_archived, FALSE) AS is_archived
  INTO v_to_group
  FROM public.groups
  WHERE id = v_req.to_group_id;

  IF v_from_group_id IS NOT NULL THEN
    SELECT id, name, grade_level, subject, COALESCE(is_archived, FALSE) AS is_archived
    INTO v_from_group
    FROM public.groups
    WHERE id = v_from_group_id;
    v_from_group_name := v_from_group.name;
  END IF;

  IF v_decision = 'approved' THEN
    IF COALESCE(v_student.status, 'active') <> 'active' THEN
      RAISE EXCEPTION 'STUDENT_NOT_ACTIVE: Cannot approve group request for a non-active student.'
        USING ERRCODE = '22023';
    END IF;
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
    IF public.is_student_enrolled_in_group(v_student.id, v_to_group.id) THEN
      RAISE EXCEPTION 'ALREADY_ENROLLED: Student is already enrolled in target group "%".', v_to_group.name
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

    IF v_from_group_id IS NOT NULL THEN
      DELETE FROM public.student_group_enrollments
      WHERE student_id = v_req.student_id
        AND group_id = v_from_group_id;
    END IF;

    INSERT INTO public.student_group_enrollments (student_id, group_id)
    VALUES (v_req.student_id, v_req.to_group_id)
    ON CONFLICT (student_id, group_id) DO NOTHING;

    IF v_student.group_id IS NULL OR v_student.group_id = v_from_group_id THEN
      v_next_primary := v_req.to_group_id;
    ELSE
      v_next_primary := v_student.group_id;
    END IF;

    UPDATE public.students
    SET group_id = v_next_primary
    WHERE id = v_req.student_id;

    PERFORM set_config('edutrack.syncing_enrollments', '0', true);

    IF v_from_group_id IS NOT NULL THEN
      PERFORM public.recalculate_group_enrolled_count(v_from_group_id);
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
