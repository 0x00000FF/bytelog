import base64, hashlib, hmac, os, re, struct, sys, time, requests

API = os.environ.get("BYTELOG_API", "http://localhost:5080")
H = {"X-Bytelog-Request": "1"}
fails = 0
def check(name, cond, extra=""):
    global fails
    print(("PASS " if cond else "FAIL ") + name + (f"  [{extra}]" if extra and not cond else ""))
    if not cond: fails += 1

def session(user, pw, register=True):
    s = requests.Session(); s.headers.update(H)
    r = s.post(f"{API}/api/auth/register" if register else f"{API}/api/auth/login", json={"username": user, "password": pw})
    assert r.ok, (user, r.status_code, r.text)
    return s, r.json()

anon = requests.Session()
# An empty database: the API serves only the setup wizard. Install through it (the token is the one the
# API printed, or Setup__Token it was started with); the database is the configured one, or BYTELOG_SETUP_DB.
st = anon.get(f"{API}/api/setup/status")
check("not installed: the setup wizard's API answers", st.status_code == 200, st.status_code)
check("not installed: the site's API does not", anon.get(f"{API}/api/auth/state").status_code == 404)
r = anon.post(f"{API}/api/setup/install", headers={**H, "X-Bytelog-Setup-Token": os.environ["BYTELOG_SETUP_TOKEN"]}, json={
    "licenseAccepted": True, "siteName": "bytelog",
    "database": None if st.json()["databaseConfigured"] else __import__("json").loads(os.environ["BYTELOG_SETUP_DB"]),
    "admin": {"username": "owner", "email": "owner@example.com", "password": "correct horse battery"}})
check("installed through the setup API", r.status_code == 200, r.text)
for _ in range(60):
    try:
        if requests.get(f"{API}/api/auth/state").status_code == 200: break
    except requests.ConnectionError: pass
    time.sleep(0.5)
check("after installing, the setup API is gone (404)", anon.get(f"{API}/api/setup/status").status_code == 404)

admin, me = session("owner", "correct horse battery", register=False)
check("the installed admin is admin", me["isAdmin"] is True)
alice, me2 = session("alice", "alice-password-1")
check("a member who signs up is not admin", me2["isAdmin"] is False)

r = requests.post(f"{API}/api/entries", json={"title": "x", "body": "y"}, cookies=admin.cookies)
check("CSRF: POST without X-Bytelog-Request -> 403", r.status_code == 403, r.status_code)

r = alice.post(f"{API}/api/entries", json={"title": "x", "body": "y"})
check("non-admin cannot start a post", r.status_code == 403, r.status_code)

def create(s, **kw):
    r = s.post(f"{API}/api/entries", json=kw)
    return r

pub = create(admin, title="공개 글", body="<b>평문</b>\r\n둘째 줄", tags=["#CSharp", "닷넷"],
             references=[{"kind": "web", "authors": "Microsoft", "title": "ASP.NET Core 문서", "url": "https://learn.microsoft.com/aspnet"},
                         {"authors": "홍길동, 김철수", "date": "2024-03", "title": "한국어 형태소 분석", "publisher": "정보과학회논문지",
                          "volume": "51", "issue": "3", "pageStart": "245", "pageEnd": "260", "doi": "doi:10.5626/JOK.2024.51.3.245"}]).json()["id"]
unl = create(admin, title="링크공개 글", body="링크로만", visibility="unlisted").json()["id"]
prv = create(admin, title="비공개 글", body="나만", visibility="private").json()["id"]
prot_payload = {"iterations": 600000, "salt": base64.b64encode(os.urandom(16)).decode(),
                "iv": base64.b64encode(os.urandom(12)).decode(), "ciphertext": base64.b64encode(os.urandom(64)).decode()}
# A protected post carries its access token (in the browser: HMAC-SHA256(key, "bytelog:access:v1"));
# its replies are read and written with it in X-Bytelog-Access.
PROT_TOKEN = base64.b64encode(os.urandom(32)).decode()
PROOF = {"X-Bytelog-Access": PROT_TOKEN}
r = create(admin, title="보호된 글", visibility="protected", protection=dict(prot_payload, accessToken=PROT_TOKEN), tags=["비밀"])
check("create protected", r.status_code == 201, r.text)
prot = r.json()["id"]
check("public ids are 12 base62 chars", len(pub) == 12 and pub.isalnum())

r = create(admin, title="평문 섞인 보호 글", body="평문", visibility="protected", protection=prot_payload)
check("protected entry with plaintext body -> 400", r.status_code == 400, r.status_code)

lst = anon.get(f"{API}/api/entries").json()
ids = [e["id"] for e in lst["items"]]
check("list shows public and protected", pub in ids and prot in ids, ids)
check("list hides unlisted and private", unl not in ids and prv not in ids, ids)
check("list total matches", lst["total"] == 2, lst["total"])
p = next(e for e in lst["items"] if e["id"] == prot)
check("protected summary has no excerpt", p["excerpt"] == "" and p["visibility"] == "protected")

mine = admin.get(f"{API}/api/entries/mine").json()
check("/mine lists every visibility", {pub, unl, prv, prot} <= {e["id"] for e in mine["items"]})

check("unlisted readable by link (anon)", anon.get(f"{API}/api/entries/{unl}").status_code == 200)
check("private 404 for anon", anon.get(f"{API}/api/entries/{prv}").status_code == 404)
check("private 404 for other user", alice.get(f"{API}/api/entries/{prv}").status_code == 404)
check("private readable by author", admin.get(f"{API}/api/entries/{prv}").status_code == 200)

t = anon.get(f"{API}/api/entries/{pub}").json()
e = t["entry"]
check("plain text normalized, markup kept as text", e["body"] == "<b>평문</b>\n둘째 줄", repr(e["body"]))
check("tags normalized", e["tags"] == ["csharp", "닷넷"], e["tags"])
web, paper = e["references"]
check("web citation kept", web["kind"] == "web" and web["url"] == "https://learn.microsoft.com/aspnet"
      and web["authors"] == "Microsoft" and web["title"] == "ASP.NET Core 문서", web)
check("publication citation kept, DOI normalized", paper["kind"] == "publication" and paper["doi"] == "10.5626/JOK.2024.51.3.245"
      and (paper["date"], paper["volume"], paper["issue"], paper["pageStart"], paper["pageEnd"]) == ("2024-03", "51", "3", "245", "260"), paper)
r = create(admin, title="잘못된 인용", body="x", references=[{"kind": "publication", "title": "저자 없음"}])
check("publication without authors -> 400", r.status_code == 400, r.status_code)
check("anon cannot edit", e["canEdit"] is False and e["canDelete"] is False)

pt = anon.get(f"{API}/api/entries/{prot}").json()
check("protected returns ciphertext + kdf params",
      pt["entry"]["protection"]["ciphertext"] == prot_payload["ciphertext"] and pt["entry"]["protection"]["iterations"] == 600000)
check("protected thread flags encrypted replies", pt["replyMustBeProtected"] is True)

# replies -------------------------------------------------------------------------------------
r1 = create(alice, parentId=pub, body="댓글입니다").json()["id"]
r1a = create(admin, parentId=r1, body="대댓글").json()["id"]
rp = create(alice, parentId=pub, body="앨리스와 글쓴이만 보는 댓글", visibility="private").json()["id"]
rp_child = create(admin, parentId=rp, body="비공개 댓글에 글쓴이가 단 답").json()["id"]
bob, _ = session("bob", "bob-password-123")
for vis in ("unlisted", "protected"):
    r = create(alice, parentId=pub, body="댓글", visibility=vis)
    check(f"replies cannot be {vis}", r.status_code == 400 and r.json().get("errors", {}).get("visibility") == ["reply.visibility"], r.text)
r = create(alice, parentId=pub, visibility="public", protection=prot_payload)
check("replies to an unprotected post cannot be encrypted", r.status_code == 422 and r.json().get("detail") == "thread.unprotected", r.status_code)

t = anon.get(f"{API}/api/entries/{pub}").json()
rids = [x["id"] for x in t["replies"]]
check("thread shows public replies, nested", r1 in rids and r1a in rids, rids)
check("thread hides private reply and its subtree from others", rp not in rids and rp_child not in rids)
tb = bob.get(f"{API}/api/entries/{pub}").json()
check("other members do not see a private reply", rp not in [x["id"] for x in tb["replies"]]
      and bob.get(f"{API}/api/entries/{rp}").status_code == 404)
tw = admin.get(f"{API}/api/entries/{pub}").json()
check("the post's author sees private replies to it", rp in [x["id"] for x in tw["replies"]] and rp_child in [x["id"] for x in tw["replies"]]
      and admin.get(f"{API}/api/entries/{rp}").status_code == 200)
check("reply links to parent and root", next(x for x in t["replies"] if x["id"] == r1a)["parentId"] == r1
      and next(x for x in t["replies"] if x["id"] == r1a)["rootId"] == pub)
ta = alice.get(f"{API}/api/entries/{pub}").json()
check("author sees own private reply in thread", rp in [x["id"] for x in ta["replies"]])

tr = anon.get(f"{API}/api/entries/{r1a}").json()
check("reply permalink includes ancestors", [a["id"] for a in tr["ancestors"]] == [pub, r1])

r = create(alice, parentId=prv, body="비공개에 댓글")
check("cannot reply to someone else's private entry", r.status_code == 422, r.status_code)
r = alice.post(f"{API}/api/entries", json={"parentId": prot, "body": "평문 댓글"}, headers=PROOF)
check("plain reply in protected thread -> 422", r.status_code == 422, r.status_code)
own_salt = dict(prot_payload, salt=base64.b64encode(os.urandom(16)).decode())
r = alice.post(f"{API}/api/entries", json={"parentId": prot, "protection": own_salt}, headers=PROOF)
check("reply under another salt (another key) -> 422", r.status_code == 422, r.status_code)
r = alice.post(f"{API}/api/entries", json={"parentId": prot, "protection": prot_payload}, headers=PROOF)
check("encrypted reply in protected thread ok", r.status_code == 201, r.text)
enc_reply = r.json()["id"]
check("encrypted reply is listed as a public reply with ciphertext",
      next(x for x in anon.get(f"{API}/api/entries/{prot}", headers=PROOF).json()["replies"] if x["id"] == enc_reply)["protection"] is not None)
r = alice.post(f"{API}/api/entries", json={"parentId": prot, "visibility": "private", "protection": prot_payload}, headers=PROOF)
check("private encrypted reply in protected thread ok", r.status_code == 201, r.text)
enc_private = r.json()["id"]
r = alice.put(f"{API}/api/entries/{enc_reply}", json={"body": "평문으로"})
check("reply in protected thread cannot be stored in the clear", r.status_code == 422, r.status_code)

# a post's protection carries its replies along -----------------------------------------------
def enc(payload_salt=None):
    return dict(prot_payload, salt=payload_salt or prot_payload["salt"], iv=base64.b64encode(os.urandom(12)).decode(),
                ciphertext=base64.b64encode(os.urandom(64)).decode())
def thread_of(s, eid): return s.get(f"{API}/api/entries/{eid}").json()

sw = create(admin, title="나중에 보호할 글", body="처음엔 공개").json()["id"]
sw_reply = create(alice, parentId=sw, body="공개 댓글").json()["id"]
sw_private = create(alice, parentId=sw_reply, body="비공개 대댓글", visibility="private").json()["id"]
sw_gone = create(alice, parentId=sw, body="지울 댓글").json()["id"]
alice.delete(f"{API}/api/entries/{sw_gone}")
to_prot = {"title": "나중에 보호할 글", "visibility": "protected", "protection": prot_payload}
r = admin.put(f"{API}/api/entries/{sw}", json=to_prot)
check("protecting a post without its replies -> 422", r.status_code == 422 and r.json().get("detail") == "thread.replies_must_follow", r.status_code)
live = {x["id"]: x for x in thread_of(admin, sw)["replies"] if not x["deleted"]}
check("the post's author reads every live reply, private ones too", set(live) == {sw_reply, sw_private}, list(live))
rw = [{"id": i, "revision": x["revision"], "visibility": x["visibility"], "protection": enc()} for i, x in live.items()]
r = admin.put(f"{API}/api/entries/{sw}", json={**to_prot, "replies": rw[:1]})
check("protecting with only some replies -> 422", r.status_code == 422, r.status_code)
bad = [dict(x, protection=enc(base64.b64encode(os.urandom(16)).decode())) for x in rw]
r = admin.put(f"{API}/api/entries/{sw}", json={**to_prot, "replies": bad})
check("replies re-encoded under another key -> 422", r.status_code == 422, r.status_code)
stale = [dict(x, revision=x["revision"] + 5) for x in rw]
r = admin.put(f"{API}/api/entries/{sw}", json={**to_prot, "replies": stale})
check("replies changed since they were read -> 409", r.status_code == 409, r.status_code)
flip = [dict(x, visibility="public") for x in rw]
r = admin.put(f"{API}/api/entries/{sw}", json={**to_prot, "replies": flip})
check("re-encoding cannot change a reply's visibility", r.status_code == 422, r.status_code)
r = admin.put(f"{API}/api/entries/{sw}", json={**to_prot, "replies": rw + [{"id": sw_gone, "revision": 1, "visibility": "public", "protection": enc()}]})
check("protecting a post re-encodes all its replies at once", r.status_code == 204, r.text)
after = {x["id"]: x for x in thread_of(admin, sw)["replies"] if not x["deleted"]}
check("its replies are now encrypted with the post's salt", all(x["protection"] and x["protection"]["salt"] == prot_payload["salt"] for x in after.values())
      and after[sw_private]["visibility"] == "private" and after[sw_reply]["body"] == "", after)
check("re-encoded reply keeps its author", after[sw_reply]["author"]["username"] == "alice")
crev = alice.get(f"{API}/api/entries/{sw_reply}/revisions").json()
check("re-encoding is a revision by the post's author", len(crev) == 2 and crev[0]["editor"] != crev[1]["editor"], crev)
r = admin.put(f"{API}/api/entries/{sw}", json={**to_prot, "body": None})
check("same key: no replies needed", r.status_code == 204, r.text)
new_salt = base64.b64encode(os.urandom(16)).decode()
r = admin.put(f"{API}/api/entries/{sw}", json={**to_prot, "protection": enc(new_salt)})
check("new password without replies -> 422", r.status_code == 422, r.status_code)
cur = {x["id"]: x for x in thread_of(admin, sw)["replies"] if not x["deleted"]}
rw2 = [{"id": i, "revision": x["revision"], "visibility": x["visibility"], "protection": enc(new_salt)} for i, x in cur.items()]
r = admin.put(f"{API}/api/entries/{sw}", json={**to_prot, "protection": enc(new_salt), "replies": rw2})
check("new password re-encodes replies", r.status_code == 204, r.text)
cur = {x["id"]: x for x in thread_of(admin, sw)["replies"] if not x["deleted"]}
plain = [{"id": i, "revision": x["revision"], "visibility": x["visibility"], "body": f"다시 평문 {i}"} for i, x in cur.items()]
r = admin.put(f"{API}/api/entries/{sw}", json={"title": "나중에 보호할 글", "body": "다시 공개", "replies": plain})
check("unprotecting a post decrypts its replies too", r.status_code == 204
      and all(x["protection"] is None and x["body"].startswith("다시 평문") for x in thread_of(admin, sw)["replies"] if not x["deleted"]), r.text)
r = alice.put(f"{API}/api/entries/{sw_reply}", json={"body": "x", "replies": plain})
check("only a post carries reply rewrites", r.status_code == 422, r.status_code)

# references & backlinks ----------------------------------------------------------------------
r = create(alice, parentId=pub, body="참조", references=[{"entryId": prv}])
check("cannot reference an entry you cannot see", r.status_code == 422, r.status_code)
ref_pub = create(admin, title="참조하는 글", body="앞 글 참고", references=[{"entryId": pub, "label": "앞 글"}, {"entryId": r1}]).json()["id"]
ref_unl = create(admin, title="참조하는 링크공개 글", body="x", visibility="unlisted", references=[{"entryId": pub}]).json()["id"]
t = anon.get(f"{API}/api/entries/{ref_pub}").json()
refs = t["entry"]["references"]
check("entry reference resolves title", refs[0]["title"] == "공개 글" and refs[0]["entryId"] == pub, refs)
check("reference to a reply carries its root", refs[1]["rootId"] == pub and refs[1]["title"] == "공개 글", refs[1])
bl = [b["id"] for b in anon.get(f"{API}/api/entries/{pub}").json()["referencedBy"]]
check("backlinks include public referrer only", ref_pub in bl and ref_unl not in bl, bl)
ref_prv = create(admin, title="비공개 참조", body="x", visibility="private", references=[{"entryId": prv}]).json()["id"]
check("author can reference own private entry", ref_prv is not None)
r = alice.get(f"{API}/api/entries/{ref_pub}")

# files ---------------------------------------------------------------------------------------
png = bytes.fromhex("89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8FFFF3F0005FE02FEA7D605F20000000049454E44AE426082")
r = admin.post(f"{API}/api/files", files={"file": ("../../evil name.png", png, "text/html")})
check("upload png", r.status_code == 201, r.text)
f = r.json()
check("content type sniffed, name sanitized", f["contentType"] == "image/png" and "/" not in f["name"], f)
r = admin.post(f"{API}/api/files", files={"file": ("x.html", b"<script>alert(1)</script>", "text/html")})
html = r.json()
check("html upload becomes octet-stream", html["contentType"] == "application/octet-stream", html)

check("unattached file hidden from others", anon.get(f"{API}{f['url']}").status_code == 404)
check("uploader can fetch own unattached file", admin.get(f"{API}{f['url']}").status_code == 200)
r = create(alice, parentId=pub, body="남의 파일", fileIds=[f["id"]])
check("cannot attach someone else's file", r.status_code == 422, r.status_code)
r = create(admin, title="암호화 안된 파일을 보호 글에", visibility="protected", protection=prot_payload, fileIds=[f["id"]])
check("protected entry needs encrypted files", r.status_code == 422, r.status_code)
withfile = create(admin, title="그림 첨부", body="그림", fileIds=[f["id"], html["id"]]).json()["id"]
d = anon.get(f"{API}{f['url']}")
check("attached image served inline as image/png", d.status_code == 200 and d.headers["content-type"] == "image/png"
      and d.headers["content-disposition"].startswith("inline"), dict(d.headers))
check("file response sandboxed + nosniff", "sandbox" in d.headers.get("content-security-policy", "") and d.headers.get("x-content-type-options") == "nosniff")
d = anon.get(f"{API}{html['url']}")
check("html served as attachment octet-stream", d.headers["content-type"] == "application/octet-stream"
      and d.headers["content-disposition"].startswith("attachment"), dict(d.headers))
r = admin.post(f"{API}/api/files?encrypted=true", files={"file": ("secret.pdf", os.urandom(100), "application/pdf")})
ef = r.json()
check("encrypted upload stores no name/type", ef["name"] == "encrypted.bin" and ef["encrypted"] is True, ef)
r = create(admin, title="보호 글 + 암호화 파일", visibility="protected", protection=prot_payload, fileIds=[ef["id"]])
check("protected entry with encrypted file ok", r.status_code == 201, r.text)
check("protected entry lists no files in clear", anon.get(f"{API}/api/entries/{r.json()['id']}").json()["entry"]["files"] == [])
privf = admin.post(f"{API}/api/files", files={"file": ("p.png", png, "image/png")}).json()
create(admin, title="비공개 첨부", body="x", visibility="private", fileIds=[privf["id"]])
check("file of private entry hidden from others", anon.get(f"{API}{privf['url']}").status_code == 404)

# edit & delete -------------------------------------------------------------------------------
r = alice.put(f"{API}/api/entries/{pub}", json={"title": "탈취", "body": "x"})
check("only author can edit", r.status_code == 403, r.status_code)
r = admin.put(f"{API}/api/entries/{pub}", json={"title": "공개 글 (수정)", "body": "고침", "tags": ["csharp"]})
check("author edits", r.status_code == 204, r.text)
r = admin.put(f"{API}/api/entries/{r1}", json={"body": "x"})
check("admin cannot edit others' entries", r.status_code == 403, r.status_code)
r = alice.delete(f"{API}/api/entries/{r1}")
check("author deletes own reply", r.status_code == 204, r.status_code)
t = anon.get(f"{API}/api/entries/{pub}").json()
tomb = next((x for x in t["replies"] if x["id"] == r1), None)
check("deleted reply with children stays as tombstone", tomb is not None and tomb["deleted"] and tomb["body"] == "" and tomb["author"] is None)
check("child of tombstone still shown", r1a in [x["id"] for x in t["replies"]])
create(alice, parentId=pub, body="곧 지울 댓글")
leaf = create(alice, parentId=pub, body="지울 잎").json()["id"]
alice.delete(f"{API}/api/entries/{leaf}")
leaf_mark = next((x for x in anon.get(f"{API}/api/entries/{pub}").json()["replies"] if x["id"] == leaf), None)
check("a leaf its author deleted leaves the author's mark, nothing else", leaf_mark is not None and leaf_mark["deleted"]
      and leaf_mark["deletedBy"] == "author" and leaf_mark["body"] == "" and leaf_mark["author"] is None, leaf_mark)
check("tags endpoint counts listed roots", any(t["name"] == "csharp" for t in anon.get(f"{API}/api/tags").json()))
# A deleted post takes its whole thread with it: replies, deeper replies and their history are gone
# for everyone, the replies' own authors and admins included.
gone = create(admin, title="지울 글", body="본문").json()["id"]
gone_r = create(alice, parentId=gone, body="지울 글의 댓글").json()["id"]
gone_rr = create(admin, parentId=gone_r, body="그 댓글의 답글").json()["id"]
admin.delete(f"{API}/api/entries/{gone}")
check("deleted post: its page is gone", anon.get(f"{API}/api/entries/{gone}").status_code == 404)
check("deleted post: its replies are gone, even to their author",
      [s_.get(f"{API}/api/entries/{x}").status_code for s_ in (anon, alice) for x in (gone_r, gone_rr)] == [404] * 4)
check("deleted post: its replies' history is gone", alice.get(f"{API}/api/entries/{gone_r}/revisions").status_code == 404)
check("deleted post: no new replies under it", create(alice, parentId=gone_r, body="늦은 답글").status_code in (404, 422))
check("deleted post: gone for admins too", admin.get(f"{API}/api/entries/{gone_r}").status_code == 404)

# categories ----------------------------------------------------------------------------------
r = admin.post(f"{API}/api/categories", json={"name": "개발 일지"})
check("admin creates category (slug derived from name)", r.status_code == 201 and r.json()["slug"] == "개발-일지", r.text)
r = admin.post(f"{API}/api/categories", json={"name": "여행", "slug": "Travel", "position": -1})
check("explicit slug is normalized", r.status_code == 201 and r.json()["slug"] == "travel", r.text)
check("duplicate name rejected", admin.post(f"{API}/api/categories", json={"name": "여행", "slug": "trip"}).status_code == 400)
check("duplicate slug rejected", admin.post(f"{API}/api/categories", json={"name": "Trip", "slug": "travel"}).status_code == 400)
check("non-admin cannot create category", alice.post(f"{API}/api/categories", json={"name": "x"}).status_code == 403)
check("anon cannot create category", requests.post(f"{API}/api/categories", json={"name": "x"}, headers=H).status_code == 401)
cats = anon.get(f"{API}/api/categories").json()
check("new categories go last at the top level (an old client's position is ignored)",
      [(c["slug"], c["position"], c["depth"], c["parentId"]) for c in cats] == [("개발-일지", 0, 1, None), ("travel", 1, 1, None)], cats)

c_pub = create(admin, title="여행 글", body="부산", category="travel").json()["id"]
c_prot = create(admin, title="보호된 여행 글", visibility="protected", protection=prot_payload, category="travel").json()["id"]
c_prv = create(admin, title="비공개 여행 글", body="x", visibility="private", category="travel").json()["id"]
check("entry carries its category", anon.get(f"{API}/api/entries/{c_pub}").json()["entry"]["category"] == {"slug": "travel", "name": "여행"})
check("protected entry keeps category in the clear", anon.get(f"{API}/api/entries/{c_prot}").json()["entry"]["category"]["slug"] == "travel")
lst = anon.get(f"{API}/api/entries?category=travel").json()
check("list filters by category (listed posts only)", {e["id"] for e in lst["items"]} == {c_pub, c_prot}, [e["id"] for e in lst["items"]])
check("summary carries category", all(e["category"]["slug"] == "travel" for e in lst["items"]))
check("category count ignores private posts", next(c for c in anon.get(f"{API}/api/categories").json() if c["slug"] == "travel")["postCount"] == 2)
r = create(alice, parentId=c_pub, body="댓글", category="travel")
check("reply cannot have a category", r.status_code == 400, r.status_code)
r = create(admin, title="없는 카테고리", body="x", category="nope")
check("unknown category -> 422", r.status_code == 422, r.status_code)

r = admin.put(f"{API}/api/categories/travel", json={"name": "여행기", "slug": "trips", "position": -1})
check("admin renames category", r.status_code == 204, r.text)
check("posts follow the renamed category", anon.get(f"{API}/api/entries/{c_pub}").json()["entry"]["category"] == {"slug": "trips", "name": "여행기"})
r = admin.put(f"{API}/api/entries/{c_pub}", json={"title": "여행 글", "body": "부산", "category": "개발-일지"})
check("edit moves post to another category", r.status_code == 204 and anon.get(f"{API}/api/entries/{c_pub}").json()["entry"]["category"]["slug"] == "개발-일지")
r = admin.put(f"{API}/api/entries/{c_pub}", json={"title": "여행 글", "body": "부산"})
check("edit without category clears it", anon.get(f"{API}/api/entries/{c_pub}").json()["entry"]["category"] is None)
check("admin deletes category", admin.delete(f"{API}/api/categories/trips").status_code == 204)
check("its posts become uncategorized", anon.get(f"{API}/api/entries/{c_prot}").json()["entry"]["category"] is None)

# search --------------------------------------------------------------------------------------
def search(q, s=anon):
    return s.get(f"{API}/api/search", params={"q": q}).json()

hits = search("부산")
check("search finds a post by body", c_pub in [h["id"] for h in hits["items"]], hits)
h = search("대댓글")["items"]
check("search finds replies, with their thread", any(x["id"] == r1a and x["isReply"] and x["rootId"] == pub for x in h), h)
check("search skips private replies", search("앨리스만")["total"] == 0)
check("search skips unlisted entries", search("링크로만")["total"] == 0)
check("search skips entries under an unlisted ancestor", search("링크공개 댓글의 답")["total"] == 0)
check("search skips private posts", search("나만")["total"] == 0)
check("protected post found by its plain title", prot in [x["id"] for x in search("보호된 글")["items"]])
check("search matches tags", pub in [x["id"] for x in search("csharp")["items"]])
check("all terms must match", search("부산 존재하지않는말")["total"] == 0)
pct = create(admin, title="퍼센트", body="정확도 100% 보장").json()["id"]
check("LIKE wildcards are literal: '100%' matches", pct in [x["id"] for x in search("100%")["items"]])
check("LIKE wildcards are literal: '_' matches nothing here", search("_")["total"] == 0)
snip = next(x for x in search("보장")["items"] if x["id"] == pct)["snippet"]
check("snippet comes from the body", "보장" in snip, snip)
check("empty query returns nothing", search("   ")["total"] == 0)

# revisions -----------------------------------------------------------------------------------
hist = create(admin, title="기록 테스트", body="줄 0", tags=["기록"]).json()["id"]
bodies = {1: "줄 0"}
for i in range(1, 13):                                   # revisions 2..13: crosses the snapshot at 11
    body = "\n".join(f"줄 {j}" for j in range(i + 1))
    r = admin.put(f"{API}/api/entries/{hist}", json={"title": f"기록 테스트 {i % 3}", "body": body, "tags": ["기록"]})
    assert r.status_code == 204, r.text
    bodies[i + 1] = body
revs = admin.get(f"{API}/api/entries/{hist}/revisions").json()
check("history lists every revision, newest first", [r["revision"] for r in revs] == list(range(13, 0, -1)), [r["revision"] for r in revs])
check("latest revision is marked current", revs[0]["current"] and not revs[1]["current"])
ok = all(admin.get(f"{API}/api/entries/{hist}/revisions/{n}").json()["body"] == b for n, b in bodies.items())
check("every revision rebuilds exactly (deltas + snapshots)", ok)
check("old revision keeps its title", admin.get(f"{API}/api/entries/{hist}/revisions/2").json()["title"] == "기록 테스트 1")
r = admin.put(f"{API}/api/entries/{hist}", json={"title": "기록 테스트 0", "body": bodies[13], "tags": ["기록"]})
check("saving unchanged content adds no revision", len(admin.get(f"{API}/api/entries/{hist}/revisions").json()) == 13)
check("history is the author's only (other user)", alice.get(f"{API}/api/entries/{hist}/revisions").status_code == 404)
check("history is the author's only (anon)", anon.get(f"{API}/api/entries/{hist}/revisions").status_code == 401)
r = admin.post(f"{API}/api/entries/{hist}/revisions/3/restore")
check("restore makes an old revision current", r.status_code == 204 and anon.get(f"{API}/api/entries/{hist}").json()["entry"]["body"] == bodies[3], r.text)
check("restore is recorded as a new revision", admin.get(f"{API}/api/entries/{hist}/revisions").json()[0]["revision"] == 14)

cm = create(alice, parentId=pub, body="처음 댓글").json()["id"]
alice.put(f"{API}/api/entries/{cm}", json={"body": "고친 댓글"})
crevs = alice.get(f"{API}/api/entries/{cm}/revisions").json()
check("reply edits are tracked too", [x["revision"] for x in crevs] == [2, 1]
      and alice.get(f"{API}/api/entries/{cm}/revisions/1").json()["body"] == "처음 댓글")

