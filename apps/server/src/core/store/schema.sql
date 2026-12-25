-- Rufi's one database. Connections must run `PRAGMA foreign_keys = ON`.
--
-- Person scope is a relation, not just a column: every person-owned row carries
-- person_id, and references between person-owned rows go through composite
-- foreign keys (person_id, id), so a row for one person can never point at
-- another person's row. File bytes are shared and carry no person.
--
-- Dates are text at the precision they were known: 'YYYY', 'YYYY-MM' or
-- 'YYYY-MM-DD' (times as ISO 8601). Values are stored as printed.
--
-- The record changes only through a save (docs/adr/0005): one transaction
-- that writes the records, each record's before and after (record_changes)
-- and the save's receipt in the transcript. A record is never deleted:
-- removing it sets removed, and its history stays. A record's sources
-- (record_sources) are what its values rest on: the user's messages and
-- document pages. A date said in words keeps those words beside it
-- (*_words), counted from that message's time.

CREATE TABLE people (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL
) STRICT;

-- A person's profile: the few facts about them their record is read with,
-- such as which lab range fits. One per person, made with the person (its
-- id is theirs), each value empty until given; never removed: a value is
-- cleared instead. It changes only by a save, like any record: from the
-- chat, the welcome, the profile page or Settings.
CREATE TABLE profiles (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  birth_date TEXT,             -- at the precision given: 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD'
  birth_date_words TEXT,
  sex_for_ranges TEXT CHECK (sex_for_ranges IN ('female', 'male')), -- only for choosing lab ranges
  blood_group TEXT CHECK (blood_group IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
  height REAL,                 -- as given, in height_unit
  height_unit TEXT CHECK (height_unit IN ('cm', 'in')),
  removed INTEGER NOT NULL DEFAULT 0, -- always 0: the record's reads expect it
  UNIQUE (person_id, id),
  CHECK (id = person_id)
) STRICT;

-- The profile as the record reads and saves it (its kind's table): its
-- values with the person's name, which stays in people. A save changes it
-- here, and the trigger puts each value back where it lives.
CREATE VIEW profile_rows AS
  SELECT p.rowid AS rowid, p.id, p.person_id, people.display_name AS name,
    p.birth_date, p.birth_date_words, p.sex_for_ranges, p.blood_group,
    p.height, p.height_unit, p.removed
  FROM profiles p JOIN people ON people.id = p.person_id;

CREATE TRIGGER profile_rows_change INSTEAD OF UPDATE ON profile_rows
BEGIN
  UPDATE people SET display_name = NEW.name WHERE id = OLD.person_id;
  UPDATE profiles SET
    birth_date = NEW.birth_date, birth_date_words = NEW.birth_date_words,
    sex_for_ranges = NEW.sex_for_ranges, blood_group = NEW.blood_group,
    height = NEW.height, height_unit = NEW.height_unit, removed = NEW.removed
  WHERE person_id = OLD.person_id AND id = OLD.id;
END;

-- Original bytes, exactly as they came, shared across people. The bytes are
-- in files/<id> in the data folder, written and synced before any row points
-- to them; a row is only added with a document page that uses it, and goes
-- (with its bytes) once no live page of anyone uses it.
CREATE TABLE files (
  id TEXT PRIMARY KEY,   -- sha256 of the bytes, hex
  size INTEGER NOT NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif')),
  created_at TEXT NOT NULL
) STRICT;

-- What the user added for a person: one PDF, or one or more photos added
-- together (an add), or a document Rufi AI split from an add (from_document
-- names the add). Its pages point to the files. Rufi AI says what it is
-- when it sorts the add: its kind, its date, and for a report its lab and
-- number. A deleted document stays as a tombstone (docs/adr/0015): its row
-- and its pages' names and positions, for the history and sources that
-- point at them; its files, reader's work, readings and draft items are
-- gone. An upload is unsent while it sits in the chat box: it is out of
-- every list and tool until the person sends it, and taking its chip out
-- removes it.
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  added_at TEXT NOT NULL,
  added_from TEXT NOT NULL CHECK (added_from IN ('documents_page', 'chat')),
  kind TEXT CHECK (kind IN ('lab_report', 'prescription', 'letter', 'other')), -- as Rufi AI sorted it (or an older Rufi read it); null until then
  date TEXT,             -- its date, as Rufi AI sorted it (a report's collection date), at its precision; null until then
  issuer TEXT,           -- a report's lab or clinic, as printed, as Rufi AI sorted it
  report_number TEXT,    -- a report's number, as printed
  version INTEGER NOT NULL DEFAULT 0, -- rises whenever its draft items or pages change (a sort, a fix, a reading)
  deleted_at TEXT,       -- when the person deleted it: a tombstone, out of every list and action
  from_document TEXT,    -- the add Rufi AI split it from; null for an add
  sent_at TEXT,          -- when the person sent it in a message; null while it waits unsent in the chat box (a split document has its add's)
  UNIQUE (person_id, id),
  FOREIGN KEY (person_id, from_document) REFERENCES documents (person_id, id)
) STRICT;

-- A document's pages in order: a page of a PDF, or a whole photo (page 1).
-- The same content belongs to at most one live document per person. A
-- page's position is its place in the add, and a page keeps it when a split
-- moves it to another document of the add: pages 3 and 4 of an add are
-- pages 3 and 4 of the document split from it.
CREATE TABLE document_pages (
  person_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  position INTEGER NOT NULL,   -- 1, 2, 3... in the document
  file_id TEXT REFERENCES files (id), -- null once its document is deleted
  page_in_file INTEGER NOT NULL, -- 1, 2, 3... in the file
  file_name TEXT NOT NULL,     -- the file's name as it was added
  -- The page's outcome after reading.
  state TEXT CHECK (state IN ('read', 'nothing_here', 'unreadable', 'not_looked_at')),
  state_why TEXT,              -- why it is unreadable
  PRIMARY KEY (person_id, document_id, position),
  UNIQUE (person_id, file_id, page_in_file),
  FOREIGN KEY (person_id, document_id) REFERENCES documents (person_id, id)
) STRICT;

-- A task Rufi AI handed to an agent, one row per hand-off (jobs.ts). kind
-- says what the task is; only document_read now: reading pages of a
-- document. start_agent or send_agent with documents opens one, working;
-- a save_reading from the agent or one below it saves its pages (the
-- oldest hand-off whose message the agent has taken), and it is done once
-- every page it asked for is saved; it ends, with why, when the
-- agent and everything below it have stopped with pages unsaved. A
-- save_reading with none open makes one, done. An older reader's job keeps
-- its error, usage and reader.
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('document_read')),
  agent_id TEXT,                       -- the agent it was handed to, in agents.sqlite; null for an older reader's
  call_id TEXT,                        -- the start_agent or send_agent call that handed it over, its message's id there; null when a save made it
  state TEXT NOT NULL CHECK (state IN ('working', 'done', 'ended')),
  ended_why TEXT CHECK (ended_why IN ('not_started', 'no_save', 'stopped', 'failed', 'agent_lost', 'deleted')),
  document_id TEXT,                    -- document_read: the document
  targets TEXT,                        -- document_read: the page positions it asked for (JSON array)
  started_at TEXT,
  ended_at TEXT,
  error TEXT,                          -- an older reader's: why it failed, in words for the person
  usage TEXT,                          -- an older reader's runs' AI use, summed (JSON)
  reader TEXT,                         -- an older reader's version (JSON)
  created_at TEXT NOT NULL,
  UNIQUE (person_id, id),
  FOREIGN KEY (person_id, document_id) REFERENCES documents (person_id, id),
  CHECK ((state = 'ended') = (ended_why IS NOT NULL)),
  CHECK ((kind = 'document_read') = (document_id IS NOT NULL AND targets IS NOT NULL))
) STRICT;

-- What Rufi AI drafted from a page copy (or an older reader read) and the
-- person hasn't saved yet: one row per item, never part of the record (no
-- answer, Overview or trend counts it). Written by a sort, at version 1,
-- each naming its page and the reading whose copy it cites (job_id). Its
-- fields as Rufi AI gave them are kept as they came (original); a fix
-- changes fields and raises the version.
CREATE TABLE draft_items (
  id TEXT PRIMARY KEY,         -- UUIDv7
  person_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  page INTEGER NOT NULL,       -- the page's position
  seq INTEGER NOT NULL,        -- its order on the page
  job_id TEXT NOT NULL,        -- the reading whose copy of the page it cites (an older Rufi's: the reading that made it)
  kind TEXT NOT NULL CHECK (kind IN ('lab_result')),
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'dismissed')),
  fields TEXT NOT NULL,        -- the item's fields now (JSON, as printed)
  original TEXT NOT NULL,      -- Rufi AI's fields (an older Rufi's: the reader's), never changed (JSON)
  unsure TEXT NOT NULL DEFAULT '[]', -- why it is worth a look: Rufi AI's reason (an older Rufi's: the reader's words and Rufi's checks) (JSON)
  quote TEXT,                  -- the text it came from, as in the page copy, for the screen; null for an older Rufi's
  saved_as TEXT CHECK (saved_as IN ('new', 'another_source', 'correction')),
  record_kind TEXT,
  record_id TEXT,
  operation_id TEXT,
  dismissed_by TEXT,           -- the AI's call that dismissed it
  created_at TEXT NOT NULL,
  UNIQUE (person_id, id),
  FOREIGN KEY (person_id, document_id, page) REFERENCES document_pages (person_id, document_id, position),
  FOREIGN KEY (person_id, job_id) REFERENCES jobs (person_id, id),
  FOREIGN KEY (person_id, operation_id) REFERENCES operations (person_id, id),
  CHECK ((status = 'saved') = (operation_id IS NOT NULL)),
  CHECK ((status = 'dismissed') = (dismissed_by IS NOT NULL))
) STRICT;

