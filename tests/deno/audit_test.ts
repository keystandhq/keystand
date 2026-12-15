// tools/audit.ts (`deno task audit`, AUDIT.md): the repo passes with no drift, and each kind of drift fails it.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { audit, describeRecipe, hostOn, loadClaims, storeListingPermissions } from "../../tools/audit.ts";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

Deno.test("audit: the repo matches security/claims.json (no failures), every section present", async () => {
  const r = await audit(ROOT);
  assertEquals(r.failures, [], JSON.stringify(r.failures.slice(0, 5)));
  for (
    const s of [
      "network",
      "permissions",
      "extension",
      "secrets",
      "subprocess",
      "dynamicCode",
      "telemetry",
      "tripwires",
      "recipes",
      "feed",
      "claims",
    ]
  ) {
    assert(s in r.sections, `section ${s}`);
  }
  assert(r.sections.recipes.count > 40);
  assert(r.sections.recipes.recipes.every((x: { does: string }) => x.does.includes("Acts only on")));
  assertEquals(r.sections.extension.manifest.content_scripts, null);
  assert(r.sections.tripwires.tripwires.every((t: { holds: boolean }) => t.holds));
  assert(r.sections.feed.sameKeysInExtension);
});

Deno.test("audit: the task is read-only (--allow-read=. and nothing else)", async () => {
  const d = JSON.parse(await Deno.readTextFile(`${ROOT}/deno.json`));
  assertEquals(d.tasks.audit, "deno run --no-prompt --allow-read=. tools/audit.ts");
});

Deno.test("audit: an unlisted host, call site, reveal site, field, permission or tripwire is drift", async () => {
  const base = await loadClaims(ROOT);
  const cases: [string, (c: any) => void][] = [
    ["network.hosts", (c) => (c.allow.hosts = c.allow.hosts.filter((h: any) => h.host !== "recipes.keystand.dev"))],
    [
      "network.calls",
      (c) => (c.allow.networkCalls = c.allow.networkCalls.filter((h: any) => h.file !== "src/core/telemetry.ts")),
    ],
    [
      "secrets.reveal",
      (c) => (c.allow.reveals = c.allow.reveals.filter((h: any) => h.file !== "src/helper/stores/keychain.ts")),
    ],
    ["subprocess", (c) => (c.allow.subprocesses = c.allow.subprocesses.slice(1))],
    ["telemetry", (c) => (c.allow.telemetry.fields = c.allow.telemetry.fields.slice(1))],
    ["extension.manifest", (c) => (c.allow.manifest.permissions = c.allow.manifest.permissions.slice(1))],
    ["permissions", (c) => (c.allow.netFixed = c.allow.netFixed.filter((h: string) => h !== "telemetry.keystand.dev"))],
    [
      "tripwires",
      (c) =>
        c.allow.tripwires.push({
          id: "x",
          file: "src/helper/server.ts",
          pattern: "no such line anywhere",
          claim: "helper-local-only",
          why: "t",
        }),
    ],
    ["claims", (c) => (c.allow.hosts[1].claim = "no-such-claim")],
  ];
  for (const [section, edit] of cases) {
    const c = clone(base);
    edit(c);
    const r = await audit(ROOT, { claims: c });
    assert(
      !r.ok && r.failures.some((f) => f.section === section),
      `${section}: ${JSON.stringify(r.failures.slice(0, 3))}`,
    );
  }
});

Deno.test("audit: hostOn is https on a recipe domain or a subdomain, nothing else", () => {
  const d = ["example.com"];
  assert(hostOn("https://example.com/x", d));
  assert(hostOn("https://api.example.com/v1", d));
  assert(!hostOn("http://example.com/", d));
  assert(!hostOn("https://example.com.evil.net/", d));
  assert(!hostOn("https://evilexample.com/", d));
  assert(!hostOn("https://user@example.com/", d));
  assert(!hostOn("https://example.com:8443/", d));
  assert(!hostOn("not a url", d));
});

Deno.test("audit: describeRecipe says what a recipe does in plain words", () => {
  const line = describeRecipe({
    site: "demo",
    domains: ["demo.dev"],
    startUrl: "https://demo.dev/keys",
    steps: [
      { action: "click", text: "New key" },
      { action: "fill", selector: "input", value: "{label}" },
      { action: "click", text: ["Create", "Generate"], mints: true },
      { action: "readKey", selector: null },
    ],
    check: { url: "https://api.demo.dev/me" },
    revoke: { rowButton: "Delete", confirmButton: "Confirm" },
  });
  assertEquals(
    line,
    'demo: opens demo.dev/keys; click "New key", type the key\'s name, click "Create" (this creates the key), read the new key. ' +
      'Checks the key at api.demo.dev/me. Revokes in its own row: "Delete" > "Confirm". Acts only on demo.dev.',
  );
});

Deno.test("audit: the store-listing permission table is parsed from its first column", async () => {
  const md = await Deno.readTextFile(`${ROOT}/docs/store-listing.md`);
  const m = JSON.parse(await Deno.readTextFile(`${ROOT}/extension/manifest.json`));
  assertEquals(
    storeListingPermissions(md).sort(),
    [...m.permissions, ...m.optional_permissions, ...m.host_permissions].sort(),
  );
});
