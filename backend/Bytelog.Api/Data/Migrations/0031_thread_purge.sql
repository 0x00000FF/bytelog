-- Deleting a post deletes its whole thread ------------------------------------------------------
-- Every reply under it goes with it, as completely as the post: content, ciphertext, tags, files,
-- references, history, translations, thumbnails and the drafts written for the thread. Rows stay as
-- empty tombstones (other entries' references and visits point at them). Its files go too when
-- nothing else uses them (another entry, a revision, a draft, a profile picture): their rows here,
-- their bytes on disk by the API (file_purges, emptied as soon as the post is deleted and at start).
CREATE TABLE file_purges (
    file_id   uuid        PRIMARY KEY,
    queued_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION bytelog_wipe_thread(post bigint) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
    ids     bigint[];
    targets text[];
    uuid_re constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
BEGIN
    SELECT array_agg(id), array_agg('reply:' || public_id) || array_agg('edit:' || public_id)
      INTO ids, targets
      FROM entries
     WHERE id = post OR root_id = post;
    IF ids IS NULL THEN
        RETURN;
    END IF;

    -- The files the thread shows or showed, unless something outside it still needs them.
    INSERT INTO file_purges (file_id)
    SELECT f.id FROM files f
     WHERE f.id IN (SELECT ef.file_id FROM entry_files ef WHERE ef.entry_id = ANY (ids)
                    UNION
                    SELECT m[1]::uuid FROM entry_revisions r, regexp_matches(r.data::text, uuid_re, 'g') AS m
                     WHERE r.entry_id = ANY (ids)
                    UNION
                    SELECT m[1]::uuid FROM entries e, regexp_matches(e.body, uuid_re, 'g') AS m
                     WHERE e.id = ANY (ids))
       AND NOT EXISTS (SELECT 1 FROM entry_files ef WHERE ef.file_id = f.id AND NOT ef.entry_id = ANY (ids))
       AND NOT EXISTS (SELECT 1 FROM users u WHERE u.avatar_file_id = f.id)
       AND NOT EXISTS (SELECT 1 FROM entry_revisions r WHERE NOT r.entry_id = ANY (ids) AND strpos(r.data::text, f.id::text) > 0)
       AND NOT EXISTS (SELECT 1 FROM entries e WHERE NOT e.id = ANY (ids) AND strpos(e.body, f.id::text) > 0)
       AND NOT EXISTS (SELECT 1 FROM drafts d WHERE NOT d.target = ANY (targets) AND strpos(d.data::text, f.id::text) > 0)
    ON CONFLICT DO NOTHING;

    DELETE FROM entry_tags         WHERE entry_id = ANY (ids);
    DELETE FROM entry_files        WHERE entry_id = ANY (ids);
    DELETE FROM entry_references   WHERE entry_id = ANY (ids);
    DELETE FROM entry_revisions    WHERE entry_id = ANY (ids);
    DELETE FROM entry_translations WHERE entry_id = ANY (ids);
    DELETE FROM entry_thumbnails   WHERE entry_id = ANY (ids);
    DELETE FROM drafts             WHERE target = ANY (targets);
    DELETE FROM files f USING file_purges p WHERE f.id = p.file_id;

    UPDATE entries
       SET title = CASE WHEN parent_id IS NULL THEN '' END, body = '', body_text = NULL, category_id = NULL,
           kdf_iterations = NULL, kdf_salt = NULL, cipher_iv = NULL, ciphertext = NULL, access_hash = NULL,
           translate_to = '{}', deleted_by = NULL, deleted_by_user = NULL, restored_at = NULL, restored_by = NULL,
           deleted_at = coalesce(deleted_at, now()), updated_at = now()
     WHERE id = ANY (ids);
END
$fn$;

-- Posts deleted before this kept their replies (hidden, their content kept): they go now.
SELECT bytelog_wipe_thread(id) FROM entries WHERE parent_id IS NULL AND deleted_at IS NOT NULL;
