// Record Muse walking a site: deno task learn-muse <domain> --window <Chrome window id> [--minutes 20]
// Reads only https tabs on <domain> and its subdomains in that one Chrome window (macOS; "Allow JavaScript from Apple Events" must be on in its
// profile). Writes keystand-muse-<domain>.jsonl in the temp folder. A key value is held in memory for the check, never printed.
import { type Check, lookUpCheck, proveCheck } from "./check.ts";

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
const out = `${(Deno.env.get("TMPDIR") ?? "/tmp").replace(/\/$/, "")}/keystand-muse-${domain}.jsonl`;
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

// deno-lint-ignore no-explicit-any
function describe(e: any): string {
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
Stop and tell me if you see a CAPTCHA, a password or anything about payment.`;
console.log(`Test key name: ${label}\nRecording to: ${out}\n\nPaste this to Muse:\n\n${prompt}\n`);

let check: Check | null = null, lookedUp = false;
const lookup = lookUpCheck(domain, domains).then((c) => {
  check = c;
  lookedUp = true;
  console.log(c ? `docs say a key check is: GET ${c.url} (header ${c.header})` : "no key check found in the docs");
});
let key = "", proved = false;
await Deno.writeTextFile(out, JSON.stringify({ kind: "run", domain, label, ts: Date.now() }) + "\n");
const end = Date.now() + minutes * 60_000;
while (Date.now() < end) {
  for (const line of await inTabs(js)) {
    let events: unknown[];
    try {
      events = JSON.parse(line);
    } catch {
      continue;
    }
    for (const e of events) {
      await Deno.writeTextFile(out, JSON.stringify(e) + "\n", { append: true });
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
await lookup;
