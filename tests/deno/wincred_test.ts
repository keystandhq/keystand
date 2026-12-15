// The Windows Credential Manager store, against a fake runner that decodes the PowerShell command and acts as an
// in-memory credential vault. What this proves: the command is built with the secret only on stdin, validated names
// only, the marker and id rules of read/delete, and the store's contract (read back, delete-by-marker, pointer shape).
// What it can't prove: that the PowerShell script and the Win32 calls do the right thing on Windows (docs/windows.md).
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { KeyCtx, Secret, StoreError } from "../../src/helper/stores/base.ts";
import { Result } from "../../src/helper/stores/runner.ts";
import type { RunFn } from "../../src/helper/stores/runner.ts";
import { encodeCommand, MAX_BLOB, psArgs, psq, RC, script, WinCredStore } from "../../src/helper/stores/wincred.ts";
import { make, ORDER, STORES } from "../../src/helper/stores/registry.ts";
import { platformRecovery } from "../../src/core/config.ts";

const enc = new TextEncoder(), dec = new TextDecoder();
const KEY = "wk-" + "A1b2C3d4E5f6G7h8I9j0"; // a made-up value, not a key
const ID = "0123456789ab";
const ctx = (sha256 = "") =>
  new KeyCtx({ key_id: ID, site: "maptiler", var: "MAPTILER_KEY", sha256, label: null, account: null });

function decodePs(arg: string): string {
  const bin = atob(arg);
  let s = "";
  for (let i = 0; i < bin.length; i += 2) s += String.fromCharCode(bin.charCodeAt(i) | (bin.charCodeAt(i + 1) << 8));
  return s;
}
const grab = (text: string, name: string) => text.match(new RegExp(`^\\$${name} = (.*)$`, "m"))?.[1] ?? "";
const lit = (s: string) => s.replace(/^'|'$/g, "");

