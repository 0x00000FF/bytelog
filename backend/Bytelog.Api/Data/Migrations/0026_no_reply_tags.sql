-- Comments don't carry tags (they sort posts, like categories). Drop the ones replies had, and
-- tags left on nothing.
DELETE FROM entry_tags WHERE entry_id IN (SELECT id FROM entries WHERE parent_id IS NOT NULL);
DELETE FROM tags t WHERE NOT EXISTS (SELECT 1 FROM entry_tags et WHERE et.tag_id = t.id);
