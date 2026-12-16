import { assertEquals } from "./_assert.ts";
import { parseOauth, summarize } from "../../tools/muse/asks.ts";

Deno.test("muse asks: Google scopes come from the sign-in URL, only for this site", () => {
  const url = (to: string) =>
    "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=secret&scope=openid%20profile%20email&redirect_uri=" +
    encodeURIComponent(to);
  assertEquals(parseOauth(url("https://auth.example.com/cb"), "example.com"), {
    kind: "oauth",
    provider: "google",
    to: "auth.example.com",
    scopes: ["email", "openid", "profile"],
  });
  assertEquals(parseOauth(url("https://notexample.com/cb"), "example.com"), null);
  assertEquals(parseOauth("https://mail.google.com/?scope=email", "example.com"), null);
});

Deno.test("muse asks: a recording sums up to what a user can be shown", () => {
  const box = {
    kind: "question",
    type: "checkbox",
    question: "Send me news",
    ticked: true,
    required: false,
    links: [],
  };
  const a = summarize("example.com", [
    { kind: "oauth", scopes: ["email", "openid"] },
    { kind: "seen", what: "agreement", text: "By continuing you agree", links: ["https://example.com/terms"] },
    { kind: "seen", what: "cookies", text: "We use cookies", buttons: ["Reject"] },
    { kind: "seen", what: "popup", text: "Keys expire in 30 days" },
    { kind: "popup", text: "Trial ends in 14 days" },
    box,
    { ...box, page: "another" },
    { kind: "question", type: "select", question: "Role", options: ["Dev", "Other"] },
    { kind: "answer", question: "Send me news", answer: "unticked" },
    { kind: "click", text: "Create" },
  ]);
  assertEquals(a.google, ["email", "openid"]);
  assertEquals(a.boxes, [{ question: "Send me news", tickedByDefault: true, required: false, links: [] }]);
  assertEquals(a.questions, [{ question: "Role", type: "select", options: ["Dev", "Other"] }]);
  assertEquals(a.popups, ["Keys expire in 30 days", "Trial ends in 14 days"]);
  assertEquals(a.cookies.length, 1);
  assertEquals(a.agreements.length, 1);
  assertEquals(a.answered.length, 1);
});
