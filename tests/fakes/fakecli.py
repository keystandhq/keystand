"""A fake for every CLI a store shells out to. Tests put wrappers named after the real tools
(security, op, bw, gh, ...) first on PATH; each wrapper runs:  python fakecli.py <state-dir> <tool> args...

It records every call (argv, stdin, env) to <state>/calls.jsonl, keeps a tiny per-tool store in
<state>/<tool>.json that mimics the real tool's behaviour and output format, and obeys a scenario
file <state>/scenario.json:  {"<tool>": {"mode": "locked|logged_out|denied|error|timeout|leak",
"match": "<substring of the joined argv, optional>"}}.
Never talks to a real vault: the store is a JSON file in a temp dir.
"""
import base64
import json
import os
import shlex
import sys
import time
import uuid

STATE, TOOL, ARGS = sys.argv[1], sys.argv[2], sys.argv[3:]
STDIN = b"" if sys.stdin is None or sys.stdin.closed else sys.stdin.buffer.read()


def load(name):
    p = os.path.join(STATE, f"{name}.json")
    return json.load(open(p)) if os.path.exists(p) else {}


def save(name, d):
    json.dump(d, open(os.path.join(STATE, f"{name}.json"), "w"), indent=1)


def record():
    with open(os.path.join(STATE, "calls.jsonl"), "a") as f:
        f.write(json.dumps({"tool": TOOL, "argv": ARGS, "stdin": STDIN.decode(errors="replace"),
                            "env": dict(os.environ)}) + "\n")


def flag(name, default=None, args=None):
    a = ARGS if args is None else args
    for i, x in enumerate(a):
        if x == name and i + 1 < len(a):
            return a[i + 1]
        if x.startswith(name + "="):
            return x.split("=", 1)[1]
    return default


def out(rc=0, stdout="", stderr=""):
    if stdout:
        sys.stdout.write(stdout if isinstance(stdout, str) else json.dumps(stdout))
    if stderr:
        sys.stderr.write(stderr)
    sys.exit(rc)


MESSAGES = {
    "security": {"locked": (36, "security: User interaction is not allowed.\n")},
    "op": {"logged_out": (1, "[ERROR] 2026/12/04 You are not currently signed in. Please run `op signin --help`\n"),
           "locked": (1, "[ERROR] authorization prompt dismissed, please try again\n")},
    "bw": {"locked": (1, "Vault is locked.\n"), "logged_out": (1, "You are not logged in.\n")},
    "doppler": {"logged_out": (1, "Doppler Error: you must provide a token\n")},
    "aws": {"logged_out": (253, "Unable to locate credentials. You can configure credentials by running \"aws configure\".\n"),
            "denied": (254, "An error occurred (AccessDeniedException) when calling the operation\n")},
    "gcloud": {"logged_out": (1, "ERROR: (gcloud) You do not currently have an active account selected. Please run: gcloud auth login\n")},
    "az": {"logged_out": (1, "ERROR: Please run 'az login' to setup account.\n")},
    "gh": {"logged_out": (1, "You are not logged into any GitHub hosts. To log in, run: gh auth login\n")},
    "vercel": {"logged_out": (1, "Error: The specified token is not valid. Use `vercel login` to generate a new token.\n")},
    "wrangler": {"logged_out": (1, "You are not authenticated. Please run `wrangler login`.\n")},
    "fly": {"logged_out": (1, "Error: no access token available. Please login with 'flyctl auth login'\n")},
}


def scenario():
    p = os.path.join(STATE, "scenario.json")
    if not os.path.exists(p):
        return
    sc = (json.load(open(p)) or {}).get(TOOL)
    if not sc or (sc.get("match") and sc["match"] not in " ".join(ARGS)):
        return
    mode = sc.get("mode")
    if mode == "timeout":
        time.sleep(60)
    if mode == "leak":   # a misbehaving tool that echoes what it was given into its error output
        out(1, STDIN.decode(errors="replace"), "error: bad value " + STDIN.decode(errors="replace") + " " + " ".join(ARGS) + "\n")
    if TOOL == "wrangler" and mode == "logged_out" and ARGS == ["whoami"]:   # real 4.33: exit 0, text only
        out(0, "Getting User settings...\nYou are not authenticated. Please run `wrangler login`.\n")
    if mode in MESSAGES.get(TOOL, {}):
        rc, msg = MESSAGES[TOOL][mode]
        out(rc, "", msg)
    if mode == "denied":
        out(1, "", "Error: permission denied\n")
    if mode in ("error", "locked", "logged_out"):
        out(1, "", f"{TOOL}: error ({mode})\n")


