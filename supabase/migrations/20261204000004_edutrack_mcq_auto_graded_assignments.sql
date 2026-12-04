-- =========================================================================
-- EduTrack Migration (2026-12-04)
-- MCQ Auto-Graded Assignments
--
-- Features & Security Guarantees:
-- 1. Adds nullable `mcq_questions JSONB` to `public.assignments` plus
--    `mcq_answers JSONB` and `is_auto_graded BOOLEAN` to
--    `public.assignment_submissions`. Standard written/PDF assignments and
--    Online Timed Exams remain 100% unchanged and backward compatible.
-- 2. Server-side validation helper `public.validate_mcq_questions_jsonb`
--    checks 1..50 questions, non-empty prompts, 2..6 non-empty options per
--    question, valid 0-based `correct_option`, positive `points` (<= 100),
--    unique question IDs, and total points < 1000.
-- 3. `get_student_assignments()` strips `correct_option` from every question
--    until the student has submitted (`sub.id IS NOT NULL`), preventing
--    answer-key leaks before submission while enabling instant post-submit
--    review afterward.
-- 4. `submit_student_assignment()` grades MCQ submissions atomically on the
--    server inside the same transaction, writes `public.grades` with
--    `grade_type = 'assignment'` and scoped GUC
--    `edutrack.assignment_auto_grade_write = '1'`, and locks already-submitted
--    MCQ assignments against resubmission (`MCQ_ALREADY_SUBMITTED`).
-- 5. `validate_grade_record()` authorizes student-triggered assignment
--    auto-grades strictly when `edutrack.assignment_auto_grade_write = '1'`
--    and the linked `assignment_submissions` + `assignments` rows match.
-- =========================================================================

ALTER TABLE public.assignments
  ADD COLUMN IF NOT EXISTS mcq_questions JSONB DEFAULT NULL;

ALTER TABLE public.assignment_submissions
  ADD COLUMN IF NOT EXISTS mcq_answers JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS is_auto_graded BOOLEAN NOT NULL DEFAULT FALSE;

