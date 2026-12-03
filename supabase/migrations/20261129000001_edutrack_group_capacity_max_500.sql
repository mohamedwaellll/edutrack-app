-- =========================================================================
-- EduTrack Group Capacity Hard Cap Migration (2026-11-29)
-- Enforces the same 1..500 capacity limit on public.groups that public.rooms
-- enforces, normalizes any pre-existing out-of-range group capacity rows,
-- and hardens validate_group_room_and_capacity().
-- =========================================================================

-- 1. Clamp any existing group rows outside 1..500 (including linked room ceiling)
UPDATE public.groups AS g
SET capacity = GREATEST(
  1,
  LEAST(
    500,
    COALESCE((SELECT r.capacity FROM public.rooms AS r WHERE r.id = g.room_id), 500),
    COALESCE(g.capacity, 30)
  )
)
WHERE g.capacity IS NULL
   OR g.capacity <= 0
   OR g.capacity > 500
   OR (
     g.room_id IS NOT NULL
     AND g.capacity > COALESCE((SELECT r.capacity FROM public.rooms AS r WHERE r.id = g.room_id), 500)
   );

-- 2. Enforce upper and lower bounds at table constraint level
ALTER TABLE public.groups
  DROP CONSTRAINT IF EXISTS chk_groups_capacity_bounds;

ALTER TABLE public.groups
  ADD CONSTRAINT chk_groups_capacity_bounds
  CHECK (capacity > 0 AND capacity <= 500);

-- 3. Update capacity & room validation trigger to enforce MAX = 500 explicitly
CREATE OR REPLACE FUNCTION public.validate_group_room_and_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_room RECORD;
  v_active_count INT;
BEGIN
  IF NEW.capacity IS NULL OR NEW.capacity <= 0 THEN
    RAISE EXCEPTION 'Capacity must be a positive whole number.' USING ERRCODE = '22023';
  END IF;

  IF NEW.capacity > 500 THEN
    RAISE EXCEPTION 'GROUP_CAPACITY_MAX_EXCEEDED: Group capacity (%) cannot exceed the maximum limit of 500 students.', NEW.capacity
      USING ERRCODE = '22023';
  END IF;

  IF NEW.room_id IS NOT NULL AND (
    TG_OP = 'INSERT'
    OR NEW.room_id IS DISTINCT FROM OLD.room_id
    OR NEW.capacity IS DISTINCT FROM OLD.capacity
  ) THEN
    SELECT id, name, capacity, is_active
    INTO v_room
    FROM public.rooms
    WHERE id = NEW.room_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target room record not found.' USING ERRCODE = 'P0002';
    END IF;

    IF NEW.capacity > v_room.capacity THEN
      RAISE EXCEPTION 'ROOM_CAPACITY_EXCEEDED: Group capacity (%) exceeds room "%" maximum capacity (%).', NEW.capacity, v_room.name, v_room.capacity
        USING ERRCODE = '22023';
    END IF;

    NEW.room := v_room.name;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.capacity < OLD.capacity THEN
    SELECT COUNT(*)::INT
    INTO v_active_count
    FROM public.students
    WHERE group_id = NEW.id
      AND COALESCE(status, 'active') = 'active';

    IF NEW.capacity < v_active_count THEN
      RAISE EXCEPTION 'GROUP_CAPACITY_BELOW_ENROLLED: Cannot reduce group capacity (%) below currently active students (%).', NEW.capacity, v_active_count
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
