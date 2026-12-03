-- =========================================================================
-- EduTrack Batch 3 Migration (2026-11-27)
-- 1. Online Timed Exams (MCQ & True/False, Server Auto-Grading, Grades Sync)
-- 2. Learning Materials Library (Private Storage Bucket, Strict RLS & RPCs)
--
-- Security & Privacy Guarantees:
-- - All tables have RLS enabled and direct client access revoked; all reads
--   and writes go strictly through SECURITY DEFINER RPCs.
-- - correct_option_index is NEVER returned to students while an exam is
--   unsubmitted; revealed only inside submitted review results.
-- - Auto-graded exam scores write cleanly to public.grades via a scoped,
--   attempt-verified GUC path (`edutrack.exam_auto_grade_write = '1'`).
-- - Learning materials use dedicated private bucket `learning-materials`
--   without touching existing assignment-attachments/submissions buckets.
-- =========================================================================

-- 1. ONLINE EXAMS TABLES
CREATE TABLE IF NOT EXISTS public.online_exams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  teacher_id UUID NOT NULL REFERENCES public.teachers(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 160),
  description TEXT,
  duration_minutes INT NOT NULL CHECK (duration_minutes BETWEEN 1 AND 300),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  total_points NUMERIC(6,2) NOT NULL CHECK (total_points > 0 AND total_points < 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_online_exams_window CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_online_exams_group_window
  ON public.online_exams (group_id, starts_at DESC, ends_at DESC);

CREATE TABLE IF NOT EXISTS public.exam_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID NOT NULL REFERENCES public.online_exams(id) ON DELETE CASCADE,
  sort_order INT NOT NULL CHECK (sort_order >= 0),
  question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'true_false')),
  prompt TEXT NOT NULL CHECK (char_length(btrim(prompt)) > 0),
  options JSONB NOT NULL,
  correct_option_index INT NOT NULL CHECK (correct_option_index >= 0),
  points NUMERIC(5,2) NOT NULL CHECK (points > 0 AND points <= 100),
  CONSTRAINT uq_exam_questions_order UNIQUE (exam_id, sort_order)
);

