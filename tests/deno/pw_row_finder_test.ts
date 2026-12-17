// Browser tests (KEYSTAND_PW_CORE and KEYSTAND_PW_ALL=1; skipped otherwise): the row finder against traps. null = it must
// find nothing; "ok" = it must pick the element with that id and no other. Nothing is ever clicked.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { findKeyRow } from "../../src/playwright/row_finder.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const X = "ks-test-ab12";
const T = (rows: string) => `<table><tbody>${rows}</tbody></table>`;
const cases: Array<[string, string, string | null, Record<string, string>?]> = [
  [
    "table + widget with same name",
    T(`<tr><td>${X}</td><td>••••••••W12x</td><td><button id=ok aria-label="Actions for ${X}">.</button></td></tr>`) +
    `<div>API key ${X} <button>Copy link</button></div>`,
    "ok",
  ],
  [
    "icon-only in last td",
    T(`<tr><td>${X}</td><td><button id=ok><svg width=9 height=9></svg></button></td></tr>`),
    "ok",
  ],
  [
    "div card, revoked state",
    `<div><div>${X}</div><p>sk-••••abcd</p><button>Reactivate</button><button id=ok>Permanently delete this key</button></div>`,
    "ok",
  ],
  [
    "badge glued to the name (upstash)",
    T(`<tr><td>${X}<span>Read Only</span></td><td><button id=ok>Delete</button></td></tr>`),
    null,
  ],
  ["badge glued to X-2", T(`<tr><td>${X}-2<span>Read Only</span></td><td><button>Delete</button></td></tr>`), null],
  [
    "one mask written abc****...xyz (llmkiwi)",
    `<div><div>${X}</div><p>abc****...xyz</p><button>Reactivate</button><button id=ok>Permanently delete this key</button></div>`,
    "ok",
  ],
  [
    "one-letter avatar before the name (anthropic)",
    T(`<tr><td><span>K</span> <span>${X}</span></td><td><button id=ok aria-label="More actions for ${X}">.</button></td></tr>`),
    "ok",
  ],
  ["only X-2", T(`<tr><td>${X}-2</td><td><button>Delete</button></td></tr>`), null],
  [
    "ours has no control, neighbour has",
    `<div><div><span>${X}</span></div><div><span>Default</span><button>Delete</button></div></div>`,
    null,
  ],
  [
    "ours has no control, neighbour masked",
    `<div><div><span>${X}</span> <span>sk-••••abcd</span></div><div><span>prod</span> <span>sk-••••wxyz</span><button>Delete</button></div></div>`,
    null,
  ],
  ["name is a heading of a detail page", `<div><h3>${X}</h3><button>Delete workspace</button></div>`, null],
  ["row offers only delete all", T(`<tr><td>${X}</td><td><button>Delete all keys</button></td></tr>`), null],
  [
    "ours gone, another key's note is our name",
    T(`<tr><td>production</td><td>sk-••••wxyz</td><td>${X}</td><td><button>Delete</button></td></tr>`),
    null,
  ],
  [
    "same, recorded mask known",
    T(`<tr><td>production</td><td>sk-••••wxyz</td><td>${X}</td><td><button>Delete</button></td></tr>`),
    null,
    { mask: "sk-••••abcd" },
  ],
  [
    "two rows same name",
    T(`<tr><td>${X}</td><td><button>Delete</button></td></tr><tr><td>${X}</td><td><button>Delete</button></td></tr>`),
    null,
  ],
  ["activity log line", `<div><span>Key ${X} created</span><button aria-label="More">…</button></div>`, null],
  ["toast without aria", `<div><span>${X}</span><button aria-label="Close">x</button></div>`, null],
  ["edit and rotate only", T(`<tr><td>${X}</td><td><button>Edit</button><button>Rotate</button></td></tr>`), null],
  [
    "button names another key",
    T(`<tr><td>${X}</td><td><button aria-label="Delete production">d</button></td></tr>`),
    null,
  ],
];

pwTest({
  name: "playwright row finder: the one right control, or nothing, on every trap",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const page = s.page as any;
      let html = "";
      // deno-lint-ignore no-explicit-any
      await page.context().route(
        "https://demo.test/**",
        (r: any) =>
          r.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: `<!doctype html><body>${html}</body>`,
          }),
      );
      for (const [what, body, expect, opts] of cases) {
        html = body;
        await page.goto("https://demo.test/keys");
        const r = await findKeyRow(page, X, opts?.mask ?? null);
        assertEquals(r.ok, expect !== null, `${what}: ${r.why ?? r.control}`);
        if (expect) {
          assert(
            await page.evaluate((id: string) => document.querySelector("[data-ks-found-ctl]")?.id === id, expect),
            `${what}: picked ${r.control}`,
          );
        }
      }
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

pwTest({
  name: "playwright revoke by name alone: two rows with the name at revoke time: nothing is pressed",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const page = s.page as any;
      const row = `<tr><td>${X}</td><td><button onclick="document.title='pressed'">Delete</button></td></tr>`;
      // deno-lint-ignore no-explicit-any
      await page.context().route("https://demo.test/**", (r: any) =>
        r.fulfill({
          status: 200,
          contentType: "text/html; charset=utf-8",
          body: `<!doctype html><title>keys</title><body>${T(row + row)}</body>`,
        }));
      const engine = (await loadEngineSource())!;
      const res = await revokeRow(page, engine, {
        url: "https://demo.test/keys",
        domains: ["demo.test"],
        rowText: X,
        name: X,
        rowButton: "Delete",
        confirmButton: "Delete",
        // deno-lint-ignore no-explicit-any
      } as any);
      assert(!("revoked" in res && res.revoked), JSON.stringify(res));
      assertEquals(await page.title(), "keys");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
