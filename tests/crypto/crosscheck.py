"""Decrypts a payload sealed by frontend/src/lib/protected-crypto.ts with an independent
implementation (pyca/cryptography), proving the browser code is plain PBKDF2-SHA256 + AES-256-GCM.

    node --no-warnings tests/crypto/roundtrip.ts | tail -1 | python tests/crypto/crosscheck.py
"""
import base64
import json
import sys

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

d = json.load(sys.stdin)
b = base64.b64decode
key = PBKDF2HMAC(hashes.SHA256(), 32, b(d["salt"]), d["iterations"]).derive(d["password"].encode())
payload = json.loads(AESGCM(key).decrypt(b(d["iv"]), b(d["ciphertext"]), b"bytelog:entry:v1"))
print("decrypted with pyca/cryptography:", payload["body"])
