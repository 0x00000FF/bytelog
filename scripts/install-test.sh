#!/bin/sh
# A second bytelog, never installed, for trying the setup wizard by hand next to the development
# server (which it never touches): API on :5100, Next.js on :3100, database bytelog_install, Redis
# database 2, everything else under $BYTELOG_INSTALL_TEST (default ~/bytelog-install-test).
#
#   scripts/install-test.sh start   build the API, copy the frontend, start both (not installed)
#   scripts/install-test.sh stop    stop both
#   scripts/install-test.sh reset   stop, empty the database, storage and Redis db 2, start again
#   scripts/install-test.sh sync    after code changes: rebuild the API, recopy the frontend, restart
#   scripts/install-test.sh token   the setup token the API printed
#
# Logs: $BYTELOG_INSTALL_TEST/logs/api.log (the setup token is there) and logs/web.log.
set -eu

ROOT=${BYTELOG_INSTALL_TEST:-$HOME/bytelog-install-test}
REPO=$(cd "$(dirname "$0")/.." && pwd)
API_PORT=5100
WEB_PORT=3100
DB=bytelog_install
REDIS_DB=2
PG="docker compose -f $REPO/compose.yaml exec -T postgres psql -U bytelog -d postgres -v ON_ERROR_STOP=1 -qAt"

case "$ROOT" in
  "$REPO"|"$REPO"/*) echo "refusing: $ROOT is inside the repository" >&2; exit 1 ;;
esac

stop_port() {
  pids=$(lsof -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null || true)
  [ -n "$pids" ] && kill $pids 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do lsof -tiTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1 || return 0; sleep 0.5; done
}

build_api() {
  dotnet build "$REPO/backend/Bytelog.Api/Bytelog.Api.csproj" -o "$ROOT/api" -v quiet -nologo >/dev/null
  cp "$REPO/backend/Bytelog.Api/appsettings.json" "$ROOT/appsettings.json"
}

copy_web() {
  mkdir -p "$ROOT/frontend"
  rsync -a --delete --exclude node_modules --exclude .next --exclude next-env.d.ts "$REPO/frontend/" "$ROOT/frontend/"
  # A copy, not a symlink: Turbopack does not follow node_modules out of the project. APFS clones are instant.
  if [ ! -d "$ROOT/frontend/node_modules" ]; then cp -cR "$REPO/frontend/node_modules" "$ROOT/frontend/node_modules" 2>/dev/null \
    || cp -R "$REPO/frontend/node_modules" "$ROOT/frontend/node_modules"; fi
}

start() {
  mkdir -p "$ROOT/logs" "$ROOT/storage"
  [ -f "$ROOT/api/Bytelog.Api.dll" ] || build_api
  [ -d "$ROOT/frontend/node_modules" ] || copy_web
  if [ -z "$($PG -c "SELECT 1 FROM pg_database WHERE datname = '$DB'")" ]; then $PG -c "CREATE DATABASE $DB OWNER bytelog"; fi
  stop_port $API_PORT
  # No database in the configuration: the wizard asks for it.
  (cd "$ROOT" && exec nohup env ASPNETCORE_ENVIRONMENT=Development ASPNETCORE_URLS=http://localhost:$API_PORT \
    "ConnectionStrings__Bytelog=" "ConnectionStrings__Redis=localhost:6379,defaultDatabase=$REDIS_DB" \
    dotnet "$ROOT/api/Bytelog.Api.dll" --contentRoot "$ROOT") </dev/null >"$ROOT/logs/api.log" 2>&1 &
  stop_port $WEB_PORT
  (cd "$ROOT/frontend" && API_INTERNAL_URL=http://localhost:$API_PORT exec nohup npx next dev -p $WEB_PORT) </dev/null >"$ROOT/logs/web.log" 2>&1 &
  for _ in $(seq 1 60); do grep -q "Now listening" "$ROOT/logs/api.log" 2>/dev/null && break; sleep 0.5; done
  echo "API  http://localhost:$API_PORT   log $ROOT/logs/api.log"
  echo "Web  http://localhost:$WEB_PORT   log $ROOT/logs/web.log"
  token
}

token() {
  t=$(grep -oE '[0-9A-Z]{4}(-[0-9A-Z]{4}){5}' "$ROOT/logs/api.log" 2>/dev/null | tail -1 || true)
  if [ -n "$t" ]; then echo "Setup token: $t"; else echo "No setup token in the log (installed already?)"; fi
}

stop() {
  stop_port $API_PORT
  stop_port $WEB_PORT
}

reset() {
  stop_port $API_PORT
  $PG -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)"
  $PG -c "CREATE DATABASE $DB OWNER bytelog"
  docker compose -f "$REPO/compose.yaml" exec -T redis redis-cli -n $REDIS_DB FLUSHDB >/dev/null
  rm -rf "$ROOT/storage"
  start
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  reset) reset ;;
  sync) stop_port $API_PORT; build_api; copy_web; start ;;
  token) token ;;
  *) sed -n '2,13p' "$0"; exit 1 ;;
esac