pv = create(admin, title="보호 기록", visibility="protected", protection=prot_payload).json()["id"]
prot2 = dict(prot_payload, ciphertext=base64.b64encode(os.urandom(80)).decode())
admin.put(f"{API}/api/entries/{pv}", json={"title": "보호 기록", "visibility": "protected", "protection": prot2})
check("protected revisions keep each ciphertext",
      admin.get(f"{API}/api/entries/{pv}/revisions/1").json()["protection"]["ciphertext"] == prot_payload["ciphertext"]
      and admin.get(f"{API}/api/entries/{pv}/revisions/2").json()["protection"]["ciphertext"] == prot2["ciphertext"])

admin.delete(f"{API}/api/entries/{hist}")
check("deleting an entry removes its history", admin.get(f"{API}/api/entries/{hist}/revisions/1").status_code == 404)

# drafts --------------------------------------------------------------------------------------
d1 = admin.post(f"{API}/api/drafts", json={"target": "new", "title": "초안 1", "sealed": False, "data": {"body": "쓰는 중"}})
d2 = admin.post(f"{API}/api/drafts", json={"target": "new", "title": "초안 2", "sealed": False, "data": {"body": "또"}})
check("new drafts are separate", d1.status_code == 201 and d2.status_code == 201 and d1.json()["id"] != d2.json()["id"], d1.text)
r1d = admin.post(f"{API}/api/drafts", json={"target": f"reply:{pub}", "sealed": False, "data": {"body": "a"}}).json()["id"]
r2d = admin.post(f"{API}/api/drafts", json={"target": f"reply:{pub}", "sealed": False, "data": {"body": "b"}}).json()["id"]
check("one draft per reply/edit target (upsert)", r1d == r2d and admin.get(f"{API}/api/drafts/{r1d}").json()["data"] == {"body": "b"})
check("drafts can be found by target", [d["id"] for d in admin.get(f"{API}/api/drafts", params={"target": f"reply:{pub}"}).json()] == [r1d])
did = d1.json()["id"]
r = admin.put(f"{API}/api/drafts/{did}", json={"target": "new", "title": "초안 1 (봉인)", "sealed": True, "data": {"iterations": 600000, "ciphertext": "x"}})
got = admin.get(f"{API}/api/drafts/{did}").json()
check("draft update keeps opaque data and sealed flag", r.status_code == 200 and got["sealed"] and got["data"]["ciphertext"] == "x" and got["title"] == "초안 1 (봉인)")
check("drafts are private (other user)", alice.get(f"{API}/api/drafts/{did}").status_code == 404 and alice.get(f"{API}/api/drafts").json() == [])
check("drafts need login", anon.get(f"{API}/api/drafts").status_code == 401)
check("invalid draft target -> 400", admin.post(f"{API}/api/drafts", json={"target": "reply:x", "sealed": False, "data": {}}).status_code == 400)
check("draft data must be an object", admin.post(f"{API}/api/drafts", json={"target": "new", "sealed": False, "data": "text"}).status_code == 400)
check("oversized draft -> 413", admin.post(f"{API}/api/drafts", json={"target": "new", "sealed": False, "data": {"b": "가" * 400_000}}).status_code == 413)
check("delete draft", admin.delete(f"{API}/api/drafts/{did}").status_code == 204 and admin.get(f"{API}/api/drafts/{did}").status_code == 404)

# profiles ------------------------------------------------------------------------------------
avatar = admin.post(f"{API}/api/files", files={"file": ("me.png", png, "image/png")}).json()
r = admin.put(f"{API}/api/me/profile", json={"displayName": " 블로그 주인 ", "bio": "안녕하세요.\r\n둘째 줄", "avatarFileId": avatar["id"]})
check("profile update", r.status_code == 200 and r.json()["name"] == "블로그 주인" and r.json()["bio"] == "안녕하세요.\n둘째 줄", r.text)
pr = anon.get(f"{API}/api/users/owner").json()
check("public profile", pr["displayName"] == "블로그 주인" and pr["avatarUrl"] == avatar["url"])
check("profile picture is public", anon.get(f"{API}{avatar['url']}").status_code == 200)
au = anon.get(f"{API}/api/entries/{c_pub}").json()["entry"]["author"]
check("entries show display name and picture", au == {"username": "owner", "name": "블로그 주인", "avatarUrl": avatar["url"], "kind": "member", "provider": None}, au)
check("auth state carries the profile", admin.get(f"{API}/api/auth/state").json()["user"]["avatarUrl"] == avatar["url"])
check("picture must be an image", admin.put(f"{API}/api/me/profile", json={"avatarFileId": html["id"]}).status_code == 400)
alice_png = alice.post(f"{API}/api/files", files={"file": ("a.png", png, "image/png")}).json()
check("picture must be your own upload", admin.put(f"{API}/api/me/profile", json={"avatarFileId": alice_png["id"]}).status_code == 400)
check("bio length is limited", admin.put(f"{API}/api/me/profile", json={"bio": "가" * 501}).status_code == 400)
check("unknown user -> 404", anon.get(f"{API}/api/users/nobody_here").status_code == 404)
by_owner = anon.get(f"{API}/api/entries", params={"author": "OWNER", "pageSize": 50}).json()
check("posts by author (listed only, case-insensitive)", by_owner["total"] > 0 and all(e["author"]["username"] == "owner" for e in by_owner["items"])
      and all(e["visibility"] in ("public", "protected") for e in by_owner["items"]))
check("posts by unknown author: none", anon.get(f"{API}/api/entries", params={"author": "nobody_here"}).json()["total"] == 0)
r = alice.put(f"{API}/api/me/profile", json={"displayName": "앨리스"})
check("users without a picture", r.json()["avatarUrl"] is None and anon.get(f"{API}/api/users/alice").json()["name"] == "앨리스")

# commenters: members, SNS, guests ------------------------------------------------------------
opts = anon.get(f"{API}/api/auth/comment-options").json()
check("default: members on, guests off, no SNS", opts == {"members": True, "guests": False, "providers": [], "guestbook": True}, opts)
gh = {**H, "X-Forwarded-For": "192.168.10.20", "User-Agent": "SmokeGuest/1.0 (Test)", "Accept-Language": "ko-KR"}
guest_req = {"parentId": pub, "name": "손님", "email": "guest@example.com", "body": "비회원 댓글입니다"}
check("guest comments off by default", requests.post(f"{API}/api/entries/guest", json=guest_req, headers=gh).status_code == 403)
check("only admins change comment settings", alice.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": True}).status_code == 403)
check("only admins store OAuth credentials", alice.put(f"{API}/api/admin/settings/oauth/github", json={"clientId": "x", "clientSecret": "y"}).status_code == 403)
check("a new OAuth app needs a secret", admin.put(f"{API}/api/admin/settings/oauth/github", json={"clientId": "dummy-id"}).status_code == 400)
r = admin.put(f"{API}/api/admin/settings/oauth/github", json={"clientId": "dummy-id", "clientSecret": "dummy-secret"})
check("admin stores OAuth credentials; the secret is never echoed",
      r.status_code == 200 and "dummy-secret" not in r.text
      and next(p for p in r.json()["providers"] if p["key"] == "github")["clientId"] == "dummy-id", r.text)
cs = admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": True, "providers": ["github", "google"]}).json()
gh_setting = next(p for p in cs["providers"] if p["key"] == "github")
check("settings report configured providers", gh_setting["configured"] and gh_setting["enabled"]
      and not next(p for p in cs["providers"] if p["key"] == "google")["configured"], cs)
opts = anon.get(f"{API}/api/auth/comment-options").json()
check("only configured + enabled providers are offered", [p["key"] for p in opts["providers"]] == ["github"] and opts["guests"], opts)
r = requests.get(f"{API}/api/auth/external/github", params={"returnUrl": f"/e/{pub}"}, allow_redirects=False, headers=H)
loc = r.headers.get("Location", "")
check("SNS sign-in redirects to the provider with our callback",
      r.status_code == 302 and loc.startswith("https://github.com/login/oauth/authorize") and "signin-github" in requests.utils.unquote(loc), loc)
check("disabled or unconfigured provider -> 404", requests.get(f"{API}/api/auth/external/google", allow_redirects=False).status_code == 404)
r = admin.put(f"{API}/api/admin/settings/oauth/github", json={"clientId": "dummy-id-2", "clientSecret": ""})
loc = requests.get(f"{API}/api/auth/external/github", allow_redirects=False, headers=H).headers.get("Location", "")
check("an empty secret keeps the stored one; a new client id applies at once", r.status_code == 200 and "client_id=dummy-id-2" in loc, loc)

r = requests.post(f"{API}/api/entries/guest", json=guest_req, headers=gh)
check("guest comment created", r.status_code == 201, r.text)
gid = r.json()["id"]
ga = anon.get(f"{API}/api/entries/{gid}").json()["entry"]["author"]
check("guest shown as 이름(a.b.*.*)", ga["name"] == "손님(192.168.*.*)" and ga["kind"] == "guest" and ga["avatarUrl"] is None, ga)
check("guest email never published", "guest@example.com" not in anon.get(f"{API}/api/entries/{pub}").text)
check("guests have no profile page", anon.get(f"{API}/api/users/{ga['username']}").status_code == 404)
check("guests cannot start posts", requests.post(f"{API}/api/entries/guest", json={**guest_req, "parentId": None}, headers=gh).status_code == 400)
check("guest needs a valid email", requests.post(f"{API}/api/entries/guest", json={**guest_req, "email": "nope"}, headers=gh).status_code == 400)
check("guest cannot be private", requests.post(f"{API}/api/entries/guest", json={**guest_req, "visibility": "private"}, headers=gh).status_code == 400)
check("guest cannot log in", requests.post(f"{API}/api/auth/login", json={"username": ga["username"], "password": "x"}, headers={**H, "X-Forwarded-For": "198.51.100.77"}).status_code == 401)
codes = [requests.post(f"{API}/api/entries/guest", json=guest_req, headers=gh).status_code for _ in range(5)]
# 5 attempts per 10 minutes, rejected ones included: 1 while off + 1 created + 3 invalid above
check("guest comments are rate-limited per address", codes == [429] * 5, codes)

admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": False, "allowGuests": True, "providers": []})
check("members can be turned off", create(alice, parentId=pub, body="회원 댓글").status_code == 403)
check("admins always comment", create(admin, parentId=pub, body="관리자 댓글").status_code == 201)
admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": True, "providers": ["github"]})

# admin: access log & stats --------------------------------------------------------------------
browser = {**H, "User-Agent": "Mozilla/5.0 (Macintosh) Chrome/140 Safari/537.36", "X-Forwarded-For": "203.0.113.80"}
for ref in ["https://www.google.com/search?q=bytelog", "https://news.example/x", None]:
    r = requests.post(f"{API}/api/visits", json={"path": f"/e/{pub}", "referrer": ref}, headers=browser)
requests.post(f"{API}/api/visits", json={"path": "/"}, headers={**browser, "X-Forwarded-For": "203.0.113.81"})
requests.post(f"{API}/api/visits", json={"path": "/"}, headers={**H, "User-Agent": "Googlebot/2.1"})
check("visits are recorded", r.status_code == 204)
check("admin paths are not recorded", requests.post(f"{API}/api/visits", json={"path": "/admin"}, headers=browser).status_code == 204)
log = admin.get(f"{API}/api/admin/visits").json()
human = [v for v in log["items"] if not v["isBot"]]
check("access log keeps full IP, UA and entry", any(v["clientIp"] == "203.0.113.80" and "Chrome/140" in v["userAgent"]
      and v["entryTitle"] for v in human), log["items"][:2])
check("bots are marked", any(v["isBot"] for v in log["items"]))
check("no /admin rows", not any(v["path"].startswith("/admin") for v in log["items"]))
check("access log is admin-only", alice.get(f"{API}/api/admin/visits").status_code == 403 and anon.get(f"{API}/api/admin/visits").status_code == 401)
st = admin.get(f"{API}/api/admin/stats", params={"days": 7}).json()
check("stats: daily series and hours", len(st["daily"]) == 7 and len(st["hourly"]) == 24)
check("stats: views exclude bots, visitors are unique", st["todayViews"] == 4 and st["todayVisitors"] == 2 and st["botViews"] >= 1, st)
check("stats: top entries and referrers", st["topEntries"][0]["key"] == pub
      and {r["label"] for r in st["topReferrers"]} == {"www.google.com", "news.example"}, (st["topEntries"], st["topReferrers"]))

# admin: posts & comments ----------------------------------------------------------------------
posts = admin.get(f"{API}/api/admin/entries", params={"kind": "posts", "pageSize": 100}).json()
check("admin lists posts of every visibility", {"public", "unlisted", "private", "protected"} <= {e["visibility"] for e in posts["items"]})
comments = admin.get(f"{API}/api/admin/entries", params={"kind": "comments", "pageSize": 100}).json()["items"]
gc = next(c for c in comments if c["author"]["kind"] == "guest")
check("admin sees guest email and full IP", gc["email"] == "guest@example.com" and gc["clientIp"] == "192.168.10.20" and "SmokeGuest" in gc["userAgent"], gc)
shown = next(c for c in comments if c["id"] == rp)
check("a private comment on the admin's post is visible to the admin", not shown["hidden"] and "글쓴이만" in (shown["snippet"] or ""), shown)
check("admin search matches it", any(c["id"] == rp for c in admin.get(f"{API}/api/admin/entries", params={"kind": "comments", "q": "글쓴이만"}).json()["items"]))
victims = [c["id"] for c in comments if c["author"]["kind"] == "guest"]
check("bulk delete", admin.post(f"{API}/api/admin/entries/delete", json={"ids": victims}).json() == len(victims))
check("bulk-deleted comments are gone", all(anon.get(f"{API}/api/entries/{v}").json()["entry"]["deleted"] for v in victims))

# admin: tags ----------------------------------------------------------------------------------
tags = {t["name"]: t["uses"] for t in admin.get(f"{API}/api/admin/tags").json()}
check("admin lists tags with uses", tags.get("csharp", 0) >= 1, tags)
check("rename tag", admin.put(f"{API}/api/admin/tags/csharp", json={"name": "C Sharp"}).status_code == 204
      and "c-sharp" in anon.get(f"{API}/api/entries/{pub}").json()["entry"]["tags"])
create(admin, title="태그 병합용", body="x", tags=["dotnet", "기록"])
admin.put(f"{API}/api/admin/tags/c-sharp", json={"name": "dotnet"})
check("renaming onto an existing tag merges", "dotnet" in anon.get(f"{API}/api/entries/{pub}").json()["entry"]["tags"]
      and "c-sharp" not in {t["name"] for t in admin.get(f"{API}/api/admin/tags").json()})
check("delete tag", admin.delete(f"{API}/api/admin/tags/dotnet").status_code == 204
      and "dotnet" not in anon.get(f"{API}/api/entries/{pub}").json()["entry"]["tags"])

# site settings -------------------------------------------------------------------------------
site = anon.get(f"{API}/api/site").json()
check("public site settings", site["name"] == "bytelog" and site["postPolicy"] == "admins" and site["registrationOpen"] is True, site)
check("only admins read site settings", alice.get(f"{API}/api/admin/settings/site").status_code == 403)
cfg = admin.get(f"{API}/api/admin/settings/site").json()
r = admin.put(f"{API}/api/admin/settings/site", json={**cfg, "name": "", "siteUrl": "ftp://x", "postPolicy": "all", "visitRetentionDays": 0})
check("site settings are validated", r.status_code == 400 and set(r.json()["errors"]) == {"name", "siteUrl", "postPolicy", "visitRetentionDays"}, r.text)
r = admin.put(f"{API}/api/admin/settings/site", json={**cfg, "name": "스모크 블로그", "siteUrl": "https://blog.example.com/", "postPolicy": "members", "allowRegistration": False})
check("admin saves site settings", r.status_code == 200 and r.json()["siteUrl"] == "https://blog.example.com", r.text)
check("members may post when the policy says so", create(alice, title="회원 글", body="x").status_code == 201)
check("registration closes", anon.get(f"{API}/api/auth/state").json()["registrationOpen"] is False
      and requests.post(f"{API}/api/auth/register", json={"username": "latecomer", "password": "long enough pw"}, headers=H).status_code == 403)
admin.put(f"{API}/api/admin/settings/site", json=cfg)
check("site settings restored", anon.get(f"{API}/api/site").json() == site)

# sessions, password, two-step verification ----------------------------------------------------
def login(user, pw, ip):
    s = requests.Session(); s.headers.update({**H, "X-Forwarded-For": ip})
    return s, s.post(f"{API}/api/auth/login", json={"username": user, "password": pw})

def totp(secret_b32, at=None, step_offset=0):
    key = base64.b32decode(secret_b32 + "=" * (-len(secret_b32) % 8))
    step = int((at or time.time()) // 30) + step_offset
    h = hmac.new(key, struct.pack(">Q", step), hashlib.sha1).digest()
    o = h[-1] & 15
    return f"{(struct.unpack('>I', h[o:o + 4])[0] & 0x7fffffff) % 1000000:06d}"

carol, _ = session("carol", "carol-password-1")
carol2, r = login("carol", "carol-password-1", "198.51.100.31")
check("second device logs in", r.status_code == 200)
sess = carol.get(f"{API}/api/me/sessions").json()
check("sessions list both devices, one current", len(sess) == 2 and sum(x["current"] for x in sess) == 1, sess)
other = next(x for x in sess if not x["current"])
check("revoking a session signs that device out at once",
      carol.delete(f"{API}/api/me/sessions/{other['id']}").status_code == 204
      and carol2.get(f"{API}/api/me/profile").status_code == 401)
check("cannot revoke someone else's session", alice.delete(f"{API}/api/me/sessions/{sess[0]['id']}").status_code == 404)

carol3, _ = login("carol", "carol-password-1", "198.51.100.32")
r = carol.put(f"{API}/api/me/password", json={"currentPassword": "nope-nope", "newPassword": "carol-password-2"})
check("password change needs the current password", r.status_code == 400 and r.json()["errors"]["currentPassword"] == ["auth.wrong_password"], r.text)
r = carol.put(f"{API}/api/me/password", json={"currentPassword": "carol-password-1", "newPassword": "carol-password-1"})
check("new password must differ", r.status_code == 400 and r.json()["errors"]["newPassword"] == ["auth.password_same"], r.text)
r = carol.put(f"{API}/api/me/password", json={"currentPassword": "carol-password-1", "newPassword": "carol-password-2"})
check("password changes; other devices are signed out, this one stays",
      r.status_code == 204 and carol3.get(f"{API}/api/me/profile").status_code == 401 and carol.get(f"{API}/api/me/profile").status_code == 200, r.text)
check("old password no longer works", login("carol", "carol-password-1", "198.51.100.33")[1].status_code == 401)
check("new password works", login("carol", "carol-password-2", "198.51.100.33")[1].status_code == 200)

check("2FA setup needs the password", carol.post(f"{API}/api/me/2fa/setup", json={"password": "wrong"}).status_code == 400)
setup = carol.post(f"{API}/api/me/2fa/setup", json={"password": "carol-password-2"}).json()
check("2FA setup gives secret, otpauth URI and a QR image",
      setup["uri"].startswith("otpauth://totp/") and setup["qr"].startswith("data:image/png;base64,") and len(setup["secret"]) == 32, setup.get("uri"))
check("not on until a code is confirmed", carol.get(f"{API}/api/me/security").json()["twoFactor"]["enabled"] is False)
r = carol.post(f"{API}/api/me/2fa/enable", json={"code": "000000"})
check("wrong code does not enable 2FA", r.status_code == 400 and r.json()["errors"]["code"] == ["auth.2fa_invalid"], r.text)
r = carol.post(f"{API}/api/me/2fa/enable", json={"code": totp(setup["secret"])})
codes = r.json().get("recoveryCodes", [])
check("2FA on with ten recovery codes", r.status_code == 200 and len(codes) == 10, r.text)
check("security shows it", carol.get(f"{API}/api/me/security").json()["twoFactor"] == {"enabled": True, "recoveryCodesLeft": 10})

dev, r = login("carol", "carol-password-2", "198.51.100.34")
check("password alone is not enough", r.status_code == 200 and r.json().get("twoFactorRequired") is True and r.json().get("passkey") is False
      and dev.get(f"{API}/api/me/profile").status_code == 401, r.text)
r = dev.post(f"{API}/api/auth/login/2fa", json={"code": totp(setup["secret"], step_offset=-1)})
check("a code already used to enable cannot sign in again", r.status_code == 401 and r.json()["detail"] == "auth.2fa_invalid", r.text)
time.sleep(max(0, 30 - time.time() % 30) + 1)   # next time step
r = dev.post(f"{API}/api/auth/login/2fa", json={"code": totp(setup["secret"])})
check("authenticator code completes the sign-in", r.status_code == 200 and dev.get(f"{API}/api/me/profile").status_code == 200, r.text)
dev2, _ = login("carol", "carol-password-2", "198.51.100.35")
r = dev2.post(f"{API}/api/auth/login/2fa", json={"code": totp(setup["secret"])})
check("the same code does not work twice", r.status_code == 401, r.status_code)
r = dev2.post(f"{API}/api/auth/login/2fa", json={"code": codes[0].upper().replace("-", " ")})
check("a recovery code signs in (case and spacing don't matter)", r.status_code == 200, r.text)
dev3, _ = login("carol", "carol-password-2", "198.51.100.36")
check("a recovery code works once", dev3.post(f"{API}/api/auth/login/2fa", json={"code": codes[0]}).status_code == 401)
check("without a password step there is nothing to finish",
      requests.post(f"{API}/api/auth/login/2fa", json={"code": codes[1]}, headers={**H, "X-Forwarded-For": "198.51.100.37"}).json().get("detail") == "auth.2fa_expired")
check("recovery codes left", carol.get(f"{API}/api/me/security").json()["twoFactor"]["recoveryCodesLeft"] == 9)
r = carol.post(f"{API}/api/me/2fa/recovery-codes", json={"password": "carol-password-2"})
check("recovery codes can be replaced", r.status_code == 200 and len(set(r.json()["recoveryCodes"]) & set(codes)) == 0)
logins = carol.get(f"{API}/api/me/logins").json()
check("sign-in history records password, 2FA and failures",
      {"success", "two_factor_failed", "wrong_password"} <= {x["result"] for x in logins["items"]}
      and any(x["method"] == "2fa" for x in logins["items"]) and logins["items"][0]["ip"].startswith("198.51.100."), logins["items"][:3])
check("2FA off needs the password", carol.post(f"{API}/api/me/2fa/disable", json={"password": "x"}).status_code == 400
      and carol.post(f"{API}/api/me/2fa/disable", json={"password": "carol-password-2"}).status_code == 204
      and login("carol", "carol-password-2", "198.51.100.38")[1].json().get("username") == "carol")

# user admin --------------------------------------------------------------------------------------
check("only admins list users", alice.get(f"{API}/api/admin/users").status_code == 403)
ul = admin.get(f"{API}/api/admin/users", params={"q": "carol"}).json()
check("admin finds users", [u["username"] for u in ul["items"]] == ["carol"] and ul["items"][0]["kind"] == "local", ul)
check("admin sees sessions and sign-ins", len(admin.get(f"{API}/api/admin/users/carol").json()["logins"]) > 0)
check("guests are listed", admin.get(f"{API}/api/admin/users", params={"kind": "guest"}).json()["total"] >= 1)
check("cannot change your own role", admin.put(f"{API}/api/admin/users/owner/role", json={"admin": False}).status_code == 409)
check("cannot suspend yourself", admin.put(f"{API}/api/admin/users/owner/suspended", json={"suspended": True}).json().get("detail") == "admin.self")
check("making someone admin needs the admin's own password",
      admin.put(f"{API}/api/admin/users/carol/role", json={"admin": True}).status_code == 400
      and admin.put(f"{API}/api/admin/users/carol/role", json={"admin": True, "password": "wrong"}).status_code == 400
      and carol.get(f"{API}/api/admin/users").status_code == 403)
r = admin.put(f"{API}/api/admin/users/carol/role", json={"admin": True, "password": "correct horse battery"})
check("making someone admin applies without signing in again", r.status_code == 200 and r.json()["isAdmin"]
      and carol.get(f"{API}/api/admin/users").status_code == 200, r.text)
check("admins cannot be suspended", admin.put(f"{API}/api/admin/users/carol/suspended", json={"suspended": True}).json().get("detail") == "admin.suspend_admin")
admin.put(f"{API}/api/admin/users/carol/role", json={"admin": False})
check("removing admin applies at once", carol.get(f"{API}/api/admin/users").status_code == 403)
r = admin.put(f"{API}/api/admin/users/carol/suspended", json={"suspended": True})
check("suspending signs the user out everywhere", r.status_code == 200 and r.json()["suspended"]
      and carol.get(f"{API}/api/me/profile").status_code == 401)
r = login("carol", "carol-password-2", "198.51.100.39")[1]
check("a suspended user cannot log in", r.status_code == 403 and r.json()["detail"] == "auth.suspended", r.text)
admin.put(f"{API}/api/admin/users/carol/suspended", json={"suspended": False})
carol, r = login("carol", "carol-password-2", "198.51.100.40")
check("unsuspended user logs in", r.status_code == 200)
r = admin.put(f"{API}/api/admin/users/carol/password", json={"newPassword": "short", "password": "correct horse battery"})
check("admin password reset is validated", r.status_code == 400, r.status_code)
check("resetting a password needs the admin's own password, and is not for one's own account",
      admin.put(f"{API}/api/admin/users/carol/password", json={"newPassword": "reset-by-admin-1"}).status_code == 400
      and admin.put(f"{API}/api/admin/users/owner/password", json={"newPassword": "reset-by-admin-1", "password": "correct horse battery"}).json().get("detail") == "admin.self"
      and admin.delete(f"{API}/api/admin/users/owner/2fa").json().get("detail") == "admin.self")
r = admin.put(f"{API}/api/admin/users/carol/password", json={"newPassword": "reset-by-admin-1", "password": "correct horse battery"})
check("admin resets the password and signs the user out", r.status_code == 204 and carol.get(f"{API}/api/me/profile").status_code == 401)
carol, r = login("carol", "reset-by-admin-1", "198.51.100.41")
check("the reset password works", r.status_code == 200)
setup = carol.post(f"{API}/api/me/2fa/setup", json={"password": "reset-by-admin-1"}).json()
carol.post(f"{API}/api/me/2fa/enable", json={"code": totp(setup["secret"])})
check("admin turns a user's 2FA off", admin.delete(f"{API}/api/admin/users/carol/2fa").status_code == 204
      and login("carol", "reset-by-admin-1", "198.51.100.42")[1].json().get("username") == "carol")
check("admin signs all of a user's sessions out", admin.post(f"{API}/api/admin/users/carol/sessions/revoke").status_code == 204
      and carol.get(f"{API}/api/me/profile").status_code == 401)
check("unknown user -> 404", admin.get(f"{API}/api/admin/users/nobody_here").status_code == 404)

# mail: SMTP settings and email verification (Mailpit catches the mail) -------------------------
MAILPIT = os.environ.get("BYTELOG_MAILPIT", "http://localhost:8025")
def inbox(to, since):
    for _ in range(30):
        msgs = requests.get(f"{MAILPIT}/api/v1/search", params={"query": f"to:{to}"}).json().get("messages", [])
        msgs = [m for m in msgs if m["Created"] >= since]
        if msgs: return requests.get(f"{MAILPIT}/api/v1/message/{msgs[0]['ID']}").json()
        time.sleep(0.3)
    return None
def token_of(msg): return re.search(r"verify-email\?token=([A-Za-z0-9_-]+)", msg["Text"]).group(1)
stamp = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(time.time() - 2))
tag = os.urandom(3).hex()

check("mail settings start empty", admin.get(f"{API}/api/admin/settings/mail").json()["configured"] is False)
# Strangers are turned away before they count against the admin's allowance (same address here).
codes = [requests.post(f"{API}/api/admin/settings/mail/test", json={"to": "a@example.com"}, headers=H).status_code for _ in range(12)]
check("admin-only endpoints: strangers get 401, never 429", set(codes) == {401}, codes)
check("test mail needs settings", admin.post(f"{API}/api/admin/settings/mail/test", json={"to": "a@example.com"}).json().get("detail") == "mail.not_configured")
r = admin.put(f"{API}/api/admin/settings/mail", json={"host": "bad host", "port": 0, "security": "x", "fromAddress": "nope"})
check("mail settings are validated", r.status_code == 400 and {"host", "port", "security", "fromAddress"} <= set(r.json()["errors"]), r.text)
r = admin.put(f"{API}/api/admin/settings/mail", json={"host": "localhost", "port": 1025, "security": "none", "username": "smtp-user",
                                                      "password": "smtp-secret", "fromAddress": "blog@example.com", "fromName": "스모크 블로그"})
check("admin saves SMTP settings; the password is never echoed", r.status_code == 200 and r.json()["passwordSet"] and "smtp-secret" not in r.text, r.text)
admin.put(f"{API}/api/admin/settings/mail", json={"host": "localhost", "port": 1025, "security": "none", "fromAddress": "blog@example.com", "fromName": "스모크 블로그"})
r = admin.post(f"{API}/api/admin/settings/mail/test", json={"to": f"test-{tag}@example.com"}, headers={"Accept-Language": "en"})
msg = inbox(f"test-{tag}@example.com", stamp)
check("test mail arrives, in the admin's language", r.status_code == 204 and msg is not None and msg["Subject"].endswith("Test mail"), r.text)

cfg = admin.get(f"{API}/api/admin/settings/site").json()
admin.put(f"{API}/api/admin/settings/site", json={**cfg, "requireEmailVerification": True})
r = requests.post(f"{API}/api/auth/register", json={"username": f"dave{tag}", "password": "dave-password-1"}, headers={**H, "X-Forwarded-For": "198.51.100.60"})
check("with verification required, sign-up needs an email", r.status_code == 400 and r.json()["errors"]["email"] == ["email.required"], r.text)
dave = requests.Session(); dave.headers.update({**H, "X-Forwarded-For": "198.51.100.61", "Accept-Language": "ja"})
r = dave.post(f"{API}/api/auth/register", json={"username": f"dave{tag}", "password": "dave-password-1", "email": f"dave-{tag}@example.com"})
check("sign-up with an email; must confirm before writing", r.status_code == 200 and r.json()["mustVerifyEmail"] is True, r.text)
check("unconfirmed member cannot comment", create(dave, parentId=pub, body="x").json().get("detail") == "email.unverified")
msg = inbox(f"dave-{tag}@example.com", stamp)
check("verification mail arrives in the reader's language", msg is not None and "メールアドレスの確認" in msg["Subject"], msg and msg["Subject"])
tok = token_of(msg)
check("a bad link fails", anon.post(f"{API}/api/auth/verify-email", json={"token": "x" * 43}, headers=H).json().get("detail") == "email.token_invalid")
r = anon.post(f"{API}/api/auth/verify-email", json={"token": tok}, headers=H)
check("the link confirms the address", r.status_code == 200 and r.json()["email"] == f"dave-{tag}@example.com", r.text)
check("a link works once", anon.post(f"{API}/api/auth/verify-email", json={"token": tok}, headers=H).status_code == 400)
check("confirmed member can comment", create(dave, parentId=pub, body="인증 후 댓글").status_code == 201
      and dave.get(f"{API}/api/auth/state").json()["user"]["mustVerifyEmail"] is False)
r = dave.put(f"{API}/api/me/email", json={"email": f"dave2-{tag}@example.com", "password": "wrong"})
check("changing the email needs the password", r.status_code == 400 and r.json()["errors"]["password"] == ["auth.wrong_password"])
r = dave.put(f"{API}/api/me/email", json={"email": f"dave2-{tag}@example.com", "password": "dave-password-1"})
st = dave.get(f"{API}/api/me/email").json()
check("a new address waits; the confirmed one stays", r.status_code == 200 and st == {"email": f"dave-{tag}@example.com", "verified": True, "pending": f"dave2-{tag}@example.com"}, st)
check("resending right away is refused", dave.post(f"{API}/api/me/email/resend").json().get("detail", "").startswith("email.too_soon"))
msg2 = inbox(f"dave2-{tag}@example.com", stamp)
check("the new address gets its own link and switches when confirmed",
      msg2 is not None and anon.post(f"{API}/api/auth/verify-email", json={"token": token_of(msg2)}, headers=H).status_code == 200
      and dave.get(f"{API}/api/me/email").json()["email"] == f"dave2-{tag}@example.com")
erin = requests.Session(); erin.headers.update({**H, "X-Forwarded-For": "198.51.100.62"})
r = erin.post(f"{API}/api/auth/register", json={"username": f"erin{tag}", "password": "erin-password-1", "email": f"dave2-{tag}@example.com"})
check("signing up with an address someone else confirmed is refused", r.status_code == 400 and r.json()["errors"]["email"] == ["email.taken"], r.text)
r = admin.get(f"{API}/api/admin/users", params={"q": f"dave{tag}"}).json()["items"][0]
check("admin sees the confirmation state", r["emailVerified"] is True and r["pendingEmail"] is None, r)
admin.put(f"{API}/api/admin/settings/site", json=cfg)

# automatic translation: LLM settings, posts' languages, translation rows ----------------------
# The LLM stays switched off here: no real API call is made, so translations wait as "pending".
LLM = f"{API}/api/admin/settings/llm"
PROVIDERS = ["anthropic", "openai", "gemini", "deepseek", "glm", "openai_compatible", "agent"]
r = admin.get(LLM).json()
AGENTS = {a["id"]: a for a in r.get("agents", [])}
check("LLM settings start off: Anthropic with the default model, no keys",
      {k: v for k, v in r.items() if k != "agents"} == {
          "enabled": False, "provider": "anthropic", "model": "claude-opus-5-5", "baseUrl": None, "region": "global",
          "providers": {p: {"apiKeySet": False, "model": "claude-opus-5-5" if p == "anthropic" else None} for p in PROVIDERS},
          "agent": None, "configured": False}, r)
check("the configured server agents are listed with whether each is installed",
      AGENTS.get("claude-code", {}).get("kind") == "claude" and "codex" not in AGENTS
      and all(isinstance(a["available"], bool) and set(a) == {"id", "kind", "available"} for a in AGENTS.values()), r.get("agents"))
check("LLM settings are for admins", alice.get(LLM).status_code == 403 and anon.get(LLM).status_code == 401
      and alice.post(f"{LLM}/models", json={"provider": "openai"}).status_code == 403)
def llm_error(body, field):
    r = admin.put(LLM, json=body)
    return r.status_code == 400 and r.json()["errors"].get(field)
check("an unknown provider is refused", llm_error({"enabled": False, "provider": "mistral", "model": "x"}, "provider") == ["llm.provider"])
check("a model id with spaces is refused", llm_error({"enabled": False, "provider": "openai", "model": "gpt 5"}, "model") == ["llm.model"])
check("a model id over 200 characters is refused", llm_error({"enabled": False, "provider": "openai", "model": "m" * 201}, "model") == ["llm.model"])
check("other providers need a model", llm_error({"enabled": False, "provider": "deepseek", "model": ""}, "model") == ["llm.model"])
for bad in ["ftp://example.com/v1", "localhost:11434", "https://user:pw@example.com/v1", "https://example.com/v1?k=1", ""]:
    check(f"a bad base URL is refused: {bad!r}",
          llm_error({"enabled": False, "provider": "openai_compatible", "model": "m", "baseUrl": bad}, "baseUrl") == ["llm.base_url"])
check("an unknown GLM region is refused", llm_error({"enabled": False, "provider": "glm", "model": "glm-4.6", "region": "eu"}, "region") == ["llm.region"])
check("a key with spaces is refused", llm_error({"enabled": False, "provider": "openai", "model": "gpt-5", "apiKey": "sk two"}, "apiKey") == ["llm.api_key"])
check("the test call needs a key", admin.post(f"{LLM}/test").json().get("detail") == "llm.not_configured")

# Each provider's key is kept on its own: switching providers loses none, and none is ever echoed.
SECRETS = {p: f"{p}-smoke-secret-{int(time.time())}" for p in PROVIDERS if p not in ("openai_compatible", "agent")}
MODELS = {"anthropic": "claude-sonnet-5-5", "openai": "gpt-5", "gemini": "gemini-2.5-pro", "deepseek": "deepseek-chat", "glm": "glm-4.6"}
for p, secret in SECRETS.items():
    body = {"enabled": False, "provider": p, "model": MODELS[p], "apiKey": secret}
    if p == "glm": body["region"] = "china"
    r = admin.put(LLM, json=body)
    j = r.json() if r.ok else {}
    check(f"{p}: settings saved, the key never echoed", r.status_code == 200 and j["provider"] == p and j["model"] == MODELS[p]
          and j["providers"][p]["apiKeySet"] is True and secret not in r.text, r.text)
r = admin.get(LLM)
j = r.json()
check("switching providers keeps every provider's key",
      all(j["providers"][p]["apiKeySet"] for p in SECRETS) and j["providers"]["openai_compatible"]["apiKeySet"] is False, j)
check("each provider remembers its model", all(j["providers"][p]["model"] == MODELS[p] for p in SECRETS), j)
check("GLM's region saved", j["region"] == "china", j)
check("no key in the settings", not any(secret in r.text for secret in SECRETS.values()))
r = admin.put(LLM, json={"enabled": False, "provider": "anthropic", "model": ""})
check("Anthropic without a model gets the default; leaving the key out keeps it",
      r.json()["model"] == "claude-opus-5-5" and r.json()["providers"]["anthropic"]["apiKeySet"] is True, r.text)
r = admin.put(LLM, json={"enabled": False, "model": "claude-opus-5-5"})
check("a body without a provider keeps the stored one", r.status_code == 200 and r.json()["provider"] == "anthropic", r.text)

# Model lists
M = f"{LLM}/models"
check("models: the provider is required", admin.post(M, json={}).json().get("errors", {}).get("provider") == ["llm.provider"])
r = admin.put(LLM, json={"enabled": False, "provider": "gemini", "model": "gemini-2.5-pro", "apiKey": ""})
check("an empty key removes only that provider's", r.json()["providers"]["gemini"]["apiKeySet"] is False
      and r.json()["providers"]["openai"]["apiKeySet"] is True, r.text)
r = admin.post(M, json={"provider": "gemini"})
check("models: a provider without a key", r.status_code == 409 and r.json().get("detail") == "llm.not_configured", r.text)
# A made-up key sent to a real provider: refused (or unreachable from here), never repeated back.
r = admin.post(M, json={"provider": "deepseek"})
check("models with a bad stored key -> llm.auth or llm.models_unavailable, no key in the answer",
      r.status_code == 502 and r.json().get("detail") in ("llm.auth", "llm.models_unavailable") and SECRETS["deepseek"] not in r.text, r.text)
r = admin.post(M, json={"provider": "openai", "apiKey": "sk-made-up-for-smoke"})
check("models with a bad given key -> llm.auth or llm.models_unavailable, no key in the answer",
      r.status_code == 502 and r.json().get("detail") in ("llm.auth", "llm.models_unavailable") and "sk-made-up" not in r.text, r.text)

# A local stand-in for an OpenAI-compatible server: no json_schema (so the API falls back to json_object),
# a model list for the right key, and an error that quotes the key back for a wrong one.
import json as _json, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
STANDIN_KEY = "local-standin-key"
seen = []
prompts = []
class StandIn(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def answer(self, status, body):
        data = _json.dumps(body).encode()
        self.send_response(status); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def do_GET(self):
        seen.append(("GET", self.path, self.headers.get("Authorization"), None))
        if not self.path.endswith("/models"): return self.answer(404, {"error": "no"})
        if self.headers.get("Authorization") != f"Bearer {STANDIN_KEY}":
            return self.answer(401, {"error": {"message": f"bad key: {self.headers.get('Authorization')}"}})
        self.answer(200, {"object": "list", "data": [{"id": "stand-in-model"}, {"id": "stand-in-small"}]})
    def do_POST(self):
        body = _json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        fmt = (body.get("response_format") or {}).get("type")
        seen.append(("POST", self.path, self.headers.get("Authorization"), fmt))
        if fmt == "json_schema": return self.answer(400, {"error": {"message": "json_schema is not supported"}})
        user = body["messages"][-1]["content"]
        prompts.append(user)
        title = None if '"title":null' in user else "Translated title"
        reply = "Translated body"
        src = _json.loads(user[user.index("{"):])["body"]
        if src.startswith('<seg id="'):
            # A language pack's texts: each segment answered with its code tags kept, but the second
            # with its tags dropped (a placeholder lost) and the third with markup added.
            def seg(m):
                n, text = int(m.group(1)), m.group(2)
                if n == 2: text = re.sub(r'<code id="\d+"/>', "", text)
                if n == 3: text = "<b>" + text + "</b>"
                return f'<seg id="{n}">FR {text}</seg>'
            reply = re.sub(r'<seg id="(\d+)">(.*?)</seg>', seg, src, flags=re.S)
        self.answer(200, {"choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant",
                    "content": _json.dumps({"title": title, "body": reply})}}]})
