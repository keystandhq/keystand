// Windows Credential Manager through PowerShell 5.1 (the default recovery store on Windows; docs/windows.md).
//
// Items: a Generic credential, target "keystand/<site>:<id>", user name "keystand", comment "keystand:<id>" (the marker
// and the ledger id, which `delete` checks before it removes anything), persisted for this user on this machine
// (CRED_PERSIST_LOCAL_MACHINE: never roamed). The value is the key's bytes (at most 2560, the Credential Manager's limit).
//
// How the secret travels: only on the child's STDIN. The program is a fixed script given as -EncodedCommand (base64
// of UTF-16LE): it holds a few validated names (site, id) and no secret. powershell.exe is started by its absolute
// path under %SystemRoot%\System32 (never found through PATH) by the store runner (shell=false, env built from scratch,
// timeout kills the tree, output redacted). Reading prints the comment, a line break and the value in base64 on
// stdout, which only this adapter reads.
//
// tests/deno/wincred_test.ts checks the command construction and the adapter's logic against a fake runner that decodes
// the script; the live lifecycle (tests/live/lifecycle.ts) passed on Windows on 2026-12-17.
import {
  Caps,
  type KeyCtx,
  type Pointer,
  pointer,
  Secret,
  Store,
  STORED_NAMES,
  StoreError,
  type StoreInit,
  StoreStatus,
  validate,
} from "./base.ts";
import * as fs from "../../core/fs.ts";
import type { Result } from "./runner.ts";
import { powershellPath } from "../../core/platform.ts";

export const SERVICE = "keystand";
export const MAX_BLOB = 2560; // CRED_MAX_CREDENTIAL_BLOB_SIZE
export const ERROR_NOT_FOUND = 1168;
/** ERROR_NO_SUCH_LOGON_SESSION: no Credential Manager in this logon (SSH, a service, a batch job). */
export const ERROR_NO_SUCH_LOGON_SESSION = 1312;
/** Exit codes of the script. */
export const RC = { ok: 0, error: 1, badSize: 4, foreign: 5, notFound: 44 } as const;
// letters, numbers and _ . : / - only: nothing PowerShell would expand or end a string on
const STRICT = /^[A-Za-z0-9_.:/-]{1,160}$/;

/** One quoted PowerShell literal. Only allowlisted characters get here (no quote, no backtick, no dollar sign). */
export function psq(s: string): string {
  if (!STRICT.test(s) || s.includes("..")) {
    throw new StoreError("wincred: unexpected characters; refusing", { kind: "refused" });
  }
  return `'${s}'`;
}

export function accountOf(site: string, keyId: string): string {
  return `${validate("site", site)}:${validate("key_id", keyId)}`;
}
export const targetOf = (acct: string) => `${SERVICE}/${acct}`;

// The fixed part: a tiny P/Invoke wrapper over advapi32 (CredWriteW, CredReadW, CredDeleteW, CredFree). No `$` expansion:
// it goes in a single-quoted here-string. Compiled by Add-Type per run (about a second).
const CSHARP = `using System;
using System.Runtime.InteropServices;
public static class KsCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public UInt32 Flags; public UInt32 Type; public string TargetName; public string Comment;
    public long LastWritten; public UInt32 CredentialBlobSize; public IntPtr CredentialBlob;
    public UInt32 Persist; public UInt32 AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWriteW(ref CREDENTIAL c, UInt32 flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredReadW(string target, UInt32 type, UInt32 flags, out IntPtr cred);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDeleteW(string target, UInt32 type, UInt32 flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr p);
  public static int Write(string target, string user, string comment, byte[] blob) {
    IntPtr p = Marshal.AllocHGlobal(blob.Length);
    try {
      Marshal.Copy(blob, 0, p, blob.Length);
      CREDENTIAL c = new CREDENTIAL();
      c.Type = 1; c.TargetName = target; c.Comment = comment; c.UserName = user;
      c.CredentialBlobSize = (UInt32)blob.Length; c.CredentialBlob = p; c.Persist = 2;
      return CredWriteW(ref c, 0) ? 0 : Marshal.GetLastWin32Error();
    } finally {
      Marshal.Copy(new byte[blob.Length], 0, p, blob.Length);
      Marshal.FreeHGlobal(p);
    }
  }
  public static int Read(string target, out string comment, out byte[] blob) {
    comment = null; blob = null; IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) return Marshal.GetLastWin32Error();
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      comment = c.Comment;
      blob = new byte[c.CredentialBlobSize];
      if (c.CredentialBlobSize > 0) Marshal.Copy(c.CredentialBlob, blob, 0, (int)c.CredentialBlobSize);
      return 0;
    } finally { CredFree(p); }
  }
  public static int Delete(string target) {
    return CredDeleteW(target, 1, 0) ? 0 : Marshal.GetLastWin32Error();
  }
}`;

