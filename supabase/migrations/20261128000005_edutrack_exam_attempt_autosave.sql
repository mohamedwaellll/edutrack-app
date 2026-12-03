-- =========================================================================
-- EduTrack Batch 7B Migration (2026-11-28)
-- Exam Auto-Save & Resume on Refresh / Disconnect:
-- 1. Adds `last_saved_at` and `draft_version` columns to `public.exam_attempts`.
-- 2. Adds `save_student_exam_draft(UUID, JSONB)` RPC for live draft persistence
--    scoped strictly to the owning active student inside the exam window.
-- 3. Updates `get_student_online_exams()`, `start_student_exam_attempt(UUID)`,
--    and `submit_student_exam_attempt(UUID, JSONB)` to return saved draft
--    progress, support resuming in-progress attempts, and safely auto-submit
--    previously saved server answers if an attempt expires while offline.
-- =========================================================================

ALTER TABLE public.exam_attempts
  ADD COLUMN IF NOT EXISTS last_saved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS draft_version INT NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public._sanitize_exam_answers(
  p_exam_id UUID,
  p_raw_answers JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_answers_obj JSONB;
  v_sanitized JSONB := '{}'::jsonb;
  v_q RECORD;
  v_raw_ans TEXT;
  v_sel_idx INT;
BEGIN
  v_answers_obj := CASE
    WHEN p_raw_answers IS NOT NULL AND jsonb_typeof(p_raw_answers) = 'object' THEN p_raw_answers
    ELSE '{}'::jsonb
  END;

  FOR v_q IN
    SELECT id, options
    FROM public.exam_questions
    WHERE exam_id = p_exam_id
    ORDER BY sort_order ASC
  LOOP
    v_raw_ans := v_answers_obj ->> v_q.id::TEXT;
    IF v_raw_ans ~ '^[0-9]+$' THEN
      v_sel_idx := v_raw_ans::INT;
      IF v_sel_idx >= 0 AND v_sel_idx < jsonb_array_length(v_q.options) THEN
        v_sanitized := v_sanitized || jsonb_build_object(v_q.id::TEXT, v_sel_idx);
      END IF;
    END IF;
  END LOOP;

  RETURN v_sanitized;
END;
$$;

REVOKE ALL ON FUNCTION public._sanitize_exam_answers(UUID, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._finalize_exam_attempt_internal(
  p_attempt_id UUID,
  p_submitted_at TIMESTAMPTZ,
  p_candidate_answers JSONB,
  p_auto_submitted_on_expiry BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_attempt public.exam_attempts%ROWTYPE;
  v_exam public.online_exams%ROWTYPE;
  v_sanitized_answers JSONB;
  v_q RECORD;
  v_raw_ans TEXT;
  v_sel_idx INT;
  v_total_score NUMERIC(6,2) := 0;
BEGIN
  SELECT * INTO v_attempt
  FROM public.exam_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam attempt not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_exam FROM public.online_exams WHERE id = v_attempt.exam_id FOR SHARE;

  IF v_attempt.status = 'submitted' THEN
    RETURN jsonb_build_object(
      'attempt_id', v_attempt.id,
      'exam_id', v_exam.id,
      'title', v_exam.title,
      'description', v_exam.description,
      'duration_minutes', v_exam.duration_minutes,
      'status', 'submitted',
      'started_at', v_attempt.started_at,
      'expires_at', v_attempt.expires_at,
      'submitted_at', v_attempt.submitted_at,
      'last_saved_at', v_attempt.last_saved_at,
      'server_now', NOW(),
      'score', v_attempt.score,
      'max_score', v_attempt.max_score,
      'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
      'questions', '[]'::jsonb,
      'review', public._build_exam_review_json(v_exam.id, v_attempt.answers),
      'auto_submitted_on_expiry', FALSE
    );
  END IF;

  v_sanitized_answers := public._sanitize_exam_answers(v_exam.id, p_candidate_answers);

  FOR v_q IN
    SELECT id, correct_option_index, points
    FROM public.exam_questions
    WHERE exam_id = v_exam.id
    ORDER BY sort_order ASC
  LOOP
    v_raw_ans := v_sanitized_answers ->> v_q.id::TEXT;
    IF v_raw_ans ~ '^[0-9]+$' THEN
      v_sel_idx := v_raw_ans::INT;
      IF v_sel_idx = v_q.correct_option_index THEN
        v_total_score := v_total_score + v_q.points;
      END IF;
    END IF;
  END LOOP;

  UPDATE public.exam_attempts
  SET status = 'submitted',
      submitted_at = COALESCE(p_submitted_at, NOW()),
      answers = v_sanitized_answers,
      score = v_total_score,
      max_score = v_exam.total_points,
      last_saved_at = CASE
        WHEN p_auto_submitted_on_expiry THEN v_attempt.last_saved_at
        ELSE COALESCE(v_attempt.last_saved_at, NOW())
      END
  WHERE id = v_attempt.id
  RETURNING * INTO v_attempt;

  PERFORM set_config('edutrack.exam_auto_grade_write', '1', true);
  INSERT INTO public.grades (
    student_id,
    group_id,
    teacher_id,
    assessment_title,
    grade_type,
    score,
    max_score,
    assessment_date,
    remarks,
    exam_attempt_id
  )
  VALUES (
    v_attempt.student_id,
    v_exam.group_id,
    v_exam.teacher_id,
    v_exam.title,
    'exam',
    v_total_score,
    v_exam.total_points,
    (v_attempt.submitted_at AT TIME ZONE 'Africa/Cairo')::DATE,
    'Auto-graded online exam',
    v_attempt.id
  )
  ON CONFLICT (exam_attempt_id) DO NOTHING;
  PERFORM set_config('edutrack.exam_auto_grade_write', '', true);

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'exam_id', v_exam.id,
    'title', v_exam.title,
    'description', v_exam.description,
    'duration_minutes', v_exam.duration_minutes,
    'status', 'submitted',
    'started_at', v_attempt.started_at,
    'expires_at', v_attempt.expires_at,
    'submitted_at', v_attempt.submitted_at,
    'last_saved_at', v_attempt.last_saved_at,
    'server_now', NOW(),
    'score', v_attempt.score,
    'max_score', v_attempt.max_score,
    'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
    'questions', '[]'::jsonb,
    'review', public._build_exam_review_json(v_exam.id, v_attempt.answers),
    'auto_submitted_on_expiry', p_auto_submitted_on_expiry
  );
END;
$$;

REVOKE ALL ON FUNCTION public._finalize_exam_attempt_internal(UUID, TIMESTAMPTZ, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.save_student_exam_draft(
  p_attempt_id UUID,
  p_answers JSONB DEFAULT '{}'::jsonb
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
  v_attempt public.exam_attempts%ROWTYPE;
  v_exam public.online_exams%ROWTYPE;
  v_sanitized_answers JSONB;
  v_answered_count INT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'Attempt ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'student' THEN
    RAISE EXCEPTION 'Access denied: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student FROM public.students WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Student record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_attempt
  FROM public.exam_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND OR v_attempt.student_id IS DISTINCT FROM v_student.id THEN
    RAISE EXCEPTION 'Access denied: Exam attempt does not belong to you.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_exam FROM public.online_exams WHERE id = v_attempt.exam_id FOR SHARE;

  IF v_student.status <> 'active' OR NOT public.is_student_enrolled_in_group(v_student.id, v_exam.group_id) THEN
    RAISE EXCEPTION 'Access denied: Active membership in exam group is required to save draft.' USING ERRCODE = '42501';
  END IF;

  IF v_attempt.status = 'submitted' THEN
    RETURN jsonb_build_object(
      'saved', FALSE,
      'reason', 'ALREADY_SUBMITTED',
      'status', 'submitted',
      'attempt_id', v_attempt.id,
      'submitted_at', v_attempt.submitted_at,
      'last_saved_at', v_attempt.last_saved_at,
      'draft_version', v_attempt.draft_version,
      'server_now', NOW(),
      'expires_at', v_attempt.expires_at
    );
  END IF;

  IF NOW() > v_attempt.expires_at THEN
    RETURN jsonb_build_object(
      'saved', FALSE,
      'reason', 'EXPIRED',
      'status', v_attempt.status,
      'attempt_id', v_attempt.id,
      'last_saved_at', v_attempt.last_saved_at,
      'draft_version', v_attempt.draft_version,
      'server_now', NOW(),
      'expires_at', v_attempt.expires_at
    );
  END IF;

  v_sanitized_answers := public._sanitize_exam_answers(v_exam.id, p_answers);

  UPDATE public.exam_attempts
  SET answers = v_sanitized_answers,
      last_saved_at = NOW(),
      draft_version = draft_version + 1
  WHERE id = v_attempt.id
  RETURNING * INTO v_attempt;

  SELECT COUNT(*)::INT
  INTO v_answered_count
  FROM jsonb_object_keys(v_attempt.answers);

  RETURN jsonb_build_object(
    'saved', TRUE,
    'status', v_attempt.status,
    'attempt_id', v_attempt.id,
    'last_saved_at', v_attempt.last_saved_at,
    'draft_version', v_attempt.draft_version,
    'answered_count', v_answered_count,
    'server_now', NOW(),
    'expires_at', v_attempt.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_student_exam_draft(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_student_exam_draft(UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_student_online_exams()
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
    RAISE EXCEPTION 'Access denied: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student FROM public.students WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Student record not linked.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status <> 'active' THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'group_id', e.group_id,
        'group_name', g.name,
        'title', e.title,
        'description', e.description,
        'duration_minutes', e.duration_minutes,
        'starts_at', e.starts_at,
        'ends_at', e.ends_at,
        'total_points', e.total_points,
        'question_count', (SELECT COUNT(*)::INT FROM public.exam_questions q WHERE q.exam_id = e.id),
        'attempt_id', a.id,
        'attempt_status', COALESCE(a.status, 'not_started'),
        'score', CASE WHEN a.status = 'submitted' THEN a.score ELSE NULL END,
        'max_score', CASE WHEN a.status = 'submitted' THEN a.max_score ELSE e.total_points END,
        'submitted_at', a.submitted_at,
        'expires_at', a.expires_at,
        'last_saved_at', a.last_saved_at,
        'answered_count', CASE
          WHEN a.id IS NOT NULL AND a.answers IS NOT NULL AND jsonb_typeof(a.answers) = 'object'
            THEN (SELECT COUNT(*)::INT FROM jsonb_object_keys(a.answers))
          ELSE 0
        END,
        'is_open', (NOW() >= e.starts_at AND NOW() < e.ends_at),
        'is_ended', (NOW() >= e.ends_at),
        'server_now', NOW()
      )
      ORDER BY e.starts_at DESC, e.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.online_exams e
  JOIN public.groups g ON g.id = e.group_id
  LEFT JOIN public.exam_attempts a
    ON a.exam_id = e.id
   AND a.student_id = v_student.id
  WHERE public.is_student_enrolled_in_group(v_student.id, e.group_id);

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_online_exams() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_online_exams() TO authenticated;

CREATE OR REPLACE FUNCTION public.start_student_exam_attempt(
  p_exam_id UUID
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
  v_exam RECORD;
  v_attempt public.exam_attempts%ROWTYPE;
  v_questions JSONB;
  v_expires TIMESTAMPTZ;
  v_resumed BOOLEAN := FALSE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_exam_id IS NULL THEN
    RAISE EXCEPTION 'Exam ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'student' THEN
    RAISE EXCEPTION 'Access denied: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student FROM public.students WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Student record not linked.' USING ERRCODE = '42501';
  END IF;

  IF v_student.status <> 'active' THEN
    RAISE EXCEPTION 'Access denied: Inactive students cannot take online exams.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_exam FROM public.online_exams WHERE id = p_exam_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Online exam not found.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.is_student_enrolled_in_group(v_student.id, v_exam.group_id) THEN
    RAISE EXCEPTION 'Access denied: This exam does not belong to your current group.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_attempt
  FROM public.exam_attempts
  WHERE exam_id = p_exam_id
    AND student_id = v_student.id
  FOR UPDATE;

  IF FOUND THEN
    IF v_attempt.status = 'submitted' THEN
      RETURN jsonb_build_object(
        'attempt_id', v_attempt.id,
        'exam_id', v_exam.id,
        'title', v_exam.title,
        'description', v_exam.description,
        'duration_minutes', v_exam.duration_minutes,
        'status', 'submitted',
        'started_at', v_attempt.started_at,
        'expires_at', v_attempt.expires_at,
        'submitted_at', v_attempt.submitted_at,
        'last_saved_at', v_attempt.last_saved_at,
        'server_now', NOW(),
        'score', v_attempt.score,
        'max_score', v_attempt.max_score,
        'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
        'questions', '[]'::jsonb,
        'review', public._build_exam_review_json(v_exam.id, v_attempt.answers),
        'auto_submitted_on_expiry', FALSE
      );
    END IF;

    IF NOW() > v_attempt.expires_at THEN
      RETURN public._finalize_exam_attempt_internal(
        v_attempt.id,
        v_attempt.expires_at,
        v_attempt.answers,
        TRUE
      );
    END IF;

    v_resumed := TRUE;
  ELSE
    IF NOW() < v_exam.starts_at THEN
      RAISE EXCEPTION 'EXAM_NOT_STARTED: This exam has not opened yet.' USING ERRCODE = '22023';
    END IF;
    IF NOW() >= v_exam.ends_at THEN
      RAISE EXCEPTION 'EXAM_WINDOW_CLOSED: The exam window has closed.' USING ERRCODE = '22023';
    END IF;

    v_expires := LEAST(NOW() + make_interval(mins => v_exam.duration_minutes), v_exam.ends_at);
    INSERT INTO public.exam_attempts (exam_id, student_id, started_at, expires_at, status)
    VALUES (v_exam.id, v_student.id, NOW(), v_expires, 'in_progress')
    RETURNING * INTO v_attempt;
    v_resumed := FALSE;
  END IF;

  -- Strictly omit correct_option_index while exam is unsubmitted
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', q.id,
        'sort_order', q.sort_order,
        'question_type', q.question_type,
        'prompt', q.prompt,
        'options', q.options,
        'points', q.points
      )
      ORDER BY q.sort_order ASC
    ),
    '[]'::jsonb
  )
  INTO v_questions
  FROM public.exam_questions q
  WHERE q.exam_id = v_exam.id;

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'exam_id', v_exam.id,
    'title', v_exam.title,
    'description', v_exam.description,
    'duration_minutes', v_exam.duration_minutes,
    'status', v_attempt.status,
    'started_at', v_attempt.started_at,
    'expires_at', v_attempt.expires_at,
    'last_saved_at', v_attempt.last_saved_at,
    'draft_version', v_attempt.draft_version,
    'resumed', v_resumed,
    'server_now', NOW(),
    'max_score', v_exam.total_points,
    'answers', v_attempt.answers,
    'questions', v_questions,
    'review', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.start_student_exam_attempt(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_student_exam_attempt(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_student_exam_attempt(
  p_attempt_id UUID,
  p_answers JSONB DEFAULT '{}'::jsonb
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
  v_attempt public.exam_attempts%ROWTYPE;
  v_exam public.online_exams%ROWTYPE;
  v_incoming_obj JSONB;
  v_merged_answers JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'Attempt ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'student' THEN
    RAISE EXCEPTION 'Access denied: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, status INTO v_student FROM public.students WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Student record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_attempt
  FROM public.exam_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND OR v_attempt.student_id IS DISTINCT FROM v_student.id THEN
    RAISE EXCEPTION 'Access denied: Exam attempt does not belong to you.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_exam FROM public.online_exams WHERE id = v_attempt.exam_id FOR SHARE;

  IF v_attempt.status = 'submitted' THEN
    RETURN jsonb_build_object(
      'attempt_id', v_attempt.id,
      'exam_id', v_exam.id,
      'status', 'submitted',
      'submitted_at', v_attempt.submitted_at,
      'score', v_attempt.score,
      'max_score', v_attempt.max_score,
      'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
      'review', public._build_exam_review_json(v_exam.id, v_attempt.answers),
      'auto_submitted_on_expiry', FALSE
    );
  END IF;

  IF v_student.status <> 'active' OR NOT public.is_student_enrolled_in_group(v_student.id, v_exam.group_id) THEN
    RAISE EXCEPTION 'Access denied: Active membership in exam group is required to submit.' USING ERRCODE = '42501';
  END IF;

  IF NOW() > (v_attempt.expires_at + INTERVAL '30 seconds') THEN
    RETURN public._finalize_exam_attempt_internal(
      v_attempt.id,
      v_attempt.expires_at,
      v_attempt.answers,
      TRUE
    );
  END IF;

  v_incoming_obj := public._sanitize_exam_answers(v_exam.id, p_answers);
  v_merged_answers := COALESCE(v_attempt.answers, '{}'::jsonb) || v_incoming_obj;

  RETURN public._finalize_exam_attempt_internal(
    v_attempt.id,
    NOW(),
    v_merged_answers,
    FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_exam_attempt(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_exam_attempt(UUID, JSONB) TO authenticated;
