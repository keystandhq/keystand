// The first-run tour as the setup page and the popup show it (docs/cli.md). Pure view logic over the background's
// `tour` status field (state, stage, site, keys, firstTime, result: the helper's own record; no secrets, never a key).
// The CLI makes the key and the demo call; this only shows where it is. Loaded by welcome.html and popup.html.
const TOUR_CMD = { deepgram: "keystand tour deepgram", weatherapi: "keystand tour weather" };
const TOUR_AGENT =
  "Run keystand tour. It gets my first API key from my browser and uses it once so I can see it work. Never ask me to paste a key.";
const TOUR_PROGRESS = ["Signing in and creating your key", "Delivering it and trying it out", "Done"];
const TOUR_NOTES = {
  "needs-human": "Keystand needs you for one step first. Run keystand tour in your terminal and it says what.",
  "demo-failed":
    "Your key was delivered and works. Only the demo call failed. Run keystand tour again and it says why.",
};

// phase: "wait" (not paired yet) | "choose" | "progress" | "done"
function tourView(s) {
  const t = s && s.paired && s.tour && typeof s.tour === "object" ? s.tour : null;
  if (!t) return { phase: "wait", steps: [], note: "", result: null, banner: false };
  const R = (a, b, c) => [a, b, c];
  if (t.state === "done") {
    return { phase: "done", steps: R("done", "done", "done"), note: "", result: t.result || null, banner: false };
  }
  if (t.stage === "getting-key") {
    return { phase: "progress", steps: R("active", "todo", "todo"), note: "", result: null, banner: true };
  }
  if (t.stage === "demo") {
    return { phase: "progress", steps: R("done", "active", "todo"), note: "", result: null, banner: true };
  }
  return {
    phase: "choose",
    steps: R("todo", "todo", "todo"),
    note: TOUR_NOTES[t.stage] || "",
    result: null,
    banner: true,
  };
}

// "UklGR..." (base64 from the helper) -> bytes for a Blob
function tourBytes(b64) {
  const bin = atob(String(b64 || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
