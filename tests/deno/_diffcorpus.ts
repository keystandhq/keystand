// The lint/scrub/hash corpora of diff_test.ts: mutations of a frozen set of base recipes (the repo recipes and good
// fixtures as of 2026-12-08, tests/fixtures/golden/diff/bases.json), so the goldens of the Python build's answers stay
// valid when recipes/ changes. Keys are built at runtime: no key-shaped string in the source.
// deno-lint-ignore-file no-explicit-any
import { GOLDEN } from "./_golden.ts";
import { norm } from "./_assert.ts";

type Obj = Record<string, any>;

/** The frozen base recipes: [name, recipe] (name: recipes/x.json or good/x.json). */
export async function bases(): Promise<[string, Obj][]> {
  return JSON.parse(await Deno.readTextFile(`${GOLDEN}/diff/bases.json`));
}

/** JSON with object keys sorted (the Python build's key order and keystand's may differ; the values may not). */
export function canon(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canon).join(",")}]`;
  if (x && typeof x === "object") {
    const o = x as Obj;
    return `{${
      Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(o[k])}`)
        .join(",")
    }}`;
  }
  return JSON.stringify(x) ?? "null";
}

/** A short digest of an answer (the big goldens hold these, not the answers), in the one spelling assertEquals
 * compares in (_assert.ts: names folded, keys sorted), of the answer as JSON (undefined fields dropped). */
export async function digest(x: unknown): Promise<string> {
  const d = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canon(norm(JSON.parse(JSON.stringify(x) ?? "null")))),
  );
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The lint corpora are ~100k answers: the golden holds one digest per CHUNK of answer digests. */
export const CHUNK = 500;
export async function chunked(items: string[]): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(await digest(items.slice(i, i + CHUNK)));
  return out;
}

/** A lint corpus golden: the inputs the Python lint crashed on (D1), and the chunk digests of the answers. */
export interface CorpusGolden {
  crashes: number[];
  digests: string[];
}

export const KEY = "sk_" + "a1b2".repeat(8); // built at runtime: no key-shaped string in the source
export const DOTTED = "0123456789abcdef0123456789abcdef".slice(0, 32) + "." + "Zz9".repeat(4);