-- The reader's copy of a page: the page as Markdown, exactly as printed, with the reader's marks
-- for what was unclear. One per page of a file and reading: known by the
-- file page (person, file, page in file) and the reading's job, never by
-- the document the page is in now. A run of the reading saves it again in
-- place until the reading ends; a new reading of the page adds its own.
-- Gone with the page's document.
CREATE TABLE page_copies (
  person_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  page_in_file INTEGER NOT NULL,
  job_id TEXT NOT NULL,        -- the reading that copied it
  attempt INTEGER NOT NULL,    -- the run that saved it, for information only
  outcome TEXT NOT NULL CHECK (outcome IN ('read', 'nothing_here', 'unreadable')),
  copy TEXT NOT NULL,          -- the page as Markdown (HTML tables allowed), as the reader wrote it
  why TEXT,                    -- why it is unreadable
  saved_at TEXT NOT NULL,
  sorted_at TEXT,              -- when Rufi AI sorted this page from it; null until then
  PRIMARY KEY (person_id, file_id, page_in_file, job_id),
  FOREIGN KEY (person_id, file_id, page_in_file) REFERENCES document_pages (person_id, file_id, page_in_file),
  FOREIGN KEY (person_id, job_id) REFERENCES jobs (person_id, id)
) STRICT;

-- One of a person's tests, such as Creatinine, or a measurement such as
-- Blood pressure: what their results are shown under, whatever each lab
-- printed. The AI chooses each result's test when it saves it, and the
-- test's name and section, in its own words (docs/adr/0028). Never removed:
-- a test with no current results isn't shown.
CREATE TABLE tests (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  category TEXT NOT NULL CHECK (category IN ('lab', 'measurement')), -- which page its results are on: the AI's choice with the person
  name TEXT NOT NULL,          -- the AI's plain name for it, e.g. 'Creatinine'
  section TEXT,                -- the AI's words, e.g. 'Kidney'; none shows last
  unit TEXT,                   -- the unit its results' test_number is in, as the AI gave it; none for a test with no unit
  -- The device type it is the same as ('blood_pressure', 'weight'), so a
  -- clinic's values and a watch's or cuff's share one chart
  -- (unified_measurements). Its unit is then mmHg or kg, set by Rufi.
  canonical_key TEXT,
  removed INTEGER NOT NULL DEFAULT 0, -- always 0: a test is never removed
  UNIQUE (person_id, id),
  UNIQUE (person_id, canonical_key)
) STRICT;

CREATE TABLE results (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  test_id TEXT NOT NULL,       -- the person's test it belongs to, the AI's choice
  document_id TEXT,            -- the report it was read from: its results show together; null when typed in
  lab TEXT,                    -- that report's lab or clinic, as printed; stays when the document is deleted
  test_name TEXT NOT NULL,     -- as printed
  test_number REAL,            -- the AI's number for it in its test's unit; none: not on the test's line
  test_second_number REAL,     -- the same for its second number
  value_text TEXT NOT NULL,    -- as printed, e.g. '<5', '6.8', 'Negative'
  comparator TEXT,             -- '<', '<=', '>' or '>=' when printed; '<5' is not 5
  value_number REAL,           -- the plain number, when there is one
  second_number REAL,          -- a two-value result's second number: a blood pressure '128/84' is 128 and 84
  unit TEXT,                   -- as printed
  reference_range TEXT,        -- as printed
  ref_low REAL,                -- the printed range's lower end, in the printed unit; null when it has none or isn't a plain range
  ref_high REAL,               -- its upper end, the same
  flag_text TEXT,              -- 'High' / 'Low' only as printed; Rufi adds none
  context_text TEXT,           -- method or context as printed, e.g. 'Calculated', 'Fasting'
  measured_at TEXT,            -- when the sample was taken, or the measurement made (precision date or time)
  measured_words TEXT,         -- the words for measured_at: the user's, or the date as printed with its label
  entered_at TEXT NOT NULL,    -- when it entered Rufi
  replaces_id TEXT,            -- an amended result points at the one it replaces
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, id),
  FOREIGN KEY (person_id, test_id) REFERENCES tests (person_id, id),
  FOREIGN KEY (person_id, document_id) REFERENCES documents (person_id, id),
  FOREIGN KEY (person_id, replaces_id) REFERENCES results (person_id, id),
  CHECK (ref_low IS NULL OR ref_high IS NULL OR ref_low <= ref_high)
) STRICT;

