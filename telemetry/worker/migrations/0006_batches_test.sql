-- Installs per day without maintainers' machines (docs/telemetry.md, 2026-12-20). The batches row copies the `test`
-- flag its batch's last event already carries (1: a maintainer's machine, its dev test log is on; 0: not); no new
-- data leaves anyone's computer. NULL for rows from before this migration and for batches from clients before 1.0.17.
ALTER TABLE batches ADD COLUMN test INTEGER;