standin = ThreadingHTTPServer(("127.0.0.1", 0), StandIn)
threading.Thread(target=standin.serve_forever, daemon=True).start()
SURL = f"http://127.0.0.1:{standin.server_address[1]}/v1"

r = admin.post(M, json={"provider": "openai_compatible", "baseUrl": SURL, "apiKey": "wrong-standin-key"})
check("models: a self-hosted server that refuses the key -> llm.auth, without its words",
      r.status_code == 502 and r.json().get("detail") == "llm.auth" and "wrong-standin-key" not in r.text and "bad key" not in r.text, r.text)
r = admin.put(LLM, json={"enabled": False, "provider": "openai_compatible", "model": "stand-in-model", "baseUrl": SURL + "/", "apiKey": STANDIN_KEY})
j = r.json()
check("openai_compatible saved with its address (no trailing slash) and key",
      r.status_code == 200 and j["baseUrl"] == SURL and j["providers"]["openai_compatible"]["apiKeySet"] is True and STANDIN_KEY not in r.text, r.text)
r = admin.post(M, json={"provider": "openai_compatible", "baseUrl": SURL})
check("models with the stored key", r.status_code == 200 and r.json() == {"models": [{"id": "stand-in-model", "name": None}, {"id": "stand-in-small", "name": None}]}, r.text)
seen.clear()
r = admin.post(M, json={"provider": "openai_compatible", "baseUrl": SURL + "/elsewhere"})
check("a stored self-hosted key is not sent to another address",
      r.json().get("detail") == "llm.auth" and seen and all(a is None for (_, _, a, _) in seen), (r.text, seen))
seen.clear()
r = admin.post(f"{LLM}/test")
check("test with a self-hosted server: json_schema refused, json_object works", r.status_code == 204
      and [f for (m, _, _, f) in seen if m == "POST"] == ["json_schema", "json_object"]
      and all(a == f"Bearer {STANDIN_KEY}" for (_, _, a, _) in seen), (r.status_code, r.text, seen))
seen.clear()
check("the working format is remembered", admin.post(f"{LLM}/test").status_code == 204
      and [f for (m, _, _, f) in seen if m == "POST"] == ["json_object"], seen)

r = admin.put(LLM, json={"enabled": True, "provider": "openai_compatible", "model": "stand-in-model", "baseUrl": SURL})
check("switched on with a self-hosted server", r.json()["configured"] is True, r.text)
r = create(admin, title="자동 번역될 글", body="본문", lang="ko", translateTo=["en"])
auto_post = r.json()["id"]
for _ in range(40):
    tr = admin.get(f"{API}/api/entries/{auto_post}").json()["entry"]["translations"]
    if tr and tr[0]["status"] != "pending": break
    time.sleep(0.5)
check("the worker translates with the chosen provider",
      tr and tr[0]["status"] == "done" and tr[0]["title"] == "Translated title" and tr[0]["body"] == "Translated body", tr)
check("readers get the finished translation", [t["lang"] for t in anon.get(f"{API}/api/entries/{auto_post}").json()["entry"]["translations"]] == ["en"])
admin.delete(f"{API}/api/entries/{auto_post}")

# ---- language packs ----------------------------------------------------------------------------
LP = f"{API}/api/admin/langpacks"
r = anon.get(f"{API}/api/langpacks")
check("langpacks: the built-in packs are listed, Korean first", r.status_code == 200
      and [p["code"] for p in r.json()["packs"]] == ["ko", "en", "ja"] and r.json()["default"] == "ko", r.text)
check("langpacks: admin list is for admins", anon.get(LP).status_code == 401 and alice.get(LP).status_code == 403)
check("langpacks: members can't create", alice.post(LP, json={"code": "fr", "name": "Français", "base": "en"}).status_code == 403)
def lp_err(body, field="code"):
    r = admin.post(LP, json=body)
    return (r.json().get("errors") or {}).get(field) if r.status_code == 400 else r.status_code
check("langpacks: codes are checked", lp_err({"code": "xx", "name": "X", "base": "en"}) == ["langpack.code_invalid"]
      and lp_err({"code": "en-x-private", "name": "X", "base": "en"}) == ["langpack.code_invalid"]
      and lp_err({"code": "und", "name": "X", "base": "en"}) == ["langpack.code_reserved"]
      and lp_err({"code": "me", "name": "X", "base": "en"}) == ["langpack.code_reserved"]
      and lp_err({"code": "KO", "name": "X", "base": "en"}) == ["langpack.code_taken"])
check("langpacks: name and base are checked", lp_err({"code": "de", "name": "<b>x</b>", "base": "en"}, "name") == ["langpack.name"]
      and lp_err({"code": "de", "name": "Deutsch", "base": "fr"}, "base") == ["langpack.base"])
r = admin.post(LP, json={"code": "FR", "name": "Français", "base": "en", "enabled": False})
check("langpacks: created with its code made canonical", r.status_code == 201 and r.json()["code"] == "fr" and r.json()["dir"] == "ltr"
      and r.json()["filled"] == 0 and r.json()["total"] > 1000, r.text)
check("langpacks: a duplicate is refused", lp_err({"code": "fr", "name": "Français", "base": "en"}) == ["langpack.code_taken"])
check("langpacks: off, so not public", anon.get(f"{API}/api/langpacks/fr").status_code == 404
      and "fr" not in [p["code"] for p in anon.get(f"{API}/api/langpacks").json()["packs"]])
r = admin.put(f"{LP}/fr", json={"messages": {"common": {"save": "Enregistrer", "nope": "?"}, "nav": {"login": "<i>Connexion</i>"},
                                             "errors": {"entry.title_too_long": "Trop long"}, "admin": {"count": 3}}})
issues = {(".".join(i["key"]), i["code"]) for i in r.json().get("issues", [])}
check("langpacks: unknown keys, markup, placeholders and non-text values refuse the save",
      r.status_code == 400 and issues == {("common.nope", "unknown"), ("nav.login", "markup"), ("errors.entry.title_too_long", "placeholders"),
                                          ("admin.count", "type")}, r.text)
r = admin.put(f"{LP}/fr", json={"enabled": True, "messages": {"common": {"save": " Enregistrer\u202e ", "cancel": ""},
              "nav": {"login": "Connexion"}, "errors": {"entry.title_too_long": "Le titre doit faire au plus {0} caractères."}}})
check("langpacks: saved and switched on", r.status_code == 200 and r.json()["enabled"] is True and r.json()["filled"] == 3, r.text)
r = anon.get(f"{API}/api/langpacks/fr")
j = r.json()
check("langpacks: on, its texts are public, cleaned, with the packs it falls back to",
      r.status_code == 200 and j["messages"]["common"] == {"save": "Enregistrer"} and [f["code"] for f in j["fallbacks"]] == ["en", "ko"], r.text)
check("langpacks: on, listed", "fr" in [p["code"] for p in anon.get(f"{API}/api/langpacks").json()["packs"]])
r = admin.put(f"{LP}/fr", data=b'{"messages":{"common":{"save":"' + b"x" * (1100 * 1024) + b'"}}}', headers={"Content-Type": "application/json"})
check("langpacks: a body over the size limit is refused", r.status_code == 413, r.status_code)
r = admin.put(f"{LP}/fr", json={"messages": {"common": {"save": "x" * 2001}}})
check("langpacks: a text over 2,000 characters is refused", r.status_code == 400 and r.json()["issues"][0]["code"] == "too_long", r.text[:300])

r = admin.get(f"{LP}/fr/export")
check("langpacks: export is a file", r.status_code == 200 and "bytelog-langpack-fr.json" in r.headers.get("Content-Disposition", "")
      and r.json()["format"] == "bytelog-langpack" and r.json()["messages"]["nav"]["login"] == "Connexion", r.text[:300])
f = r.json()
f["messages"]["common"]["close"] = "Fermer"; f["messages"]["common"]["bogus"] = "?"; f["messages"]["nav"]["login"] = "Connexion {x}"
del f["messages"]["errors"]
r = admin.post(f"{LP}/fr/import", json={"content": _json.dumps(f), "apply": False})
j = r.json()
check("langpacks: an import is checked first", r.status_code == 200 and (j["added"], j["changed"], j["removed"], j["unchanged"]) == (1, 0, 1, 1)
      and {(".".join(i["key"]), i["code"]) for i in j["issues"]} == {("common.bogus", "unknown"), ("nav.login", "placeholders")}
      and j["fileCode"] == "fr" and j["applied"] is False, r.text)
check("langpacks: ...and changes nothing", anon.get(f"{API}/api/langpacks/fr").json()["messages"]["common"] == {"save": "Enregistrer"})
r = admin.post(f"{LP}/fr/import", json={"content": _json.dumps(f), "apply": True})
m = anon.get(f"{API}/api/langpacks/fr").json()["messages"]
check("langpacks: applied, wrong texts keep the pack's own", r.status_code == 200 and m["common"]["close"] == "Fermer"
      and m["nav"]["login"] == "Connexion" and "errors" not in m and "bogus" not in m["common"], m)
for bad in ["{nope", "[]", _json.dumps({"format": "other", "messages": {}}), "x" * (1024 * 1024 + 1)]:
    r = admin.post(f"{LP}/fr/import", json={"content": bad, "apply": False})
    check(f"langpacks: not a pack file ({bad[:12]}...) is refused", r.status_code in (400, 413), r.status_code)

r = admin.put(f"{LP}/ko", json={"messages": {"nav": {"login": "들어가기"}}})
check("langpacks: a built-in text can be changed", r.status_code == 200 and anon.get(f"{API}/api/langpacks/ko").json()["messages"] == {"nav": {"login": "들어가기"}}, r.text)
check("langpacks: ...and shows through a pack that falls back to it", anon.get(f"{API}/api/langpacks/en").json()["fallbacks"][0]["messages"] == {"nav": {"login": "들어가기"}})
r = admin.put(f"{LP}/ko", json={"messages": {}})
check("langpacks: reverted, nothing stored", r.status_code == 200 and anon.get(f"{API}/api/langpacks/ko").json()["messages"] == {}, r.text)
check("langpacks: a built-in pack keeps its name", admin.put(f"{LP}/ko", json={"name": "Korean"}).json()["name"] == "한국어")
check("langpacks: built-in packs can't be deleted", admin.delete(f"{LP}/ko").status_code == 409)
check("langpacks: two built-in packs can be off", admin.put(f"{LP}/ko", json={"enabled": False}).status_code == 200
      and admin.put(f"{LP}/en", json={"enabled": False}).status_code == 200)
r = admin.put(f"{LP}/ja", json={"enabled": False})
check("langpacks: the last built-in pack switched on stays on", r.status_code == 409 and r.json()["detail"] == "langpack.last_builtin", r.text)
check("langpacks: the default is the first built-in pack on", anon.get(f"{API}/api/langpacks").json()["default"] == "ja")
admin.put(f"{LP}/ko", json={"enabled": True}); admin.put(f"{LP}/en", json={"enabled": True})
check("langpacks: back on", [p["code"] for p in anon.get(f"{API}/api/langpacks").json()["packs"]] == ["ko", "en", "ja", "fr"])
r = admin.post(LP, json={"code": "ar", "name": "العربية", "base": "en", "enabled": True})
check("langpacks: Arabic is right to left", r.status_code == 201 and r.json()["dir"] == "rtl"
      and next(p for p in anon.get(f"{API}/api/langpacks").json()["packs"] if p["code"] == "ar")["dir"] == "rtl", r.text)

# Missing texts from the LLM (the stand-in): placeholders kept, the rest dropped; nothing saved.
keys = [["errors", "entry.title_too_long"], ["errors", "entry.body_too_long"], ["common", "delete"], ["common", "edit"]]
prompts.clear()
r = admin.post(f"{LP}/fr/fill", json={"keys": keys})
j = r.json()
sug = {".".join(x["key"]): x["value"] for x in j.get("suggestions", [])}
rej = {(".".join(x["key"]), x["code"]) for x in j.get("rejected", [])}
check("langpacks fill: suggestions keep their placeholders", r.status_code == 200 and sug.get("errors.entry.title_too_long", "").startswith("FR ")
      and "{0}" in sug["errors.entry.title_too_long"] and "common.edit" in sug, r.text)
check("langpacks fill: a lost placeholder or markup is not suggested",
      rej == {("errors.entry.body_too_long", "placeholders"), ("common.delete", "markup")}, r.text)
check("langpacks fill: the prompt names the languages in English", prompts and "from English (en) into French (fr)" in prompts[0], prompts[:1])
check("langpacks fill: nothing saved", "delete" not in anon.get(f"{API}/api/langpacks/fr").json()["messages"]["common"])
check("langpacks fill: unknown keys and built-in packs refused", admin.post(f"{LP}/fr/fill", json={"keys": [["common", "nope"]]}).status_code == 400
      and admin.post(f"{LP}/ko/fill", json={"keys": [["common", "save"]]}).status_code == 400)

# Posts in, and translated into, a pack's language.
prompts.clear()
r = create(admin, title="팩 언어로 번역될 글", body="본문", lang="ko", translateTo=["fr", "ar", "en"])
pack_post = r.json()["id"] if r.status_code == 201 else None
check("translation: a pack's language is a target", r.status_code == 201, r.text)
tr = []
for _ in range(60):
    tr = admin.get(f"{API}/api/entries/{pack_post}").json()["entry"]["translations"] if pack_post else []
    if tr and all(t["status"] != "pending" for t in tr): break
    time.sleep(0.5)
check("translation: translated into the packs' languages", sorted((t["lang"], t["status"]) for t in tr) == [("ar", "done"), ("en", "done"), ("fr", "done")], tr)
check("translation: the prompt names a pack's language in English", any("into French (fr)" in p for p in prompts) and any("into Arabic (ar)" in p for p in prompts), prompts)
r = create(admin, title="Écrit en français", body="Texte", lang="fr", translateTo=["ko"])
check("translation: a post written in a pack's language", r.status_code == 201, r.text)
fr_post = r.json().get("id")
check("translation: list in a pack's language", anon.get(f"{API}/api/entries?lang=fr").status_code == 200)
check("translation: a language that isn't on is refused", (create(admin, title="x", body="y", lang="de").json().get("errors") or {}).get("lang") == ["translate.lang"]
      and (create(admin, title="x", body="y", lang="ko", translateTo=["de"]).json().get("errors") or {}).get("translateTo") == ["translate.lang"])
for e in (pack_post, fr_post):
    if e: admin.delete(f"{API}/api/entries/{e}")
check("langpacks: removed", admin.delete(f"{LP}/fr").status_code == 204 and admin.delete(f"{LP}/ar").status_code == 204
      and [p["code"] for p in anon.get(f"{API}/api/langpacks").json()["packs"]] == ["ko", "en", "ja"])

r = admin.put(LLM, json={"enabled": False, "provider": "openai_compatible", "model": "stand-in-model", "baseUrl": SURL + "/moved"})
check("a new address drops the self-hosted key; the others stay",
      r.json()["providers"]["openai_compatible"]["apiKeySet"] is False and r.json()["providers"]["openai"]["apiKeySet"] is True, r.text)
standin.shutdown()
r = admin.post(LP, json={"code": "de", "name": "Deutsch", "base": "en"})
check("langpacks fill: not offered without a working LLM", admin.post(f"{LP}/de/fill", json={"keys": [["common", "save"]]}).status_code == 409
      and admin.get(LP).json()["llm"] is False)
admin.delete(f"{LP}/de")

# Server agents: only ids from the server's configuration; never switched on here with a real CLI.
check("an agent that isn't configured is refused",
      llm_error({"enabled": False, "provider": "agent", "agent": "/bin/sh"}, "agent") == ["llm.agent"]
      and llm_error({"enabled": False, "provider": "agent", "agent": "nope"}, "agent") == ["llm.agent"])
check("an agent takes no API key", llm_error({"enabled": False, "provider": "agent", "agent": "claude-code", "apiKey": "x"}, "apiKey") == ["llm.api_key"])
check("an agent's model id is still checked", llm_error({"enabled": False, "provider": "agent", "agent": "claude-code", "model": "a b"}, "model") == ["llm.model"])
r = admin.put(LLM, json={"enabled": False, "provider": "agent", "agent": "claude-code", "model": ""})
j = r.json()
check("an agent is saved by id, its model optional", r.status_code == 200 and j["provider"] == "agent" and j["agent"] == "claude-code"
      and j["model"] == "" and j["configured"] is False and j["providers"]["openai"]["apiKeySet"] is True, r.text)
r = admin.post(M, json={"provider": "agent"})
check("agents have no model list", r.status_code == 502 and r.json().get("detail") == "llm.models_unavailable", r.text)
if "smoke-missing" in AGENTS:
    admin.put(LLM, json={"enabled": False, "provider": "agent", "agent": "smoke-missing"})
    r = admin.post(f"{LLM}/test")
    check("an agent that isn't installed: test -> 409 llm.agent_unavailable",
          AGENTS["smoke-missing"]["available"] is False and r.status_code == 409 and r.json().get("detail") == "llm.agent_unavailable", r.text)
if AGENTS.get("smoke-fake", {}).get("available"):
    # A fake Claude Code (a script given in the server's configuration for this run) that answers with a canned translation.
    r = admin.put(LLM, json={"enabled": False, "provider": "agent", "agent": "smoke-fake", "model": "fake-model"})
    check("test with a (fake) server agent", r.ok and admin.post(f"{LLM}/test").status_code == 204, r.text)
    # Alice writes a post while she is an admin, then stops being one: an agent won't translate it.
    check("alice made admin", admin.put(f"{API}/api/admin/users/alice/role", json={"admin": True}).status_code in (200, 204))
    r = create(alice, title="앨리스의 글", body="본문", lang="ko", translateTo=["en"])
    check("alice posts while an admin", r.status_code == 201, r.text)
    alice_post = r.json().get("id")
    check("alice is a user again", admin.put(f"{API}/api/admin/users/alice/role", json={"admin": False}).status_code in (200, 204))
    own_post = create(admin, title="관리자의 글", body="본문", lang="ko", translateTo=["en"]).json()["id"]
    r = admin.put(LLM, json={"enabled": True, "provider": "agent", "agent": "smoke-fake", "model": "fake-model"})
    check("switched on with a server agent", r.json()["configured"] is True, r.text)
    def settled(pid):
        for _ in range(60):
            tr = admin.get(f"{API}/api/entries/{pid}").json()["entry"]["translations"]
            if tr and tr[0]["status"] != "pending": return tr
            time.sleep(0.5)
        return tr
    tr = settled(own_post)
    check("a server agent translates an admin's post", tr and tr[0]["status"] == "done" and tr[0]["title"] == "Agent title", tr)
    tr = settled(alice_post)
    check("a server agent won't translate a post by a non-admin", tr and tr[0]["status"] == "failed" and tr[0]["error"] == "translate.untrusted", tr)
    admin.put(LLM, json={"enabled": False, "provider": "agent", "agent": "smoke-fake"})
    admin.delete(f"{API}/api/entries/{own_post}")
    admin.delete(f"{API}/api/entries/{alice_post}")
