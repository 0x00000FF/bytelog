"""Removing the install, over the API, on a server of its own (never the development one).

    dotnet build backend/Bytelog.Api
    .venv/bin/python tests/smoke/uninstall_smoke.py

Starts an API (BYTELOG_API_DLL, default backend/Bytelog.Api/bin/Debug/net9.0) on :5096 with no database
configured, Redis database 4 and storage in a temporary folder; installs it through the setup wizard's
API into bytelog_smoke_uninstall (dropped and made again), fills it, and removes it: the admin without
a second factor is refused, the site name, password and code are checked, the one-time token works
once; afterwards the database has none of bytelog's objects, the storage folder is empty, Redis has no
bytelog: key, and the setup wizard is back with a new token.
"""
import atexit
import base64
import hashlib
import hmac
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time

import requests

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DLL = os.environ.get("BYTELOG_API_DLL", os.path.join(REPO, "backend/Bytelog.Api/bin/Debug/net9.0/Bytelog.Api.dll"))
DB, PORT, REDIS_DB = "bytelog_smoke_uninstall", 5096, 4
API = f"http://localhost:{PORT}"
H = {"X-Bytelog-Request": "1"}
ADMIN, ADMIN_PW, SITE = "owner", "correct horse battery", "지울 블로그"
fails = 0


def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + (f"  [{extra}]" if extra and not cond else ""))
    if not cond:
        fails += 1


def compose(*args):
    return subprocess.run(["docker", "compose", "-f", os.path.join(REPO, "compose.yaml"), "exec", "-T", *args],
                          capture_output=True, text=True, check=True).stdout.strip()


