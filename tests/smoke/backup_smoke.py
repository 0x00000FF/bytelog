"""Backups and the migration install over the API, checked with an independent reading of the format.

    dotnet build backend/Bytelog.Api
    .venv/bin/python tests/smoke/backup_smoke.py

Starts two APIs of its own, never the development one: the site to back up on :5090 (database
bytelog_smoke_backup) and an empty one on :5091 (bytelog_smoke_restore) that a backup is installed
into through the setup wizard's API. Both databases are dropped and made again; storage goes to a
temporary folder. The build is BYTELOG_API_DLL (default backend/Bytelog.Api/bin/Debug/net9.0).

Each backup is downloaded and read here with nothing but the standard library: the header, the keys
(PBKDF2-SHA384 100,000 times, then HKDF-SHA384 with the two labels), the trailer's HMAC-SHA384, and
for a backup in the clear every record against the manifest's SHA-256.
"""
import atexit
import base64
import hashlib
import hmac
import json
import os
import secrets
import shutil
import struct
import subprocess
import sys
import tempfile
import time

import requests

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DLL = os.environ.get("BYTELOG_API_DLL", os.path.join(REPO, "backend/Bytelog.Api/bin/Debug/net9.0/Bytelog.Api.dll"))
SOURCE, TARGET = ("bytelog_smoke_backup", 5090), ("bytelog_smoke_restore", 5091)
H = {"X-Bytelog-Request": "1"}
ADMIN, ADMIN_PW = "owner", "correct horse battery"
DB_INPUT = lambda name: {"host": "localhost", "port": 5432, "database": name, "username": "bytelog", "password": "bytelog", "sslMode": "disable"}
fails = 0


def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + (f"  [{extra}]" if extra and not cond else ""))
    if not cond:
        fails += 1


