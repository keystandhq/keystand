#!/usr/bin/env python3
"""The Python suite, one `python3 -m unittest discover tests -p <file>` process per test file, several at a time.

Each process gets its own temp HOME from tests/_kg.py (never the real ~/.keystand) and its own ports, so files
don't share state. Output goes to temp files, not pipes: a test's grandchild that outlives it can't stall the run.

    python3 tools/test_py.py              every file (same tests as `python3 -m unittest discover tests`)
    python3 tools/test_py.py --quick      every file except SLOW (the dev loop)
    python3 tools/test_py.py --quick tests/test_rotate.py   ... plus the files you touched
    python3 tools/test_py.py --jobs 4     fewer at a time (default: the CPU count, at most 8)
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Left out of the quick tier (seconds from a serial run). The rules they guard are also covered by the Deno quick
# tier (flow_test, stores_core_test, helper_test, policy_test, facts_test), which runs the same cases on the port.
SLOW = {
    "test_store_contract.py": "every store's contract via fake CLIs (62 s)",
    "test_multi_machine.py": "vault facts across machines (51 s)",
    "test_flow.py": "get/revoke/sync over every store (37 s): Deno flow_test is in quick",
    "test_perms.py": "permission scopes per recipe (34 s)",
    "test_rename_compat.py": "old-name readers end to end (32 s)",
    "test_rotate.py": "rotate (27 s)",
    "test_cloudflare.py": "Cloudflare API tokens against a fake API (27 s)",
    "test_server.py": "helper HTTP handler and job flow (22 s): Deno helper_test is in quick",
    "test_init_up.py": "init/up on fixture repos (18 s)",
    "test_facts.py": "key facts (17 s): Deno facts_test is in quick",
    "test_cli_stores.py": "CLI store commands (16 s)",
    "test_onboard.py": "onboarding (13 s)",
    "test_labels.py": "labels (11 s)",
}


def main(argv):
    quick, jobs, extra = False, min(8, os.cpu_count() or 4), []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--quick":
            quick = True
        elif a in ("--jobs", "-j"):
            i += 1
            jobs = max(1, int(argv[i]))
        elif a.startswith("--jobs="):
            jobs = max(1, int(a[7:]))
        elif a.startswith("-"):
            print(f"unknown option {a}", file=sys.stderr)
            return 1
        else:
            extra.append(Path(a).name)
        i += 1
    files = sorted(p.name for p in (ROOT / "tests").glob("test_*.py"))
    if quick:
        files = [f for f in files if f not in SLOW]
    elif extra:
        files = []
    files += [f for f in extra if f not in files]
    # slowest first, so they don't start last
    files.sort(key=lambda f: (-float(re.search(r"\((\d+) s", SLOW.get(f, "(0 s")).group(1)), f))

    t0 = time.time()
    tmp = Path(tempfile.mkdtemp(prefix="keystand-pytest-"))
    pending, running, failed = list(files), [], []
    ran = 0
    while pending or running:
        while pending and len(running) < jobs:
            f = pending.pop(0)
            out = open(tmp / (f + ".txt"), "w+")
            # a TMPDIR per file, deleted when it ends: whatever a test leaves behind goes with it
            sandbox = tempfile.mkdtemp(prefix="keystand-testrun-")
            p = subprocess.Popen([sys.executable, "-m", "unittest", "discover", "tests", "-p", f], cwd=ROOT,
                                 stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                                 env={**os.environ, "TMPDIR": sandbox})
            running.append((f, p, out, time.time(), sandbox))
        for item in list(running):
            f, p, out, t, sandbox = item
            if p.poll() is None:
                continue
            running.remove(item)
            shutil.rmtree(sandbox, ignore_errors=True)
            out.seek(0)
            text = out.read()
            out.close()
            m = re.search(r"^Ran (\d+) tests?", text, re.M)
            ran += int(m.group(1)) if m else 0
            print(f"{'ok    ' if p.returncode == 0 else 'FAILED'} {time.time() - t:6.1f}s  tests/{f}", flush=True)
            if p.returncode != 0:
                failed.append((f, text))
        time.sleep(0.05)
    shutil.rmtree(tmp, ignore_errors=True)
    for f, text in failed:
        print(f"\n========== tests/{f} ==========\n{text}")
    tier = "quick tier" if quick else "selected files" if extra else "full suite"
    print(f"\npython {tier}: {len(files)} files, {ran} tests, {len(failed)} file(s) failed, "
          f"{time.time() - t0:.1f}s with {jobs} at a time"
          + (f"\nfailed: {' '.join('tests/' + f for f, _ in failed)}" if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
