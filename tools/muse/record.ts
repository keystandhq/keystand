// Record Muse walking a site: deno task learn-muse <domain> --window <Chrome window id> [--minutes 20] [--save <dir>]
// Reads only https tabs on <domain> and its subdomains in that one Chrome window (macOS; "Allow JavaScript from Apple Events" must be on in its
// profile). Writes keystand-muse-<domain>.jsonl in the temp folder. A key value is held in memory for the check, never printed.
import { type Check, lookUpCheck, proveCheck } from "./check.ts";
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
const label = "ks-muse-" + crypto.randomUUID().slice(0, 4);
const domains = [domain, `www.${domain}`, `api.${domain}`];
// Raw recordings are kept: they go straight into the private keystand-internal checkout (beside this one), as they happen.
const save = flag("--save") ?? new URL("../../../keystand-internal/recordings", import.meta.url).pathname;
if (!await Deno.stat(save).then((s) => s.isDirectory, () => false)) {
  console.error(
    `no folder to keep the recording in: ${save}\nclone keystand-internal beside this repo, or pass --save <dir>`,
  );
  Deno.exit(2);
}
await Deno.mkdir(`${save}/${domain}`, { recursive: true });
const out = `${save}/${domain}/${new Date().toISOString().slice(0, 16).replace(":", "")}-${label}.jsonl`;
const js = (await Deno.readTextFile(new URL("recorder.js", import.meta.url))).replace(
  "__KS_LABEL__",
  JSON.stringify(label),
);
const readKey = `(function(){var L=${JSON.stringify(label)},f=[];
  [].forEach.call(document.querySelectorAll("tr,[role=row],li,dialog,[role=dialog]"),function(r){
    if(r.innerText.indexOf(L)<0)return;
    [].forEach.call(r.querySelectorAll("code,input,td,span"),function(e){
      var t=(e.value||e.textContent||"").trim();
      if(/^(?=.*\\d)[A-Za-z0-9_.\\-]{24,}$/.test(t)&&f.indexOf(t)<0)f.push(t);});});
  return f.length===1?f[0]:"";})()`;

const script = `on run argv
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
        if h is "${domain}" or h ends with ".${domain}" then
          try
            set out to out & (execute t javascript (item 1 of argv)) & linefeed
          end try
        end if
      end repeat
    end repeat
  end tell
  return out
end run`;
async function inTabs(code: string): Promise<string[]> {
  const r = await new Deno.Command("osascript", { args: ["-e", script, code], stdout: "piped", stderr: "null" })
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
4. Find account settings and close the account.
Click things on the page like a user, don't jump ahead by typing URLs. Wait 3 seconds after each page loads. Never repeat a key.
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
// raw recordings are kept: in the private keystand-internal checkout when it is beside this one, else in ~/.keystand
const internal = new URL("../../../keystand-internal/", import.meta.url).pathname;
const save = flag("--save") ??
  (await Deno.stat(internal).then(() => true, () => false)
    ? `${internal}recordings/muse`
    : `${Deno.env.get("HOME")}/.keystand/recordings/muse`);
let stopping = false;
const oauthSeen = new Set<string>();
Deno.addSignalListener("SIGTERM", () => {
  stopping = true;
});
await Deno.writeTextFile(out, JSON.stringify({ kind: "run", domain, label, ts: Date.now() }) + "\n");
const end = Date.now() + minutes * 60_000;
while (Date.now() < end && !stopping) {
  for (const u of await googleUrls()) {
    const e = parseOauth(u, domain);
    const k = e ? JSON.stringify(e) : "";
    if (!e || oauthSeen.has(k)) continue;
    oauthSeen.add(k);
    recorded.push(e);
    await Deno.writeTextFile(out, k + "\n", { append: true });
    console.log(describe(e));
  }
  for (const line of await inTabs(js)) {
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
  await Deno.copyFile(out, `${dir}/${new Date().toISOString().slice(0, 16).replace(":", "")}.jsonl`);
  await Deno.writeTextFile(`${dir}/asks.json`, JSON.stringify(summarize(domain, recorded), null, 2) + "\n");
  console.log(`saved ${dir}`);
}
if (recorded.some((e) => e.kind === "oauth" || (e.kind === "seen" && e.what === "agreement"))) {
  console.log(`\nThis sign-up showed terms. Keep them in the recipe: deno task recipe-phases --terms <site> ${out}`);
}
Deno.exit(0);
