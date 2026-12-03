-- =========================================================================
-- EduTrack Migration (2026-11-30)
-- Allow Admin to extend a class session's end_time (e.g. +10 / +30 min)
-- and immediately notify parents of enrolled students in that group.
-- =========================================================================

CREATE OR REPLACE FUNCTION public.admin_extend_class_session_and_notify(
  p_session_id UUID,
  p_new_end_time TIME,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_session RECORD;
  v_group_name TEXT;
  v_old_end_text TEXT;
  v_new_end_text TEXT;
  v_reason TEXT;
  v_notified_count INT := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required.' USING ERRCODE = '42501';
  END IF;

  IF p_session_id IS NULL OR p_new_end_time IS NULL THEN
    RAISE EXCEPTION 'Session ID and new end time are required.' USING ERRCODE = '22023';
  END IF;

  SELECT id, group_id, start_time, end_time
  INTO v_session
  FROM public.class_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Class session not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_new_end_time <= v_session.start_time THEN
    RAISE EXCEPTION 'New end time must be after session start time.' USING ERRCODE = '22023';
  END IF;

  v_old_end_text := to_char(v_session.end_time, 'HH24:MI');
  v_new_end_text := to_char(p_new_end_time, 'HH24:MI');
  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');

  UPDATE public.class_sessions
  SET end_time = p_new_end_time,
      updated_at = NOW()
  WHERE id = p_session_id;

  SELECT name INTO v_group_name FROM public.groups WHERE id = v_session.group_id;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    WITH parent_targets AS (
      SELECT DISTINCT psl.parent_id, MIN(s.id::text)::uuid AS sample_student_id
      FROM public.parent_student_links psl
      JOIN public.students s ON s.id = psl.student_id
      WHERE COALESCE(s.status, 'active') = 'active'
        AND public.is_student_enrolled_in_group(s.id, v_session.group_id)
      GROUP BY psl.parent_id
    ),
    ins AS (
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
        pt.parent_id,
        'announcement',
        'Session End Time Extended',
        'تمديد موعد انتهاء الحصة',
        format(
          '%s session will end at %s instead of %s%s',
          COALESCE(v_group_name, 'Class'),
          v_new_end_text,
          v_old_end_text,
          CASE WHEN v_reason IS NOT NULL THEN ' — ' || v_reason ELSE '' END
        ),
        format(
          'تم تعديل موعد انتهاء حصة %s لتنتهي الساعة %s بدلاً من %s%s',
          COALESCE(v_group_name, 'المجموعة'),
          v_new_end_text,
          v_old_end_text,
          CASE WHEN v_reason IS NOT NULL THEN ' — ' || v_reason ELSE '' END
        ),
        pt.sample_student_id,
        p_session_id,
        format('session_extend_%s_%s_%s', p_session_id, pt.parent_id, extract(epoch from clock_timestamp())::bigint)
      FROM parent_targets pt
      RETURNING recipient_user_id
    )
    SELECT COUNT(*) INTO v_notified_count FROM ins;

    INSERT INTO public.notification_markers (user_id, revision_at)
    SELECT DISTINCT psl.parent_id, NOW()
    FROM public.parent_student_links psl
    JOIN public.students s ON s.id = psl.student_id
    WHERE COALESCE(s.status, 'active') = 'active'
      AND public.is_student_enrolled_in_group(s.id, v_session.group_id)
    ON CONFLICT (user_id) DO UPDATE SET revision_at = EXCLUDED.revision_at;
  END IF;

  RETURN jsonb_build_object(
    'session_id', p_session_id,
    'old_end_time', v_old_end_text,
    'new_end_time', v_new_end_text,
    'notified_parents', v_notified_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_extend_class_session_and_notify(UUID, TIME, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_extend_class_session_and_notify(UUID, TIME, TEXT) TO authenticated;
