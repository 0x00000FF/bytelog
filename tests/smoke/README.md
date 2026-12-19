# API smoke test

End-to-end checks against a running API with an **empty** database:
visibility rules, threads, references, files, CSRF and the login throttle.
The throttle part takes ~30 s.

```sh
docker compose down -v && docker compose up -d --wait   # fresh database
Setup__Token=smoke-setup-token-0000 dotnet run --project backend/Bytelog.Api --launch-profile http &
python3 -m venv .venv && .venv/bin/pip install requests
BYTELOG_SETUP_TOKEN=smoke-setup-token-0000 .venv/bin/python tests/smoke/api_smoke.py
```

The API starts not installed; the smoke test installs it through the setup API first, with the token
the API printed (or the one given as `Setup__Token`). When the API has no database configured, give
the one to install into as `BYTELOG_SETUP_DB` (JSON: `host`, `port`, `database`, `username`,
`password`, `sslMode`).

`backup_smoke.py` checks backups and the migration install. It starts its own two APIs from a build
(`BYTELOG_API_DLL`, default `backend/Bytelog.Api/bin/Debug/net9.0/Bytelog.Api.dll`) on isolated
databases (`bytelog_smoke_backup` on :5090, restored into `bytelog_smoke_restore` on :5091; both are
dropped and created again) and storage folders under a temporary directory:

```sh
dotnet build backend/Bytelog.Api
.venv/bin/python tests/smoke/backup_smoke.py
```

`uninstall_smoke.py` installs a server of its own the same way (:5096, `bytelog_smoke_uninstall`, Redis
database 4), turns on two-step verification and removes the install: the database, the storage folder
and Redis's `bytelog:` keys must end up empty, and the setup wizard must come back with a new token.

```sh
.venv/bin/python tests/smoke/uninstall_smoke.py
```

Local stand-ins (on 127.0.0.1) replace outside sites; their sections only check refusals unless
the API is started to reach them (Development only) and the runner says so:

| API environment | smoke environment | section |
|---|---|---|
| `LinkPreviews__AllowPrivateHosts=true` | `BYTELOG_SMOKE_PRIVATE_LINKS=1` | link previews |
| the above, plus `CodeEmbeds__GitHubApi=http://127.0.0.1:5191` and `CodeEmbeds__GitHubRaw=http://127.0.0.1:5191/raw` | `BYTELOG_SMOKE_GIT_STANDIN=5191` | code embeds |
| the first, plus `LinkPreviews__YouTubeThumbs=http://127.0.0.1:5192` and `LinkPreviews__VimeoOEmbed=http://127.0.0.1:5192/api/oembed.json` | `BYTELOG_SMOKE_VIDEO_STANDIN=5192` | video posters |
| `YouTube__ApiBase=http://127.0.0.1:5193/youtube/v3` | `BYTELOG_SMOKE_YOUTUBE_STANDIN=5193` | YouTube search |

Deleting a post (its whole thread goes) is checked through the API; give the runner the API's files
folder as `BYTELOG_SMOKE_FILES` (its `Files:Path`) and its database name as `BYTELOG_SMOKE_DB` (read
with `docker compose exec postgres psql`; `BYTELOG_SMOKE_COMPOSE` names another compose file) to check
the bytes on disk and the rows as well.
