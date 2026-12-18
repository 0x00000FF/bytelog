# API smoke test

End-to-end checks against a running API with an **empty** database:
visibility rules, threads, references, files, CSRF and the login throttle.
The throttle part takes ~30 s.

```sh
docker compose down -v && docker compose up -d --wait   # fresh database
# a dummy GitHub app lets the test check the SNS redirect without real credentials
Authentication__External__github__ClientId=dummy-id Authentication__External__github__ClientSecret=dummy-secret \
  dotnet run --project backend/Bytelog.Api --launch-profile http &
python3 -m venv .venv && .venv/bin/pip install requests
.venv/bin/python tests/smoke/api_smoke.py
```
