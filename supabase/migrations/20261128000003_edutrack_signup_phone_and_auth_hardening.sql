-- =========================================================================
-- EduTrack Batch 6C Migration (2026-11-28)
-- Self Sign-Up Profile Provisioning, Google/Gmail OAuth Trigger (Hosted),
-- and Authentic Egyptian Mobile Phone Validation Across Core Tables
-- =========================================================================

-- 1. Pure, immutable Egyptian mobile number validator (Vodafone 010, Etisalat 011, Orange 012, WE 015)
-- Supports empty/NULL optional fields cleanly (NOT NULL / required checks enforced at caller layer).
-- Normalizes Arabic-Indic & Extended Arabic-Indic digits and strips spaces, hyphens, and parentheses.
CREATE OR REPLACE FUNCTION public.is_valid_egyptian_mobile(
  p_phone TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_trimmed TEXT;
  v_ascii TEXT;
  v_compact TEXT;
BEGIN
  IF p_phone IS NULL THEN
    RETURN TRUE;
  END IF;

  v_trimmed := btrim(p_phone);
  IF v_trimmed = '' THEN
    RETURN TRUE;
  END IF;

  v_ascii := translate(
    v_trimmed,
    '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
    '01234567890123456789'
  );
  v_compact := regexp_replace(v_ascii, '[\s\-\(\)]+', '', 'g');

  RETURN v_compact ~ '^(01[0125][0-9]{8}|(\+20|0020)1[0125][0-9]{8})$';
END;
$$;

REVOKE ALL ON FUNCTION public.is_valid_egyptian_mobile(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_valid_egyptian_mobile(TEXT) TO anon, authenticated;

-- 2. Trigger function validating Egyptian phone numbers on INSERT or when the phone column changes
CREATE OR REPLACE FUNCTION public.enforce_valid_egyptian_phone_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_col TEXT := COALESCE(TG_ARGV[0], 'phone');
  v_new_val TEXT;
  v_old_val TEXT;
BEGIN
  IF v_col = 'parent_phone' THEN
    v_new_val := NEW.parent_phone;
    IF TG_OP = 'UPDATE' THEN
      v_old_val := OLD.parent_phone;
    ELSE
      v_old_val := NULL;
    END IF;
  ELSE
    v_new_val := NEW.phone;
    IF TG_OP = 'UPDATE' THEN
      v_old_val := OLD.phone;
    ELSE
      v_old_val := NULL;
    END IF;
  END IF;

  IF v_new_val IS NOT NULL AND btrim(v_new_val) <> '' THEN
    IF TG_OP = 'INSERT' OR v_new_val IS DISTINCT FROM v_old_val THEN
      IF NOT public.is_valid_egyptian_mobile(v_new_val) THEN
        RAISE EXCEPTION 'INVALID_EGYPTIAN_PHONE: Please enter a valid Egyptian mobile number (010, 011, 012, or 015 — 11 digits).'
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_profiles_valid_egyptian_phone ON public.profiles;
CREATE TRIGGER tr_profiles_valid_egyptian_phone
BEFORE INSERT OR UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.enforce_valid_egyptian_phone_column('phone');

DROP TRIGGER IF EXISTS tr_teachers_valid_egyptian_phone ON public.teachers;
CREATE TRIGGER tr_teachers_valid_egyptian_phone
BEFORE INSERT OR UPDATE ON public.teachers
FOR EACH ROW
EXECUTE FUNCTION public.enforce_valid_egyptian_phone_column('phone');

DROP TRIGGER IF EXISTS tr_students_valid_egyptian_parent_phone ON public.students;
CREATE TRIGGER tr_students_valid_egyptian_parent_phone
BEFORE INSERT OR UPDATE ON public.students
FOR EACH ROW
EXECUTE FUNCTION public.enforce_valid_egyptian_phone_column('parent_phone');

-- 3. Fail-closed self-registration RPC (only permits 'student' or 'parent' roles; never alters existing role)
CREATE OR REPLACE FUNCTION public.ensure_self_registered_profile(
  p_full_name TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL,
  p_role TEXT DEFAULT 'student'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_role_text TEXT := lower(btrim(COALESCE(p_role, 'student')));
  v_phone TEXT := NULLIF(btrim(COALESCE(p_phone, '')), '');
  v_name TEXT;
  v_email TEXT;
  v_existing public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authenticated session required.'
      USING ERRCODE = '42501';
  END IF;

  IF v_role_text NOT IN ('student', 'parent') THEN
    RAISE EXCEPTION 'Unauthorized: Self-registration is only permitted for student or parent accounts.'
      USING ERRCODE = '42501';
  END IF;

  IF v_phone IS NOT NULL AND NOT public.is_valid_egyptian_mobile(v_phone) THEN
    RAISE EXCEPTION 'INVALID_EGYPTIAN_PHONE: Please enter a valid Egyptian mobile number (010, 011, 012, or 015 — 11 digits).'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_existing
  FROM public.profiles
  WHERE id = v_uid;

  IF FOUND THEN
    IF v_existing.phone IS NULL AND v_phone IS NOT NULL THEN
      UPDATE public.profiles
      SET phone = v_phone,
          updated_at = NOW()
      WHERE id = v_uid
      RETURNING * INTO v_existing;
    END IF;

    RETURN jsonb_build_object(
      'id', v_existing.id,
      'email', v_existing.email,
      'full_name', v_existing.full_name,
      'role', v_existing.role::text,
      'phone', v_existing.phone,
      'created_at', v_existing.created_at
    );
  END IF;

  SELECT u.email
  INTO v_email
  FROM auth.users u
  WHERE u.id = v_uid;

  IF v_email IS NULL OR btrim(v_email) = '' THEN
    RAISE EXCEPTION 'Authenticated user email not found.'
      USING ERRCODE = 'P0002';
  END IF;

  v_name := COALESCE(
    NULLIF(btrim(COALESCE(p_full_name, '')), ''),
    NULLIF(btrim(split_part(v_email, '@', 1)), ''),
    'EduTrack User'
  );

  INSERT INTO public.profiles (id, email, full_name, role, phone)
  VALUES (
    v_uid,
    lower(btrim(v_email)),
    v_name,
    v_role_text::public.user_role,
    v_phone
  )
  ON CONFLICT (id) DO NOTHING;

  SELECT *
  INTO v_existing
  FROM public.profiles
  WHERE id = v_uid;

  RETURN jsonb_build_object(
    'id', v_existing.id,
    'email', v_existing.email,
    'full_name', v_existing.full_name,
    'role', v_existing.role::text,
    'phone', v_existing.phone,
    'created_at', v_existing.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_self_registered_profile(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_self_registered_profile(TEXT, TEXT, TEXT) TO authenticated;

-- 4. Hosted Supabase auth.users trigger for email sign-up (post-confirm / instant) & Google OAuth
-- Guarded via information_schema so minimal PGlite harnesses without GoTrue metadata columns stay compatible.
DO $$
DECLARE
  v_has_meta BOOLEAN := FALSE;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'auth'
      AND table_name = 'users'
      AND column_name = 'raw_user_meta_data'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'auth'
      AND table_name = 'users'
      AND column_name = 'raw_app_meta_data'
  )
  INTO v_has_meta;

  IF v_has_meta THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION public.handle_new_auth_user_self_signup()
      RETURNS TRIGGER
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = pg_catalog, public, auth
      AS $inner$
      DECLARE
        v_is_self BOOLEAN := COALESCE(NEW.raw_user_meta_data ->> 'self_signup', 'false') = 'true';
        v_provider TEXT := COALESCE(NEW.raw_app_meta_data ->> 'provider', '');
        v_req_role TEXT := lower(btrim(COALESCE(NEW.raw_user_meta_data ->> 'requested_role', 'student')));
        v_role public.user_role := 'student'::public.user_role;
        v_name TEXT;
        v_phone TEXT;
      BEGIN
        IF NEW.email IS NULL OR btrim(NEW.email) = '' THEN
          RETURN NEW;
        END IF;

        IF NOT v_is_self AND v_provider <> 'google' THEN
          RETURN NEW;
        END IF;

        IF v_req_role = 'parent' THEN
          v_role := 'parent'::public.user_role;
        ELSE
          v_role := 'student'::public.user_role;
        END IF;

        v_name := COALESCE(
          NULLIF(btrim(COALESCE(NEW.raw_user_meta_data ->> 'full_name', '')), ''),
          NULLIF(btrim(COALESCE(NEW.raw_user_meta_data ->> 'name', '')), ''),
          NULLIF(btrim(split_part(NEW.email, '@', 1)), ''),
          'EduTrack User'
        );

        v_phone := NULLIF(btrim(COALESCE(NEW.raw_user_meta_data ->> 'phone', '')), '');
        IF v_phone IS NOT NULL AND NOT public.is_valid_egyptian_mobile(v_phone) THEN
          v_phone := NULL;
        END IF;

        INSERT INTO public.profiles (id, email, full_name, role, phone)
        VALUES (NEW.id, lower(btrim(NEW.email)), v_name, v_role, v_phone)
        ON CONFLICT (id) DO NOTHING;

        RETURN NEW;
      END;
      $inner$;
    $fn$;

    EXECUTE 'REVOKE ALL ON FUNCTION public.handle_new_auth_user_self_signup() FROM PUBLIC, anon, authenticated;';
    EXECUTE 'DROP TRIGGER IF EXISTS on_auth_user_created_self_signup ON auth.users;';
    EXECUTE 'CREATE TRIGGER on_auth_user_created_self_signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user_self_signup();';
  END IF;
END;
$$;
