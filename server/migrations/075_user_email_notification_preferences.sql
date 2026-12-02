ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email_notification_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_deadline_digest_date DATE NULL;