else:
    print("SKIP fake server agent checks (no smoke-fake agent configured)")

for p in [p for p in PROVIDERS if p != "agent"]:
    body = {"enabled": False, "provider": p, "model": MODELS.get(p, "stand-in-model"), "apiKey": ""}
    if p == "openai_compatible": body["baseUrl"] = SURL
    admin.put(LLM, json=body)
admin.put(LLM, json={"enabled": False, "provider": "anthropic", "model": "claude-opus-5-5"})

r = create(admin, title="번역할 글", body="첫 문단\n\n둘째 문단", lang="ko", translateTo=["en", "ja", "ko", "en"])
check("create a post with its language and translation targets", r.status_code == 201, r.text)
tr_post = r.json()["id"]
time.sleep(1)
e = admin.get(f"{API}/api/entries/{tr_post}").json()["entry"]
check("the post keeps its language; targets are the other languages", e["lang"] == "ko" and e["translateTo"] == ["en", "ja"], e)
check("translations wait while the LLM is off", [(t["lang"], t["status"]) for t in e["translations"]] == [("en", "pending"), ("ja", "pending")],
      e["translations"])
check("readers see only finished translations", anon.get(f"{API}/api/entries/{tr_post}").json()["entry"]["translations"] == [])

r = create(admin, title="보호된 번역", visibility="protected", protection=prot_payload, lang="ko", translateTo=["en"])
check("protected posts cannot be translated", r.status_code == 400 and r.json()["errors"]["translateTo"] == ["translate.protected"], r.text)
r = create(admin, title="언어", body="x", lang="zh")
check("an unknown language is refused", r.status_code == 400 and r.json()["errors"]["lang"] == ["translate.lang"], r.text)
r = create(admin, title="언어", body="x", translateTo=["en"])
check("targets need the post's language", r.status_code == 400 and r.json()["errors"]["lang"] == ["translate.lang_required"], r.text)
r = create(admin, parentId=tr_post, body="댓글", translateTo=["en"])
check("replies cannot ask for translation", r.status_code == 400 and r.json()["errors"]["translateTo"] == ["translate.reply"], r.text)
r = create(admin, parentId=tr_post, body="댓글", lang="ko")
check("replies have no language", r.status_code == 400 and r.json()["errors"]["translateTo"] == ["translate.reply"], r.text)
reply = create(admin, parentId=tr_post, body="그냥 댓글").json()["id"]
check("a reply's entry has no translation fields", admin.get(f"{API}/api/entries/{reply}").json()["entry"]["translations"] is None)

upd = {"visibility": "public", "title": "번역할 글", "body": "첫 문단\n\n둘째 문단", "lang": "ko", "translateTo": ["en"]}
check("editing the targets", admin.put(f"{API}/api/entries/{tr_post}", json=upd).status_code == 204)
e = admin.get(f"{API}/api/entries/{tr_post}").json()["entry"]
check("a dropped target's translation goes; settings alone make no revision",
      [t["lang"] for t in e["translations"]] == ["en"] and e["translateTo"] == ["en"] and e["revision"] == 1, e)
r = admin.put(f"{API}/api/entries/{tr_post}", json={**upd, "visibility": "protected", "body": "", "protection": prot_payload})
check("a post cannot become protected while asking for translation",
      r.status_code == 400 and r.json()["errors"]["translateTo"] == ["translate.protected"], r.text)

lst = anon.get(f"{API}/api/entries", params={"lang": "en"}).json()
row = next(x for x in lst["items"] if x["id"] == tr_post)
check("list in a language without a finished translation shows the original",
      row["title"] == "번역할 글" and row["lang"] == "ko" and row["translated"] is False, row)
check("list rejects an unknown language", anon.get(f"{API}/api/entries", params={"lang": "xx"}).status_code == 400)
old = next(x for x in anon.get(f"{API}/api/entries").json()["items"] if x["id"] == pub)
check("posts from before languages have none", old["lang"] is None and old["translated"] is False, old)

RETRY = f"{API}/api/entries/{tr_post}/translations/retry"
check("retry needs sign-in", requests.post(RETRY, headers=H).status_code == 401)
r = alice.post(RETRY)
check("only the author or an admin may retry", r.status_code == 403 and r.json().get("detail") == "translate.forbidden", r.text)
check("the author retries", admin.post(RETRY).status_code == 204)
check("retry on a reply or unknown post -> 404", admin.post(f"{API}/api/entries/{reply}/translations/retry").status_code == 404
      and admin.post(f"{API}/api/entries/AAAAAAAAAAAA/translations/retry").status_code == 404)
check("still pending after a retry while the LLM is off",
      [t["status"] for t in admin.get(f"{API}/api/entries/{tr_post}").json()["entry"]["translations"]] == ["pending"])
check("deleting the post drops its translations", admin.delete(f"{API}/api/entries/{tr_post}").status_code == 204
      and admin.post(RETRY).status_code == 404)
r = admin.get(LLM).json()
check("LLM settings back to off with no keys", r["enabled"] is False and r["provider"] == "anthropic"
      and not any(v["apiKeySet"] for v in r["providers"].values()), r)

# SSO: identities linked to accounts, sign-in options, the generic OpenID Connect provider ------
# A stand-in OpenID Connect provider (tests/sso/standin_oidc.py) runs here, so link and sign-in
# make the full round trip: challenge → provider's form → callback → done.
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "sso"))
import standin_oidc, urllib.parse
OIDC_PORT = int(os.environ.get("BYTELOG_OIDC_PORT", "5093"))
OIDC_SECRET = "oidc-smoke-secret-value"
oidc_server = standin_oidc.start(OIDC_PORT, "bytelog-smoke", OIDC_SECRET)
OIDC_ISSUER = oidc_server.provider.issuer
SETTINGS = f"{API}/api/admin/settings/comments"

def sso_user(name, ip):
    s = requests.Session(); s.headers.update({**H, "X-Forwarded-For": ip})
    r = s.post(f"{API}/api/auth/register", json={"username": name, "password": f"{name}-password-1"})
    assert r.ok, (name, r.status_code, r.text)
    return s

def absolute(loc): return loc if loc.startswith("http") else f"{API}{loc}"

def hop_target(r):
    """Where the API sent the browser: a redirect, or the same-site hop page's meta refresh."""
    if r.status_code in (301, 302, 303, 307): return r.headers["Location"]
    m = re.search(r'url=([^"]+)"', r.text)
    return urllib.parse.unquote(m.group(1).replace("&amp;", "&")) if m else None

def oidc_round_trip(s, start, sub, name=None, email=None, deny=False):
    """Follows a provider round trip like a browser would; returns the API's last answer."""
    r = s.get(absolute(start), allow_redirects=False)
    if r.status_code != 302 or not r.headers["Location"].startswith(OIDC_ISSUER): return r
    page = s.get(r.headers["Location"])
    form = dict(re.findall(r'name="(\w+)" value="([^"]*)"', page.text))
    form = {k: v.replace("&amp;", "&") for k, v in form.items()}
    form.update(sub=sub, name=name or "", email=email or "", decision="deny" if deny else "allow")
    r = s.post(f"{OIDC_ISSUER}/authorize", data=form, allow_redirects=False)
    r = s.get(r.headers["Location"], allow_redirects=False)            # our callback
    while r.status_code == 302 and r.headers["Location"].startswith("/api/"):
        r = s.get(absolute(r.headers["Location"]), allow_redirects=False)
    return r

def oidc_sign_in(sub, ip, **kw):
    s = requests.Session(); s.headers.update({**H, "X-Forwarded-For": ip})
    return s, oidc_round_trip(s, "/api/auth/external/oidc?returnUrl=/e/x", sub, **kw)

check("sign-in options: none by default", anon.get(f"{API}/api/auth/sign-in-options").json() == [])
check("only admins choose sign-in providers", alice.put(SETTINGS, json={"allowMembers": True, "allowGuests": True, "providers": ["github"], "signIn": ["github"]}).status_code == 403)
r = admin.put(SETTINGS, json={"allowMembers": True, "allowGuests": True, "providers": ["github"], "signIn": ["github", "google"]})
gh_setting = next(p for p in r.json()["providers"] if p["key"] == "github")
check("sign-in switch stored per provider", r.status_code == 200 and gh_setting["signIn"] and gh_setting["enabled"], r.text)
check("sign-in options: configured + allowed only", anon.get(f"{API}/api/auth/sign-in-options").json() == [{"key": "github", "name": "GitHub"}])
check("comment options unchanged by the sign-in switch", [p["key"] for p in anon.get(f"{API}/api/auth/comment-options").json()["providers"]] == ["github"])
r = admin.put(SETTINGS, json={"allowMembers": True, "allowGuests": True, "providers": ["github"]})
check("leaving out signIn keeps it", next(p for p in r.json()["providers"] if p["key"] == "github")["signIn"] is True, r.text)
r = admin.put(SETTINGS, json={"allowMembers": True, "allowGuests": True, "providers": [], "signIn": ["myspace"]})
check("unknown sign-in provider -> 400", r.status_code == 400 and r.json()["errors"]["signIn"] == ["sns.unknown_provider"], r.text)
admin.put(SETTINGS, json={"allowMembers": True, "allowGuests": True, "providers": [], "signIn": ["github"]})
r = requests.get(f"{API}/api/auth/external/github", allow_redirects=False, headers=H)
check("a provider allowed only for sign-in still starts", r.status_code == 302 and "github.com" in r.headers.get("Location", ""), r.status_code)

# OpenID Connect settings
OIDC = f"{API}/api/admin/settings/oidc"
good = {"displayName": "Smoke SSO", "issuer": OIDC_ISSUER, "clientId": "bytelog-smoke", "clientSecret": OIDC_SECRET, "scopes": ""}
check("only admins set up OpenID Connect", alice.put(OIDC, json=good).status_code == 403)
r = admin.put(OIDC, json={"displayName": "", "issuer": "http://id.example.com", "clientId": "a b", "clientSecret": "", "scopes": "profile email"})
errs = r.json().get("errors", {})
check("OIDC settings: each field its own code", r.status_code == 400 and errs == {
    "displayName": ["oidc.display_name|40"], "issuer": ["oidc.issuer"], "clientId": ["sns.client_id"],
    "clientSecret": ["sns.client_secret_required"], "scopes": ["oidc.scopes"]}, r.text)
for bad in ["not a url", "https://u:p@id.example.com", "https://id.example.com/?q=1", "ftp://id.example.com"]:
    r = admin.put(OIDC, json={**good, "issuer": bad})
    check(f"OIDC issuer {bad!r} refused", r.status_code == 400 and r.json()["errors"]["issuer"] == ["oidc.issuer"], r.text)
check("the generic OAuth endpoint does not take oidc", admin.put(f"{API}/api/admin/settings/oauth/oidc", json={"clientId": "x", "clientSecret": "y"}).status_code == 404)
r = admin.put(OIDC, json=good)
oidc_setting = next((p for p in r.json().get("providers", []) if p["key"] == "oidc"), {})
check("OIDC stored; the secret is never echoed", r.status_code == 200 and OIDC_SECRET not in r.text
      and r.json()["oidc"] == {"displayName": "Smoke SSO", "issuer": OIDC_ISSUER, "scopes": "openid profile email"}
      and oidc_setting.get("configured") and oidc_setting.get("name") == "Smoke SSO" and oidc_setting.get("clientId") == "bytelog-smoke", r.text)
check("settings never carry the secret", OIDC_SECRET not in admin.get(SETTINGS).text)
r = admin.put(OIDC, json={**good, "clientSecret": "", "scopes": "openid  email profile"})
check("an empty secret keeps the stored one; scopes normalized", r.status_code == 200 and r.json()["oidc"]["scopes"] == "openid email profile", r.text)
check("configured but not allowed: not offered", "oidc" not in [p["key"] for p in anon.get(f"{API}/api/auth/sign-in-options").json()])
check("not allowed anywhere: no challenge", requests.get(f"{API}/api/auth/external/oidc", allow_redirects=False).status_code == 404)
admin.put(SETTINGS, json={"allowMembers": True, "allowGuests": True, "providers": [], "signIn": ["github", "oidc"]})
check("sign-in options carry the OIDC display name",
      anon.get(f"{API}/api/auth/sign-in-options").json() == [{"key": "github", "name": "GitHub"}, {"key": "oidc", "name": "Smoke SSO"}])
r = requests.get(f"{API}/api/auth/external/oidc", allow_redirects=False, headers=H)
loc = r.headers.get("Location", "")
q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(loc).query))
check("OIDC challenge: code flow + PKCE, answer in the query, our callback", r.status_code == 302 and loc.startswith(f"{OIDC_ISSUER}/authorize")
      and q.get("response_type") == "code" and q.get("response_mode", "query") == "query" and q.get("code_challenge_method") == "S256"
      and q.get("redirect_uri", "").endswith("/api/auth/signin-oidc") and q.get("scope") == "openid email profile", loc)

# Linking
ssoa = sso_user("sso_alice", "198.51.100.140")
check("identities: none yet", ssoa.get(f"{API}/api/me/identities").json() == [])
check("identities need sign-in", requests.get(f"{API}/api/me/identities").status_code == 401)
r = ssoa.post(f"{API}/api/me/identities/oidc/link", json={"password": "wrong-password"})
check("linking asks a password account for its password", r.status_code == 400 and r.json()["errors"]["password"] == ["auth.wrong_password"], r.text)
r = ssoa.post(f"{API}/api/me/identities/google/link", json={"password": "sso_alice-password-1"})
check("a provider not allowed for sign-in can't be linked", r.status_code == 409 and r.json()["detail"] == "sso.unavailable", r.text)
r = ssoa.post(f"{API}/api/me/identities/oidc/link", json={"password": "sso_alice-password-1"})
link_url = r.json().get("url", "")
check("link answers where to send the browser", r.status_code == 200 and link_url.startswith("/api/auth/external/oidc/link?ticket="), r.text)
check("the link URL needs the session", requests.get(absolute(link_url), allow_redirects=False).status_code == 401)
r = admin.get(absolute(link_url), allow_redirects=False)
check("someone else's browser can't use the link URL", hop_target(r) == "/me/security?sso_error=sso.expired", (r.status_code, r.text[:200]))
r = ssoa.get(absolute(link_url.replace("ticket=", "ticket=x")), allow_redirects=False)
check("an altered ticket starts nothing", hop_target(r) == "/me/security?sso_error=sso.expired", r.text[:200])
r = oidc_round_trip(ssoa, link_url, "alice-sub", deny=True)
check("cancelled at the provider -> back on the security page", hop_target(r) == "/me/security?sso_error=sso.failed", (r.status_code, r.text[:200]))
link_url = ssoa.post(f"{API}/api/me/identities/oidc/link", json={"password": "sso_alice-password-1"}).json()["url"]
r = oidc_round_trip(ssoa, link_url, "alice-sub", name="Alice O.", email="alice@sso.example")
check("linked: back on the security page", hop_target(r) == "/me/security?sso=linked", (r.status_code, r.text[:200]))
ids = ssoa.get(f"{API}/api/me/identities").json()
check("identity listed with what the provider said", len(ids) == 1 and ids[0]["provider"] == "oidc" and ids[0]["email"] == "alice@sso.example"
      and ids[0]["displayName"] == "Alice O." and ids[0]["linkedAt"] and ids[0]["lastUsedAt"] is None, ids)
r = ssoa.post(f"{API}/api/me/identities/oidc/link", json={"password": "sso_alice-password-1"})
check("one identity per provider", r.status_code == 409 and r.json()["detail"] == "sso.provider_linked", r.text)
check("the account stays a password account", ssoa.get(f"{API}/api/me/security").json()["kind"] == "local")

# Signing in with it
s, r = oidc_sign_in("alice-sub", "198.51.100.141")
me = s.get(f"{API}/api/auth/me")
check("OIDC sign-in lands on the linked password account", hop_target(r) == "/e/x" and me.status_code == 200 and me.json()["username"] == "sso_alice", (r.status_code, r.text[:200], me.text))
ids = ssoa.get(f"{API}/api/me/identities").json()
check("last used recorded", ids[0]["lastUsedAt"] is not None, ids)
ev = ssoa.get(f"{API}/api/me/logins").json()["items"][0]
check("sign-in history: sns via oidc", ev["method"] == "sns" and ev["result"] == "success" and ev["provider"] == "oidc", ev)
ssob = sso_user("sso_bob", "198.51.100.142")
r = oidc_round_trip(ssob, ssob.post(f"{API}/api/me/identities/oidc/link", json={"password": "sso_bob-password-1"}).json()["url"], "alice-sub")
check("an identity linked elsewhere -> sso.taken, never moved", hop_target(r) == "/me/security?sso_error=sso.taken"
      and ssob.get(f"{API}/api/me/identities").json() == [] and len(ssoa.get(f"{API}/api/me/identities").json()) == 1, r.text[:200])
_, r = oidc_sign_in("nobody-sub", "198.51.100.143", email="sso_alice@example.com")
check("unknown identity, provider not for comments -> not_linked (no email matching)", hop_target(r) == "/login?error=not_linked", (r.status_code, r.text[:200]))

# Two-step verification and suspension still apply
ssod = sso_user("sso_dave", "198.51.100.144")
secret = ssod.post(f"{API}/api/me/2fa/setup", json={"password": "sso_dave-password-1"}).json()["secret"]
check("2fa on for the OIDC test account", ssod.post(f"{API}/api/me/2fa/enable", json={"code": totp(secret)}).status_code == 200)
r = oidc_round_trip(ssod, ssod.post(f"{API}/api/me/identities/oidc/link", json={"password": "sso_dave-password-1"}).json()["url"], "dave-sub")
check("dave linked", hop_target(r) == "/me/security?sso=linked", r.text[:200])
s, r = oidc_sign_in("dave-sub", "198.51.100.145")
check("OIDC sign-in with 2fa on goes to the second step, not signed in",
      hop_target(r) == "/login?step=2fa&next=%2Fe%2Fx" and s.get(f"{API}/api/auth/me").status_code == 401, (r.status_code, r.text[:200]))
time.sleep(max(0, 30 - time.time() % 30) + 0.5)   # a fresh time step: the code used above can't be reused
r = s.post(f"{API}/api/auth/login/2fa", json={"code": totp(secret)})
check("then the code signs in that account", r.status_code == 200 and r.json()["username"] == "sso_dave", r.text)
dave_name = "sso_dave"
admin.put(f"{API}/api/admin/users/{dave_name}/suspended", json={"suspended": True})
_, r = oidc_sign_in("dave-sub", "198.51.100.146")
check("suspended account -> /login?error=suspended", hop_target(r) == "/login?error=suspended", (r.status_code, r.text[:200]))
admin.put(f"{API}/api/admin/users/{dave_name}/suspended", json={"suspended": False})

# Commenter accounts from a provider allowed for comments, and the last way in
admin.put(SETTINGS, json={"allowMembers": True, "allowGuests": True, "providers": ["oidc"], "signIn": ["github"]})
s, r = oidc_sign_in("erin-sub", "198.51.100.147", name="Erin", email="erin@sso.example")
me = s.get(f"{API}/api/auth/me").json()
sec = s.get(f"{API}/api/me/security").json()
check("unknown identity, provider for comments -> a new commenter account", hop_target(r) == "/e/x" and me["username"].startswith("oidc_")
      and sec["kind"] == "external" and sec["provider"] == "oidc" and not sec["hasPassword"], (r.text[:200], me, sec))
erin_ids = s.get(f"{API}/api/me/identities").json()
r = s.delete(f"{API}/api/me/identities/{erin_ids[0]['id']}")
check("unlinking the last way in -> 409 sso.last_method", r.status_code == 409 and r.json()["detail"] == "sso.last_method", r.text)
check("can't unlink someone else's identity", ssob.delete(f"{API}/api/me/identities/{erin_ids[0]['id']}").status_code == 404)
_, r = oidc_sign_in("alice-sub", "198.51.100.148")
check("comments-only provider doesn't sign in member accounts", hop_target(r) == "/login?error=not_linked", r.text[:200])
s2, r = oidc_sign_in("erin-sub", "198.51.100.149")
check("…but still signs in the commenter account it made", s2.get(f"{API}/api/auth/me").json().get("username") == me["username"], r.text[:200])
d = admin.get(f"{API}/api/admin/users/{me['username']}").json()
check("admin sees linked identities", [i["provider"] for i in d["identities"]] == ["oidc"] and d["identities"][0]["email"] == "erin@sso.example", d.get("identities"))
check("admin can't unlink an unknown identity", admin.delete(f"{API}/api/admin/users/{me['username']}/identities/999999").status_code == 404)
check("only admins unlink for others", alice.delete(f"{API}/api/admin/users/{me['username']}/identities/{erin_ids[0]['id']}").status_code == 403)
check("admin unlinks even the last way in", admin.delete(f"{API}/api/admin/users/{me['username']}/identities/{erin_ids[0]['id']}").status_code == 204
      and admin.get(f"{API}/api/admin/users/{me['username']}").json()["identities"] == [])
alice_id = ssoa.get(f"{API}/api/me/identities").json()[0]["id"]
check("a password account unlinks its identity", ssoa.delete(f"{API}/api/me/identities/{alice_id}").status_code == 204
      and ssoa.get(f"{API}/api/me/identities").json() == [])

# Clean up: no OIDC provider, no sign-in providers
r = admin.delete(OIDC)
check("OIDC settings removed", r.status_code == 200 and r.json()["oidc"] is None
      and not next(p for p in r.json()["providers"] if p["key"] == "oidc")["configured"], r.text)
admin.put(SETTINGS, json={"allowMembers": True, "allowGuests": True, "providers": ["github"], "signIn": []})
check("not offered once removed", anon.get(f"{API}/api/auth/sign-in-options").json() == [])
oidc_server.shutdown()

# category tree: nesting, moves, refusals, deleting with children, posts of descendants -------
def cat_new(name, slug, parent=None):
    r = admin.post(f"{API}/api/categories", json={"name": name, "slug": slug, **({"parentId": parent} if parent else {})})
    assert r.status_code == 201, r.text
    return r.json()
def cat_tree(): return anon.get(f"{API}/api/categories").json()
def cat(slug): return next(c for c in cat_tree() if c["slug"] == slug)
def cat_move(cid, parent, index, s=admin): return s.post(f"{API}/api/admin/categories/{cid}/move", json={"parentId": parent, "index": index})
def tree_order(): return [(c["slug"], c["depth"]) for c in cat_tree() if c["slug"].startswith("t-")]
def dense(): # every sibling group numbered 0..n-1
    groups = {}
    for c in cat_tree(): groups.setdefault(c["parentId"], []).append(c["position"])
    return all(sorted(v) == list(range(len(v))) for v in groups.values())

ta = cat_new("트리 A", "t-a"); tb = cat_new("트리 B", "t-b"); tc = cat_new("트리 C", "t-c")
ta1 = cat_new("트리 A1", "t-a1", ta["id"]); ta2 = cat_new("트리 A2", "t-a2", ta["id"]); ta1x = cat_new("트리 A1x", "t-a1x", ta1["id"])
check("subcategory is created last under its parent", ta2["parentId"] == ta["id"] and ta2["position"] == 1 and ta2["depth"] == 2 and ta1x["depth"] == 3, ta2)
r = admin.post(f"{API}/api/categories", json={"name": "넷째 단계", "slug": "t-deep", "parentId": ta1x["id"]})
check("no fourth level on create", r.status_code == 400 and r.json()["errors"]["parentId"] == ["category.too_deep|3"], r.text)
r = admin.post(f"{API}/api/categories", json={"name": "고아", "slug": "t-orphan", "parentId": 999999})
check("unknown parent on create", r.status_code == 400 and r.json()["errors"]["parentId"] == ["category.parent_not_found"], r.text)
check("list is in tree order with depths",
      tree_order() == [("t-a", 1), ("t-a1", 2), ("t-a1x", 3), ("t-a2", 2), ("t-b", 1), ("t-c", 1)], tree_order())

roots = [c["slug"] for c in cat_tree() if c["parentId"] is None]
r = cat_move(tc["id"], None, roots.index("t-a"))
check("move within the same parent returns the tree", r.status_code == 200 and [c["slug"] for c in r.json()] == [c["slug"] for c in cat_tree()], r.text)
check("reordered among siblings", [s for s, _ in tree_order()][:2] == ["t-c", "t-a"] and dense(), tree_order())
r = cat_move(tb["id"], tc["id"], 0)
check("move to another parent", r.status_code == 200 and cat("t-b")["parentId"] == tc["id"] and cat("t-b")["depth"] == 2 and dense(), r.text)
r = cat_move(ta1["id"], tc["id"], 0)
check("a subtree moves along", r.status_code == 200 and cat("t-a1")["parentId"] == tc["id"] and cat("t-a1x")["depth"] == 3, r.text)
check("old siblings close the gap", cat("t-a2")["position"] == 0 and cat("t-b")["position"] == 1 and dense())
r = cat_move(ta1["id"], tb["id"], 0)
check("depth counts the moved subtree", r.status_code == 400 and r.json()["errors"]["parentId"] == ["category.too_deep|3"], r.text)
r = cat_move(tc["id"], ta1x["id"], 0)
check("cannot move under a descendant", r.status_code == 400 and r.json()["errors"]["parentId"] == ["category.cycle"], r.text)
r = cat_move(tc["id"], tc["id"], 0)
check("cannot move under itself", r.status_code == 400 and r.json()["errors"]["parentId"] == ["category.cycle"], r.text)
r = cat_move(tc["id"], 999999, 0)
check("unknown parent on move", r.status_code == 400 and r.json()["errors"]["parentId"] == ["category.parent_not_found"], r.text)
check("unknown category on move -> 404", cat_move(999999, None, 0).status_code == 404)
r = cat_move(ta2["id"], tc["id"], 99)
check("index is clamped", r.status_code == 200 and cat("t-a2")["position"] == 2 and dense(), cat("t-a2"))
check("refused moves changed nothing", tree_order() == [("t-c", 1), ("t-a1", 2), ("t-a1x", 3), ("t-b", 2), ("t-a2", 2), ("t-a", 1)], tree_order())
check("non-admin cannot move", cat_move(tb["id"], None, 0, s=alice).status_code == 403)
check("anon cannot move", requests.post(f"{API}/api/admin/categories/{tb['id']}/move", json={"parentId": None, "index": 0}, headers=H).status_code == 401)

t_post = create(admin, title="깊은 글", body="셋째 단계", category="t-a1x").json()["id"]
t_prv = create(admin, title="깊은 비공개 글", body="x", visibility="private", category="t-a1x").json()["id"]
def cat_posts(slug): return {e["id"] for e in anon.get(f"{API}/api/entries?category={slug}").json()["items"]}
check("category posts include descendants", t_post in cat_posts("t-c") and t_post in cat_posts("t-a1") and t_post in cat_posts("t-a1x"))
check("but not other branches", t_post not in cat_posts("t-a") and t_post not in cat_posts("t-b"))
check("private posts stay out", t_prv not in cat_posts("t-c"))
check("totals include descendants", cat("t-c")["postCount"] == 0 and cat("t-c")["totalPostCount"] == 1 and cat("t-a1x")["postCount"] == 1)

a1_pos = cat("t-a1")["position"]
check("delete a category with children", admin.delete(f"{API}/api/categories/t-a1").status_code == 204)
check("children move up into its place", cat("t-a1x")["parentId"] == tc["id"] and cat("t-a1x")["position"] == a1_pos and cat("t-a1x")["depth"] == 2 and dense(), cat("t-a1x"))
check("their posts keep their category", anon.get(f"{API}/api/entries/{t_post}").json()["entry"]["category"]["slug"] == "t-a1x")
check("delete a top-level parent", admin.delete(f"{API}/api/categories/t-c").status_code == 204)
check("its children become top level", [x for x in tree_order()] == [("t-a1x", 1), ("t-b", 1), ("t-a2", 1), ("t-a", 1)] and dense(), tree_order())
admin.delete(f"{API}/api/entries/{t_post}"); admin.delete(f"{API}/api/entries/{t_prv}")
for slug in ["t-a1x", "t-b", "t-a2", "t-a"]: admin.delete(f"{API}/api/categories/{slug}")

# Content-Security-Policy: settings, validation, violation reports ----------------------------
CSP = f"{API}/api/admin/settings/csp"
CSP_REPORTS = f"{API}/api/admin/csp/reports"
check("only admins read the CSP settings", alice.get(CSP).status_code == 403 and anon.get(CSP).status_code in (401, 403)
      and alice.get(CSP_REPORTS).status_code == 403 and alice.put(CSP, json={"mode": "enforce", "sources": {}}).status_code == 403)
csp0 = admin.get(CSP).json()
check("CSP defaults: enforce, nothing added, nonce placeholder in the policy",
      csp0["mode"] == "enforce" and all(v == [] for v in csp0["sources"].values()) and len(csp0["sources"]) == 7
      and "script-src 'self' 'nonce-{nonce}' 'strict-dynamic'" in csp0["policy"] and "frame-src 'none'" in csp0["policy"], csp0)
