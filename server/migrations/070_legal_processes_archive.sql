ALTER TABLE legal_processes
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS archived_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS archive_reason TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_legal_processes_archived_at
  ON legal_processes (archived_at);
