-- Is get working? (docs/telemetry.md, 2026-12-17, Keystand 1.0.17). All three are NULL for events from older clients.
ALTER TABLE events ADD COLUMN failed_step INTEGER; -- the recipe step a failed or stopped get/revoke/rotate was at, 0..40
ALTER TABLE events ADD COLUMN account TEXT;        -- get/signin: signed_up | signed_in | already_in
ALTER TABLE events ADD COLUMN test INTEGER;        -- 1: a maintainer's machine (its dev test log is on); 0: not
