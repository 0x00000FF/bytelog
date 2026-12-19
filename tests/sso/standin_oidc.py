"""A stand-in OpenID Connect provider for tests (Python standard library only).

Discovery document, JWKS (a fresh RSA key each start), an authorize page with a small sign-in form
(sub / name / email, or "deny"), a token endpoint (client secret + PKCE S256) issuing an RS256 id_token,
and userinfo. Codes work once and for a minute. Not for anything but tests.

    python3 tests/sso/standin_oidc.py --port 5091 --client-id bytelog-test --client-secret s3cret
    # or: from standin_oidc import start; server = start(5091, "bytelog-test", "s3cret")
"""
import argparse, base64, hashlib, html, json, secrets, threading, time, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


# ---- RSA (PKCS #1 v1.5, SHA-256) -----------------------------------------------------------------
def _probable_prime(bits):
    small = [p for p in range(3, 2000, 2) if all(p % q for q in range(3, int(p ** 0.5) + 1, 2))]
    while True:
        n = secrets.randbits(bits) | (1 << (bits - 1)) | 1
        if any(n % p == 0 for p in small):
            continue
        d, r = n - 1, 0
        while d % 2 == 0:
            d //= 2
            r += 1
        for _ in range(40):
            x = pow(secrets.randbelow(n - 3) + 2, d, n)
            if x in (1, n - 1):
                continue
            for _ in range(r - 1):
                x = pow(x, 2, n)
                if x == n - 1:
                    break
            else:
                break
        else:
            return n