const PS_FIXED = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
${CSHARP}
'@
function Fail($code, $msg) { [Console]::Error.WriteLine($msg); exit $code }
function Check($rc, $what) {
  if ($rc -eq ${ERROR_NO_SUCH_LOGON_SESSION}) { Fail ${RC.error} 'no Windows sign-in session here (the Credential Manager needs a desktop sign-in, not SSH or a service)' }
  if ($rc -ne 0) { Fail ${RC.error} ($what + ' failed (' + $rc + ')') }
}
$c = $null; $b = $null
if ($Op -eq 'write') {
  $ms = New-Object System.IO.MemoryStream
  [Console]::OpenStandardInput().CopyTo($ms)
  $b = $ms.ToArray()
  if ($b.Length -eq 0 -or $b.Length -gt ${MAX_BLOB}) { Fail ${RC.badSize} 'the value is empty or too long for the Credential Manager' }
  $rc = [KsCred]::Write($Target, $User, $Comment, $b)
  [Array]::Clear($b, 0, $b.Length)
  Check $rc 'write'
  exit 0
}
$rc = [KsCred]::Read($Target, [ref]$c, [ref]$b)
if ($rc -eq ${ERROR_NOT_FOUND}) { exit ${RC.notFound} }
Check $rc 'read'
if ($Op -eq 'probe') { exit 0 }
if ($Op -eq 'read') {
  [Console]::Out.Write($c + [Environment]::NewLine + [Convert]::ToBase64String($b))
  exit 0
}
if ($Op -eq 'delete') {
  if ($Markers -notcontains $c) { Fail ${RC.foreign} 'not a Keystand item for this key' }
  $rc = [KsCred]::Delete($Target)
  if ($rc -ne ${ERROR_NOT_FOUND}) { Check $rc 'delete' }
  exit 0
}
Fail ${RC.error} 'unknown operation'`;

export type Op = "write" | "read" | "delete" | "probe";

/** The script text for one operation. `acct` is "<site>:<id>" (validated); markers are the comments that make an item
 * ours (any spelling plus this id), used by delete only. */
export function script(op: Op, acct: string): string {
  const [, kid] = acct.split(":");
  const marker = (n: string) => psq(`${n}:${kid}`);
  const head = [
    `$Op = ${psq(op)}`,
    `$Target = ${psq(targetOf(acct))}`,
    `$User = ${psq(SERVICE)}`,
    `$Comment = ${marker(SERVICE)}`,
    `$Markers = @(${STORED_NAMES.map(marker).join(", ")})`,
  ];
  return head.join("\n") + "\n" + PS_FIXED;
}

/** The same script for the Playwright Extension's token: its own target per Chrome profile (the name in hex, so any
 * profile name is safe to embed), marked so `delete` removes only our item. */
export function tokenPsArgs(op: Op, profile: string): string[] {
  const id = [...new TextEncoder().encode(profile)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 120);
  const head = [
    `$Op = ${psq(op)}`,
    `$Target = ${psq(`keystand-playwright-extension/${id || "00"}`)}`,
    `$User = ${psq(SERVICE)}`,
    `$Comment = ${psq(`${SERVICE}:playwright`)}`,
    `$Markers = @(${psq(`${SERVICE}:playwright`)})`,
  ];
  return [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    encodeCommand(head.join("\n") + "\n" + PS_FIXED),
  ];
}

/** `-EncodedCommand` takes base64 of UTF-16LE. */
export function encodeCommand(text: string): string {
  const u = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    u[2 * i] = c & 0xff;
    u[2 * i + 1] = c >> 8;
  }
  let s = "";
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
}

/** The arguments after powershell.exe (no secret, ever: the value goes on stdin). */
export function psArgs(op: Op, acct: string): string[] {
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodeCommand(script(op, acct))];
}

const dec = new TextDecoder();

export class WinCredStore extends Store {
  static override storeName = "wincred";
  static override title = "Windows Credential Manager";
  static override caps = new Caps({ read: true, find: false, delete: true, recovery: true });
  static override binary = "powershell";
  static override verifiedDocs = true;
  static override docs = "Microsoft Learn: CredWriteW, CredReadW, CredDeleteW (wincred.h)";
  static override timeout = 30.0; // Add-Type compiles the wrapper on every run
  static override installHint = "Windows only (Windows PowerShell 5.1, built in to Windows 10 and 11)";
  static override loginHint = "sign in to Windows as the user that runs Keystand";
  static override listBy = "value" as const; // pointer read
  static override after = "none" as const;
  static override afterNote = "programs read the Credential Manager when they need the key";

  constructor(opts: Record<string, any> | null = null, init: StoreInit = {}) {
    super(opts, init);
  }

  /** Absolute path of powershell.exe: a pinned test binary, else %SystemRoot%\System32\WindowsPowerShell\v1.0. */
  exe(): string | null {
    return this.opts._bin ?? powershellPath();
  }

  override async which(): Promise<string | null> {
    const e = this.exe();
    return e && (await fs.isExecutableFile(e)) ? e : null;
  }

  override notInstalled(): StoreStatus {
    return new StoreStatus(false, false, "Windows PowerShell not found", this.cls.installHint);
  }

  private async ps(op: Op, acct: string, o: { stdin?: Secret; ok?: number[] } = {}): Promise<Result> {
    const exe = this.exe();
    if (!exe) throw new StoreError("wincred: Windows PowerShell not found", { kind: "unavailable" });
    return await this.cli(psArgs(op, acct), {
      exe,
      stdin: o.stdin ?? null,
      secrets: o.stdin ? [o.stdin] : [],
      ok: o.ok ?? [RC.ok],
    });
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.ps("probe", "probe:000000000000", { ok: [RC.ok, RC.notFound] });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, e.message, this.cls.loginHint);
    }
    return new StoreStatus(true, true, "Credential Manager reachable");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const acct = accountOf(ctx.site, ctx.key_id);
    if (secret.length === 0 || secret.length > MAX_BLOB) {
      throw new StoreError("wincred: the key is empty or longer than the Credential Manager can hold", {
        kind: "refused",
      });
    }
    await this.ps("write", acct, { stdin: secret });
    const p = pointer(this.name, acct);
    if (await Store.matches(await this.readAcct(acct), ctx.sha256)) p.verified = p.at;
    return p;
  }

  private async readAcct(acct: string): Promise<Secret | null> {
    const r = await this.ps("read", acct, { ok: [RC.ok, RC.notFound] });
    if (r.rc === RC.notFound) return null;
    const text = dec.decode(r.out);
    r.out.fill(0);
    const i = text.indexOf("\n");
    const comment = (i < 0 ? text : text.slice(0, i)).trim();
    const kid = acct.split(":")[1];
    if (!STORED_NAMES.some((n) => comment === `${n}:${kid}`)) return null; // not ours (no marker or another id)
    const b64 = (i < 0 ? "" : text.slice(i + 1)).trim();
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || !b64) return null;
    const bin = atob(b64);
    const v = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) v[k] = bin.charCodeAt(k);
    return new Secret(v);
  }

  private acct(ptr: Pointer): string {
    this.checkPointer(ptr);
    const loc = String(ptr.loc), i = loc.indexOf(":");
    return i < 0 ? accountOf(loc, "") : accountOf(loc.slice(0, i), loc.slice(i + 1));
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const s = await this.readAcct(this.acct(ptr));
    if (s === null) throw new StoreError("wincred: item not found", { kind: "not_found" });
    return s;
  }

  async exists(site: string, keyId: string): Promise<boolean> {
    return (await this.ps("probe", accountOf(site, keyId), { ok: [RC.ok, RC.notFound] })).rc === RC.ok;
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const acct = this.acct(ptr);
    if (acct.split(":")[1] !== ctx.key_id) { // the comment is the Keystand marker + id
      throw new StoreError("wincred: pointer doesn't belong to this key", { kind: "refused" });
    }
    const r = await this.ps("delete", acct, { ok: [RC.ok, RC.notFound, RC.foreign] });
    if (r.rc === RC.foreign) {
      throw new StoreError("wincred: that item isn't a Keystand item for this key; left alone", { kind: "refused" });
    }
    return r.rc === RC.notFound ? "absent" : "deleted";
  }

  override errorKind(r: Result) {
    if (r.rc === RC.notFound) return "not_found" as const;
    if (r.rc === RC.foreign) return "refused" as const;
    const e = r.errText().toLowerCase();
    if (e.includes("constrained") || e.includes("add-type")) return "unsupported" as const;
    return super.errorKind(r);
  }

  override describe(ptr: Pointer): string {
    return `Credential Manager: ${SERVICE}/${ptr.loc}`;
  }
}

export const STORES = [WinCredStore];