-- One use of a medicine or supplement. Several uses of one medicine can
-- coexist (a morning and a night dose); each stops on its own.
CREATE TABLE medicine_uses (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  name TEXT NOT NULL,          -- as the label or the person says it: 'Shelcal 500'
  display_name TEXT,           -- what the screens call it, when the label isn't plain: 'Calcium + vitamin D3'
  strength TEXT,               -- '500 mg'
  amount TEXT,                 -- how much is taken: '1 tablet'
  directions TEXT,             -- how to take it, as printed or said, whole: '1-0-1 after food × 5 days'
  route TEXT,
  purpose TEXT,
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('current', 'paused', 'stopped', 'completed', 'unknown')),
  started TEXT,
  started_words TEXT,
  ended TEXT,
  ended_words TEXT,
  removed INTEGER NOT NULL DEFAULT 0,
  -- Its timing, beside the directions (docs/adr/0031). Rufi AI works it out
  -- with the person; code never reads the directions.
  times TEXT CHECK (times IS NULL OR json_valid(times)), -- local times of day, a JSON array of 'HH:MM', sorted and distinct; null: not known or as needed
  days TEXT,                   -- which days, an RFC 5545 rule ('FREQ=WEEKLY;BYDAY=SU'); null: every day
  until TEXT,                  -- the last dose, at its precision ('2026-11-06T08:00'); null: no planned end
  until_words TEXT,
  remind INTEGER NOT NULL DEFAULT 0 CHECK (remind IN (0, 1)), -- 1: a Mac notice at its times
  UNIQUE (person_id, id)
) STRICT;

-- One episode of a symptom; a symptom that comes back is a new episode.
CREATE TABLE symptoms (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('ongoing', 'resolved', 'unknown')),
  onset TEXT,
  onset_words TEXT,
  ended TEXT,
  ended_words TEXT,
  severity TEXT,
  location TEXT,
  intermittent INTEGER,        -- 1 comes and goes, 0 constant; null unknown
  details TEXT,
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, id)
) STRICT;

CREATE TABLE conditions (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  name TEXT NOT NULL,
  certainty TEXT NOT NULL DEFAULT 'unknown' CHECK (certainty IN ('suspected', 'diagnosed', 'unknown')),
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('ongoing', 'resolved', 'unknown')),
  recognised TEXT,
  recognised_words TEXT,
  resolved TEXT,
  resolved_words TEXT,
  details TEXT,
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, id)
) STRICT;

-- An allergy or intolerance. Only a change to its status makes it inactive;
-- a reaction that ended doesn't.
CREATE TABLE allergies (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  substance TEXT NOT NULL,
  reaction TEXT,
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('active', 'inactive', 'unknown')),
  certainty TEXT NOT NULL DEFAULT 'unknown' CHECK (certainty IN ('confirmed', 'suspected', 'unknown')),
  asserted TEXT,               -- the day the user said it: their message's date
  reacted TEXT,                -- when the reaction happened
  reacted_words TEXT,
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, id)
) STRICT;

-- A visit (docs/adr/0021), its kind in the person's words: one that
-- happened, or an appointment to come (planned). A stay is admitted on date,
-- discharged on ended. One that happened keeps the doctor's words as
-- written, in Markdown with the paper's own headings; for a visit told in
-- the chat, the person's words. The records saved from it cite it in
-- record_sources. An appointment that happened becomes completed, the same
-- row. What an appointment is about is in record_links.
CREATE TABLE visits (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('planned', 'completed', 'cancelled')),
  setting TEXT NOT NULL DEFAULT 'unknown',
  date TEXT,                   -- when it happened, or is planned; a hospital stay's admission
  date_words TEXT,
  ended TEXT,                  -- a hospital stay's discharge
  ended_words TEXT,
  doctor TEXT,                 -- as written: 'Dr A. Fictional, MBBS'
  place TEXT,                  -- as written: 'Lakeview Family Clinic'
  reason TEXT,                 -- a short line for lists: why they went, or the diagnosis, as written
  as_written TEXT,             -- the doctor's words as written (Markdown); none before it happened
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, id),
  CHECK (status != 'planned' OR date IS NOT NULL)
) STRICT;

-- A procedure or an immunisation. Planned care is not done care.
CREATE TABLE care_events (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  type TEXT NOT NULL CHECK (type IN ('procedure', 'immunisation')),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('planned', 'done', 'not_done', 'unknown')),
  date TEXT,
  date_words TEXT,
  provider TEXT,
  details TEXT,
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, id)
) STRICT;

-- "None known", as the user said it on a day: a dated statement, never
-- current while an active allergy is.
CREATE TABLE none_known (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  category TEXT NOT NULL CHECK (category IN ('allergies')),
  asserted TEXT,               -- the day the user said it: their message's date
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, id)
) STRICT;

-- Something to come back to that isn't an appointment: a question to ask, a
-- test to repeat. What it is about is in record_links.
CREATE TABLE follow_ups (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  title TEXT NOT NULL,
  due_kind TEXT NOT NULL DEFAULT 'none' CHECK (due_kind IN ('date', 'next_visit', 'none')),
  due_date TEXT,               -- at its precision; only with due_kind 'date'
  due_words TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
  outcome TEXT,
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, id),
  CHECK ((due_kind = 'date') = (due_date IS NOT NULL))
) STRICT;

-- A health thread: one name for what belongs together, such as Thyroid, and
-- the test its chart shows. A record like any other: only a save changes it.
-- Its other records are in record_links; its latest value, medicine and next
-- step are read from them, never stored here.
CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  name TEXT NOT NULL,          -- 'Thyroid', in the person's or the AI's plain words
  main_test_id TEXT,           -- the test it leads with; none for a thread without one
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (person_id, id),
  FOREIGN KEY (person_id, main_test_id) REFERENCES tests (person_id, id)
) STRICT;

