-- The status page (docs/telemetry.md "The status page"). `recipe` and `first` come with a get, revoke or rotate from
-- newer clients and are NULL for everything else. `received_hour` is the hour (UTC) such an event arrived, e.g.
-- 2026-12-17T14: it makes "the last 24 hours" possible, and the daily cron erases it after 48 hours.
ALTER TABLE events ADD COLUMN recipe TEXT;         -- the day the official recipe was last verified, e.g. 2026-12-05
ALTER TABLE events ADD COLUMN first INTEGER;       -- 1: the first failure of that site on that computer that day
ALTER TABLE events ADD COLUMN received_hour TEXT;  -- get/revoke/rotate only; NULL again after 48 hours
CREATE INDEX IF NOT EXISTS events_hour ON events (received_hour);

-- The maintainer's override of a site's state, written by hand with `wrangler d1 execute` (there is no endpoint that
-- writes it). It stops applying at `until` (UTC, 2026-12-18T09:00).
CREATE TABLE IF NOT EXISTS status_overrides (
  site TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('broken', 'working')),
  until TEXT NOT NULL
);

-- Searches on keystand.dev (docs/telemetry.md "The website"): one number per day and target (the path of the official
-- page a search led to, or no-result). Nothing that was typed.
CREATE TABLE IF NOT EXISTS search_counts (
  day TEXT NOT NULL,
  target TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, target)
);

-- Downloads of keystand.dev/install.sh and /install.ps1, written by the keystand-installs Worker (telemetry/installs/):
-- one number per day and file.
CREATE TABLE IF NOT EXISTS install_counts (
  day TEXT NOT NULL,
  file TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, file)
);
