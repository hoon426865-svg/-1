-- Account-owned unfinished new entries. Tombstone versions prevent stale replay.
CREATE TABLE form_drafts(
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN('new-production','material-receipt','as-delivery','work-request')),
  fields_json TEXT,
  version INTEGER NOT NULL CHECK(version>0),
  updated_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>=0),
  PRIMARY KEY(user_id,kind),
  CHECK(fields_json IS NULL OR (json_valid(fields_json) AND length(CAST(fields_json AS BLOB))<=10240))
);
-- worker_revision exists only on D1.
CREATE TRIGGER revision_form_drafts_insert AFTER INSERT ON form_drafts BEGIN UPDATE worker_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER revision_form_drafts_update AFTER UPDATE ON form_drafts BEGIN UPDATE worker_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER revision_form_drafts_delete AFTER DELETE ON form_drafts BEGIN UPDATE worker_revision SET revision=revision+1 WHERE id=1; END;
