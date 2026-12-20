// The update card (popup) and the toolbar's update facts (background). Pure: no network, no browser API calls.
// What it knows comes from the paired helper's GET /ext/version (this helper's version, the signed feed's latest
// released versions, the update command for how the CLI was installed) and from Chrome itself
// (runtime.onUpdateAvailable in background.js: a store copy downloaded a newer version). The extension never fetches anything
// to learn about updates. Version strings are re-checked here before they are shown, and the CLI command is shown only
// when it is one of the fixed commands the CLI knows (src/core/update.ts UPDATE_COMMANDS): nothing the helper sends
// becomes a command the person is told to run unless it is on this list.

const UPDATE_COMMANDS_KNOWN = [
  "brew upgrade keystand",
  "npm install -g keystand",
  "keystand update",
  "keystand update --install",
  "curl -fsSL https://keystand.dev/install.sh | sh",
  "irm https://keystand.dev/install.ps1 | iex",
  "git pull && deno task compile",
  "git pull",
];
const UPDATE_VERSION_RE = /^\d{1,5}(\.\d{1,5}){0,3}(-[0-9A-Za-z.-]{1,32})?$/;
const updVersion = (v) => (typeof v === "string" && v.length <= 48 && UPDATE_VERSION_RE.test(v) ? v : null);
// Is version a newer than b? (numbers only: Chrome extension versions have no suffix)
const updNewer = (a, b) => {
  if (!updVersion(a) || !updVersion(b)) return false;
  const x = a.split("-")[0].split(".").map(Number), y = b.split("-")[0].split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
const updSide = (s) => {
  const o = s && typeof s === "object" ? s : {};
  return { current: updVersion(o.current), latest: updVersion(o.latest), updateAvailable: o.updateAvailable === true,
    required: o.required === true };
};

/** Which side is too old. An older helper (before engine 20) also said "helper-old" when this extension's engine was
 * merely above its own: that is no reason to update (the helper sends only jobs it knows, and each engine only adds), so
 * "helper-old" counts only when the CLI is below the feed's minCli (cli.required). */
function pairVerdict(v) {
  const said = ["extension-old", "helper-old", "both"].includes(v.incompatible) ? v.incompatible : null;
  const cliRequired = !!(v.cli && v.cli.required === true);
  if (said === "helper-old") return cliRequired ? "helper-old" : null;
  if (said === "both") return cliRequired ? "both" : "extension-old";
  return said;
}

/** The helper's /ext/version answer, cleaned: anything unexpected becomes unknown (null / false). */
function cleanVersions(v) {
  if (!v || typeof v !== "object" || v.schema !== "keystand.versions/1") return null;
  return {
    cli: updSide(v.cli),
    extension: updSide(v.extension),
    incompatible: pairVerdict(v),
    command: UPDATE_COMMANDS_KNOWN.includes(v.command) ? v.command : null,
    restart: "After upgrading, restart the helper: run keystand stop, then keystand start.",
  };
}

/** The toolbar's update fact: "incompatible" | "update" | null. A store update Chrome already downloaded counts. */
function updateFact(versions, storeUpdate, current) {
  const v = cleanVersions(versions);
  if (v && v.incompatible) return "incompatible";
  const store = !!storeUpdate && updNewer(storeUpdate.version, current);
  if (store || (v && (v.cli.updateAvailable || v.cli.required || v.extension.updateAvailable || v.extension.required))) {
    return "update";
  }
  return null;
}

/** The cards the popup shows, as data (popup.js turns them into elements; tests read them as they are):
 * [{id, title, pill?, lines: [string], cmds: [string], button?: {label, msg}}]. `u` = the background's status.update:
 * {versions (helper /ext/version or null), storeUpdate ({version} from onUpdateAvailable or null), current (this
 * manifest's version), packed (the manifest has an update_url: a store copy), busy (a run is going)}. */
function updateCards(u) {
  const o = u || {};
  const v = cleanVersions(o.versions);
  const current = updVersion(o.current);
  const storeLatest = o.storeUpdate && updNewer(o.storeUpdate.version, current) ? o.storeUpdate.version : null;
  const cards = [];
  const inc = v ? v.incompatible : null;
  if (inc) {
    const say = {
      "extension-old": "This extension is older than your Keystand CLI: update the extension.",
      "helper-old": "Your Keystand CLI is older than this extension: update the CLI.",
      both: "Your Keystand CLI and this extension don't match: update both.",
    }[inc];
    cards.push({ id: "incompatible", title: "Update needed", pill: "Action needed", lines: [say], cmds: [] });
  }
  const extLatest = storeLatest || (v && (v.extension.updateAvailable || v.extension.required) ? v.extension.latest : null);
  if (extLatest || inc === "extension-old" || inc === "both") {
    const card = { id: "extension", title: extLatest && current ? `Extension update available (${current} → ${extLatest})` : "Update the extension",
      lines: [], cmds: [] };
    if (o.packed) {
      card.lines.push(storeLatest ? "Chrome has downloaded it. Updating restarts the extension." : "Chrome will fetch it from the Chrome Web Store.");
      if (o.busy) card.lines.push("A key run is going: update after it ends.");
      card.button = { label: "Update now", msg: "ext-update", disabled: !!o.busy };
    } else {
      card.lines.push("This is a developer copy. In your Keystand folder run:");
      card.cmds.push("git pull", "keystand reload");
    }
    cards.push(card);
  }
  const cliWanted = v && (v.cli.updateAvailable || v.cli.required || inc === "helper-old" || inc === "both");
  if (cliWanted) {
    const card = { id: "cli", title: v.cli.latest && v.cli.current && v.cli.updateAvailable
      ? `Keystand CLI update available (${v.cli.current} → ${v.cli.latest})` : "Update the Keystand CLI", lines: [], cmds: [] };
    if (v.command) {
      card.lines.push("Run in a terminal:");
      card.cmds.push(v.command);
    } else {
      card.lines.push("Run keystand update in a terminal to see how.");
    }
    card.lines.push(v.restart);
    cards.push(card);
  }
  return cards;
}

if (typeof module !== "undefined") module.exports = { cleanVersions, updateFact, updateCards, UPDATE_COMMANDS_KNOWN };
