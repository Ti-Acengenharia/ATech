CREATE TABLE IF NOT EXISTS ticket_execution_photos (
  id BIGSERIAL PRIMARY KEY,
  ticket_id BIGINT NOT NULL REFERENCES tickets(source_id) ON DELETE CASCADE,
  file_name VARCHAR(255) NOT NULL,
  content_type VARCHAR(120) NOT NULL,
  file_size INT NOT NULL,
  content BYTEA NOT NULL,
  caption VARCHAR(300) NOT NULL DEFAULT '',
  uploaded_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  cvcrm_sent_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ticket_execution_photos_ticket_chrono
  ON ticket_execution_photos (ticket_id, created_at ASC, id ASC);
