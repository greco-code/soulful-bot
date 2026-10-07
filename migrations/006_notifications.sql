ALTER TABLE organisations ADD COLUMN notification_settings JSONB NOT NULL DEFAULT '{}';
ALTER TABLE events ADD COLUMN notification_settings JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN roster_dirty BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN roster_retry_at TIMESTAMPTZ;
ALTER TABLE event_publications DROP CONSTRAINT event_publications_kind_check,
  DROP CONSTRAINT event_publications_state_check,
  DROP CONSTRAINT event_publications_event_id_kind_chat_id_topic_id_key;
ALTER TABLE event_publications ADD CONSTRAINT event_publications_kind_check
  CHECK (kind IN ('registration', 'announcement', 'minimum_reached', 'below_minimum')),
  ADD CONSTRAINT event_publications_state_check
  CHECK (state IN ('pending', 'sending', 'sent', 'failed', 'uncertain', 'cancelled')),
  ADD COLUMN operation_id BIGINT,
  ADD FOREIGN KEY (operation_id, event_id, organisation_id) REFERENCES attendance_operations(id, event_id, organisation_id),
  ADD CHECK ((kind IN ('registration', 'announcement')) = (operation_id IS NULL));
CREATE UNIQUE INDEX publication_once ON event_publications(event_id, kind, chat_id, topic_id)
  WHERE operation_id IS NULL;
CREATE UNIQUE INDEX alert_once ON event_publications(operation_id, kind, destination_id)
  WHERE operation_id IS NOT NULL;
CREATE INDEX pending_publications ON event_publications(retry_at) WHERE state IN ('pending', 'failed');
CREATE TABLE telegram_chat_limits (chat_id BIGINT PRIMARY KEY, retry_at TIMESTAMPTZ NOT NULL);
ALTER TABLE events ADD COLUMN roster_attempts INTEGER NOT NULL DEFAULT 0;
