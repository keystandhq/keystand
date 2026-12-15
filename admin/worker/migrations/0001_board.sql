-- The launch board (tasks, decisions, risks). One row each; edited from admin.keystand.dev.
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,          -- task | decision | risk
  area TEXT,
  day TEXT,                    -- YYYY-MM-DD or null
  title TEXT NOT NULL,
  owner TEXT,
  status TEXT NOT NULL,        -- todo | doing | done | decide | blocked
  note TEXT NOT NULL DEFAULT '',
  ord INTEGER NOT NULL DEFAULT 0,
  rec TEXT,
  answer TEXT,
  mitigation TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS items_kind ON items (kind, area);
