-- =========================================================================
-- EduTrack Batch 4 Migration (2026-11-27)
-- 1. Notifications category extension (`bonus_points`)
-- 2. Student Bonus Points Ledger (`public.student_bonus_points`) + RLS
-- 3. Deterministic Gamification Engine (`_compute_student_gamification`)
-- 4. Admin Center Analytics & Export Report RPC (`get_admin_analytics_report`)
-- 5. Teacher Scoped Group Analytics & Leaderboard (`get_teacher_group_analytics`)
-- 6. Admin / Assigned Teacher Bonus Points Award (`award_student_bonus_points`)
-- 7. Student Gamification & Masked Leaderboard (`get_student_gamification_profile`)
-- 8. Parent Child Gamification View (`get_parent_child_gamification`)
-- =========================================================================

-- 1. EXTEND NOTIFICATIONS CATEGORY CONSTRAINT FOR BONUS POINTS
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
          'bonus_points'
        )
      );
  END IF;
END $$;

-- 2. STUDENT BONUS POINTS LEDGER
CREATE TABLE IF NOT EXISTS public.student_bonus_points (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  group_id UUID REFERENCES public.groups(id) ON DELETE SET NULL,
  awarded_by_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  points INT NOT NULL CHECK (points BETWEEN 1 AND 500),
  reason TEXT NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 2 AND 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_student_bonus_points_student
  ON public.student_bonus_points (student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_student_bonus_points_group
  ON public.student_bonus_points (group_id, created_at DESC);

ALTER TABLE public.student_bonus_points ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins have full access to student_bonus_points" ON public.student_bonus_points;
CREATE POLICY "Admins have full access to student_bonus_points"
ON public.student_bonus_points FOR ALL
USING (public.is_admin())
WITH CHECK (public.is_admin());

REVOKE ALL ON TABLE public.student_bonus_points FROM PUBLIC, anon, authenticated;

-- 3. INTERNAL DETERMINISTIC GAMIFICATION COMPUTATION HELPER
CREATE OR REPLACE FUNCTION public._compute_student_gamification(
  p_student_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_present INT := 0;
  v_late INT := 0;
  v_absent INT := 0;
  v_total_att INT := 0;
  v_att_rate NUMERIC(5,1) := NULL;
  v_streak INT := 0;
  v_att_status public.attendance_status;

  v_assignments_count INT := 0;
  v_exams_count INT := 0;
  v_grades_count INT := 0;
  v_high_score_count INT := 0;
  v_avg_grade_pct NUMERIC(5,1) := NULL;

  v_bonus_points INT := 0;
  v_recent_bonuses JSONB := '[]'::jsonb;

  v_att_pts INT := 0;
  v_assign_pts INT := 0;
  v_exam_pts INT := 0;
  v_excel_pts INT := 0;
  v_total_pts INT := 0;
  v_level INT := 1;
  v_next_level_pts INT := 100;
  v_badges TEXT[] := ARRAY[]::TEXT[];
BEGIN
  SELECT
    COUNT(*) FILTER (WHERE status = 'Present')::INT,
    COUNT(*) FILTER (WHERE status = 'Late')::INT,
    COUNT(*) FILTER (WHERE status = 'Absent')::INT
  INTO v_present, v_late, v_absent
  FROM public.attendance
  WHERE student_id = p_student_id;

  v_total_att := COALESCE(v_present, 0) + COALESCE(v_late, 0) + COALESCE(v_absent, 0);
  IF v_total_att > 0 THEN
    v_att_rate := ROUND(((v_present + v_late)::NUMERIC / v_total_att::NUMERIC) * 100.0, 1);
  END IF;

  FOR v_att_status IN
    SELECT status
    FROM public.attendance
    WHERE student_id = p_student_id
    ORDER BY date DESC, created_at DESC
  LOOP
    EXIT WHEN v_att_status <> 'Present';
    v_streak := v_streak + 1;
  END LOOP;

  SELECT COUNT(*)::INT
  INTO v_assignments_count
  FROM public.assignment_submissions
  WHERE student_id = p_student_id;

  SELECT COUNT(*)::INT
  INTO v_exams_count
  FROM public.exam_attempts
  WHERE student_id = p_student_id
    AND status = 'submitted';

  SELECT
    COUNT(*)::INT,
    COUNT(*) FILTER (WHERE max_score > 0 AND (score / max_score) >= 0.85)::INT,
    ROUND(AVG(CASE WHEN max_score > 0 THEN (score / max_score) * 100.0 END), 1)
  INTO v_grades_count, v_high_score_count, v_avg_grade_pct
  FROM public.grades
  WHERE student_id = p_student_id;

  SELECT COALESCE(SUM(points), 0)::INT
  INTO v_bonus_points
  FROM public.student_bonus_points
  WHERE student_id = p_student_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', b_row.id,
        'points', b_row.points,
        'reason', b_row.reason,
        'awarded_by_name', b_row.awarded_by_name,
        'created_at', b_row.created_at
      )
      ORDER BY b_row.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_recent_bonuses
  FROM (
    SELECT
      bp.id,
      bp.points,
      bp.reason,
      COALESCE(NULLIF(btrim(pr.full_name), ''), 'Staff') AS awarded_by_name,
      bp.created_at
    FROM public.student_bonus_points bp
    LEFT JOIN public.profiles pr ON pr.id = bp.awarded_by_user_id
    WHERE bp.student_id = p_student_id
    ORDER BY bp.created_at DESC
    LIMIT 10
  ) b_row;

  v_att_pts := COALESCE(v_present, 0) * 10 + COALESCE(v_late, 0) * 5;
  v_assign_pts := COALESCE(v_assignments_count, 0) * 15;
  v_exam_pts := COALESCE(v_exams_count, 0) * 20;
  v_excel_pts := COALESCE(v_high_score_count, 0) * 25;
  v_total_pts := v_att_pts + v_assign_pts + v_exam_pts + v_excel_pts + COALESCE(v_bonus_points, 0);

  v_level := GREATEST(1, FLOOR(v_total_pts::NUMERIC / 100.0)::INT + 1);
  v_next_level_pts := v_level * 100;

  IF v_total_pts >= 10 THEN
    v_badges := array_append(v_badges, 'first_step');
  END IF;
  IF v_streak >= 3 THEN
    v_badges := array_append(v_badges, 'punctual_streak');
  END IF;
  IF COALESCE(v_assignments_count, 0) >= 1 THEN
    v_badges := array_append(v_badges, 'homework_hero');
  END IF;
  IF COALESCE(v_exams_count, 0) >= 1 THEN
    v_badges := array_append(v_badges, 'exam_challenger');
  END IF;
  IF COALESCE(v_high_score_count, 0) >= 1 THEN
    v_badges := array_append(v_badges, 'honor_roll');
  END IF;
  IF COALESCE(v_bonus_points, 0) > 0 THEN
    v_badges := array_append(v_badges, 'star_bonus');
  END IF;
  IF v_total_pts >= 100 THEN
    v_badges := array_append(v_badges, 'centurion');
  END IF;

  RETURN jsonb_build_object(
    'total_points', v_total_pts,
    'level', v_level,
    'next_level_points', v_next_level_pts,
    'attendance_streak', v_streak,
    'attendance_points', v_att_pts,
    'assignment_points', v_assign_pts,
    'exam_points', v_exam_pts,
    'excellence_points', v_excel_pts,
    'bonus_points', COALESCE(v_bonus_points, 0),
    'present_count', COALESCE(v_present, 0),
    'late_count', COALESCE(v_late, 0),
    'absent_count', COALESCE(v_absent, 0),
    'attendance_rate', v_att_rate,
    'assignments_submitted', COALESCE(v_assignments_count, 0),
    'exams_completed', COALESCE(v_exams_count, 0),
    'grades_count', COALESCE(v_grades_count, 0),
    'high_score_count', COALESCE(v_high_score_count, 0),
    'average_grade_pct', v_avg_grade_pct,
    'badges', to_jsonb(v_badges),
    'recent_bonuses', COALESCE(v_recent_bonuses, '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public._compute_student_gamification(UUID) FROM PUBLIC, anon, authenticated;

-- 4. ADMIN ANALYTICS & REPORT RPC
CREATE OR REPLACE FUNCTION public.get_admin_analytics_report(
  p_days INT DEFAULT 30,
  p_group_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_days INT;
  v_since_date DATE;
  v_summary JSONB;
  v_trend JSONB;
  v_groups JSONB;
  v_dist JSONB;
  v_top JSONB;
  v_risk JSONB;
  v_rows JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  v_days := LEAST(365, GREATEST(7, COALESCE(p_days, 30)));
  v_since_date := (NOW() AT TIME ZONE 'Africa/Cairo')::DATE - (v_days - 1);

  -- Summary counts
  SELECT jsonb_build_object(
    'total_students', (
      SELECT COUNT(*)::INT FROM public.students s
      WHERE (p_group_id IS NULL OR s.group_id = p_group_id)
    ),
    'active_students', (
      SELECT COUNT(*)::INT FROM public.students s
      WHERE s.status = 'active' AND (p_group_id IS NULL OR s.group_id = p_group_id)
    ),
    'suspended_students', (
      SELECT COUNT(*)::INT FROM public.students s
      WHERE s.status <> 'active' AND (p_group_id IS NULL OR s.group_id = p_group_id)
    ),
    'total_teachers', (SELECT COUNT(*)::INT FROM public.teachers),
    'total_groups', (
      SELECT COUNT(*)::INT FROM public.groups g
      WHERE (p_group_id IS NULL OR g.id = p_group_id)
    ),
    'total_rooms', (
      SELECT COUNT(*)::INT FROM public.rooms r WHERE r.is_active = TRUE
    ),
    'attendance_rate', (
      SELECT CASE
        WHEN COUNT(*) = 0 THEN NULL
        ELSE ROUND((COUNT(*) FILTER (WHERE a.status IN ('Present', 'Late'))::NUMERIC / COUNT(*)::NUMERIC) * 100.0, 1)
      END
      FROM public.attendance a
      WHERE a.date >= v_since_date
        AND (p_group_id IS NULL OR a.group_id = p_group_id)
    ),
    'average_grade_pct', (
      SELECT ROUND(AVG(CASE WHEN gr.max_score > 0 THEN (gr.score / gr.max_score) * 100.0 END), 1)
      FROM public.grades gr
      JOIN public.students s ON s.id = gr.student_id
      WHERE (p_group_id IS NULL OR gr.group_id = p_group_id OR s.group_id = p_group_id)
    ),
    'assignments_published', (
      SELECT COUNT(*)::INT FROM public.assignments asg
      WHERE (p_group_id IS NULL OR asg.group_id = p_group_id)
    ),
    'assignment_submissions', (
      SELECT COUNT(*)::INT
      FROM public.assignment_submissions sub
      JOIN public.assignments asg ON asg.id = sub.assignment_id
      WHERE (p_group_id IS NULL OR asg.group_id = p_group_id)
    ),
    'online_exams_count', (
      SELECT COUNT(*)::INT FROM public.online_exams oe
      WHERE (p_group_id IS NULL OR oe.group_id = p_group_id)
    ),
    'exam_attempts_submitted', (
      SELECT COUNT(*)::INT
      FROM public.exam_attempts ea
      JOIN public.online_exams oe ON oe.id = ea.exam_id
      WHERE ea.status = 'submitted'
        AND (p_group_id IS NULL OR oe.group_id = p_group_id)
    ),
    'total_bonus_points', (
      SELECT COALESCE(SUM(bp.points), 0)::INT
      FROM public.student_bonus_points bp
      JOIN public.students s ON s.id = bp.student_id
      WHERE (p_group_id IS NULL OR s.group_id = p_group_id OR bp.group_id = p_group_id)
    )
  ) INTO v_summary;

  -- Attendance trend within Cairo window
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', t.date_str,
        'present_count', t.present_count,
        'late_count', t.late_count,
        'absent_count', t.absent_count,
        'total_count', t.total_count,
        'attendance_rate', CASE
          WHEN t.total_count = 0 THEN 0
          ELSE ROUND(((t.present_count + t.late_count)::NUMERIC / t.total_count::NUMERIC) * 100.0, 1)
        END
      )
      ORDER BY t.date_str ASC
    ),
    '[]'::jsonb
  )
  INTO v_trend
  FROM (
    SELECT
      a.date::TEXT AS date_str,
      COUNT(*) FILTER (WHERE a.status = 'Present')::INT AS present_count,
      COUNT(*) FILTER (WHERE a.status = 'Late')::INT AS late_count,
      COUNT(*) FILTER (WHERE a.status = 'Absent')::INT AS absent_count,
      COUNT(*)::INT AS total_count
    FROM public.attendance a
    WHERE a.date >= v_since_date
      AND (p_group_id IS NULL OR a.group_id = p_group_id)
    GROUP BY a.date
  ) t;

  -- Group performance breakdown
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'group_id', gp.id,
        'group_name', gp.name,
        'student_count', gp.student_count,
        'attendance_rate', gp.attendance_rate,
        'average_grade_pct', gp.average_grade_pct
      )
      ORDER BY gp.name ASC
    ),
    '[]'::jsonb
  )
  INTO v_groups
  FROM (
    SELECT
      g.id,
      g.name,
      (SELECT COUNT(*)::INT FROM public.students s WHERE s.group_id = g.id AND s.status = 'active') AS student_count,
      (
        SELECT CASE
          WHEN COUNT(*) = 0 THEN NULL
          ELSE ROUND((COUNT(*) FILTER (WHERE a.status IN ('Present', 'Late'))::NUMERIC / COUNT(*)::NUMERIC) * 100.0, 1)
        END
        FROM public.attendance a
        WHERE a.group_id = g.id AND a.date >= v_since_date
      ) AS attendance_rate,
      (
        SELECT ROUND(AVG(CASE WHEN gr.max_score > 0 THEN (gr.score / gr.max_score) * 100.0 END), 1)
        FROM public.grades gr
        WHERE gr.group_id = g.id
      ) AS average_grade_pct
    FROM public.groups g
    WHERE (p_group_id IS NULL OR g.id = p_group_id)
  ) gp;

  -- Grade distribution
  SELECT jsonb_build_object(
    'excellent_85_plus', COUNT(*) FILTER (WHERE gr.max_score > 0 AND (gr.score / gr.max_score) * 100.0 >= 85.0)::INT,
    'good_70_84', COUNT(*) FILTER (WHERE gr.max_score > 0 AND (gr.score / gr.max_score) * 100.0 >= 70.0 AND (gr.score / gr.max_score) * 100.0 < 85.0)::INT,
    'fair_50_69', COUNT(*) FILTER (WHERE gr.max_score > 0 AND (gr.score / gr.max_score) * 100.0 >= 50.0 AND (gr.score / gr.max_score) * 100.0 < 70.0)::INT,
    'needs_support_below_50', COUNT(*) FILTER (WHERE gr.max_score > 0 AND (gr.score / gr.max_score) * 100.0 < 50.0)::INT
  )
  INTO v_dist
  FROM public.grades gr
  JOIN public.students s ON s.id = gr.student_id
  WHERE (p_group_id IS NULL OR gr.group_id = p_group_id OR s.group_id = p_group_id);

  -- Build full student report rows using deterministic gamification engine
  WITH computed_students AS (
    SELECT
      s.id AS student_id,
      s.full_name AS student_name,
      s.student_code,
      COALESCE(g.name, 'Unassigned') AS group_name,
      s.status,
      public._compute_student_gamification(s.id) AS gam
    FROM public.students s
    LEFT JOIN public.groups g ON g.id = s.group_id
    WHERE (p_group_id IS NULL OR s.group_id = p_group_id)
  ),
  flat_rows AS (
    SELECT
      student_id,
      student_name,
      student_code,
      group_name,
      status,
      (gam ->> 'present_count')::INT AS present_count,
      (gam ->> 'late_count')::INT AS late_count,
      (gam ->> 'absent_count')::INT AS absent_count,
      (gam -> 'attendance_rate') AS attendance_rate_json,
      NULLIF(gam ->> 'attendance_rate', '')::NUMERIC AS attendance_rate_num,
      (gam ->> 'grades_count')::INT AS grades_count,
      (gam -> 'average_grade_pct') AS avg_grade_json,
      NULLIF(gam ->> 'average_grade_pct', '')::NUMERIC AS avg_grade_num,
      (gam ->> 'assignments_submitted')::INT AS assignments_submitted,
      (gam ->> 'exams_completed')::INT AS exams_submitted,
      (gam ->> 'bonus_points')::INT AS bonus_points,
      (gam ->> 'total_points')::INT AS total_points,
      (gam ->> 'level')::INT AS level,
      (gam ->> 'attendance_streak')::INT AS attendance_streak,
      (gam -> 'badges') AS badges
    FROM computed_students
  )
  SELECT
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'student_id', r.student_id,
          'student_name', r.student_name,
          'student_code', r.student_code,
          'group_name', r.group_name,
          'status', r.status,
          'present_count', r.present_count,
          'late_count', r.late_count,
          'absent_count', r.absent_count,
          'attendance_rate', r.attendance_rate_json,
          'grades_count', r.grades_count,
          'average_grade_pct', r.avg_grade_json,
          'assignments_submitted', r.assignments_submitted,
          'exams_submitted', r.exams_submitted,
          'bonus_points', r.bonus_points,
          'total_points', r.total_points,
          'level', r.level,
          'attendance_streak', r.attendance_streak,
          'badges', r.badges
        )
        ORDER BY r.total_points DESC, r.student_name ASC
      )
      FROM flat_rows r
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'student_id', r.student_id,
          'student_name', r.student_name,
          'student_code', r.student_code,
          'group_name', r.group_name,
          'total_points', r.total_points,
          'level', r.level,
          'attendance_streak', r.attendance_streak,
          'attendance_rate', r.attendance_rate_json,
          'average_grade_pct', r.avg_grade_json,
          'bonus_points', r.bonus_points,
          'badges', r.badges
        )
        ORDER BY r.total_points DESC, r.student_name ASC
      )
      FROM (
        SELECT * FROM flat_rows WHERE status = 'active' ORDER BY total_points DESC, student_name ASC LIMIT 10
      ) r
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'student_id', r.student_id,
          'student_name', r.student_name,
          'student_code', r.student_code,
          'group_name', r.group_name,
          'attendance_rate', r.attendance_rate_json,
          'average_grade_pct', r.avg_grade_json,
          'absent_count', r.absent_count
        )
        ORDER BY COALESCE(r.attendance_rate_num, 100) ASC, COALESCE(r.avg_grade_num, 100) ASC, r.student_name ASC
      )
      FROM flat_rows r
      WHERE r.status = 'active'
        AND (
          ((r.present_count + r.late_count + r.absent_count) > 0 AND r.attendance_rate_num < 75.0)
          OR (r.grades_count > 0 AND r.avg_grade_num < 60.0)
        )
    ), '[]'::jsonb)
  INTO v_rows, v_top, v_risk;

  RETURN jsonb_build_object(
    'window_days', v_days,
    'filter_group_id', p_group_id,
    'generated_at', NOW(),
    'summary', v_summary,
    'attendance_trend', v_trend,
    'group_performance', v_groups,
    'grade_distribution', v_dist,
    'top_students', v_top,
    'at_risk_students', v_risk,
    'student_report_rows', v_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_analytics_report(INT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_analytics_report(INT, UUID) TO authenticated;

-- 5. TEACHER SCOPED GROUP ANALYTICS & LEADERBOARD RPC
CREATE OR REPLACE FUNCTION public.get_teacher_group_analytics(
  p_group_id UUID,
  p_days INT DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_teacher_id UUID;
  v_group RECORD;
  v_days INT;
  v_since_date DATE;
  v_summary JSONB;
  v_trend JSONB;
  v_leaderboard JSONB;
  v_risk JSONB;
  v_rows JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF v_role IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'Access denied: Teacher account required.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid;
  IF v_teacher_id IS NULL THEN
    RAISE EXCEPTION 'Access denied: No teacher record linked.' USING ERRCODE = '42501';
  END IF;

  SELECT id, name, teacher_id INTO v_group
  FROM public.groups
  WHERE id = p_group_id;

  IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher_id THEN
    RAISE EXCEPTION 'Access denied: You are not assigned to this group.' USING ERRCODE = '42501';
  END IF;

  v_days := LEAST(365, GREATEST(7, COALESCE(p_days, 30)));
  v_since_date := (NOW() AT TIME ZONE 'Africa/Cairo')::DATE - (v_days - 1);

  SELECT jsonb_build_object(
    'active_students', (SELECT COUNT(*)::INT FROM public.students s WHERE s.group_id = p_group_id AND s.status = 'active'),
    'attendance_rate', (
      SELECT CASE
        WHEN COUNT(*) = 0 THEN NULL
        ELSE ROUND((COUNT(*) FILTER (WHERE a.status IN ('Present', 'Late'))::NUMERIC / COUNT(*)::NUMERIC) * 100.0, 1)
      END
      FROM public.attendance a
      WHERE a.group_id = p_group_id AND a.date >= v_since_date
    ),
    'average_grade_pct', (
      SELECT ROUND(AVG(CASE WHEN gr.max_score > 0 THEN (gr.score / gr.max_score) * 100.0 END), 1)
      FROM public.grades gr
      JOIN public.students s ON s.id = gr.student_id
      WHERE s.group_id = p_group_id AND gr.group_id = p_group_id
    ),
    'assignments_count', (SELECT COUNT(*)::INT FROM public.assignments WHERE group_id = p_group_id),
    'online_exams_count', (SELECT COUNT(*)::INT FROM public.online_exams WHERE group_id = p_group_id),
    'total_bonus_points', (
      SELECT COALESCE(SUM(bp.points), 0)::INT
      FROM public.student_bonus_points bp
      JOIN public.students s ON s.id = bp.student_id
      WHERE s.group_id = p_group_id
    )
  ) INTO v_summary;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', t.date_str,
        'present_count', t.present_count,
        'late_count', t.late_count,
        'absent_count', t.absent_count,
        'total_count', t.total_count,
        'attendance_rate', CASE
          WHEN t.total_count = 0 THEN 0
          ELSE ROUND(((t.present_count + t.late_count)::NUMERIC / t.total_count::NUMERIC) * 100.0, 1)
        END
      )
      ORDER BY t.date_str ASC
    ),
    '[]'::jsonb
  )
  INTO v_trend
  FROM (
    SELECT
      a.date::TEXT AS date_str,
      COUNT(*) FILTER (WHERE a.status = 'Present')::INT AS present_count,
      COUNT(*) FILTER (WHERE a.status = 'Late')::INT AS late_count,
      COUNT(*) FILTER (WHERE a.status = 'Absent')::INT AS absent_count,
      COUNT(*)::INT AS total_count
    FROM public.attendance a
    WHERE a.group_id = p_group_id AND a.date >= v_since_date
    GROUP BY a.date
  ) t;

  WITH computed AS (
    SELECT
      s.id AS student_id,
      s.full_name AS student_name,
      s.student_code,
      s.status,
      public._compute_student_gamification(s.id) AS gam
    FROM public.students s
    WHERE s.group_id = p_group_id
  ),
  flat AS (
    SELECT
      student_id,
      student_name,
      student_code,
      status,
      ROW_NUMBER() OVER (ORDER BY (gam ->> 'total_points')::INT DESC, student_name ASC)::INT AS rank_num,
      (gam ->> 'present_count')::INT AS present_count,
      (gam ->> 'late_count')::INT AS late_count,
      (gam ->> 'absent_count')::INT AS absent_count,
      (gam -> 'attendance_rate') AS attendance_rate_json,
      NULLIF(gam ->> 'attendance_rate', '')::NUMERIC AS attendance_rate_num,
      (gam ->> 'grades_count')::INT AS grades_count,
      (gam -> 'average_grade_pct') AS avg_grade_json,
      NULLIF(gam ->> 'average_grade_pct', '')::NUMERIC AS avg_grade_num,
      (gam ->> 'assignments_submitted')::INT AS assignments_submitted,
      (gam ->> 'exams_completed')::INT AS exams_submitted,
      (gam ->> 'bonus_points')::INT AS bonus_points,
      (gam ->> 'total_points')::INT AS total_points,
      (gam ->> 'level')::INT AS level,
      (gam ->> 'attendance_streak')::INT AS attendance_streak,
      (gam -> 'badges') AS badges
    FROM computed
    WHERE status = 'active'
  )
  SELECT
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'rank', f.rank_num,
          'student_id', f.student_id,
          'student_name', f.student_name,
          'student_code', f.student_code,
          'total_points', f.total_points,
          'level', f.level,
          'attendance_streak', f.attendance_streak,
          'badges', f.badges,
          'attendance_rate', f.attendance_rate_json,
          'average_grade_pct', f.avg_grade_json,
          'bonus_points', f.bonus_points
        )
        ORDER BY f.rank_num ASC
      )
      FROM flat f
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'student_id', f.student_id,
          'student_name', f.student_name,
          'student_code', f.student_code,
          'group_name', v_group.name,
          'attendance_rate', f.attendance_rate_json,
          'average_grade_pct', f.avg_grade_json,
          'absent_count', f.absent_count
        )
        ORDER BY COALESCE(f.attendance_rate_num, 100) ASC, COALESCE(f.avg_grade_num, 100) ASC, f.student_name ASC
      )
      FROM flat f
      WHERE ((f.present_count + f.late_count + f.absent_count) > 0 AND f.attendance_rate_num < 75.0)
         OR (f.grades_count > 0 AND f.avg_grade_num < 60.0)
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'student_id', f.student_id,
          'student_name', f.student_name,
          'student_code', f.student_code,
          'group_name', v_group.name,
          'status', f.status,
          'present_count', f.present_count,
          'late_count', f.late_count,
          'absent_count', f.absent_count,
          'attendance_rate', f.attendance_rate_json,
          'grades_count', f.grades_count,
          'average_grade_pct', f.avg_grade_json,
          'assignments_submitted', f.assignments_submitted,
          'exams_submitted', f.exams_submitted,
          'bonus_points', f.bonus_points,
          'total_points', f.total_points,
          'level', f.level,
          'attendance_streak', f.attendance_streak,
          'badges', f.badges
        )
        ORDER BY f.rank_num ASC
      )
      FROM flat f
    ), '[]'::jsonb)
  INTO v_leaderboard, v_risk, v_rows;

  RETURN jsonb_build_object(
    'group_id', v_group.id,
    'group_name', v_group.name,
    'window_days', v_days,
    'generated_at', NOW(),
    'summary', v_summary,
    'attendance_trend', v_trend,
    'leaderboard', v_leaderboard,
    'at_risk_students', v_risk,
    'student_report_rows', v_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_teacher_group_analytics(UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_teacher_group_analytics(UUID, INT) TO authenticated;

-- 6. ADMIN / ASSIGNED TEACHER AWARD BONUS POINTS RPC
CREATE OR REPLACE FUNCTION public.award_student_bonus_points(
  p_student_id UUID,
  p_points INT,
  p_reason TEXT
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
  v_student RECORD;
  v_group_teacher_id UUID;
  v_reason TEXT;
  v_inserted public.student_bonus_points%ROWTYPE;
  v_gam JSONB;
  v_parent_id UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Student ID is required.' USING ERRCODE = '22023';
  END IF;

  IF p_points IS NULL OR p_points < 1 OR p_points > 500 THEN
    RAISE EXCEPTION 'Bonus points must be between 1 and 500.' USING ERRCODE = '22023';
  END IF;

  v_reason := btrim(COALESCE(p_reason, ''));
  IF char_length(v_reason) < 2 OR char_length(v_reason) > 200 THEN
    RAISE EXCEPTION 'Bonus reason must be between 2 and 200 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;

  SELECT id, user_id, full_name, group_id, status
  INTO v_student
  FROM public.students
  WHERE id = p_student_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_student.status <> 'active' THEN
    RAISE EXCEPTION 'Only active students can receive bonus points.' USING ERRCODE = '22023';
  END IF;

  IF v_role = 'admin' THEN
    NULL;
  ELSIF v_role = 'teacher' THEN
    SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid;
    IF v_teacher_id IS NULL OR v_student.group_id IS NULL THEN
      RAISE EXCEPTION 'Access denied: Teacher is not assigned to this student''s group.' USING ERRCODE = '42501';
    END IF;
    SELECT teacher_id INTO v_group_teacher_id FROM public.groups WHERE id = v_student.group_id;
    IF v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
      RAISE EXCEPTION 'Access denied: Teacher is not assigned to this student''s group.' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Access denied: Only administrators or assigned teachers can award bonus points.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.student_bonus_points (
    student_id,
    group_id,
    awarded_by_user_id,
    points,
    reason
  )
  VALUES (
    v_student.id,
    v_student.group_id,
    v_uid,
    p_points,
    v_reason
  )
  RETURNING * INTO v_inserted;

  v_gam := public._compute_student_gamification(v_student.id);

  IF v_student.user_id IS NOT NULL THEN
    PERFORM public._emit_notification(
      v_student.user_id,
      'bonus_points',
      format('+%s Bonus Points Awarded', p_points),
      format('حصلت على +%s نقطة مكافأة', p_points),
      format('Reason: %s (Total: %s pts)', v_reason, (v_gam ->> 'total_points')),
      format('السبب: %s (الإجمالي: %s نقطة)', v_reason, (v_gam ->> 'total_points')),
      v_student.id,
      v_inserted.id,
      NULL
    );
  END IF;

  FOR v_parent_id IN
    SELECT parent_id FROM public.parent_student_links WHERE student_id = v_student.id
  LOOP
    PERFORM public._emit_notification(
      v_parent_id,
      'bonus_points',
      format('%s earned +%s bonus points', v_student.full_name, p_points),
      format('حصل %s على +%s نقطة مكافأة', v_student.full_name, p_points),
      format('Reason: %s (Total: %s pts)', v_reason, (v_gam ->> 'total_points')),
      format('السبب: %s (الإجمالي: %s نقطة)', v_reason, (v_gam ->> 'total_points')),
      v_student.id,
      v_inserted.id,
      NULL
    );
  END LOOP;

  RETURN jsonb_build_object(
    'id', v_inserted.id,
    'student_id', v_inserted.student_id,
    'group_id', v_inserted.group_id,
    'points', v_inserted.points,
    'reason', v_inserted.reason,
    'created_at', v_inserted.created_at,
    'student_total_points', (v_gam ->> 'total_points')::INT,
    'student_level', (v_gam ->> 'level')::INT
  );
END;
$$;

REVOKE ALL ON FUNCTION public.award_student_bonus_points(UUID, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.award_student_bonus_points(UUID, INT, TEXT) TO authenticated;

-- 7. STUDENT GAMIFICATION PROFILE & PRIVACY-MASKED GROUP LEADERBOARD
CREATE OR REPLACE FUNCTION public.get_student_gamification_profile()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_student RECORD;
  v_group_name TEXT := NULL;
  v_gam JSONB;
  v_my_rank INT := NULL;
  v_leaderboard JSONB := '[]'::jsonb;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Access denied: Student account required.' USING ERRCODE = '42501';
  END IF;

  SELECT s.id, s.full_name, s.student_code, s.group_id, s.status
  INTO v_student
  FROM public.students s
  WHERE s.user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile is not linked yet.' USING ERRCODE = '42501';
  END IF;

  IF v_student.group_id IS NOT NULL THEN
    SELECT name INTO v_group_name FROM public.groups WHERE id = v_student.group_id;
  END IF;

  v_gam := public._compute_student_gamification(v_student.id);

  -- Only expose privacy-masked Top 5 peers from the student's CURRENT active group
  IF v_student.group_id IS NOT NULL AND v_student.status = 'active' THEN
    WITH ranked_peers AS (
      SELECT
        peer.id AS peer_id,
        ROW_NUMBER() OVER (
          ORDER BY (peer.gam ->> 'total_points')::INT DESC, peer.full_name ASC
        )::INT AS rank_num,
        CASE
          WHEN peer.id = v_student.id THEN peer.full_name
          ELSE
            split_part(btrim(peer.full_name), ' ', 1) ||
            CASE
              WHEN btrim(split_part(btrim(peer.full_name), ' ', 2)) <> ''
              THEN ' ' || upper(left(btrim(split_part(btrim(peer.full_name), ' ', 2)), 1)) || '.'
              ELSE ''
            END
        END AS display_label,
        (peer.gam ->> 'total_points')::INT AS total_points,
        (peer.gam ->> 'level')::INT AS level,
        jsonb_array_length(peer.gam -> 'badges')::INT AS badges_count,
        (peer.id = v_student.id) AS is_current_student
      FROM (
        SELECT
          s2.id,
          s2.full_name,
          public._compute_student_gamification(s2.id) AS gam
        FROM public.students s2
        WHERE s2.group_id = v_student.group_id
          AND s2.status = 'active'
      ) peer
    )
    SELECT
      (SELECT rp.rank_num FROM ranked_peers rp WHERE rp.is_current_student LIMIT 1),
      COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'rank', top_rp.rank_num,
            'display_label', top_rp.display_label,
            'total_points', top_rp.total_points,
            'level', top_rp.level,
            'badges_count', top_rp.badges_count,
            'is_current_student', top_rp.is_current_student
          )
          ORDER BY top_rp.rank_num ASC
        )
        FROM (SELECT * FROM ranked_peers ORDER BY rank_num ASC LIMIT 5) top_rp
      ), '[]'::jsonb)
    INTO v_my_rank, v_leaderboard;
  END IF;

  RETURN jsonb_build_object(
    'student_id', v_student.id,
    'student_name', v_student.full_name,
    'student_code', v_student.student_code,
    'group_id', v_student.group_id,
    'group_name', v_group_name,
    'gamification', v_gam,
    'my_rank', v_my_rank,
    'group_leaderboard', COALESCE(v_leaderboard, '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_gamification_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_gamification_profile() TO authenticated;

-- 8. PARENT CHILD GAMIFICATION VIEW (NO PEER DATA)
CREATE OR REPLACE FUNCTION public.get_parent_child_gamification(
  p_student_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_student RECORD;
  v_group_name TEXT := NULL;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Student ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF v_role IS DISTINCT FROM 'parent' THEN
    RAISE EXCEPTION 'Access denied: Parent account required.' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.parent_student_links psl
    WHERE psl.parent_id = v_uid
      AND psl.student_id = p_student_id
  ) THEN
    RAISE EXCEPTION 'Access denied: You are not linked to this student.' USING ERRCODE = '42501';
  END IF;

  SELECT s.id, s.full_name, s.student_code, s.group_id
  INTO v_student
  FROM public.students s
  WHERE s.id = p_student_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_student.group_id IS NOT NULL THEN
    SELECT name INTO v_group_name FROM public.groups WHERE id = v_student.group_id;
  END IF;

  RETURN jsonb_build_object(
    'student_id', v_student.id,
    'student_name', v_student.full_name,
    'student_code', v_student.student_code,
    'group_name', v_group_name,
    'gamification', public._compute_student_gamification(v_student.id)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_parent_child_gamification(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_parent_child_gamification(UUID) TO authenticated;
