// Setup page (welcome.html), opened on install and whenever the consent version changes: the three steps on one
// page. Step 2's "I agree" is the extension's one consent, to automation (signing in, signing up, reading emailed
// codes): it records {consent: {version, at, termsVersion}} in chrome.storage.local, and background.js takes no
// helper job, pairs nothing, handles no key and drives no page until consent.version is CONSENT_VERSION. Once
// paired, background.js also sends that record to the helper (~/.keystand/consents.json). Steps 1 and 3 update
// live from the background's status (only after consent: before it the helper isn't even looked for).
// Step 4 is the first-run tour (extension/tour.js; docs/cli.md): get a first key and use it once.
// Rendered outside the extension (screenshots, file serves) it stays a static page.
const $ = (id) => document.getElementById(id);
const ext = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id ? chrome : null;

const CONSENT_VERSION = "automation-3"; // keep in step with background.js (automation-2 still counts, without the age statement)
const TERMS_VERSION = "2026-12-17"; // legal/terms.md "Version:"

// Step 1 shows the one-liner for this computer: macOS and Linux (sh) or Windows (PowerShell). The page above it
// (welcome.html) carries the macOS/Linux text, so a page that never runs this script is still right for most people.
const INSTALL = {
  sh: { cmd: "curl -fsSL https://keystand.dev/install.sh | sh", where: "a terminal" },
  ps: { cmd: "irm https://keystand.dev/install.ps1 | iex", where: "PowerShell" },
};
function isWindows(platform, ua) {
  // "Win32" / "Windows"; never match "Darwin" (it contains "win")
  return /^win/i.test(platform || "") || (!platform && /Windows NT/.test(ua || ""));
}
function installFor(platform, ua) {
  return isWindows(platform, ua) ? INSTALL.ps : INSTALL.sh;
}
// The tour's audio folder as a person on this computer writes it (src/core/platform.ts showPath, the same rule).
let tourDir = "~/.keystand/tour";
function platformOf() {
  try {
    const nav = typeof navigator !== "undefined" ? navigator : {};
    return [(nav.userAgentData && nav.userAgentData.platform) || nav.platform || "", nav.userAgent || ""];
  } catch (_) { return ["", ""]; }
}
{
  const [platform, ua] = platformOf();
  const i = installFor(platform, ua);
  $("install-cmd").textContent = i.cmd;
  $("install-label").textContent = `Paste this in ${i.where}:`;
  $("agent-text").textContent = agentPrompt(i);
  if (isWindows(platform, ua)) tourDir = "%USERPROFILE%\\.keystand\\tour";
}

// The prompt a person pastes to their coding agent: install, `keystand setup` (the agent explains each step and answers
// for the person only after that, docs/invariants.md "Human in the loop"), Allow automation, pair, tour. The steps only
// the human can do are named as asks.
function agentPrompt(i) {
  return `Install Keystand: ${i.where === "PowerShell" ? "in PowerShell " : ""}run ${i.cmd} (it also starts Keystand). ` +
    "Then run keystand setup: explain each step to me in plain words first, and ask me which choices I want. " +
    "Then ask me to click Allow automation on the Keystand setup page in Chrome and to read you the 6-digit code in " +
    "the Keystand extension's popup; run keystand pair with that code. Then run keystand tour. If it says I need an " +
    "account or a setting, tell me that step.";
}

for (const b of document.querySelectorAll("button.copy")) {
  b.addEventListener("click", async () => {
    const text = $(b.dataset.copy).textContent.trim();
    try {
      await navigator.clipboard.writeText(text);
      b.classList.add("copied");
      b.setAttribute("aria-label", "Copied");
      setTimeout(() => { b.classList.remove("copied"); b.setAttribute("aria-label", "Copy"); }, 1500);
    } catch (_) { /* clipboard refused: the text is on the page */ }
  });
}

function done(id, yes) {
  $(id).classList.toggle("done", !!yes);
}

// An earlier agreement (automation-2) stays valid; the page offers the added age statement until it is given.
async function showAgeAdd() {
  try {
    const r = await ext.storage.local.get("consent");
    $("age-add").hidden = !!(r && r.consent && r.consent.version === CONSENT_VERSION);
  } catch (_) { /* no storage here (a static page): nothing to offer */ }
}

function show(s) {
  const agreed = !!(s && s.consent);
  $("ask").hidden = agreed;
  $("agreed").hidden = !agreed;
  if (agreed) showAgeAdd();
  done("step-consent", agreed);
  const up = !!(s && s.nextServer);
  $("install-ok").hidden = !up;
  done("step-install", up);
  const paired = !!(s && s.paired);
  done("step-pair", paired);
  $("pair-ok").hidden = !paired;
  $("pair-ask").hidden = paired || !(agreed && s.nextPairCode);
  $("pair-wait").hidden = paired || !$("pair-ask").hidden;
  $("pair-wait").textContent = !agreed ? "After steps 1 and 2." : "Waiting for Keystand to start (step 1).";
  if (s && s.nextPairCode) $("pair-cmd").textContent = `keystand pair ${s.nextPairCode}`;
  showSettings(s && s.setup);
  showTour(s, paired);
}

