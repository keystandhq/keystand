// Record Muse walking a site: deno task learn-muse <domain> --window <Chrome window id> [--minutes 20] [--save <dir>]
// Reads only https tabs on <domain>, the hosted sign-in pages in AUTH_HOSTS (and their subdomains) in that one Chrome window (macOS; "Allow
// JavaScript from Apple Events" must be on in its profile). The key is only ever looked for on <domain>. Writes keystand-muse-<domain>.jsonl in the temp folder. A key value is held in memory for the check, never printed.
import { type Check, keyReader, lookUpCheck, proveCheck } from "./check.ts";
import { parseOauth, summarize } from "./asks.ts";

const a = Deno.args;
const flag = (n: string) => (a.indexOf(n) >= 0 ? a[a.indexOf(n) + 1] : undefined);
const domain = a[0];
const win = flag("--window");
if (!domain || !/^[a-z0-9.-]+$/.test(domain) || !win || !/^\d+$/.test(win)) {
  console.error("usage: deno task learn-muse <domain> --window <Chrome window id> [--minutes 20]");
  Deno.exit(2);
}
const minutes = Number(flag("--minutes") ?? 20);
// A finished run goes quiet: end by itself after this long with nothing new, instead of holding Muse until --minutes.
const idleMinutes = Number(flag("--idle") ?? 4);
const label = "ks-muse-" + crypto.randomUUID().slice(0, 4);
const domains = [domain, `www.${domain}`, `api.${domain}`];
// Where sites send a sign-up before Google: without these an SSO sign-up is recorded blind. Google itself stays URL-only.
const AUTH_HOSTS = ["workos.com", "authkit.app", "auth0.com", "clerk.com", "clerk.accounts.dev"];
// Raw recordings are kept, and written there as they happen: the private keystand-internal checkout when it is beside this
// one, else ~/.keystand.
const internal = new URL("../../../keystand-internal/", import.meta.url).pathname;
const save = flag("--save") ??
  (await Deno.stat(internal).then(() => true, () => false)
    ? `${internal}recordings/muse`
    : `${Deno.env.get("HOME")}/.keystand/recordings/muse`);
await Deno.mkdir(`${save}/${domain}`, { recursive: true });
const out = `${save}/${domain}/${new Date().toISOString().slice(0, 16).replace(":", "")}-${label}.jsonl`;
const js = (await Deno.readTextFile(new URL("recorder.js", import.meta.url))).replace(
  "__KS_LABEL__",
  JSON.stringify(label),
);
const readKey = keyReader(label);

const script = (hosts: string[]) =>
  `on run argv
  set out to ""
  tell application "Google Chrome"
    repeat with w in (every window whose id is ${win})
      repeat with t in tabs of w
        set u to URL of t
        set h to ""
        if u starts with "https://" then
          set AppleScript's text item delimiters to "/"
          set h to text item 3 of u
          set AppleScript's text item delimiters to ""
        end if
        if ${hosts.map((d) => `h is "${d}" or h ends with ".${d}"`).join(" or ")} then
          try
            set out to out & (execute t javascript (item 1 of argv)) & linefeed
          end try
        end if
      end repeat
    end repeat
  end tell
  return out
end run`;
async function inTabs(code: string, hosts = [domain]): Promise<string[]> {
  const r = await new Deno.Command("osascript", { args: ["-e", script(hosts), code], stdout: "piped", stderr: "null" })
    .output();
  return new TextDecoder().decode(r.stdout).split("\n").filter(Boolean);
}

// Sign-in URLs of this window's Google tabs: the URL only, no script is run on Google's pages.
async function googleUrls(): Promise<string[]> {
  const r = await new Deno.Command("osascript", {
    args: [
      "-e",
      `tell application "Google Chrome"
  set out to ""
  repeat with w in (every window whose id is ${win})
    repeat with t in tabs of w
      if URL of t starts with "https://accounts.google.com/" then set out to out & (URL of t) & linefeed
    end repeat
  end repeat
  return out
end tell`,
    ],
    stdout: "piped",
    stderr: "null",
  }).output();
  return new TextDecoder().decode(r.stdout).split("\n").filter(Boolean);
}

