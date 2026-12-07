// Welcome (consent) page. Connect records the consent only — {consentedAt, textVersion} in
// chrome.storage.local; pairing with the helper is wired up later by the pair flow.
// Rendered outside the extension (screenshots, file serves) it stays a static page.
const $ = (id) => document.getElementById(id);
const storage = typeof chrome !== "undefined" ? chrome.storage?.local : null;
const tabs = typeof chrome !== "undefined" ? chrome.tabs : null;

function connected() {
  $("ask").hidden = true;
  $("done").hidden = false;
}

$("connect").addEventListener("click", async () => {
  if (!storage) return;
  // The consent records which welcome text and which Terms version the person agreed to (legal/terms.md "Version:").
  await storage.set({ consentedAt: new Date().toISOString(), textVersion: "welcome-2", termsVersion: "2026-12-07" });
  connected();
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

if (storage) storage.get("consentedAt").then((got) => got.consentedAt && connected()).catch(() => {});
