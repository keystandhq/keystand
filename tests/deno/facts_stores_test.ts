// Key facts in every store that carries them (port of tests/test_facts.py StoreFactsBase / NoFactsStoresTest):
// op, bw, pass, vault, infisical, aws-sm, gcp-sm, doppler, against the fake CLIs (tests/fakes/fakecli.py) and the
// in-process fake REST servers. Fake keys only; no real vault, no real HOME.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { caught, FakeRest, type Fakes, fakeTest, infisicalHandler, vaultHandler } from "./_fakes.ts";
import * as F from "../../src/core/facts.ts";
import { KeyCtx, type Pointer, Query, Secret, StoreError } from "../../src/helper/stores/base.ts";
import { make, STORES } from "../../src/helper/stores/registry.ts";
import { GcpSmStore } from "../../src/helper/stores/gcp_sm.ts";

const hex = () => crypto.randomUUID().replaceAll("-", "");
// fake keys only (placeholder shapes), never a real one
const KEY = "kgf_" + hex() + hex().slice(0, 12) + "Zq9";
const SHA = await new Secret(KEY).sha256();
const KID = SHA.slice(0, 12);
const HINT = KEY.slice(0, 12) + "…" + KEY.slice(-4);
const NOW = new Date(Date.UTC(2026, 11, 6, 10, 2));

function fullEntry(over: Record<string, any> = {}): Record<string, any> {
  return {
    id: KID,
    site: "groq",
    status: "active",
    label: "keystand-recipe-bot",
    account: "me@example.com",
    profile: "me@example.com",
    hint: HINT,
    sha256: SHA,
    fingerprint: "h1:" + "ab".repeat(16),
    createdAt: "2026-12-06T10:00:00+00:00",
    validUntil: "2027-03-06",
    source: "extension",
    v: 2,
    var: "GROQ_API_KEY",
    madeOn: "laptop",
    via: "site",
    notes: "page said: your key is " + KEY,
    siteRecord: {
      display: KEY.slice(0, 8) + "...." + KEY.slice(-4),
      siteKeyId: "key_01HZX",
      rowText: `bot ${KEY.slice(-6)}`,
      matchedBy: "diff-at-creation",
      confidence: "certain",
      rowBy: "siteKeyId",
    },
    pointers: [
      { store: "env", loc: "env:p-0000abcd:GROQ_API_KEY", scope: {}, name: "GROQ_API_KEY" },
      { store: "op", loc: "abcdefabcdefabcdefabcdefab", scope: { vault: "Keystand" }, name: "GROQ_API_KEY" },
      { store: "gh-secret", loc: "me/app:GROQ_API_KEY", scope: {}, name: "GROQ_API_KEY" },
    ],
    pending: [{ op: "store", store: "vault", message: "/Users/me/.keystand failed" }],
    perms: ["chat:write"],
    scope: {},
    permsSource: "recipe",
    permsAt: "2026-12-06T10:00:00+00:00",
    history: [
      {
        at: "2026-12-06T10:00:00Z",
        machine: "laptop",
        event: "minted",
        detail: "from groq (account me@example.com) -> env, keychain, op",
      },
      { at: "2026-12-06T10:00:01Z", machine: "laptop", event: "minted", detail: "leak " + KEY },
      { at: "2026-12-06T10:00:02Z", machine: "laptop", event: "minted", detail: "/Users/me/app" },
    ],
    ...over,
  };
}

function assertClean(obj: unknown) {
  const text = JSON.stringify(obj);
  for (
    const bad of [KEY, KEY.slice(0, 12), KEY.slice(-12), KEY.slice(4, 24), SHA, SHA.slice(0, 24), HINT, "h1:"]
  ) assert(!text.includes(bad), "facts leak part of the key");
  for (const bad of ["/Users/", "/home/", "/tmp/", "page said", "rowText", "display", "fingerprint", "sha256"]) {
    assert(!text.includes(bad), `facts carry ${bad}`);
  }
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      assert(F.isFactField(k), k);
      for (const x of Array.isArray(v) ? v : [v]) assert(!F.keylike(x) && !F.pathlike(x), k);
    }
  }
}

const FACT_STORES = ["op", "bw", "pass", "vault", "infisical", "aws-sm", "gcp-sm", "doppler"];
// name: [opts, env]  (as tests/test_store_contract.py SPECS)
const SPECS: Record<string, [Record<string, any>, Record<string, string>]> = {
  "op": [{ vault: "Keyrack" }, { OP_SERVICE_ACCOUNT_TOKEN: "ops_fake" }],
  "bw": [{}, { BW_SESSION: "sess" }],
  "pass": [{}, {}],
  "doppler": [{ project: "app", config: "dev" }, { DOPPLER_TOKEN: "dp.st.fake" }],
  "aws-sm": [{ region: "us-east-1" }, {}],
  "gcp-sm": [{ project: "proj" }, {}],
  "vault": [{}, { VAULT_TOKEN: "tok" }],
  "infisical": [{ project_id: "proj-1", environment: "dev" }, { INFISICAL_TOKEN: "tok" }],
};

