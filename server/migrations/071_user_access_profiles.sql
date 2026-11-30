CREATE TABLE IF NOT EXISTS user_access_profiles (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_key VARCHAR(40) NOT NULL CHECK (profile_key IN ('assistencia_tecnica', 'pos_obra')),
  granted_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, profile_key)
);

CREATE INDEX IF NOT EXISTS idx_user_access_profiles_profile_key
  ON user_access_profiles (profile_key);

-- Garante que todos os usuários existentes mantenham visão completa até serem segmentados pela administração
INSERT INTO user_access_profiles (user_id, profile_key)
SELECT u.id, p.profile_key
FROM users u
CROSS JOIN (VALUES ('assistencia_tecnica'), ('pos_obra')) AS p(profile_key)
ON CONFLICT (user_id, profile_key) DO NOTHING;
