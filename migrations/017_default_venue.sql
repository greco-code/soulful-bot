ALTER TABLE venues ADD CONSTRAINT venues_id_organisation_unique UNIQUE (id, organisation_id);
ALTER TABLE organisations ADD COLUMN default_venue_id INTEGER,
  ADD CONSTRAINT organisation_default_venue FOREIGN KEY (default_venue_id, id)
    REFERENCES venues (id, organisation_id);