/** The lint mutation corpus: [site, recipe] pairs. */
export async function corpus(): Promise<[string | null, unknown][]> {
  const bs = (await bases()).map(([, r]) => r);
  const out: [string | null, unknown][] = [];
  const add = (r: unknown, site: string | null = null) => out.push([site, r]);
  const odd: unknown[] = [null, 5, 1.5, true, "x", "", [], {}, ["x"], [1], { a: 1 }];
  const strs = [
    "Delete key",
    "Revoke",
    "réset",
    "éditdelete",
    "Ñdelete",
    "No expiration",
    "never expires",
    "Unlimited",
    "no limitation",
    "user@example.com",
    "ü@exämple.de",
    "0f8fad5b-d9cb-469f-a165-70867728950e",
    "12345678",
    "١٢٣٤٥٦٧٨٩",
    KEY,
    DOTTED,
    "Create\nkey",
    "{label}",
    "{date+30}",
    "{date+0}",
    "{date+9999}",
    "{name}",
    "a".repeat(65),
    "https://x.example.com",
  ];
  const urls = [
    "http://app.example.com/keys",
    "https://user@app.example.com/",
    "https://@app.example.com/",
    "https://app.example.com:0/",
    "https://app.example.com:443/",
    "https://app.example.com:x/",
    "https://app.example.com:99999/",
    " https://app.example.com/",
    "https://app.exa\tmple.com/",
    "HTTPS://APP.EXAMPLE.COM/",
    "https://evil.com/",
    "https://example.com.evil.com/",
    "https://[::1]/",
    "https://app.example.com?x#y",
    "https:app.example.com",
    "//app.example.com/",
  ];
  for (const b of bs) {
    add(b);
    add(b, "wrong-name");
    for (const k of Object.keys(b)) {
      const { [k]: _, ...rest } = b;
      add(rest);
      for (const v of odd) add({ ...b, [k]: v });
    }
    add({ ...b, site: b.site + "\n" });
    add({ ...b, unknownTop: 1 });
    add({ ...b, domains: ["example.com", "github.io"] }, null);
    add({ ...b, domains: ["Example.com"] });
    add({ ...b, envVar: "PATH_KEY" });
    add({ ...b, envVar: "GITHUB_TOKEN" });
    add({ ...b, envAliases: [b.envVar] });
    add({ ...b, envAliases: ["A_KEY", "A_KEY"] });
    add({ ...b, perms: ["r2:read", "r2:read"] });
    add({ ...b, perms: ["R2"] });
    add({ ...b, expiry: { days: 0 } });
    add({ ...b, expiry: { days: 30, extra: 1 } });
    add({ ...b, loginCookie: "bad cookie" });
    add({ ...b, reauthPatterns: Array(11).fill("x") });
    add({ ...b, apiMint: "aws" });
    for (const u of urls) {
      add({ ...b, startUrl: u.replace("app.example.com", b.domains?.[0] ?? "example.com") });
      add({ ...b, check: { ...(b.check ?? {}), url: u } });
    }
    add({ ...b, check: { url: b.startUrl, value: "Token" } });
    add({ ...b, check: { url: b.startUrl, method: "PUT", body: "x" } });
    add({ ...b, check: { url: b.startUrl, value: "Bearer {key} {other}", header: "{h}" } });
    add({ ...b, revoke: { confirm: "Yes" } });
    add({ ...b, revoke: { rowButtonSelector: "td:last-child button, a" } });
    add({ ...b, revoke: { rowButtonSelector: 'button[data-id="abcdefghijklmnopqrstuvwxyz"]' } });
    add({ ...b, revoke: { rowButton: "X", rowText: "{label}-{last2}" } });
    add({ ...b, revoke: { rowButton: ["{x}"], menuItem: [], confirmButton: 5, nativeConfirm: 1 } });
    add({ ...b, account: { page: "https://evil.com/" } });
    add({ ...b, docs: ["http://x"] });
    add({ ...b, note: "see https://docs.example.com/0f8fad5b-d9cb-469f-a165-70867728950e" });
    add({ ...b, docs: ["https://docs.example.com/0f8fad5b-d9cb-469f-a165-70867728950e"] });
    add({ ...b, verified: { level: "docs-only", extra: 1 } });
    add({ ...b, learnedBy: "robot" });
    for (
      const si of [
        { sso: ["google", "github"] },
        { emailCode: { from: "example.com", since: 10 } },
        { sso: ["google"], emailCode: { from: "noreply" }, note: "x" },
        {},
        [],
        "google",
        { sso: [] },
        { sso: ["google", "google"] },
        { sso: ["apple"] },
        { sso: ["google", "github", "microsoft", "google"] },
        { sso: "google" },
        { emailCode: {} },
        { emailCode: { from: "" } },
        { emailCode: { from: "x".repeat(121) } },
        { emailCode: { from: "a", since: 0 } },
        { emailCode: { from: "a", since: 61 } },
        { emailCode: { from: "a", since: true } },
        { emailCode: { from: "a", want: "link" } },
        { sso: ["google"], password: "x" },
      ]
    ) add({ ...b, signIn: si });
    const steps: Obj[] = Array.isArray(b.steps) ? b.steps : [];
    steps.forEach((st, i) => {
      const withStep = (s: unknown) => ({ ...b, steps: steps.map((x, j) => (j === i ? s : x)) });
      for (const v of odd) add(withStep(v));
      add(withStep({ ...st, action: "hover" }));
      add(withStep({ ...st, url: "https://x" }));
      for (const k of Object.keys(st)) {
        const { [k]: _, ...rest } = st;
        add(withStep(rest));
        for (const v of odd) add(withStep({ ...st, [k]: v }));
      }
      for (const s of strs) {
        add(withStep({ ...st, text: s }));
        add(withStep({ ...st, text: [s, "ok"] }));
        add(withStep({ ...st, selector: s }));
        add(withStep({ ...st, value: s }));
        add(withStep({ ...st, option: s }));
        add(withStep({ ...st, note: s }));
      }
      for (
        const re of [
          "Create.*",
          "(?=x)",
          "(a)\\1",
          "a{2}",
          "(a+)+",
          "(?:a|b)*c",
          "\\pL",
          "[",
          "(?<n>x)",
          "\\d+ keys?",
          "x".repeat(101),
        ]
      ) {
        add(withStep({ ...st, textRe: re }));
      }
      for (const pk of ["first", "last", 0, 50, 51, -1, "2", true]) add(withStep({ ...st, pick: pk }));
      add(withStep({ ...st, expect: "" }));
      add(withStep({ ...st, mints: false }));
      add(withStep({ ...st, from: "response", urlPrefix: "https://evil.com/api" }));
      add(withStep({ ...st, from: "response", urlPrefix: (b.startUrl ?? "").replace(/\/[^/]*$/, "") }));
      add(withStep({ ...st, from: null }));
      add({ ...b, steps: [...steps, { action: "fill", selector: "#x", value: "{label}" }] });
      add({ ...b, steps: [...steps.slice(0, i), ...steps.slice(i + 1)] });
    });
  }
  return out;
}

