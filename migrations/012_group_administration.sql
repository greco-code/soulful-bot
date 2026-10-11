-- Retain private sessions while isolating group forms by administrator and topic.
ALTER TABLE admin_sessions DROP CONSTRAINT admin_sessions_check;
ALTER TABLE admin_sessions DROP CONSTRAINT admin_sessions_pkey;
ALTER TABLE admin_sessions ADD COLUMN topic_id INTEGER NOT NULL DEFAULT 0 CHECK (topic_id >= 0),
  ADD COLUMN input_message_id INTEGER CHECK (input_message_id > 0),
  ADD PRIMARY KEY (actor_id, chat_id, topic_id),
  ADD CONSTRAINT admin_session_source CHECK (
    (chat_id = actor_id AND topic_id = 0) OR (chat_id < 0 AND organisation_id IS NOT NULL)
  );