-- 1. Server-side MCQ payload normalizer & validator
CREATE OR REPLACE FUNCTION public.validate_mcq_questions_jsonb(p_questions JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_count INTEGER;
  v_idx INTEGER := 0;
  v_elem JSONB;
  v_qid TEXT;
  v_prompt TEXT;
  v_opts JSONB;
  v_opt_len INTEGER;
  v_opt_idx INTEGER;
  v_opt_val TEXT;
  v_clean_opts JSONB;
  v_correct_raw TEXT;
  v_correct INTEGER;
  v_points_raw TEXT;
  v_points NUMERIC(8,2);
  v_total_points NUMERIC(10,2) := 0;
  v_seen_ids TEXT[] := ARRAY[]::TEXT[];
  v_result JSONB := '[]'::jsonb;
BEGIN
  IF p_questions IS NULL THEN
    RETURN NULL;
  END IF;

  IF jsonb_typeof(p_questions) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: MCQ questions must be a JSON array.'
      USING ERRCODE = '22023';
  END IF;

  v_count := jsonb_array_length(p_questions);
  IF v_count < 1 OR v_count > 50 THEN
    RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: MCQ assignments must contain between 1 and 50 questions.'
      USING ERRCODE = '22023';
  END IF;

  FOR v_elem IN
    SELECT elem FROM jsonb_array_elements(p_questions) AS t(elem)
  LOOP
    v_idx := v_idx + 1;
    IF jsonb_typeof(v_elem) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Each MCQ question must be an object.'
        USING ERRCODE = '22023';
    END IF;

    v_qid := NULLIF(btrim(COALESCE(v_elem->>'id', '')), '');
    IF v_qid IS NULL THEN
      v_qid := 'q' || v_idx::TEXT;
    END IF;
    IF v_qid = ANY(v_seen_ids) THEN
      RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Duplicate question identifier %.', v_qid
        USING ERRCODE = '22023';
    END IF;
    v_seen_ids := array_append(v_seen_ids, v_qid);

    v_prompt := btrim(COALESCE(v_elem->>'prompt', ''));
    IF v_prompt = '' THEN
      RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Question % prompt is required.', v_idx
        USING ERRCODE = '22023';
    END IF;

    v_opts := v_elem->'options';
    IF v_opts IS NULL OR jsonb_typeof(v_opts) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Question % options must be an array.', v_idx
        USING ERRCODE = '22023';
    END IF;

    v_opt_len := jsonb_array_length(v_opts);
    IF v_opt_len < 2 OR v_opt_len > 6 THEN
      RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Question % must have between 2 and 6 choices.', v_idx
        USING ERRCODE = '22023';
    END IF;

    v_clean_opts := '[]'::jsonb;
    FOR v_opt_idx IN 0 .. (v_opt_len - 1) LOOP
      IF jsonb_typeof(v_opts->v_opt_idx) IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Question % choice % must be text.', v_idx, v_opt_idx + 1
          USING ERRCODE = '22023';
      END IF;
      v_opt_val := btrim(COALESCE(v_opts->>v_opt_idx, ''));
      IF v_opt_val = '' THEN
        RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Question % choice % cannot be empty.', v_idx, v_opt_idx + 1
          USING ERRCODE = '22023';
      END IF;
      v_clean_opts := v_clean_opts || jsonb_build_array(v_opt_val);
    END LOOP;

    v_correct_raw := v_elem->>'correct_option';
    IF v_correct_raw IS NULL OR v_correct_raw !~ '^\d+$' THEN
      RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Question % must specify a valid correct option index.', v_idx
        USING ERRCODE = '22023';
    END IF;
    v_correct := v_correct_raw::INTEGER;
    IF v_correct < 0 OR v_correct >= v_opt_len THEN
      RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Question % correct option index % is out of bounds.', v_idx, v_correct
        USING ERRCODE = '22023';
    END IF;

    v_points_raw := NULLIF(btrim(COALESCE(v_elem->>'points', '')), '');
    IF v_points_raw IS NULL THEN
      v_points := 1;
    ELSIF v_points_raw !~ '^\d+(\.\d{1,2})?$' THEN
      RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Question % points must be a positive number.', v_idx
        USING ERRCODE = '22023';
    ELSE
      v_points := v_points_raw::NUMERIC(8,2);
    END IF;

    IF v_points <= 0 OR v_points > 100 THEN
      RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Question % points must be between 0.01 and 100.', v_idx
        USING ERRCODE = '22023';
    END IF;

    v_total_points := v_total_points + v_points;

    v_result := v_result || jsonb_build_array(
      jsonb_build_object(
        'id', v_qid,
        'prompt', v_prompt,
        'options', v_clean_opts,
        'correct_option', v_correct,
        'points', v_points
      )
    );
  END LOOP;

  IF ROUND(v_total_points, 2) <= 0 OR ROUND(v_total_points, 2) >= 1000 THEN
    RAISE EXCEPTION 'MCQ_QUESTIONS_INVALID: Total MCQ assignment points must be > 0 and < 1000.'
      USING ERRCODE = '22023';
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_mcq_questions_jsonb(JSONB) FROM PUBLIC, anon, authenticated;

-- 2. Extend validate_grade_record() trigger to allow verified MCQ assignment auto-grades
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
  v_is_assignment_auto_grade BOOLEAN := FALSE;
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
    ELSIF (
      TG_OP = 'INSERT'
      AND NEW.assignment_submission_id IS NOT NULL
      AND current_setting('edutrack.assignment_auto_grade_write', true) = '1'
    ) THEN
      IF EXISTS (
        SELECT 1
        FROM public.assignment_submissions sub
        JOIN public.assignments a ON a.id = sub.assignment_id
        WHERE sub.id = NEW.assignment_submission_id
          AND sub.is_auto_graded = TRUE
          AND sub.student_id = NEW.student_id
          AND a.group_id = NEW.group_id
          AND a.teacher_id = NEW.teacher_id
          AND a.mcq_questions IS NOT NULL
          AND NEW.grade_type = 'assignment'
      ) THEN
        v_is_assignment_auto_grade := TRUE;
      END IF;
    END IF;

    IF NOT v_is_scoped_teacher AND NOT v_is_exam_auto_grade AND NOT v_is_assignment_auto_grade THEN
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

REVOKE ALL ON FUNCTION public.validate_grade_record() FROM PUBLIC, anon, authenticated;

-- 3. Update create_teacher_assignment (drop 8-arg signature, recreate 9-arg with p_mcq_questions)
DROP FUNCTION IF EXISTS public.create_teacher_assignment(UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, INTEGER, TEXT);

CREATE OR REPLACE FUNCTION public.create_teacher_assignment(
  p_group_id UUID,
  p_title TEXT,
  p_instructions TEXT,
  p_due_at TIMESTAMPTZ,
  p_attachment_path TEXT DEFAULT NULL,
  p_attachment_name TEXT DEFAULT NULL,
  p_attachment_size INTEGER DEFAULT NULL,
  p_attachment_mime_type TEXT DEFAULT NULL,
  p_mcq_questions JSONB DEFAULT NULL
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
  v_clean_title TEXT;
  v_clean_instructions TEXT;
  v_normalized_mcq JSONB;
  v_has_attachment BOOLEAN;
  v_clean_path TEXT;
  v_clean_name TEXT;
  v_clean_mime TEXT;
  v_obj RECORD;
  v_inserted RECORD;
  v_att RECORD;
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

  IF NOT FOUND OR v_profile_role IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Verified teacher profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name INTO v_teacher
  FROM public.teachers
  WHERE user_id = v_uid
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Your account is not linked to a teacher profile.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group is required.';
  END IF;

  SELECT id, name, teacher_id INTO v_group
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher.id THEN
    RAISE EXCEPTION 'Access denied: This group is not assigned to your teacher account.' USING ERRCODE = '42501';
  END IF;

  v_clean_title := btrim(COALESCE(p_title, ''));
  IF v_clean_title = '' THEN
    RAISE EXCEPTION 'Assignment title is required.';
  END IF;

  v_normalized_mcq := public.validate_mcq_questions_jsonb(p_mcq_questions);

  v_clean_instructions := btrim(COALESCE(p_instructions, ''));
  IF v_clean_instructions = '' THEN
    IF v_normalized_mcq IS NOT NULL THEN
      v_clean_instructions := 'Answer all multiple-choice questions below.';
    ELSE
      RAISE EXCEPTION 'Assignment instructions are required.';
    END IF;
  END IF;

  IF p_due_at IS NULL OR p_due_at <= NOW() THEN
    RAISE EXCEPTION 'Due date and time must be in the future.';
  END IF;

  v_has_attachment := (
    p_attachment_path IS NOT NULL
    OR p_attachment_name IS NOT NULL
    OR p_attachment_size IS NOT NULL
    OR p_attachment_mime_type IS NOT NULL
  );

  IF v_has_attachment THEN
    v_clean_path := btrim(COALESCE(p_attachment_path, ''));
    v_clean_name := btrim(COALESCE(p_attachment_name, ''));
    v_clean_mime := lower(btrim(COALESCE(p_attachment_mime_type, '')));

    IF v_clean_path = '' OR v_clean_name = '' THEN
      RAISE EXCEPTION 'Attachment path and file name are required.';
    END IF;

    IF v_clean_path LIKE '%..%' OR v_clean_path NOT LIKE (v_group.id::text || '/%') OR lower(v_clean_path) NOT LIKE '%.pdf' THEN
      RAISE EXCEPTION 'Invalid attachment storage path.';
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
      WHERE bucket_id = 'assignment-attachments'
        AND name = v_clean_path
        AND (owner IS NULL OR owner = v_uid);

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Uploaded PDF attachment was not found in private storage.';
      END IF;

      IF COALESCE(v_obj.metadata->>'mimetype', '') IS DISTINCT FROM 'application/pdf' THEN
        RAISE EXCEPTION 'Only PDF attachments are allowed.';
      END IF;

      IF COALESCE((v_obj.metadata->>'size')::bigint, 0) <= 0 OR COALESCE((v_obj.metadata->>'size')::bigint, 0) > 5242880 THEN
        RAISE EXCEPTION 'Attachment size must be between 1 byte and 5 MB.';
      END IF;
    END IF;
  END IF;

  INSERT INTO public.assignments (
    group_id,
    teacher_id,
    title,
    instructions,
    due_at,
    mcq_questions
  )
  VALUES (
    v_group.id,
    v_teacher.id,
    v_clean_title,
    v_clean_instructions,
    p_due_at,
    v_normalized_mcq
  )
  RETURNING id, group_id, teacher_id, title, instructions, due_at, created_at, assignment_version, mcq_questions
  INTO v_inserted;

  IF v_has_attachment THEN
    INSERT INTO public.assignment_attachments (
      assignment_id,
      bucket_id,
      object_path,
      file_name,
      mime_type,
      size_bytes,
      uploaded_by
    )
    VALUES (
      v_inserted.id,
      'assignment-attachments',
      v_clean_path,
      v_clean_name,
      'application/pdf',
      p_attachment_size,
      v_uid
    )
    RETURNING id, file_name, mime_type, size_bytes
    INTO v_att;

    v_attachment_json := jsonb_build_object(
      'id', v_att.id,
      'file_name', v_att.file_name,
      'mime_type', v_att.mime_type,
      'size_bytes', v_att.size_bytes
    );
  END IF;

  RETURN jsonb_build_object(
    'assignment',
    jsonb_build_object(
      'id', v_inserted.id,
      'group_id', v_inserted.group_id,
      'group_name', v_group.name,
      'teacher_id', v_inserted.teacher_id,
      'teacher_name', v_teacher.full_name,
      'title', v_inserted.title,
      'instructions', v_inserted.instructions,
      'due_at', v_inserted.due_at,
      'created_at', v_inserted.created_at,
      'assignment_version', v_inserted.assignment_version,
      'mcq_questions', v_inserted.mcq_questions,
      'attachment', v_attachment_json
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_teacher_assignment(UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, INTEGER, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_teacher_assignment(UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, INTEGER, TEXT, JSONB) TO authenticated;

-- 4. Update get_teacher_assignments(UUID) to return mcq_questions
CREATE OR REPLACE FUNCTION public.get_teacher_assignments(p_group_id UUID)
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
  v_assignments JSONB;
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

  SELECT id INTO v_teacher_id
  FROM public.teachers
  WHERE user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Your account is not linked to a teacher profile.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group is required.';
  END IF;

  SELECT id, name, teacher_id INTO v_group
  FROM public.groups
  WHERE id = p_group_id;

  IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: This group is not assigned to your teacher account.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'group_id', a.group_id,
        'group_name', v_group.name,
        'teacher_id', a.teacher_id,
        'teacher_name', COALESCE(t.full_name, 'Teacher'),
        'title', a.title,
        'instructions', a.instructions,
        'due_at', a.due_at,
        'created_at', a.created_at,
        'assignment_version', a.assignment_version,
        'mcq_questions', a.mcq_questions,
        'attachment', CASE
          WHEN att.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', att.id,
            'file_name', att.file_name,
            'mime_type', att.mime_type,
            'size_bytes', att.size_bytes
          )
        END
      )
      ORDER BY a.due_at ASC, a.created_at DESC, a.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_assignments
  FROM public.assignments a
  LEFT JOIN public.teachers t ON t.id = a.teacher_id
  LEFT JOIN public.assignment_attachments att ON att.assignment_id = a.id
  WHERE a.group_id = p_group_id;

  RETURN jsonb_build_object('assignments', v_assignments);
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_assignments(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_assignments(UUID) TO authenticated;

-- 5. Update update_teacher_assignment (drop 5-arg signature, recreate 6-arg with p_mcq_questions)
DROP FUNCTION IF EXISTS public.update_teacher_assignment(UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER);

CREATE OR REPLACE FUNCTION public.update_teacher_assignment(
  p_assignment_id UUID,
  p_title TEXT,
  p_instructions TEXT,
  p_due_at TIMESTAMPTZ,
  p_expected_version INTEGER DEFAULT NULL,
  p_mcq_questions JSONB DEFAULT NULL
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
  v_assignment RECORD;
  v_group RECORD;
  v_clean_title TEXT;
  v_clean_instructions TEXT;
  v_next_mcq JSONB;
  v_att RECORD;
  v_attachment_json JSONB := NULL;
  v_updated RECORD;
BEGIN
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
    RAISE EXCEPTION 'Access denied: Your account is not linked to a teacher profile.' USING ERRCODE = '42501';
  END IF;

  IF p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'Assignment is required.';
  END IF;

  SELECT id, group_id, teacher_id, title, instructions, due_at, created_at, assignment_version, mcq_questions
  INTO v_assignment
  FROM public.assignments
  WHERE id = p_assignment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: This group is not assigned to your teacher account.' USING ERRCODE = '42501';
  END IF;

  SELECT id, name, teacher_id INTO v_group
  FROM public.groups
  WHERE id = v_assignment.group_id
  FOR SHARE;

  IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher.id THEN
    RAISE EXCEPTION 'Access denied: This group is not assigned to your teacher account.' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.assignment_submissions sub
    WHERE sub.assignment_id = v_assignment.id
  ) THEN
    IF p_mcq_questions IS NOT NULL AND p_mcq_questions IS DISTINCT FROM v_assignment.mcq_questions THEN
      RAISE EXCEPTION 'MCQ_LOCKED_AFTER_SUBMISSION: Cannot modify MCQ questions after students have already submitted.'
        USING ERRCODE = 'P0001';
    END IF;
    RAISE EXCEPTION 'Cannot edit assignment: at least one student has already submitted.';
  END IF;

  IF NOW() >= v_assignment.due_at THEN
    RAISE EXCEPTION 'Cannot edit assignment: the original due date has already passed.';
  END IF;

  v_clean_title := btrim(COALESCE(p_title, ''));
  IF v_clean_title = '' THEN
    RAISE EXCEPTION 'Assignment title is required.';
  END IF;

  IF p_mcq_questions IS NOT NULL THEN
    v_next_mcq := public.validate_mcq_questions_jsonb(p_mcq_questions);
  ELSE
    v_next_mcq := v_assignment.mcq_questions;
  END IF;

  v_clean_instructions := btrim(COALESCE(p_instructions, ''));
  IF v_clean_instructions = '' THEN
    IF v_next_mcq IS NOT NULL THEN
      v_clean_instructions := 'Answer all multiple-choice questions below.';
    ELSE
      RAISE EXCEPTION 'Assignment instructions are required.';
    END IF;
  END IF;

  IF p_due_at IS NULL OR p_due_at <= NOW() THEN
    RAISE EXCEPTION 'Due date and time must be in the future.';
  END IF;

  SELECT id, file_name, mime_type, size_bytes
  INTO v_att
  FROM public.assignment_attachments
  WHERE assignment_id = v_assignment.id;

  IF FOUND THEN
    v_attachment_json := jsonb_build_object(
      'id', v_att.id,
      'file_name', v_att.file_name,
      'mime_type', v_att.mime_type,
      'size_bytes', v_att.size_bytes
    );
  END IF;

  IF p_expected_version IS NULL OR v_assignment.assignment_version IS DISTINCT FROM p_expected_version THEN
    RETURN jsonb_build_object(
      'saved', FALSE,
      'conflict', TRUE,
      'assignment', jsonb_build_object(
        'id', v_assignment.id,
        'group_id', v_assignment.group_id,
        'group_name', v_group.name,
        'teacher_id', v_assignment.teacher_id,
        'teacher_name', v_teacher.full_name,
        'title', v_assignment.title,
        'instructions', v_assignment.instructions,
        'due_at', v_assignment.due_at,
        'created_at', v_assignment.created_at,
        'assignment_version', v_assignment.assignment_version,
        'mcq_questions', v_assignment.mcq_questions,
        'attachment', v_attachment_json
      )
    );
  END IF;

  UPDATE public.assignments
  SET title = v_clean_title,
      instructions = v_clean_instructions,
      due_at = p_due_at,
      mcq_questions = v_next_mcq,
      assignment_version = v_assignment.assignment_version + 1,
      updated_at = NOW()
  WHERE id = v_assignment.id
  RETURNING id, group_id, teacher_id, title, instructions, due_at, created_at, assignment_version, mcq_questions
  INTO v_updated;

  RETURN jsonb_build_object(
    'saved', TRUE,
    'conflict', FALSE,
    'assignment', jsonb_build_object(
      'id', v_updated.id,
      'group_id', v_updated.group_id,
      'group_name', v_group.name,
      'teacher_id', v_updated.teacher_id,
      'teacher_name', v_teacher.full_name,
      'title', v_updated.title,
      'instructions', v_updated.instructions,
      'due_at', v_updated.due_at,
      'created_at', v_updated.created_at,
      'assignment_version', v_updated.assignment_version,
      'mcq_questions', v_updated.mcq_questions,
      'attachment', v_attachment_json
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_teacher_assignment(UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_teacher_assignment(UUID, TEXT, TEXT, TIMESTAMPTZ, INTEGER, JSONB) TO authenticated;

-- 6. Update get_student_assignments(): hide correct_option before submission, expose after submission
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
        'mcq_questions', CASE
          WHEN a.mcq_questions IS NULL THEN NULL
          WHEN sub.id IS NOT NULL THEN a.mcq_questions
          ELSE (
            SELECT jsonb_agg(q - 'correct_option' ORDER BY ord)
            FROM jsonb_array_elements(a.mcq_questions) WITH ORDINALITY AS t(q, ord)
          )
        END,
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
            'mcq_answers', sub.mcq_answers,
            'is_auto_graded', sub.is_auto_graded,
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

-- 7. Update submit_student_assignment (drop 7-arg signature, recreate 8-arg with p_mcq_answers + instant auto-grading)
DROP FUNCTION IF EXISTS public.submit_student_assignment(UUID, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER);

CREATE OR REPLACE FUNCTION public.submit_student_assignment(
  p_assignment_id UUID,
  p_answer_text TEXT DEFAULT NULL,
  p_attachment_path TEXT DEFAULT NULL,
  p_attachment_name TEXT DEFAULT NULL,
  p_attachment_size INTEGER DEFAULT NULL,
  p_attachment_mime_type TEXT DEFAULT NULL,
  p_expected_assignment_version INTEGER DEFAULT NULL,
  p_mcq_answers JSONB DEFAULT NULL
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
  -- MCQ auto-grading variables
  v_q JSONB;
  v_qid TEXT;
  v_opts_len INTEGER;
  v_correct INTEGER;
  v_selected_raw TEXT;
  v_selected INTEGER;
  v_pts NUMERIC(8,2);
  v_score NUMERIC(10,2) := 0;
  v_max_score NUMERIC(10,2) := 0;
  v_correct_count INTEGER := 0;
  v_total_count INTEGER := 0;
  v_normalized_answers JSONB := '{}'::jsonb;
  v_grade_row RECORD;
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

  SELECT id, group_id, teacher_id, title, instructions, due_at, assignment_version, mcq_questions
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

  SELECT id
  INTO v_existing_sub_id
  FROM public.assignment_submissions
  WHERE assignment_id = v_assignment.id
    AND student_id = v_student.id
  FOR UPDATE;

  -- Branch A: MCQ Auto-Graded Assignment
  IF v_assignment.mcq_questions IS NOT NULL THEN
    IF v_existing_sub_id IS NOT NULL THEN
      RAISE EXCEPTION 'MCQ_ALREADY_SUBMITTED: This MCQ assignment has already been submitted and auto-graded.'
        USING ERRCODE = 'P0001';
    END IF;

    IF p_mcq_answers IS NULL OR jsonb_typeof(p_mcq_answers) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'MCQ_ANSWERS_INCOMPLETE: Please select a valid option for every MCQ question before submitting.'
        USING ERRCODE = '22023';
    END IF;

    FOR v_q IN
      SELECT elem FROM jsonb_array_elements(v_assignment.mcq_questions) AS t(elem)
    LOOP
      v_total_count := v_total_count + 1;
      v_qid := v_q->>'id';
      v_opts_len := jsonb_array_length(v_q->'options');
      v_correct := (v_q->>'correct_option')::INTEGER;
      v_pts := (v_q->>'points')::NUMERIC(8,2);

      IF NOT (p_mcq_answers ? v_qid) THEN
        RAISE EXCEPTION 'MCQ_ANSWERS_INCOMPLETE: Please select a valid option for every MCQ question before submitting.'
          USING ERRCODE = '22023';
      END IF;

      v_selected_raw := p_mcq_answers->>v_qid;
      IF v_selected_raw IS NULL OR v_selected_raw !~ '^\d+$' THEN
        RAISE EXCEPTION 'MCQ_ANSWERS_INCOMPLETE: Please select a valid option for every MCQ question before submitting.'
          USING ERRCODE = '22023';
      END IF;

      v_selected := v_selected_raw::INTEGER;
      IF v_selected < 0 OR v_selected >= v_opts_len THEN
        RAISE EXCEPTION 'MCQ_ANSWERS_INCOMPLETE: Selected option index out of range for question %.', v_qid
          USING ERRCODE = '22023';
      END IF;

      v_max_score := v_max_score + v_pts;
      IF v_selected = v_correct THEN
        v_score := v_score + v_pts;
        v_correct_count := v_correct_count + 1;
      END IF;

      v_normalized_answers := v_normalized_answers || jsonb_build_object(v_qid, v_selected);
    END LOOP;

    v_clean_answer := format('MCQ auto-graded: %s/%s correct', v_correct_count, v_total_count);

    INSERT INTO public.assignment_submissions (
      assignment_id,
      student_id,
      answer_text,
      mcq_answers,
      is_auto_graded,
      submitted_at,
      updated_at
    )
    VALUES (
      v_assignment.id,
      v_student.id,
      v_clean_answer,
      v_normalized_answers,
      TRUE,
      NOW(),
      NOW()
    )
    RETURNING id, assignment_id, student_id, answer_text, mcq_answers, is_auto_graded, submitted_at, updated_at
    INTO v_saved;

    PERFORM set_config('edutrack.assignment_auto_grade_write', '1', true);

    INSERT INTO public.grades (
      student_id,
      group_id,
      teacher_id,
      assessment_title,
      grade_type,
      score,
      max_score,
      assessment_date,
      assignment_submission_id,
      grade_version
    )
    VALUES (
      v_student.id,
      v_assignment.group_id,
      v_assignment.teacher_id,
      v_assignment.title,
      'assignment'::public.grade_category,
      ROUND(v_score, 2),
      ROUND(v_max_score, 2),
      (NOW() AT TIME ZONE 'Africa/Cairo')::DATE,
      v_saved.id,
      1
    )
    RETURNING id, score, max_score, assessment_date, updated_at, grade_version
    INTO v_grade_row;

    RETURN jsonb_build_object(
      'saved', TRUE,
      'conflict', FALSE,
      'submission', jsonb_build_object(
        'id', v_saved.id,
        'assignment_id', v_saved.assignment_id,
        'answer_text', v_saved.answer_text,
        'submitted_at', v_saved.submitted_at,
        'updated_at', v_saved.updated_at,
        'mcq_answers', v_saved.mcq_answers,
        'is_auto_graded', TRUE,
        'attachment', NULL
      ),
      'grade', jsonb_build_object(
        'id', v_grade_row.id,
        'score', v_grade_row.score,
        'max_score', v_grade_row.max_score,
        'assessment_date', v_grade_row.assessment_date,
        'updated_at', v_grade_row.updated_at,
        'grade_version', v_grade_row.grade_version
      ),
      'mcq_questions', v_assignment.mcq_questions,
      'previous_object_path', NULL
    );
  END IF;

  -- Branch B: Standard Written / PDF Assignment (100% preserved)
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
      'mcq_answers', NULL,
      'is_auto_graded', FALSE,
      'attachment', v_attachment_json
    ),
    'previous_object_path', v_previous_path
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_assignment(UUID, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_assignment(UUID, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER, JSONB) TO authenticated;

-- 8. Update get_teacher_assignment_submissions(UUID) to return mcq_questions, mcq_answers & is_auto_graded
CREATE OR REPLACE FUNCTION public.get_teacher_assignment_submissions(p_assignment_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_profile_role public.user_role;
  v_teacher_id UUID;
  v_assignment RECORD;
  v_submissions JSONB;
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

  SELECT id INTO v_teacher_id
  FROM public.teachers
  WHERE user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Your account is not linked to a teacher profile.' USING ERRCODE = '42501';
  END IF;

  IF p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'Assignment is required.';
  END IF;

  SELECT
    a.id,
    a.title,
    a.group_id,
    a.due_at,
    a.mcq_questions,
    g.name AS group_name,
    g.teacher_id AS group_teacher_id
  INTO v_assignment
  FROM public.assignments a
  JOIN public.groups g ON g.id = a.group_id
  WHERE a.id = p_assignment_id;

  IF NOT FOUND OR v_assignment.group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: This group is not assigned to your teacher account.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'assignment_id', sub.assignment_id,
        'student_id', s.id,
        'student_name', s.full_name,
        'student_code', s.student_code,
        'answer_text', sub.answer_text,
        'submitted_at', sub.submitted_at,
        'updated_at', sub.updated_at,
        'mcq_answers', sub.mcq_answers,
        'is_auto_graded', sub.is_auto_graded,
        'attachment', CASE
          WHEN sub_att.id IS NULL THEN NULL
          ELSE jsonb_build_object(
            'id', sub_att.id,
            'file_name', sub_att.file_name,
            'mime_type', sub_att.mime_type,
            'size_bytes', sub_att.size_bytes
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
      ORDER BY sub.updated_at DESC, s.full_name ASC, sub.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_submissions
  FROM public.assignment_submissions sub
  JOIN public.students s ON s.id = sub.student_id
  LEFT JOIN public.assignment_submission_attachments sub_att ON sub_att.submission_id = sub.id
  LEFT JOIN public.grades gr ON gr.assignment_submission_id = sub.id
  WHERE sub.assignment_id = v_assignment.id;

  RETURN jsonb_build_object(
    'assignment',
    jsonb_build_object(
      'id', v_assignment.id,
      'title', v_assignment.title,
      'group_id', v_assignment.group_id,
      'group_name', v_assignment.group_name,
      'due_at', v_assignment.due_at,
      'can_grade', (NOW() >= v_assignment.due_at),
      'mcq_questions', v_assignment.mcq_questions
    ),
    'submissions', v_submissions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_assignment_submissions(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_assignment_submissions(UUID) TO authenticated;
