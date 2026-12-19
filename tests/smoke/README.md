# API smoke test

End-to-end checks against a running API with an **empty** database:
visibility rules, threads, references, files, CSRF and the login throttle.
The throttle part takes ~30 s.

```sh
docker compose down -v && docker compose up -d --wait   # fresh database
dotnet run --project backend/Bytelog.Api --launch-profile http &
python3 -m venv .venv && .venv/bin/pip install requests
.venv/bin/python tests/smoke/api_smoke.py
```

Local stand-ins (on 127.0.0.1) replace outside sites; their sections only check refusals unless
the API is started to reach them (Development only) and the runner says so:

| API environment | smoke environment | section |
|---|---|---|
| `LinkPreviews__AllowPrivateHosts=true` | `BYTELOG_SMOKE_PRIVATE_LINKS=1` | link previews |
| the above, plus `CodeEmbeds__GitHubApi=http://127.0.0.1:5191` and `CodeEmbeds__GitHubRaw=http://127.0.0.1:5191/raw` | `BYTELOG_SMOKE_GIT_STANDIN=5191` | code embeds |
| the first, plus `LinkPreviews__YouTubeThumbs=http://127.0.0.1:5192` and `LinkPreviews__VimeoOEmbed=http://127.0.0.1:5192/api/oembed.json` | `BYTELOG_SMOKE_VIDEO_STANDIN=5192` | video posters |
| `YouTube__ApiBase=http://127.0.0.1:5193/youtube/v3` | `BYTELOG_SMOKE_YOUTUBE_STANDIN=5193` | YouTube search |
