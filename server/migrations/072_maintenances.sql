CREATE TABLE IF NOT EXISTS maintenance_plans (
  id BIGSERIAL PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  location_equipment VARCHAR(200) NOT NULL,
  category VARCHAR(80) NOT NULL DEFAULT 'geral',
  periodicity_value INT NOT NULL CHECK (periodicity_value > 0),
  periodicity_unit VARCHAR(20) NOT NULL DEFAULT 'months' CHECK (periodicity_unit IN ('days', 'months', 'years')),
  description TEXT NOT NULL DEFAULT '',
  default_provider VARCHAR(180) NOT NULL DEFAULT '',
  last_performed_at DATE NULL,
  next_due_date DATE NULL,
  last_alert_sent_for_due_date DATE NULL,
  last_alert_sent_at TIMESTAMPTZ NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  updated_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS maintenance_records (
  id BIGSERIAL PRIMARY KEY,
  plan_id BIGINT NOT NULL REFERENCES maintenance_plans(id) ON DELETE CASCADE,
  performed_at DATE NOT NULL,
  provider VARCHAR(180) NOT NULL DEFAULT '',
  cost NUMERIC(14, 2) NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS maintenance_record_evidences (
  id BIGSERIAL PRIMARY KEY,
  record_id BIGINT NOT NULL REFERENCES maintenance_records(id) ON DELETE CASCADE,
  file_name VARCHAR(255) NOT NULL,
  content_type VARCHAR(150) NOT NULL,
  file_size INT NOT NULL,
  content BYTEA NOT NULL,
  uploaded_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_maintenance_plans_next_due
  ON maintenance_plans (is_active, next_due_date);

CREATE INDEX IF NOT EXISTS idx_maintenance_records_plan_date
  ON maintenance_records (plan_id, performed_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_maintenance_evidences_record
  ON maintenance_record_evidences (record_id);
