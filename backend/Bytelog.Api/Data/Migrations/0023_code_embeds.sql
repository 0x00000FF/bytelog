-- Source files read from git hosts for code embeds, per (host, repo, commit, path): a commit's
-- file never changes, so the copy is good for as long as it is kept (the API rereads after a day).
-- Files from other hosts aren't pinned: repo and commit are '' and path is the whole URL.
CREATE TABLE code_embeds (
    host        text        NOT NULL,
    repo        text        NOT NULL,
    commit_sha  text        NOT NULL,
    path        text        NOT NULL,
    code        text        NOT NULL,
    total_lines int         NOT NULL,
    fetched_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (host, repo, commit_sha, path)
);
CREATE INDEX code_embeds_fetched_at_idx ON code_embeds (fetched_at);
