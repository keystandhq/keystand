"""One sink's real lifecycle against a real tool, through KeyGal's own code paths (Flow).

Run by tests/live/test_live_sinks.py (never by default CI). Usage:

    python3 tests/live/lifecycle.py <sink> '<global sink options JSON>' [--allow-argv] < value

The fake key value arrives on stdin (the parent generated it, so it can grep our output and the
process table for it). Everything happens in a throwaway KeyGal home: config, ledger and the
`run/` temp dir; the real ~/.keygal is never read. Steps (read-capable sinks):

  status ready -> plan(--to <sink>) -> record_new (what `get` does after a mint) -> find ->
  read back (compared in-process) -> get on an empty ledger (adopt via find+read) -> get again
  (reuse via the ledger pointer) -> cleanup (what `revoke` does after the site said yes) ->
  find/read show it gone -> second delete is 'absent' -> neither ledger holds the value.

Write-only sinks: status -> deliver (Flow._deliver, the same call `get` makes) -> cleanup.

A sampler thread polls `ps` the whole time and fails the run if the value (or its hex/base64
forms) shows up in any process's argv, unless the sink is an opt-in argv sink.
Prints one JSON line per step; never prints the value. Exit 0 only if every step passed.
"""
import json
import os
import secrets as _secrets
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from kgsinks.base import InvalidIdent, Query, Secret, SinkError  # noqa: E402
from kgsinks.config import Config  # noqa: E402
from kgsinks.flow import Flow, Project, key_hint, now  # noqa: E402
from kgsinks.registry import SINKS  # noqa: E402
from kgsinks import runner as _runner  # noqa: E402
from kgsinks.runner import _forms  # noqa: E402

SITE = "kgtest"
VAR = "KGTEST_API_KEY"


class Sampler(threading.Thread):
    """Polls the process table for the value while the lifecycle runs."""

    def __init__(self, value: bytes):
        super().__init__(daemon=True)
        self.forms = [f.decode(errors="replace") for f in _forms(value)]
        self.hits, self.samples, self.stop = 0, 0, False

    def run(self):
        while not self.stop:
            try:
                out = subprocess.run(["ps", "-axww", "-o", "args="], capture_output=True, timeout=5).stdout
            except Exception:
                time.sleep(0.05)
                continue
            text = out.decode(errors="replace")
            self.samples += 1
            if any(f in text for f in self.forms):
                self.hits += 1
            time.sleep(0.02)


class AuditedRunner:
    """Wraps the real runner (kgsinks.runner.run_cli) and records every argv and child env, so a
    value on a command line is caught even when a short-lived child slips between ps samples."""

    def __init__(self, value: bytes):
        self.forms = [f.decode(errors="replace") for f in _forms(value)]
        self.calls, self.argv_hits, self.env_hits = 0, 0, 0

    def __call__(self, argv, **kw):
        self.calls += 1
        if any(f in a for a in argv for f in self.forms):
            self.argv_hits += 1
        if any(f in str(v) for v in (kw.get("env") or {}).values() for f in self.forms):
            self.env_hits += 1
        return _runner.run_cli(argv, **kw)


class Run:
    def __init__(self):
        self.failed = False

    def step(self, name, ok, detail=""):
        self.failed |= not ok
        print(json.dumps({"step": name, "ok": bool(ok), "detail": str(detail)[:300]}), flush=True)
        return ok


def lifecycle(sink, opts, value: bytes, allow_argv=False):
    run = Run()
    home = Path(tempfile.mkdtemp(prefix="kg-live-home-"))
    cls = SINKS[sink]
    data = {"version": 1, "install_salt": _secrets.token_hex(16), "sinks": {sink: dict(opts)}}
    if cls.caps.read:
        data["recovery"] = sink              # never the user's Keychain: the sink under test is the recovery store
    else:
        data["recovery"] = "secret-tool"     # only used for ordering; write-only runs bypass plan()
    if allow_argv:
        data["allow_argv_secrets"] = True
    cfg = Config(home, data=data)
    audit = AuditedRunner(value)
    flow = Flow(home, cfg=cfg, runner=audit)
    secret = Secret(value)
    sampler = Sampler(value)
    sampler.start()
    try:
        try:
            st = flow.sink(sink).status()
            run.step("status", st.ready, st.detail)
        except SinkError as e:
            run.step("status", False, e)
        if run.failed:
            return run
        if cls.caps.read:
            _read_write(run, flow, cfg, home, sink, secret)
        else:
            _write_only(run, flow, sink, secret)
    finally:
        sampler.stop = True
        sampler.join(10)
        argv_ok = cls.caps.argv_secret
        run.step("argv_clean", (sampler.hits == 0 and audit.argv_hits == 0) or argv_ok,
                 f"{audit.calls} CLI calls, {audit.argv_hits} with the value in argv; {sampler.samples} ps samples, "
                 f"{sampler.hits} with the value" + (" (opt-in argv sink)" if argv_ok else ""))
        run.step("env_clean", audit.env_hits == 0, f"{audit.env_hits} CLI calls with the value in the child env")
        leaked = []
        for f in home.rglob("*"):
            if f.is_file() and any(x in f.read_bytes() for x in _forms(value)):
                leaked.append(f.name)
        run.step("home_clean", not leaked, f"value found in {leaked}" if leaked else "no value in config/ledger/run dir")
        import shutil
        shutil.rmtree(home, ignore_errors=True)
    return run