CREATE INDEX IF NOT EXISTS idx_exam_questions_exam_id
  ON public.exam_questions (exam_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS public.exam_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID NOT NULL REFERENCES public.online_exams(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ,
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  score NUMERIC(6,2),
  max_score NUMERIC(6,2),
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted')),
  CONSTRAINT uq_exam_attempt_student UNIQUE (exam_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_status
  ON public.exam_attempts (exam_id, status, submitted_at DESC);

ALTER TABLE public.online_exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.online_exams FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.exam_questions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.exam_attempts FROM PUBLIC, anon, authenticated;

-- 2. GRADES LEDGER INTEGRATION FOR AUTO-GRADED EXAMS
ALTER TABLE public.grades
  ADD COLUMN IF NOT EXISTS exam_attempt_id UUID REFERENCES public.exam_attempts(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'uq_grades_exam_attempt'
      AND conrelid = 'public.grades'::regclass
  ) THEN
    ALTER TABLE public.grades
      ADD CONSTRAINT uq_grades_exam_attempt UNIQUE (exam_attempt_id);
  END IF;
END $$;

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
  v_uid UUID;
  v_profile_role public.user_role;
  v_linked_teacher_id UUID;
  v_group_teacher_id UUID;
  student_group UUID;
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
    END IF;

    IF NOT v_is_scoped_teacher AND NOT v_is_exam_auto_grade THEN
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
    -- Manual assessments require the student to belong to the group and be active.
    SELECT group_id, status INTO student_group, student_status
    FROM public.students
    WHERE id = NEW.student_id
    FOR SHARE;

    IF NOT FOUND OR student_group IS NULL OR NEW.group_id IS DISTINCT FROM student_group THEN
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

-- 3. ONLINE EXAM RPCS
CREATE OR REPLACE FUNCTION public.create_teacher_online_exam(
  p_group_id UUID,
  p_title TEXT,
  p_description TEXT,
  p_duration_minutes INT,
  p_starts_at TIMESTAMPTZ,
  p_ends_at TIMESTAMPTZ,
  p_questions JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_teacher RECORD;
  v_group RECORD;
  v_title TEXT;
  v_description TEXT;
  v_q_count INT;
  v_idx INT := 0;
  v_q JSONB;
  v_q_type TEXT;
  v_prompt TEXT;
  v_options JSONB;
  v_opt_elem TEXT;
  v_clean_options JSONB;
  v_correct_idx INT;
  v_points NUMERIC(5,2);
  v_total_points NUMERIC(6,2) := 0;
  v_exam_id UUID;
  v_when_str TEXT;
  v_student RECORD;
  v_parent RECORD;
  v_title_en TEXT;
  v_title_ar TEXT;
  v_body_en TEXT;
  v_body_ar TEXT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  v_title := btrim(COALESCE(p_title, ''));
  IF char_length(v_title) < 2 OR char_length(v_title) > 160 THEN
    RAISE EXCEPTION 'Exam title must be between 2 and 160 characters.' USING ERRCODE = '22023';
  END IF;

  v_description := NULLIF(btrim(COALESCE(p_description, '')), '');

  IF p_duration_minutes IS NULL OR p_duration_minutes < 1 OR p_duration_minutes > 300 THEN
    RAISE EXCEPTION 'Duration must be between 1 and 300 minutes.' USING ERRCODE = '22023';
  END IF;

  IF p_starts_at IS NULL OR p_ends_at IS NULL OR p_ends_at <= p_starts_at THEN
    RAISE EXCEPTION 'Exam end time must be strictly after start time.' USING ERRCODE = '22023';
  END IF;

  IF p_questions IS NULL OR jsonb_typeof(p_questions) <> 'array' THEN
    RAISE EXCEPTION 'Exam questions must be provided as an array.' USING ERRCODE = '22023';
  END IF;

  v_q_count := jsonb_array_length(p_questions);
  IF v_q_count < 1 OR v_q_count > 50 THEN
    RAISE EXCEPTION 'An online exam must include between 1 and 50 questions.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Verified teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, full_name INTO v_teacher FROM public.teachers WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Teacher record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT id, name, teacher_id INTO v_group FROM public.groups WHERE id = p_group_id FOR SHARE;
  IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher.id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to you.' USING ERRCODE = '42501';
  END IF;

  -- First pass: validate questions & accumulate total_points
  FOR v_q IN SELECT * FROM jsonb_array_elements(p_questions)
  LOOP
    v_q_type := COALESCE(v_q->>'question_type', '');
    IF v_q_type NOT IN ('mcq', 'true_false') THEN
      RAISE EXCEPTION 'Invalid question type: %. Must be mcq or true_false.', v_q_type USING ERRCODE = '22023';
    END IF;

    v_prompt := btrim(COALESCE(v_q->>'prompt', ''));
    IF char_length(v_prompt) < 1 THEN
      RAISE EXCEPTION 'Every question must have a non-empty prompt.' USING ERRCODE = '22023';
    END IF;

    v_options := v_q->'options';
    IF v_options IS NULL OR jsonb_typeof(v_options) <> 'array' THEN
      RAISE EXCEPTION 'Question options must be an array.' USING ERRCODE = '22023';
    END IF;

    IF v_q_type = 'true_false' AND jsonb_array_length(v_options) <> 2 THEN
      RAISE EXCEPTION 'True/False questions must have exactly 2 options.' USING ERRCODE = '22023';
    ELSIF v_q_type = 'mcq' AND (jsonb_array_length(v_options) < 2 OR jsonb_array_length(v_options) > 6) THEN
      RAISE EXCEPTION 'Multiple choice questions must have between 2 and 6 options.' USING ERRCODE = '22023';
    END IF;

    FOR v_opt_elem IN SELECT value FROM jsonb_array_elements_text(v_options)
    LOOP
      IF char_length(btrim(COALESCE(v_opt_elem, ''))) < 1 THEN
        RAISE EXCEPTION 'Question options cannot contain empty text.' USING ERRCODE = '22023';
      END IF;
    END LOOP;

    v_correct_idx := COALESCE((v_q->>'correct_option_index')::INT, -1);
    IF v_correct_idx < 0 OR v_correct_idx >= jsonb_array_length(v_options) THEN
      RAISE EXCEPTION 'Invalid correct_option_index for question.' USING ERRCODE = '22023';
    END IF;

    v_points := COALESCE((v_q->>'points')::NUMERIC, 0);
    IF v_points <= 0 OR v_points > 100 THEN
      RAISE EXCEPTION 'Question points must be > 0 and <= 100.' USING ERRCODE = '22023';
    END IF;

    v_total_points := v_total_points + v_points;
  END LOOP;

  IF v_total_points <= 0 OR v_total_points >= 1000 THEN
    RAISE EXCEPTION 'Total exam points must be strictly between 0 and 1000.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.online_exams (
    group_id, teacher_id, title, description, duration_minutes, starts_at, ends_at, total_points
  )
  VALUES (
    p_group_id, v_teacher.id, v_title, v_description, p_duration_minutes, p_starts_at, p_ends_at, v_total_points
  )
  RETURNING id INTO v_exam_id;

  -- Second pass: insert validated questions
  v_idx := 0;
  FOR v_q IN SELECT * FROM jsonb_array_elements(p_questions)
  LOOP
    SELECT jsonb_agg(btrim(val)) INTO v_clean_options
    FROM jsonb_array_elements_text(v_q->'options') AS val;

    INSERT INTO public.exam_questions (
      exam_id, sort_order, question_type, prompt, options, correct_option_index, points
    )
    VALUES (
      v_exam_id,
      v_idx,
      v_q->>'question_type',
      btrim(v_q->>'prompt'),
      v_clean_options,
      (v_q->>'correct_option_index')::INT,
      (v_q->>'points')::NUMERIC
    );
    v_idx := v_idx + 1;
  END LOOP;

  -- Notify active students + linked parents about scheduled exam
  v_when_str := to_char(p_starts_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');
  FOR v_student IN
    SELECT id, full_name, user_id
    FROM public.students
    WHERE group_id = p_group_id AND status = 'active'
  LOOP
    v_title_en := format('New online exam: %s', v_title);
    v_title_ar := format('امتحان إلكتروني جديد: %s', v_title);
    v_body_en := format('Exam "%s" (%s) opens at %s Cairo time (%s min).', v_title, v_group.name, v_when_str, p_duration_minutes);
    v_body_ar := format('يبدأ امتحان "%s" (%s) في %s بتوقيت القاهرة (المدة %s دقيقة) لـ %s.', v_title, v_group.name, v_when_str, p_duration_minutes, v_student.full_name);

    IF v_student.user_id IS NOT NULL THEN
      PERFORM public._emit_notification(
        v_student.user_id, 'exam_scheduled', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, v_exam_id, 'online_exam:' || v_exam_id::TEXT || ':' || v_student.id::TEXT
      );
    END IF;

    FOR v_parent IN
      SELECT DISTINCT parent_id FROM public.parent_student_links WHERE student_id = v_student.id
    LOOP
      PERFORM public._emit_notification(
        v_parent.parent_id, 'exam_scheduled', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, v_exam_id, 'online_exam:' || v_exam_id::TEXT || ':' || v_student.id::TEXT
      );
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'id', v_exam_id,
    'group_id', p_group_id,
    'title', v_title,
    'description', v_description,
    'duration_minutes', p_duration_minutes,
    'starts_at', p_starts_at,
    'ends_at', p_ends_at,
    'total_points', v_total_points,
    'question_count', v_q_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_teacher_online_exam(UUID, TEXT, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_teacher_online_exam(UUID, TEXT, TEXT, INT, TIMESTAMPTZ, TIMESTAMPTZ, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_teacher_online_exams(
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
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Teacher record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT teacher_id INTO v_group_teacher_id FROM public.groups WHERE id = p_group_id;
  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to you.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'group_id', e.group_id,
        'title', e.title,
        'description', e.description,
        'duration_minutes', e.duration_minutes,
        'starts_at', e.starts_at,
        'ends_at', e.ends_at,
        'total_points', e.total_points,
        'question_count', (SELECT COUNT(*)::INT FROM public.exam_questions q WHERE q.exam_id = e.id),
        'submitted_count', (SELECT COUNT(*)::INT FROM public.exam_attempts a WHERE a.exam_id = e.id AND a.status = 'submitted'),
        'average_score', (SELECT ROUND(AVG(a.score)::NUMERIC, 2) FROM public.exam_attempts a WHERE a.exam_id = e.id AND a.status = 'submitted'),
        'created_at', e.created_at
      )
      ORDER BY e.starts_at DESC, e.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.online_exams e
  WHERE e.group_id = p_group_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_online_exams(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_online_exams(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_teacher_exam_results(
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
  v_teacher_id UUID;
  v_exam RECORD;
  v_group_teacher_id UUID;
  v_results JSONB;
  v_avg NUMERIC(6,2);
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Teacher record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, title, total_points INTO v_exam FROM public.online_exams WHERE id = p_exam_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT teacher_id INTO v_group_teacher_id FROM public.groups WHERE id = v_exam.group_id;
  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to you.' USING ERRCODE = '42501';
  END IF;

  SELECT ROUND(AVG(score)::NUMERIC, 2) INTO v_avg
  FROM public.exam_attempts
  WHERE exam_id = p_exam_id AND status = 'submitted';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'student_id', s.id,
        'student_name', s.full_name,
        'student_code', s.student_code,
        'attempt_status', COALESCE(a.status, 'not_started'),
        'score', a.score,
        'max_score', COALESCE(a.max_score, v_exam.total_points),
        'percentage', CASE WHEN a.status = 'submitted' AND v_exam.total_points > 0 THEN ROUND((a.score / v_exam.total_points) * 100, 1) ELSE NULL END,
        'submitted_at', a.submitted_at
      )
      ORDER BY s.full_name ASC
    ),
    '[]'::jsonb
  )
  INTO v_results
  FROM public.students s
  LEFT JOIN public.exam_attempts a
    ON a.exam_id = p_exam_id
   AND a.student_id = s.id
  WHERE s.group_id = v_exam.group_id
    AND s.status = 'active';

  RETURN jsonb_build_object(
    'exam_id', v_exam.id,
    'title', v_exam.title,
    'total_points', v_exam.total_points,
    'average_score', v_avg,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_exam_results(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_exam_results(UUID) TO authenticated;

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

  IF v_student.status <> 'active' OR v_student.group_id IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'group_id', e.group_id,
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
  LEFT JOIN public.exam_attempts a
    ON a.exam_id = e.id
   AND a.student_id = v_student.id
  WHERE e.group_id = v_student.group_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_online_exams() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_online_exams() TO authenticated;

CREATE OR REPLACE FUNCTION public._build_exam_review_json(
  p_exam_id UUID,
  p_answers JSONB
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'question_id', q.id,
        'sort_order', q.sort_order,
        'question_type', q.question_type,
        'prompt', q.prompt,
        'options', q.options,
        'points', q.points,
        'correct_option_index', q.correct_option_index,
        'selected_option_index', CASE
          WHEN (p_answers ->> q.id::TEXT) ~ '^[0-9]+$' THEN (p_answers ->> q.id::TEXT)::INT
          ELSE NULL
        END,
        'is_correct', (
          (p_answers ->> q.id::TEXT) ~ '^[0-9]+$'
          AND (p_answers ->> q.id::TEXT)::INT = q.correct_option_index
        ),
        'earned_points', CASE
          WHEN (p_answers ->> q.id::TEXT) ~ '^[0-9]+$' AND (p_answers ->> q.id::TEXT)::INT = q.correct_option_index THEN q.points
          ELSE 0
        END
      )
      ORDER BY q.sort_order ASC
    ),
    '[]'::jsonb
  )
  FROM public.exam_questions q
  WHERE q.exam_id = p_exam_id;
$$;

REVOKE ALL ON FUNCTION public._build_exam_review_json(UUID, JSONB) FROM PUBLIC, anon, authenticated;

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

  IF v_student.group_id IS DISTINCT FROM v_exam.group_id THEN
    RAISE EXCEPTION 'Access denied: This exam does not belong to your current group.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_attempt
  FROM public.exam_attempts
  WHERE exam_id = p_exam_id
    AND student_id = v_student.id
  FOR UPDATE;

  IF FOUND AND v_attempt.status = 'submitted' THEN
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
      'server_now', NOW(),
      'score', v_attempt.score,
      'max_score', v_attempt.max_score,
      'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
      'questions', '[]'::jsonb,
      'review', public._build_exam_review_json(v_exam.id, v_attempt.answers)
    );
  END IF;

  IF NOT FOUND THEN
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
  v_answers_obj JSONB;
  v_q RECORD;
  v_raw_ans TEXT;
  v_sel_idx INT;
  v_total_score NUMERIC(6,2) := 0;
  v_sanitized_answers JSONB := '{}'::jsonb;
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

  -- Idempotent return if already submitted
  IF v_attempt.status = 'submitted' THEN
    RETURN jsonb_build_object(
      'attempt_id', v_attempt.id,
      'exam_id', v_exam.id,
      'status', 'submitted',
      'submitted_at', v_attempt.submitted_at,
      'score', v_attempt.score,
      'max_score', v_attempt.max_score,
      'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
      'review', public._build_exam_review_json(v_exam.id, v_attempt.answers)
    );
  END IF;

  IF v_student.status <> 'active' OR v_student.group_id IS DISTINCT FROM v_exam.group_id THEN
    RAISE EXCEPTION 'Access denied: Active membership in exam group is required to submit.' USING ERRCODE = '42501';
  END IF;

  IF NOW() > (v_attempt.expires_at + INTERVAL '30 seconds') THEN
    RAISE EXCEPTION 'EXAM_TIME_EXPIRED: Your exam time window has expired.' USING ERRCODE = '22023';
  END IF;

  v_answers_obj := CASE
    WHEN p_answers IS NOT NULL AND jsonb_typeof(p_answers) = 'object' THEN p_answers
    ELSE '{}'::jsonb
  END;

  -- Server-side authoritative grading
  FOR v_q IN
    SELECT id, correct_option_index, points
    FROM public.exam_questions
    WHERE exam_id = v_exam.id
    ORDER BY sort_order ASC
  LOOP
    v_raw_ans := v_answers_obj ->> v_q.id::TEXT;
    IF v_raw_ans ~ '^[0-9]+$' THEN
      v_sel_idx := v_raw_ans::INT;
      v_sanitized_answers := v_sanitized_answers || jsonb_build_object(v_q.id::TEXT, v_sel_idx);
      IF v_sel_idx = v_q.correct_option_index THEN
        v_total_score := v_total_score + v_q.points;
      END IF;
    END IF;
  END LOOP;

  UPDATE public.exam_attempts
  SET status = 'submitted',
      submitted_at = NOW(),
      answers = v_sanitized_answers,
      score = v_total_score,
      max_score = v_exam.total_points
  WHERE id = v_attempt.id
  RETURNING * INTO v_attempt;

  -- Record auto-graded score into public.grades ledger cleanly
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
    v_student.id,
    v_exam.group_id,
    v_exam.teacher_id,
    v_exam.title,
    'exam',
    v_total_score,
    v_exam.total_points,
    (NOW() AT TIME ZONE 'Africa/Cairo')::DATE,
    'Auto-graded online exam',
    v_attempt.id
  )
  ON CONFLICT (exam_attempt_id) DO NOTHING;
  PERFORM set_config('edutrack.exam_auto_grade_write', '', true);

  RETURN jsonb_build_object(
    'attempt_id', v_attempt.id,
    'exam_id', v_exam.id,
    'status', 'submitted',
    'submitted_at', v_attempt.submitted_at,
    'score', v_attempt.score,
    'max_score', v_attempt.max_score,
    'percentage', CASE WHEN v_attempt.max_score > 0 THEN ROUND((v_attempt.score / v_attempt.max_score) * 100, 1) ELSE 0 END,
    'review', public._build_exam_review_json(v_exam.id, v_attempt.answers)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_exam_attempt(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_student_exam_attempt(UUID, JSONB) TO authenticated;

-- 4. LEARNING MATERIALS LIBRARY + PRIVATE STORAGE BUCKET & RLS
CREATE TABLE IF NOT EXISTS public.learning_materials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  teacher_id UUID NOT NULL REFERENCES public.teachers(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 160),
  description TEXT,
  bucket_id TEXT NOT NULL DEFAULT 'learning-materials' CHECK (bucket_id = 'learning-materials'),
  object_path TEXT NOT NULL UNIQUE CHECK (char_length(btrim(object_path)) > 0),
  file_name TEXT NOT NULL CHECK (char_length(btrim(file_name)) > 0),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 10485760),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_learning_materials_group_created
  ON public.learning_materials (group_id, created_at DESC);

ALTER TABLE public.learning_materials ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.learning_materials FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.can_access_learning_material_object(
  p_object_name TEXT,
  p_mode TEXT,
  p_metadata JSONB DEFAULT NULL,
  p_owner UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_parts TEXT[];
  v_size BIGINT;
  v_mime TEXT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR p_object_name IS NULL OR btrim(p_object_name) = '' THEN
    RETURN FALSE;
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF p_mode = 'insert' THEN
    IF v_role IS DISTINCT FROM 'teacher' THEN
      RETURN FALSE;
    END IF;
    IF p_object_name LIKE '%..%' OR NOT (lower(p_object_name) ~ '\.(pdf|png|jpe?g|webp)$') THEN
      RETURN FALSE;
    END IF;

    v_mime := COALESCE(p_metadata->>'mimetype', '');
    IF v_mime NOT IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp') THEN
      RETURN FALSE;
    END IF;

    IF p_metadata ? 'size' AND p_metadata->>'size' IS NOT NULL THEN
      IF (p_metadata->>'size') !~ '^[0-9]+$' THEN
        RETURN FALSE;
      END IF;
      v_size := (p_metadata->>'size')::bigint;
      IF v_size <= 0 OR v_size > 10485760 THEN
        RETURN FALSE;
      END IF;
    END IF;

    IF p_metadata ? 'contentLength' AND p_metadata->>'contentLength' IS NOT NULL THEN
      IF (p_metadata->>'contentLength') !~ '^[0-9]+$' THEN
        RETURN FALSE;
      END IF;
      v_size := (p_metadata->>'contentLength')::bigint;
      IF v_size <= 0 OR v_size > 10485760 THEN
        RETURN FALSE;
      END IF;
    END IF;

    v_parts := string_to_array(p_object_name, '/');
    IF array_length(v_parts, 1) < 2 OR btrim(v_parts[1]) = '' OR btrim(v_parts[array_length(v_parts, 1)]) = '' THEN
      RETURN FALSE;
    END IF;

    RETURN EXISTS (
      SELECT 1
      FROM public.teachers t
      JOIN public.groups g ON g.teacher_id = t.id
      WHERE t.user_id = v_uid
        AND g.id::TEXT = v_parts[1]
    );
  ELSIF p_mode = 'select' THEN
    IF v_role = 'admin' THEN
      RETURN TRUE;
    ELSIF v_role = 'teacher' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.learning_materials lm
        JOIN public.groups g ON g.id = lm.group_id
        JOIN public.teachers t ON t.id = g.teacher_id
        WHERE lm.object_path = p_object_name
          AND t.user_id = v_uid
      ) OR (
        p_owner = v_uid
        AND NOT EXISTS (SELECT 1 FROM public.learning_materials lm WHERE lm.object_path = p_object_name)
      );
    ELSIF v_role = 'student' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.learning_materials lm
        JOIN public.students s ON s.group_id = lm.group_id
        WHERE lm.object_path = p_object_name
          AND s.user_id = v_uid
          AND s.status = 'active'
      );
    END IF;
    RETURN FALSE;
  ELSIF p_mode = 'delete' THEN
    IF v_role = 'admin' THEN
      RETURN TRUE;
    ELSIF v_role = 'teacher' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.learning_materials lm
        JOIN public.groups g ON g.id = lm.group_id
        JOIN public.teachers t ON t.id = g.teacher_id
        WHERE lm.object_path = p_object_name
          AND t.user_id = v_uid
      ) OR (
        p_owner = v_uid
        AND NOT EXISTS (SELECT 1 FROM public.learning_materials lm WHERE lm.object_path = p_object_name)
      );
    END IF;
    RETURN FALSE;
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.can_access_learning_material_object(TEXT, TEXT, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_learning_material_object(TEXT, TEXT, JSONB, UUID) TO authenticated;

DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL AND to_regclass('storage.objects') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'learning-materials',
      'learning-materials',
      false,
      10485760,
      ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
    )
    ON CONFLICT (id) DO UPDATE
    SET public = false,
        file_size_limit = 10485760,
        allowed_mime_types = ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];

    DROP POLICY IF EXISTS learning_materials_storage_teacher_insert ON storage.objects;
    CREATE POLICY learning_materials_storage_teacher_insert
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'learning-materials'
        AND public.can_access_learning_material_object(name, 'insert', metadata, owner)
      );

    DROP POLICY IF EXISTS learning_materials_storage_authorized_select ON storage.objects;
    CREATE POLICY learning_materials_storage_authorized_select
      ON storage.objects
      FOR SELECT
      TO authenticated
      USING (
        bucket_id = 'learning-materials'
        AND public.can_access_learning_material_object(name, 'select', NULL, owner)
      );

    DROP POLICY IF EXISTS learning_materials_storage_teacher_delete ON storage.objects;
    CREATE POLICY learning_materials_storage_teacher_delete
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (
        bucket_id = 'learning-materials'
        AND public.can_access_learning_material_object(name, 'delete', NULL, owner)
      );
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;

CREATE OR REPLACE FUNCTION public.create_teacher_learning_material(
  p_group_id UUID,
  p_title TEXT,
  p_description TEXT,
  p_object_path TEXT,
  p_file_name TEXT,
  p_file_size_bytes BIGINT,
  p_mime_type TEXT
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
  v_title TEXT;
  v_description TEXT;
  v_path TEXT;
  v_file_name TEXT;
  v_mime TEXT;
  v_inserted public.learning_materials%ROWTYPE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  v_title := btrim(COALESCE(p_title, ''));
  IF char_length(v_title) < 2 OR char_length(v_title) > 160 THEN
    RAISE EXCEPTION 'Material title must be between 2 and 160 characters.' USING ERRCODE = '22023';
  END IF;

  v_description := NULLIF(btrim(COALESCE(p_description, '')), '');
  v_path := btrim(COALESCE(p_object_path, ''));
  v_file_name := btrim(COALESCE(p_file_name, ''));
  v_mime := lower(btrim(COALESCE(p_mime_type, '')));

  IF v_path = '' OR v_path LIKE '%..%' OR split_part(v_path, '/', 1) <> p_group_id::TEXT THEN
    RAISE EXCEPTION 'Invalid material storage path.' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_file_name) < 1 THEN
    RAISE EXCEPTION 'File name is required.' USING ERRCODE = '22023';
  END IF;

  IF p_file_size_bytes IS NULL OR p_file_size_bytes <= 0 OR p_file_size_bytes > 10485760 THEN
    RAISE EXCEPTION 'Material size must be between 1 byte and 10 MB.' USING ERRCODE = '22023';
  END IF;

  IF v_mime NOT IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp') THEN
    RAISE EXCEPTION 'Unsupported material file type: %. Allowed: PDF, PNG, JPEG, WEBP.', v_mime USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Teacher record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT teacher_id INTO v_group_teacher_id FROM public.groups WHERE id = p_group_id FOR SHARE;
  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to you.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.learning_materials (
    group_id, teacher_id, title, description, bucket_id, object_path, file_name, file_size_bytes, mime_type
  )
  VALUES (
    p_group_id, v_teacher_id, v_title, v_description, 'learning-materials', v_path, v_file_name, p_file_size_bytes, v_mime
  )
  RETURNING * INTO v_inserted;

  RETURN jsonb_build_object(
    'id', v_inserted.id,
    'group_id', v_inserted.group_id,
    'title', v_inserted.title,
    'description', v_inserted.description,
    'file_name', v_inserted.file_name,
    'file_size_bytes', v_inserted.file_size_bytes,
    'mime_type', v_inserted.mime_type,
    'created_at', v_inserted.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_teacher_learning_material(UUID, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_teacher_learning_material(UUID, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_teacher_learning_materials(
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
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Teacher record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT teacher_id INTO v_group_teacher_id FROM public.groups WHERE id = p_group_id;
  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to you.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'group_id', m.group_id,
        'title', m.title,
        'description', m.description,
        'file_name', m.file_name,
        'file_size_bytes', m.file_size_bytes,
        'mime_type', m.mime_type,
        'created_at', m.created_at
      )
      ORDER BY m.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.learning_materials m
  WHERE m.group_id = p_group_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_learning_materials(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_learning_materials(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_teacher_learning_material(
  p_material_id UUID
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
  v_material RECORD;
  v_group_teacher_id UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND OR v_role <> 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Teacher record not linked.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, bucket_id, object_path INTO v_material
  FROM public.learning_materials
  WHERE id = p_material_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Learning material not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT teacher_id INTO v_group_teacher_id FROM public.groups WHERE id = v_material.group_id FOR SHARE;
  IF NOT FOUND OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: Group is not currently assigned to you.' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.learning_materials WHERE id = v_material.id;

  RETURN jsonb_build_object(
    'deleted', true,
    'id', v_material.id,
    'bucket_id', v_material.bucket_id,
    'object_path', v_material.object_path
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_teacher_learning_material(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_teacher_learning_material(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_student_learning_materials()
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

  IF v_student.status <> 'active' OR v_student.group_id IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  -- Omit raw storage object_path from listing
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'group_id', m.group_id,
        'title', m.title,
        'description', m.description,
        'file_name', m.file_name,
        'file_size_bytes', m.file_size_bytes,
        'mime_type', m.mime_type,
        'created_at', m.created_at
      )
      ORDER BY m.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.learning_materials m
  WHERE m.group_id = v_student.group_id;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_learning_materials() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_learning_materials() TO authenticated;

CREATE OR REPLACE FUNCTION public.authorize_learning_material_download(
  p_material_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_material RECORD;
  v_teacher_id UUID;
  v_authorized BOOLEAN := FALSE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_material_id IS NULL THEN
    RAISE EXCEPTION 'Material ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, group_id, bucket_id, object_path, file_name, mime_type
  INTO v_material
  FROM public.learning_materials
  WHERE id = p_material_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Learning material not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_role = 'admin' THEN
    v_authorized := TRUE;
  ELSIF v_role = 'teacher' THEN
    SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid FOR SHARE;
    IF FOUND THEN
      v_authorized := EXISTS (
        SELECT 1 FROM public.groups WHERE id = v_material.group_id AND teacher_id = v_teacher_id FOR SHARE
      );
    END IF;
  ELSIF v_role = 'student' THEN
    v_authorized := EXISTS (
      SELECT 1
      FROM public.students s
      WHERE s.user_id = v_uid
        AND s.group_id = v_material.group_id
        AND s.status = 'active'
      FOR SHARE
    );
  END IF;

  IF NOT v_authorized THEN
    RAISE EXCEPTION 'Access denied: You are not authorized to download this learning material.' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'material', jsonb_build_object(
      'id', v_material.id,
      'bucket_id', v_material.bucket_id,
      'object_path', v_material.object_path,
      'file_name', v_material.file_name,
      'mime_type', v_material.mime_type
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_learning_material_download(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.authorize_learning_material_download(UUID) TO authenticated;
