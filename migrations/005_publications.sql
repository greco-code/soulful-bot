ALTER TABLE events ADD COLUMN creation_key TEXT,
  ADD COLUMN registration_deleted BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX events_creation_key ON events(organisation_id, creation_key)
  WHERE creation_key IS NOT NULL;
CREATE TABLE event_publications (
  id BIGSERIAL PRIMARY KEY,
  organisation_id INTEGER NOT NULL,
  event_id INTEGER NOT NULL,
  destination_id INTEGER NOT NULL REFERENCES destinations(id),
  destination_name TEXT NOT NULL,
  chat_id BIGINT NOT NULL,
  topic_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('registration', 'announcement')),
  body TEXT NOT NULL,
  include_link BOOLEAN NOT NULL DEFAULT FALSE,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sending', 'sent', 'failed', 'uncertain')),
  message_id BIGINT,
  error_code TEXT,
  retry_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (event_id, organisation_id) REFERENCES events(id, organisation_id),
  FOREIGN KEY (organisation_id, chat_id, topic_id) REFERENCES destinations(organisation_id, chat_id, topic_id),
  UNIQUE(event_id, kind, chat_id, topic_id),
  CHECK (state <> 'sent' OR message_id IS NOT NULL)
);
CREATE UNIQUE INDEX one_registration_publication ON event_publications(event_id) WHERE kind = 'registration';
-- A step-6 preview did not authorise publication. Require a fresh preview after upgrading.
UPDATE admin_drafts SET expires_at = CURRENT_TIMESTAMP WHERE kind = 'event' AND confirmed_at IS NULL;
