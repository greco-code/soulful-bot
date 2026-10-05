CREATE TABLE app_admins (user_id BIGINT PRIMARY KEY CHECK (user_id > 0));
CREATE TABLE organisations (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100)
);
CREATE TABLE organisation_admins (
  organisation_id INTEGER NOT NULL REFERENCES organisations(id),
  user_id BIGINT NOT NULL CHECK (user_id > 0),
  PRIMARY KEY (organisation_id, user_id)
);
CREATE TABLE destinations (
  id SERIAL PRIMARY KEY,
  organisation_id INTEGER NOT NULL REFERENCES organisations(id),
  chat_id BIGINT NOT NULL CHECK (chat_id <> 0),
  topic_id INTEGER NOT NULL DEFAULT 0 CHECK (topic_id >= 0),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  purposes TEXT[] NOT NULL CHECK (cardinality(purposes) > 0 AND
    purposes <@ ARRAY['registrations', 'announcements', 'admin', 'notifications']::TEXT[] AND
    array_position(purposes, NULL) IS NULL),
  is_private BOOLEAN NOT NULL,
  CHECK (NOT ('notifications' = ANY(purposes)) OR is_private),
  UNIQUE (chat_id, topic_id),
  UNIQUE (organisation_id, chat_id, topic_id)
);

-- No guessed organisation/chat mapping for legacy records.
ALTER TABLE events ADD COLUMN organisation_id INTEGER REFERENCES organisations(id);
ALTER TABLE events ADD COLUMN chat_id BIGINT;
ALTER TABLE events ADD COLUMN topic_id INTEGER NOT NULL DEFAULT 0 CHECK (topic_id >= 0);
ALTER TABLE events ADD CONSTRAINT event_scope CHECK (
  (organisation_id IS NULL AND chat_id IS NULL AND topic_id = 0) OR
  (organisation_id IS NOT NULL AND chat_id IS NOT NULL)
);
ALTER TABLE events ADD CONSTRAINT event_destination FOREIGN KEY (organisation_id, chat_id, topic_id)
  REFERENCES destinations(organisation_id, chat_id, topic_id);
CREATE UNIQUE INDEX events_message_identity ON events(chat_id, message_id)
  WHERE chat_id IS NOT NULL AND message_id IS NOT NULL;