r = admin.put(CSP, json={"mode": "enforce", "sources": {
    "frame-src": [" https://WWW.YouTube-nocookie.com/ ", "https://www.youtube-nocookie.com", "https://player.vimeo.com"],
    "img-src": ["https://*.example.com"]}})
check("CSP sources saved, normalized and deduped", r.status_code == 200
      and r.json()["sources"]["frame-src"] == ["https://www.youtube-nocookie.com", "https://player.vimeo.com"]
      and "frame-src https://www.youtube-nocookie.com https://player.vimeo.com;" in r.json()["policy"]
      and "img-src 'self' data: blob: https://*.example.com" in r.json()["policy"], r.text)
r = admin.put(CSP, json={"mode": "block", "sources": {
    "script-src": ["https://a.example.com; script-src 'unsafe-inline'"], "img-src": ["'unsafe-inline'", "http://evil.example"],
    "frame-src": ["https://x.example.com\r\nX-Injected: 1"], "style-src": ["*"], "font-src": ["data:"],
    "connect-src": [f"https://s{i}.example.com" for i in range(31)], "object-src": ["https://a.example.com"]}})
errs = r.json().get("errors", {}) if r.status_code == 400 else {}
check("CSP validation: injection, keywords, http, bare wildcards and schemes, limits, unknown directives",
      r.status_code == 400 and errs.get("script-src", [""])[0].startswith("csp.source_invalid|")
      and "csp.source_insecure|http://evil.example" in errs.get("img-src", []) and any(e.startswith("csp.source_invalid|'unsafe-inline'") for e in errs.get("img-src", []))
      and errs.get("frame-src", [""])[0].startswith("csp.source_invalid|") and errs.get("style-src") == ["csp.source_invalid|*"]
      and errs.get("font-src") == ["csp.source_invalid|data:"] and errs.get("connect-src") == ["csp.too_many|30"]
      and errs.get("sources") == ["csp.directive|object-src"] and errs.get("mode") == ["csp.mode"], r.text)
check("CSP: nothing saved on a validation error", admin.get(CSP).json()["sources"]["frame-src"] == ["https://www.youtube-nocookie.com", "https://player.vimeo.com"])
pub_csp = anon.get(f"{API}/api/site/csp?dev=false&https=true").json()
check("public CSP for the proxy: merged policy, https extras", "'nonce-{nonce}'" in pub_csp["policy"] and "upgrade-insecure-requests" in pub_csp["policy"]
      and "report-to csp" in pub_csp["policy"] and "unsafe-eval" not in pub_csp["policy"]
      and [h["name"] for h in pub_csp["headers"]] == ["Content-Security-Policy", "X-Frame-Options", "Reporting-Endpoints"], pub_csp)
dev_csp = anon.get(f"{API}/api/site/csp?dev=true&https=false").json()
check("public CSP over http in development: eval, websockets, report-uri only", "'unsafe-eval'" in dev_csp["policy"] and "ws: wss:" in dev_csp["policy"]
      and "report-to" not in dev_csp["policy"] and "upgrade-insecure-requests" not in dev_csp["policy"], dev_csp)
r = admin.put(CSP, json={"mode": "report", "sources": csp0["sources"]})
check("CSP report-only mode", r.status_code == 200 and r.json()["headers"][0]["name"] == "Content-Security-Policy-Report-Only"
      and anon.get(f"{API}/api/site/csp").json()["mode"] == "report", r.text)
admin.put(CSP, json={"mode": "enforce", "sources": csp0["sources"]})
check("API responses carry their own strict CSP", anon.get(f"{API}/api/site").headers.get("Content-Security-Policy") == "default-src 'none'; frame-ancestors 'none'")

# Reports: both formats, anonymous, without the CSRF header; only origins and paths are kept
admin.delete(CSP_REPORTS)
def report(body, ctype, ip="192.0.2.50"):
    return requests.post(f"{API}/api/csp-report", data=body, headers={"Content-Type": ctype, "X-Forwarded-For": ip})
legacy = '{"csp-report":{"document-uri":"https://blog.example/e/abc?token=secret#x","effective-directive":"img-src","blocked-uri":"https://tracker.example.net/p.gif?uid=42","source-file":"https://blog.example/_next/static/x.js"}}'
check("report-uri report accepted", report(legacy, "application/csp-report").status_code == 204)
check("same violation again", report(legacy, "application/csp-report").status_code == 204)
batch = """[{"type":"csp-violation","url":"https://blog.example/","body":{"blockedURL":"inline","documentURL":"https://blog.example/login?next=/x","effectiveDirective":"script-src-elem","disposition":"enforce"}},
 {"type":"csp-violation","body":{"blockedURL":"https://www.youtube.com/embed/xyz","documentURL":"https://blog.example/e/1","effectiveDirective":"frame-src"}},
 {"type":"csp-violation","body":{"blockedURL":"chrome-extension://abc/x.js","documentURL":"https://blog.example/","effectiveDirective":"script-src-elem"}},
 {"type":"csp-violation","body":{"blockedURL":"data","documentURL":"https://blog.example/","effectiveDirective":"img-src"}},
 {"type":"deprecation","body":{"id":"x"}}]"""
check("Reporting API batch accepted", report(batch, "application/reports+json").status_code == 204)
check("garbage is accepted and dropped", report("not json", "application/csp-report").status_code == 204)
check("wrong content type refused", report(legacy, "text/plain").status_code == 415)
check("oversized report refused", report('{"csp-report":{"x":"' + "a" * 20000 + '"}}', "application/csp-report").status_code == 413)
rows = admin.get(CSP_REPORTS).json()
by = {(x["directive"], x["blocked"]): x for x in rows}
tr = by.get(("img-src", "https://tracker.example.net"))
check("reports aggregated: origin and path only, counts, noise dropped",
      len(rows) == 3 and tr and tr["count"] == 2 and tr["documentPath"] == "/e/abc" and tr["sourceOrigin"] == "https://blog.example"
      and tr["target"] == "img-src" and by.get(("script-src-elem", "inline"), {}).get("target") is None
      and by.get(("frame-src", "https://www.youtube.com"), {}).get("documentPath") == "/e/1"
      and "secret" not in str(rows) and "uid" not in str(rows), rows)
check("only admins list reports", alice.get(CSP_REPORTS).status_code == 403)
r = admin.post(f"{CSP_REPORTS}/{by[('script-src-elem', 'inline')]['id']}/allow")
check("inline cannot be allowed -> 409", r.status_code == 409 and r.json().get("detail") == "csp.not_addable", r.text)
r = admin.post(f"{CSP_REPORTS}/{tr['id']}/allow")
check("allow adds the origin to its directive and drops the report", r.status_code == 200
      and r.json()["sources"]["img-src"] == ["https://tracker.example.net"] and "img-src 'self' data: blob: https://tracker.example.net" in r.json()["policy"]
      and all(x["id"] != tr["id"] for x in admin.get(CSP_REPORTS).json()), r.text)
check("allow on a missing report -> 404", admin.post(f"{CSP_REPORTS}/{tr['id']}/allow").status_code == 404)
yt = by[("frame-src", "https://www.youtube.com")]["id"]
check("delete one report", admin.delete(f"{CSP_REPORTS}/{yt}").status_code == 204 and admin.delete(f"{CSP_REPORTS}/{yt}").status_code == 404)
check("non-admin cannot allow or delete", alice.post(f"{CSP_REPORTS}/{yt}/allow").status_code == 403 and alice.delete(CSP_REPORTS).status_code == 403)
check("clear reports", admin.delete(CSP_REPORTS).status_code == 204 and admin.get(CSP_REPORTS).json() == [])
codes = [report(legacy, "application/csp-report", ip="192.0.2.77").status_code for _ in range(65)]
check("report endpoint is rate-limited per client", codes.count(204) == 60 and codes[-1] == 429, codes)
admin.delete(CSP_REPORTS)
admin.put(CSP, json={"mode": "enforce", "sources": csp0["sources"]})
check("CSP settings restored", admin.get(CSP).json()["sources"] == csp0["sources"])

# protected posts: replies (and their count) only with the access proof ---------------------
ENTRIES = f"{API}/api/entries"
def proof(t): return {"X-Bytelog-Access": t}
def tok(): return base64.b64encode(os.urandom(32)).decode()
LK_TOKEN, WRONG = tok(), tok()
lk = create(admin, title="댓글 잠긴 글", visibility="protected", protection=dict(prot_payload, accessToken=LK_TOKEN), tags=["잠금"]).json()["id"]
r = alice.post(ENTRIES, json={"parentId": lk, "protection": prot_payload})
check("reply in a protected thread without the proof -> 403", r.status_code == 403 and r.json().get("detail") == "entry.access_required", r.text)
r = alice.post(ENTRIES, json={"parentId": lk, "protection": prot_payload}, headers=proof(WRONG))
check("reply with a wrong proof -> 403", r.status_code == 403, r.status_code)
r = alice.post(ENTRIES, json={"parentId": lk, "protection": prot_payload, "tags": ["잠긴댓글태그"]}, headers=proof(LK_TOKEN))
check("comments can't have tags -> 400 reply.no_tags", r.status_code == 400 and "reply.no_tags" in r.text, r.text)
r = alice.post(ENTRIES, json={"parentId": lk, "protection": prot_payload}, headers=proof(LK_TOKEN))
check("reply with the proof -> 201", r.status_code == 201, r.text)
lk_r1 = r.json()["id"]
lk_r2 = alice.post(ENTRIES, json={"parentId": lk_r1, "protection": prot_payload}, headers=proof(LK_TOKEN)).json()["id"]
lk_r3 = bob.post(ENTRIES, json={"parentId": lk_r1, "protection": prot_payload}, headers=proof(LK_TOKEN)).json()["id"]
cs_lk = admin.get(f"{API}/api/admin/settings/comments").json()
admin.put(f"{API}/api/admin/settings/comments", json={**cs_lk, "allowGuests": True})
guest = {"parentId": lk, "name": "손님", "email": "guest@example.com", "protection": prot_payload}
gxff = {"X-Forwarded-For": f"198.51.100.{int(time.time()) % 200 + 21}"}
r = requests.post(f"{ENTRIES}/guest", json=guest, headers={**H, **gxff})
check("guest reply in a protected thread without the proof -> 403", r.status_code == 403 and r.json().get("detail") == "entry.access_required", r.text)
r = requests.post(f"{ENTRIES}/guest", json=guest, headers={**H, **gxff, **proof(LK_TOKEN)})
check("guest reply with the proof -> 201", r.status_code == 201, r.text)
lk_guest = r.json()["id"] if r.ok else None
admin.put(f"{API}/api/admin/settings/comments", json=cs_lk)

for who, s in (("anonymous", anon), ("another member", bob)):
    r = s.get(f"{ENTRIES}/{lk}")
    t = r.json()
    check(f"{who}: no replies and no trace of them", t["replies"] == [] and t["repliesLocked"] is True
          and lk_r1 not in r.text and lk_r2 not in r.text and "replyCount" not in r.text, r.text[:300])
r = anon.get(f"{ENTRIES}/{lk}", headers=proof(WRONG))
check("wrong proof: still no replies", r.status_code == 200 and r.json()["replies"] == [] and r.json()["repliesLocked"] is True, r.status_code)
r = anon.get(f"{ENTRIES}/{lk}", headers={"X-Bytelog-Access": "not a token"})
check("malformed proof: still no replies", r.status_code == 200 and r.json()["replies"] == [], r.status_code)
t = anon.get(f"{ENTRIES}/{lk}", headers=proof(LK_TOKEN)).json()
check("with the proof: every reply", {x["id"] for x in t["replies"]} == {lk_r1, lk_r2, lk_r3, lk_guest} and t["repliesLocked"] is False, t["replies"])
check("the post's author sees replies without the proof", {x["id"] for x in admin.get(f"{ENTRIES}/{lk}").json()["replies"]} == {lk_r1, lk_r2, lk_r3, lk_guest})
check("the proof is not accepted in the URL", anon.get(f"{ENTRIES}/{lk}", params={"access": LK_TOKEN}).json()["replies"] == [])

r = bob.get(f"{ENTRIES}/{lk_r2}")
t = r.json()
check("locked reply permalink answers with the post", t["entry"]["id"] == lk and t["ancestors"] == [] and t["replies"] == []
      and lk_r1 not in r.text and lk_r2 not in r.text, r.text[:300])
t = alice.get(f"{ENTRIES}/{lk_r2}").json()
check("the reply's own author gets their reply", t["entry"]["id"] == lk_r2 and t["replies"] == [] and t["repliesLocked"] is True, t["entry"]["id"])
t = bob.get(f"{ENTRIES}/{lk_r1}", headers=proof(LK_TOKEN)).json()
check("reply permalink with the proof", t["entry"]["id"] == lk_r1 and [a["id"] for a in t["ancestors"]] == [lk]
      and {x["id"] for x in t["replies"]} == {lk_r2, lk_r3}, t)
r = bob.put(f"{ENTRIES}/{lk_r3}", json={"visibility": "public", "protection": prot_payload})
check("editing one's own reply needs no proof", r.status_code == 204, r.text)
check("deleting one's own reply needs no proof", bob.delete(f"{ENTRIES}/{lk_r3}").status_code == 204)

def count_in(page, eid):
    return next(x for x in page["items"] if x["id"] == eid)["replyCount"]
check("home list: no count for anonymous", count_in(anon.get(ENTRIES).json(), lk) is None)
check("home list: no count for other members", count_in(bob.get(ENTRIES).json(), lk) is None)
check("tag list: no count", count_in(anon.get(ENTRIES, params={"tag": "잠금"}).json(), lk) is None)
check("profile list: no count", count_in(anon.get(ENTRIES, params={"author": "owner", "pageSize": 50}).json(), lk) is None)
check("the author's lists keep the count", count_in(admin.get(ENTRIES).json(), lk) == 3 and count_in(admin.get(f"{ENTRIES}/mine").json(), lk) == 3)
open_post = create(admin, title="댓글 수가 보이는 글", body="공개").json()["id"]
create(alice, parentId=open_post, body="공개 댓글")
check("public posts keep their count", count_in(anon.get(ENTRIES).json(), open_post) == 1)
check("the rejected comment tag was never stored", search("잠긴댓글태그")["items"] == [])
adm = admin.get(f"{API}/api/admin/entries", params={"kind": "posts", "q": "댓글 잠긴 글"}).json()["items"]
check("admin entry list keeps the count", any(x["id"] == lk and x["replyCount"] == 2 for x in adm), adm)  # direct replies

# an admin who did not write the post sees its replies too (members may post for a moment)
cfg_lk = admin.get(f"{API}/api/admin/settings/site").json()
admin.put(f"{API}/api/admin/settings/site", json={**cfg_lk, "postPolicy": "members"})
al_token = tok()
r = alice.post(ENTRIES, json={"title": "앨리스의 보호 글", "visibility": "protected", "protection": dict(prot_payload, accessToken=al_token)})
admin.put(f"{API}/api/admin/settings/site", json=cfg_lk)
check("member's protected post", r.status_code == 201, r.text)
al_post = r.json()["id"]
al_r = bob.post(ENTRIES, json={"parentId": al_post, "protection": prot_payload}, headers=proof(al_token)).json()["id"]
check("admins see the replies without the proof", [x["id"] for x in admin.get(f"{ENTRIES}/{al_post}").json()["replies"]] == [al_r])
check("admins see the count", count_in(admin.get(ENTRIES, params={"author": "alice"}).json(), al_post) == 1
      and count_in(bob.get(ENTRIES, params={"author": "alice"}).json(), al_post) is None)

# a new password brings a new proof; turning protection off drops it
new_token = tok()
cur = {x["id"]: x for x in admin.get(f"{ENTRIES}/{lk}").json()["replies"] if not x["deleted"]}
rk_salt = base64.b64encode(os.urandom(16)).decode()
rw3 = [{"id": i, "revision": x["revision"], "visibility": x["visibility"], "protection": enc(rk_salt)} for i, x in cur.items()]
r = admin.put(f"{ENTRIES}/{lk}", json={"title": "댓글 잠긴 글", "visibility": "protected", "tags": ["잠금"],
                                        "protection": dict(enc(rk_salt), accessToken=new_token), "replies": rw3})
check("new password with a new proof", r.status_code == 204, r.text)
check("the old proof no longer opens the replies", anon.get(f"{ENTRIES}/{lk}", headers=proof(LK_TOKEN)).json()["replies"] == [])
def live_replies(t): return [x for x in t["replies"] if not x["deleted"]]  # a reply its author deleted stays as a mark
check("the new proof does", len(live_replies(anon.get(f"{ENTRIES}/{lk}", headers=proof(new_token)).json())) == 3)
r = admin.put(f"{ENTRIES}/{lk}", json={"title": "댓글 잠긴 글", "visibility": "protected", "tags": ["잠금", "그대로"],
                                        "protection": enc(rk_salt)})
check("an edit under the same key without a token keeps the proof", r.status_code == 204
      and len(live_replies(anon.get(f"{ENTRIES}/{lk}", headers=proof(new_token)).json())) == 3, r.text)

# legacy: protected before there were proofs (no token) -> nobody else until the author unlocks it
lg = create(admin, title="예전 보호 글", visibility="protected", protection=prot_payload).json()["id"]
lg_token = tok()
r = alice.post(ENTRIES, json={"parentId": lg, "protection": prot_payload}, headers=proof(lg_token))
check("legacy post: replies need the author first", r.status_code == 403, r.status_code)
lg_r = admin.post(ENTRIES, json={"parentId": lg, "protection": prot_payload}).json()["id"]
check("legacy post: the author still replies and reads", [x["id"] for x in admin.get(f"{ENTRIES}/{lg}").json()["replies"]] == [lg_r])
t = anon.get(f"{ENTRIES}/{lg}", headers=proof(lg_token)).json()
check("legacy post: no replies for anyone else, even with a token", t["replies"] == [] and t["repliesLocked"] is True)
check("legacy post: the author is told it has no proof", admin.get(f"{ENTRIES}/{lg}").json()["accessUnset"] is True
      and anon.get(f"{ENTRIES}/{lg}").json()["accessUnset"] is False)
check("only the author sets the proof", alice.put(f"{ENTRIES}/{lg}/access", json={"accessToken": lg_token}).status_code == 403)
check("the proof must be a token", admin.put(f"{ENTRIES}/{lg}/access", json={"accessToken": "short"}).status_code == 400)
check("only protected posts take a proof", admin.put(f"{ENTRIES}/{open_post}/access", json={"accessToken": lg_token}).status_code == 400)
check("the author sets the proof", admin.put(f"{ENTRIES}/{lg}/access", json={"accessToken": lg_token}).status_code == 204)
t = anon.get(f"{ENTRIES}/{lg}", headers=proof(lg_token)).json()
check("then the usual rules apply", [x["id"] for x in t["replies"]] == [lg_r] and admin.get(f"{ENTRIES}/{lg}").json()["accessUnset"] is False)
r = admin.put(f"{ENTRIES}/{lg}", json={"title": "예전 보호 글", "body": "이제 공개", "replies": [
    {"id": lg_r, "revision": 1, "visibility": "public", "body": "평문 댓글"}]})
check("turning protection off opens the replies to everyone", r.status_code == 204
      and [x["id"] for x in anon.get(f"{ENTRIES}/{lg}").json()["replies"]] == [lg_r], r.text)

# wrong proofs are limited per client; then even the right one is refused for a while
xff = {"X-Forwarded-For": f"198.51.100.{int(time.time()) % 200 + 20}"}
codes = [anon.get(f"{ENTRIES}/{lk}", headers={**proof(tok()), **xff}).status_code for _ in range(22)]
check("wrong proofs are rate-limited", codes.count(200) == 20 and codes[-1] == 429, codes)
r = anon.get(f"{ENTRIES}/{lk}", headers={**proof(new_token), **xff})
check("blocked client: even the right proof -> 429", r.status_code == 429 and r.json().get("detail") == "entry.access_throttled", r.status_code)
check("blocked client without a proof still reads the post", anon.get(f"{ENTRIES}/{lk}", headers=xff).status_code == 200)
check("other clients unaffected", len(live_replies(anon.get(f"{ENTRIES}/{lk}", headers=proof(new_token)).json())) == 3)

# link previews -------------------------------------------------------------------------------
# A local stand-in site (pages with Open Graph tags, a PNG og:image, redirects, a PDF). The API reads
# it only when the runner turned on the Development allowlist (LinkPreviews__AllowPrivateHosts=true)
# and says so with BYTELOG_SMOKE_PRIVATE_LINKS=1; otherwise loopback is refused like any private host.
import json as _json, threading, zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
LP = f"{API}/api/link-previews"
PRIVATE_LINKS = os.environ.get("BYTELOG_SMOKE_PRIVATE_LINKS") == "1"
def lp_png(w, h):
    def chunk(kind, data): return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    rows = b"".join(b"\x00" + b"\xc8\x3c\x1e" * w for _ in range(h))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
LP_PNG = lp_png(1600, 900)
lp_seen = []
lp_version = [1]
class LinkSite(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def answer(self, status, ctype, body=b"", location=None):
        self.send_response(status)
        if ctype: self.send_header("Content-Type", ctype)
        if location: self.send_header("Location", location)
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        lp_seen.append((self.path, dict(self.headers)))
        p = self.path
        if p.startswith("/page"):
            html = f"""<!doctype html><html><head><meta charset="utf-8"><title>Fallback title</title>
<meta property="og:title" content="Stand-in &amp; page"><meta property="og:description" content="Version {lp_version[0]}">
<meta property="og:site_name" content="Smoke Site"><meta property="og:image" content="/img.png"></head><body>{"x" * 5000}</body></html>"""
            return self.answer(200, "text/html; charset=utf-8", html.encode())
        if p == "/img.png": return self.answer(200, "image/png", LP_PNG)
        if p == "/file.pdf": return self.answer(200, "application/pdf", b"%PDF-1.4\n")
        if p.startswith("/hop/"):
            n = int(p.split("/")[2])
            return self.answer(302, None, location=f"/hop/{n - 1}" if n > 0 else "/page-after-hops")
        if p == "/to-metadata": return self.answer(302, None, location="http://169.254.169.254/latest/meta-data/")
        self.answer(404, "text/plain", b"no")
link_site = ThreadingHTTPServer(("127.0.0.1", 0), LinkSite)
threading.Thread(target=link_site.serve_forever, daemon=True).start()
SITE = f"http://127.0.0.1:{link_site.server_address[1]}"
def preview(url, s=admin, refresh=False):
    return s.post(LP + ("?refresh=true" if refresh else ""), json={"url": url})
def lp_detail(r):
    try: return r.json().get("detail")
    except ValueError: return None

check("link preview: anonymous -> 401", requests.post(LP, json={"url": "https://example.com/"}, headers=H).status_code == 401)
check("link preview: without X-Bytelog-Request -> 403",
      requests.post(LP, json={"url": "https://example.com/"}, cookies=admin.cookies).status_code == 403)
r = preview(f"{SITE}/page", s=alice)
check("link preview: members can't while only admins post", r.status_code == 403 and lp_detail(r) in ("entry.owner_only", "email.unverified"), r.text)
cfg_lp = admin.get(f"{API}/api/admin/settings/site").json()
admin.put(f"{API}/api/admin/settings/site", json={**cfg_lp, "postPolicy": "members"})
r = preview("http://169.254.169.254/latest/meta-data/", s=alice)
admin.put(f"{API}/api/admin/settings/site", json=cfg_lp)
check("link preview: members may when members post (metadata still refused)", r.status_code == 422 and lp_detail(r) == "link.blocked", r.text)

for bad in ["ftp://example.com/", "javascript:alert(1)", "https://user:pw@example.com/", "example.com", ""]:
    r = preview(bad)
    check(f"link preview: {bad!r} -> link.invalid_url", r.status_code == 400 and r.json().get("errors", {}).get("url") == ["link.invalid_url"], r.text)
for blocked in ["http://169.254.169.254/latest/meta-data/", "http://[fd00:ec2::254]/", "http://100.100.100.200/", "http://[::ffff:169.254.169.254]/"]:
    r = preview(blocked)
    check(f"link preview: metadata {blocked} -> link.blocked even with the allowlist", r.status_code == 422 and lp_detail(r) == "link.blocked", r.text)

if PRIVATE_LINKS:
    lp_seen.clear()
    r = preview(f"{SITE}/page#section")
    j = r.json() if r.status_code == 200 else {}
    check("link preview: OG tags read", r.status_code == 200 and j.get("url") == f"{SITE}/page" and j.get("title") == "Stand-in & page"
          and j.get("description") == "Version 1" and j.get("siteName") == "Smoke Site" and j.get("fetchedAt"), r.text)
    img = j.get("image") or {}
    check("link preview: thumbnail at most 1200 wide, aspect kept", img.get("width") == 1200 and img.get("height") == 675, img)
    check("link preview: the stand-in saw no cookies or credentials", lp_seen and all(
          not {"Cookie", "Authorization"} & set(h) and "owner" not in h.get("User-Agent", "") for _, h in lp_seen), lp_seen)
    ri = anon.get(f"{LP}/{img.get('id')}/image")
    check("link preview image: public, WebP, nosniff, sandboxed, immutable", ri.status_code == 200
          and ri.headers.get("Content-Type") == "image/webp" and ri.content[:4] == b"RIFF" and ri.content[8:12] == b"WEBP"
          and ri.headers.get("X-Content-Type-Options") == "nosniff"
          and ri.headers.get("Content-Security-Policy") == "default-src 'none'; sandbox"
          and "immutable" in ri.headers.get("Cache-Control", "") and "public" in ri.headers.get("Cache-Control", ""),
          (ri.status_code, dict(ri.headers)))
    check("link preview image: no metadata of the original (re-encoded)", b"tEXt" not in ri.content and len(ri.content) < len(LP_PNG))
    lp_seen.clear(); lp_version[0] = 2
    r2 = preview(f"{SITE}/page")
    check("link preview: cached (same fetchedAt, the site not read again)", r2.status_code == 200
          and r2.json()["fetchedAt"] == j.get("fetchedAt") and r2.json()["description"] == "Version 1" and lp_seen == [], (r2.text, lp_seen))
    r3 = preview(f"{SITE}/page", refresh=True)
    check("link preview: refresh=true reads the page again", r3.status_code == 200 and r3.json()["description"] == "Version 2"
          and r3.json()["fetchedAt"] != j.get("fetchedAt") and any(p == "/page" for p, _ in lp_seen), r3.text)
    check("link preview: an unchanged thumbnail keeps its id", (r3.json().get("image") or {}).get("id") == img.get("id"), r3.text)
    r = preview(f"{SITE}/file.pdf")
    check("link preview: not HTML -> link.not_html", r.status_code == 422 and lp_detail(r) == "link.not_html", r.text)
    r = preview(f"{SITE}/hop/2")  # 3 redirects: fine
    check("link preview: 3 redirects are followed", r.status_code == 200 and r.json()["url"] == f"{SITE}/hop/2" and r.json()["title"] == "Stand-in & page", r.text)
    r = preview(f"{SITE}/hop/3")  # 4 redirects
    check("link preview: more than 3 redirects -> link.too_many_redirects", r.status_code == 422 and lp_detail(r) == "link.too_many_redirects", r.text)
    r = preview(f"{SITE}/to-metadata")
    check("link preview: a redirect to a metadata address -> link.blocked", r.status_code == 422 and lp_detail(r) == "link.blocked", r.text)
    r = preview(f"{SITE}/missing")
    check("link preview: an error page -> link.fetch_failed", r.status_code == 502 and lp_detail(r) == "link.fetch_failed", r.text)
else:
    for blocked in [f"{SITE}/page", "http://127.0.0.1/", "http://localhost/", "http://10.0.0.1/", "http://[::1]/"]:
        r = preview(blocked)
        check(f"link preview: private {blocked} -> link.blocked", r.status_code == 422 and lp_detail(r) == "link.blocked", r.text)
check("link preview image: unknown id -> 404", anon.get(f"{LP}/00000000-0000-0000-0000-000000000000/image").status_code == 404)
link_site.shutdown()

# site icon -----------------------------------------------------------------------------------
import zlib
def png_of(w, h, rgba=(200, 60, 30, 255), idat=None):
    def chunk(t, d): return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    raw = idat if idat is not None else zlib.compress(b"".join(b"\x00" + bytes(rgba) * w for _ in range(h)))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + chunk(b"tEXt", b"Comment\x00smoke-icon-marker") + chunk(b"IDAT", raw) + chunk(b"IEND", b""))
def png_dims(b): return struct.unpack(">II", b[16:24]) if b[:8] == b"\x89PNG\r\n\x1a\n" else None
def ico_sizes(b):
    if b[:4] != b"\x00\x00\x01\x00": return None
    n = struct.unpack("<H", b[4:6])[0]
    out = []
    for i in range(n):
        w, h, _, _, planes, bpp, size, off = struct.unpack("<BBBBHHII", b[6 + 16 * i:22 + 16 * i])
        out.append((w, h, bpp, png_dims(b[off:off + size])))
    return out
ICON = f"{API}/api/site/icon"
ICON_SIZES = {"icon-32.png": 32, "icon-192.png": 192, "icon-512.png": 512, "apple-touch-icon.png": 180}
def put_icon(s, data, name="icon.png", ctype="image/png"):
    return s.put(f"{API}/api/admin/settings/site/icon", files={"file": (name, data, ctype)})
def icon_error(r): return (r.json().get("errors") or {}).get("file") if r.headers.get("Content-Type", "").startswith("application/problem+json") else None

