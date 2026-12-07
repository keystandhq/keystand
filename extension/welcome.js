// Welcome (consent) page, opened on install and whenever the disclosure version changes. "I agree" records
// {consent: {version, at, termsVersion}} in chrome.storage.local; background.js takes no helper job, pairs nothing,
// handles no key and drives no page until consent.version is CONSENT_VERSION. Reading Gmail is a second, separate
// consent ({gmailConsent: {version, on, at}}), off by default, also switchable from the popup.
// Rendered outside the extension (screenshots, file serves) it stays a static page.
const $ = (id) => document.getElementById(id);
const storage = typeof chrome !== "undefined" ? chrome.storage?.local : null;
const tabs = typeof chrome !== "undefined" ? chrome.tabs : null;

const CONSENT_VERSION = "disclosure-1"; // keep in step with background.js
const GMAIL_CONSENT_VERSION = "gmail-1";
const TERMS_VERSION = "2026-12-07"; // legal/terms.md "Version:"

function showGmail(on) {
  $("gmail-state").textContent = on ? "On: Keystand may read sign-in codes as described above." : "Off: Keystand never opens Gmail.";
  $("gmail-on").hidden = !!on;
  $("gmail-off").hidden = !on;
}

function agreed(gmailOn) {
  $("ask").hidden = true;
  $("done").hidden = false;
  showGmail(gmailOn);
}

$("connect").addEventListener("click", async () => {
  if (!storage) return;
  await storage.set({ consent: { version: CONSENT_VERSION, at: new Date().toISOString(), termsVersion: TERMS_VERSION } });
  const got = await storage.get("gmailConsent");
  agreed(!!(got.gmailConsent && got.gmailConsent.on));
});

$("gmail-on").addEventListener("click", async () => {
  if (!storage) return;
  await storage.set({ gmailConsent: { version: GMAIL_CONSENT_VERSION, on: true, at: new Date().toISOString() } });
  showGmail(true);
});
$("gmail-off").addEventListener("click", async () => {
  if (!storage) return;
  await storage.set({ gmailConsent: { version: GMAIL_CONSENT_VERSION, on: false, at: new Date().toISOString() } });
  showGmail(false);
});

$("later").addEventListener("click", async () => {
  try {
    const tab = tabs ? await tabs.getCurrent() : null;
    if (tab) await tabs.remove(tab.id);
    else window.close();
  } catch {
    window.close();
  }
});

if (storage) {
  storage.get(["consent", "gmailConsent"]).then((got) => {
    const g = got.gmailConsent;
    if (got.consent && got.consent.version === CONSENT_VERSION) agreed(!!(g && g.version === GMAIL_CONSENT_VERSION && g.on));
  }).catch(() => {});
}
