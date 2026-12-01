ALTER TABLE maintenance_plans
  ADD COLUMN IF NOT EXISTS maintenance_kind VARCHAR(20) NOT NULL DEFAULT 'periodic'
    CHECK (maintenance_kind IN ('periodic', 'corrective'));

ALTER TABLE maintenance_plans
  ALTER COLUMN periodicity_value DROP NOT NULL,
  ALTER COLUMN periodicity_unit DROP NOT NULL;

ALTER TABLE maintenance_plans
  DROP CONSTRAINT IF EXISTS maintenance_plans_periodicity_check;

ALTER TABLE maintenance_plans
  ADD CONSTRAINT maintenance_plans_periodicity_check CHECK (
    (maintenance_kind = 'periodic' AND periodicity_value IS NOT NULL AND periodicity_value > 0 AND periodicity_unit IN ('days', 'months', 'years'))
    OR
    (maintenance_kind = 'corrective' AND periodicity_value IS NULL AND periodicity_unit IS NULL)
  );
