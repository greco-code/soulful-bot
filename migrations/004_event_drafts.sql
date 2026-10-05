ALTER TABLE organisations ADD COLUMN event_defaults JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN settings_revision INTEGER NOT NULL DEFAULT 0;
CREATE TABLE venues (
  id SERIAL PRIMARY KEY,
  organisation_id INTEGER NOT NULL REFERENCES organisations(id),
  name TEXT NOT NULL,
  aliases TEXT[] NOT NULL DEFAULT '{}',
  address TEXT NOT NULL,
  parking TEXT NOT NULL,
  contact TEXT NOT NULL,
  defaults JSONB NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (organisation_id, name)
);
ALTER TABLE events ADD COLUMN snapshot JSONB;
CREATE TABLE admin_drafts (
  id UUID PRIMARY KEY,
  organisation_id INTEGER NOT NULL REFERENCES organisations(id),
  actor_id BIGINT NOT NULL CHECK (actor_id > 0),
  source_chat_id BIGINT NOT NULL,
  source_topic_id INTEGER NOT NULL,
  settings_revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('defaults', 'venue', 'event')),
  payload JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP + INTERVAL '1 hour',
  confirmed_at TIMESTAMPTZ,
  event_id INTEGER,
  FOREIGN KEY (event_id, organisation_id) REFERENCES events(id, organisation_id)
);