def psql(sql, db="postgres"):
    return compose("postgres", "psql", "-U", "bytelog", "-d", db, "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql)


def redis(*args):
    return compose("redis", "redis-cli", "-n", str(REDIS_DB), *args)


def totp(secret_b32, step_offset=0):
    key = base64.b32decode(secret_b32 + "=" * (-len(secret_b32) % 8))
    h = hmac.new(key, struct.pack(">Q", int(time.time() // 30) + step_offset), hashlib.sha1).digest()
    o = h[-1] & 15
    return f"{(struct.unpack('>I', h[o:o + 4])[0] & 0x7fffffff) % 1000000:06d}"


WORK = tempfile.mkdtemp(prefix="bytelog-uninstall-smoke-")
KEEP = os.environ.get("BYTELOG_KEEP_LOG")
ROOT = os.path.join(WORK, "site")
LOG = os.path.join(WORK, "api.log")
proc = None


@atexit.register
def _stop():
    if proc:
        proc.terminate()
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            proc.kill()
    if KEEP:
        shutil.copy(LOG, KEEP)
    shutil.rmtree(WORK, ignore_errors=True)


if subprocess.run(["lsof", f"-tiTCP:{PORT}", "-sTCP:LISTEN"], capture_output=True).stdout.strip():
    raise SystemExit(f"port {PORT} is in use")
psql(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)")
psql(f"CREATE DATABASE {DB} OWNER bytelog")
redis("SET", "otherapp:keep", "1")
os.makedirs(ROOT)
shutil.copy(os.path.join(REPO, "backend/Bytelog.Api/appsettings.json"), ROOT)
env = {**os.environ, "ASPNETCORE_ENVIRONMENT": "Development", "ASPNETCORE_URLS": API, "ConnectionStrings__Bytelog": "",
       "ConnectionStrings__Redis": f"localhost:6379,defaultDatabase={REDIS_DB}"}
proc = subprocess.Popen(["dotnet", DLL, "--contentRoot", ROOT], cwd=ROOT, env=env, stdout=open(LOG, "w"), stderr=subprocess.STDOUT)


def tokens():
    with open(LOG) as f:
        return re.findall(r"[0-9A-Z]{4}(?:-[0-9A-Z]{4}){5}", f.read())


def wait(cond, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        try:
            if cond():
                return True
        except requests.ConnectionError:
            pass
        time.sleep(0.25)
    return False


wait(lambda: tokens())
first_token = tokens()[-1]

# ---- installed, with something in it ------------------------------------------------------------------
r = requests.post(f"{API}/api/setup/install", headers={**H, "X-Bytelog-Setup-Token": first_token}, json={
    "licenseAccepted": True, "siteName": SITE,
    "database": {"host": "localhost", "port": 5432, "database": DB, "username": "bytelog", "password": "bytelog", "sslMode": "disable"},
    "admin": {"username": ADMIN, "email": "owner@example.com", "password": ADMIN_PW}})
check("installed through the setup API", r.ok, r.text)
check("the site comes up", wait(lambda: requests.get(f"{API}/api/auth/state").status_code == 200))
admin = requests.Session()
admin.headers.update(H)
assert admin.post(f"{API}/api/auth/login", json={"username": ADMIN, "password": ADMIN_PW}).ok
f = admin.post(f"{API}/api/files", files={"file": ("a.bin", os.urandom(50_000), "application/octet-stream")}).json()
admin.post(f"{API}/api/entries", json={"title": "글", "body": "본문", "fileIds": [f["id"]]})
admin.put(f"{API}/api/admin/settings/oauth/github", json={"clientId": "id", "clientSecret": "secret"})
member = requests.Session()
member.headers.update(H)
member.post(f"{API}/api/auth/register", json={"username": "member1", "password": "member-password"})
stored = [os.path.join(d, x) for d, _, xs in os.walk(os.path.join(ROOT, "storage")) for x in xs]
check("the site has storage: uploads, the secret key, the database setting, Data Protection keys",
      any("/files/" in p for p in stored) and any(p.endswith("secret.key") for p in stored)
      and any(p.endswith("database.json") for p in stored) and any("/data-protection/" in p for p in stored), stored)

U = f"{API}/api/admin/uninstall"
info = admin.get(U).json()
check("what goes is listed: posts, comments, users, files, the key", info["siteName"] == SITE and info["posts"] == 1 and info["users"] == 2
      and info["files"] == 1 and info["fileBytes"] == 50_000 and info["secretKey"] is True, info)
check("members cannot", member.get(U).status_code == 403 and member.post(f"{U}/verify", json={}).status_code == 403)

# ---- no second factor: refused ------------------------------------------------------------------------
check("without a second factor it is not available", info["available"] is False and info["totp"] is False)
r = admin.post(f"{U}/verify", json={"siteName": SITE, "password": ADMIN_PW, "code": "000000"})
check("an admin without two-step verification gets 403", r.status_code == 403 and r.json()["detail"] == "uninstall.two_factor_required", r.text)

setup = admin.post(f"{API}/api/me/2fa/setup", json={"password": ADMIN_PW}).json()
codes = admin.post(f"{API}/api/me/2fa/enable", json={"code": totp(setup["secret"])}).json()["recoveryCodes"]
check("with an authenticator it is available", admin.get(U).json()["available"] is True)

# ---- the checks ---------------------------------------------------------------------------------------
r = admin.post(f"{U}/verify", json={"siteName": "다른 이름", "password": ADMIN_PW, "code": totp(setup["secret"], 1)})
check("the site name must match", r.status_code == 400 and r.json()["errors"]["siteName"] == ["uninstall.site_name"], r.text)
r = admin.post(f"{U}/verify", json={"siteName": SITE, "password": "wrong password", "code": totp(setup["secret"], 1)})
check("a wrong password is refused", r.status_code == 400 and r.json()["errors"]["password"] == ["auth.wrong_password"], r.text)
r = admin.post(f"{U}/verify", json={"siteName": SITE, "password": ADMIN_PW, "code": "123456"})
check("a wrong code is refused", r.status_code == 400 and r.json()["errors"]["code"] == ["auth.2fa_invalid"], r.text)
check("failed attempts are counted in Redis like sign-in", "bytelog:login:" in redis("--scan", "--pattern", "bytelog:login:*"))
r = admin.post(f"{U}/verify", json={"siteName": f"  {SITE} ", "password": ADMIN_PW, "code": codes[0]})
check("site name, password and a recovery code give a token", r.ok and len(r.json()["token"]) > 30 and r.json()["expiresInSeconds"] == 120, r.text)
token = r.json()["token"]
r = admin.post(U, json={"token": token, "siteName": "다른 이름"})
check("running needs the site name again (and a wrong one spends the token)", r.status_code == 403, r.text)
r = admin.post(U, json={"token": token, "siteName": SITE})
check("a spent token does not work again", r.status_code == 403 and r.json()["detail"] == "uninstall.token_invalid", r.text)
token = admin.post(f"{U}/verify", json={"siteName": SITE, "password": ADMIN_PW, "code": codes[1]}).json()["token"]
check("someone else's session cannot use the token", member.post(U, json={"token": token, "siteName": SITE}).status_code == 403)
token = admin.post(f"{U}/verify", json={"siteName": SITE, "password": ADMIN_PW, "code": codes[2]}).json()["token"]
r = admin.post(U, json={"token": token, "siteName": SITE})
check("the install is removed", r.ok and r.json() == {"removed": True}, r.text)
check("the answer drops the sign-in cookie", "bytelog.auth=;" in r.headers.get("Set-Cookie", ""), r.headers.get("Set-Cookie"))

# ---- nothing left ---------------------------------------------------------------------------------------
check("the setup wizard is back", wait(lambda: requests.get(f"{API}/api/setup/status").status_code == 200))
objects = psql("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'", DB)
check("the database has none of bytelog's tables, sequences or indexes", objects == "0", objects)
check("not even pg_trgm or the migrations record", psql("SELECT count(*) FROM pg_extension WHERE extname = 'pg_trgm'", DB) == "0"
      and psql("SELECT to_regclass('public.schema_migrations') IS NULL", DB) == "t")
left = [os.path.join(d, x) for d, _, xs in os.walk(os.path.join(ROOT, "storage")) for x in xs]
check("the storage folder is empty (uploads, icon, GeoIP, database setting, Data Protection keys, secret key)", left == [], left)
check("Redis has no bytelog: key left; other apps' keys stay", redis("--scan", "--pattern", "bytelog:*") == ""
      and redis("GET", "otherapp:keep") == "1")
new_token = tokens()[-1]
check("a new setup token is printed", new_token != first_token, (first_token, new_token))
check("the old token does not open the wizard", requests.post(f"{API}/api/setup/check", headers={**H, "X-Bytelog-Setup-Token": first_token}).status_code == 403
      and requests.post(f"{API}/api/setup/check", headers={**H, "X-Bytelog-Setup-Token": new_token}).status_code == 204)
check("the old session is gone", admin.get(f"{API}/api/auth/state").status_code == 404 and admin.get(f"{API}/api/admin/uninstall").status_code == 404)
with open(LOG) as fh:
    log = fh.read()
check("the server log says who removed it, when and from where", re.search(r"Removing the install: requested by owner \(id \d+\) from \S+ at \d{4}-", log) is not None)

r = requests.post(f"{API}/api/setup/install", headers={**H, "X-Bytelog-Setup-Token": new_token}, json={
    "licenseAccepted": True, "siteName": "다시 설치",
    "database": {"host": "localhost", "port": 5432, "database": DB, "username": "bytelog", "password": "bytelog", "sslMode": "disable"},
    "admin": {"username": ADMIN, "email": "owner@example.com", "password": ADMIN_PW}})
check("the same database installs again, as new", r.ok and wait(lambda: requests.get(f"{API}/api/site").json()["name"] == "다시 설치"), r.text)

redis("DEL", "otherapp:keep")
proc.terminate()
proc.wait(10)
proc = None
psql(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)")
print(f"\n{'ALL PASSED' if fails == 0 else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
