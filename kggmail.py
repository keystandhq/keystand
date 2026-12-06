"""Read-only Gmail access for a Chrome profile: find a verification code or confirmation link that a
site just emailed, without Keystand ever holding the account's password.

This is deliberately NOT a kgstores.Store: it isn't a secret delivered to a project, it's a capability
Keystand uses on itself while running a recipe. Separate storage, separate commands, separate Keychain
service ("keystand-gmail", never "keystand"; "keyrack-gmail" read from before the rename), so it can never be confused with a tracked API key.

One-time setup (`keystand-py gmail connect <email> --client-id ... --client-secret ...`):
  - You create your own Google Cloud OAuth client (type "Desktop app" needs no redirect URI
    allowlisting; any 127.0.0.1 port works). Keystand never creates or touches that Cloud project.
  - This opens a real browser tab to Google's own consent screen. You pick the account and click
    Allow; Keystand never sees the Google password, never drives that click.
  - Scope requested: gmail.readonly only (never send, never modify, never delete).
  - The refresh token is stored in Keychain under its own service; `~/.keystand/gmail.json` keeps only
    non-secret bookkeeping (which emails are connected, when).

Day to day (`keystand-py gmail check <email> --from <sender>`):
  - Refreshes a short-lived access token (never persisted), searches for the newest matching message,
    and extracts a short verification code or the first confirmation-looking link.
  - Returns only that extracted code/link plus a short snippet for context -- never the full email body,
    never printed to a log file, same spirit as Keystand never logging a key value.
"""
import http.server
import json
import re
import secrets
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

SCOPE = "https://www.googleapis.com/auth/gmail.readonly"
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me"
SERVICE = "keystand-gmail"         # Keychain service; never shares "keystand" (the key vault's service)
OLD_SERVICES = ("keyrack-gmail",)  # before the 2026-12-06 rename: read and deleted, never written
REGISTRY = Path.home() / ".keystand" / "gmail.json"   # non-secret bookkeeping only: no tokens in here
if not REGISTRY.parent.is_dir() and (Path.home() / ".keyrack").is_dir():   # data dir not moved (yet): compat.py
    REGISTRY = Path.home() / ".keyrack" / "gmail.json"
DEFAULT_PORT = 8923

CODE_RE = re.compile(r"(?<![0-9A-Za-z])(\d[\d -]{3,9}\d)(?![0-9A-Za-z])")
LINK_RE = re.compile(r"https?://[^\s\"'<>)\]]+")
LINKY_WORDS = re.compile(r"verif|confirm|activate|click|sign.?in|magic", re.I)
CODEY_WORDS = re.compile(r"code|otp|passcode|pin\b", re.I)


class GmailError(Exception):
    pass


# ---------------------------------------------------------------- Keychain (its own service, on purpose)

def _security(args, stdin=None):
    import subprocess
    r = subprocess.run(["security", *args], input=stdin, capture_output=True, timeout=10)
    return r.returncode, r.stdout, r.stderr


def _store_secret(email: str, blob: dict):
    import binascii
    hexv = binascii.hexlify(json.dumps(blob).encode()).decode()
    cmd = (f'add-generic-password -U -s "{SERVICE}" -a "{email}" -l "keystand-gmail {email}" -X {hexv}\n').encode()
    rc, _, err = _security(["-i"], stdin=cmd)
    if rc != 0:
        raise GmailError(f"keychain write failed: {err.decode(errors='replace').strip()}")


def _read_secret(email: str) -> dict:
    for svc in (SERVICE, *OLD_SERVICES):
        rc, out, err = _security(["find-generic-password", "-s", svc, "-a", email, "-w"])
        if rc == 0:
            break
    if rc != 0:
        raise GmailError(f"no Gmail connection stored for {email} (run: keystand-py gmail connect {email} ...)")
    return json.loads(out.decode())