-- Which records belong together: what a thread holds, what a follow-up or an
-- appointment is about. A thread links tests, not each value, so a new value
-- needs no new link. Each is added by a save and may be taken off by a later
-- one (removed_by); it is never deleted.
--
-- The generated columns are only for SQLite: each holds the id when the end
-- is of that kind, so a real (person_id, id) foreign key checks it. Code
-- reads and writes from_kind, from_id, to_kind and to_id.
CREATE TABLE record_links (
  person_id TEXT NOT NULL,
  from_kind TEXT NOT NULL CHECK (from_kind IN ('thread', 'follow_up', 'visit')),
  from_id TEXT NOT NULL,
  to_kind TEXT NOT NULL CHECK (to_kind IN ('test', 'result', 'medicine_use', 'symptom', 'condition', 'allergy', 'visit', 'care_event', 'follow_up')),
  to_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,  -- the save that added it
  removed_by TEXT,             -- the save that took it off
  from_thread TEXT GENERATED ALWAYS AS (CASE from_kind WHEN 'thread' THEN from_id END) VIRTUAL,
  from_follow_up TEXT GENERATED ALWAYS AS (CASE from_kind WHEN 'follow_up' THEN from_id END) VIRTUAL,
  from_visit TEXT GENERATED ALWAYS AS (CASE from_kind WHEN 'visit' THEN from_id END) VIRTUAL,
  to_test TEXT GENERATED ALWAYS AS (CASE to_kind WHEN 'test' THEN to_id END) VIRTUAL,
  to_result TEXT GENERATED ALWAYS AS (CASE to_kind WHEN 'result' THEN to_id END) VIRTUAL,
  to_medicine_use TEXT GENERATED ALWAYS AS (CASE to_kind WHEN 'medicine_use' THEN to_id END) VIRTUAL,
  to_symptom TEXT GENERATED ALWAYS AS (CASE to_kind WHEN 'symptom' THEN to_id END) VIRTUAL,
  to_condition TEXT GENERATED ALWAYS AS (CASE to_kind WHEN 'condition' THEN to_id END) VIRTUAL,
  to_allergy TEXT GENERATED ALWAYS AS (CASE to_kind WHEN 'allergy' THEN to_id END) VIRTUAL,
  to_visit TEXT GENERATED ALWAYS AS (CASE to_kind WHEN 'visit' THEN to_id END) VIRTUAL,
  to_care_event TEXT GENERATED ALWAYS AS (CASE to_kind WHEN 'care_event' THEN to_id END) VIRTUAL,
  to_follow_up TEXT GENERATED ALWAYS AS (CASE to_kind WHEN 'follow_up' THEN to_id END) VIRTUAL,
  FOREIGN KEY (person_id, operation_id) REFERENCES operations (person_id, id),
  FOREIGN KEY (person_id, removed_by) REFERENCES operations (person_id, id),
  FOREIGN KEY (person_id, from_thread) REFERENCES threads (person_id, id),
  FOREIGN KEY (person_id, from_follow_up) REFERENCES follow_ups (person_id, id),
  FOREIGN KEY (person_id, from_visit) REFERENCES visits (person_id, id),
  FOREIGN KEY (person_id, to_test) REFERENCES tests (person_id, id),
  FOREIGN KEY (person_id, to_result) REFERENCES results (person_id, id),
  FOREIGN KEY (person_id, to_medicine_use) REFERENCES medicine_uses (person_id, id),
  FOREIGN KEY (person_id, to_symptom) REFERENCES symptoms (person_id, id),
  FOREIGN KEY (person_id, to_condition) REFERENCES conditions (person_id, id),
  FOREIGN KEY (person_id, to_allergy) REFERENCES allergies (person_id, id),
  FOREIGN KEY (person_id, to_visit) REFERENCES visits (person_id, id),
  FOREIGN KEY (person_id, to_care_event) REFERENCES care_events (person_id, id),
  FOREIGN KEY (person_id, to_follow_up) REFERENCES follow_ups (person_id, id),
  CHECK (NOT (from_kind = to_kind AND from_id = to_id))
) STRICT;

-- The notices Rufi gave (docs/adr/0012, 0031): for a follow-up or an
-- appointment, the due it was for and the last state told; for a medicine,
-- the latest dose told or passed over. Operational state, not the record: no
-- save writes it and no history keeps it. Only the notice claim
-- (core/record/notices.ts) writes it.
CREATE TABLE notices (
  person_id TEXT NOT NULL,
  follow_up_id TEXT,
  visit_id TEXT,
  medicine_use_id TEXT,
  told TEXT NOT NULL,          -- the due or the dose, as it was when told: 'YYYY-MM-DDTHH:MM', or a due at its precision
  state TEXT CHECK (state IN ('due', 'overdue')), -- a medicine has none; an appointment is never overdue
  UNIQUE (person_id, follow_up_id),
  UNIQUE (person_id, visit_id),
  UNIQUE (person_id, medicine_use_id),
  FOREIGN KEY (person_id, follow_up_id) REFERENCES follow_ups (person_id, id),
  FOREIGN KEY (person_id, visit_id) REFERENCES visits (person_id, id),
  FOREIGN KEY (person_id, medicine_use_id) REFERENCES medicine_uses (person_id, id),
  CHECK ((follow_up_id IS NOT NULL) + (visit_id IS NOT NULL) + (medicine_use_id IS NOT NULL) = 1),
  CHECK ((medicine_use_id IS NOT NULL) = (state IS NULL)),
  CHECK (visit_id IS NULL OR state = 'due')
) STRICT;

-- The dose log (docs/adr/0033): what the person said happened to a dose of
-- a medicine: taken, skipped, or a log cleared (an undo). Kept as it came,
-- outside the record: no save writes it, and a row never changes or goes.
-- The id is made where it was logged and kept across a retry. A dose's
-- state is its row with the latest logged_at, then received_at.
CREATE TABLE dose_log (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  medicine_use_id TEXT NOT NULL,
  dose_at TEXT NOT NULL,       -- the dose: local 'YYYY-MM-DDTHH:MM', its date and time as rung or shown
  state TEXT NOT NULL CHECK (state IN ('taken', 'skipped', 'cleared')),
  taken_at TEXT,               -- when taken, when said and not the moment it was logged (UTC)
  logged_at TEXT NOT NULL,     -- when the person logged it, on the device they used (UTC)
  received_at TEXT NOT NULL,   -- when Rufi stored it (UTC)
  logged_by TEXT NOT NULL,     -- 'mac', 'rufi_ai' or 'app:<paired app id>'
  FOREIGN KEY (person_id, medicine_use_id) REFERENCES medicine_uses (person_id, id)
) STRICT;
CREATE INDEX dose_log_by_dose ON dose_log (person_id, dose_at);

-- Each person's reminder setting (docs/adr/0012, amended): what a medicine
-- reminder shows (the time, how many, or which ones) and where it rings
-- (their iPhone, the Mac, or both). A setting, not the record: no save or
-- history. Null is the default: How many, on the Mac, until they choose.
-- Where it rings counts only while an iPhone is paired for the person;
-- pairing or unpairing one writes nothing here.
CREATE TABLE reminder_settings (
  person_id TEXT PRIMARY KEY REFERENCES people (id),
  show TEXT CHECK (show IN ('time', 'count', 'names')),
  ring TEXT CHECK (ring IN ('iphone', 'mac', 'both'))
) STRICT;

-- Rufi-wide settings, such as the emergency region. One row per key.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