def _read_write(run, flow, cfg, home, sink, secret):
    pl = flow.plan(SITE, to=sink)
    run.step("plan", pl.recovery == sink and pl.names() == [sink], pl.names())
    r = flow.record_new(SITE, secret, pl, Project(), VAR, source="live-test")
    kid = r.get("key_id")
    if not run.step("store", r["status"] == "ok" and kid, {k: r[k] for k in ("status", "delivered", "pending")}):
        return
    e = flow.ledger.get(kid)
    ptr = next(p for p in e["pointers"] if p["sink"] == sink)
    s = flow.sink(sink, scope=ptr.get("scope"))
    try:
        found = s.find(Query(SITE))
        run.step("find", kid in [p.get("key_id") for p in found], f"{len(found)} KeyGal item(s) for {SITE}")
    except (SinkError, InvalidIdent) as x:
        run.step("find", False, x)
    got = flow.read_key(kid)
    run.step("read", got is not None and got == secret, "value matches" if got == secret else "mismatch or unreadable")
    # `keygal get` on a machine whose ledger doesn't know the key: find + read + adopt
    flow2 = Flow(home, ledger_path=home / "ledger-adopt.json", cfg=cfg, runner=flow.runner)
    r2 = flow2.get(SITE, var=VAR, to=sink)
    run.step("get_adopt", r2["status"] == "ok" and r2["action"] == "adopted" and r2["key_id"] == kid,
             {k: r2[k] for k in ("status", "action", "error")})
    # `keygal get` again: reuse through the ledger pointer
    r3 = flow.get(SITE, var=VAR, to=sink)
    run.step("get_reuse", r3["status"] == "ok" and r3["action"] == "reused" and r3["key_id"] == kid,
             {k: r3[k] for k in ("status", "action", "error")})
    deleted, pending = flow.cleanup(kid)
    run.step("delete", not pending and [d["result"] for d in deleted] == ["deleted"], {"deleted": deleted, "pending": pending})
    try:
        found = s.find(Query(SITE))
        run.step("gone_find", kid not in [p.get("key_id") for p in found], f"{len(found)} KeyGal item(s) left for {SITE}")
    except SinkError as x:
        run.step("gone_find", x.kind == "not_found", x)
    try:
        s.read(ptr)
        run.step("gone_read", False, "still readable")
    except SinkError as x:
        run.step("gone_read", x.kind == "not_found", f"{x.kind}: {x}")
    try:
        again = s.delete(ptr, flow.ctx(e))
        run.step("delete_again", again == "absent", again)
    except SinkError as x:
        run.step("delete_again", False, f"{x.kind}: {x}")


def _write_only(run, flow, sink, secret):
    sha = secret.sha256()
    e = {"id": sha[:12], "site": SITE, "status": "active", "sha256": sha, "hint": key_hint(secret.reveal_str()),
         "createdAt": now(), "source": "live-test", "v": 2, "pointers": [], "pending": [], "var": VAR}
    with flow.ledger.edit() as entries:
        entries.append(e)
    e, delivered, pending, notes = flow._deliver(e, secret, [(sink, flow.cfg.sink_opts(sink))], Project(), VAR)
    run.step("store", delivered and not pending, {"delivered": delivered, "pending": pending})
    held = _latchkey_services(flow) if sink == "latchkey" else None
    if held is not None:
        svc = flow.cfg.sink_opts(sink).get("service") or SITE
        run.step("find", svc in held, f"latchkey auth list: {sorted(held)}")
    deleted, pending = flow.cleanup(e["id"])
    run.step("delete", not pending and len(deleted) == 1, {"deleted": deleted, "pending": pending})
    if held is not None:   # KeyGal leaves it (no marker to check); the test clears its own fake key
        s = flow.sink(sink)
        s.cli(["auth", "clear", svc], timeout=20)
        run.step("gone_find", svc not in _latchkey_services(flow), "cleared with `latchkey auth clear`")


def _latchkey_services(flow):
    r = flow.sink("latchkey").cli(["auth", "list", "--offline"], timeout=20)
    return set(r.json() or {})


def main(argv):
    sink, opts = argv[1], json.loads(argv[2] if len(argv) > 2 else "{}")
    value = sys.stdin.buffer.read().strip()
    if not value.startswith(b"kgtest_FAKE_"):
        print(json.dumps({"step": "input", "ok": False, "detail": "refusing: value must be a kgtest_FAKE_ key"}))
        return 2
    run = lifecycle(sink, opts, value, allow_argv="--allow-argv" in argv)
    return 1 if run.failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
