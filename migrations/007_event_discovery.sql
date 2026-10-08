ALTER TABLE events ADD COLUMN starts_at TIMESTAMPTZ,
  ADD COLUMN ends_at TIMESTAMPTZ,
  ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0);
-- Only explicit ISO instants from reviewed structured snapshots. Legacy prose has no reliable date.
UPDATE events SET starts_at = (snapshot->'snapshot'->>'startsAt')::TIMESTAMPTZ,
  ends_at = (snapshot->'snapshot'->>'endsAt')::TIMESTAMPTZ
WHERE snapshot->'snapshot'->>'startsAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$'
  AND snapshot->'snapshot'->>'endsAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$';
ALTER TABLE events ADD CONSTRAINT event_times CHECK (
  (starts_at IS NULL AND ends_at IS NULL) OR
  (starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at)
);
CREATE INDEX events_organisation_start ON events(organisation_id, starts_at, id);
ALTER TABLE destinations ADD COLUMN chat_title TEXT,
  ADD CONSTRAINT destination_identity UNIQUE (id, organisation_id, chat_id, topic_id);
ALTER TABLE event_publications ADD CONSTRAINT publication_destination_identity
  FOREIGN KEY (destination_id, organisation_id, chat_id, topic_id)
  REFERENCES destinations(id, organisation_id, chat_id, topic_id);
ALTER TABLE attendance_operations ADD COLUMN actor_name TEXT,
  ADD COLUMN actor_username TEXT;
CREATE INDEX attendance_operations_event ON attendance_operations(organisation_id, event_id, id DESC);
ALTER TABLE admin_drafts ADD CONSTRAINT draft_organisation_identity UNIQUE (id, organisation_id);
CREATE TABLE event_cards (
  chat_id BIGINT NOT NULL,
  message_id BIGINT NOT NULL,
  organisation_id INTEGER NOT NULL REFERENCES organisations(id),
  topic_id INTEGER NOT NULL,
  actor_id BIGINT NOT NULL CHECK (actor_id > 0),
  event_id INTEGER,
  draft_id UUID,
  search TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (chat_id, message_id),
  CHECK (event_id IS NULL OR draft_id IS NULL),
  FOREIGN KEY (draft_id, organisation_id) REFERENCES admin_drafts(id, organisation_id),
  FOREIGN KEY (event_id, organisation_id) REFERENCES events(id, organisation_id),
  FOREIGN KEY (organisation_id, chat_id, topic_id) REFERENCES destinations(organisation_id, chat_id, topic_id) ON DELETE CASCADE
);