-- Each person's one chat with Rufi's AI, made in the same transaction as the
-- person (transcripts.addFirstPerson). Chats and their transcripts are
-- Rufi's own (docs/adr/0004). The agent's thread is only a pointer: a new
-- one can start at any time.
CREATE TABLE chats (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL UNIQUE REFERENCES people (id), -- one chat per person
  model TEXT,                  -- the model chosen for it, one of Rufi's four; null: a new chat's, set when the first message goes
  effort TEXT CHECK (effort IN ('low', 'medium', 'high', 'xhigh')), -- how hard the AI thinks, chosen for it; null: Rufi's default
  thread_id TEXT,              -- the agent's thread; none until the first message
  thread_provider TEXT,        -- whose thread it is, so another agent never reuses it
  thread_model TEXT,           -- the model the thread started with
  thread_tools TEXT,           -- the tool set it started with (a thread keeps its tools)
  revision INTEGER NOT NULL DEFAULT 0, -- grows with every change to the transcript
  context_tokens INTEGER,      -- the tokens of the thread's last request to the model, as the agent last reported them
  context_window INTEGER,      -- the model's context window then; null: the agent didn't say
  context_thread TEXT,         -- the thread they are of: shown only while it is the chat's thread
  created_at TEXT NOT NULL,
  model_provider TEXT,         -- the provider its model runs on, kept with the choice
  UNIQUE (person_id, id)
) STRICT;

-- One per reply. Final once it has ended. A reply whose message brings
-- documents to read starts with Rufi's part, before the agent's turn
-- exists: its agent turn and thread are filled when the agent starts, and
-- stay null when it ended in Rufi's part.
CREATE TABLE turns (
  id TEXT PRIMARY KEY,         -- UUIDv7
  person_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  agent_turn_id TEXT,          -- the agent's own id for it
  thread_id TEXT,              -- the agent's thread it ran on: a turn on another thread than the one before started afresh
  model TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'person' CHECK (origin IN ('person', 'rufi')), -- who started it: a Rufi event's turn can only read
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'interrupted', 'failed')),
  end_reason TEXT CHECK (end_reason IN ('stopped', 'timeout', 'usage_limit', 'rate_limit', 'sign_in', 'connection', 'provider_failed', 'save_failed')),
  end_text TEXT,               -- why it didn't complete, for the screen
  resets_at TEXT,              -- a usage limit's reset time, when the provider gave one
  started_at TEXT NOT NULL,
  ended_at TEXT,
  effort TEXT,                 -- the effort it ran with, as Rufi passed it; null: from before replies kept it
  UNIQUE (person_id, id),
  UNIQUE (chat_id, agent_turn_id),
  FOREIGN KEY (person_id, chat_id) REFERENCES chats (person_id, id)
) STRICT;

-- A chat's transcript, in order: your messages (steers marked), one
-- line per thing the agent did with everything it sent and got back, the
-- agent's reasoning and its replies, Rufi's receipts, Rufi's events
-- (its own factual lines, never the person's words), the line of each
-- visit brief, the messages of the agents Rufi AI started, where Rufi
-- AI took them, and the question cards Rufi AI asked with. Stored before
-- anyone is shown it.
CREATE TABLE transcript_entries (
  id TEXT PRIMARY KEY,         -- UUIDv7; a message keeps the id the agent got with it
  person_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  seq INTEGER NOT NULL,        -- 1, 2, 3... in the chat
  turn_id TEXT,                -- the reply it belongs to
  kind TEXT NOT NULL CHECK (kind IN ('message', 'steer', 'activity', 'reply', 'reasoning', 'receipt', 'event', 'brief', 'agent', 'question')),
  text TEXT NOT NULL,          -- the message or the reply as it came; an activity's text as the agent reported it (the command, the tool, a note's words); the reasoning's summary; a receipt's, an event's or a brief's line; an agent's message in its own words, as it sent it (empty when it stopped)
  activity TEXT CHECK (activity IN ('tool', 'command', 'web_search', 'file_change', 'sub_agent', 'compaction', 'picture', 'note', 'reading', 'other')), -- reading: Rufi's reader copying one document, in Rufi's part of a reply
  detail TEXT,                 -- an activity's second reported part: a tool's arguments, a command's exit code; a picture's path, whole; a reading's progress
  details TEXT,                -- an activity's or reasoning's everything, as the agent gave it (JSON); a reading's job and document; an event's kind and facts (JSON); an agent's message's agent, its name then and why it came: {"agent", "title", "about": done, asked, wrote, stopped or failed} (JSON); a receipt's structured payload (JSON); null: none
  refs TEXT,                   -- a message's references, its chips (JSON); null: none
  status TEXT CHECK (status IN ('running', 'done', 'failed', 'stopped')),
  agent_item_id TEXT,          -- the agent's id for a reply or an activity, to update it
  revision INTEGER NOT NULL,   -- the chat's revision when it last changed
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  questions TEXT CHECK (questions IS NULL OR kind = 'reply'), -- a reply's questions, as the AI gave them (JSON), kept apart from its answer; null: none
  card TEXT,                   -- a question card as Rufi AI gave it with ask: {"kind": "choice", "key", "details"?, "question", "answers": [{"label", "description"?, "recommended"?}]} (JSON); only a question has one, and always
  answer TEXT,                 -- a question card's answer: the message whose click went to Rufi AI first and the answer it chose, {"message", "index"} (JSON); null: none yet
  UNIQUE (person_id, id),
  UNIQUE (chat_id, seq),
  FOREIGN KEY (person_id, chat_id) REFERENCES chats (person_id, id),
  FOREIGN KEY (person_id, turn_id) REFERENCES turns (person_id, id),
  -- An activity line has its kind and status. A reply has a status from
  -- Codex 0.163 on: running until the agent gave it whole, then done; one
  -- cut when its turn ended (a message sent into it cuts the answer) is stopped. An
  -- older reply has none. Nothing else has either.
  CHECK ((kind = 'activity') = (activity IS NOT NULL)),
  CHECK (kind != 'activity' OR status IS NOT NULL),
  CHECK (status IS NULL OR kind IN ('activity', 'reply')),
  CHECK (details IS NULL OR kind IN ('activity', 'reasoning', 'event', 'agent', 'receipt')),
  CHECK (kind != 'agent' OR details IS NOT NULL),
  CHECK (refs IS NULL OR kind IN ('message', 'steer')),
  CHECK ((kind = 'question') = (card IS NOT NULL)),
  CHECK (answer IS NULL OR kind = 'question')
) STRICT;

-- Each call an agent made to one of Rufi's own tools, kept by Rufi as it
-- answered: what the AI sent and exactly what it got back. A write's is
-- kept in its transaction, with what it changed and its receipt.
CREATE TABLE tool_calls (
  id TEXT PRIMARY KEY,         -- UUIDv7
  person_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  turn_id TEXT,                -- the reply it belongs to: a root turn's call
  agent_id TEXT,               -- the agent that made it, in agents.sqlite; none for a call kept before
  agent_turn_id TEXT,          -- that agent's turn, in agents.sqlite
  call_id TEXT NOT NULL,       -- Rufi's id for the call: <agent>/<conversation>/<provider call id>; the agent's own for a call kept before
  tool TEXT NOT NULL,          -- 'get_overview', 'get_records'...
  input TEXT NOT NULL,         -- what the AI sent (JSON)
  answer TEXT NOT NULL,        -- exactly what the AI got back (JSON)
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  UNIQUE (person_id, id),
  FOREIGN KEY (person_id, chat_id) REFERENCES chats (person_id, id),
  FOREIGN KEY (person_id, turn_id) REFERENCES turns (person_id, id)
) STRICT;

