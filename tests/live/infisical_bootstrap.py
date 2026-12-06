"""Bootstrap a throwaway LOCAL self-hosted Infisical for the live tests (tools/live_stores.sh only).

    python3 tests/live/infisical_bootstrap.py http://127.0.0.1:<port> <out dir>

POST /api/v1/admin/bootstrap (admin user + org + an instance machine identity with a token), then
POST /api/v1/projects (default envs dev/staging/prod). Writes <out>/token (0600) and <out>/project.
The generated admin email/password are used once and never printed or stored.
"""
import json
import os
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request


def call(base, method, path, body=None, token=None):
    h = {"Content-Type": "application/json"}
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None,
                                 method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, None


def main():
    base, out = sys.argv[1].rstrip("/"), sys.argv[2]
    if urllib.parse.urlsplit(base).hostname not in ("127.0.0.1", "localhost"):
        sys.exit("refusing: only a local Infisical")
    code, d = call(base, "POST", "/api/v1/admin/bootstrap",
                   {"email": f"keystand-test-{secrets.token_hex(3)}@example.com",
                    "password": secrets.token_urlsafe(18) + "Aa1!", "organization": "kgtest"})
    if code != 200:
        sys.exit(f"bootstrap failed: HTTP {code}")
    token = d["identity"]["credentials"]["token"]
    code, p = call(base, "POST", "/api/v1/projects", {"projectName": "kgtest", "slug": "kgtest-live",
                                                      "type": "secret-manager"}, token)
    if code != 200:
        sys.exit(f"project create failed: HTTP {code}")
    fd = os.open(os.path.join(out, "token"), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(token)
    with open(os.path.join(out, "project"), "w") as f:
        f.write(p["project"]["id"])
    print("environments:", ",".join(e["slug"] for e in p["project"].get("environments") or []))


if __name__ == "__main__":
    main()
