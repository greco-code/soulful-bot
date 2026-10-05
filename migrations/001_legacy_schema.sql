-- Preserve the legacy schema and existing IDs. New v2 constraints come later.
CREATE TABLE IF NOT EXISTS events (
  id SERIAL PRIMARY KEY,
  description TEXT NOT NULL,
  max_attendees INTEGER NOT NULL,
  message_id BIGINT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS attendees (
  id SERIAL PRIMARY KEY,
  event_id BIGINT NOT NULL REFERENCES events(id),
  user_id BIGINT,
  name TEXT NOT NULL,
  guest_of_user_id BIGINT
);
ALTER TABLE attendees ADD COLUMN IF NOT EXISTS guest_of_user_id BIGINT;

CREATE TABLE IF NOT EXISTS admins (
  id SERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE
);
