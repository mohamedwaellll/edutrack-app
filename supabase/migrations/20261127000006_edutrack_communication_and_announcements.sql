-- =========================================================================
-- EduTrack Batch 5 Migration (2026-11-27)
-- 1. Notifications category extension (`direct_message`, `announcement`)
-- 2. Announcements Table + Scope Isolation (`public.announcements`)
-- 3. 1-on-1 & Parent-Center Direct Threads & Messages
-- 4. Private Storage Bucket `communication-attachments` + RLS
-- 5. Strict SECURITY DEFINER RPCs for Messaging, Announcements & Attachments
-- =========================================================================

-- 1. EXTEND NOTIFICATIONS CATEGORY CONSTRAINT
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
          'bonus_points',
          'direct_message',
          'announcement'
        )
      );
  END IF;
END $$;

-- 2. ANNOUNCEMENTS TABLE
CREATE TABLE IF NOT EXISTS public.announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  author_role public.user_role NOT NULL CHECK (author_role IN ('admin', 'teacher')),
  scope TEXT NOT NULL CHECK (scope IN ('all', 'teachers', 'students', 'parents', 'group')),
  group_id UUID REFERENCES public.groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 160),
  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 2 AND 2000),
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  attachment_bucket_id TEXT,
  attachment_object_path TEXT UNIQUE,
  attachment_file_name TEXT,
  attachment_file_size_bytes BIGINT CHECK (
    attachment_file_size_bytes IS NULL
    OR (attachment_file_size_bytes > 0 AND attachment_file_size_bytes <= 10485760)
  ),
  attachment_mime_type TEXT CHECK (
    attachment_mime_type IS NULL
    OR attachment_mime_type IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_announcements_scope_group CHECK (
    (scope = 'group' AND group_id IS NOT NULL)
    OR (scope <> 'group' AND group_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_announcements_pin_created
  ON public.announcements (is_pinned DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_announcements_scope_group
  ON public.announcements (scope, group_id, created_at DESC);

ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins have full access to announcements" ON public.announcements;
CREATE POLICY "Admins have full access to announcements"
ON public.announcements FOR ALL
USING (public.is_admin())
WITH CHECK (public.is_admin());

REVOKE ALL ON TABLE public.announcements FROM PUBLIC, anon, authenticated;

-- 3. DIRECT THREADS & DIRECT MESSAGES TABLES
CREATE TABLE IF NOT EXISTS public.direct_threads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_a_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  participant_b_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_direct_threads_order CHECK (participant_a_id < participant_b_id),
  CONSTRAINT uq_direct_threads_pair UNIQUE (participant_a_id, participant_b_id)
);

CREATE INDEX IF NOT EXISTS idx_direct_threads_part_a
  ON public.direct_threads (participant_a_id, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_direct_threads_part_b
  ON public.direct_threads (participant_b_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS public.direct_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id UUID NOT NULL REFERENCES public.direct_threads(id) ON DELETE CASCADE,
  sender_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body TEXT,
  attachment_bucket_id TEXT,
  attachment_object_path TEXT UNIQUE,
  attachment_file_name TEXT,
  attachment_file_size_bytes BIGINT CHECK (
    attachment_file_size_bytes IS NULL
    OR (attachment_file_size_bytes > 0 AND attachment_file_size_bytes <= 10485760)
  ),
  attachment_mime_type TEXT CHECK (
    attachment_mime_type IS NULL
    OR attachment_mime_type IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')
  ),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT chk_direct_messages_content CHECK (
    (body IS NOT NULL AND char_length(btrim(body)) BETWEEN 1 AND 1500)
    OR attachment_object_path IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_direct_messages_thread_created
  ON public.direct_messages (thread_id, created_at ASC);

ALTER TABLE public.direct_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.direct_messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.direct_threads FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.direct_messages FROM PUBLIC, anon, authenticated;

-- 4. INTERNAL AUTHORIZATION HELPERS (NEVER EXPOSED TO CLIENTS)
CREATE OR REPLACE FUNCTION public._can_user_view_announcement(
  p_uid UUID,
  p_ann_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_role public.user_role;
  v_ann RECORD;
BEGIN
  IF p_uid IS NULL OR p_ann_id IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = p_uid;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  SELECT id, author_user_id, scope, group_id
  INTO v_ann
  FROM public.announcements
  WHERE id = p_ann_id;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF v_role = 'admin' OR v_ann.author_user_id = p_uid THEN
    RETURN TRUE;
  END IF;

  IF v_role = 'teacher' THEN
    IF v_ann.scope IN ('all', 'teachers') THEN
      RETURN TRUE;
    ELSIF v_ann.scope = 'group' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.groups g
        JOIN public.teachers t ON t.id = g.teacher_id
        WHERE g.id = v_ann.group_id
          AND t.user_id = p_uid
      );
    END IF;
    RETURN FALSE;
  END IF;

  IF v_role = 'student' THEN
    IF v_ann.scope = 'all' OR v_ann.scope = 'students' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.students s
        WHERE s.user_id = p_uid
          AND s.status = 'active'
      );
    ELSIF v_ann.scope = 'group' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.students s
        WHERE s.user_id = p_uid
          AND s.status = 'active'
          AND s.group_id = v_ann.group_id
      );
    END IF;
    RETURN FALSE;
  END IF;

  IF v_role = 'parent' THEN
    IF v_ann.scope IN ('all', 'parents') THEN
      RETURN TRUE;
    ELSIF v_ann.scope = 'group' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.parent_student_links psl
        JOIN public.students s ON s.id = psl.student_id
        WHERE psl.parent_id = p_uid
          AND s.status = 'active'
          AND s.group_id = v_ann.group_id
      );
    END IF;
    RETURN FALSE;
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public._can_user_view_announcement(UUID, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._can_users_message(
  p_uid_1 UUID,
  p_uid_2 UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_r1 public.user_role;
  v_r2 public.user_role;
  v_teacher_uid UUID;
  v_student_uid UUID;
  v_parent_uid UUID;
  v_other_uid UUID;
  v_other_role public.user_role;
BEGIN
  IF p_uid_1 IS NULL OR p_uid_2 IS NULL OR p_uid_1 = p_uid_2 THEN
    RETURN FALSE;
  END IF;

  SELECT role INTO v_r1 FROM public.profiles WHERE id = p_uid_1;
  SELECT role INTO v_r2 FROM public.profiles WHERE id = p_uid_2;
  IF v_r1 IS NULL OR v_r2 IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Admin <-> Teacher / Parent / Active Student / Admin
  IF v_r1 = 'admin' OR v_r2 = 'admin' THEN
    v_other_uid := CASE WHEN v_r1 = 'admin' THEN p_uid_2 ELSE p_uid_1 END;
    v_other_role := CASE WHEN v_r1 = 'admin' THEN v_r2 ELSE v_r1 END;
    IF v_other_role IN ('admin', 'teacher', 'parent') THEN
      RETURN TRUE;
    ELSIF v_other_role = 'student' THEN
      RETURN EXISTS (
        SELECT 1 FROM public.students s
        WHERE s.user_id = v_other_uid AND s.status = 'active'
      );
    END IF;
    RETURN FALSE;
  END IF;

  -- Teacher <-> Active Student in currently assigned group
  IF (v_r1 = 'teacher' AND v_r2 = 'student') OR (v_r1 = 'student' AND v_r2 = 'teacher') THEN
    v_teacher_uid := CASE WHEN v_r1 = 'teacher' THEN p_uid_1 ELSE p_uid_2 END;
    v_student_uid := CASE WHEN v_r1 = 'student' THEN p_uid_1 ELSE p_uid_2 END;
    RETURN EXISTS (
      SELECT 1
      FROM public.teachers t
      JOIN public.groups g ON g.teacher_id = t.id
      JOIN public.students s ON s.group_id = g.id
      WHERE t.user_id = v_teacher_uid
        AND s.user_id = v_student_uid
        AND s.status = 'active'
    );
  END IF;

  -- Teacher <-> Linked Parent of active child in teacher's currently assigned group
  IF (v_r1 = 'teacher' AND v_r2 = 'parent') OR (v_r1 = 'parent' AND v_r2 = 'teacher') THEN
    v_teacher_uid := CASE WHEN v_r1 = 'teacher' THEN p_uid_1 ELSE p_uid_2 END;
    v_parent_uid := CASE WHEN v_r1 = 'parent' THEN p_uid_1 ELSE p_uid_2 END;
    RETURN EXISTS (
      SELECT 1
      FROM public.teachers t
      JOIN public.groups g ON g.teacher_id = t.id
      JOIN public.students s ON s.group_id = g.id
      JOIN public.parent_student_links psl ON psl.student_id = s.id
      WHERE t.user_id = v_teacher_uid
        AND psl.parent_id = v_parent_uid
        AND s.status = 'active'
    );
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public._can_users_message(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- 5. PRIVATE STORAGE BUCKET `communication-attachments` & RLS HELPER
CREATE OR REPLACE FUNCTION public.can_access_communication_attachment_object(
  p_object_name TEXT,
  p_mode TEXT,
  p_metadata JSONB DEFAULT NULL,
  p_owner UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_mime TEXT;
  v_size BIGINT;
  v_parts TEXT[];
  v_ann_id UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR p_object_name IS NULL OR btrim(p_object_name) = '' THEN
    RETURN FALSE;
  END IF;

  IF p_object_name LIKE '%..%' THEN
    RETURN FALSE;
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF p_mode = 'insert' THEN
    IF p_metadata IS NOT NULL THEN
      v_mime := COALESCE(p_metadata->>'mimetype', p_metadata->>'contentType');
      IF v_mime IS NOT NULL AND v_mime NOT IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp') THEN
        RETURN FALSE;
      END IF;
      IF p_metadata ? 'size' AND p_metadata->>'size' IS NOT NULL THEN
        IF (p_metadata->>'size') !~ '^[0-9]+$' THEN RETURN FALSE; END IF;
        v_size := (p_metadata->>'size')::bigint;
        IF v_size <= 0 OR v_size > 10485760 THEN RETURN FALSE; END IF;
      END IF;
      IF p_metadata ? 'contentLength' AND p_metadata->>'contentLength' IS NOT NULL THEN
        IF (p_metadata->>'contentLength') !~ '^[0-9]+$' THEN RETURN FALSE; END IF;
        v_size := (p_metadata->>'contentLength')::bigint;
        IF v_size <= 0 OR v_size > 10485760 THEN RETURN FALSE; END IF;
      END IF;
    END IF;

    v_parts := string_to_array(p_object_name, '/');
    IF array_length(v_parts, 1) < 3 OR v_parts[2] <> v_uid::TEXT OR btrim(v_parts[array_length(v_parts, 1)]) = '' THEN
      RETURN FALSE;
    END IF;

    IF v_parts[1] = 'announcements' THEN
      RETURN v_role IN ('admin', 'teacher');
    ELSIF v_parts[1] = 'dm' THEN
      IF v_role IN ('admin', 'teacher', 'parent') THEN
        RETURN TRUE;
      ELSIF v_role = 'student' THEN
        RETURN EXISTS (SELECT 1 FROM public.students s WHERE s.user_id = v_uid AND s.status = 'active');
      END IF;
    END IF;
    RETURN FALSE;
  ELSIF p_mode = 'select' THEN
    SELECT a.id INTO v_ann_id
    FROM public.announcements a
    WHERE a.attachment_object_path = p_object_name
    LIMIT 1;

    IF v_ann_id IS NOT NULL THEN
      RETURN public._can_user_view_announcement(v_uid, v_ann_id);
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.direct_messages dm
      JOIN public.direct_threads dt ON dt.id = dm.thread_id
      WHERE dm.attachment_object_path = p_object_name
        AND (dt.participant_a_id = v_uid OR dt.participant_b_id = v_uid)
    ) THEN
      RETURN TRUE;
    END IF;

    RETURN (
      p_owner = v_uid
      AND NOT EXISTS (SELECT 1 FROM public.announcements a WHERE a.attachment_object_path = p_object_name)
      AND NOT EXISTS (SELECT 1 FROM public.direct_messages dm WHERE dm.attachment_object_path = p_object_name)
    );
  ELSIF p_mode = 'delete' THEN
    IF v_role = 'admin' THEN
      RETURN TRUE;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.announcements a
      WHERE a.attachment_object_path = p_object_name AND a.author_user_id = v_uid
    ) THEN
      RETURN TRUE;
    END IF;

    RETURN (
      p_owner = v_uid
      AND NOT EXISTS (SELECT 1 FROM public.announcements a WHERE a.attachment_object_path = p_object_name)
      AND NOT EXISTS (SELECT 1 FROM public.direct_messages dm WHERE dm.attachment_object_path = p_object_name)
    );
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.can_access_communication_attachment_object(TEXT, TEXT, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_communication_attachment_object(TEXT, TEXT, JSONB, UUID) TO authenticated;

DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL AND to_regclass('storage.objects') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'communication-attachments',
      'communication-attachments',
      false,
      10485760,
      ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
    )
    ON CONFLICT (id) DO UPDATE
    SET public = false,
        file_size_limit = 10485760,
        allowed_mime_types = ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];

    DROP POLICY IF EXISTS communication_attachments_insert ON storage.objects;
    CREATE POLICY communication_attachments_insert
      ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'communication-attachments'
        AND public.can_access_communication_attachment_object(name, 'insert', metadata, owner)
      );

    DROP POLICY IF EXISTS communication_attachments_select ON storage.objects;
    CREATE POLICY communication_attachments_select
      ON storage.objects FOR SELECT TO authenticated
      USING (
        bucket_id = 'communication-attachments'
        AND public.can_access_communication_attachment_object(name, 'select', NULL, owner)
      );

    DROP POLICY IF EXISTS communication_attachments_delete ON storage.objects;
    CREATE POLICY communication_attachments_delete
      ON storage.objects FOR DELETE TO authenticated
      USING (
        bucket_id = 'communication-attachments'
        AND public.can_access_communication_attachment_object(name, 'delete', NULL, owner)
      );
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;

-- 6. ANNOUNCEMENTS RPCs
CREATE OR REPLACE FUNCTION public.create_announcement(
  p_scope TEXT,
  p_group_id UUID,
  p_title TEXT,
  p_body TEXT,
  p_is_pinned BOOLEAN DEFAULT FALSE,
  p_attachment_path TEXT DEFAULT NULL,
  p_attachment_name TEXT DEFAULT NULL,
  p_attachment_size BIGINT DEFAULT NULL,
  p_attachment_mime_type TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_author_name TEXT;
  v_teacher_id UUID;
  v_group_name TEXT := NULL;
  v_group_teacher_id UUID;
  v_scope TEXT;
  v_title TEXT;
  v_body TEXT;
  v_path TEXT;
  v_file_name TEXT;
  v_mime TEXT;
  v_inserted public.announcements%ROWTYPE;
  v_recipient_uid UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role, full_name INTO v_role, v_author_name FROM public.profiles WHERE id = v_uid;
  IF v_role NOT IN ('admin', 'teacher') THEN
    RAISE EXCEPTION 'Access denied: Only administrators or teachers can publish announcements.' USING ERRCODE = '42501';
  END IF;

  v_scope := lower(btrim(COALESCE(p_scope, '')));
  IF v_scope NOT IN ('all', 'teachers', 'students', 'parents', 'group') THEN
    RAISE EXCEPTION 'Invalid announcement scope.' USING ERRCODE = '22023';
  END IF;

  IF v_role = 'teacher' AND v_scope <> 'group' THEN
    RAISE EXCEPTION 'Access denied: Teachers may only publish announcements to an assigned group.' USING ERRCODE = '42501';
  END IF;

  IF v_scope = 'group' THEN
    IF p_group_id IS NULL THEN
      RAISE EXCEPTION 'Group ID is required for group announcements.' USING ERRCODE = '22023';
    END IF;
    SELECT name, teacher_id INTO v_group_name, v_group_teacher_id FROM public.groups WHERE id = p_group_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Class group not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_role = 'teacher' THEN
      SELECT id INTO v_teacher_id FROM public.teachers WHERE user_id = v_uid;
      IF v_teacher_id IS NULL OR v_group_teacher_id IS DISTINCT FROM v_teacher_id THEN
        RAISE EXCEPTION 'Access denied: You are not assigned to this group.' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSIF p_group_id IS NOT NULL THEN
    RAISE EXCEPTION 'Group ID must be omitted for center-wide announcements.' USING ERRCODE = '22023';
  END IF;

  v_title := btrim(COALESCE(p_title, ''));
  IF char_length(v_title) < 2 OR char_length(v_title) > 160 THEN
    RAISE EXCEPTION 'Announcement title must be between 2 and 160 characters.' USING ERRCODE = '22023';
  END IF;

  v_body := btrim(COALESCE(p_body, ''));
  IF char_length(v_body) < 2 OR char_length(v_body) > 2000 THEN
    RAISE EXCEPTION 'Announcement body must be between 2 and 2000 characters.' USING ERRCODE = '22023';
  END IF;

  v_path := NULLIF(btrim(COALESCE(p_attachment_path, '')), '');
  IF v_path IS NOT NULL THEN
    IF v_path NOT LIKE ('announcements/' || v_uid::TEXT || '/%') OR v_path LIKE '%..%' THEN
      RAISE EXCEPTION 'Invalid announcement attachment storage path.' USING ERRCODE = '22023';
    END IF;
    v_file_name := btrim(COALESCE(p_attachment_name, ''));
    IF char_length(v_file_name) < 1 THEN
      RAISE EXCEPTION 'Attachment file name is required.' USING ERRCODE = '22023';
    END IF;
    IF p_attachment_size IS NULL OR p_attachment_size <= 0 OR p_attachment_size > 10485760 THEN
      RAISE EXCEPTION 'Attachment size must be between 1 byte and 10 MB.' USING ERRCODE = '22023';
    END IF;
    v_mime := lower(btrim(COALESCE(p_attachment_mime_type, '')));
    IF v_mime NOT IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp') THEN
      RAISE EXCEPTION 'Only PDF, PNG, JPEG, or WEBP attachments are allowed.' USING ERRCODE = '22023';
    END IF;
  ELSE
    v_file_name := NULL;
    v_mime := NULL;
  END IF;

  INSERT INTO public.announcements (
    author_user_id,
    author_role,
    scope,
    group_id,
    title,
    body,
    is_pinned,
    attachment_bucket_id,
    attachment_object_path,
    attachment_file_name,
    attachment_file_size_bytes,
    attachment_mime_type
  )
  VALUES (
    v_uid,
    v_role,
    v_scope,
    p_group_id,
    v_title,
    v_body,
    COALESCE(p_is_pinned, FALSE),
    CASE WHEN v_path IS NOT NULL THEN 'communication-attachments' ELSE NULL END,
    v_path,
    v_file_name,
    CASE WHEN v_path IS NOT NULL THEN p_attachment_size ELSE NULL END,
    v_mime
  )
  RETURNING * INTO v_inserted;

  -- Emit bilingual announcement notifications cleanly to intended audience
  FOR v_recipient_uid IN
    SELECT DISTINCT pr.id
    FROM public.profiles pr
    WHERE pr.id <> v_uid
      AND (
        (v_scope = 'all' AND (
          pr.role IN ('admin', 'teacher', 'parent')
          OR (pr.role = 'student' AND EXISTS (SELECT 1 FROM public.students s WHERE s.user_id = pr.id AND s.status = 'active'))
        ))
        OR (v_scope = 'teachers' AND pr.role = 'teacher')
        OR (v_scope = 'parents' AND pr.role = 'parent')
        OR (v_scope = 'students' AND pr.role = 'student' AND EXISTS (SELECT 1 FROM public.students s WHERE s.user_id = pr.id AND s.status = 'active'))
        OR (v_scope = 'group' AND (
          (pr.role = 'teacher' AND EXISTS (
            SELECT 1 FROM public.groups g JOIN public.teachers t ON t.id = g.teacher_id
            WHERE g.id = p_group_id AND t.user_id = pr.id
          ))
          OR (pr.role = 'student' AND EXISTS (
            SELECT 1 FROM public.students s
            WHERE s.user_id = pr.id AND s.group_id = p_group_id AND s.status = 'active'
          ))
          OR (pr.role = 'parent' AND EXISTS (
            SELECT 1 FROM public.parent_student_links psl
            JOIN public.students s ON s.id = psl.student_id
            WHERE psl.parent_id = pr.id AND s.group_id = p_group_id AND s.status = 'active'
          ))
        ))
      )
  LOOP
    PERFORM public._emit_notification(
      v_recipient_uid,
      'announcement',
      format('Announcement: %s', v_title),
      format('إعلان جديد: %s', v_title),
      left(v_body, 140),
      left(v_body, 140),
      NULL,
      v_inserted.id,
      NULL
    );
  END LOOP;

  RETURN jsonb_build_object(
    'id', v_inserted.id,
    'scope', v_inserted.scope,
    'group_id', v_inserted.group_id,
    'group_name', v_group_name,
    'author_role', v_inserted.author_role,
    'author_name', COALESCE(NULLIF(btrim(v_author_name), ''), initcap(v_role::TEXT)),
    'title', v_inserted.title,
    'body', v_inserted.body,
    'is_pinned', v_inserted.is_pinned,
    'has_attachment', (v_inserted.attachment_object_path IS NOT NULL),
    'attachment_file_name', v_inserted.attachment_file_name,
    'attachment_file_size_bytes', v_inserted.attachment_file_size_bytes,
    'attachment_mime_type', v_inserted.attachment_mime_type,
    'can_delete', TRUE,
    'created_at', v_inserted.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_announcement(TEXT, UUID, TEXT, TEXT, BOOLEAN, TEXT, TEXT, BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_announcement(TEXT, UUID, TEXT, TEXT, BOOLEAN, TEXT, TEXT, BIGINT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_announcements(
  p_limit INT DEFAULT 30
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
  v_limit INT;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found.' USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(100, GREATEST(1, COALESCE(p_limit, 30)));

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', row_item.id,
        'scope', row_item.scope,
        'group_id', row_item.group_id,
        'group_name', row_item.group_name,
        'author_role', row_item.author_role,
        'author_name', row_item.author_name,
        'title', row_item.title,
        'body', row_item.body,
        'is_pinned', row_item.is_pinned,
        'has_attachment', row_item.has_attachment,
        'attachment_file_name', row_item.attachment_file_name,
        'attachment_file_size_bytes', row_item.attachment_file_size_bytes,
        'attachment_mime_type', row_item.attachment_mime_type,
        'can_delete', row_item.can_delete,
        'created_at', row_item.created_at
      )
      ORDER BY row_item.is_pinned DESC, row_item.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM (
    SELECT
      a.id,
      a.scope,
      a.group_id,
      g.name AS group_name,
      a.author_role,
      COALESCE(NULLIF(btrim(pr.full_name), ''), initcap(a.author_role::TEXT)) AS author_name,
      a.title,
      a.body,
      a.is_pinned,
      (a.attachment_object_path IS NOT NULL) AS has_attachment,
      a.attachment_file_name,
      a.attachment_file_size_bytes,
      a.attachment_mime_type,
      (v_role = 'admin' OR a.author_user_id = v_uid) AS can_delete,
      a.created_at
    FROM public.announcements a
    LEFT JOIN public.groups g ON g.id = a.group_id
    LEFT JOIN public.profiles pr ON pr.id = a.author_user_id
    WHERE public._can_user_view_announcement(v_uid, a.id)
    ORDER BY a.is_pinned DESC, a.created_at DESC
    LIMIT v_limit
  ) row_item;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_announcements(INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_announcements(INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_announcement(
  p_announcement_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_role public.user_role;
  v_deleted public.announcements%ROWTYPE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_announcement_id IS NULL THEN
    RAISE EXCEPTION 'Announcement ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;

  SELECT * INTO v_deleted FROM public.announcements WHERE id = p_announcement_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Announcement not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_role IS DISTINCT FROM 'admin' AND v_deleted.author_user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Access denied: Only administrators or the announcement author can delete it.' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.announcements WHERE id = p_announcement_id;

  RETURN jsonb_build_object(
    'deleted', TRUE,
    'id', v_deleted.id,
    'bucket_id', v_deleted.attachment_bucket_id,
    'object_path', v_deleted.attachment_object_path
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_announcement(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_announcement(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.authorize_announcement_attachment_download(
  p_announcement_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_ann public.announcements%ROWTYPE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_announcement_id IS NULL THEN
    RAISE EXCEPTION 'Announcement ID is required.' USING ERRCODE = '22023';
  END IF;

  IF NOT public._can_user_view_announcement(v_uid, p_announcement_id) THEN
    RAISE EXCEPTION 'Access denied to this announcement attachment.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ann FROM public.announcements WHERE id = p_announcement_id;
  IF NOT FOUND OR v_ann.attachment_object_path IS NULL THEN
    RAISE EXCEPTION 'Announcement attachment not found.' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'attachment', jsonb_build_object(
      'bucket_id', COALESCE(v_ann.attachment_bucket_id, 'communication-attachments'),
      'object_path', v_ann.attachment_object_path,
      'file_name', v_ann.attachment_file_name,
      'mime_type', v_ann.attachment_mime_type
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_announcement_attachment_download(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.authorize_announcement_attachment_download(UUID) TO authenticated;

-- 7. DIRECT MESSAGING RPCs
CREATE OR REPLACE FUNCTION public.get_direct_message_contacts()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'user_id', c.id,
        'full_name', c.full_name,
        'role', c.role,
        'subtitle', c.subtitle
      )
      ORDER BY c.role ASC, c.full_name ASC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM (
    SELECT
      p.id,
      COALESCE(NULLIF(btrim(p.full_name), ''), initcap(p.role::TEXT)) AS full_name,
      p.role,
      CASE
        WHEN p.role = 'admin' THEN 'Learning Center Administration'
        WHEN p.role = 'teacher' THEN COALESCE((SELECT t.subject FROM public.teachers t WHERE t.user_id = p.id LIMIT 1), 'Teacher')
        WHEN p.role = 'student' THEN COALESCE((
          SELECT g.name || ' (' || s.student_code || ')'
          FROM public.students s
          LEFT JOIN public.groups g ON g.id = s.group_id
          WHERE s.user_id = p.id
          LIMIT 1
        ), 'Student')
        WHEN p.role = 'parent' THEN COALESCE((
          SELECT 'Parent of ' || string_agg(s.full_name, ', ' ORDER BY s.full_name)
          FROM public.parent_student_links psl
          JOIN public.students s ON s.id = psl.student_id
          WHERE psl.parent_id = p.id
        ), 'Parent')
        ELSE p.role::TEXT
      END AS subtitle
    FROM public.profiles p
    WHERE p.id <> v_uid
      AND public._can_users_message(v_uid, p.id)
  ) c;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_direct_message_contacts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_direct_message_contacts() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_direct_threads()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'thread_id', t_row.thread_id,
        'partner_user_id', t_row.partner_user_id,
        'partner_name', t_row.partner_name,
        'partner_role', t_row.partner_role,
        'last_message_preview', t_row.last_message_preview,
        'last_message_at', t_row.last_message_at,
        'unread_count', t_row.unread_count,
        'can_reply', t_row.can_reply
      )
      ORDER BY t_row.last_message_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM (
    SELECT
      dt.id AS thread_id,
      partner.id AS partner_user_id,
      COALESCE(NULLIF(btrim(partner.full_name), ''), initcap(partner.role::TEXT)) AS partner_name,
      partner.role AS partner_role,
      COALESCE(
        (
          SELECT CASE
            WHEN dm.body IS NOT NULL AND btrim(dm.body) <> '' THEN left(dm.body, 90)
            ELSE COALESCE(dm.attachment_file_name, '[Attachment]')
          END
          FROM public.direct_messages dm
          WHERE dm.thread_id = dt.id
          ORDER BY dm.created_at DESC
          LIMIT 1
        ),
        ''
      ) AS last_message_preview,
      dt.last_message_at,
      (
        SELECT COUNT(*)::INT
        FROM public.direct_messages dm
        WHERE dm.thread_id = dt.id
          AND dm.sender_user_id <> v_uid
          AND dm.is_read = FALSE
      ) AS unread_count,
      public._can_users_message(v_uid, partner.id) AS can_reply
    FROM public.direct_threads dt
    JOIN public.profiles partner
      ON partner.id = CASE WHEN dt.participant_a_id = v_uid THEN dt.participant_b_id ELSE dt.participant_a_id END
    WHERE dt.participant_a_id = v_uid OR dt.participant_b_id = v_uid
  ) t_row;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_direct_threads() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_direct_threads() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_direct_thread_messages(
  p_partner_user_id UUID,
  p_limit INT DEFAULT 60
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_a UUID;
  v_b UUID;
  v_partner RECORD;
  v_thread_id UUID := NULL;
  v_can_reply BOOLEAN;
  v_limit INT;
  v_messages JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_partner_user_id IS NULL OR p_partner_user_id = v_uid THEN
    RAISE EXCEPTION 'A valid recipient user ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT id, full_name, role INTO v_partner FROM public.profiles WHERE id = p_partner_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipient profile not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_uid < p_partner_user_id THEN
    v_a := v_uid;
    v_b := p_partner_user_id;
  ELSE
    v_a := p_partner_user_id;
    v_b := v_uid;
  END IF;

  SELECT id INTO v_thread_id
  FROM public.direct_threads
  WHERE participant_a_id = v_a AND participant_b_id = v_b;

  v_can_reply := public._can_users_message(v_uid, p_partner_user_id);

  IF v_thread_id IS NULL AND NOT v_can_reply THEN
    RAISE EXCEPTION 'Access denied: Direct messaging with this account is not permitted.' USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(150, GREATEST(1, COALESCE(p_limit, 60)));

  IF v_thread_id IS NOT NULL THEN
    UPDATE public.direct_messages
    SET is_read = TRUE,
        read_at = NOW()
    WHERE thread_id = v_thread_id
      AND sender_user_id = p_partner_user_id
      AND is_read = FALSE;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', m_row.id,
        'thread_id', m_row.thread_id,
        'sender_role', m_row.sender_role,
        'sender_name', m_row.sender_name,
        'body', m_row.body,
        'has_attachment', m_row.has_attachment,
        'attachment_file_name', m_row.attachment_file_name,
        'attachment_file_size_bytes', m_row.attachment_file_size_bytes,
        'attachment_mime_type', m_row.attachment_mime_type,
        'is_read', m_row.is_read,
        'is_mine', m_row.is_mine,
        'created_at', m_row.created_at
      )
      ORDER BY m_row.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_messages
  FROM (
    SELECT *
    FROM (
      SELECT
        dm.id,
        dm.thread_id,
        sender.role AS sender_role,
        COALESCE(NULLIF(btrim(sender.full_name), ''), initcap(sender.role::TEXT)) AS sender_name,
        dm.body,
        (dm.attachment_object_path IS NOT NULL) AS has_attachment,
        dm.attachment_file_name,
        dm.attachment_file_size_bytes,
        dm.attachment_mime_type,
        dm.is_read,
        (dm.sender_user_id = v_uid) AS is_mine,
        dm.created_at
      FROM public.direct_messages dm
      JOIN public.profiles sender ON sender.id = dm.sender_user_id
      WHERE dm.thread_id = v_thread_id
      ORDER BY dm.created_at DESC
      LIMIT v_limit
    ) latest
    ORDER BY latest.created_at ASC
  ) m_row;

  RETURN jsonb_build_object(
    'thread_id', v_thread_id,
    'partner', jsonb_build_object(
      'user_id', v_partner.id,
      'full_name', COALESCE(NULLIF(btrim(v_partner.full_name), ''), initcap(v_partner.role::TEXT)),
      'role', v_partner.role
    ),
    'can_reply', v_can_reply,
    'messages', v_messages
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_direct_thread_messages(UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_direct_thread_messages(UUID, INT) TO authenticated;

CREATE OR REPLACE FUNCTION public.send_direct_message(
  p_recipient_user_id UUID,
  p_body TEXT DEFAULT NULL,
  p_attachment_path TEXT DEFAULT NULL,
  p_attachment_name TEXT DEFAULT NULL,
  p_attachment_size BIGINT DEFAULT NULL,
  p_attachment_mime_type TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_sender_role public.user_role;
  v_sender_name TEXT;
  v_a UUID;
  v_b UUID;
  v_thread_id UUID;
  v_body TEXT;
  v_path TEXT;
  v_file_name TEXT;
  v_mime TEXT;
  v_inserted public.direct_messages%ROWTYPE;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_recipient_user_id IS NULL OR p_recipient_user_id = v_uid THEN
    RAISE EXCEPTION 'Valid recipient user ID is required.' USING ERRCODE = '22023';
  END IF;

  IF NOT public._can_users_message(v_uid, p_recipient_user_id) THEN
    RAISE EXCEPTION 'Access denied: You are not authorized to message this user.' USING ERRCODE = '42501';
  END IF;

  v_body := NULLIF(btrim(COALESCE(p_body, '')), '');
  IF v_body IS NOT NULL AND char_length(v_body) > 1500 THEN
    RAISE EXCEPTION 'Message cannot exceed 1500 characters.' USING ERRCODE = '22023';
  END IF;

  v_path := NULLIF(btrim(COALESCE(p_attachment_path, '')), '');
  IF v_path IS NOT NULL THEN
    IF v_path NOT LIKE ('dm/' || v_uid::TEXT || '/%') OR v_path LIKE '%..%' THEN
      RAISE EXCEPTION 'Invalid message attachment storage path.' USING ERRCODE = '22023';
    END IF;
    v_file_name := btrim(COALESCE(p_attachment_name, ''));
    IF char_length(v_file_name) < 1 THEN
      RAISE EXCEPTION 'Attachment file name is required.' USING ERRCODE = '22023';
    END IF;
    IF p_attachment_size IS NULL OR p_attachment_size <= 0 OR p_attachment_size > 10485760 THEN
      RAISE EXCEPTION 'Attachment size must be between 1 byte and 10 MB.' USING ERRCODE = '22023';
    END IF;
    v_mime := lower(btrim(COALESCE(p_attachment_mime_type, '')));
    IF v_mime NOT IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp') THEN
      RAISE EXCEPTION 'Only PDF, PNG, JPEG, or WEBP attachments are allowed.' USING ERRCODE = '22023';
    END IF;
  ELSE
    v_file_name := NULL;
    v_mime := NULL;
  END IF;

  IF v_body IS NULL AND v_path IS NULL THEN
    RAISE EXCEPTION 'Message text or an attachment is required.' USING ERRCODE = '22023';
  END IF;

  SELECT role, full_name INTO v_sender_role, v_sender_name FROM public.profiles WHERE id = v_uid;

  IF v_uid < p_recipient_user_id THEN
    v_a := v_uid;
    v_b := p_recipient_user_id;
  ELSE
    v_a := p_recipient_user_id;
    v_b := v_uid;
  END IF;

  INSERT INTO public.direct_threads (participant_a_id, participant_b_id, last_message_at)
  VALUES (v_a, v_b, NOW())
  ON CONFLICT ON CONSTRAINT uq_direct_threads_pair DO UPDATE
    SET last_message_at = NOW()
  RETURNING id INTO v_thread_id;

  INSERT INTO public.direct_messages (
    thread_id,
    sender_user_id,
    body,
    attachment_bucket_id,
    attachment_object_path,
    attachment_file_name,
    attachment_file_size_bytes,
    attachment_mime_type
  )
  VALUES (
    v_thread_id,
    v_uid,
    v_body,
    CASE WHEN v_path IS NOT NULL THEN 'communication-attachments' ELSE NULL END,
    v_path,
    v_file_name,
    CASE WHEN v_path IS NOT NULL THEN p_attachment_size ELSE NULL END,
    v_mime
  )
  RETURNING * INTO v_inserted;

  PERFORM public._emit_notification(
    p_recipient_user_id,
    'direct_message',
    format('New message from %s', COALESCE(NULLIF(btrim(v_sender_name), ''), initcap(v_sender_role::TEXT))),
    format('رسالة جديدة من %s', COALESCE(NULLIF(btrim(v_sender_name), ''), initcap(v_sender_role::TEXT))),
    COALESCE(left(v_body, 140), COALESCE(v_file_name, 'Attachment')),
    COALESCE(left(v_body, 140), COALESCE(v_file_name, 'مرفق')),
    NULL,
    v_inserted.id,
    NULL
  );

  RETURN jsonb_build_object(
    'id', v_inserted.id,
    'thread_id', v_inserted.thread_id,
    'sender_role', v_sender_role,
    'sender_name', COALESCE(NULLIF(btrim(v_sender_name), ''), initcap(v_sender_role::TEXT)),
    'body', v_inserted.body,
    'has_attachment', (v_inserted.attachment_object_path IS NOT NULL),
    'attachment_file_name', v_inserted.attachment_file_name,
    'attachment_file_size_bytes', v_inserted.attachment_file_size_bytes,
    'attachment_mime_type', v_inserted.attachment_mime_type,
    'is_read', v_inserted.is_read,
    'is_mine', TRUE,
    'created_at', v_inserted.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.send_direct_message(UUID, TEXT, TEXT, TEXT, BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_direct_message(UUID, TEXT, TEXT, TEXT, BIGINT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.authorize_direct_message_attachment_download(
  p_message_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid UUID;
  v_msg RECORD;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_message_id IS NULL THEN
    RAISE EXCEPTION 'Message ID is required.' USING ERRCODE = '22023';
  END IF;

  SELECT
    dm.id,
    dm.attachment_bucket_id,
    dm.attachment_object_path,
    dm.attachment_file_name,
    dm.attachment_mime_type,
    dt.participant_a_id,
    dt.participant_b_id
  INTO v_msg
  FROM public.direct_messages dm
  JOIN public.direct_threads dt ON dt.id = dm.thread_id
  WHERE dm.id = p_message_id;

  IF NOT FOUND OR v_msg.attachment_object_path IS NULL THEN
    RAISE EXCEPTION 'Direct message attachment not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_msg.participant_a_id <> v_uid AND v_msg.participant_b_id <> v_uid THEN
    RAISE EXCEPTION 'Access denied to this direct message attachment.' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'attachment', jsonb_build_object(
      'bucket_id', COALESCE(v_msg.attachment_bucket_id, 'communication-attachments'),
      'object_path', v_msg.attachment_object_path,
      'file_name', v_msg.attachment_file_name,
      'mime_type', v_msg.attachment_mime_type
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_direct_message_attachment_download(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.authorize_direct_message_attachment_download(UUID) TO authenticated;