/** A fake PowerShell + Credential Manager. Records every call. */
function fakePs() {
  const vault = new Map<string, { comment: string; blob: Uint8Array }>();
  const calls: Array<{ argv: string[]; stdin: Uint8Array | null; op: string; text: string }> = [];
  const run: RunFn = (argv, o = {}) => {
    const i = argv.indexOf("-EncodedCommand");
    const text = decodePs(argv[i + 1]);
    const op = lit(grab(text, "Op")), target = lit(grab(text, "Target")), comment = lit(grab(text, "Comment"));
    const markers = [...grab(text, "Markers").matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const stdin = o.stdin instanceof Secret ? o.stdin.reveal() : (o.stdin as Uint8Array | null) ?? null;
    calls.push({ argv, stdin, op, text });
    const done = (rc: number, out = "", err = "") =>
      Promise.resolve(new Result(rc, enc.encode(out), enc.encode(err), false, o.secrets ?? []));
    if (op === "write") {
      if (!stdin || stdin.length === 0 || stdin.length > MAX_BLOB) return done(RC.badSize, "", "bad size");
      vault.set(target, { comment, blob: new Uint8Array(stdin) });
      return done(0);
    }
    const it = vault.get(target);
    if (!it) return done(RC.notFound);
    if (op === "probe") return done(0);
    if (op === "read") return done(0, it.comment + "\n" + btoa(String.fromCharCode(...it.blob)));
    if (op === "delete") {
      if (!markers.includes(it.comment)) return done(RC.foreign, "", "not a Keystand item for this key");
      vault.delete(target);
      return done(0);
    }
    return done(1, "", "unknown operation");
  };
  return { run, vault, calls };
}

const PS = Deno.execPath(); // any existing executable stands in for powershell.exe (pinned the way the tests do)
const store = (run: RunFn) => new WinCredStore({ _bin: PS }, { runner: run });

Deno.test("wincred: registered, a recovery store, and the default on Windows only", () => {
  assert("wincred" in STORES && ORDER.includes("wincred"));
  assert(STORES.wincred.caps.recovery && STORES.wincred.caps.read && !STORES.wincred.caps.write_only);
  assertEquals(platformRecovery("windows"), "wincred");
  assertEquals(platformRecovery("darwin"), "keychain");
  assertEquals(platformRecovery("linux"), "secret-tool");
  assert(make("wincred") instanceof WinCredStore);
});

Deno.test("wincred: the secret is only on stdin, never in argv, the script or the environment", async () => {
  const f = fakePs();
  const s = store(f.run);
  const secret = new Secret(KEY);
  const p = await s.store(ctx(await secret.sha256()), secret);
  const w = f.calls.find((c) => c.op === "write")!;
  assertEquals(dec.decode(w.stdin!), KEY);
  assert(w.argv.every((a) => !a.includes(KEY)), "argv");
  assert(!w.text.includes(KEY), "script text");
  assert(!JSON.stringify(w.argv).includes(btoa(KEY)), "argv base64");
  assertEquals(w.argv[0], PS);
  assertEquals(w.argv.slice(1, 5), ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand"]);
  assertEquals(p.store, "wincred");
  assertEquals(p.loc, `maptiler:${ID}`);
  assert(p.verified, "read back and matched the sha256");
  assert(!JSON.stringify(p).includes("\\"), "no path-like text in a pointer");
});

Deno.test("wincred: the item is named keystand/<site>:<id> and carries the marker and the id", async () => {
  const f = fakePs();
  await store(f.run).store(ctx(), new Secret(KEY));
  const [[target, item]] = [...f.vault];
  assertEquals(target, `keystand/maptiler:${ID}`);
  assertEquals(item.comment, `keystand:${ID}`);
  const text = f.calls[0].text;
  assertEquals(lit(grab(text, "User")), "keystand");
  assert(text.includes("CredWriteW") && text.includes("CredReadW") && text.includes("CredDeleteW"));
  assert(text.includes("c.Persist = 2"), "persisted for this user on this machine, not roamed");
});

Deno.test("wincred: read, exists, and a pointer for another id is not read", async () => {
  const f = fakePs();
  const s = store(f.run);
  const secret = new Secret(KEY);
  const p = await s.store(ctx(await secret.sha256()), secret);
  assertEquals((await s.read(p)).revealStr(), KEY);
  assert(await s.exists("maptiler", ID));
  assert(!(await s.exists("maptiler", "ffffffffffff")));
  await assertRejects(() => s.read({ ...p, loc: `maptiler:ffffffffffff` }), "not found");
  // an item at our target that doesn't carry our marker and this id is not ours: not returned
  f.vault.set(`keystand/maptiler:${ID}`, { comment: "someone else", blob: enc.encode("x".repeat(20)) });
  await assertRejects(() => s.read(p), "not found");
});

Deno.test("wincred: delete only removes our own marker and id", async () => {
  const f = fakePs();
  const s = store(f.run);
  const p = await s.store(ctx(), new Secret(KEY));
  f.vault.set(`keystand/maptiler:${ID}`, { comment: "other-app", blob: enc.encode(KEY) });
  const e = await s.delete(p, ctx()).then(() => null, (x) => x);
  assert(e instanceof StoreError && e.kind === "refused", String(e));
  assert(f.vault.size === 1, "left alone");
  f.vault.set(`keystand/maptiler:${ID}`, { comment: `keygal:${ID}`, blob: enc.encode(KEY) }); // pre-rename spelling is ours
  assertEquals(await s.delete(p, ctx()), "deleted");
  assertEquals(await s.delete(p, ctx()), "absent");
  const other = new KeyCtx({ key_id: "ffffffffffff", site: "maptiler", var: "MAPTILER_KEY", sha256: "" });
  await assertRejects(() => s.delete(p, other), "doesn't belong");
});

Deno.test("wincred: refuses an empty or oversized value and any odd identifier", async () => {
  const f = fakePs();
  const s = store(f.run);
  await assertRejects(() => s.store(ctx(), new Secret("")), "empty");
  await assertRejects(() => s.store(ctx(), new Secret("k".repeat(MAX_BLOB + 1))), "longer");
  assertEquals(f.calls.length, 0);
  for (const bad of ["a'b", "a b", "a$b", "a`b", 'a"b', "a;b", "a\nb", "", "x".repeat(161), "a..b"]) {
    let threw = false;
    try {
      psq(bad);
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
  assertEquals(psq("maptiler:0123456789ab"), "'maptiler:0123456789ab'");
});

Deno.test("wincred: the script is fixed text plus validated literals; -EncodedCommand is UTF-16LE base64", () => {
  const text = script("write", `maptiler:${ID}`);
  assert(text.startsWith("$Op = 'write'\n$Target = 'keystand/maptiler:0123456789ab'\n"));
  assert(text.includes("[Console]::OpenStandardInput().CopyTo($ms)"), "the value is read from stdin");
  assert(!/Read-Host|Get-Credential|Invoke-Expression|iex |DownloadString|Start-Process|-Command/i.test(text));
  const args = psArgs("read", `maptiler:${ID}`);
  assertEquals(decodePs(args[4]), script("read", `maptiler:${ID}`));
  assertEquals(decodePs(encodeCommand("héllo $x")), "héllo $x");
  assert(args.join(" ").length < 32000, "well under CreateProcess' 32767 character limit");
  assert(text.includes("$ProgressPreference = 'SilentlyContinue'"), "no progress records (CLIXML) on stderr");
  assert(text.includes("-eq 1312") && text.includes("no Windows sign-in session"), "SSH/service logons say so plainly");
  assert(text.includes("@'\nusing System;") && text.includes("\n}\n'@"), "C# in a single-quoted here-string");
});

Deno.test("wincred: status is ready when the fake answers, not installed without PowerShell", async () => {
  const f = fakePs();
  const st = await store(f.run).status();
  assert(st.installed && st.ready, st.detail);
  const none = await new WinCredStore({ _bin: "/nonexistent/powershell.exe" }, { runner: f.run }).status();
  assert(!none.installed && none.detail.includes("PowerShell"));
});