-- One unsent message per chat; the last save wins. Rufi never sends a draft
-- by itself: a send moves the text into the queue and empties the draft in
-- one transaction.
CREATE TABLE drafts (
  person_id TEXT NOT NULL REFERENCES people (id),
  chat_id TEXT NOT NULL,
  text TEXT NOT NULL,          -- may be empty
  refs TEXT NOT NULL DEFAULT '[]', -- the box's references (JSON): its chips
  updated_at TEXT NOT NULL,
  PRIMARY KEY (person_id, chat_id),
  FOREIGN KEY (person_id, chat_id) REFERENCES chats (person_id, id)
) STRICT;

-- What waits to go to the AI, Rufi's own (docs/adr/0004): the person's
-- messages and Rufi's events that ask the AI. The agent system hands each
-- row over in order, claimed here first, and a row is sent once handed
-- over; Rufi never hands one over twice. sent_as is set by that claim: a
-- 'handing_over' row without it surely never reached the AI (Rufi's part of
-- its reply ran, or reads); one with it counts as sent when Rufi starts
-- again.
CREATE TABLE chat_queue (
  id TEXT PRIMARY KEY,         -- UUIDv7, given by the send: the acceptance identity; a person's message keeps it in the transcript
  person_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('person', 'rufi')),
  kind TEXT NOT NULL DEFAULT 'queue' CHECK (kind IN ('steer', 'queue')), -- while a reply runs: into it (steer), or after it (queue)
  text TEXT NOT NULL,          -- the person's message, or Rufi's note for the AI
  refs TEXT NOT NULL DEFAULT '[]', -- references sent with it (JSON): the message's chips
  event_id TEXT,               -- a Rufi event's line in the transcript
  position INTEGER NOT NULL,   -- order among the waiting rows
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'handing_over', 'sent', 'removed')),
  held TEXT CHECK (held IN ('signed_out', 'restored', 'failed', 'stopped', 'open_failed')), -- a waiting row Rufi doesn't hand over by itself, and why: signed_out: the AI found the sign-in missing, and the row goes once it is back; restored: from a restored backup, for the person to send or remove; failed: the AI couldn't take it; stopped: a Stop came before it went; open_failed: the AI's thread didn't open, and the person chooses Send or New thread
  held_text TEXT,              -- why, as it came
  hold_id TEXT,                -- which open_failed hold this is: the person's choice names it, so a stale click changes nothing
  sent_as TEXT,                -- the agent and its conversation (<agent>/<number>) that claimed it
  turn_id TEXT,                -- the turn that used it
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  device TEXT CHECK (device IN ('mobile', 'desktop')),
  UNIQUE (person_id, id),
  FOREIGN KEY (person_id, chat_id) REFERENCES chats (person_id, id),
  FOREIGN KEY (person_id, event_id) REFERENCES transcript_entries (person_id, id),
  FOREIGN KEY (person_id, turn_id) REFERENCES turns (person_id, id),
  CHECK ((origin = 'rufi') = (event_id IS NOT NULL)),
  CHECK (held IS NULL OR state = 'waiting'),
  CHECK ((held IS 'open_failed') = (hold_id IS NOT NULL))
) STRICT;

-- One save to the record: made by the AI's call to save_changes in a chat,
-- or by what the person entered in the welcome, on the profile page or in
-- Settings (origin). A chat save's receipt is the transcript entry with the
-- same id; a form's is kept here, and isn't in the chat. seq is the order
-- of saves, across people: history is read in that order, never by time
-- (the Mac's clock can move back) or rowid (VACUUM may renumber it).
CREATE TABLE operations (
  id TEXT PRIMARY KEY,         -- UUIDv7
  seq INTEGER NOT NULL UNIQUE, -- 1, 2, 3...: set by the save in its transaction
  person_id TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'chat' CHECK (origin IN ('chat', 'welcome', 'profile', 'settings')),
  chat_id TEXT,                -- the chat it was made in; null for a form's
  call_id TEXT NOT NULL,       -- the agent's id for the call, or the form's id for one sending: the same again is the same save
  request TEXT NOT NULL,       -- the changes as sent (JSON)
  receipt TEXT,                -- a form's receipt
  created_at TEXT NOT NULL,
  UNIQUE (person_id, id),
  UNIQUE (person_id, call_id),
  FOREIGN KEY (person_id, chat_id) REFERENCES chats (person_id, id),
  CHECK ((origin = 'chat') = (chat_id IS NOT NULL))
) STRICT;

-- Each record a save changed: the whole row before and after (JSON), so it
-- can be seen and changed back.
CREATE TABLE record_changes (
  operation_id TEXT NOT NULL,
  seq INTEGER NOT NULL,        -- 1, 2, 3... in the save
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL,          -- the record's kind: 'medicine_use', 'symptom'...
  record_id TEXT NOT NULL,
  -- link and unlink add or take off one of its sources; its values stay.
  action TEXT NOT NULL CHECK (action IN ('add', 'change', 'remove', 'restore', 'link', 'unlink')),
  before TEXT,                 -- null when added
  after TEXT NOT NULL,
  source_entry_id TEXT,        -- the user's message the change rests on; null for a save from a document alone
  PRIMARY KEY (operation_id, seq),
  FOREIGN KEY (person_id, operation_id) REFERENCES operations (person_id, id),
  FOREIGN KEY (person_id, source_entry_id) REFERENCES transcript_entries (person_id, id)
) STRICT;

-- Where a record's values came from, several per record: the user's
-- message, a page of a document, a Visit (the records saved from a
-- visit cite it; the Visit cites its paper's page), or what the person
-- entered in a form (the save that added it says which). Each is added by a save, and a later
-- save may take it off (removed_by); it is never deleted. Saying "save it"
-- isn't a source: it only says yes.
--
-- quote is the exact words it rests on. A message's quote is the person's
-- own words, private to them: it never goes into a brief to share, a PDF or
-- a copy. Deleting a document clears its pages' quotes and boxes.
CREATE TABLE record_sources (
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL,          -- the record's kind: 'result', 'symptom'...
  record_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('message', 'document_page', 'visit', 'form')),
  entry_id TEXT,               -- message: the user's message
  document_id TEXT,            -- document_page: the document and its page
  page INTEGER,
  visit_id TEXT,               -- visit: the Visit
  quote TEXT,                  -- the words it rests on, from the message or the page's copy
  bbox TEXT CHECK (bbox IS NULL OR json_valid(bbox)), -- document_page: where they are, as in document_extracts
  operation_id TEXT,           -- the save that added it
  removed_by TEXT,             -- the save that took it off
  FOREIGN KEY (person_id, entry_id) REFERENCES transcript_entries (person_id, id),
  FOREIGN KEY (person_id, document_id, page) REFERENCES document_pages (person_id, document_id, position),
  FOREIGN KEY (person_id, visit_id) REFERENCES visits (person_id, id),
  FOREIGN KEY (person_id, operation_id) REFERENCES operations (person_id, id),
  FOREIGN KEY (person_id, removed_by) REFERENCES operations (person_id, id),
  CHECK ((type = 'message') = (entry_id IS NOT NULL)),
  CHECK ((type = 'document_page') = (document_id IS NOT NULL AND page IS NOT NULL)),
  CHECK ((type = 'visit') = (visit_id IS NOT NULL)),
  CHECK (type != 'form' OR operation_id IS NOT NULL),
  CHECK (quote IS NULL OR type IN ('message', 'document_page')),
  CHECK (bbox IS NULL OR type = 'document_page')
) STRICT;

-- A visit brief the AI wrote from the saved record, in a chat. Its line in
-- the transcript has the same id. It never changes: it keeps the record
-- version it was made from (the person's count of saves when the AI started
-- reading), so a later save shows as "the record changed since", and each
-- record it cites with that record's version then (the save that last
-- changed it), so its Sources show what it rested on.
CREATE TABLE briefs (
  id TEXT PRIMARY KEY,         -- UUIDv7
  person_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  turn_id TEXT,                -- the reply that made it
  call_id TEXT NOT NULL,       -- the agent's id for the call: the same call again is the same brief
  markdown TEXT NOT NULL,      -- as the AI wrote it
  record_version INTEGER NOT NULL,
  cited TEXT NOT NULL,         -- JSON: [{kind, id, version}], version null for a record no save has changed
  created_at TEXT NOT NULL,
  charts TEXT,                 -- JSON: resolved immutable BriefChart[] snapshot, null when none
  UNIQUE (person_id, id),
  UNIQUE (chat_id, call_id),
  FOREIGN KEY (person_id, chat_id) REFERENCES chats (person_id, id),
  FOREIGN KEY (person_id, turn_id) REFERENCES turns (person_id, id),
  FOREIGN KEY (person_id, id) REFERENCES transcript_entries (person_id, id) DEFERRABLE INITIALLY DEFERRED
) STRICT;

