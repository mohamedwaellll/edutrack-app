-- =========================================================================
-- EduTrack Migration (2026-12-02)
-- Enforce strict 1-parent-per-student rule on public.parent_student_links:
--   1. Fail-closed pre-check rejecting any existing duplicate parent links
--   2. Unique index on public.parent_student_links (student_id)
--   3. Updated link_parent_student(p_parent_id, p_student_id) requiring
--      existing parent link to be explicitly unlinked before assigning another
-- =========================================================================

-- 1. FAIL-CLOSED PRE-CHECK: refuse migration if any student currently has >1 linked parent
DO $$
DECLARE
  v_dups TEXT;
BEGIN
  SELECT string_agg(student_id::text || ' (' || cnt || ')', ', ')
  INTO v_dups
  FROM (
    SELECT student_id, COUNT(*) AS cnt
    FROM public.parent_student_links
    GROUP BY student_id
    HAVING COUNT(*) > 1
  ) sub;

  IF v_dups IS NOT NULL THEN
    RAISE EXCEPTION 'MIGRATION_BLOCKED: Students already linked to multiple parents must be unlinked first: %', v_dups;
  END IF;
END;
$$;

-- 2. UNIQUE CONSTRAINT VIA INDEX: each student can belong to at most one parent
CREATE UNIQUE INDEX IF NOT EXISTS uq_parent_student_links_one_parent_per_student
ON public.parent_student_links (student_id);

-- 3. REPLACE link_parent_student TO REJECT LINKING A SECOND PARENT EXPLICITLY
CREATE OR REPLACE FUNCTION public.link_parent_student(
  p_parent_id UUID,
  p_student_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_parent_role public.user_role;
  v_existing_parent_id UUID;
  v_existing_parent_label TEXT;
  v_link_id UUID;
BEGIN
  IF COALESCE(public.is_admin(), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unauthorized: Administrator privileges required to link accounts' USING ERRCODE = '42501';
  END IF;

  IF p_parent_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'Parent ID and Student ID are required' USING ERRCODE = '22023';
  END IF;

  -- Lock parent profile row FOR SHARE to serialize against concurrent role changes
  SELECT role INTO v_parent_role
  FROM public.profiles
  WHERE id = p_parent_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent profile not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_parent_role <> 'parent' THEN
    RAISE EXCEPTION 'Cannot link account: specified profile must have role parent, found %', v_parent_role
      USING ERRCODE = '22023';
  END IF;

  -- Lock student row FOR UPDATE to serialize concurrent parent-link attempts for this student
  PERFORM 1 FROM public.students WHERE id = p_student_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT
    psl.parent_id,
    COALESCE(p.full_name, p.email, psl.parent_id::text)
  INTO v_existing_parent_id, v_existing_parent_label
  FROM public.parent_student_links psl
  LEFT JOIN public.profiles p ON p.id = psl.parent_id
  WHERE psl.student_id = p_student_id
  LIMIT 1;

  IF v_existing_parent_id IS NOT NULL THEN
    IF v_existing_parent_id = p_parent_id THEN
      RAISE EXCEPTION 'Link between parent and student already exists' USING ERRCODE = '23505';
    END IF;
    RAISE EXCEPTION 'STUDENT_ALREADY_HAS_PARENT: Student is already linked to another parent (%). Unlink the existing parent first.', v_existing_parent_label
      USING ERRCODE = '23505';
  END IF;

  BEGIN
    INSERT INTO public.parent_student_links (parent_id, student_id, created_by)
    VALUES (p_parent_id, p_student_id, auth.uid())
    RETURNING id INTO v_link_id;
  EXCEPTION
    WHEN unique_violation THEN
      RAISE EXCEPTION 'STUDENT_ALREADY_HAS_PARENT: Student is already linked to a parent. Unlink the existing parent first.'
        USING ERRCODE = '23505';
  END;

  IF v_link_id IS NULL THEN
    RAISE EXCEPTION 'Failed to create parent-student link';
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'link_id', v_link_id,
    'parent_id', p_parent_id,
    'student_id', p_student_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.link_parent_student(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_parent_student(UUID, UUID) TO authenticated;