# ---------------- emulators ----------------
def security():
    d = load("security")
    items = d.setdefault("items", {})
    if ARGS[:1] == ["default-keychain"]:
        out(0, '    "/fake/login.keychain-db"\n')
    if ARGS[:1] == ["-i"]:
        for line in STDIN.decode().splitlines():
            tok = shlex.split(line)
            if not tok:
                continue
            if tok[0] != "add-generic-password":
                out(0, "", f"Unknown command \"{tok[0]}\"\n")
            svc, acct, hexv = flag("-s", args=tok), flag("-a", args=tok), flag("-X", args=tok)
            if not (svc and acct and hexv) or len(tok) != 12:   # exactly the options Keystand sends
                out(0, "", "add-generic-password: unexpected arguments\n")
            items[f"{svc}|{acct}"] = {"value": bytes.fromhex(hexv).decode(), "label": flag("-l", args=tok),
                                      "comment": flag("-j", args=tok)}
        save("security", d)
        out(0)
    svc, acct = flag("-s"), flag("-a")
    k = f"{svc}|{acct}"
    if ARGS[0] == "find-generic-password":
        if k not in items:
            out(44, "", "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n")
        out(0, items[k]["value"] + "\n" if "-w" in ARGS else f'keychain: "/fake"\nclass: "genp"\n    "acct"<blob>="{acct}"\n')
    if ARGS[0] == "delete-generic-password":
        if k not in items:
            out(44, "", "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n")
        del items[k]
        save("security", d)
        out(0, "password has been deleted.\n")
    out(1, "", "fake security: unsupported\n")


def _attrs(a):
    return dict(zip(a[0::2], a[1::2]))


def secret_tool():
    d = load("secret-tool")
    items = d.setdefault("items", [])
    cmd, rest = ARGS[0], ARGS[1:]
    if cmd == "store":
        label = next((x.split("=", 1)[1] for x in rest if x.startswith("--label=")), "")
        attrs = _attrs([x for x in rest if not x.startswith("--")])
        items[:] = [i for i in items if i["attrs"] != attrs] + [{"label": label, "attrs": attrs, "secret": STDIN.decode()}]
        save("secret-tool", d)
        out(0)
    flags = [x for x in rest if x.startswith("--")]
    want = _attrs([x for x in rest if not x.startswith("--")])
    hits = [i for i in items if all(i["attrs"].get(k) == v for k, v in want.items())]
    if cmd == "lookup":
        if not hits:
            out(1)
        out(0, hits[0]["secret"])
    if cmd == "search":
        so, se = "", ""
        for i in hits if "--all" in flags else hits[:1]:
            so += f"[/{uuid.uuid4().hex[:4]}]\nlabel = {i['label']}\nsecret = {i['secret']}\n"
            se += "".join(f"attribute.{k} = {v}\n" for k, v in i["attrs"].items())
        out(0, so, se)
    if cmd == "clear":
        d["items"] = [i for i in items if i not in hits]
        save("secret-tool", d)
        out(0)
    out(1, "", "fake secret-tool: unsupported\n")


