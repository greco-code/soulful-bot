-- Refuse duplicate users/orphan guests rather than silently rewriting legacy data.
ALTER TABLE attendees ADD CONSTRAINT attendees_event_user UNIQUE (event_id, user_id);
CREATE UNIQUE INDEX attendees_manual_name ON attendees(event_id, name)
  WHERE user_id IS NULL AND guest_of_user_id IS NULL;
ALTER TABLE attendees ADD CONSTRAINT attendees_identity CHECK (
  (user_id IS NULL OR user_id > 0) AND (guest_of_user_id IS NULL OR guest_of_user_id > 0)
  AND NOT (user_id IS NOT NULL AND guest_of_user_id IS NOT NULL)
);
ALTER TABLE attendees ADD CONSTRAINT attendees_guest_host FOREIGN KEY (event_id, guest_of_user_id)
  REFERENCES attendees(event_id, user_id);
ALTER TABLE events ADD CONSTRAINT events_positive_capacity CHECK (max_attendees > 0) NOT VALID;
ALTER TABLE events ADD CONSTRAINT events_id_organisation UNIQUE (id, organisation_id);

CREATE TABLE attendance_operations (
  id BIGSERIAL PRIMARY KEY,
  organisation_id INTEGER NOT NULL,
  event_id INTEGER NOT NULL,
  actor_id BIGINT NOT NULL CHECK (actor_id > 0),
  request_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  action TEXT NOT NULL,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (event_id, request_key),
  UNIQUE (id, event_id, organisation_id),
  FOREIGN KEY (event_id, organisation_id) REFERENCES events(id, organisation_id)
);
CREATE TABLE attendance_history (
  id BIGSERIAL PRIMARY KEY,
  operation_id BIGINT NOT NULL,
  event_id INTEGER NOT NULL,
  organisation_id INTEGER NOT NULL,
  attendee_id INTEGER NOT NULL,
  user_id BIGINT,
  guest_of_user_id BIGINT,
  name TEXT NOT NULL,
  change_type TEXT NOT NULL CHECK (change_type IN ('added', 'removed')),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (operation_id, event_id, organisation_id)
    REFERENCES attendance_operations(id, event_id, organisation_id)
);
CREATE INDEX attendance_history_event ON attendance_history(organisation_id, event_id, id);