check("site icon: built-in at first (iconVersion null)", anon.get(f"{API}/api/site").json().get("iconVersion", "missing") is None)
builtin = {n: anon.get(f"{ICON}/{n}") for n in [*ICON_SIZES, "favicon.ico"]}
check("site icon: built-in files", all(r.status_code == 200 for r in builtin.values())
      and all(png_dims(builtin[n].content) == (px, px) for n, px in ICON_SIZES.items())
      and builtin["favicon.ico"].headers.get("Content-Type") == "image/x-icon" and ico_sizes(builtin["favicon.ico"].content),
      {n: (r.status_code, r.headers.get("Content-Type")) for n, r in builtin.items()})
check("site icon: only the five names", all(anon.get(f"{ICON}/{n}").status_code == 404 for n in ["icon-64.png", "secret.key", "..%2Fsecret.key", "FAVICON.ICO"]))
r = put_icon(alice, png_of(300, 200))
check("site icon: non-admin upload -> 403", r.status_code == 403, r.status_code)
check("site icon: non-admin reset -> 403", alice.delete(f"{API}/api/admin/settings/site/icon").status_code == 403)
nobody = requests.Session(); nobody.headers.update(H)
check("site icon: anonymous upload -> 401", put_icon(nobody, png_of(300, 200)).status_code == 401)
r = put_icon(admin, b"definitely not an image, whatever the name says", "x.gif", "image/gif")
check("site icon: garbage -> icon.invalid", r.status_code == 400 and icon_error(r) == ["icon.invalid"], r.text)
r = put_icon(admin, png_of(300, 200)[:60])
check("site icon: a cut-off PNG -> icon.invalid", r.status_code == 400 and icon_error(r) == ["icon.invalid"], r.text)
r = put_icon(admin, b"BM" + os.urandom(200), "x.bmp", "image/bmp")
check("site icon: not one of the four formats -> icon.invalid", r.status_code == 400 and icon_error(r) == ["icon.invalid"], r.text)
r = put_icon(admin, png_of(40, 300))
check("site icon: under 48 px -> icon.too_small|48", r.status_code == 400 and icon_error(r) == ["icon.too_small|48"], r.text)
r = put_icon(admin, png_of(8000, 8000, idat=zlib.compress(bytes(1 << 20))))
check("site icon: 64 MP header (bomb) -> icon.too_large|8192|40", r.status_code == 400 and icon_error(r) == ["icon.too_large|8192|40"], r.text)
r = put_icon(admin, png_of(9000, 50, idat=zlib.compress(bytes(1 << 16))))
check("site icon: 9000 px wide -> icon.too_large", r.status_code == 400 and icon_error(r) == ["icon.too_large|8192|40"], r.text)
r = put_icon(admin, b"\x89PNG" + bytes(5 * 1024 * 1024))
check("site icon: over 5 MiB -> icon.file_too_large|5", r.status_code == 400 and icon_error(r) == ["icon.file_too_large|5"], r.text)
check("site icon: still built-in after refusals", anon.get(f"{API}/api/site").json().get("iconVersion") is None)

r = put_icon(admin, png_of(300, 200))
iv = r.json().get("iconVersion") if r.status_code == 200 else None
check("site icon: upload -> new version", r.status_code == 200 and iv and re.fullmatch(r"[0-9a-f]{16}", iv), r.text)
check("site icon: public settings carry the version", anon.get(f"{API}/api/site").json().get("iconVersion") == iv)
got = {n: anon.get(f"{ICON}/{n}", params={"v": iv}) for n in [*ICON_SIZES, "favicon.ico"]}
for n, px in ICON_SIZES.items():
    g = got[n]
    check(f"site icon: {n} is a {px}x{px} PNG", g.status_code == 200 and g.headers.get("Content-Type") == "image/png"
          and png_dims(g.content) == (px, px), (g.status_code, g.headers.get("Content-Type"), png_dims(g.content)))
fav = got["favicon.ico"]
check("site icon: favicon.ico holds 16/32/48 PNGs", fav.headers.get("Content-Type") == "image/x-icon"
      and ico_sizes(fav.content) == [(s_, s_, 32, (s_, s_)) for s_ in (16, 32, 48)], ico_sizes(fav.content))
check("site icon: apple-touch-icon is opaque (RGB)", got["apple-touch-icon.png"].content[25] == 2)
check("site icon: re-encoded, no metadata of the upload", all(b"smoke-icon-marker" not in g.content for g in got.values()))
check("site icon: changed from the built-in", got["favicon.ico"].content != builtin["favicon.ico"].content)
check("site icon: nosniff, sandboxed", all(g.headers.get("X-Content-Type-Options") == "nosniff"
      and g.headers.get("Content-Security-Policy") == "default-src 'none'; sandbox" for g in got.values()))
check("site icon: ?v=current -> immutable for a year", all(g.headers.get("Cache-Control") == "public, max-age=31536000, immutable" for g in got.values()),
      [g.headers.get("Cache-Control") for g in got.values()])
plain, stale = anon.get(f"{ICON}/icon-32.png"), anon.get(f"{ICON}/icon-32.png", params={"v": "0123456789abcdef"})
check("site icon: without ?v= or with another -> short cache, same bytes", all(x.headers.get("Cache-Control") == "public, max-age=300"
      and x.content == got["icon-32.png"].content for x in (plain, stale)), (plain.headers.get("Cache-Control"), stale.headers.get("Cache-Control")))
etag = got["icon-32.png"].headers.get("ETag")
r = anon.get(f"{ICON}/icon-32.png", params={"v": iv}, headers={"If-None-Match": etag})
check("site icon: ETag -> 304", bool(etag) and r.status_code == 304 and not r.content, (etag, r.status_code))
check("site icon: another ETag -> 200", anon.get(f"{ICON}/icon-32.png", headers={"If-None-Match": '"nope"'}).status_code == 200)
r = put_icon(admin, png_of(300, 200))
check("site icon: the same picture again -> the same version", r.status_code == 200 and r.json().get("iconVersion") == iv, r.text)
r = put_icon(admin, png_of(120, 400, rgba=(20, 90, 200, 128)))
iv2 = r.json().get("iconVersion") if r.status_code == 200 else None
check("site icon: another picture -> another version", iv2 and iv2 != iv, r.text)
check("site icon: an old ?v= gets the new icon, briefly cached", (lambda x: x.headers.get("Cache-Control") == "public, max-age=300"
      and x.content != got["icon-512.png"].content)(anon.get(f"{ICON}/icon-512.png", params={"v": iv})))

r = admin.delete(f"{API}/api/admin/settings/site/icon")
check("site icon: reset", r.status_code == 200 and r.json() == {"iconVersion": None}, r.text)
check("site icon: reset -> iconVersion null", anon.get(f"{API}/api/site").json().get("iconVersion") is None)
check("site icon: reset -> the built-in files again", all(anon.get(f"{ICON}/{n}").content == b.content for n, b in builtin.items()))
check("site icon: reset -> ?v= of the old version is not immutable", anon.get(f"{ICON}/favicon.ico", params={"v": iv2}).headers.get("Cache-Control") == "public, max-age=300")

# code embeds -----------------------------------------------------------------------------------
# A local stand-in for GitHub's API and raw files runs on BYTELOG_SMOKE_GIT_STANDIN (a port; the
# runner starts the API with CodeEmbeds__GitHubApi=http://127.0.0.1:<port>, CodeEmbeds__GitHubRaw=
# http://127.0.0.1:<port>/raw and LinkPreviews__AllowPrivateHosts=true). Without it only refusals
# are checked: the real github.com is never called from here.
import json as _json, threading, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
CE = f"{API}/api/code-embeds"
GIT_STANDIN = os.environ.get("BYTELOG_SMOKE_GIT_STANDIN")
CE_MAIN = "abc1234" + "0" * 32 + "1"
CE_FEAT = "fea7" + "1" * 35 + "2"
CE_TAG_OBJ = "7a9" + "3" * 37
CE_REFS = {"heads": {"main": (CE_MAIN, "commit"), "feature/deep/x": (CE_FEAT, "commit"), "feature-other": (CE_MAIN, "commit")},
           "tags": {"v1.0": (CE_TAG_OBJ, "tag")}}
CE_APP = "".join(f"line {i}\r\n" for i in range(1, 41))  # 40 lines, CRLF
CE_FILES = {(CE_MAIN, "src/app.py"): ("text/plain; charset=utf-8", CE_APP.encode()),
            (CE_FEAT, "lib/util.ts"): ("text/plain; charset=utf-8", b"export const a = 1;\nexport const b = 2;\n"),
            (CE_MAIN, "bin/logo.png"): ("application/octet-stream", b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"),
            (CE_MAIN, "big.txt"): ("text/plain; charset=utf-8", b"x" * 1100 * 1024)}
ce_hits = []
class GitStandIn(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def answer(self, status, ctype, body, extra=()):
        self.send_response(status); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body)))
        for k, v in extra: self.send_header(k, v)
        self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        path = urllib.parse.unquote(self.path.split("?")[0])
        ce_hits.append((path, dict(self.headers)))
        parts = path.strip("/").split("/")
        if parts[:3] == ["repos", "octo", "limited"]:
            return self.answer(403, "application/json", b'{"message":"API rate limit exceeded"}', [("x-ratelimit-remaining", "0")])
        if parts[:3] == ["repos", "octo", "demo"]:
            rest = parts[3:]
            if rest[:2] == ["git", "matching-refs"] and len(rest) >= 4:
                ns, prefix = rest[2], "/".join(rest[3:])
                refs = [{"ref": f"refs/{ns}/{n}", "object": {"sha": sha, "type": t}}
                        for n, (sha, t) in CE_REFS.get(ns, {}).items() if n.startswith(prefix)]
                return self.answer(200, "application/json", _json.dumps(refs).encode())
            if rest[:1] == ["commits"]:
                ref = "/".join(rest[1:])
                if self.headers.get("Accept") != "application/vnd.github.sha":
                    return self.answer(415, "application/json", b"{}")
                for sha in (CE_MAIN, CE_FEAT):
                    if len(ref) >= 7 and sha.startswith(ref): return self.answer(200, "application/vnd.github.sha", sha.encode())
                if ref in ("HEAD", "heads/main", "main", "tags/v1.0"): return self.answer(200, "application/vnd.github.sha", CE_MAIN.encode())
                return self.answer(422, "application/json", b'{"message":"No commit found for SHA"}')
        if parts[:3] == ["raw", "octo", "demo"] and len(parts) > 4:
            hit = CE_FILES.get((parts[3], "/".join(parts[4:])))
            if hit: return self.answer(200, hit[0], hit[1])
        self.answer(404, "application/json", b'{"message":"Not Found"}')

def code_embed(url, s=admin): return s.post(CE, json={"url": url})
def ce_detail(r):
    try: return r.json().get("detail")
    except ValueError: return None
GH = "https://github.com/octo/demo/blob"

check("code embed: anonymous -> 401", requests.post(CE, json={"url": f"{GH}/main/src/app.py"}, headers=H).status_code == 401)
check("code embed: without X-Bytelog-Request -> 403", requests.post(CE, json={"url": f"{GH}/main/src/app.py"}, cookies=admin.cookies).status_code == 403)
r = code_embed(f"{GH}/main/src/app.py", s=alice)
check("code embed: members can't while only admins post", r.status_code == 403 and ce_detail(r) in ("entry.owner_only", "email.unverified"), r.text)
for bad in ["http://github.com/octo/demo/blob/main/src/app.py", "https://github.com/octo/demo", "https://github.com/octo/demo/tree/main/src",
            "ftp://example.com/a.txt", "not a url", ""]:
    r = code_embed(bad)
    check(f"code embed: {bad!r} -> code.url", r.status_code == 400 and r.json().get("errors", {}).get("url") == ["code.url"], r.text)
r = code_embed("https://169.254.169.254/latest/meta-data/iam")
check("code embed: metadata address -> link.blocked", r.status_code == 422 and ce_detail(r) == "link.blocked", r.text)

if GIT_STANDIN:
    git_standin = ThreadingHTTPServer(("127.0.0.1", int(GIT_STANDIN)), GitStandIn)
    threading.Thread(target=git_standin.serve_forever, daemon=True).start()
    r = code_embed(f"{GH}/main/src/app.py#L10-L12")
    j = r.json() if r.status_code == 200 else {}
    check("code embed: blob URL resolved to its commit, pinned, with its lines", r.status_code == 200
          and (j["provider"], j["host"], j["repo"], j["path"], j["ref"], j["commit"]) == ("github", "github.com", "octo/demo", "src/app.py", "main", CE_MAIN)
          and j["url"] == f"{GH}/{CE_MAIN}/src/app.py#L10-L12" and j["lines"] == {"start": 10, "end": 12}
          and j["language"] == "python" and j["totalLines"] == 40 and j["code"] == CE_APP.replace("\r\n", "\n"), r.text)
    check("code embed: the git host saw no cookies or credentials",
          ce_hits and all(not {"Cookie", "Authorization"} & set(h) for _, h in ce_hits), ce_hits)
    raw_hits = sum(1 for p, _ in ce_hits if p.startswith("/raw/"))
    r = code_embed(f"{GH}/main/src/app.py#L35-L99")
    check("code embed: cached per commit (file not read again), range clamped to the file",
          r.status_code == 200 and r.json()["lines"] == {"start": 35, "end": 40} and r.json()["url"].endswith("#L35-L40")
          and sum(1 for p, _ in ce_hits if p.startswith("/raw/")) == raw_hits, r.text)
    r = code_embed(f"{GH}/main/src/app.py#L50")
    check("code embed: a range past the end -> no lines", r.status_code == 200 and r.json()["lines"] is None and "#" not in r.json()["url"], r.text)
    r = code_embed(f"{GH}/feature/deep/x/lib/util.ts#L2")
    j = r.json() if r.status_code == 200 else {}
    check("code embed: a branch with slashes", r.status_code == 200 and j["ref"] == "feature/deep/x" and j["commit"] == CE_FEAT
          and j["path"] == "lib/util.ts" and j["language"] == "typescript" and j["lines"] == {"start": 2, "end": 2}
          and j["url"] == f"{GH}/{CE_FEAT}/lib/util.ts#L2" and j["totalLines"] == 2, r.text)
    r = code_embed(f"{GH}/abc1234/src/app.py")
    check("code embed: a short sha", r.status_code == 200 and r.json()["ref"] == "abc1234" and r.json()["commit"] == CE_MAIN
          and r.json()["lines"] is None and r.json()["url"] == f"{GH}/{CE_MAIN}/src/app.py", r.text)
    r = code_embed(f"{GH}/v1.0/src/app.py")
    check("code embed: an annotated tag", r.status_code == 200 and r.json()["ref"] == "v1.0" and r.json()["commit"] == CE_MAIN, r.text)
    r = code_embed("https://raw.githubusercontent.com/octo/demo/main/src/app.py")
    check("code embed: raw.githubusercontent.com URL", r.status_code == 200 and r.json()["commit"] == CE_MAIN and r.json()["path"] == "src/app.py", r.text)
    for url, what in [("https://github.com/octo/missing/blob/main/a.py", "repository"), (f"{GH}/nope/src/app.py", "ref"),
                      (f"{GH}/main/src/nope.py", "file")]:
        r = code_embed(url)
        check(f"code embed: unknown {what} -> code.not_found", r.status_code == 422 and ce_detail(r) == "code.not_found", r.text)
    r = code_embed(f"{GH}/main/bin/logo.png")
    check("code embed: binary file -> code.binary", r.status_code == 422 and ce_detail(r) == "code.binary", r.text)
    r = code_embed(f"{GH}/main/big.txt")
    check("code embed: over 1 MB -> code.too_large", r.status_code == 422 and ce_detail(r) == "code.too_large", r.text)
    r = code_embed("https://github.com/octo/limited/blob/main/a.py")
    check("code embed: GitHub's rate limit -> code.rate_limited", r.status_code == 429 and ce_detail(r) == "code.rate_limited", r.text)
    git_standin.shutdown()

# video posters ---------------------------------------------------------------------------------
# A local stand-in for YouTube's thumbnails and Vimeo's oEmbed runs on BYTELOG_SMOKE_VIDEO_STANDIN (a
# port; the runner starts the API with LinkPreviews__YouTubeThumbs=http://127.0.0.1:<port>,
# LinkPreviews__VimeoOEmbed=http://127.0.0.1:<port>/api/oembed.json and
# LinkPreviews__AllowPrivateHosts=true). Without it only validation and permissions are checked:
# the real video sites are never called from here.
import json as _json, threading, zlib, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
VP = f"{API}/api/link-previews/video"
VIDEO_STANDIN = os.environ.get("BYTELOG_SMOKE_VIDEO_STANDIN")
def vp_png(w, h, rgb):
    def chunk(kind, data): return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    rows = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
