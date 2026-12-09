-- Device data v2 (docs/adr/0039): retire the raw batch inbox (device_batches)
-- and raw value store (device_values) in favor of three vendor-neutral data
-- tables (device_summaries, device_readings, device_workouts) plus per-metric
-- coverage (device_sync). device_sources stays and gains last_sync_at and
-- reporting_zone.
DROP TABLE device_values;
DROP TABLE device_batches;

CREATE TABLE device_sources_new (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  system TEXT NOT NULL CHECK (system IN ('apple_health')),
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_sync_at TEXT,
  reporting_zone TEXT,
  paired_app_id TEXT,
  UNIQUE (person_id, id),
  UNIQUE (person_id, id, system),
  FOREIGN KEY (person_id, paired_app_id) REFERENCES paired_apps (person_id, id)
) STRICT;

INSERT INTO device_sources_new (id, person_id, system, name, created_at, last_sync_at, paired_app_id)
  SELECT id, person_id, system, name, created_at, last_batch_at, paired_app_id
  FROM device_sources ORDER BY rowid;

DROP TABLE device_sources;
ALTER TABLE device_sources_new RENAME TO device_sources;

CREATE UNIQUE INDEX device_sources_by_app ON device_sources (person_id, paired_app_id) WHERE paired_app_id IS NOT NULL;

CREATE TABLE device_sync (
  person_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  allowed_from TEXT,
  history_from TEXT,
  backfill_done INTEGER NOT NULL DEFAULT 0 CHECK (backfill_done IN (0, 1)),
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  policy_version INTEGER NOT NULL DEFAULT 1 CHECK (policy_version >= 1),
  last_status TEXT NOT NULL DEFAULT 'ok' CHECK (last_status IN ('ok', 'empty_guarded')),
  last_counts TEXT CHECK (last_counts IS NULL OR json_valid(last_counts)),
  PRIMARY KEY (person_id, source_id, metric),
  FOREIGN KEY (person_id, source_id) REFERENCES device_sources (person_id, id)
) STRICT, WITHOUT ROWID;

CREATE TABLE device_summaries (
  person_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  grain TEXT NOT NULL CHECK (grain IN ('15m', 'day')),
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  local_date TEXT,
  utc_offset INTEGER,
  sum REAL,
  avg REAL,
  min REAL,
  max REAL,
  sample_count INTEGER CHECK (sample_count IS NULL OR sample_count >= 0),
  PRIMARY KEY (person_id, source_id, metric, grain, start_ms),
  FOREIGN KEY (person_id, source_id) REFERENCES device_sources (person_id, id),
  CHECK (end_ms > start_ms),
  CHECK (grain != '15m' OR (start_ms % 900000 = 0 AND end_ms - start_ms = 900000 AND local_date IS NULL)),
  CHECK (grain != 'day' OR local_date IS NOT NULL),
  CHECK (sum IS NOT NULL OR avg IS NOT NULL)
) STRICT, WITHOUT ROWID;

CREATE TABLE device_readings (
  person_id TEXT NOT NULL,
  system TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  utc_offset INTEGER,
  time_zone TEXT,
  value REAL,
  value2 REAL,
  label TEXT,
  producer_id TEXT NOT NULL,
  producer_name TEXT NOT NULL,
  device TEXT,
  details TEXT CHECK (details IS NULL OR json_valid(details)),
  PRIMARY KEY (person_id, system, external_id),
  FOREIGN KEY (person_id, source_id, system) REFERENCES device_sources (person_id, id, system),
  CHECK (end_ms >= start_ms),
  CHECK (value IS NOT NULL OR label IS NOT NULL),
  CHECK (value2 IS NULL OR value IS NOT NULL),
  CHECK (metric != 'sleep' OR label IN ('in_bed', 'awake', 'asleep_unspecified', 'core', 'deep', 'rem', 'unknown'))
) STRICT, WITHOUT ROWID;

CREATE TABLE device_workouts (
  person_id TEXT NOT NULL,
  system TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  activity TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  duration_s REAL NOT NULL CHECK (duration_s >= 0),
  utc_offset INTEGER,
  time_zone TEXT,
  distance_m REAL,
  active_energy_kcal REAL,
  avg_hr REAL,
  max_hr REAL,
  indoor INTEGER CHECK (indoor IS NULL OR indoor IN (0, 1)),
  producer_id TEXT NOT NULL,
  producer_name TEXT NOT NULL,
  device TEXT,
  details TEXT CHECK (details IS NULL OR json_valid(details)),
  PRIMARY KEY (person_id, system, external_id),
  FOREIGN KEY (person_id, source_id, system) REFERENCES device_sources (person_id, id, system),
  CHECK (end_ms >= start_ms)
) STRICT, WITHOUT ROWID;

CREATE INDEX device_summaries_by_day ON device_summaries (person_id, metric, local_date) WHERE grain = 'day';
CREATE INDEX device_summaries_by_time ON device_summaries (person_id, grain, start_ms);
CREATE INDEX device_readings_by_metric ON device_readings (person_id, metric, start_ms);
CREATE INDEX device_readings_by_time ON device_readings (person_id, start_ms);
CREATE INDEX device_workouts_by_time ON device_workouts (person_id, start_ms);
