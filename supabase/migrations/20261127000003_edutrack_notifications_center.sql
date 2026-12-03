-- =========================================================================
-- EduTrack Batch 2 Migration (2026-11-27)
-- Real-Time Notifications Center, Automatic Event Triggers & Privacy Markers
--
-- Security & Privacy Guarantees:
-- 1. All notifications are scoped strictly to recipient_user_id = auth.uid().
-- 2. Direct table SELECT/INSERT/UPDATE/DELETE on public.notifications are
--    revoked from PUBLIC, anon, and authenticated; all access goes through
--    SECURITY DEFINER RPCs.
-- 3. Realtime publication exposes ONLY public.notification_markers(user_id,
--    revision_at) protected by RLS (user_id = auth.uid()), never notification
--    content or student details.
-- 4. Duplicate alerts are prevented cleanly via partial unique dedupe_key.
-- =========================================================================

-- 1. NOTIFICATIONS TABLE
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (
    category IN (
      'attendance_present',
      'attendance_late',
      'attendance_absent',
      'grade_posted',
      'assignment_new',
      'assignment_due_soon',
      'exam_scheduled'
    )
  ),
  title_en TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  body_en TEXT NOT NULL,
  body_ar TEXT NOT NULL,
  related_student_id UUID REFERENCES public.students(id) ON DELETE CASCADE,
  related_entity_id UUID,
  dedupe_key TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_recipient_dedupe
  ON public.notifications (recipient_user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_recent
  ON public.notifications (recipient_user_id, is_read, created_at DESC, id DESC);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon, authenticated;

-- 2. PRIVACY-SAFE REALTIME MARKERS TABLE
CREATE TABLE IF NOT EXISTS public.notification_markers (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  revision_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.notification_markers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.notification_markers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.notification_markers TO authenticated;

DROP POLICY IF EXISTS notification_markers_select_own ON public.notification_markers;
CREATE POLICY notification_markers_select_own
  ON public.notification_markers
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'notification_markers'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notification_markers;
    END IF;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;

-- 3. INTERNAL EMIT HELPER (NEVER EXPOSED TO CLIENTS)
CREATE OR REPLACE FUNCTION public._emit_notification(
  p_recipient_user_id UUID,
  p_category TEXT,
  p_title_en TEXT,
  p_title_ar TEXT,
  p_body_en TEXT,
  p_body_ar TEXT,
  p_related_student_id UUID DEFAULT NULL,
  p_related_entity_id UUID DEFAULT NULL,
  p_dedupe_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF p_recipient_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_dedupe_key IS NOT NULL AND btrim(p_dedupe_key) <> '' THEN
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
      p_recipient_user_id,
      p_category,
      p_title_en,
      p_title_ar,
      p_body_en,
      p_body_ar,
      p_related_student_id,
      p_related_entity_id,
      btrim(p_dedupe_key)
    )
    ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING id INTO v_id;
  ELSE
    INSERT INTO public.notifications (
      recipient_user_id,
      category,
      title_en,
      title_ar,
      body_en,
      body_ar,
      related_student_id,
      related_entity_id
    )
    VALUES (
      p_recipient_user_id,
      p_category,
      p_title_en,
      p_title_ar,
      p_body_en,
      p_body_ar,
      p_related_student_id,
      p_related_entity_id
    )
    RETURNING id INTO v_id;
  END IF;

  IF v_id IS NOT NULL THEN
    INSERT INTO public.notification_markers (user_id, revision_at)
    VALUES (p_recipient_user_id, NOW())
    ON CONFLICT (user_id) DO UPDATE
      SET revision_at = EXCLUDED.revision_at;
  END IF;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public._emit_notification(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- 4. AUTOMATIC EVENT TRIGGERS
-- A. Attendance Check-In / Late / Absence Alerts (Student + Linked Parents)
CREATE OR REPLACE FUNCTION public.notify_attendance_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_student RECORD;
  v_parent RECORD;
  v_cat TEXT;
  v_time_str TEXT;
  v_title_en TEXT;
  v_title_ar TEXT;
  v_body_en TEXT;
  v_body_ar TEXT;
  v_dedupe TEXT;
BEGIN
  IF NEW.status NOT IN ('Present', 'Late', 'Absent') THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;

  SELECT id, full_name, user_id INTO v_student
  FROM public.students
  WHERE id = NEW.student_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_time_str := CASE
    WHEN NEW.check_in_time IS NOT NULL THEN substring(NEW.check_in_time::TEXT from 1 for 5)
    ELSE NULL
  END;
  v_dedupe := 'att:' || NEW.id::TEXT || ':' || NEW.status::TEXT;

  IF NEW.status = 'Present' THEN
    v_cat := 'attendance_present';
    v_title_en := format('%s checked in', v_student.full_name);
    v_title_ar := format('وصول %s إلى السنتر', v_student.full_name);
    IF v_time_str IS NOT NULL THEN
      v_body_en := format('%s was marked Present on %s at %s.', v_student.full_name, NEW.date, v_time_str);
      v_body_ar := format('تم تسجيل حضور %s يوم %s الساعة %s.', v_student.full_name, NEW.date, v_time_str);
    ELSE
      v_body_en := format('%s was marked Present on %s.', v_student.full_name, NEW.date);
      v_body_ar := format('تم تسجيل حضور %s يوم %s.', v_student.full_name, NEW.date);
    END IF;
  ELSIF NEW.status = 'Late' THEN
    v_cat := 'attendance_late';
    v_title_en := format('%s arrived late', v_student.full_name);
    v_title_ar := format('تأخر %s عن الحصة', v_student.full_name);
    IF v_time_str IS NOT NULL THEN
      v_body_en := format('%s was marked Late on %s at %s.', v_student.full_name, NEW.date, v_time_str);
      v_body_ar := format('تم تسجيل تأخر %s يوم %s الساعة %s.', v_student.full_name, NEW.date, v_time_str);
    ELSE
      v_body_en := format('%s was marked Late on %s.', v_student.full_name, NEW.date);
      v_body_ar := format('تم تسجيل تأخر %s يوم %s.', v_student.full_name, NEW.date);
    END IF;
  ELSE
    v_cat := 'attendance_absent';
    v_title_en := format('%s marked absent', v_student.full_name);
    v_title_ar := format('غياب %s عن الحصة', v_student.full_name);
    v_body_en := format('%s was marked Absent on %s.', v_student.full_name, NEW.date);
    v_body_ar := format('تم تسجيل غياب %s يوم %s.', v_student.full_name, NEW.date);
  END IF;

  IF v_student.user_id IS NOT NULL THEN
    PERFORM public._emit_notification(
      v_student.user_id, v_cat, v_title_en, v_title_ar, v_body_en, v_body_ar,
      v_student.id, NEW.id, v_dedupe
    );
  END IF;

  FOR v_parent IN
    SELECT DISTINCT psl.parent_id
    FROM public.parent_student_links psl
    WHERE psl.student_id = v_student.id
  LOOP
    PERFORM public._emit_notification(
      v_parent.parent_id, v_cat, v_title_en, v_title_ar, v_body_en, v_body_ar,
      v_student.id, NEW.id, v_dedupe
    );
  END LOOP;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_notify_attendance_event ON public.attendance;
CREATE TRIGGER tr_notify_attendance_event
AFTER INSERT OR UPDATE OF status ON public.attendance
FOR EACH ROW
EXECUTE FUNCTION public.notify_attendance_event();

-- B. Grade Posted / Updated Alerts (Student + Linked Parents)
CREATE OR REPLACE FUNCTION public.notify_grade_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_student RECORD;
  v_parent RECORD;
  v_title_en TEXT;
  v_title_ar TEXT;
  v_body_en TEXT;
  v_body_ar TEXT;
  v_dedupe TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.score IS NOT DISTINCT FROM OLD.score AND NEW.max_score IS NOT DISTINCT FROM OLD.max_score THEN
    RETURN NULL;
  END IF;

  SELECT id, full_name, user_id INTO v_student
  FROM public.students
  WHERE id = NEW.student_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_title_en := format('New grade: %s', NEW.assessment_title);
  v_title_ar := format('درجة جديدة: %s', NEW.assessment_title);
  v_body_en := format('%s scored %s / %s on "%s".', v_student.full_name, NEW.score, NEW.max_score, NEW.assessment_title);
  v_body_ar := format('حصل %s على %s / %s في "%s".', v_student.full_name, NEW.score, NEW.max_score, NEW.assessment_title);
  v_dedupe := 'grade:' || NEW.id::TEXT || ':' || NEW.score::TEXT || ':' || NEW.max_score::TEXT;

  IF v_student.user_id IS NOT NULL THEN
    PERFORM public._emit_notification(
      v_student.user_id, 'grade_posted', v_title_en, v_title_ar, v_body_en, v_body_ar,
      v_student.id, NEW.id, v_dedupe
    );
  END IF;

  FOR v_parent IN
    SELECT DISTINCT psl.parent_id
    FROM public.parent_student_links psl
    WHERE psl.student_id = v_student.id
  LOOP
    PERFORM public._emit_notification(
      v_parent.parent_id, 'grade_posted', v_title_en, v_title_ar, v_body_en, v_body_ar,
      v_student.id, NEW.id, v_dedupe
    );
  END LOOP;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_notify_grade_event ON public.grades;
CREATE TRIGGER tr_notify_grade_event
AFTER INSERT OR UPDATE OF score, max_score ON public.grades
FOR EACH ROW
EXECUTE FUNCTION public.notify_grade_event();

-- C. New Assignment Published Alerts (Active Students in Group + Linked Parents)
CREATE OR REPLACE FUNCTION public.notify_assignment_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_group_name TEXT;
  v_due_str TEXT;
  v_student RECORD;
  v_parent RECORD;
  v_title_en TEXT;
  v_title_ar TEXT;
  v_body_en TEXT;
  v_body_ar TEXT;
  v_dedupe TEXT;
BEGIN
  SELECT name INTO v_group_name FROM public.groups WHERE id = NEW.group_id;
  v_group_name := COALESCE(v_group_name, 'Group');
  v_due_str := to_char(NEW.due_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');

  FOR v_student IN
    SELECT id, full_name, user_id
    FROM public.students
    WHERE group_id = NEW.group_id
      AND status = 'active'
  LOOP
    v_title_en := format('New assignment: %s', NEW.title);
    v_title_ar := format('واجب جديد: %s', NEW.title);
    v_body_en := format('%s (%s) — due %s Cairo time.', NEW.title, v_group_name, v_due_str);
    v_body_ar := format('%s (%s) — موعد التسليم %s بتوقيت القاهرة (%s).', NEW.title, v_group_name, v_due_str, v_student.full_name);
    v_dedupe := 'assign:' || NEW.id::TEXT || ':' || v_student.id::TEXT;

    IF v_student.user_id IS NOT NULL THEN
      PERFORM public._emit_notification(
        v_student.user_id, 'assignment_new', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, NEW.id, v_dedupe
      );
    END IF;

    FOR v_parent IN
      SELECT DISTINCT psl.parent_id
      FROM public.parent_student_links psl
      WHERE psl.student_id = v_student.id
    LOOP
      PERFORM public._emit_notification(
        v_parent.parent_id, 'assignment_new', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, NEW.id, v_dedupe
      );
    END LOOP;
  END LOOP;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_notify_assignment_event ON public.assignments;
CREATE TRIGGER tr_notify_assignment_event
AFTER INSERT ON public.assignments
FOR EACH ROW
EXECUTE FUNCTION public.notify_assignment_event();

-- 5. CLIENT-FACING NOTIFICATIONS RPCS
CREATE OR REPLACE FUNCTION public.get_my_notifications(
  p_limit INT DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_limit INT;
  v_due RECORD;
  v_due_str TEXT;
  v_unread_count INT;
  v_items JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100);

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;

  -- Sync 48-hour assignment due-soon alerts cleanly via dedupe_key
  IF v_role = 'student' THEN
    FOR v_due IN
      SELECT a.id AS assignment_id, a.title, a.due_at, g.name AS group_name, s.id AS student_id, s.full_name
      FROM public.students s
      JOIN public.groups g ON g.id = s.group_id
      JOIN public.assignments a ON a.group_id = s.group_id
      WHERE s.user_id = v_uid
        AND s.status = 'active'
        AND a.due_at > NOW()
        AND a.due_at <= NOW() + INTERVAL '48 hours'
        AND NOT EXISTS (
          SELECT 1 FROM public.assignment_submissions sub
          WHERE sub.assignment_id = a.id AND sub.student_id = s.id
        )
    LOOP
      v_due_str := to_char(v_due.due_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');
      PERFORM public._emit_notification(
        v_uid,
        'assignment_due_soon',
        format('Due soon: %s', v_due.title),
        format('يقترب موعد تسليم: %s', v_due.title),
        format('Assignment "%s" (%s) is due at %s Cairo time.', v_due.title, v_due.group_name, v_due_str),
        format('الواجب "%s" (%s) ينتهي تسليمه الساعة %s بتوقيت القاهرة.', v_due.title, v_due.group_name, v_due_str),
        v_due.student_id,
        v_due.assignment_id,
        'due48:' || v_due.assignment_id::TEXT || ':' || v_due.student_id::TEXT
      );
    END LOOP;
  ELSIF v_role = 'parent' THEN
    FOR v_due IN
      SELECT a.id AS assignment_id, a.title, a.due_at, g.name AS group_name, s.id AS student_id, s.full_name
      FROM public.parent_student_links psl
      JOIN public.students s ON s.id = psl.student_id
      JOIN public.groups g ON g.id = s.group_id
      JOIN public.assignments a ON a.group_id = s.group_id
      WHERE psl.parent_id = v_uid
        AND s.status = 'active'
        AND a.due_at > NOW()
        AND a.due_at <= NOW() + INTERVAL '48 hours'
        AND NOT EXISTS (
          SELECT 1 FROM public.assignment_submissions sub
          WHERE sub.assignment_id = a.id AND sub.student_id = s.id
        )
    LOOP
      v_due_str := to_char(v_due.due_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');
      PERFORM public._emit_notification(
        v_uid,
        'assignment_due_soon',
        format('Due soon for %s: %s', v_due.full_name, v_due.title),
        format('واجب قريب لـ %s: %s', v_due.full_name, v_due.title),
        format('%s has not submitted "%s" (%s), due %s Cairo time.', v_due.full_name, v_due.title, v_due.group_name, v_due_str),
        format('لم يسلّم %s واجب "%s" (%s) وموعده %s بتوقيت القاهرة.', v_due.full_name, v_due.title, v_due.group_name, v_due_str),
        v_due.student_id,
        v_due.assignment_id,
        'due48:' || v_due.assignment_id::TEXT || ':' || v_due.student_id::TEXT
      );
    END LOOP;
  END IF;

  SELECT COUNT(*)::INT INTO v_unread_count
  FROM public.notifications
  WHERE recipient_user_id = v_uid
    AND is_read = FALSE;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', n.id,
        'category', n.category,
        'title_en', n.title_en,
        'title_ar', n.title_ar,
        'body_en', n.body_en,
        'body_ar', n.body_ar,
        'related_student_id', n.related_student_id,
        'related_entity_id', n.related_entity_id,
        'is_read', n.is_read,
        'read_at', n.read_at,
        'created_at', n.created_at
      )
      ORDER BY n.created_at DESC, n.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM (
    SELECT *
    FROM public.notifications
    WHERE recipient_user_id = v_uid
    ORDER BY created_at DESC, id DESC
    LIMIT v_limit
  ) n;

  RETURN jsonb_build_object(
    'unread_count', COALESCE(v_unread_count, 0),
    'notifications', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_notifications(INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_notifications(INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_notification_read(
  p_notification_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_updated_id UUID;
  v_unread_count INT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_notification_id IS NULL THEN
    RAISE EXCEPTION 'Notification ID is required.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.notifications
  SET is_read = TRUE,
      read_at = COALESCE(read_at, NOW())
  WHERE id = p_notification_id
    AND recipient_user_id = v_uid
  RETURNING id INTO v_updated_id;

  IF v_updated_id IS NULL THEN
    RAISE EXCEPTION 'Notification not found for the authenticated user.' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.notification_markers (user_id, revision_at)
  VALUES (v_uid, NOW())
  ON CONFLICT (user_id) DO UPDATE
    SET revision_at = EXCLUDED.revision_at;

  SELECT COUNT(*)::INT INTO v_unread_count
  FROM public.notifications
  WHERE recipient_user_id = v_uid
    AND is_read = FALSE;

  RETURN jsonb_build_object(
    'id', v_updated_id,
    'is_read', TRUE,
    'unread_count', COALESCE(v_unread_count, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mark_notification_read(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_all_notifications_read()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_count INT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.notifications
  SET is_read = TRUE,
      read_at = COALESCE(read_at, NOW())
  WHERE recipient_user_id = v_uid
    AND is_read = FALSE;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count > 0 THEN
    INSERT INTO public.notification_markers (user_id, revision_at)
    VALUES (v_uid, NOW())
    ON CONFLICT (user_id) DO UPDATE
      SET revision_at = EXCLUDED.revision_at;
  END IF;

  RETURN jsonb_build_object(
    'updated_count', v_count,
    'unread_count', 0
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated;

CREATE OR REPLACE FUNCTION public.publish_exam_schedule_notification(
  p_group_id UUID,
  p_exam_title TEXT,
  p_exam_date TIMESTAMPTZ,
  p_details TEXT DEFAULT NULL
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
  v_group RECORD;
  v_title TEXT;
  v_details TEXT;
  v_when_str TEXT;
  v_student RECORD;
  v_parent RECORD;
  v_notified_count INT := 0;
  v_entity_id UUID := gen_random_uuid();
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

  v_title := btrim(COALESCE(p_exam_title, ''));
  IF char_length(v_title) < 2 OR char_length(v_title) > 160 THEN
    RAISE EXCEPTION 'Exam title must be between 2 and 160 characters.' USING ERRCODE = '22023';
  END IF;

  IF p_exam_date IS NULL THEN
    RAISE EXCEPTION 'Exam date and time are required.' USING ERRCODE = '22023';
  END IF;

  v_details := NULLIF(btrim(COALESCE(p_details, '')), '');

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied: Verified account profile required.' USING ERRCODE = '42501';
  END IF;

  SELECT id, name, teacher_id INTO v_group
  FROM public.groups
  WHERE id = p_group_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target class group not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_role = 'admin' THEN
    NULL;
  ELSIF v_role = 'teacher' THEN
    SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid FOR SHARE;
    IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_teacher_id THEN
      RAISE EXCEPTION 'Access denied: You are not currently assigned to this group.' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unauthorized: Only administrators or assigned teachers can publish exam alerts.' USING ERRCODE = '42501';
  END IF;

  v_when_str := to_char(p_exam_date AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');

  FOR v_student IN
    SELECT id, full_name, user_id
    FROM public.students
    WHERE group_id = p_group_id
      AND status = 'active'
  LOOP
    v_title_en := format('Upcoming exam: %s', v_title);
    v_title_ar := format('موعد امتحان قادم: %s', v_title);
    v_body_en := format('%s (%s) on %s Cairo time%s.', v_title, v_group.name, v_when_str, COALESCE(' — ' || v_details, ''));
    v_body_ar := format('امتحان "%s" (%s) بتاريخ %s بتوقيت القاهرة لـ %s%s.', v_title, v_group.name, v_when_str, v_student.full_name, COALESCE(' — ' || v_details, ''));

    IF v_student.user_id IS NOT NULL THEN
      IF public._emit_notification(
        v_student.user_id, 'exam_scheduled', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, v_entity_id, 'exam:' || v_entity_id::TEXT || ':' || v_student.id::TEXT
      ) IS NOT NULL THEN
        v_notified_count := v_notified_count + 1;
      END IF;
    END IF;

    FOR v_parent IN
      SELECT DISTINCT psl.parent_id
      FROM public.parent_student_links psl
      WHERE psl.student_id = v_student.id
    LOOP
      IF public._emit_notification(
        v_parent.parent_id, 'exam_scheduled', v_title_en, v_title_ar, v_body_en, v_body_ar,
        v_student.id, v_entity_id, 'exam:' || v_entity_id::TEXT || ':' || v_student.id::TEXT
      ) IS NOT NULL THEN
        v_notified_count := v_notified_count + 1;
      END IF;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'group_id', p_group_id,
    'notified_count', v_notified_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.publish_exam_schedule_notification(UUID, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_exam_schedule_notification(UUID, TEXT, TIMESTAMPTZ, TEXT) TO authenticated;
