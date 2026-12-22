// The page side of the failure record (src/core/capsule.ts): looks at the page a run stopped on and reports names and counts
// only. It reads no input's value and no text of the page beyond control names; nothing is clicked.
import { nameOf } from "./name_of.ts";
import { type Snapshot } from "../core/capsule.ts";
import type { PwPage } from "./run.ts";

export async function snapshotPage(page: PwPage): Promise<Snapshot | null> {
  const js = `((nameOf) => {
    const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    const all = (s) => [...document.querySelectorAll(s)].filter(vis);
    const ctl = all("button, [role=button], a[href], [role=menuitem], [role=tab], summary");
    const inputs = all("input:not([type=hidden]), textarea, select");
    const kind = (e) => e.tagName === "TEXTAREA" ? "textarea" : e.tagName === "SELECT" ? "select" : (e.getAttribute("type") || "text").toLowerCase();
    const frames = [...document.querySelectorAll("iframe")];
    return {
      controls: ctl.slice(0, 80).map((e) => nameOf(e, { noHref: true })),
      counts: {
        buttons: all("button, [role=button]").length, links: all("a[href]").length, inputs: inputs.length,
        dialogs: all("dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]").length, iframes: frames.length,
        forms: all("form").length,
      },
      inputKinds: inputs.slice(0, 40).map(kind),
      signs: { captcha: frames.some((f) => /captcha|challenge|turnstile/i.test((f.getAttribute("src") || "") + (f.title || ""))) },
    };
  })(${nameOf.toString()})`;
  try {
    return (await (page as unknown as { evaluate(e: string): Promise<Snapshot> }).evaluate(js)) ?? null;
  } catch {
    return null;
  }
}
