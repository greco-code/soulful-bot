CREATE TABLE player_profiles (
  user_id BIGINT PRIMARY KEY CHECK (user_id > 0),
  nickname TEXT CHECK (nickname IS NULL OR (char_length(nickname) BETWEEN 1 AND 40 AND nickname = btrim(nickname) AND nickname !~ '[[:cntrl:]]')),
  input_message_id BIGINT CHECK (input_message_id > 0),
  input_expires_at TIMESTAMPTZ,
  CHECK ((input_message_id IS NULL) = (input_expires_at IS NULL))
);