def op():
    d = load("op")
    items = d.setdefault("items", {})
    vault = flag("--vault")
    # "vaults": the vaults that exist (op can't create one). Unset: every vault exists, and `vault list` shows the
    # default names plus every vault an item sits in.
    vaults = d.get("vaults")
    if ARGS[:1] == ["whoami"]:
        out(0, {"user_type": "SERVICE_ACCOUNT"})
    if ARGS[:2] == ["vault", "list"]:
        names = vaults if vaults is not None else \
            sorted({"Keystand", "Keyrack", "KeyGal"} | {it["vault"] for it in items.values()})
        out(0, [{"id": f"v{i:025d}", "name": n, "content_version": 1} for i, n in enumerate(names)])
    if vaults is not None and vault is not None and vault not in vaults:
        out(1, "", f'[ERROR] 2026/12/04 "{vault}" isn\'t a vault in this account. Specify the vault with its UUID or name.\n')
    if ARGS[:2] == ["item", "list"]:
        tag = flag("--tags")
        out(0, [{"id": i, "title": it["title"], "tags": it["tags"], "vault": {"name": it["vault"]}}
                for i, it in items.items() if it["vault"] == vault and (not tag or tag in it["tags"])])
    if ARGS[:2] == ["item", "create"]:
        assert ARGS[-1] == "-", "template must come from stdin"
        t = json.loads(STDIN)
        iid = uuid.uuid4().hex[:26]
        items[iid] = {"title": flag("--title") or t.get("title"), "tags": (flag("--tags") or "").split(","),
                      "vault": vault, "fields": t["fields"], "category": flag("--category"),
                      "sections": t.get("sections") or []}
        save("op", d)
        out(0, {"id": iid, "title": items[iid]["title"], "vault": {"name": vault}})
    if ARGS[:2] == ["item", "edit"]:   # the edited item JSON piped on stdin (op 2.x)
        iid = ARGS[2]
        if iid not in items or items[iid]["vault"] != vault:
            out(1, "", f'[ERROR] 2026/12/04 "{iid}" isn\'t an item in the "{vault}" vault.\n')
        t = json.loads(STDIN)
        assert all(not str(f.get("value", "")).startswith("[use 'op item get") for f in t["fields"]), "concealed value"
        items[iid]["fields"], items[iid]["sections"] = t["fields"], t.get("sections") or []
        save("op", d)
        out(0, {"id": iid, "title": items[iid]["title"]})
    if ARGS[:2] in (["item", "get"], ["item", "delete"]):
        iid = ARGS[2]
        if iid not in items or items[iid]["vault"] != vault:
            out(1, "", f'[ERROR] 2026/12/04 "{iid}" isn\'t an item in the "{vault}" vault. Specify the item with its UUID, name, or domain.\n')
        if ARGS[1] == "delete":
            del items[iid]
            save("op", d)
            out(0)
        it = items[iid]
        out(0, {"id": iid, "title": it["title"], "tags": it["tags"], "fields": it["fields"],
                **({"sections": it["sections"]} if it.get("sections") else {})})
    out(1, "", "fake op: unsupported\n")


def bw():
    d = load("bw")
    folders, items = d.setdefault("folders", {}), d.setdefault("items", {})
    if ARGS[:1] == ["status"]:
        out(0, {"status": "unlocked", "userEmail": "user@example.com"})
    if ARGS[:2] == ["list", "folders"]:
        s = flag("--search") or ""
        out(0, [{"id": i, "name": n} for i, n in folders.items() if s.lower() in n.lower()])
    if ARGS[:2] == ["create", "folder"]:
        f = json.loads(base64.b64decode(STDIN))
        fid = str(uuid.uuid4())
        folders[fid] = f["name"]
        save("bw", d)
        out(0, {"id": fid, "name": f["name"]})
    if ARGS[:2] == ["list", "items"]:
        s, fid = flag("--search") or "", flag("--folderid")
        out(0, [it for it in items.values() if s in it["name"] and (not fid or it.get("folderId") == fid)
                and not it.get("deletedDate")])   # real bw lists the trash only with --trash
    if ARGS[:2] == ["create", "item"]:
        it = json.loads(base64.b64decode(STDIN))
        it["id"] = str(uuid.uuid4())
        items[it["id"]] = it
        save("bw", d)
        out(0, it)
    if ARGS[:2] == ["edit", "item"]:
        if ARGS[2] not in items:
            out(1, "", "Not found.\n")
        it = json.loads(base64.b64decode(STDIN))
        it["id"] = ARGS[2]
        items[ARGS[2]] = it
        save("bw", d)
        out(0, it)
    if ARGS[:2] in (["get", "item"], ["delete", "item"]):
        if ARGS[2] not in items:
            out(1, "", "Not found.\n")
        if ARGS[0] == "delete":
            if "--permanent" in ARGS:
                del items[ARGS[2]]
            else:                 # real bw (2026.11): moves to the trash; `get item` still returns it
                items[ARGS[2]]["deletedDate"] = "2026-12-04T00:00:00.000Z"
            save("bw", d)
            out(0)
        out(0, items[ARGS[2]])
    out(1, "", "fake bw: unsupported\n")