def psql(sql, db="postgres"):
    out = subprocess.run(["docker", "compose", "-f", os.path.join(REPO, "compose.yaml"), "exec", "-T", "postgres",
                          "psql", "-U", "bytelog", "-d", db, "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql],
                         capture_output=True, text=True, check=True)
    return out.stdout.strip()


WORK = tempfile.mkdtemp(prefix="bytelog-backup-smoke-")
PROCS = []


def start_api(port, token):
    """An API with no database configured (the wizard is given one), its own storage, Redis db 3."""
    root = os.path.join(WORK, str(port))
    os.makedirs(root, exist_ok=True)
    shutil.copy(os.path.join(REPO, "backend/Bytelog.Api/appsettings.json"), root)
    env = {**os.environ, "ASPNETCORE_ENVIRONMENT": "Development", "ASPNETCORE_URLS": f"http://localhost:{port}",
           "ConnectionStrings__Bytelog": "", "ConnectionStrings__Redis": "localhost:6379,defaultDatabase=3", "Setup__Token": token}
    log = open(os.path.join(WORK, f"api-{port}.log"), "w")
    p = subprocess.Popen(["dotnet", DLL, "--contentRoot", root], cwd=root, env=env, stdout=log, stderr=subprocess.STDOUT)
    PROCS.append(p)
    for _ in range(80):
        try:
            if requests.get(f"http://localhost:{port}/healthz", timeout=1).ok:
                return root
        except requests.ConnectionError:
            pass
        time.sleep(0.25)
    raise SystemExit(f"API on :{port} did not start; see {log.name}")


def wait_for_site(api):
    for _ in range(80):
        try:
            if requests.get(f"{api}/api/auth/state", timeout=1).status_code == 200:
                return True
        except requests.ConnectionError:
            pass
        time.sleep(0.25)
    return False


@atexit.register
def _stop():
    for p in PROCS:
        p.terminate()
    for p in PROCS:
        try:
            p.wait(10)
        except subprocess.TimeoutExpired:
            p.kill()
    shutil.rmtree(WORK, ignore_errors=True)


for name, port in (SOURCE, TARGET):
    if subprocess.run(["lsof", f"-tiTCP:{port}", "-sTCP:LISTEN"], capture_output=True).stdout.strip():
        raise SystemExit(f"port {port} is in use")
    psql(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)")
    psql(f"CREATE DATABASE {name} OWNER bytelog")

API = f"http://localhost:{SOURCE[1]}"
TOKEN = secrets.token_hex(12)
SOURCE_ROOT = start_api(SOURCE[1], TOKEN)


def session(user, pw, register=False, api=None):
    s = requests.Session()
    s.headers.update(H)
    r = s.post(f"{api or API}/api/auth/{'register' if register else 'login'}", json={"username": user, "password": pw})
    return s, r


# ---- the file format, read independently --------------------------------------------------------

def hkdf_expand(prk, info, length):
    out, block, i = b"", b"", 1
    while len(out) < length:
        block = hmac.new(prk, block + info + bytes([i]), hashlib.sha384).digest()
        out += block
        i += 1
    return out[:length]


def keys(password, salt, iterations):
    master = hashlib.pbkdf2_hmac("sha384", password.encode(), salt, iterations, 48)
    return hkdf_expand(master, b"bytelog-backup/v1/enc", 32), hkdf_expand(master, b"bytelog-backup/v1/mac", 48)


def read_backup(data, password):
    """(header, payload bytes) after checking the trailer's HMAC, or raises ValueError."""
    if data[:8] != b"BYTELOGB" or data[8] != 1:
        raise ValueError("magic/version")
    (length,) = struct.unpack(">I", data[10:14])
    header = json.loads(data[14:14 + length])
    head_end = 14 + length
    body, trailer = data[:-64], data[-64:]
    if trailer[48:56] != b"BYTELOGE" or struct.unpack(">q", trailer[56:])[0] != len(body):
        raise ValueError("trailer")
    kdf = header["kdf"]
    _, mac_key = keys(password, base64.b64decode(kdf["salt"]), kdf["iterations"])
    tag = hmac.new(mac_key, body + struct.pack(">q", len(body)), hashlib.sha384).digest()
    if not hmac.compare_digest(tag, trailer[:48]):
        raise ValueError("hmac")
    return header, data[head_end:-64]


def records(payload):
    """The records of a payload in the clear: (kind, name, data)."""
    out, i = [], 0
    while i < len(payload):
        kind = chr(payload[i])
        (n,) = struct.unpack(">H", payload[i + 1:i + 3])
        name = payload[i + 3:i + 3 + n].decode()
        i += 3 + n
        data = bytearray()
        while True:
            (seg,) = struct.unpack(">I", payload[i:i + 4])
            i += 4
            if seg == 0:
                break
            data += payload[i:i + seg]
            i += seg
        out.append((kind, name, bytes(data)))
    return out


# ---- a site with something in it ------------------------------------------------------------------

anon = requests.Session()
r = anon.post(f"{API}/api/setup/install", headers={**H, "X-Bytelog-Setup-Token": TOKEN}, json={
    "licenseAccepted": True, "siteName": "백업할 블로그", "database": DB_INPUT(SOURCE[0]),
    "admin": {"username": ADMIN, "email": "owner@example.com", "password": ADMIN_PW, "displayName": "주인"}})
check("the site to back up is installed through the wizard's API", r.status_code == 200, r.text)
check("it comes up in the same process", wait_for_site(API))
admin, r = session(ADMIN, ADMIN_PW)
assert r.ok and r.json().get("isAdmin"), (r.status_code, r.text)
member, r = session("member1", "member-password", register=True)
assert r.ok, r.text
# A sealed setting: only the restored secret key can open it on the new server.
r = admin.put(f"{API}/api/admin/settings/oauth/github", json={"clientId": "smoke-client-id", "clientSecret": "smoke-client-secret"})
check("an OAuth key is sealed with the secret key", r.ok, r.text)

upload = os.urandom(200_000)
f = admin.post(f"{API}/api/files", files={"file": ("data.bin", upload, "application/octet-stream")}).json()
post = admin.post(f"{API}/api/entries", json={"title": "백업될 글", "body": "본문", "fileIds": [f["id"]]})
check("a post with an upload to back up", post.status_code == 201, post.text)

# ---- who may ----------------------------------------------------------------------------------------
BACKUPS = f"{API}/api/admin/backups"
check("backups are for admins", anon.post(BACKUPS, json={}, headers=H).status_code == 401 and member.post(BACKUPS, json={}).status_code == 403
      and member.get(f"{BACKUPS}/estimate").status_code == 403)
r = admin.post(BACKUPS, json={"password": "wrong", "backupPassword": "backup-password"})
check("the admin's password is asked again", r.status_code == 400 and r.json()["errors"]["password"] == ["auth.wrong_password"], r.text)
r = admin.post(BACKUPS, json={"password": ADMIN_PW, "backupPassword": "short"})
check("a short backup password is refused", r.status_code == 400 and r.json()["errors"]["backupPassword"] == ["backup.password_length|8|256"], r.text)
r = admin.post(BACKUPS, json={"password": ADMIN_PW, "backupPassword": "", "encrypt": False})
check("a backup without encryption still needs a password (it keys the HMAC)", r.status_code == 400, r.text)
est = admin.get(f"{BACKUPS}/estimate?thumbnails=true").json()["estimatedBytes"]
check("the size is estimated before", est > len(upload), est)


def backup(encrypt, password="backup-password-1", thumbnails=True):
    r = admin.post(BACKUPS, json={"password": ADMIN_PW, "backupPassword": password, "encrypt": encrypt, "thumbnails": thumbnails})
    assert r.ok, r.text
    t = r.json()
    d = admin.get(f"{BACKUPS}/{t['ticket']}")
    return t, d


kept = {}
for encrypt in (True, False):
    label = "encrypted" if encrypt else "in the clear"
    t, d = backup(encrypt)
    kept[encrypt] = d.content
    check(f"{label}: downloads as an attachment named for the site", d.status_code == 200
          and d.headers["Content-Type"] == "application/octet-stream" and "attachment" in d.headers["Content-Disposition"]
          and t["fileName"].endswith(".bytelog-backup"), (d.status_code, d.headers))
    data = d.content
    try:
        header, payload = read_backup(data, "backup-password-1")
        ok = True
    except ValueError as e:
        ok, header, payload = False, {}, b""
        print("   ", e)
    check(f"{label}: header, keys and HMAC check out independently", ok and header["kdf"] == {**header["kdf"], "name": "PBKDF2-SHA384", "iterations": 100000}
          and header["mac"] == "HMAC-SHA384" and (header["encryption"] is not None) == encrypt and data[9] == (1 if encrypt else 0))
    bad = False
    try:
        read_backup(data, "another password")
    except ValueError:
        bad = True
    check(f"{label}: another password does not verify", bad)
    flipped = bytearray(data)
    flipped[len(data) // 2] ^= 1
    try:
        read_backup(bytes(flipped), "backup-password-1")
        bad = False
    except ValueError:
        bad = True
    check(f"{label}: one changed byte does not verify", bad)
    check(f"{label}: the upload is {'not ' if encrypt else ''}readable in the file", (upload[5000:5064] in data) != encrypt)
    if not encrypt:
        recs = records(payload)
        kinds = [k for k, _, _ in recs]
        manifest = json.loads(recs[-1][2])
        listed = {(i["kind"], i["name"]): i for i in manifest["items"]}
        kind_of = {"T": "table", "F": "file", "K": "key"}
        good = all(listed[(kind_of[k], n)]["sha256"] == hashlib.sha256(b).hexdigest() and listed[(kind_of[k], n)]["bytes"] == len(b)
                   for k, n, b in recs if k in kind_of) and len(listed) == sum(1 for k, _, _ in recs if k in kind_of)
        check("in the clear: preamble first, manifest last, every record matches its SHA-256", kinds[0] == "P" and kinds[-1] == "M" and good
              and manifest["preambleSha256"] == hashlib.sha256(recs[0][2]).hexdigest())
        files = {n: b for k, n, b in recs if k == "F"}
        check("in the clear: the upload, the secret key and the tables are in it", files.get("files/" + f["id"].replace("-", "")) == upload
              and any(k == "K" and len(b) == 32 for k, _, b in recs) and {"users", "entries", "files"} <= {n for k, n, _ in recs if k == "T"})
        preamble = json.loads(recs[0][2])
        check("in the clear: schema version and migrations recorded", preamble["schemaVersion"] == preamble["migrations"][-1]
              and preamble["migrations"][0] == "0001_initial" and preamble["siteName"])
        check("caches that come back by themselves are left out", not {"link_previews", "code_embeds", "schema_migrations"} & {n for k, n, _ in recs if k == "T"})
        _, d2 = backup(False, thumbnails=False)
        _, p2 = read_backup(d2.content, "backup-password-1")
        check("thumbnails can be left out", "entry_thumbnails" not in {n for k, n, _ in records(p2) if k == "T"}
              and "entry_thumbnails" in {n for k, n, _ in recs if k == "T"})
    again = admin.get(f"{BACKUPS}/{t['ticket']}")
    check(f"{label}: a ticket downloads once", again.status_code == 404)
    prog = admin.get(f"{BACKUPS}/{t['ticket']}/progress").json()
    check(f"{label}: progress says done with every byte", prog["state"] == "done" and prog["bytes"] == len(data), prog)

t = admin.post(BACKUPS, json={"password": ADMIN_PW, "backupPassword": "backup-password-1"}).json()
check("someone else's ticket is not theirs", member.get(f"{BACKUPS}/{t['ticket']}").status_code == 403
      and anon.get(f"{BACKUPS}/{t['ticket']}").status_code == 401)
events = admin.get(f"{API}/api/admin/events?limit=10").json()
check("each backup is recorded with who, from where, and what", len([e for e in events if e["action"] == "backup"]) >= 3
      and events[0]["user"] == ADMIN and events[0]["ip"] and events[0]["details"]["completed"] is True, events[:1])

# ---- migration install: a backup into an empty server, through the setup wizard's API -------------
T_API = f"http://localhost:{TARGET[1]}"
T_TOKEN = secrets.token_hex(12)
TARGET_ROOT = start_api(TARGET[1], T_TOKEN)
RESTORE = f"{T_API}/api/setup/restore"
TH = {**H, "X-Bytelog-Setup-Token": T_TOKEN}


def restore(data, password, headers=TH):
    fields = [("licenseAccepted", (None, "true")), ("database", (None, json.dumps(DB_INPUT(TARGET[0])))), ("password", (None, password)),
              ("file", ("site.bytelog-backup", data, "application/octet-stream"))]
    return requests.post(RESTORE, headers=headers, files=fields)


def target_untouched():
    tables = psql("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'", TARGET[0])
    stored = [os.path.join(d, f) for d, _, fs in os.walk(os.path.join(TARGET_ROOT, "storage")) for f in fs]
    return tables == "0" and not stored, (tables, stored)


check("the target server is not installed", requests.get(f"{T_API}/api/setup/status").status_code == 200)
r = restore(kept[True], "backup-password-1", headers={**H, "X-Bytelog-Setup-Token": "wrong"})
check("restore needs the setup token", r.status_code == 403 and r.json()["detail"] == "setup.token_invalid", r.text)
r = restore(kept[True], "another password")
ok, why = target_untouched()
check("a wrong backup password is refused, nothing touched", r.status_code == 400 and r.json()["detail"] == "backup.verification_failed" and ok, (r.text, why))
for at in (20, len(kept[True]) // 2, len(kept[True]) - 10):
    bad = bytearray(kept[True])
    bad[at] ^= 0x01
    r = restore(bytes(bad), "backup-password-1")
    ok, why = target_untouched()
    check(f"a changed byte (at {at}) is refused the same way, database still empty", r.status_code == 400
          and r.json()["detail"] == "backup.verification_failed" and ok, (r.text, why))
r = restore(kept[True][:-100], "backup-password-1")
check("a cut-off backup is refused the same way", r.status_code == 400 and r.json()["detail"] == "backup.verification_failed" and target_untouched()[0], r.text)

r = restore(kept[True], "backup-password-1")
check("the encrypted backup is installed", r.status_code == 200 and r.json()["siteName"] == "백업할 블로그" and r.json()["admins"] == [ADMIN], r.text)
check("the restored site comes up in the same process", wait_for_site(T_API))
check("installed: every setup address is 404, as any unknown address",
      all(requests.post(f"{T_API}/api/setup/{x}", headers=TH).status_code == 404 for x in ("check", "database", "install", "restore"))
      and requests.get(f"{T_API}/api/setup/status").status_code == 404 and requests.get(f"{T_API}/api/setup/license").status_code == 404)
radmin, r = session(ADMIN, ADMIN_PW, api=T_API)
check("the restored admin signs in", r.ok and r.json()["isAdmin"] is True, r.text)
pid = post.json()["id"]
e = radmin.get(f"{T_API}/api/entries/{pid}")
check("the post came along", e.ok and e.json()["entry"]["title"] == "백업될 글", e.text[:200])
got = radmin.get(f"{T_API}{f['url']}")
check("the upload came along, byte for byte", got.ok and got.content == upload, got.status_code)
cs = radmin.get(f"{T_API}/api/admin/settings/comments").json()
gh = next(p for p in cs["providers"] if p["key"] == "github")
check("the sealed OAuth key opens on the new server (secret key restored)", gh["configured"] and gh["clientId"] == "smoke-client-id", gh)
ev = radmin.get(f"{T_API}/api/admin/events").json()
# A backup records itself once its download ends, after its snapshot: the old site's record comes as of then.
check("the restore is recorded after the old site's own record", ev[0]["action"] == "restore" and ev[0]["user"] is None
      and ev[0]["details"]["siteName"] == "백업할 블로그" and ev[-1]["action"] == "install" and ev[-1]["user"] == ADMIN, ev[:2])
check("new rows do not collide with restored ids", radmin.post(f"{T_API}/api/entries", json={"title": "새 글", "body": "x"}).status_code == 201)
check("the source server's setup API is 404 too", requests.get(f"{API}/api/setup/status").status_code == 404
      and requests.post(f"{API}/api/setup/install", headers={**H, "X-Bytelog-Setup-Token": TOKEN}, json={}).status_code == 404)

print(f"\n{'ALL PASSED' if fails == 0 else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