// What `keystand setup` already decided, read from the helper once paired (never a fixed sentence): whether signing up
// is on, and the terminal's own yes. Before pairing nothing is known here, so the page only says where it is set.
const AUTONOMY_WORDS = { full: "Full autonomy", ask: "Asks before new keys", custom: "Custom autonomy" };
function showSettings(st) {
  const known = !!(st && typeof st.signUp === "boolean");
  const base = "What Keystand may do without asking (sign-in, sign-up, email codes, creating and deleting keys) is set " +
    "in a terminal: keystand setup, or each switch with keystand settings.";
  $("control-text").textContent = known
    ? `${base} Right now signing up is ${st.signUp ? "on" : "off"}` +
      (AUTONOMY_WORDS[st.autonomy] ? ` (${AUTONOMY_WORDS[st.autonomy]}).` : ".")
    : base;
  // the "allow sign-up first" block only while signing up is off (or not known yet)
  $("tour-signup-block").hidden = known && st.signUp;
  const at = st && typeof st.terminalAgreedAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(st.terminalAgreedAt)
    ? st.terminalAgreedAt
    : null;
  $("agreed-terminal").hidden = !at;
  if (at) $("agreed-terminal").textContent = `You also agreed in your terminal (keystand setup) on ${at}: one agreement.`;
}

// Step 4 (extension/tour.js has the view logic): the first key and one thing it does. The CLI does the work; this shows
// the helper's record of it. Never a key: the result is a weather line, or an mp3 the helper holds for the Play button.
let tourShowSteps = false;
let tourAudioUrl = null;
function showTour(s, paired) {
  const v = tourView(s);
  const done = v.phase === "done";
  $("step-tour").classList.toggle("done", done);
  $("tour-wait").hidden = v.phase !== "wait";
  $("tour-wait").textContent = paired ? "Loading…" : "After steps 1 to 3.";
  $("tour-ask").hidden = v.phase !== "choose";
  $("tour-progress").hidden = v.phase !== "progress";
  $("tour-note").hidden = !v.note;
  $("tour-note").textContent = v.note;
  v.steps.forEach((st, i) => {
    $(`prog-${i + 1}`).classList.toggle("active", st === "active");
    $(`prog-${i + 1}`).classList.toggle("done", st === "done");
  });
  // once the tour is done the setup collapses to one small panel (the steps stay one click away)
  $("ready").hidden = !done;
  $("steps").hidden = done && !tourShowSteps;
  if (!done) return;
  const r = v.result;
  $("tour-line").hidden = !(r && r.kind === "weather");
  if (r && r.kind === "weather") $("tour-line").textContent = r.line;
  $("tour-play-row").hidden = !(r && r.kind === "audio");
}

async function playTour() {
  if (!ext) return;
  $("tour-play").disabled = true;
  $("tour-play-note").textContent = "Loading…";
  try {
    if (!tourAudioUrl) {
      const r = await ext.runtime.sendMessage({ type: "tour-audio" });
      if (!r || !r.ok) throw new Error("none");
      tourAudioUrl = URL.createObjectURL(new Blob([tourBytes(r.audio)], { type: "audio/mpeg" }));
      $("tour-audio").src = tourAudioUrl;
    }
    await $("tour-audio").play(); // a click is the user gesture Chrome needs
    $("tour-play-note").textContent = "";
  } catch (_) {
    $("tour-play-note").textContent = `Couldn't play it here. Run keystand tour deepgram again; it also saves the file under ${tourDir}.`;
  }
  $("tour-play").disabled = false;
}
$("tour-play").addEventListener("click", playTour);
$("show-steps").addEventListener("click", () => { tourShowSteps = true; $("steps").hidden = false; });

async function refresh() {
  if (!ext) return;
  try { show(await ext.runtime.sendMessage({ type: "status" })); } catch (_) {}
}

$("agree").addEventListener("click", async () => {
  if (!ext) return;
  await ext.storage.local.set({ consent: { version: CONSENT_VERSION, at: new Date().toISOString(), termsVersion: TERMS_VERSION } });
  await ext.storage.local.remove("gmailConsent").catch(() => {}); // the old, separate Gmail switch: merged into this consent
  refresh();
});

// An earlier agreement (automation-2) stays valid; this adds the age statement to it, only when the person presses it.
$("age-yes").addEventListener("click", async () => {
  if (!ext) return;
  await ext.storage.local.set({ consent: { version: CONSENT_VERSION, at: new Date().toISOString(), termsVersion: TERMS_VERSION } });
  refresh();
});

refresh();
setInterval(refresh, 2000);