def pass_():
    store = os.environ.get("PASSWORD_STORE_DIR") or os.path.join(os.environ["HOME"], ".password-store")
    name = ARGS[-1]
    f = os.path.join(store, name + ".gpg")
    if ARGS[0] == "insert":
        assert ARGS[1:4] == ["-m", "-f", "--"], ARGS
        os.makedirs(os.path.dirname(f), exist_ok=True)
        open(f, "wb").write(STDIN)
        out(0)
    if not os.path.exists(f):
        out(1, "", f"Error: {name} is not in the password store.\n")
    if ARGS[0] == "show":
        out(0, open(f, "rb").read().decode())
    if ARGS[0] == "rm":
        os.unlink(f)
        out(0, f"removed '{f}'\n")
    out(1, "", "fake pass: unsupported\n")


def doppler():
    d = load("doppler")
    if ARGS[:1] == ["me"]:
        out(0, {"name": "fake", "type": "personal"})
    p, c = flag("-p"), flag("-c")
    if ARGS[:2] == ["secrets", "set"]:
        assert "--silent" in ARGS and "--no-interactive" in ARGS
        d[f"{p}/{c}/{ARGS[2]}"] = STDIN.decode()
        save("doppler", d)
        out(0)
    k = f"{p}/{c}/{ARGS[2]}" if len(ARGS) > 2 else ""
    if ARGS[:2] in (["secrets", "get"], ["secrets", "delete"]):
        if k not in d:
            out(1, "", f"Doppler Error: Could not find requested secret: {ARGS[2]}\n")
        if ARGS[1] == "delete":
            del d[k]
            save("doppler", d)
            out(0)
        out(0, d[k])
    out(1, "", "fake doppler: unsupported\n")


def aws():
    d = load("aws")
    s = d.setdefault("secrets", {})
    nf = (254, "", "\nAn error occurred (ResourceNotFoundException) when calling the operation: Secrets Manager can't find the specified secret.\n")
    if ARGS[:2] == ["sts", "get-caller-identity"]:
        out(0, {"Account": "000000000000", "Arn": "arn:aws:iam::000000000000:user/fake"})
    op_ = ARGS[1] if len(ARGS) > 1 else ""
    sid = flag("--secret-id") or flag("--name")
    if op_ == "create-secret":
        val = open(flag("--secret-string")[len("file://"):]).read()
        i = ARGS.index("--tags")
        tags = []
        for t in ARGS[i + 1:]:
            if t.startswith("--"):
                break
            kv = dict(x.split("=", 1) for x in t.split(","))
            tags.append({"Key": kv["Key"], "Value": kv["Value"]})
        s[sid] = {"Name": sid, "SecretString": val, "Tags": tags}
        save("aws", d)
        out(0, {"ARN": "arn:aws:secretsmanager:x:000000000000:secret:" + sid, "Name": sid})
    if op_ == "list-secrets":
        prefix = next((f.split("Values=", 1)[1] for f in ARGS if f.startswith("Key=name,")), "")
        out(0, {"SecretList": [{"Name": k, "Tags": v["Tags"]} for k, v in s.items()
                               if k.startswith(prefix) and not v.get("DeletedDate")]})
    if sid not in s:
        out(*nf)
    if op_ == "tag-resource":
        new = {t["Key"]: t["Value"] for t in json.loads(flag("--tags"))}
        s[sid]["Tags"] = [t for t in s[sid]["Tags"] if t["Key"] not in new] + [{"Key": k, "Value": v} for k, v in new.items()]
        save("aws", d)
        out(0)
    if op_ == "untag-resource":
        i = ARGS.index("--tag-keys")
        gone = []
        for t in ARGS[i + 1:]:
            if t.startswith("--"):
                break
            gone.append(t)
        s[sid]["Tags"] = [t for t in s[sid]["Tags"] if t["Key"] not in gone]
        save("aws", d)
        out(0)
    if op_ == "put-secret-value":
        s[sid]["SecretString"] = open(flag("--secret-string")[len("file://"):]).read()
        save("aws", d)
        out(0, {"Name": sid})
    if op_ == "describe-secret":
        out(0, {k: v for k, v in s[sid].items() if k != "SecretString"})
    if op_ == "get-secret-value":
        if s[sid].get("DeletedDate"):
            out(254, "", "An error occurred (InvalidRequestException): marked for deletion\n")
        out(0, {"Name": sid, "SecretString": s[sid]["SecretString"]})
    if op_ == "delete-secret":
        if "--force-delete-without-recovery" in ARGS:
            del s[sid]
        else:
            s[sid]["DeletedDate"] = "2026-12-04T00:00:00Z"
        save("aws", d)
        out(0, {"Name": sid})
    out(1, "", "fake aws: unsupported\n")