-- Paired apps (docs/adr/0032): an app, such as Rufi on an iPhone, given its
-- own key for one person for good. Whoever holds the key acts as that
-- person, and only that person: the person comes only from this row, never
-- from what a request says. The Mac keeps only the key's hash. Revoked:
-- unpaired from either side, or by a restore; a revoked app never matches.
CREATE TABLE paired_apps (
  id TEXT PRIMARY KEY,         -- UUIDv7
  person_id TEXT NOT NULL REFERENCES people (id),
  kind TEXT NOT NULL CHECK (kind IN ('iphone')),
  name TEXT NOT NULL,          -- as the app gave it: 'Asha's iPhone'
  key_sha256 TEXT NOT NULL UNIQUE, -- hex of the key's SHA-256
  paired_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT,           -- the key's last use, at most once a minute
  UNIQUE (person_id, id)
) STRICT;

-- Device data (docs/adr/0039): what a person's devices and apps measured,
-- kept outside the record, with no chat and no save. A device source is a
-- connection ("Apple Health on Asha's iPhone"), bound to one person for good:
-- every synced row's person comes only from its source, never the request.
CREATE TABLE device_sources (
  id TEXT PRIMARY KEY,         -- UUIDv7
  person_id TEXT NOT NULL REFERENCES people (id),
  system TEXT NOT NULL CHECK (system IN ('apple_health')), -- the space its external_ids live in
  name TEXT NOT NULL,          -- as given
  created_at TEXT NOT NULL,
  last_sync_at TEXT,           -- last committed sync (ISO 8601 UTC)
  reporting_zone TEXT,         -- IANA zone for daily summaries and sleep wake-dates
  paired_app_id TEXT,          -- the paired app that sends it, of the same person; none for the import command's
  UNIQUE (person_id, id),
  UNIQUE (person_id, id, system),
  FOREIGN KEY (person_id, paired_app_id) REFERENCES paired_apps (person_id, id)
) STRICT;

-- Per-metric sync coverage and trace: lets the AI tell "no data" from "not
-- synced yet" or "empty read guarded", and keeps the last commit's counts.
CREATE TABLE device_sync (
  person_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  metric TEXT NOT NULL,        -- a key from Rufi's metric list (including 'sleep' and 'workout')
  synced_at TEXT NOT NULL,     -- last committed sync (ISO 8601 UTC)
  allowed_from TEXT,           -- earliest authorized/available date reported by source
  history_from TEXT,           -- oldest date backfill has reached (YYYY-MM-DD)
  backfill_done INTEGER NOT NULL DEFAULT 0 CHECK (backfill_done IN (0, 1)),
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
  policy_version INTEGER NOT NULL DEFAULT 1 CHECK (policy_version >= 1),
  last_status TEXT NOT NULL DEFAULT 'ok' CHECK (last_status IN ('ok', 'empty_guarded')),
  last_counts TEXT CHECK (last_counts IS NULL OR json_valid(last_counts)), -- JSON: {"upserted":N,"replaced":N,"deleted":N}
  PRIMARY KEY (person_id, source_id, metric),
  FOREIGN KEY (person_id, source_id) REFERENCES device_sources (person_id, id)
) STRICT, WITHOUT ROWID;

-- Source-merged numeric rollups: daily rows in the reporting zone for every
-- summary metric, plus 15-minute UTC-aligned rows for heart_rate, steps and
-- active_energy.
CREATE TABLE device_summaries (
  person_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  grain TEXT NOT NULL CHECK (grain IN ('15m', 'day')),
  start_ms INTEGER NOT NULL,   -- half-open [start_ms, end_ms) UTC epoch ms
  end_ms INTEGER NOT NULL,
  local_date TEXT,             -- 'YYYY-MM-DD' in reporting_zone; required for 'day', null for '15m'
  utc_offset INTEGER,          -- minutes east of UTC at start_ms (for 'day')
  sum REAL,                    -- cumulative metrics
  avg REAL,                    -- discrete metrics
  min REAL,                    -- discrete metrics
  max REAL,                    -- discrete metrics
  sample_count INTEGER CHECK (sample_count IS NULL OR sample_count >= 0),
  PRIMARY KEY (person_id, source_id, metric, grain, start_ms),
  FOREIGN KEY (person_id, source_id) REFERENCES device_sources (person_id, id),
  CHECK (end_ms > start_ms),
  CHECK (grain != '15m' OR (start_ms % 900000 = 0 AND end_ms - start_ms = 900000 AND local_date IS NULL)),
  CHECK (grain != 'day' OR local_date IS NOT NULL),
  CHECK (sum IS NOT NULL OR avg IS NOT NULL)
) STRICT, WITHOUT ROWID;

