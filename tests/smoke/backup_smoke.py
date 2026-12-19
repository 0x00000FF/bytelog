"""Backups over the API, checked with an independent reading of the file format.

    BYTELOG_API=http://localhost:5090 .venv/bin/python tests/smoke/backup_smoke.py

Needs an API on its own database (bytelog_smoke_backup), never the development one. The admin is
`owner` / `correct horse battery` (created when the database has no account yet).

Each backup is downloaded and read here with nothing but the standard library: the header, the
keys (PBKDF2-SHA384 100,000 times, then HKDF-SHA384 with the two labels), the trailer's
HMAC-SHA384, and for a backup in the clear every record against the manifest's SHA-256.
"""
import hashlib
import hmac
import json
import os
import struct
import sys

import requests

API = os.environ.get("BYTELOG_API", "http://localhost:5090")
H = {"X-Bytelog-Request": "1"}
ADMIN, ADMIN_PW = "owner", "correct horse battery"
fails = 0


def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + (f"  [{extra}]" if extra and not cond else ""))
    if not cond:
        fails += 1


def session(user, pw, register=False):
    s = requests.Session()
    s.headers.update(H)
    r = s.post(f"{API}/api/auth/{'register' if register else 'login'}", json={"username": user, "password": pw})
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
    _, mac_key = keys(password, __import__("base64").b64decode(kdf["salt"]), kdf["iterations"])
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

admin, r = session(ADMIN, ADMIN_PW)
if r.status_code != 200:
    admin, r = session(ADMIN, ADMIN_PW, register=True)
assert r.ok and r.json().get("isAdmin"), (r.status_code, r.text)
anon = requests.Session()
member, r = session("member1", "member-password", register=True)
if r.status_code != 200:
    member, r = session("member1", "member-password")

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


for encrypt in (True, False):
    label = "encrypted" if encrypt else "in the clear"
    t, d = backup(encrypt)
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

print(f"\n{'ALL PASSED' if fails == 0 else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
