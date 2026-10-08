ALTER TABLE organisations ADD COLUMN pin_settings JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(pin_settings)='object');
ALTER TABLE events ADD COLUMN pin_settings JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(pin_settings)='object');
ALTER TABLE event_publications
  ADD COLUMN pin_state TEXT CHECK (pin_state IN ('pending','pinned','failed','cancelled')),
  ADD COLUMN pin_error_code TEXT,
  ADD COLUMN pin_retry_at TIMESTAMPTZ,
  ADD COLUMN pin_attempts INTEGER NOT NULL DEFAULT 0 CHECK (pin_attempts>=0),
  ADD CONSTRAINT pin_sent_message CHECK (pin_state IS NULL OR (state='sent' AND message_id IS NOT NULL AND kind IN ('registration','announcement')));
