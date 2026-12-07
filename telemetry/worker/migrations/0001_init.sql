-- keystand_telemetry (docs/telemetry.md). No IP, no install/user/machine id, no free text: every column holds an
-- allowlisted word, a bucket or a strict grammar the Worker validated (src/core/telemetry_schema.ts).
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  received_day TEXT NOT NULL,   -- YYYY-MM-DD (UTC) the batch arrived; the cron deletes rows older than 180 days
  ts TEXT NOT NULL,             -- the hour (UTC) the command ran
  action TEXT NOT NULL,
  step TEXT,
  outcome TEXT NOT NULL,
  kind TEXT,
  site TEXT,
  store TEXT,
  duration TEXT NOT NULL,
  version TEXT NOT NULL,
  os TEXT NOT NULL,
  browser TEXT NOT NULL,
  run TEXT NOT NULL,            -- random per command invocation, never reused
  install_age TEXT NOT NULL,
  first_key INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_day ON events (received_day);
CREATE INDEX IF NOT EXISTS events_site_outcome ON events (site, outcome);
CREATE INDEX IF NOT EXISTS events_action ON events (action);

-- One row per batch received (one install sends at most one a day): daily active installs, and bursts by version/os.
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY,
  received_day TEXT NOT NULL,
  version TEXT NOT NULL,
  os TEXT NOT NULL,
  install_age TEXT NOT NULL,
  events INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS batches_day ON batches (received_day);
CREATE INDEX IF NOT EXISTS batches_version ON batches (version, received_day);