def _delete_secret(email: str) -> bool:
    gone = [_security(["delete-generic-password", "-s", svc, "-a", email])[0] == 0 for svc in (SERVICE, *OLD_SERVICES)]
    return any(gone)


# ---------------------------------------------------------------- non-secret bookkeeping

def _load_registry() -> dict:
    try:
        return json.loads(REGISTRY.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {"connections": {}}


def _save_registry(reg: dict):
    REGISTRY.parent.mkdir(parents=True, exist_ok=True)
    REGISTRY.write_text(json.dumps(reg, indent=2) + "\n")
    REGISTRY.chmod(0o600)


def status() -> dict:
    reg = _load_registry()
    return {"schema": "keystand.gmail.status/1", "connections": reg.get("connections", {})}


# ---------------------------------------------------------------- OAuth (loopback / "Desktop app" flow)

def _catch_redirect(port: int, expected_state: str, timeout: int) -> str:
    """Runs a one-shot local server for the OAuth redirect; returns the authorization code."""
    result = {}
    done = threading.Event()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if qs.get("error"):
                result["error"] = qs["error"][0]
            elif qs.get("state", [None])[0] != expected_state:
                result["error"] = "state mismatch (a stale or forged redirect); refusing"
            elif qs.get("code"):
                result["code"] = qs["code"][0]
            else:
                result["error"] = "no code in the redirect"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            msg = "Connected. You can close this tab." if "code" in result else f"Keystand: {result.get('error')}"
            self.wfile.write(f"<html><body style='font-family:sans-serif'>{msg}</body></html>".encode())
            done.set()

        def log_message(self, *a):   # quiet
            pass

    srv = http.server.HTTPServer(("127.0.0.1", port), Handler)
    t = threading.Thread(target=srv.handle_request, daemon=True)
    t.start()
    if not done.wait(timeout):
        srv.server_close()
        raise GmailError(f"timed out waiting for the browser redirect (after {timeout}s)")
    srv.server_close()
    if result.get("error"):
        raise GmailError(f"Google sign-in: {result['error']}")
    return result["code"]


def connect(email: str, client_id: str, client_secret: str, *, port: int = DEFAULT_PORT, timeout: int = 180,
            open_browser=webbrowser.open) -> dict:
    """One-time: real browser consent (you click Allow), then a verified, read-only refresh token stored
    in Keychain. Refuses to store anything if the account you consented as isn't the one you asked for."""
    redirect_uri = f"http://127.0.0.1:{port}/"
    state = secrets.token_urlsafe(24)
    url = AUTH_URL + "?" + urllib.parse.urlencode({
        "client_id": client_id, "redirect_uri": redirect_uri, "response_type": "code", "scope": SCOPE,
        "state": state, "access_type": "offline", "prompt": "consent", "login_hint": email,
    })
    try:
        open_browser(url)
    except Exception:
        pass
    print(f"keystand: opening your browser for Google's consent screen (sign in as {email}, read-only Gmail "
          f"access). If it didn't open: {url}")
    code = _catch_redirect(port, state, timeout)
    tok = _post(TOKEN_URL, {"code": code, "client_id": client_id, "client_secret": client_secret,
                             "redirect_uri": redirect_uri, "grant_type": "authorization_code"})
    if "refresh_token" not in tok:
        raise GmailError("Google didn't return a refresh token (consent may need prompt=consent; try again)")
    access = tok["access_token"]
    who = _get(f"{GMAIL_API}/profile", access)
    actual = (who.get("emailAddress") or "").lower()
    if actual != email.lower():
        raise GmailError(f"refusing to store: you consented as {actual or 'unknown'}, not {email}")
    _store_secret(email, {"client_id": client_id, "client_secret": client_secret, "refresh_token": tok["refresh_token"]})
    reg = _load_registry()
    reg.setdefault("connections", {})[email] = {"connectedAt": _now(), "scope": SCOPE}
    _save_registry(reg)
    return {"schema": "keystand.gmail.connect/1", "email": email, "scope": SCOPE}


def disconnect(email: str) -> bool:
    gone = _delete_secret(email)
    reg = _load_registry()
    had = reg.get("connections", {}).pop(email, None) is not None
    _save_registry(reg)
    return gone or had


def _access_token(email: str) -> str:
    saved = _read_secret(email)
    tok = _post(TOKEN_URL, {"client_id": saved["client_id"], "client_secret": saved["client_secret"],
                             "refresh_token": saved["refresh_token"], "grant_type": "refresh_token"})
    if "access_token" not in tok:
        raise GmailError(f"refresh failed: {tok.get('error_description') or tok.get('error') or tok}")
    return tok["access_token"]


# ---------------------------------------------------------------- HTTP helpers (stdlib only, no deps)

def _post(url, fields: dict) -> dict:
    data = urllib.parse.urlencode(fields).encode()
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read())
        except Exception:
            raise GmailError(f"{url}: HTTP {e.code}")