def _rsa_key(bits=2048, e=65537):
    while True:
        p, q = _probable_prime(bits // 2), _probable_prime(bits // 2)
        n, phi = p * q, (p - 1) * (q - 1)
        if p != q and n.bit_length() == bits and phi % e:
            return n, e, pow(e, -1, phi)


def _b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _int_bytes(i):
    return i.to_bytes((i.bit_length() + 7) // 8, "big")


SHA256_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


class Provider:
    def __init__(self, issuer, client_id, client_secret):
        self.issuer, self.client_id, self.client_secret = issuer, client_id, client_secret
        self.n, self.e, self.d = _rsa_key()
        self.kid = secrets.token_hex(8)
        self.codes, self.tokens = {}, {}
        self.lock = threading.Lock()

    def sign(self, claims):
        header = _b64(json.dumps({"alg": "RS256", "typ": "JWT", "kid": self.kid}).encode())
        body = _b64(json.dumps(claims).encode())
        k = (self.n.bit_length() + 7) // 8
        digest = SHA256_PREFIX + hashlib.sha256(f"{header}.{body}".encode()).digest()
        em = b"\x00\x01" + b"\xff" * (k - len(digest) - 3) + b"\x00" + digest
        sig = pow(int.from_bytes(em, "big"), self.d, self.n).to_bytes(k, "big")
        return f"{header}.{body}.{_b64(sig)}"

    def discovery(self):
        i = self.issuer
        return {
            "issuer": i, "authorization_endpoint": f"{i}/authorize", "token_endpoint": f"{i}/token",
            "userinfo_endpoint": f"{i}/userinfo", "jwks_uri": f"{i}/jwks",
            "response_types_supported": ["code"], "subject_types_supported": ["public"],
            "id_token_signing_alg_values_supported": ["RS256"], "code_challenge_methods_supported": ["S256"],
            "scopes_supported": ["openid", "profile", "email"],
            "token_endpoint_auth_methods_supported": ["client_secret_post", "client_secret_basic"],
        }

    def jwks(self):
        return {"keys": [{"kty": "RSA", "use": "sig", "alg": "RS256", "kid": self.kid,
                          "n": _b64(_int_bytes(self.n)), "e": _b64(_int_bytes(self.e))}]}


def _handler(provider):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, status, body=b"", content_type="application/json", headers=None):
            if isinstance(body, (dict, list)):
                body = json.dumps(body).encode()
            elif isinstance(body, str):
                body = body.encode()
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _form(self):
            length = int(self.headers.get("Content-Length") or 0)
            return {k: v[0] for k, v in urllib.parse.parse_qs(self.rfile.read(length).decode()).items()}

        def do_GET(self):
            url = urllib.parse.urlparse(self.path)
            q = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
            if url.path == "/.well-known/openid-configuration":
                return self._send(200, provider.discovery())
            if url.path == "/jwks":
                return self._send(200, provider.jwks())
            if url.path == "/authorize":
                if q.get("client_id") != provider.client_id or q.get("response_type") != "code" or not q.get("redirect_uri"):
                    return self._send(400, {"error": "invalid_request"})
                keep = ["client_id", "redirect_uri", "state", "nonce", "code_challenge", "code_challenge_method", "scope"]
                hidden = "".join(f'<input type="hidden" name="{k}" value="{html.escape(q.get(k, ""))}">' for k in keep)
                page = f"""<!doctype html><meta charset="utf-8"><title>Stand-in sign-in</title>
<form method="post" action="/authorize" id="signin">{hidden}
<label>Subject <input name="sub" id="sub"></label>
<label>Name <input name="name" id="name"></label>
<label>Email <input name="email" id="email"></label>
<button type="submit" name="decision" value="allow" id="allow">Continue</button>
<button type="submit" name="decision" value="deny" id="deny">Deny</button>
</form>"""
                return self._send(200, page, "text/html; charset=utf-8")
            if url.path == "/userinfo":
                auth = self.headers.get("Authorization", "")
                with provider.lock:
                    who = provider.tokens.get(auth.removeprefix("Bearer "))
                return self._send(200, who) if who else self._send(401, {"error": "invalid_token"})
            return self._send(404, {"error": "not_found"})

        def do_POST(self):
            url = urllib.parse.urlparse(self.path)
            f = self._form()
            if url.path == "/authorize":
                redirect = f.get("redirect_uri", "")
                sep = "&" if "?" in redirect else "?"
                if f.get("decision") == "deny":
                    target = f"{redirect}{sep}error=access_denied&state={urllib.parse.quote(f.get('state', ''))}"
                    return self._send(302, "", headers={"Location": target})
                code = secrets.token_urlsafe(24)
                with provider.lock:
                    provider.codes[code] = {**f, "at": time.time()}
                target = f"{redirect}{sep}code={code}&state={urllib.parse.quote(f.get('state', ''))}"
                return self._send(302, "", headers={"Location": target})
            if url.path == "/token":
                client_id, secret = f.get("client_id"), f.get("client_secret")
                auth = self.headers.get("Authorization", "")
                if auth.startswith("Basic "):
                    raw = base64.b64decode(auth[6:]).decode()
                    client_id, secret = (urllib.parse.unquote_plus(x) for x in raw.split(":", 1))
                if client_id != provider.client_id or secret != provider.client_secret:
                    return self._send(401, {"error": "invalid_client"})
                with provider.lock:
                    grant = provider.codes.pop(f.get("code", ""), None)
                if (f.get("grant_type") != "authorization_code" or not grant or time.time() - grant["at"] > 60
                        or grant["redirect_uri"] != f.get("redirect_uri") or grant["client_id"] != client_id):
                    return self._send(400, {"error": "invalid_grant"})
                if grant.get("code_challenge"):
                    verifier = f.get("code_verifier", "")
                    if _b64(hashlib.sha256(verifier.encode()).digest()) != grant["code_challenge"]:
                        return self._send(400, {"error": "invalid_grant", "error_description": "pkce"})
                now = int(time.time())
                who = {"sub": grant.get("sub") or "anonymous"}
                if grant.get("name"):
                    who["name"] = grant["name"]
                if grant.get("email"):
                    who["email"] = grant["email"]
                    who["email_verified"] = True
                claims = {"iss": provider.issuer, "aud": client_id, "iat": now, "nbf": now, "exp": now + 300, **who}
                if grant.get("nonce"):
                    claims["nonce"] = grant["nonce"]
                access = secrets.token_urlsafe(24)
                with provider.lock:
                    provider.tokens[access] = who
                return self._send(200, {"access_token": access, "token_type": "Bearer", "expires_in": 300,
                                        "id_token": provider.sign(claims), "scope": grant.get("scope", "openid")})
            return self._send(404, {"error": "not_found"})

    return Handler


def start(port, client_id, client_secret, host="localhost"):
    """Starts the provider on a background thread; returns the server (``server.shutdown()`` stops it)."""
    provider = Provider(f"http://{host}:{port}", client_id, client_secret)
    server = ThreadingHTTPServer(("127.0.0.1", port), _handler(provider))
    server.provider = provider
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=5091)
    ap.add_argument("--client-id", default="bytelog-test")
    ap.add_argument("--client-secret", default="s3cret")
    a = ap.parse_args()
    srv = start(a.port, a.client_id, a.client_secret)
    print(f"ready {srv.provider.issuer}", flush=True)
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        srv.shutdown()