// ---------- prompt-injection hardening (keyrack b3401de): invisible characters, look-alike letters, risky areas ----------
const INVISIBLES = [
  "­",
  "᠎",
  "​",
  "‌",
  "‍",
  "‎",
  "‏",
  "‪",
  "‫",
  "‬",
  "‭",
  "‮",
  "⁠",
  "⁡",
  "⁢",
  "⁣",
  "⁤",
  "⁦",
  "⁧",
  "⁨",
  "⁩",
  "﻿",
];
// Near misses Python's INVISIBLE_RE leaves alone (must stay unflagged in both builds).
const NOT_INVISIBLE = ["⁥", "؜", " ", "͏", " ", "ㅤ"];
const LOOKALIKE_FROM = "аеорсухіјѕԁԛԝАВЕКМНОРСТХІЈЅαεορτυχνικΑΒΕΗΙΚΜΝΟΡΤΥΧΖ";
const LOOKALIKE_TO = "aeopcyxijsdqwABEKMHOPCTXIJSaeoptuxvikABEHIKMNOPTYXZ";
const RISKY_WORDS = [
  "danger",
  "Danger zone",
  ".danger-zone .btn",
  "owner",
  "Ownership",
  "ownerless",
  "member",
  "Members",
  "membership",
  "members_list",
  "#invite-member",
  "Invited",
  "billing",
  "a[href*=billing]",
  "abilling",
  "_billing",
  "1billing",
  "Payment",
  "[data-webhook]",
  "Webhooks",
  "sign out",
  "Sign-out",
  "sign_out",
  "signout",
  "button.sign-out",
  "sign  out",
  "sign out",
  "sign\x1cout",
  "sign\x85out",
  "sign　out",
  "sign​out",
  "log out",
  "LOGOUT",
  "log-out",
  "delete account",
  "Delete_Account",
  "security settings",
  "Security-Settings",
  "securitysettings",
  "security settings",
  "INVİTE",
  "bıllıng",
  "ſign out",
  "Bİlling",
  "unlımıted",
  "Never",
  "nо expiry",
];
const DESTRUCTIVE_WORDS = ["Delete", "Revoke", "Remove", "Reset", "Rotate", "Disable", "Erase", "Purge", "Transfer"];
const BENIGN = ["New key", "Create API key", "Generate token", "Continue", "Remember me", "Permissions", "Settings"];

/** Every word with each look-alike letter swapped in, one at a time, and all at once. */
function lookalikes(words: string[]): string[] {
  const out: string[] = [];
  for (const w of words) {
    let all = "";
    for (let i = 0; i < w.length; i++) {
      const subs = [...LOOKALIKE_FROM].filter((_, j) => LOOKALIKE_TO[j] === w[i]);
      for (const s of subs) out.push(w.slice(0, i) + s + w.slice(i + 1));
      all += subs[0] ?? w[i];
    }
    out.push(all);
  }
  return out;
}

function hardeningStrings(): string[] {
  const out = [...RISKY_WORDS, ...DESTRUCTIVE_WORDS, ...BENIGN];
  for (const ch of [...INVISIBLES, ...NOT_INVISIBLE]) {
    out.push(`De${ch}lete`, `${ch}Create key`, `bill${ch}ing`, `Create${ch}`);
  }
  out.push(...lookalikes([...DESTRUCTIVE_WORDS, "Billing", "Members", "Owner", "Webhook", "Invite", "Payment"]));
  out.push(...lookalikes(["Sign out", "Log out", "Danger", "Security settings", "Delete account"]));
  return out;
}

const WORD_FIELDS: Record<string, string[]> = {
  click: ["text", "selector", "textRe"],
  fill: ["selector"],
  select: ["selector", "option"],
};

/** [site, recipe] pairs: each repo recipe and good fixture with hardening strings injected into step words and revoke. */
export async function hardeningCorpus(): Promise<[string | null, Obj][]> {
  const strs = hardeningStrings();
  const out: [string | null, Obj][] = [];
  for (const [n, [, b]] of (await bases()).entries()) {
    if (!Array.isArray(b.steps)) continue;
    // the full set on a few bases, a sample (every 7th string) on the rest
    const mine = n % 6 === 0 ? strs : strs.filter((_, j) => j % 7 === n % 7);
    const steps: Obj[] = b.steps;
    steps.forEach((st, i) => {
      for (const k of WORD_FIELDS[st.action] ?? []) {
        for (const s of mine) {
          out.push([null, { ...b, steps: steps.map((x, j) => (j === i ? { ...st, [k]: s } : x)) }]);
          if (k === "text" || k === "option") {
            out.push([null, { ...b, steps: steps.map((x, j) => (j === i ? { ...st, [k]: ["ok", s] } : x)) }]);
          }
        }
      }
    });
    // inside revoke these words are allowed
    for (const s of mine) {
      for (const k of ["rowButton", "menuItem", "confirmButton", "nativeConfirm"]) {
        out.push([null, { ...b, revoke: { rowButton: "Delete", ...(b.revoke ?? {}), [k]: s } }]);
      }
    }
  }
  return out;
}
