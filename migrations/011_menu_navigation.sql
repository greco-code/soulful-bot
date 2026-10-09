ALTER TABLE admin_sessions ADD COLUMN event_list JSONB
  CHECK (event_list IS NULL OR jsonb_typeof(event_list) = 'object');
ALTER TABLE event_cards ADD COLUMN list_position JSONB
  CHECK (list_position IS NULL OR jsonb_typeof(list_position) = 'object'),
  ADD COLUMN active BOOLEAN NOT NULL DEFAULT true;
