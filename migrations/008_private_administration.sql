ALTER TABLE organisations ADD COLUMN creation_key TEXT UNIQUE, ADD COLUMN creation_fingerprint TEXT,
  ADD CHECK ((creation_key IS NULL) = (creation_fingerprint IS NULL));
CREATE TABLE admin_sessions (
  actor_id BIGINT NOT NULL CHECK (actor_id > 0),
  chat_id BIGINT NOT NULL,
  organisation_id INTEGER REFERENCES organisations(id),
  token TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  form JSONB,
  form_expires_at TIMESTAMPTZ,
  panel_expires_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP + INTERVAL '1 hour',
  PRIMARY KEY (actor_id, chat_id),
  CHECK (chat_id = actor_id),
  CHECK ((form IS NULL) = (form_expires_at IS NULL))
);
CREATE TABLE known_users (
  user_id BIGINT PRIMARY KEY CHECK (user_id > 0),
  display_name TEXT NOT NULL,
  username TEXT
);
INSERT INTO known_users (user_id,display_name,username)
SELECT DISTINCT ON (actor_id) actor_id,actor_name,actor_username FROM attendance_operations
WHERE actor_name IS NOT NULL ORDER BY actor_id,id DESC;
ALTER TABLE event_cards DROP CONSTRAINT event_cards_organisation_id_chat_id_topic_id_fkey;
ALTER TABLE event_cards ADD CONSTRAINT card_private_source CHECK (chat_id < 0 OR chat_id = actor_id),
  ADD CHECK (topic_id >= 0);
ALTER TABLE admin_drafts DROP CONSTRAINT admin_drafts_kind_check;
ALTER TABLE admin_drafts ADD CONSTRAINT admin_drafts_kind_check CHECK (kind IN ('defaults','venue','event','edit')),
  ADD COLUMN target_event_id INTEGER,
  ADD COLUMN event_revision INTEGER,
  ADD FOREIGN KEY (target_event_id, organisation_id) REFERENCES events(id, organisation_id);
