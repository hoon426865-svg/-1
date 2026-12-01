-- A checklist is configured manually from criteria confirmed by an administrator.
-- Existing items keep their current free-text inspection workflow until configured.
ALTER TABLE ops_items ADD COLUMN checklist TEXT NOT NULL DEFAULT '[]';
