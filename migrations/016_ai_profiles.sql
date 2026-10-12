ALTER TABLE player_profiles ADD COLUMN ai_review JSONB,
  ADD CONSTRAINT player_profile_ai_review_object CHECK(ai_review IS NULL OR jsonb_typeof(ai_review)='object');