-- Individual events and intervals keyed by the source system's own ID: sleep
-- stages, blood pressure (value = systolic, value2 = diastolic), weight, body
-- fat, blood glucose (+ meal label), rhythm/HR/hypertension alerts, ECG, AFib.
CREATE TABLE device_readings (
  person_id TEXT NOT NULL,
  system TEXT NOT NULL,
  external_id TEXT NOT NULL,   -- the source system's stable ID
  source_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  utc_offset INTEGER,          -- minutes east of UTC at start_ms
  time_zone TEXT,              -- IANA zone when the source explicitly gave one
  value REAL,                  -- primary numeric value in metric's canonical unit
  value2 REAL,                 -- paired secondary value (blood_pressure diastolic)
  label TEXT,                  -- canonical stage, meal context, ECG class or alert tag
  producer_id TEXT NOT NULL,   -- stable producer key (bundle id + device discriminator)
  producer_name TEXT NOT NULL, -- human-readable producer name ("Apple Watch", "Omron")
  device TEXT,                 -- hardware model/name when supplied
  details TEXT CHECK (details IS NULL OR json_valid(details)), -- whitelisted metadata only
  PRIMARY KEY (person_id, system, external_id),
  FOREIGN KEY (person_id, source_id, system) REFERENCES device_sources (person_id, id, system),
  CHECK (end_ms >= start_ms),
  CHECK (value IS NOT NULL OR label IS NOT NULL),
  CHECK (value2 IS NULL OR value IS NOT NULL),
  CHECK (metric != 'sleep' OR label IN ('in_bed', 'awake', 'asleep_unspecified', 'core', 'deep', 'rem', 'unknown'))
) STRICT, WITHOUT ROWID;

-- Multi-metric exercise sessions (no raw HR series).
CREATE TABLE device_workouts (
  person_id TEXT NOT NULL,
  system TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  activity TEXT NOT NULL,      -- canonical vendor-neutral activity key
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  duration_s REAL NOT NULL CHECK (duration_s >= 0), -- active duration, distinct from elapsed span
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

-- Blood pressure and weight from both places, for one chart: the record's
-- current results in a test with that canonical_key, and what the person's
-- devices sent. Read only; the device tables and their sync know nothing of
-- it. Times are local, as a result's are.
CREATE VIEW unified_measurements AS
  SELECT r.person_id, t.canonical_key AS metric, 'record' AS origin, r.id AS origin_id,
    r.measured_at, r.test_number AS value, r.test_second_number AS value2,
    r.value_text, CASE t.canonical_key WHEN 'blood_pressure' THEN 'mmHg' ELSE 'kg' END AS unit,
    coalesce(r.lab, r.context_text) AS place
  FROM results r JOIN tests t ON t.person_id = r.person_id AND t.id = r.test_id
  WHERE t.canonical_key IN ('blood_pressure', 'weight')
    AND r.removed = 0 AND r.test_number IS NOT NULL AND r.measured_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM results n WHERE n.person_id = r.person_id AND n.replaces_id = r.id AND n.removed = 0)
  UNION ALL
  SELECT d.person_id, d.metric, 'device', d.external_id,
    strftime('%Y-%m-%dT%H:%M', d.start_ms / 1000 + coalesce(d.utc_offset, 0) * 60, 'unixepoch'),
    d.value, d.value2, NULL, CASE d.metric WHEN 'blood_pressure' THEN 'mmHg' ELSE 'kg' END, d.producer_name
  FROM device_readings d INDEXED BY device_readings_by_metric -- else SQLite reads all the person's readings
  WHERE d.metric IN ('blood_pressure', 'weight') AND d.value IS NOT NULL;

CREATE INDEX documents_by_added ON documents (person_id, added_at);
CREATE INDEX documents_by_add ON documents (person_id, from_document);
CREATE INDEX jobs_by_agent ON jobs (agent_id, state);
CREATE INDEX jobs_by_document ON jobs (person_id, document_id, created_at);
CREATE INDEX page_copies_by_job ON page_copies (person_id, job_id);
CREATE INDEX results_by_document ON results (person_id, document_id);
CREATE INDEX results_by_test ON results (person_id, test_id, measured_at);
CREATE INDEX results_by_replaced ON results (person_id, replaces_id); -- current results leave out replaced ones
CREATE INDEX turns_by_chat ON turns (person_id, chat_id, started_at);
CREATE INDEX turns_by_status ON turns (status); -- running turns, found at start
CREATE INDEX entries_by_turn ON transcript_entries (person_id, turn_id);
CREATE INDEX queue_by_chat ON chat_queue (person_id, chat_id, state, position);
CREATE INDEX tool_calls_by_turn ON tool_calls (person_id, turn_id);
CREATE INDEX operations_by_person ON operations (person_id, seq);
CREATE INDEX changes_by_record ON record_changes (person_id, record_id);
CREATE INDEX sources_by_record ON record_sources (person_id, record_id);
CREATE INDEX sources_by_visit ON record_sources (person_id, visit_id);
CREATE UNIQUE INDEX links_live ON record_links (person_id, from_kind, from_id, to_kind, to_id) WHERE removed_by IS NULL; -- a link once at a time
CREATE INDEX links_to ON record_links (person_id, to_kind, to_id); -- a record's threads and follow-ups
CREATE UNIQUE INDEX device_sources_by_app ON device_sources (person_id, paired_app_id) WHERE paired_app_id IS NOT NULL;
CREATE INDEX device_summaries_by_day ON device_summaries (person_id, metric, local_date) WHERE grain = 'day';
CREATE INDEX device_summaries_by_time ON device_summaries (person_id, grain, start_ms);
CREATE INDEX device_readings_by_metric ON device_readings (person_id, metric, start_ms);
CREATE INDEX device_readings_by_time ON device_readings (person_id, start_ms);
CREATE INDEX device_workouts_by_time ON device_workouts (person_id, start_ms);

-- Which person and chat each agent of the agent system belongs to
-- (packages/agents, its own agents.sqlite, docs/adr/0024): the agent system
-- knows no people, so Rufi keeps this before an agent may run. An agent
-- with no owner never runs. root: the chat's own agent, Rufi AI.
CREATE TABLE agent_owners (
  agent_id TEXT PRIMARY KEY,   -- the agent's id in agents.sqlite
  person_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  root INTEGER NOT NULL CHECK (root IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (person_id, agent_id),
  FOREIGN KEY (person_id, chat_id) REFERENCES chats (person_id, id)
) STRICT;

CREATE UNIQUE INDEX agent_owners_root ON agent_owners (chat_id) WHERE root = 1;

-- Every provider conversation a chat's agents had (the ledger), saved before
-- any of Rufi's content goes into it, and kept when a new conversation
-- replaces it, when its agent is gone, and when agents.sqlite is lost: a
-- hand-over is asked about by it, and forgetting the chat deletes each.
CREATE TABLE agent_conversations (
  person_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,      -- the agent's id, as it was: the agent may be gone
  conversation INTEGER NOT NULL, -- the agent's number for it: 1, 2, 3...
  provider TEXT NOT NULL,      -- the adapter it runs on (codex)
  ref TEXT NOT NULL,           -- the provider's reference for it (a Codex thread)
  created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, conversation),
  UNIQUE (provider, ref),
  FOREIGN KEY (person_id, chat_id) REFERENCES chats (person_id, id)
) STRICT;

-- How far Rufi has applied the agent system's event log: the last event
-- applied, moved in the same transaction as that event's change. A new
-- agents.sqlite starts it again at 0.
CREATE TABLE agent_cursor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  number INTEGER NOT NULL
) STRICT;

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

-- The version this file makes: the number of migrations (./migrations.ts).
PRAGMA user_version = 1;