VP_HQ, VP_MQ, VP_VIMEO = vp_png(480, 360, (10, 20, 30)), vp_png(320, 180, (30, 20, 10)), vp_png(1280, 720, (5, 90, 200))
vp_hits = []
class VideoStandIn(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def answer(self, status, ctype, body):
        self.send_response(status); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        vp_hits.append(self.path)
        url = urllib.parse.urlparse(self.path)
        parts = url.path.strip("/").split("/")
        if parts[0] == "vi" and len(parts) == 3:
            vid, size = parts[1], parts[2]
            if vid == "okVideo1234" or (vid == "onlyMedium1" and size == "mqdefault.jpg") or (vid == "hqIsBroken1" and size == "mqdefault.jpg"):
                return self.answer(200, "image/jpeg", VP_HQ if size == "hqdefault.jpg" else VP_MQ)
            if vid == "hqIsBroken1": return self.answer(200, "image/jpeg", b"not really a jpeg")
            return self.answer(404, "image/jpeg", VP_MQ)  # YouTube answers 404 with a grey placeholder
        if url.path == "/api/oembed.json":
            target = urllib.parse.parse_qs(url.query).get("url", [""])[0]
            port = self.server.server_address[1]
            if target == "https://vimeo.com/76979871":
                return self.answer(200, "application/json", _json.dumps({"type": "video", "thumbnail_url": f"http://127.0.0.1:{port}/vthumb/76979871.png"}).encode())
            if target == "https://vimeo.com/666":
                return self.answer(200, "application/json", _json.dumps({"type": "video", "thumbnail_url": "http://169.254.169.254/latest/meta-data/"}).encode())
            return self.answer(404, "application/json", b"{}")
        if url.path == "/vthumb/76979871.png": return self.answer(200, "image/png", VP_VIMEO)
        self.answer(404, "text/plain", b"no")

def poster(provider, vid, s=admin, refresh=False):
    return s.post(VP + ("?refresh=true" if refresh else ""), json={"provider": provider, "id": vid})
def vp_detail(r):
    try: return r.json().get("detail")
    except ValueError: return None

check("video poster: anonymous -> 401", requests.post(VP, json={"provider": "youtube", "id": "okVideo1234"}, headers=H).status_code == 401)
check("video poster: without X-Bytelog-Request -> 403",
      requests.post(VP, json={"provider": "youtube", "id": "okVideo1234"}, cookies=admin.cookies).status_code == 403)
r = poster("youtube", "okVideo1234", s=alice)
check("video poster: members can't while only admins post", r.status_code == 403 and vp_detail(r) in ("entry.owner_only", "email.unverified"), r.text)
for prov, vid in [("youtube", "short"), ("youtube", "../../etc/x"), ("youtube", "okVideo1234\n"), ("vimeo", "12ab"), ("vimeo", ""),
                  ("dailymotion", "x7tgad0"), (None, "okVideo1234")]:
    r = poster(prov, vid)
    check(f"video poster: {prov}/{vid!r} -> video.invalid", r.status_code == 400 and r.json().get("errors", {}).get("id") == ["video.invalid"], r.text)

if VIDEO_STANDIN:
    video_standin = ThreadingHTTPServer(("127.0.0.1", int(VIDEO_STANDIN)), VideoStandIn)
    threading.Thread(target=video_standin.serve_forever, daemon=True).start()
    r = poster("youtube", "okVideo1234")
    yt = r.json() if r.status_code == 200 else {}
    check("video poster: YouTube hqdefault", r.status_code == 200 and (yt.get("width"), yt.get("height")) == (480, 360) and yt.get("id"), r.text)
    ri = anon.get(f"{API}/api/link-previews/{yt.get('id')}/image")
    check("video poster: served like link-card thumbnails", ri.status_code == 200 and ri.headers.get("Content-Type") == "image/webp"
          and ri.headers.get("X-Content-Type-Options") == "nosniff" and "immutable" in ri.headers.get("Cache-Control", ""), dict(ri.headers))
    vp_hits.clear()
    r = poster("youtube", "okVideo1234")
    check("video poster: cached per video", r.status_code == 200 and r.json() == yt and vp_hits == [], (r.text, vp_hits))
    r = poster("youtube", "okVideo1234", refresh=True)
    check("video poster: refresh=true reads again, same image (deduplicated)", r.status_code == 200 and r.json() == yt and vp_hits, (r.text, vp_hits))
    r = poster("youtube", "onlyMedium1")
    check("video poster: falls back to mqdefault on 404", r.status_code == 200 and (r.json()["width"], r.json()["height"]) == (320, 180), r.text)
    r = poster("youtube", "hqIsBroken1")
    check("video poster: falls back to mqdefault when hqdefault doesn't decode", r.status_code == 200 and r.json()["width"] == 320, r.text)
    r = poster("youtube", "missingVid1")
    check("video poster: YouTube video missing -> video.not_found", r.status_code == 422 and vp_detail(r) == "video.not_found", r.text)
    r = poster("vimeo", "76979871")
    check("video poster: Vimeo via oEmbed, at most 1200 wide", r.status_code == 200 and (r.json()["width"], r.json()["height"]) == (1200, 675), r.text)
    r = poster("vimeo", "404")
    check("video poster: Vimeo video missing -> video.not_found", r.status_code == 422 and vp_detail(r) == "video.not_found", r.text)
    r = poster("vimeo", "666")
    check("video poster: oEmbed thumbnail on a metadata address -> link.blocked", r.status_code == 422 and vp_detail(r) == "link.blocked", r.text)
    video_standin.shutdown()

# post documents (format "doc") ------------------------------------------------------------------
# Block documents: validation and its error codes, the doc's files as the post's files, search and
# excerpts over the text (never the JSON), thumbnails, revisions, and comments that stay text.
# Feeds render documents in Next.js (tests/e2e/doc-view.mjs checks those).
import zlib as _zlib, json as _json
def png_bytes(w, h, shade=0):
    raw = b"".join(b"\x00" + bytes(v for x in range(w) for v in ((x * 7 + shade) & 255, (y * 5) & 255, 128)) for y in range(h))
    def chunk(t, d): return struct.pack(">I", len(d)) + t + d + struct.pack(">I", _zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", _zlib.compress(raw)) + chunk(b"IEND", b"")
def upload_bytes(s, name, data, encrypted=False):
    r = s.post(f"{API}/api/files" + ("?encrypted=true" if encrypted else ""), files={"file": (name, data)})
    assert r.status_code == 201, r.text
    return r.json()
def fref(up, data, typ): return {"id": up["id"], "name": up["name"], "type": typ, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
def para(i, *runs): return {"id": i, "type": "paragraph", "text": list(runs)}
def doc_of(*rows, refs=(), **extra): return {"v": 1, "rows": list(rows), "refs": list(refs), **extra}
def row(i, *blocks, **extra): return {"id": i, "blocks": list(blocks), **extra}
def doc_errors(r): return (r.json().get("errors") or {}).get("body") if r.status_code == 400 else r.status_code

d_png = png_bytes(320, 200)
d_img = upload_bytes(admin, "smoke.png", d_png)
d_zip = b"PK\x05\x06" + b"\x00" * 18
d_file = upload_bytes(admin, "empty.zip", d_zip)
d_doc = doc_of(
    row("r1", {"id": "h", "type": "heading", "level": 2, "text": [{"t": "문서 스모크 제목"}]}),
    row("r2", {"id": "img", "type": "image", "file": fref(d_img, d_png, "image/png"), "alt": "스모크 그림", "width": 320, "height": 200,
               "caption": [{"t": "그림 설명"}]},
        para("p1", {"t": "옆 문단 "}, {"t": "굵게", "b": True}, {"ref": "x1"}), spans=[2, 1]),
    row("r3", para("p2", {"t": "둘째 줄 아래 "}, {"t": "검색어고래", "href": "https://example.com/"})),
    row("r4", {"id": "c", "type": "code", "language": "python", "code": "print('코드도 검색')\r\n"}),
    row("r5", {"id": "f", "type": "file", "file": fref(d_file, d_zip, "application/zip"),
               "archive": {"format": "zip", "entries": [], "totalEntries": 0, "totalSize": 0}}),
    refs=[{"id": "x1", "title": "출처", "url": "https://example.org/a"}])
r = admin.post(f"{API}/api/entries", json={"title": "문서 글", "format": "doc", "body": d_doc, "tags": ["doc-smoke"], "fileIds": [d_file["id"]]})
check("doc: created from the document object", r.status_code == 201, r.text)
doc_id = r.json()["id"]
de = anon.get(f"{API}/api/entries/{doc_id}").json()["entry"]
check("doc: format doc, body is canonical JSON text", de["format"] == "doc" and de["body"].startswith('{"v":1,"rows":[\n') and "\r" not in de["body"], de["body"][:80])
check("doc: unknown fields dropped, code's CRLF folded", _json.loads(de["body"])["rows"][3]["blocks"][0]["code"] == "print('코드도 검색')")
check("doc: the post's files are the document's", sorted(f["id"] for f in de["files"]) == sorted([d_img["id"], d_file["id"]]), de["files"])
check("doc: old-style references stay empty", de["references"] == [])
r = admin.post(f"{API}/api/entries", json={"title": "문자열 문서", "format": "doc", "body": _json.dumps(doc_of(row("a", para("p", {"t": "문자열로"}))))})
check("doc: also accepted as a JSON string", r.status_code == 201, r.text)
doc_str = r.json()["id"]

bad_cases = [
    ("code-only document is empty", doc_of(row("a", {"id": "c", "type": "code", "language": "plaintext", "code": "x"})), ["doc.empty"]),
    ("wrong version", {"v": 2, "rows": [], "refs": []}, ["doc.version"]),
    ("javascript: link", doc_of(row("a", para("p", {"t": "x", "href": "javascript:alert(1)"}))), ["doc.link|rows[0].blocks[0].text[0].href"]),
    ("heading level", doc_of(row("a", {"id": "h", "type": "heading", "level": 1, "text": [{"t": "x"}]}), row("b", para("p", {"t": "y"}))), ["doc.heading_level|rows[0].blocks[0].level"]),
    ("bad embed id", doc_of(row("a", {"id": "v", "type": "video", "source": {"embed": {"provider": "youtube", "id": "short"}}})), ["doc.embed|rows[0].blocks[0].source.embed"]),
    ("file key in a plain doc", doc_of(row("a", {"id": "f", "type": "file", "file": {**fref(d_file, d_zip, "application/zip"), "key": "AAAA"}}), row("b", para("p", {"t": "y"}))), ["doc.file_key|rows[0].blocks[0].file"]),
    ("span past the end", doc_of(row("a", para("p", {"t": "x"}), para("q", {"t": "y"}), spans=[2, 1])), ["doc.invalid|layout"]),
    ("citation without reference", doc_of(row("a", para("p", {"t": "x"}, {"ref": "nope"}))), ["doc.ref|rows[0].blocks[0].text[1].ref"]),
    ("thumbnail on a paragraph", doc_of(row("a", para("p", {"t": "x"})), thumbnail="p"), ["doc.thumbnail|thumbnail"]),
    ("table not rectangular", doc_of(row("a", {"id": "t", "type": "table", "cells": [[{"text": []}, {"text": []}], [{"text": []}]]}), row("b", para("p", {"t": "y"}))), ["doc.table|rows[0].blocks[0].cells[1]"]),
]
for name, body, want in bad_cases:
    got = doc_errors(admin.post(f"{API}/api/entries", json={"title": "x", "format": "doc", "body": body}))
    check(f"doc rejects: {name}", got == want, got)
alice_png = png_bytes(16, 16, 9)
a_up = upload_bytes(alice, "alice.png", alice_png)
got = doc_errors(admin.post(f"{API}/api/entries", json={"title": "x", "format": "doc",
    "body": doc_of(row("a", {"id": "i", "type": "image", "file": fref(a_up, alice_png, "image/png"), "alt": ""}))}))
check("doc rejects: someone else's upload", got == ["doc.file|rows[0].blocks[0].file"], got)
got = doc_errors(admin.post(f"{API}/api/entries", json={"title": "x", "format": "doc",
    "body": doc_of(row("a", {"id": "i", "type": "image", "file": {**fref(d_img, d_png, "image/png"), "sha256": "0" * 64}, "alt": ""}))}))
check("doc rejects: a SHA-256 that isn't the upload's", got == ["doc.file_mismatch|rows[0].blocks[0].file"], got)
got = doc_errors(admin.post(f"{API}/api/entries", json={"title": "x", "format": "doc",
    "body": doc_of(row("a", {"id": "i", "type": "image", "file": fref(d_file, d_zip, "image/png"), "alt": ""}))}))
check("doc rejects: a zip as an image", got == ["doc.file_not_image|rows[0].blocks[0].file"], got)
r = admin.post(f"{API}/api/entries", json={"parentId": doc_id, "format": "doc", "body": doc_of(row("a", para("p", {"t": "x"})))})
check("doc rejects: comments are always text", r.status_code == 400 and r.json()["errors"].get("format") == ["doc.root_only"], r.text)
r = admin.post(f"{API}/api/entries", json={"parentId": doc_id, "body": "평범한 댓글"})
check("doc: a comment on a document post is text", r.status_code == 201 and anon.get(f"{API}/api/entries/{r.json()['id']}").json()["entry"]["format"] == "text")
check("doc: text posts stay text", anon.get(f"{API}/api/entries/{pub}").json()["entry"]["format"] == "text")

hits = [h["id"] for h in search("검색어고래")["items"]]
check("doc search: finds a word in the document", doc_id in hits, hits)
check("doc search: finds code text", doc_id in [h["id"] for h in search("코드도")["items"]])
check("doc search: never the JSON around it", doc_id not in [h["id"] for h in search("paragraph")["items"]] and doc_id not in [h["id"] for h in search('"rows"')["items"]])
snip = next((h for h in search("검색어고래")["items"] if h["id"] == doc_id), {}).get("snippet", "")
check("doc search: snippet is text", "검색어고래" in snip and "{" not in snip, snip)
item = next(e for e in anon.get(f"{API}/api/entries", params={"tag": "doc-smoke"}).json()["items"] if e["id"] == doc_id)
check("doc list: the excerpt is the prose only (no heading, caption, code or file name)",
      item["excerpt"] == "옆 문단 굵게\n\n둘째 줄 아래 검색어고래", item["excerpt"][:120])
th = item["thumbnail"]
check("doc list: thumbnail of the first image", th and th["url"].startswith(f"/api/entries/{doc_id}/thumbnail?v=") and th["alt"] == "스모크 그림"
      and (th["width"], th["height"]) == (320, 200) and th["video"] is False, th)
r = anon.get(f"{API}{th['url']}")
check("doc thumbnail: re-encoded image, cached for good", r.status_code == 200 and r.headers["content-type"] in ("image/webp", "image/jpeg")
      and "immutable" in r.headers.get("cache-control", "") and r.headers.get("x-content-type-options") == "nosniff", r.headers)
r = anon.get(f"{API}{th['url']}&size=large")
check("doc thumbnail: large size for link previews", r.status_code == 200)
check("doc: the entry carries its thumbnail too", anon.get(f"{API}/api/entries/{doc_id}").json()["entry"]["thumbnail"]["url"] == th["url"])
check("doc: no images, no thumbnail", anon.get(f"{API}/api/entries/{doc_str}").json()["entry"]["thumbnail"] is None)

# Revisions: a delta per edit, the text diffable, an old version restorable.
d2 = _json.loads(de["body"])
d2["rows"][2]["blocks"][0]["text"][0]["t"] = "바뀐 둘째 줄 "
r = admin.put(f"{API}/api/entries/{doc_id}", json={"title": "문서 글", "format": "doc", "body": d2, "tags": ["doc-smoke"]})
check("doc: edited", r.status_code == 204, r.text)
revs = admin.get(f"{API}/api/entries/{doc_id}/revisions").json()
check("doc revisions: two", [x["revision"] for x in revs] == [2, 1], revs)
r1 = admin.get(f"{API}/api/entries/{doc_id}/revisions/1").json()
check("doc revisions: the old version comes back whole, as a document", r1["format"] == "doc" and "둘째 줄 아래" in r1["body"] and _json.loads(r1["body"])["v"] == 1)
check("doc: thumbnail kept across a text edit", anon.get(f"{API}/api/entries/{doc_id}").json()["entry"]["thumbnail"]["url"] == th["url"])
r = admin.post(f"{API}/api/entries/{doc_id}/revisions/1/restore")
check("doc revisions: restore", r.status_code == 204 and "둘째 줄 아래" in anon.get(f"{API}/api/entries/{doc_id}").json()["entry"]["body"], r.text)

# A protected document: ciphertext only, its encrypted files listed for serving.
enc_up = upload_bytes(admin, "encrypted.bin", os.urandom(64), encrypted=True)
r = admin.post(f"{API}/api/entries", json={"title": "보호 문서", "visibility": "protected", "format": "doc", "protection": dict(enc(), accessToken=PROT_TOKEN), "fileIds": [enc_up["id"]]})
check("doc: protected document stored as ciphertext", r.status_code == 201, r.text)
pd = admin.get(f"{API}/api/entries/{r.json()['id']}").json()["entry"]
check("doc: protected document has format doc, no body, no thumbnail", pd["format"] == "doc" and pd["body"] == "" and pd["thumbnail"] is None)
prot_doc = r.json()["id"]
# A protected post's attachments (ciphertext) are handed out on the terms of its replies.
enc_url = f"{API}/api/files/{enc_up['id']}"
check("protected attachment: strangers get 404", anon.get(enc_url).status_code == 404 and alice.get(enc_url).status_code == 404)
check("protected attachment: a wrong proof gets 404", anon.get(enc_url, headers={"X-Bytelog-Access": base64.b64encode(os.urandom(32)).decode()}).status_code == 404)
check("protected attachment: with the post's proof", anon.get(enc_url, headers=PROOF).status_code == 200)
check("protected attachment: the author and admins", admin.get(enc_url).status_code == 200)

for x in (doc_id, doc_str, prot_doc):
    admin.delete(f"{API}/api/entries/{x}")
check("doc: a deleted post's thumbnail is gone", anon.get(f"{API}{th['url']}").status_code == 404)

# guestbook -------------------------------------------------------------------------------------------
# Top-level entries of their own kind: plain paragraphs and pictures (members and SNS accounts only),
# public or private. Every other block, mark and field is refused on every path content is stored by:
# a new entry, an edit, a reply (member or guest), a restored revision, a draft, a reply rewrite.
# Never in lists, feeds, search, tags or statistics. Private ones show to their author and admins.
# Closed by the admin, the guestbook and its entries are 404.
GB = f"{API}/api/guestbook"
ENT = f"{API}/api/entries"
def gb_err(r, key="body"): return (r.json().get("errors") or {}).get(key) if r.status_code == 400 else (r.status_code, r.text[:300])
def gb_text(i, *runs): return doc_of(row("r" + i, para("p" + i, *runs)))
admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": True, "providers": []})
check("guestbook: open by default", anon.get(f"{API}/api/auth/comment-options").json().get("guestbook") is True)
gbu, _ = session("gbwriter", "gbwriter-password-1")
gb_png = png_bytes(64, 48, shade=9)
gb_up = upload_bytes(gbu, "guestbook.png", gb_png)
gb_pic = {"id": "img", "type": "image", "file": fref(gb_up, gb_png, "image/png"), "alt": "방명록 사진", "width": 64, "height": 48}
gb_doc = doc_of(row("r1", para("p1", {"t": "방명록고래 첫 글"}, {"br": True}, {"t": "둘째 줄"})), row("r2", gb_pic))
r = gbu.post(GB, json={"format": "doc", "body": gb_doc})
check("guestbook: a member writes text and a picture", r.status_code == 201, r.text)
gb1 = r.json()["id"]
e = anon.get(f"{ENT}/{gb1}").json()["entry"]
check("guestbook: the entry is a guestbook document without a title", e["kind"] == "guestbook" and e["format"] == "doc"
      and e["title"] is None and e["parentId"] is None and e["thumbnail"] is None, e)
check("guestbook: its picture is served as an image", any(f["id"] == gb_up["id"] and f["contentType"] == "image/png" for f in e["files"]), e["files"])
page = anon.get(GB).json()
check("guestbook: listed newest first with its replies", page["items"][0]["entry"]["id"] == gb1 and page["items"][0]["locked"] is False
      and page["items"][0]["replies"] == [] and page["total"] >= 1, page)

# Not a post: no lists, search, tags, feeds (they read the list), admin posts, statistics.
check("guestbook: not on the front page", gb1 not in {x["id"] for x in anon.get(f"{ENT}", params={"pageSize": 50}).json()["items"]})
check("guestbook: not in its author's posts", gb1 not in {x["id"] for x in gbu.get(f"{ENT}/mine").json()["items"]})
check("guestbook: not in search", anon.get(f"{API}/api/search", params={"q": "방명록고래"}).json()["total"] == 0)
check("guestbook: no picture card for lists", anon.get(f"{API}/api/entries/{gb1}").json()["entry"]["thumbnail"] is None)
requests.post(f"{API}/api/visits", json={"path": f"/e/{gb1}"}, headers={**browser, "X-Forwarded-For": "203.0.113.90"})
check("guestbook: not among the top entries", gb1 not in {x["key"] for x in admin.get(f"{API}/api/admin/stats", params={"days": 7}).json()["topEntries"]})
check("guestbook: not among the admin's posts", gb1 not in {x["id"] for x in admin.get(f"{API}/api/admin/entries", params={"kind": "posts", "pageSize": 100}).json()["items"]})
r = admin.post(ENT, json={"title": "방명록 참조", "body": "x", "references": [{"kind": "entry", "entryId": gb1}]})
check("guestbook: posts cannot cite a guestbook entry", r.status_code == 422 and r.json().get("detail") == "reference.not_allowed", r.text)

# Blocks, marks and layout: refused, with the offending block's place.
others = {
    "heading": {"type": "heading", "level": 2, "text": [{"t": "제목"}]},
    "list": {"type": "list", "ordered": False, "items": [[{"t": "하나"}]]},
    "quote": {"type": "quote", "text": [{"t": "인용"}]},
    "divider": {"type": "divider"},
    "table": {"type": "table", "cells": [[{"text": [{"t": "칸"}]}]]},
    "math": {"type": "math", "tex": "e=mc^2"},
    "video": {"type": "video", "source": {"embed": {"provider": "youtube", "id": "dQw4w9WgXcQ"}}},
    "code": {"type": "code", "language": "plaintext", "code": "x"},
    "file": {"type": "file", "file": fref(gb_up, gb_png, "image/png")},
    "link": {"type": "link", "url": "https://example.com/"},
}
for name, block in others.items():
    r = gbu.post(GB, json={"format": "doc", "body": doc_of(row("r1", para("p1", {"t": "앞"})), row("r2", {"id": "x", **block}))})
    check(f"guestbook: a {name} block is refused", gb_err(r) == ["guestbook.block|rows[1].blocks[0]"], gb_err(r))
for mark in ("b", "i", "u", "s", "code"):
    r = gbu.post(GB, json={"format": "doc", "body": gb_text("1", {"t": "보통 "}, {"t": "꾸밈", mark: True})})
    check(f"guestbook: the {mark} mark is refused", gb_err(r) == ["guestbook.mark|rows[0].blocks[0]"], gb_err(r))
r = gbu.post(GB, json={"format": "doc", "body": gb_text("1", {"t": "링크", "href": "https://example.com/"})})
check("guestbook: links are refused", gb_err(r) == ["guestbook.link|rows[0].blocks[0]"], gb_err(r))
r = gbu.post(GB, json={"format": "doc", "body": doc_of(row("r1", para("p1", {"t": "인용"}, {"ref": "x1"})), refs=[{"id": "x1", "title": "출처"}])})
check("guestbook: citations are refused", gb_err(r) == ["guestbook.citation|rows[0].blocks[0]"], gb_err(r))
r = gbu.post(GB, json={"format": "doc", "body": doc_of(row("r1", para("p1", {"t": "글"})), refs=[{"id": "x1", "title": "출처"}])})
check("guestbook: references are refused", gb_err(r) == ["guestbook.references"], gb_err(r))
r = gbu.post(GB, json={"format": "doc", "body": doc_of(row("r1", {**gb_pic, "caption": [{"t": "캡션"}]}))})
check("guestbook: captions are refused", gb_err(r) == ["guestbook.caption|rows[0].blocks[0]"], gb_err(r))
r = gbu.post(GB, json={"format": "doc", "body": doc_of(row("r1", para("a", {"t": "왼쪽"}), para("b", {"t": "오른쪽"})))})
check("guestbook: blocks side by side are refused", gb_err(r) == ["guestbook.layout|rows[0].blocks[1]"], gb_err(r))
r = gbu.post(GB, json={"format": "doc", "body": doc_of(row("r1", gb_pic, para("a", {"t": "옆"}), spans=[2, 1]), row("r2", para("b", {"t": "아래"})))})
check("guestbook: a block over two rows is refused", (gb_err(r) or [""])[0].startswith("guestbook.layout|rows[0]"), gb_err(r))
r = gbu.post(GB, json={"format": "doc", "body": doc_of(row("r1", gb_pic), thumbnail="img")})
check("guestbook: a chosen thumbnail is refused", gb_err(r) == ["guestbook.thumbnail"], gb_err(r))

# Fields: refused by name.
fields = [("title", {"title": "제목"}, "title", "guestbook.title"), ("category", {"category": "notes"}, "category", "guestbook.category"),
          ("tags", {"tags": ["태그"]}, "tags", "guestbook.tags"), ("fileIds", {"fileIds": [gb_up["id"]]}, "fileIds", "guestbook.files"),
          ("references", {"references": [{"kind": "web", "title": "웹", "url": "https://example.com/"}]}, "references", "guestbook.references"),
          ("protection", {"protection": prot_payload}, "protection", "guestbook.protection"), ("lang", {"lang": "ko"}, "lang", "guestbook.translation"),
          ("translateTo", {"translateTo": ["en"]}, "lang", "guestbook.translation"),
          ("unlisted", {"visibility": "unlisted"}, "visibility", "guestbook.visibility"),
          ("protected", {"visibility": "protected"}, "visibility", "guestbook.visibility"),
          ("text format", {"format": "text", "body": "평문"}, "format", "guestbook.format"),
          ("an unknown field", {"thumbnail": "img"}, "thumbnail", "guestbook.field"), ("a parent", {"parentId": gb1}, "parentId", "guestbook.field")]
for name, extra, key, code in fields:
    r = gbu.post(GB, json={"format": "doc", "body": gb_text("1", {"t": "글"}), **extra})
    check(f"guestbook: {name} is refused", gb_err(r, key) == [code], (r.status_code, r.text[:200]))
zip_bytes = b"PK\x05\x06" + b"\x00" * 18
gb_zip = upload_bytes(gbu, "not-a-picture.zip", zip_bytes)
r = gbu.post(GB, json={"format": "doc", "body": doc_of(row("r1", {**gb_pic, "file": fref(gb_zip, zip_bytes, "image/png")}))})
check("guestbook: a file that is not a picture is refused", gb_err(r) == ["guestbook.not_image|rows[0].blocks[0].file"], gb_err(r))
check("guestbook: visitors cannot write without an account", anon.post(GB, json={"format": "doc", "body": gb_text("1", {"t": "x"})}, headers=H).status_code == 401)

# Private entries: their author and admins read them; everyone else sees who and when.
r = bob.post(GB, json={"visibility": "private", "format": "doc", "body": gb_text("1", {"t": "비밀 방명록"})})
check("guestbook: a private entry", r.status_code == 201, r.text)
gb_secret = r.json()["id"]
def gb_item(s, eid): return next((x for x in s.get(GB).json()["items"] if x["entry"]["id"] == eid), None)
it = gb_item(anon, gb_secret)
check("guestbook: a private entry is locked for visitors (author and date only)", it and it["locked"] and it["entry"]["body"] == ""
      and it["entry"]["author"]["username"] == "bob" and it["replies"] == [] and "비밀 방명록" not in anon.get(GB).text, it)
check("guestbook: and for other members", gb_item(alice, gb_secret)["locked"] is True)
check("guestbook: its author reads it", gb_item(bob, gb_secret)["locked"] is False and "비밀 방명록" in gb_item(bob, gb_secret)["entry"]["body"])
check("guestbook: admins read it", gb_item(admin, gb_secret)["locked"] is False)
check("guestbook: a private entry's page is 404 for others", anon.get(f"{ENT}/{gb_secret}").status_code == 404
      and alice.get(f"{ENT}/{gb_secret}").status_code == 404 and admin.get(f"{ENT}/{gb_secret}").status_code == 200)

# Replies: the entry endpoints, held to the same rules (admins' too).
gb_admin_up = upload_bytes(admin, "reply.png", gb_png)
r = admin.post(ENT, json={"parentId": gb1, "format": "doc", "body": doc_of(row("r1", para("p1", {"t": "관리자 답글"})),
                                                                          row("r2", {**gb_pic, "file": fref(gb_admin_up, gb_png, "image/png")}))})
check("guestbook: an admin replies with text and a picture", r.status_code == 201, r.text)
gb_reply = r.json()["id"] if r.ok else None
r = admin.post(ENT, json={"parentId": gb1, "format": "doc", "body": gb_text("1", {"t": "굵게", "b": True})})
check("guestbook: an admin's reply with a mark is refused", gb_err(r) == ["guestbook.mark|rows[0].blocks[0]"], gb_err(r))
r = admin.post(ENT, json={"parentId": gb1, "format": "doc", "body": doc_of(row("r1", {"id": "h", **others["heading"]}))})
check("guestbook: an admin's reply with a heading is refused", gb_err(r) == ["guestbook.block|rows[0].blocks[0]"], gb_err(r))
r = admin.post(ENT, json={"parentId": gb1, "body": "평문 답글"})
check("guestbook: a plain text reply is refused", gb_err(r, "format") == ["guestbook.format"], gb_err(r, "format"))
r = alice.post(ENT, json={"parentId": gb1, "format": "doc", "body": gb_text("1", {"t": "x"}), "title": "답글 제목"})
check("guestbook: a reply's title is refused", gb_err(r, "title") == ["guestbook.title"], gb_err(r, "title"))
r = admin.post(ENT, json={"parentId": gb1, "visibility": "private", "format": "doc", "body": gb_text("1", {"t": "비밀 답글"})})
gb_private_reply = r.json()["id"]
check("guestbook: a private reply shows to the entry's author and admins only",
      gb_private_reply in {x["id"] for x in gb_item(gbu, gb1)["replies"]} and gb_private_reply in {x["id"] for x in gb_item(admin, gb1)["replies"]}
      and gb_private_reply not in {x["id"] for x in gb_item(alice, gb1)["replies"]} and "비밀 답글" not in anon.get(GB).text)
check("guestbook: replies come with the entry", gb_reply in {x["id"] for x in gb_item(anon, gb1)["replies"]})
check("guestbook: replies are not comments in the admin's list", gb_reply not in
      {x["id"] for x in admin.get(f"{API}/api/admin/entries", params={"kind": "comments", "pageSize": 100}).json()["items"]})

# Guests: name and email, public, text only; the guest rate limit applies.
gxf = {**H, "X-Forwarded-For": "192.168.77.10", "User-Agent": "SmokeGuest/1.0"}
r = requests.post(f"{GB}/guest", json={"name": "나그네", "email": "visitor@example.com", "format": "doc", "body": gb_text("1", {"t": "비회원 방명록"})}, headers=gxf)
check("guestbook: a guest writes", r.status_code == 201, r.text)
gb_guest = r.json()["id"] if r.ok else None
ga = anon.get(f"{ENT}/{gb_guest}").json()["entry"]["author"]
check("guestbook: a guest is shown as 이름(a.b.*.*)", ga["name"] == "나그네(192.168.*.*)" and ga["kind"] == "guest", ga)
check("guestbook: a guest's email is never shown", "visitor@example.com" not in anon.get(GB).text)
gxf2 = {**gxf, "X-Forwarded-For": "192.168.77.11"}
r = requests.post(f"{GB}/guest", json={"name": "나그네", "email": "visitor@example.com", "format": "doc", "body": doc_of(row("r1", gb_pic))}, headers=gxf2)
check("guestbook: guests put in no pictures", gb_err(r) == ["guestbook.image|rows[0].blocks[0]"], gb_err(r))
r = requests.post(f"{GB}/guest", json={"name": "나그네", "email": "visitor@example.com", "visibility": "private", "format": "doc", "body": gb_text("1", {"t": "x"})}, headers=gxf2)
check("guestbook: guests write public only", gb_err(r, "visibility") == ["guest.visibility"], gb_err(r, "visibility"))
r = requests.post(f"{GB}/guest", json={"name": "나그네", "email": "visitor@example.com", "format": "doc", "body": gb_text("1", {"t": "x"}), "tags": ["t"]}, headers=gxf2)
check("guestbook: a guest's tags are refused", gb_err(r, "tags") == ["guestbook.tags"], gb_err(r, "tags"))
r = requests.post(f"{ENT}/guest", json={"parentId": gb1, "name": "나그네", "email": "visitor@example.com", "format": "doc", "body": gb_text("1", {"t": "비회원 답글"})}, headers=gxf2)
check("guestbook: a guest replies", r.status_code == 201, r.text)
gxf3 = {**gxf, "X-Forwarded-For": "192.168.77.12"}
r = requests.post(f"{ENT}/guest", json={"parentId": gb1, "name": "나그네", "email": "visitor@example.com", "format": "doc", "body": doc_of(row("r1", gb_pic))}, headers=gxf3)
check("guestbook: a guest's reply with a picture is refused", gb_err(r) == ["guestbook.image|rows[0].blocks[0]"], gb_err(r))
r = requests.post(f"{ENT}/guest", json={"parentId": gb1, "name": "나그네", "email": "visitor@example.com", "body": "평문"}, headers=gxf3)
check("guestbook: a guest's plain text reply is refused", gb_err(r, "format") == ["guestbook.format"], gb_err(r, "format"))
codes = [requests.post(f"{GB}/guest", json={"name": "나그네", "email": "visitor@example.com", "format": "doc", "body": gb_text("1", {"t": "또"})},
                       headers={**gxf, "X-Forwarded-For": "192.168.77.13"}).status_code for _ in range(6)]
check("guestbook: guests are rate-limited per address", codes[:5] == [201] * 5 and codes[5] == 429, codes)
admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": False, "providers": []})
r = requests.post(f"{GB}/guest", json={"name": "나그네", "email": "visitor@example.com", "format": "doc", "body": gb_text("1", {"t": "x"})},
                  headers={**gxf, "X-Forwarded-For": "192.168.77.14"})
check("guestbook: guests follow the comment settings", r.status_code == 403 and r.json().get("detail") == "guest.disabled", r.text)
admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": False, "allowGuests": True, "providers": []})
check("guestbook: members follow the comment settings", gbu.post(GB, json={"format": "doc", "body": gb_text("1", {"t": "x"})}).json().get("detail") == "comment.not_allowed")
check("guestbook: admins always write", admin.post(GB, json={"format": "doc", "body": gb_text("1", {"t": "관리자 방명록"})}).status_code == 201)
admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": True, "providers": []})

# Edits: the same rules; a guestbook thread has no replies to re-encode.
r = gbu.put(f"{ENT}/{gb1}", json={"format": "doc", "body": doc_of(row("r1", {"id": "h", **others["heading"]}))})
check("guestbook: an edit adding a heading is refused", gb_err(r) == ["guestbook.block|rows[0].blocks[0]"], gb_err(r))
r = gbu.put(f"{ENT}/{gb1}", json={"format": "doc", "body": gb_doc, "tags": ["태그"]})
check("guestbook: an edit adding tags is refused", gb_err(r, "tags") == ["guestbook.tags"], gb_err(r, "tags"))
r = gbu.put(f"{ENT}/{gb1}", json={"format": "doc", "body": gb_doc, "visibility": "protected", "protection": prot_payload})
check("guestbook: an edit to protected is refused", r.status_code == 400 and gb_err(r, "protection") == ["guestbook.protection"], r.text[:200])
r = gbu.put(f"{ENT}/{gb1}", json={"format": "doc", "body": gb_doc, "replies": [{"id": gb_reply, "revision": 1, "visibility": "public", "body": "x"}]})
check("guestbook: no reply rewrites", gb_err(r, "replies") == ["guestbook.replies"], gb_err(r, "replies"))
r = admin.put(f"{ENT}/{gb_reply}", json={"format": "doc", "body": gb_text("1", {"t": "고친 답글", "i": True})})
check("guestbook: an admin's edit with a mark is refused", gb_err(r) == ["guestbook.mark|rows[0].blocks[0]"], gb_err(r))
gb_doc2 = doc_of(row("r1", para("p1", {"t": "고친 방명록"})), row("r2", gb_pic))
check("guestbook: an edit within the rules", gbu.put(f"{ENT}/{gb1}", json={"visibility": "private", "format": "doc", "body": gb_doc2}).status_code == 204)
check("guestbook: and back to public", gbu.put(f"{ENT}/{gb1}", json={"visibility": "public", "format": "doc", "body": gb_doc2}).status_code == 204)
revs = gbu.get(f"{ENT}/{gb1}/revisions").json()
check("guestbook: revisions are kept", [x["revision"] for x in revs] == [3, 2, 1], revs)
r = gbu.post(f"{ENT}/{gb1}/revisions/1/restore")
check("guestbook: an old revision restores (checked again)", r.status_code == 204 and "방명록고래" in anon.get(f"{ENT}/{gb1}").json()["entry"]["body"], r.text)

# Drafts: the guestbook's are read and held to the rules; others stay unread.
def gb_draft(target, data, s=gbu, sealed=False, title=""):
    return s.post(f"{API}/api/drafts", json={"target": target, "title": title, "sealed": sealed, "data": data})
r = gb_draft("guestbook", {"v": 1, "visibility": "private", "doc": gb_doc})
check("guestbook drafts: a draft within the rules", r.status_code == 201, r.text)
gb_draft_id = r.json()["id"]
r = gb_draft("guestbook", {"v": 1, "visibility": "public", "doc": doc_of(row("r1", {"id": "h", **others["heading"]}))})
check("guestbook drafts: a heading is refused", gb_err(r, "data") == ["guestbook.block|rows[0].blocks[0]"], gb_err(r, "data"))
r = gbu.put(f"{API}/api/drafts/{gb_draft_id}", json={"target": "new", "title": "", "sealed": False, "data": {"v": 1, "doc": gb_text("1", {"t": "x", "b": True})}})
check("guestbook drafts: an update is checked against the stored target", gb_err(r, "data") == ["guestbook.mark|rows[0].blocks[0]"], gb_err(r, "data"))
for name, data, code in [("a title", {"v": 1, "title": "제목"}, "guestbook.title"), ("tags", {"v": 1, "tags": []}, "guestbook.tags"),
                         ("files", {"v": 1, "plainFiles": []}, "guestbook.files"), ("a category", {"v": 1, "category": ""}, "guestbook.category")]:
    r = gb_draft(f"reply:{gb1}", data)
    check(f"guestbook drafts: a reply draft with {name} is refused", gb_err(r, "data") == [code], gb_err(r, "data"))
check("guestbook drafts: sealed drafts are refused", gb_err(gb_draft(f"edit:{gb1}", {"v": 1}, sealed=True), "data") == ["guestbook.protection"])
check("guestbook drafts: a draft's title is refused", gb_err(gb_draft(f"edit:{gb1}", {"v": 1}, title="제목"), "data") == ["guestbook.title"])
check("guestbook drafts: a member's reply draft may hold a picture",
      gb_draft(f"reply:{gb1}", {"v": 1, "doc": doc_of(row("r1", gb_pic))}).status_code == 201)
check("guestbook drafts: posts' drafts stay unread", gb_draft("new", {"v": 1, "anything": [1, 2, 3]}).status_code == 201)
for d in gbu.get(f"{API}/api/drafts").json():
    gbu.delete(f"{API}/api/drafts/{d['id']}")

# Admin: the guestbook's own list (private entries readable), deletion.
items = admin.get(f"{API}/api/admin/entries", params={"kind": "guestbook", "pageSize": 100}).json()["items"]
ids = {x["id"] for x in items}
check("admin: the guestbook list has entries and replies", {gb1, gb_secret, gb_reply, gb_guest} <= ids, ids)
check("admin: a private guestbook entry is not hidden from admins", not next(x for x in items if x["id"] == gb_secret)["hidden"])
check("admin: a guest's email and address", next(x for x in items if x["id"] == gb_guest)["email"] == "visitor@example.com")
check("admin: deletes guestbook entries", admin.post(f"{API}/api/admin/entries/delete", json={"ids": [gb_guest]}).json() == 1
      and gb_item(anon, gb_guest) is None)
check("admin: deletes a private one from the guestbook page", admin.delete(f"{ENT}/{gb_secret}").status_code == 204 and gb_item(admin, gb_secret) is None)
check("guestbook: others cannot delete", alice.delete(f"{ENT}/{gb1}").status_code == 403)

# Closed: 404 everywhere, nothing written.
admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": True, "providers": [], "guestbook": False})
check("guestbook closed: the setting says so", anon.get(f"{API}/api/auth/comment-options").json()["guestbook"] is False
      and admin.get(f"{API}/api/admin/settings/comments").json()["guestbook"] is False)
check("guestbook closed: the list is 404", anon.get(GB).status_code == 404)
check("guestbook closed: its entries are 404", anon.get(f"{ENT}/{gb1}").status_code == 404 and admin.get(f"{ENT}/{gb1}").status_code == 404)
r = gbu.post(GB, json={"format": "doc", "body": gb_text("1", {"t": "x"})})
check("guestbook closed: no new entries", r.status_code == 404 and r.json().get("detail") == "guestbook.disabled", r.text)
check("guestbook closed: no replies", admin.post(ENT, json={"parentId": gb1, "format": "doc", "body": gb_text("1", {"t": "x"})}).status_code == 404)
check("guestbook closed: no edits", gbu.put(f"{ENT}/{gb1}", json={"format": "doc", "body": gb_doc}).status_code == 404)
check("guestbook closed: no restores", gbu.post(f"{ENT}/{gb1}/revisions/2/restore").status_code == 404)
check("guestbook closed: an unrelated setting change keeps it closed",
      admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": True, "providers": []}).json()["guestbook"] is False)
admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": True, "providers": [], "guestbook": True})
check("guestbook: opened again", anon.get(GB).status_code == 200 and anon.get(f"{ENT}/{gb1}").status_code == 200)
admin.put(f"{API}/api/admin/settings/comments", json={"allowMembers": True, "allowGuests": True, "providers": ["github"]})

# deleted comments: the author's mark, the admin's removal, reading and restoring them --------------
# A comment its author deletes stays as a mark ("deleted by its author"), with nothing of it shown;
# one an admin deletes goes (a mark only while replies hang under it). Its content stays for admins:
# they read it (files included) and restore it, marked as restored. A deleted post takes it all along.
E = f"{API}/api/entries"
AE = f"{API}/api/admin/entries"
def reply_of(s, post, rid): return next((x for x in s.get(f"{E}/{post}").json()["replies"] if x["id"] == rid), None)
dp = create(admin, title="삭제 흔적 시험", body="본문").json()["id"]
dfile = upload_bytes(alice, "note.txt", b"alice's attachment\n")
r = create(alice, parentId=dp, body="앨리스가 지울 댓글", fileIds=[dfile["id"]])
check("deletion: a comment with an attachment", r.status_code == 201, r.text)
dc = r.json()["id"]
check("deletion: its author deletes it", alice.delete(f"{E}/{dc}").status_code == 204)
for who, s in (("a visitor", anon), ("another member", bob), ("its author", alice), ("an admin", admin)):
    m = reply_of(s, dp, dc)
    check(f"deletion: {who} sees the author's mark, nothing of the comment", m is not None and m["deleted"] and m["deletedBy"] == "author"
          and m["body"] == "" and m["author"] is None and m["files"] == [] and not m["canDelete"], m)
check("deletion: not counted as a comment", next(x for x in anon.get(E).json()["items"] if x["id"] == dp)["replyCount"] == 0)
check("deletion: its attachment is the admin's (and its uploader's) only",
      admin.get(f"{API}/api/files/{dfile['id']}").status_code == 200 and alice.get(f"{API}/api/files/{dfile['id']}").status_code == 200
      and bob.get(f"{API}/api/files/{dfile['id']}").status_code == 404 and anon.get(f"{API}/api/files/{dfile['id']}").status_code == 404)
check("deletion: its history is gone for its author", alice.get(f"{E}/{dc}/revisions").status_code == 404)

o = admin.get(f"{AE}/{dc}/deleted").json()
check("deletion: an admin reads what it said, who wrote and who deleted it", o["entry"]["body"] == "앨리스가 지울 댓글"
      and o["entry"]["author"]["username"] == "alice" and [f["id"] for f in o["entry"]["files"]] == [dfile["id"]]
      and o["deletedBy"] == "author" and o["deletedByName"] == "앨리스" and o["restorable"] and not o["hidden"] and o["deletedAt"], o)
check("deletion: others may not read it", bob.get(f"{AE}/{dc}/deleted").status_code == 403 and anon.get(f"{AE}/{dc}/deleted").status_code == 401)
live = create(bob, parentId=dp, body="살아 있는 댓글").json()["id"]
check("deletion: a live comment has no deleted content", admin.get(f"{AE}/{live}/deleted").status_code == 404)
lst = admin.get(AE, params={"kind": "comments", "deleted": "true", "pageSize": 100}).json()["items"]
mine = next((x for x in lst if x["id"] == dc), None)
check("deletion: the admin's list of deleted comments", mine is not None and mine["deletedBy"] == "author" and mine["snippet"] == "앨리스가 지울 댓글"
      and mine["deletedAt"], mine)
check("deletion: live lists leave it out", dc not in {x["id"] for x in admin.get(AE, params={"kind": "comments", "pageSize": 100}).json()["items"]})

# An admin's removal: gone without a trace, a mark only while replies hang under it.
lone = create(bob, parentId=dp, body="관리자가 지울 댓글").json()["id"]
check("deletion: an admin deletes a comment", admin.delete(f"{E}/{lone}").status_code == 204)
check("deletion: no trace of it", reply_of(anon, dp, lone) is None and reply_of(bob, dp, lone) is None)
held = create(bob, parentId=dp, body="답글이 달린 댓글").json()["id"]
under = create(alice, parentId=held, body="그 아래 답글").json()["id"]
check("deletion: the admin deletes it in bulk", admin.post(f"{AE}/delete", json={"ids": [held]}).json() == 1)
m = reply_of(anon, dp, held)
check("deletion: with replies under it, an admin's mark holds their place", m is not None and m["deletedBy"] == "admin" and m["body"] == ""
      and reply_of(anon, dp, under) is not None, m)
check("deletion: the admin's deletions are listed too", {"admin"} <= {x["deletedBy"] for x in
      admin.get(AE, params={"kind": "comments", "deleted": "true", "pageSize": 100}).json()["items"] if x["id"] in (lone, held)})

# Restoring: as it was, marked as restored; the mark stays through its author's edits.
check("deletion: only admins restore", bob.post(f"{AE}/{dc}/restore").status_code == 403 and anon.post(f"{AE}/{dc}/restore", headers=H).status_code == 401)
check("deletion: an admin restores it", admin.post(f"{AE}/{dc}/restore").status_code == 204)
m = reply_of(anon, dp, dc)
check("deletion: back as it was, marked restored", m and not m["deleted"] and m["restored"] and m["body"] == "앨리스가 지울 댓글"
      and m["author"]["username"] == "alice" and [f["id"] for f in m["files"]] == [dfile["id"]], m)
check("deletion: its attachment is everyone's again", anon.get(f"{API}/api/files/{dfile['id']}").status_code == 200)
check("deletion: its history came back with it", [x["revision"] for x in alice.get(f"{E}/{dc}/revisions").json()] == [1])
check("deletion: restoring twice is not found", admin.post(f"{AE}/{dc}/restore").status_code == 404)
check("deletion: its author edits it", alice.put(f"{E}/{dc}", json={"body": "앨리스가 고친 댓글", "fileIds": [dfile["id"]]}).status_code == 204)
check("deletion: the restored mark stays after the edit", reply_of(anon, dp, dc)["restored"] is True)
check("deletion: the admin's removal comes back too", admin.post(f"{AE}/{lone}/restore").status_code == 204 and reply_of(anon, dp, lone)["restored"])

# A deleted post takes its deleted comments along: nothing to read, restore or download, even for admins.
dp2 = create(admin, title="통째로 지울 글", body="본문").json()["id"]
dfile2 = upload_bytes(alice, "note2.txt", b"second\n")
dc2 = create(alice, parentId=dp2, body="글과 함께 사라질 댓글", fileIds=[dfile2["id"]]).json()["id"]
alice.delete(f"{E}/{dc2}")
admin.delete(f"{E}/{dp2}")
check("deletion: under a deleted post, nothing for admins", admin.get(f"{AE}/{dc2}/deleted").status_code == 404
      and admin.post(f"{AE}/{dc2}/restore").status_code == 404 and admin.get(f"{API}/api/files/{dfile2['id']}").status_code == 404
      and dc2 not in {x["id"] for x in admin.get(AE, params={"kind": "comments", "deleted": "true", "pageSize": 100}).json()["items"]})

# The guestbook's replies: the same.
gbe = admin.post(f"{API}/api/guestbook", json={"format": "doc", "body": gb_text("1", {"t": "삭제 시험 방명록"})}).json()["id"]
gbr = alice.post(E, json={"parentId": gbe, "format": "doc", "body": gb_text("1", {"t": "지울 방명록 답글"})}).json()["id"]
alice.delete(f"{E}/{gbr}")
gm = next(x for x in anon.get(GB).json()["items"] if x["entry"]["id"] == gbe)["replies"]
check("deletion: a guestbook reply its author deleted leaves the mark", [(x["id"], x["deleted"], x["deletedBy"], x["body"]) for x in gm] == [(gbr, True, "author", "")], gm)
check("deletion: the admin lists, reads and restores it", gbr in {x["id"] for x in admin.get(AE, params={"kind": "guestbook", "deleted": "true"}).json()["items"]}
      and "지울 방명록 답글" in admin.get(f"{AE}/{gbr}/deleted").json()["entry"]["body"] and admin.post(f"{AE}/{gbr}/restore").status_code == 204
      and next(x for x in anon.get(GB).json()["items"] if x["entry"]["id"] == gbe)["replies"][0]["restored"] is True)
admin.delete(f"{E}/{gbe}")
admin.delete(f"{E}/{dp}")

# deleting a post: its whole thread goes ----------------------------------------------------------
# Every reply and deeper reply goes with the post, as completely: content, history, files, drafts;
# nothing left for admins to read or restore. Files nothing else uses go too, rows and bytes. When
# the runner says where (BYTELOG_SMOKE_FILES: the API's Files:Path; BYTELOG_SMOKE_DB: its database,
# read through the compose file's postgres), the bytes on disk and the rows are checked as well.
import subprocess
SMOKE_FILES = os.environ.get("BYTELOG_SMOKE_FILES")
SMOKE_DB = os.environ.get("BYTELOG_SMOKE_DB")
COMPOSE = os.environ.get("BYTELOG_SMOKE_COMPOSE") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "compose.yaml")
def on_disk(fid):
    n = fid.replace("-", "")
    return os.path.exists(os.path.join(SMOKE_FILES, n[:2], n[2:4], n))
def sql(q):
    return subprocess.run(["docker", "compose", "-f", COMPOSE, "exec", "-T", "postgres", "psql", "-U", "bytelog", "-d", SMOKE_DB, "-qAt", "-c", q],
                          capture_output=True, text=True, check=True).stdout.strip()
tp = create(admin, title="통째로 지울 글", body="글 본문", tags=["통째로"]).json()["id"]
f_only = upload_bytes(alice, "only.txt", b"only in this thread\n")
f_old = upload_bytes(alice, "old.txt", b"only in an old version\n")
f_shared = upload_bytes(alice, "shared.txt", b"also elsewhere\n")
tr = create(alice, parentId=tp, body="첫 댓글", fileIds=[f_old["id"]]).json()["id"]
check("purge: a comment edited (its old version shows another file)", alice.put(f"{E}/{tr}", json={"body": "고친 댓글", "fileIds": [f_only["id"], f_shared["id"]]}).status_code == 204)
tdeep = create(bob, parentId=tr, body="대댓글").json()["id"]
twd = create(bob, parentId=tp, body="bob이 지운 댓글").json()["id"]
bob.delete(f"{E}/{twd}")
keep = create(alice, parentId=pub, body="다른 글에서도 쓰는 파일", fileIds=[f_shared["id"]]).json()["id"]
alice.post(f"{API}/api/drafts", json={"target": f"reply:{tr}", "title": "", "sealed": False, "data": {"v": 1, "body": "답글 임시저장"}})
thread_ids = [tp, tr, tdeep, twd]
if SMOKE_DB:
    internal = sql(f"SELECT string_agg(id::text, ',') FROM entries WHERE public_id IN ({','.join(repr(x) for x in thread_ids)})")
    check("purge (db): the thread has content, history and files before", sql(f"SELECT count(*) FROM entry_revisions WHERE entry_id IN ({internal})") != "0"
          and sql(f"SELECT count(*) FROM entry_files WHERE entry_id IN ({internal})") != "0")

check("purge: the admin deletes the post", admin.delete(f"{E}/{tp}").status_code == 204)
check("purge: the post and every reply are gone, for everyone", all(s.get(f"{E}/{x}").status_code == 404 for x in thread_ids for s in (anon, admin, alice)))
check("purge: nothing left for admins to read or restore", all(admin.get(f"{AE}/{x}/deleted").status_code == 404 and admin.post(f"{AE}/{x}/restore").status_code == 404
      for x in (tr, twd)) and not {tr, twd, tdeep} & {x["id"] for x in admin.get(AE, params={"kind": "comments", "deleted": "true", "pageSize": 100}).json()["items"]})
check("purge: no history left, even for the author", alice.get(f"{E}/{tr}/revisions").status_code == 404)
check("purge: the thread's drafts are gone", not any(d["target"] == f"reply:{tr}" for d in alice.get(f"{API}/api/drafts").json()))
check("purge: files only the thread used are gone, even for their uploader",
      all(s.get(f"{API}/api/files/{f['id']}").status_code == 404 for f in (f_only, f_old) for s in (alice, admin)))
check("purge: a file another comment shows stays", anon.get(f"{API}/api/files/{f_shared['id']}").status_code == 200
      and alice.get(f"{API}/api/files/{f_shared['id']}").status_code == 200)
if SMOKE_FILES:
    check("purge (disk): their bytes are gone, the shared file's stay", not on_disk(f_only["id"]) and not on_disk(f_old["id"]) and on_disk(f_shared["id"]))
else:
    print("  (purge: BYTELOG_SMOKE_FILES not set: the files on disk are not checked)")
if SMOKE_DB:
    check("purge (db): no content, history, files, tags or references left in the thread",
          sql(f"""SELECT count(*) FROM entries WHERE id IN ({internal})
                  AND (body <> '' OR ciphertext IS NOT NULL OR deleted_at IS NULL OR deleted_by IS NOT NULL OR (parent_id IS NOT NULL AND title IS NOT NULL))""") == "0"
          and all(sql(f"SELECT count(*) FROM {t} WHERE entry_id IN ({internal})") == "0"
                  for t in ("entry_revisions", "entry_files", "entry_tags", "entry_references", "entry_translations", "entry_thumbnails"))
          and sql(f"SELECT count(*) FROM files WHERE id IN ('{f_only['id']}', '{f_old['id']}')") == "0"
          and sql(f"SELECT count(*) FROM files WHERE id = '{f_shared['id']}'") == "1" and sql("SELECT count(*) FROM file_purges") == "0")
else:
    print("  (purge: BYTELOG_SMOKE_DB not set: the rows are checked through the API only)")

# The admin's bulk delete and the guestbook do the same.
bp = create(admin, title="일괄로 지울 글", body="본문").json()["id"]
bf = upload_bytes(bob, "bulk.txt", b"bulk\n")
br = create(bob, parentId=bp, body="일괄 삭제될 댓글", fileIds=[bf["id"]]).json()["id"]
check("purge: bulk-deleting a post takes its thread", admin.post(f"{AE}/delete", json={"ids": [bp]}).json() == 1
      and bob.get(f"{E}/{br}").status_code == 404 and bob.get(f"{API}/api/files/{bf['id']}").status_code == 404)
ge = alice.post(GB, json={"format": "doc", "body": gb_text("1", {"t": "지울 방명록"})}).json()["id"]
gr = admin.post(E, json={"parentId": ge, "format": "doc", "body": gb_text("1", {"t": "방명록 답글"})}).json()["id"]
check("purge: deleting a guestbook entry takes its replies", alice.delete(f"{E}/{ge}").status_code == 204
      and admin.get(f"{E}/{gr}").status_code == 404 and admin.get(f"{AE}/{gr}/deleted").status_code == 404
      and ge not in {x["entry"]["id"] for x in anon.get(GB).json()["items"]})
admin.delete(f"{E}/{keep}")

# storage ---------------------------------------------------------------------------------------
r = admin.get(f"{API}/api/admin/storage")
st = r.json() if r.ok else {}
check("storage: admin sees the disk, bytelog's usage and the database", r.status_code == 200
      and st["disk"]["totalBytes"] > 0 and 0 <= st["disk"]["availableBytes"] <= st["disk"]["totalBytes"] and st["disk"]["mount"]
      and st["usage"]["uploads"]["count"] > 0 and st["usage"]["uploads"]["bytes"] > 0
      and st["usage"]["total"] == st["usage"]["uploads"]["bytes"] + st["usage"]["siteIcon"]["bytes"] + st["usage"]["geoIp"]["bytes"]
      and st["database"]["bytes"] > 0 and st["database"]["name"], r.text[:300])
check("storage: members and visitors get 403/401", alice.get(f"{API}/api/admin/storage").status_code == 403
      and anon.get(f"{API}/api/admin/storage").status_code == 401)

# YouTube search ----------------------------------------------------------------------------------
# A local stand-in for the YouTube Data API runs on BYTELOG_SMOKE_YOUTUBE_STANDIN (a port; the runner
# starts the API with YouTube__ApiBase=http://127.0.0.1:<port>/youtube/v3). Without it only settings,
# validation and permissions are checked: the real YouTube API is never called from here.
import json as _json, threading, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
YT = f"{API}/api/youtube"
YTS = f"{API}/api/admin/settings/youtube"
YOUTUBE_STANDIN = os.environ.get("BYTELOG_SMOKE_YOUTUBE_STANDIN")
YT_KEY = "smoke-youtube-key-123"
yt_hits = []
class YouTubeStandIn(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def answer(self, status, body):
        data = _json.dumps(body).encode()
        self.send_response(status); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(data)))
        self.end_headers(); self.wfile.write(data)
    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(url.query)
        key = self.headers.get("x-goog-api-key")
        yt_hits.append((url.path, q, key))
        if key != YT_KEY:
            return self.answer(400, {"error": {"code": 400, "status": "INVALID_ARGUMENT", "errors": [{"reason": "badRequest"}],
                                               "details": [{"reason": "API_KEY_INVALID"}]}})
        if url.path == "/youtube/v3/search":
            if q.get("q") == ["quota"]:
                return self.answer(403, {"error": {"code": 403, "errors": [{"reason": "quotaExceeded"}]}})
            page = q.get("pageToken", [None])[0]
            ids = ["smokeVideo1", "smokeVideo2"] if page is None else ["smokeVideo3"]
            return self.answer(200, {"nextPageToken": None if page else "PAGE2", "items": [
                {"id": {"kind": "youtube#video", "videoId": v}, "snippet": {"title": f"{v} &amp; title", "channelTitle": "Smoke Ch",
                                                                            "publishedAt": "2024-01-02T03:04:05Z"}} for v in ids]})
        if url.path == "/youtube/v3/videos":
            ids = q.get("id", [""])[0].split(",")
            return self.answer(200, {"items": [{"id": v, "contentDetails": {"duration": "PT1H2M3S"}, "statistics": {"viewCount": "12345"}} for v in ids]})
        return self.answer(404, {"error": {"code": 404}})

check("youtube: visitors may not search", anon.get(f"{YT}/search", params={"q": "x"}).status_code == 401)
r = alice.get(f"{YT}/search", params={"q": "x"})
check("youtube: only those who may write posts search", r.status_code == 403, (r.status_code, r.text))
check("youtube: members may not see the settings", alice.get(YTS).status_code == 403)
r = admin.get(YTS)
check("youtube: no key at first", r.status_code == 200 and r.json() == {"apiKeySet": False}, r.text)
r = admin.get(f"{YT}/status")
check("youtube: status says not configured", r.status_code == 200 and r.json() == {"configured": False}, r.text)
r = admin.get(f"{YT}/search", params={"q": "cats"})
check("youtube: search without a key -> youtube.not_configured", r.status_code == 409 and r.json().get("detail") == "youtube.not_configured", r.text)
r = admin.put(YTS, json={"apiKey": "has space"})
check("youtube: a malformed key is refused", r.status_code == 400 and r.json()["errors"]["apiKey"] == ["youtube.api_key"], r.text)
r = admin.put(YTS, json={"apiKey": YT_KEY})
check("youtube: key saved, never echoed", r.status_code == 200 and r.json() == {"apiKeySet": True} and YT_KEY not in r.text, r.text)
check("youtube: the settings never show the key", YT_KEY not in admin.get(YTS).text)
check("youtube: status says configured", admin.get(f"{YT}/status").json() == {"configured": True})
r = admin.get(f"{YT}/search", params={"q": "   "})
check("youtube: an empty query -> youtube.query", r.status_code == 400 and r.json()["errors"]["q"] == ["youtube.query"], r.text)
r = admin.get(f"{YT}/search", params={"q": "cats", "pageToken": "../x"})
check("youtube: a strange page token is refused", r.status_code == 400 and r.json()["errors"]["pageToken"] == ["youtube.query"], r.text)

if YOUTUBE_STANDIN:
    yt_standin = ThreadingHTTPServer(("127.0.0.1", int(YOUTUBE_STANDIN)), YouTubeStandIn)
    threading.Thread(target=yt_standin.serve_forever, daemon=True).start()
    r = admin.get(f"{YT}/search", params={"q": "cats"}, headers={"Accept-Language": "ja"})
    j = r.json() if r.ok else {}
    items = j.get("items", [])
    check("youtube: search through the stand-in", r.status_code == 200 and [i["id"] for i in items] == ["smokeVideo1", "smokeVideo2"]
          and items[0]["title"] == "smokeVideo1 & title" and items[0]["channel"] == "Smoke Ch" and items[0]["duration"] == 3723
          and items[0]["views"] == 12345 and items[0]["publishedAt"].startswith("2024-01-02T03:04:05") and j.get("nextPageToken") == "PAGE2",
          r.text[:400])
    search_hit = next((h for h in yt_hits if h[0] == "/youtube/v3/search"), None)
    check("youtube: search.list asked for 12 safe videos in the page's region and language", search_hit is not None
          and search_hit[1].get("part") == ["snippet"] and search_hit[1].get("type") == ["video"] and search_hit[1].get("maxResults") == ["12"]
          and search_hit[1].get("safeSearch") == ["moderate"] and search_hit[1].get("regionCode") == ["JP"]
          and search_hit[1].get("relevanceLanguage") == ["ja"] and search_hit[2] == YT_KEY and "key" not in search_hit[1], search_hit)
    videos_hit = next((h for h in yt_hits if h[0] == "/youtube/v3/videos"), None)
    check("youtube: videos.list asked for durations and views", videos_hit is not None
          and videos_hit[1].get("part") == ["contentDetails,statistics"] and videos_hit[1].get("id") == ["smokeVideo1,smokeVideo2"], videos_hit)
    before = len(yt_hits)
    r = admin.get(f"{YT}/search", params={"q": "cats"}, headers={"Accept-Language": "ja"})
    check("youtube: the same search again comes from the cache", r.status_code == 200 and len(yt_hits) == before, (len(yt_hits), before))
    r = admin.get(f"{YT}/search", params={"q": "cats", "pageToken": "PAGE2"})
    check("youtube: the next page", r.status_code == 200 and [i["id"] for i in r.json()["items"]] == ["smokeVideo3"] and r.json()["nextPageToken"] is None, r.text[:300])
    r = admin.get(f"{YT}/search", params={"q": "quota"})
    check("youtube: quota spent -> youtube.quota", r.status_code == 429 and r.json().get("detail") == "youtube.quota", r.text)
    r = admin.post(f"{YTS}/test", json={})
    check("youtube: the stored key passes the connection test", r.status_code == 204, (r.status_code, r.text))
    r = admin.post(f"{YTS}/test", json={"apiKey": "wrong-key"})
    check("youtube: a key YouTube refuses -> youtube.key_invalid", r.status_code == 502 and r.json().get("detail") == "youtube.key_invalid"
          and "wrong-key" not in r.text, r.text)
    yt_standin.shutdown()

r = admin.delete(YTS)
check("youtube: key removed", r.status_code == 200 and r.json() == {"apiKeySet": False}, r.text)
r = admin.get(f"{YT}/search", params={"q": "cats"})
check("youtube: no search after the key is gone", r.status_code == 409 and r.json().get("detail") == "youtube.not_configured", r.text)

# phone pictures: HEIC becomes JPEG (upright, no location), .mov plays as MP4 ------------------
def exif_ifd0_tags(jpeg):
    """Tags of a JPEG's EXIF IFD0 (empty without EXIF)."""
    i = 2
    while i + 4 <= len(jpeg) and jpeg[i] == 0xFF:
        marker, size = jpeg[i + 1], struct.unpack(">H", jpeg[i + 2:i + 4])[0]
        if marker == 0xE1 and jpeg[i + 4:i + 10] == b"Exif\0\0":
            t = jpeg[i + 10:i + 2 + size]
            e = "<" if t[:2] == b"II" else ">"
            ifd = struct.unpack(e + "I", t[4:8])[0]
            n = struct.unpack(e + "H", t[ifd:ifd + 2])[0]
            return {struct.unpack(e + "H", t[ifd + 2 + 12 * k:ifd + 4 + 12 * k])[0] for k in range(n)}
        if marker == 0xDA: break
        i += 2 + size
    return set()
fixtures = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "e2e", "fixtures")
with open(os.path.join(fixtures, "photo.heic"), "rb") as f: heic = f.read()
r = admin.post(f"{API}/api/files", files={"file": ("IMG_0001.HEIC", heic, "image/heic")})
up = r.json() if r.status_code == 201 else {}
check("heic: an iPhone photo is stored as JPEG", r.status_code == 201 and up.get("contentType") == "image/jpeg" and up.get("name") == "IMG_0001.jpg", r.text)
served = admin.get(f"{API}/api/files/{up.get('id')}")
check("heic: the response's size and SHA-256 are the stored JPEG's", served.content[:3] == b"\xff\xd8\xff" and up.get("size") == len(served.content)
      and up.get("sha256") == hashlib.sha256(served.content).hexdigest(), (up.get("size"), len(served.content)))
tags = exif_ifd0_tags(served.content)
check("heic: EXIF kept without GPS (no GPS IFD)", 0x010F in tags and 0x8825 not in tags and b"GPS" not in served.content, sorted(tags))
check("heic: the camera's facts come back with the upload", (up.get("exif") or {}).get("model") == "TestCam 1" and up["exif"].get("iso") == 200
      and up["exif"].get("takenAt") == "2024-05-01T12:34:56", up.get("exif"))
check("heic: served inline as a picture", served.headers.get("Content-Type") == "image/jpeg" and served.headers.get("Content-Disposition", "").startswith("inline"))
r = admin.post(f"{API}/api/files", files={"file": ("broken.heic", heic[:40] + b"\x07" * 400, "image/heic")})
check("heic: a broken one -> file.image_decode", r.status_code == 400 and r.json().get("errors", {}).get("file") == ["file.image_decode"], r.text)
r = admin.post(f"{API}/api/files?encrypted=true", files={"file": ("x", heic)})
check("heic: encrypted uploads are left as they are", r.status_code == 201 and r.json().get("contentType") == "application/octet-stream" and r.json().get("size") == len(heic), r.text)
with open(os.path.join(fixtures, "clip.mov"), "rb") as f: mov = f.read()
r = admin.post(f"{API}/api/files", files={"file": ("clip.mov", mov, "video/quicktime")})
check("mov: a QuickTime video is served as MP4", r.status_code == 201 and r.json().get("contentType") == "video/mp4", r.text)
part = admin.get(f"{API}/api/files/{r.json().get('id')}", headers={"Range": "bytes=0-99"})
check("mov: inline with ranges", part.status_code == 206 and part.headers.get("Content-Type") == "video/mp4", (part.status_code, part.headers.get("Content-Type")))

# login throttle ------------------------------------------------------------------------------
ip = {"X-Forwarded-For": f"203.0.113.{int(time.time()) % 200 + 1}"}
times = []
for i in range(5):
    t0 = time.time()
    r = requests.post(f"{API}/api/auth/login", json={"username": "owner", "password": "wrong"}, headers={**H, **ip})
    times.append(round(time.time() - t0, 1))
    check(f"failed login #{i+1} -> 401", r.status_code == 401 and r.json().get("detail") == "auth.wrong_credentials", r.status_code)
print("  delays:", times)
check("delay grows by 3s per failure", all(abs(times[i] - 3 * i) < 1.5 for i in range(5)), times)
t0 = time.time()
r = requests.post(f"{API}/api/auth/login", json={"username": "owner", "password": "correct horse battery"}, headers={**H, **ip})
check("blocked after 5 failures, even with right password -> 429 fast", r.status_code == 429 and time.time() - t0 < 1, (r.status_code, r.text))
check("Retry-After ~30 min", 1700 < int(r.headers.get("Retry-After", 0)) <= 1800, r.headers.get("Retry-After"))
check("throttle detail is a code with the seconds", r.json().get("detail") == f"auth.too_many_attempts|{r.json().get('retryAfterSeconds')}", r.text)
r = requests.post(f"{API}/api/auth/login", json={"username": "owner", "password": "correct horse battery"},
                  headers={**H, "X-Forwarded-For": "198.51.100.9"})
check("other IP unaffected", r.status_code == 200, r.status_code)
# A success takes back only its own count: signing in between guesses does not start the count over.
ip = {"X-Forwarded-For": f"203.0.114.{int(time.time()) % 200 + 1}"}
for _ in range(2):
    requests.post(f"{API}/api/auth/login", json={"username": "carol", "password": "wrong"}, headers={**H, **ip})
r = requests.post(f"{API}/api/auth/login", json={"username": "owner", "password": "correct horse battery"}, headers={**H, **ip})
check("a right password still signs in after two failures", r.status_code == 200, r.status_code)
t0 = time.time()
r = requests.post(f"{API}/api/auth/login", json={"username": "carol", "password": "wrong"}, headers={**H, **ip})
check("a sign-in between guesses keeps the earlier failures counted", r.status_code == 401 and time.time() - t0 > 4.5, round(time.time() - t0, 1))
# ...but one's own mistyped password is forgiven by one's own sign-in (also typed differently).
ip = {"X-Forwarded-For": f"203.0.115.{int(time.time()) % 200 + 1}"}
for _ in range(2):
    requests.post(f"{API}/api/auth/login", json={"username": "Owner", "password": "wrong"}, headers={**H, **ip})
r = requests.post(f"{API}/api/auth/login", json={"username": "owner", "password": "correct horse battery"}, headers={**H, **ip})
check("own two mistakes, then a sign-in", r.status_code == 200, r.status_code)
t0 = time.time()
r = requests.post(f"{API}/api/auth/login", json={"username": "owner", "password": "correct horse battery"}, headers={**H, **ip})
check("own mistakes leave no delay after signing in", r.status_code == 200 and time.time() - t0 < 1.5, round(time.time() - t0, 1))
t0 = time.time()
requests.post(f"{API}/api/auth/login", json={"username": "carol", "password": "wrong"}, headers={**H, **ip})
t1 = time.time()
r = requests.post(f"{API}/api/auth/login", json={"username": "carol", "password": "wrong"}, headers={**H, **ip})
check("a guess at another account after that starts from no delay, then grows", t1 - t0 < 1.5 and time.time() - t1 > 2.5, (round(t1 - t0, 1), round(time.time() - t1, 1)))

print(f"\n{'ALL PASSED' if fails == 0 else f'{fails} FAILED'}")
sys.exit(1 if fails else 0)
