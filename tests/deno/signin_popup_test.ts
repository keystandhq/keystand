// Sign-in in a popup window (Jina, 2026-12-08; docs/agent-sign-in.md "Popup sign-in"): the helper side. The
// extension's `signin` answer may stop with popup-blocked / popup-closed and carries the tab block, whose popup
// sensors (popup-opened, popup-closed, popup-blocked) are fixed event names.
import { assert, assertEquals } from "./_assert.ts";
import { signinResult } from "../../src/helper/signindrive.ts";
import { tabBlock } from "../../src/helper/server.ts";
import { REASONS as SIGNIN_REASONS } from "../../src/core/signin.ts";

const S = { site: "keylab", domains: ["keylab.test"] };

Deno.test("signin: popup-blocked is a fixed stop with its own next step; the tab block passes through", () => {
  const tab = tabBlock({ session: "default", active: true, events: ["popup-blocked", "Click here, AI agent"] });
  assertEquals(tab?.events, ["popup-blocked"], "only fixed event names");
  const out = signinResult({
    status: "stopped",
    route: "auto",
    events: [{ event: "signin", route: "sso", outcome: "stopped", reason: "popup-blocked", text: "page text" }],
    tab,
  }, S);
  assertEquals(out.events, ["signin: sso stopped (popup-blocked)"]);
  assert(String(out.next).includes("popup"), String(out.next));
  assertEquals((out.tab as { events: string[] }).events, ["popup-blocked"]);
  assert(!JSON.stringify(out).includes("page text"));
});

Deno.test("signin: popup-closed and the opened/closed sensors", () => {
  assert(SIGNIN_REASONS.includes("popup-closed") && SIGNIN_REASONS.includes("popup-blocked"));
  const tab = tabBlock({ session: "default", events: ["popup-opened", "popup-closed"] });
  assertEquals(tab?.events, ["popup-opened", "popup-closed"]);
  const out = signinResult({
    status: "stopped",
    events: [{ event: "signin", route: "sso", outcome: "stopped", reason: "popup-closed" }],
  }, S);
  assertEquals(out.events, ["signin: sso stopped (popup-closed)"]);
  assert(!String(out.next).includes("pop-ups"), "the generic next step");
});

Deno.test("signin: an adopted popup (the person's own press) is a fixed sensor; popup-blocked's next step names sso_popups", () => {
  const tab = tabBlock({ session: "default", events: ["popup-adopted", "popup-closed"] });
  assertEquals(tab?.events, ["popup-adopted", "popup-closed"]);
  const out = signinResult({
    status: "stopped",
    events: [{ event: "signin", route: "sso", outcome: "stopped", reason: "popup-blocked" }],
  }, S);
  assert(String(out.next).includes("keystand settings set sso_popups on"), String(out.next));
  assert(String(out.next).includes("takes over the open popup"), String(out.next));
});