class Fx {
  opts: Record<string, any>;
  env: Record<string, string>;
  rest: FakeRest | null = null;
  constructor(public name: string, public f: Fakes) {
    this.opts = { ...SPECS[name][0] };
    this.env = { ...SPECS[name][1] };
  }
  async init() {
    if (this.name === "vault") {
      this.rest = new FakeRest(vaultHandler);
      this.opts.addr = this.rest.url;
    }
    if (this.name === "infisical") {
      this.rest = new FakeRest(infisicalHandler);
      this.opts.domain = this.rest.url;
    }
    if (this.name === "pass") {
      await Deno.mkdir(`${this.f.home}/pass`);
      await Deno.writeTextFile(`${this.f.home}/pass/.gpg-id`, "fake\n");
      this.env.PASSWORD_STORE_DIR = `${this.f.home}/pass`;
    }
    return this;
  }
  store() {
    return make(this.name, this.opts, { env: this.env, home: this.f.home });
  }
  async ctx(facts: Record<string, any> | null = null, value = KEY) {
    const sha = await new Secret(value).sha256();
    return new KeyCtx({ key_id: sha.slice(0, 12), site: "groq", var: "GROQ_API_KEY", sha256: sha, facts });
  }
  async put(facts: Record<string, any>): Promise<[any, Pointer]> {
    const s = this.store();
    const onCreate = (s.constructor as any).factsOnCreate;
    let p = await s.store(await this.ctx(onCreate ? facts : null), new Secret(KEY));
    p = Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith("_"))) as Pointer;
    if (!onCreate) await s.writeFacts(p, await this.ctx(), facts);
    return [s, p];
  }
  /** What each store keeps. perms travel in the create-time field (KeyCtx.meta), not in a facts rewrite. */
  expected(f: Record<string, any>): Record<string, any> {
    const pick = (ok: (k: string, v: any) => boolean) =>
      Object.fromEntries(Object.entries(f).filter(([k, v]) => ok(k, v)));
    if (this.name === "gcp-sm") {
      return pick((k, v) =>
        ["keystand_id", "keystand_site", ...GcpSmStore.LABEL_FACTS].includes(k) &&
        (k === "keystand_updated" || /^[a-z0-9_-]{1,63}$/.test(v))
      );
    }
    if (this.name === "aws-sm") return pick((k) => !["keystand_history", "keystand_perms"].includes(k));
    if (this.name === "doppler" || this.name === "pass") return f;
    return pick((k) => k !== "keystand_perms");
  }
  async close() {
    if (this.rest) await this.rest.close();
  }
}

async function withFx(name: string, f: Fakes, fn: (x: Fx) => Promise<void>) {
  const x = await new Fx(name, f).init();
  try {
    await fn(x);
  } finally {
    await x.close();
  }
}

for (const name of FACT_STORES) {
  fakeTest(
    `facts ${name}: write/read round trip keeps only what the store can carry`,
    (f) =>
      withFx(name, f, async (x) => {
        const facts = F.build(fullEntry(), { now: NOW });
        const [s, p] = await x.put(facts);
        const got = F.parse(await s.readFacts(p));
        assertEquals(got, x.expected(F.parse(F.flat(facts)) ?? {}));
        assertClean(got);
      }),
  );

  fakeTest(`facts ${name}: a rewrite changes the state and keeps the value`, (f) =>
    withFx(name, f, async (x) => {
      const [s, p] = await x.put(F.build(fullEntry(), { now: NOW }));
      const later = F.build(fullEntry({ status: "revoked" }), { now: new Date(NOW.getTime() + 3600_000) });
      await s.writeFacts(p, await x.ctx(), later);
      const got = F.parse(await s.readFacts(p))!;
      assertEquals(got.keystand_state, "revoked");
      assertEquals(got.keystand_updated, "2026-12-06T11:02:00Z");
      assertEquals((await s.read(p)).revealStr(), KEY);
      if (name !== "doppler") assertEquals((await s.find(new Query("groq")))[0].key_id, KID);
    }));

  fakeTest(`facts ${name}: the secret is never in argv, env or the facts`, (f) =>
    withFx(name, f, async (x) => {
      const facts = F.build(fullEntry(), { now: NOW });
      const [s, p] = await x.put(facts);
      await s.writeFacts(p, await x.ctx(), facts);
      for (const c of await f.calls()) {
        assert(!c.argv.join(" ").includes(KEY), `${c.tool} argv`);
        assert(!JSON.stringify(c.env).includes(KEY), `${c.tool} env`);
      }
      assertClean(F.parse(await s.readFacts(p)));
    }));

  fakeTest(`facts ${name}: refuses an item that isn't this key`, (f) =>
    withFx(name, f, async (x) => {
      const facts = F.build(fullEntry(), { now: NOW });
      const [s, p] = await x.put(facts);
      const other = "kgf_" + hex() + hex();
      const e = await caught(async () => s.writeFacts(p, await x.ctx(null, other), facts));
      assert(e instanceof StoreError, String(e));
      assertEquals(e.kind, "refused");
    }));

  if (name !== "doppler") { // Doppler can't list Keystand items (named after the env var, no tags)
    fakeTest(`facts ${name}: findAll lists every Keystand item with its site`, (f) =>
      withFx(name, f, async (x) => {
        await x.put(F.build(fullEntry(), { now: NOW }));
        const got = await x.store().findAll();
        assertEquals(got.map((p: Pointer) => [p.key_id, p.site]), [[KID, "groq"]]);
      }));
  }
}

Deno.test("facts: only op, bw, pass, vault, infisical, aws-sm, gcp-sm and doppler carry them", () => {
  for (const [name, cls] of Object.entries(STORES)) {
    assertEquals((cls as any).carriesFacts(), FACT_STORES.includes(name), name);
    assertEquals((cls as any).canFindAll(), FACT_STORES.includes(name) && name !== "doppler", name);
  }
});