// deno-lint-ignore no-explicit-any
function describe(e: any): string {
  if (e.kind === "oauth") return `google is asked for: ${e.scopes.join(", ")}`;
  if (e.kind === "answer") return `answer  "${e.question}" = ${e.answer}`;
  if (e.kind === "question") {
    const extra = e.type === "checkbox" ? (e.ticked ? "  (pre-ticked)" : "  (unticked)") : "";
    return `asks    "${e.question}"${extra}${e.options ? `  [${e.options.join(" | ")}]` : ""}`;
  }
  if (e.kind === "seen") return `${e.what.padEnd(9)} "${e.text}"`;
  if (e.kind === "type") return `type    "${e.text}"`;
  if (e.kind === "popup") return `popup   "${e.text}"  -> ${e.answered}`;
  if (e.kind === "effect") {
    const c = e.changed, p: string[] = [];
    if (c.wentTo) p.push(`went to ${c.wentTo}`);
    for (const r of c.rowsAdded ?? []) p.push(`row appeared: ${r}`);
    for (const r of c.rowsRemoved ?? []) p.push(`row gone: ${r}`);
    for (const b of c.enabled ?? []) p.push(`un-greyed: ${b}`);
    for (const d of c.dialogOpened ?? []) p.push(`dialog opened: ${d}`);
    for (const d of c.dialogClosed ?? []) p.push(`dialog closed: ${d}`);
    return p.map((x) => `          ${x}`).join("\n");
  }
  const row = e.row ? `  in row "${e.row.text}"${e.row.isTestKey ? "  (the test key)" : ""}` : "";
  return `click   "${e.text}"${row}`;
}

const prompt = `On ${domain}, do all of this in order, without waiting for me:
1. Sign up with Google if you don't have an account. Finish any welcome or setup screens.
2. Click your way to where API keys are made. Create a key named exactly ${label}
3. Wait 30 seconds. Then delete the key named ${label}, and only that one. Check it is gone.
4. Find account settings and look for how to close the account. Read every warning first. If it says this email or account can't
   sign up again, do NOT delete: leave the account and tell me the exact wording. Otherwise close the account.
Click things on the page like a user, don't jump ahead by typing URLs. Wait 3 seconds after each page loads. Never repeat a key.
If the new key has a Copy button, press it once.
Reject optional cookies. Leave or make marketing and newsletter boxes unticked. Accept terms only where signing up requires it.
Skip surveys where you can; where you can't, pick the most neutral answer and don't invent a company or personal details.
Look at every popup, banner and notice for a few seconds before closing it.
Stop and tell me if you see a CAPTCHA, a password or anything about payment.`;
console.log(`Test key name: ${label}\nRecording to: ${out}\n\nPaste this to Muse:\n\n${prompt}\n`);

let check: Check | null = null, lookedUp = false;
lookUpCheck(domain, domains).then((c) => {
  check = c;
  lookedUp = true;
  console.log(c ? `docs say a key check is: GET ${c.url} (header ${c.header})` : "no key check found in the docs");
});
let key = "", proved = false;
// deno-lint-ignore no-explicit-any
const recorded: any[] = [];
let stopping = false;
const oauthSeen = new Set<string>();
Deno.addSignalListener("SIGTERM", () => {
  stopping = true;
});
await Deno.writeTextFile(out, JSON.stringify({ kind: "run", domain, label, ts: Date.now() }) + "\n");
const end = Date.now() + minutes * 60_000;
let lastNew = Date.now(), had = 0;
while (Date.now() < end && !stopping) {
  if (recorded.length !== had) [had, lastNew] = [recorded.length, Date.now()];
  if (Date.now() - lastNew > idleMinutes * 60_000) {
    console.log(
      had
        ? `nothing new for ${idleMinutes} minutes: Muse is done or stuck, ask it which. Saving.`
        : `nothing recorded in ${idleMinutes} minutes: did Muse get the task, in this window? Stopping.`,
    );
    break;
  }
  for (const u of await googleUrls()) {
    const e = parseOauth(u, domain);
    const k = e ? JSON.stringify(e) : "";
    if (!e || oauthSeen.has(k)) continue;
    oauthSeen.add(k);
    recorded.push(e);
    await Deno.writeTextFile(out, k + "\n", { append: true });
    console.log(describe(e));
  }
  for (const line of await inTabs(js, [domain, ...AUTH_HOSTS])) {
    let events: unknown[];
    try {
      events = JSON.parse(line);
    } catch {
      continue;
    }
    for (const e of events) {
      await Deno.writeTextFile(out, JSON.stringify(e) + "\n", { append: true });
      recorded.push(e);
      const d = describe(e);
      if (d) console.log(d);
    }
  }
  if (!key) key = (await inTabs(readKey))[0] ?? "";
  if (key && !proved && lookedUp) {
    proved = true;
    const result = check ? await proveCheck(check, domains, key) : "no check to try";
    await Deno.writeTextFile(out, JSON.stringify({ kind: "check", check, result, ts: Date.now() }) + "\n", {
      append: true,
    });
    console.log(`key check: ${result}`);
    if (check) key = "used";
  }
  await new Promise((f) => setTimeout(f, 500));
}
{
  const dir = `${save}/${domain}`;
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(`${dir}/asks.json`, JSON.stringify(summarize(domain, recorded), null, 2) + "\n");
  console.log(`saved ${dir}`);
}
if (recorded.some((e) => e.kind === "oauth" || (e.kind === "seen" && e.what === "agreement"))) {
  console.log(`\nThis sign-up showed terms. Keep them in the recipe: deno task recipe-phases --terms <site> ${out}`);
}
Deno.exit(0);
