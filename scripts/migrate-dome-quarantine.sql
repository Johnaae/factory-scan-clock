-- Additive migration: allow Dome Inventory status "quarantined"
-- for manager Remove Installed Dome (defective / non-installable).
--
-- SAFE / IDEMPOTENT. Does NOT delete data.
-- DO NOT run against production Neon until reviewed and approved.
-- Local apply (example):
--   psql "$DATABASE_URL" -f scripts/migrate-dome-quarantine.sql
--
-- After apply, removed installed domes use inventory_status = 'quarantined'
-- instead of soft-delete fallback, and remain visible in inventory as Quarantined.

DO $$
BEGIN
  -- Drop the existing CHECK if present (name may vary by CREATE TABLE path).
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'domes'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%inventory_status%'
  ) THEN
    EXECUTE (
      SELECT format('ALTER TABLE public.domes DROP CONSTRAINT %I', c.conname)
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = 'public'
        AND t.relname = 'domes'
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) ILIKE '%inventory_status%'
      LIMIT 1
    );
  END IF;

  ALTER TABLE public.domes
    ADD CONSTRAINT domes_inventory_status_check
    CHECK (
      inventory_status IN (
        'not_in_inventory',
        'available',
        'reserved',
        'installed',
        'quarantined'
      )
    );
EXCEPTION
  WHEN duplicate_object THEN
    NULL;
END $$;

COMMENT ON COLUMN public.domes.inventory_status IS
  'not_in_inventory | available | reserved | installed | quarantined (manager-removed defective; not installable)';
