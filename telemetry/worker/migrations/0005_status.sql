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

-- What people search for (docs/telemetry.md "What people search for"), on keystand.dev (source web) and with
-- `keystand search` (source cli): the term as src/core/search_term.ts keeps it, and what it led to (a page of ours or an
-- official site's name, or no-result). One number per day and combination.
CREATE TABLE IF NOT EXISTS search_terms (
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  term TEXT NOT NULL,
  target TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, source, term, target)
);

-- How often each official recipe is asked about (docs/telemetry.md "Recipe requests"): one number per day, command
-- (get, tour, search) and site.
CREATE TABLE IF NOT EXISTS recipe_requests (
  day TEXT NOT NULL,
  command TEXT NOT NULL,
  site TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, command, site)
);

-- Downloads of keystand.dev/install.sh and /install.ps1, written by the keystand-installs Worker (telemetry/installs/):
-- one number per day and file.
CREATE TABLE IF NOT EXISTS install_counts (
  day TEXT NOT NULL,
  file TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, file)
);
