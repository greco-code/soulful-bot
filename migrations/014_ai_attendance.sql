CREATE TABLE attendance_reviews (
  id UUID PRIMARY KEY,
  organisation_id INTEGER NOT NULL REFERENCES organisations(id),
  actor_id BIGINT NOT NULL CHECK(actor_id>0),
  chat_id BIGINT NOT NULL CHECK(chat_id<0 OR chat_id=actor_id),
  topic_id INTEGER NOT NULL CHECK(topic_id>=0),
  admin_source BOOLEAN NOT NULL,
  message_id BIGINT CHECK(message_id>0),
  request TEXT NOT NULL CHECK(length(request) BETWEEN 1 AND 3000),
  event_id INTEGER,
  event_revision INTEGER,
  action JSONB,
  target_id INTEGER,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP+INTERVAL '15 minutes',
  UNIQUE(actor_id,chat_id,topic_id),
  FOREIGN KEY(event_id,organisation_id) REFERENCES events(id,organisation_id),
  CHECK((event_id IS NULL)=(action IS NULL)),
  CHECK((event_id IS NULL)=(event_revision IS NULL))
);
