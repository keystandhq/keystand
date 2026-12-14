// Setup page (welcome.html), opened on install and whenever the consent version changes: the three steps on one
// page. Step 2's "I agree" is the extension's one consent, to automation (signing in, signing up, reading emailed
// codes): it records {consent: {version, at, termsVersion}} in chrome.storage.local, and background.js takes no
// helper job, pairs nothing, handles no key and drives no page until consent.version is CONSENT_VERSION. Once
// paired, background.js also sends that record to the helper (~/.keystand/consents.json). Steps 1 and 3 update
// live from the background's status (only after consent: before it the helper isn't even looked for).
// Rendered outside the extension (screenshots, file serves) it stays a static page.
const $ = (id) => document.getElementById(id);
const ext = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id ? chrome : null;

const CONSENT_VERSION = "automation-2"; // keep in step with background.js
const TERMS_VERSION = "2026-12-14"; // legal/terms.md "Version:"

// Step 1 shows the one-liner for this computer: macOS and Linux (sh) or Windows (PowerShell). The page above it
// (welcome.html) carries the macOS/Linux text, so a page that never runs this script is still right for most people.
const INSTALL = {
  sh: { cmd: "curl -fsSL https://keystand.dev/install.sh | sh", where: "a terminal" },
  ps: { cmd: "irm https://keystand.dev/install.ps1 | iex", where: "PowerShell" },
};
function installFor(platform, ua) {
  // "Win32" / "Windows"; never match "Darwin" (it contains "win")
  return /^win/i.test(platform || "") || (!platform && /Windows NT/.test(ua || "")) ? INSTALL.ps : INSTALL.sh;
}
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
  $("agent-text").textContent = `Install Keystand: ${i.where === "PowerShell" ? "in PowerShell " : ""}run ${i.cmd} (it also starts Keystand), then run keystand doctor.`;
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

function show(s) {
  const agreed = !!(s && s.consent);
  $("ask").hidden = agreed;
  $("agreed").hidden = !agreed;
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
}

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

refresh();
setInterval(refresh, 2000);
