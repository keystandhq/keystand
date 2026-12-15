// src/helper/onboard.ts pure parts (the CLI-level behaviour is compared with Python in init_up_test.ts): run-script
// wiring, inline values, the op .env.tpl, coverage. Placeholder values only.
import { assertEquals } from "./_assert.ts";
import * as ob from "../../src/helper/onboard.ts";

const V = "exampleplaceholder" + "A1".repeat(12);

Deno.test("onboard: package.json dev scripts wrapped, start left, idempotent; start:local when no dev", () => {
  const text =
    '{\n  "scripts": {\n    "dev": "next dev",\n    "dev:api": "node api.js",\n    "start": "next start"\n  }\n}\n';
  const [neu, ch] = ob.wirePackage(text, ob.RUNNERS.doppler, "npm");
  assertEquals(JSON.parse(neu).scripts, {
    dev: "doppler run -- next dev",
    "dev:api": "doppler run -- node api.js",
    start: "next start",
  });
  assertEquals(ch.map((c) => c.what), ["scripts.dev", "scripts.dev:api"]);
  assertEquals(ob.wirePackage(neu, ob.RUNNERS.doppler, "npm")[0], neu);
  const [s2, c2] = ob.wirePackage('{"scripts": {"start": "node index.js"}}', ob.RUNNERS.infisical, "bun");
  assertEquals(JSON.parse(s2).scripts["start:local"], "infisical run -- bun run start");
  assertEquals(c2[0].what, "scripts.start:local");
});

Deno.test("onboard: a script with an inline value is skipped and never echoed", () => {
  const text = JSON.stringify({ scripts: { dev: `OPENAI_API_KEY=${V} next dev` } });
  const [neu, ch, sk] = ob.wirePackage(text, ob.RUNNERS.doppler, "npm");
  assertEquals([neu, ch.length, sk.length], [text, 0, 1]);
  assertEquals(JSON.stringify(sk).includes(V), false);
  assertEquals(ob.inlineValue("node index.js --port 3000"), false);
  assertEquals(ob.inlineValue(`curl -H x ${V}`), true);
});

Deno.test("onboard: Makefile and Procfile.dev recipes", () => {
  const [mk, ch] = ob.wireMakefile("dev:\n\t@node index.js\n\t$(MAKE) x\nbuild:\n\tnode b.js\n", ob.RUNNERS.op);
  assertEquals(mk, "dev:\n\t@op run --env-file=.env.tpl -- node index.js\n\t$(MAKE) x\nbuild:\n\tnode b.js\n");
  assertEquals(ch, [{ file: "Makefile", what: "dev" }]);
  assertEquals(ob.wireProcfile("web: node i.js\n", ob.RUNNERS.doppler)[0], "web: doppler run -- node i.js\n");
});

Deno.test("onboard: .env.tpl has op:// references from the ledger and comments for the rest", () => {
  const entries = [{
    id: "a".repeat(12),
    status: "active",
    var: "OPENAI_API_KEY",
    createdAt: "2026-12-01",
    pointers: [{ store: "op", loc: "abc123", scope: { vault: "My Vault" }, name: "OPENAI_API_KEY" }],
  }];
  const [t, added] = ob.envTpl("", ["GROQ_API_KEY", "OPENAI_API_KEY"], entries);
  assertEquals(added, [
    "# GROQ_API_KEY=  (not in 1Password yet: keystand copy GROQ_API_KEY --from env --to op)",
    'OPENAI_API_KEY="op://My Vault/abc123/credential"',
  ]);
  assertEquals(ob.envTpl(t, ["GROQ_API_KEY", "OPENAI_API_KEY"], entries), [t, []]);
});

Deno.test("onboard: coverage counts the store, .env-only names and gaps", () => {
  const det = {
    names: { code: ["OPENAI_API_KEY", "PORT", "DATABASE_URL"], templates: ["GROQ_API_KEY"], env: ["GROQ_API_KEY"] },
  };
  const entries = [{
    status: "active",
    var: "OPENAI_API_KEY",
    pointers: [{ store: "doppler", name: "OPENAI_API_KEY" }],
  }];
  const c = ob.coverage(det, "doppler", "runner", entries);
  assertEquals(c.provided, { GROQ_API_KEY: "env", OPENAI_API_KEY: "doppler" });
  assertEquals([c.copy, c.gaps], [["GROQ_API_KEY"], ["DATABASE_URL"]]);
});
