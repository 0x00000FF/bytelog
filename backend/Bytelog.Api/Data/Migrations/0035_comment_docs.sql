-- Comments are documents too now (what they may hold is the admin's editor policy, checked by the
-- API): any entry may have the "doc" format.
ALTER TABLE entries DROP CONSTRAINT IF EXISTS entries_doc_is_post;
