-- Persist the private navigation message independently of form/token revisions.
ALTER TABLE admin_sessions ADD COLUMN panel_message_id INTEGER
  CHECK (panel_message_id > 0);
