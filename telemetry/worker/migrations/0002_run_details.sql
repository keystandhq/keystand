-- Run details (docs/telemetry.md, 2026-12-08): what kind of pages a browser run passed through and how long its
-- parts took. Every value is a fixed word, a time bucket or a small capped count the Worker validated
-- (src/core/telemetry_schema.ts PAGE_KINDS, ROUTES, STOPS, TIMES, MAX_STEPS, MAX_RETRIES); NULL for events from
-- older clients and for commands that ran no browser job. No URL, page text, label, account or any id.
ALTER TABLE events ADD COLUMN pages TEXT;     -- page kinds in order, comma-joined (at most 20), e.g. login,provider-chooser,signed-in
ALTER TABLE events ADD COLUMN route TEXT;     -- sso-google | sso-github | sso-microsoft | sso-other | email-code | magic-link | autofill | none
ALTER TABLE events ADD COLUMN stop TEXT;      -- the sign-in routine's fixed stop reason, e.g. captcha
ALTER TABLE events ADD COLUMN t_run TEXT;     -- the whole command: <1s | 1-3s | 3-10s | 10-30s | 30-120s | >120s
ALTER TABLE events ADD COLUMN t_signin TEXT;  -- from the first sign-in page to signed in (same buckets)
ALTER TABLE events ADD COLUMN t_mail TEXT;    -- waiting for an emailed code or link (same buckets)
ALTER TABLE events ADD COLUMN t_human TEXT;   -- waiting for the person (sign in, confirm a password) (same buckets)
ALTER TABLE events ADD COLUMN steps INTEGER;  -- 0..40 (capped)
ALTER TABLE events ADD COLUMN retries INTEGER; -- 0..10 (capped)
CREATE INDEX IF NOT EXISTS events_site_stop ON events (site, stop);
