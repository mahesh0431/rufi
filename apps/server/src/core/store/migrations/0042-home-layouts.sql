-- Focus preferences have their own history, independent of record saves.
CREATE TABLE home_layouts (
  person_id TEXT NOT NULL REFERENCES people(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  request_id TEXT NOT NULL,
  layout TEXT NOT NULL CHECK (json_valid(layout)),
  origin TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (person_id, revision),
  UNIQUE (person_id, request_id)
) STRICT;

CREATE TABLE home_layout_proposals (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people(id),
  turn_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  base_revision INTEGER NOT NULL CHECK (base_revision >= 0),
  layout TEXT NOT NULL CHECK (json_valid(layout)),
  summary TEXT NOT NULL CHECK (json_valid(summary)),
  state TEXT NOT NULL CHECK (state IN ('pending', 'applied', 'cancelled', 'superseded')),
  applied_revision INTEGER,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (person_id, call_id),
  FOREIGN KEY (person_id, turn_id) REFERENCES turns (person_id, id),
  FOREIGN KEY (person_id, applied_revision) REFERENCES home_layouts (person_id, revision)
) STRICT;
CREATE UNIQUE INDEX home_layout_pending ON home_layout_proposals (person_id) WHERE state = 'pending';