def _get(url, access_token, **params) -> dict:
    q = ("?" + urllib.parse.urlencode(params)) if params else ""
    req = urllib.request.Request(url + q, headers={"Authorization": f"Bearer {access_token}"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise GmailError(f"Gmail API {url}: HTTP {e.code} {e.read().decode(errors='replace')[:200]}")


def _now():
    import datetime
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


# ---------------------------------------------------------------- the actual "find my code" piece

def _decode_part(part) -> str:
    import base64
    data = (part.get("body") or {}).get("data")
    if not data:
        return ""
    try:
        return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4)).decode(errors="replace")
    except Exception:
        return ""


def _flatten_text(payload) -> str:
    """All text/plain + text/html parts of a Gmail message, concatenated (HTML tags left in; the
    regexes below don't care, and we never show this back, only what they extract)."""
    out = [_decode_part(payload)]
    for p in payload.get("parts") or []:
        out.append(_flatten_text(p))
    return "\n".join(x for x in out if x)


def _extract(text: str) -> dict:
    out = {}
    for m in CODE_RE.finditer(text):
        around = text[max(0, m.start() - 40):m.start()]
        digits = re.sub(r"[ -]", "", m.group(1))
        if CODEY_WORDS.search(around) and 4 <= len(digits) <= 8:
            out["code"] = digits
            break
    for m in LINK_RE.finditer(text):
        around = text[max(0, m.start() - 60):m.start()]
        if LINKY_WORDS.search(around) or LINKY_WORDS.search(m.group(0)):
            out["link"] = m.group(0)
            break
    if "link" not in out:
        m = LINK_RE.search(text)
        if m:
            out["link"] = m.group(0)
    return out


def check(email: str, *, frm: str = None, since_minutes: int = 30) -> dict:
    """Searches `email`'s inbox for the newest message (optionally from `frm`) in the last
    `since_minutes`, and returns only an extracted code/link plus a short snippet -- never the
    full body, never written to a file."""
    access = _access_token(email)
    q_parts = [f"after:{int(time.time()) - since_minutes * 60}"]
    if frm:
        q_parts.append(f"from:{frm}")
    listing = _get(f"{GMAIL_API}/messages", access, q=" ".join(q_parts), maxResults=5)
    msgs = listing.get("messages") or []
    if not msgs:
        return {"schema": "keystand.gmail.check/1", "email": email, "found": False,
                "note": f"nothing from the last {since_minutes}m" + (f" from {frm}" if frm else "")}
    full = _get(f"{GMAIL_API}/messages/{msgs[0]['id']}", access, format="full")
    headers = {h["name"].lower(): h["value"] for h in (full.get("payload") or {}).get("headers", [])}
    text = _flatten_text(full.get("payload") or {})
    found = _extract(text)
    return {"schema": "keystand.gmail.check/1", "email": email, "found": True,
            "from": headers.get("from"), "subject": headers.get("subject"), "date": headers.get("date"),
            "code": found.get("code"), "link": found.get("link"),
            "snippet": (full.get("snippet") or "")[:200]}