def gcloud():
    d = load("gcloud")
    s = d.setdefault("secrets", {})
    if ARGS[:2] == ["auth", "print-access-token"]:
        out(0, "ya29.fake-token\n")
    nf = (1, "", "ERROR: (gcloud.secrets) NOT_FOUND: Secret [projects/p/secrets/x] not found or has no versions.\n")
    if ARGS[:2] == ["secrets", "list"]:
        flt = flag("--filter") or ""
        conds = [c.strip()[len("labels."):].split("=", 1) for c in flt.split(" AND ")]
        out(0, [{"name": f"projects/{flag('--project')}/secrets/{k}", "labels": v["labels"]}
                for k, v in s.items() if all(v["labels"].get(a) == b for a, b in conds)])
    if ARGS[:2] == ["secrets", "create"]:
        lab = dict(x.split("=", 1) for x in flag("--labels").split(","))
        s[ARGS[2]] = {"labels": lab, "versions": [STDIN.decode()]}
        save("gcloud", d)
        out(0, "", f"Created version [1] of the secret [{ARGS[2]}].\n")
    if ARGS[:3] == ["secrets", "versions", "add"]:
        if ARGS[3] not in s:
            out(*nf)
        s[ARGS[3]]["versions"].append(STDIN.decode())
        save("gcloud", d)
        out(0)
    if ARGS[:3] == ["secrets", "versions", "access"]:
        sid = flag("--secret")
        if sid not in s:
            out(*nf)
        out(0, s[sid]["versions"][-1])
    sid = ARGS[2] if len(ARGS) > 2 else ""
    if sid not in s:
        out(*nf)
    if ARGS[:2] == ["secrets", "update"]:
        lab = s[sid]["labels"]
        up, rm = flag("--update-labels"), flag("--remove-labels")
        if up:
            lab.update(dict(x.split("=", 1) for x in up.split(",")))
        for k in (rm.split(",") if rm else []):
            lab.pop(k, None)
        save("gcloud", d)
        out(0, "", f"Updated secret [{sid}].\n")
    if ARGS[:2] == ["secrets", "describe"]:
        out(0, {"name": f"projects/{flag('--project')}/secrets/{sid}", "labels": s[sid]["labels"]})
    if ARGS[:2] == ["secrets", "delete"]:
        del s[sid]
        save("gcloud", d)
        out(0, "", f"Deleted secret [{sid}].\n")
    out(1, "", "fake gcloud: unsupported\n")


def az():
    d = load("az")
    s = d.setdefault("secrets", {})
    if ARGS[:2] == ["account", "show"]:
        out(0, {"name": "fake-subscription"})
    name = flag("--name")
    nf = (1, "", f"ERROR: (SecretNotFound) A secret with (name/id) {name} was not found in this key vault.\n")
    sub = ARGS[2] if len(ARGS) > 2 else ""
    if sub == "set":
        i = ARGS.index("--tags")
        tags = {}
        for t in ARGS[i + 1:]:
            if t.startswith("-"):
                break
            k, v = t.split("=", 1)
            tags[k] = v
        tags["file-encoding"] = flag("--encoding")
        s[name] = {"value": open(flag("--file")).read(), "tags": tags}
        save("az", d)
        out(0)
    if sub == "list":
        out(0, [{"id": f"https://v.vault.azure.net/secrets/{k}", "name": k, "tags": v["tags"]} for k, v in s.items()])
    if name not in s:
        out(*nf)
    if sub == "show":
        out(0, {"id": f"https://v.vault.azure.net/secrets/{name}/1", "value": s[name]["value"], "tags": s[name]["tags"]})
    if sub in ("delete", "purge"):
        del s[name]
        save("az", d)
        out(0)
    out(1, "", "fake az: unsupported\n")


