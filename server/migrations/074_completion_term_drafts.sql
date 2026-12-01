CREATE TABLE IF NOT EXISTS ticket_completion_term_drafts (
  ticket_id VARCHAR(64) PRIMARY KEY,
  service_start_date VARCHAR(20) NOT NULL DEFAULT '',
  activities TEXT NOT NULL DEFAULT '',
  client_name VARCHAR(160) NOT NULL DEFAULT '',
  client_document VARCHAR(32) NOT NULL DEFAULT '',
  updated_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
