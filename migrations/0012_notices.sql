-- Staff announcements. Archive is reversible; publishing never creates work records.
CREATE TABLE notices(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120),
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 5000),
  important INTEGER NOT NULL DEFAULT 0 CHECK(important IN(0,1)),
  status TEXT NOT NULL CHECK(status IN('draft','published','archived')),
  starts_on TEXT NOT NULL CHECK(length(starts_on)=10),
  ends_on TEXT NOT NULL DEFAULT '' CHECK(ends_on='' OR (length(ends_on)=10 AND ends_on>=starts_on)),
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0)
);
CREATE INDEX notices_display ON notices(status,important DESC,starts_on DESC,created_at DESC,id DESC);
-- worker_revision exists only on D1.
CREATE TRIGGER revision_notices_insert AFTER INSERT ON notices BEGIN UPDATE worker_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER revision_notices_update AFTER UPDATE ON notices BEGIN UPDATE worker_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER revision_notices_delete AFTER DELETE ON notices BEGIN UPDATE worker_revision SET revision=revision+1 WHERE id=1; END;