def gh():
    d = load("gh")
    s = d.setdefault("secrets", {})
    if ARGS[:2] == ["auth", "status"]:
        out(0, "", "github.com\n  ✓ Logged in to github.com account fake\n")
    repo = flag("--repo")
    where = repo + "".join(f"#{n}={flag(n)}" for n in ("--env", "--app") if flag(n))   # repo-level keys unchanged
    if ARGS[:2] == ["secret", "set"]:
        assert "--body" not in ARGS and "-b" not in ARGS
        s[f"{where}|{ARGS[2]}"] = {"value": STDIN.decode(), "updatedAt": d.get("clock") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        save("gh", d)
        out(0, "", f"✓ Set Actions secret {ARGS[2]} for {repo}\n")
    if ARGS[:2] == ["secret", "list"]:
        out(0, [{"name": k.split("|", 1)[1], "updatedAt": v["updatedAt"]} for k, v in s.items() if k.startswith(where + "|")])
    if ARGS[:2] == ["secret", "delete"]:
        k = f"{where}|{ARGS[2]}"
        if k not in s:
            out(1, "", "failed to delete secret: HTTP 404: Not Found\n")
        del s[k]
        save("gh", d)
        out(0)
    out(1, "", "fake gh: unsupported\n")


def vercel():
    d = load("vercel")
    if ARGS[:1] == ["whoami"]:
        out(0, "fake\n")
    k = f"{flag('--project')}|{flag('--environment')}|{ARGS[2] if len(ARGS) > 2 else ''}"
    if ARGS[:2] == ["env", "add"]:
        assert "--value" not in ARGS
        d[k] = STDIN.decode()
        save("vercel", d)
        out(0, "", "Added Environment Variable\n")
    if ARGS[:2] == ["env", "remove"]:
        if k not in d:
            out(1, "", f"Error: The Environment Variable \"{ARGS[2]}\" was not found.\n")
        del d[k]
        save("vercel", d)
        out(0)
    out(1, "", "fake vercel: unsupported\n")


def wrangler():
    d = load("wrangler")
    if ARGS[:1] == ["whoami"]:      # like wrangler 4.33: no --json flag; exit 0 either way
        if len(ARGS) > 1:
            out(1, "", f"✘ [ERROR] Unknown argument: {ARGS[1].lstrip('-')}\n")
        out(0, "Getting User settings...\n👋 You are logged in with an OAuth Token, associated with the email user@example.com.\n")
    w = flag("--name")
    if ARGS[:2] == ["secret", "put"]:
        d[f"{w}|{ARGS[2]}"] = STDIN.decode()
        save("wrangler", d)
        out(0, "✨ Success! Uploaded secret\n")
    if ARGS[:2] == ["secret", "list"]:
        out(0, [{"name": k.split("|", 1)[1], "type": "secret_text"} for k in d if k.startswith(w + "|")])
    if ARGS[:2] == ["secret", "delete"]:
        d.pop(f"{w}|{ARGS[2]}", None)
        save("wrangler", d)
        out(0)
    out(1, "", "fake wrangler: unsupported\n")


def fly():
    d = load("fly")
    if ARGS[:2] == ["auth", "whoami"]:
        out(0, "user@example.com\n")
    app = flag("-a")
    if ARGS[:2] == ["secrets", "set"]:
        name, dash = ARGS[2].split("=", 1)
        assert dash == "-"
        d[f"{app}|{name}"] = STDIN.decode()
        save("fly", d)
        out(0)
    if ARGS[:2] == ["secrets", "list"]:
        out(0, [{"name": k.split("|", 1)[1], "digest": "x", "status": "Staged",
                 "updated_at": (load("clock").get("fly") or {}).get(k) or _now()} for k in d if k.startswith(app + "|")])
    if ARGS[:2] == ["secrets", "unset"]:
        d.pop(f"{app}|{ARGS[2]}", None)
        save("fly", d)
        out(0)
    if ARGS[:2] == ["secrets", "deploy"]:
        out(0, "", "Deploying secrets\n")
    out(1, "", "fake fly: unsupported\n")


def latchkey():
    d = load("latchkey")
    if ARGS[:1] == ["--version"]:
        out(0, "latchkey 0.0.0-fake\n")
    if ARGS[:2] == ["auth", "set"] and len(ARGS) == 5 and ARGS[3] == "-H":
        if ARGS[2] not in ("openrouter", "github", "slack", "stripe", "linear", "notion", "huggingface"):
            out(1, "", f"Error: Unknown service: {ARGS[2]}\nUse 'latchkey services list' to see available services.\n")
        d[ARGS[2]] = ARGS[4]
        save("latchkey", d)
        out(0)
    out(1, "", "fake latchkey: unsupported\n")


def _now():
    d = load("clock")
    return d.get("now") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def supabase():
    import hashlib
    import re as _re
    d = load("supabase")
    if ARGS[:2] == ["projects", "list"]:
        out(0, "[]")
    ref = flag("--project-ref")
    s = d.setdefault(ref or "", {})
    if ARGS[:2] == ["secrets", "set"]:
        f = flag("--env-file")
        assert f and "--yes" in ARGS and not [a for a in ARGS[2:] if "=" in a and not a.startswith("--")]
        for line in open(f).read().splitlines():
            m = _re.match(r"^([A-Z][A-Z0-9_]*)='(.*)'$", line)
            assert m, "fake supabase: unexpected env-file line"
            s[m.group(1)] = {"value": m.group(2), "updated_at": _now()}
        save("supabase", d)
        out(0, "Finished supabase secrets set.\n")
    if ARGS[:2] == ["secrets", "list"]:
        out(0, [{"name": k, "value": hashlib.sha256(v["value"].encode()).hexdigest(), "updated_at": v["updated_at"]}
                for k, v in sorted(s.items())])
    if ARGS[:2] == ["secrets", "unset"]:
        s.pop(ARGS[2], None)
        save("supabase", d)
        out(0, "Finished supabase secrets unset.\n")
    out(1, "", "fake supabase: unsupported\n")


def firebase():
    d = load("firebase")
    if ARGS[:1] == ["login:list"]:
        out(0, {"status": "success", "result": [{"user": {"email": "user@example.com"}}]})
    k = f"{flag('--project')}|{ARGS[1] if len(ARGS) > 1 else ''}"
    if ARGS[0] == "functions:secrets:set":
        assert flag("--data-file") == "-"
        d[k] = {"value": STDIN.decode(), "updated": _now()}
        save("firebase", d)
        out(0, "", f"+ Created a new secret version\n")
    if ARGS[0] == "functions:secrets:access":
        if k not in d:
            out(1, "", f"Error: Secret {ARGS[1]} not found in project.\n")
        out(0, d[k]["value"] + "\n")
    if ARGS[0] == "functions:secrets:destroy":
        assert "--force" in ARGS
        d.pop(k, None)
        save("firebase", d)
        out(0)
    out(1, "", "fake firebase: unsupported\n")


def railway():
    d = load("railway")
    if ARGS[:1] == ["whoami"]:
        out(0, "Logged in as user@example.com\n")
    svc = flag("--service")
    s = d.setdefault(f"{svc}|{flag('--environment') or ''}", {})
    if ARGS[:2] == ["variable", "set"]:
        assert "--stdin" in ARGS and "--skip-deploys" in ARGS
        s[ARGS[2]] = STDIN.decode()
        save("railway", d)
        out(0)
    if ARGS[:2] == ["variable", "list"]:
        out(0, s)
    if ARGS[:2] == ["variable", "delete"]:
        s.pop(ARGS[2], None)
        save("railway", d)
        out(0)
    out(1, "", "fake railway: unsupported\n")


def netlify():
    d = load("netlify")
    if ARGS[:1] == ["status"]:
        out(0, "Current Netlify User\nEmail: user@example.com\n")
    if ARGS[:1] == ["env:set"]:
        d[ARGS[1]] = ARGS[2]
        save("netlify", d)
        out(0)
    if ARGS[:1] == ["env:list"]:
        out(0, d)
    if ARGS[:1] == ["env:unset"]:
        d.pop(ARGS[1], None)
        save("netlify", d)
        out(0)
    out(1, "", "fake netlify: unsupported\n")


def simple():
    out(0, "fake 1.0\n")


EMU = {"supabase": supabase, "firebase": firebase, "railway": railway, "netlify": netlify,"security": security, "secret-tool": secret_tool, "op": op, "bw": bw, "pass": pass_, "doppler": doppler,
       "aws": aws, "gcloud": gcloud, "az": az, "gh": gh, "vercel": vercel, "wrangler": wrangler, "fly": fly,
       "flyctl": fly, "authsome": simple, "onecli": simple, "latchkey": latchkey}

if __name__ == "__main__":
    record()
    scenario()
    EMU[TOOL]()
