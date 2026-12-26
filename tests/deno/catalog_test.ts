// src/core/catalog.ts: patterns/ is the seed split per provider and lints clean; the lint catches planted
// problems; identify() follows §7.3 (checked against the reference's transcription of it) and never
// echoes the value; scanText()'s Aho-Corasick prefilter finds exactly what trying every regex everywhere finds.
// Key-shaped strings planted here are generated at run time (random or fake fills), never written in the file.
import {
  compileCatalog,
  expandFakeSpec,
  type KeyType,
  lintCatalog,
  lintCatalogDir,
  literalStarts,
  loadPatternFiles,
  type ScanHit,
} from "../../src/core/catalog.ts";
import { split } from "../../tools/patterns_split.ts";
import { assert, assertEquals } from "./_assert.ts";
import { catalog, refOracle, rng, ROOT, seedTypes } from "./_masks_helpers.ts";

const BASE62 = [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"];

Deno.test("catalog: patterns/ is exactly the seed split one file per provider, and lints clean", async () => {
  const cat = await catalog();
  const seed = await seedTypes();
  const byId = (xs: KeyType[]) => [...xs].sort((a, b) => (a.id < b.id ? -1 : 1));
  assertEquals(byId(cat.types), byId(seed), "patterns/*.json key types = the seed's");
  assertEquals(cat.types.length, 82); // navmodel-engine: + kan.api (S5 loop 6)
  const files = await loadPatternFiles(`${ROOT}/patterns`);
  assertEquals(files.length, 53); // navmodel-engine: + kan.json
  const want = split(JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/masks/patterns.seed.json`)));
  for (const f of files) assertEquals(await Deno.readTextFile(`${ROOT}/patterns/${f.name}`), want.get(f.name), f.name);
  assertEquals(await lintCatalogDir(`${ROOT}/patterns`), []);
});

async function files() {
  return structuredClone(await loadPatternFiles(`${ROOT}/patterns`)) as { name: string; data: any }[];
}

function only(probs: string[], frag: string) {
  assert(probs.length > 0, `lint passed; wanted "${frag}"`);
  assert(probs.some((p) => p.includes(frag)), `wanted "${frag}" in ${JSON.stringify(probs)}`);
}

Deno.test("catalog lint: fails on a planted real-looking example and other §7.1 violations", async () => {
  const R = rng(99);
  const rand = (n: number) => Array.from({ length: n }, () => R.pick(BASE62)).join("");
  const kt = (fs: { name: string; data: any }[], file: string, id: string) =>
    fs.find((f) => f.name === file)!.data.keyTypes.find((k: KeyType) => k.id === id);
  let fs = await files();
  kt(fs, "github.json", "github.pat.classic").display.example = "ghp_" + rand(36); // looks real: random, no fake marker
  only(lintCatalog(fs), "github.pat.classic-shaped string");
  const probs = lintCatalog(fs);
  assert(!probs.some((p) => /ghp_[A-Za-z0-9]{36}/.test(p)), "a lint message quotes the planted string");

  fs = await files();
  kt(fs, "mistral.json", "mistral.api").display.note = "e.g. " + rand(32); // prefixless, but key-shaped
  only(lintCatalog(fs), "key-shaped string");

  fs = await files();
  fs.find((f) => f.name === "stripe.json")!.data.about = "sk_live_" + rand(99);
  only(lintCatalog(fs), "stripe.secret.live-shaped string");

  fs = await files();
  kt(fs, "groq.json", "groq.api").selfTest.matches = [{ len: 56, fill: "Q7vX2mN9pL4k" }];
  only(lintCatalog(fs), "obviously fake");

  fs = await files();
  kt(fs, "groq.json", "groq.api").selfTest.matches = [{ len: 55 }];
  only(lintCatalog(fs), "doesn't full-match");

  fs = await files();
  kt(fs, "groq.json", "groq.api").id = "openai.project";
  only(lintCatalog(fs), "duplicate id");

  fs = await files();
  kt(fs, "groq.json", "groq.api").site = "openai";
  only(lintCatalog(fs), "the file's provider");

  fs = await files();
  fs.find((f) => f.name === "groq.json")!.name = "groq-ai.json";
  only(lintCatalog(fs), "must be named groq.json");

  for (
    const [regex, frag] of [
      ["gsk_(?<=x)[A-Za-z0-9]{52}", "only (?:...) groups"],
      ["gsk_(?:[A-Za-z0-9]+)+", "catastrophic"],
      ["gsk_\\w{52}", "spell classes out"],
      ["gsk_[A-Za-z0-9]{52}$", "anchors"],
      ["gsk_.{52}", "bare '.'"],
      ["gsk_([A-Za-z0-9]{52})", "no capture groups"],
      ["gsk_[A-Za-z0-9{52}", "compile"],
      ["gsx_[A-Za-z0-9]{52}", "which no prefix covers"],
      ["[A-Za-z0-9]{56}", "starts with a class"],
    ]
  ) {
    fs = await files();
    kt(fs, "groq.json", "groq.api").regex = regex;
    only(lintCatalog(fs), frag);
  }

  fs = await files();
  kt(fs, "tavily.json", "tavily.api").prefixes = ["tvly-", "tvly-dev-", "tvly-prod-"];
  only(lintCatalog(fs), "longest first");

  fs = await files();
  kt(fs, "mistral.json", "mistral.api").regex = "(?:x|[A-Za-z0-9]){32}";
  only(lintCatalog(fs), "prefixless regex must start with a [...] class");

  fs = await files();
  kt(fs, "groq.json", "groq.api").alphabet = "base99";
  only(lintCatalog(fs), "unknown alphabet");

  fs = await files();
  delete kt(fs, "groq.json", "groq.api").envVars;
  only(lintCatalog(fs), "envVars");

  fs = await files();
  kt(fs, "aws.json", "aws.accesskey.id").idFromValue = "AKIA[A-Z2-7]{16}";
  only(lintCatalog(fs), "exactly 1 capture group");

  // two prefixed types matching each other's self-tests must be listed in prefixCollisions
  fs = await files();
  kt(fs, "deepseek.json", "deepseek.api").regex = "sk-[A-Za-z0-9]{48}";
  kt(fs, "deepseek.json", "deepseek.api").selfTest.matches = [{ len: 51 }];
  kt(fs, "deepseek.json", "deepseek.api").length = { min: 51, max: 51 };
  const fs2 = structuredClone(fs);
  kt(fs2, "openai.json", "openai.legacy").prefixCollisions = ["deepseek.api: sk- + 48 base62 overlaps"];
  only(lintCatalog(fs), "also matches deepseek.api");
  assert(!lintCatalog(fs2).some((p) => p.includes("also matches")), "a listed collision still fails");
});

Deno.test("catalog: literalStarts reads the literal starts of the seed's regexes", () => {
  assertEquals(literalStarts("(?:AKIA|ASIA)[A-Z2-7]{16}"), ["AKIA", "ASIA"]);
  assertEquals(literalStarts("tvly-(?:dev-|prod-)?[A-Za-z0-9]{20,}"), ["tvly-"]);
  assertEquals(literalStarts("SG\\.[A-Za-z0-9_-]{22}"), ["SG."]);
  assertEquals(literalStarts("sntrys_eyJ[A-Za-z0-9+/=]{20,400}"), ["sntrys_eyJ"]);
  assertEquals(literalStarts("ab?c"), ["a"]);
  assertEquals(literalStarts("[a-f0-9]{32}"), null);
  assertEquals(literalStarts("sk-a|sk-b"), ["sk-a", "sk-b"]);
});

function identifyCases(st: Record<string, string[]>, envs: string[]) {
  const R = rng(3);
  const cases: { value: string; envVar?: string }[] = [];
  for (const v of Object.values(st).flat()) {
    cases.push({ value: v });
    for (const e of [R.pick(envs), "OPENAI_API_KEY", "MISTRAL_API_KEY", "NOPE_KEY"]) {
      cases.push({ value: v, envVar: e });
    }
    cases.push({ value: v.slice(0, -1) }, { value: v + "0" }, { value: v.toUpperCase() }, { value: "x" + v });
    cases.push({ value: v.replace(/^[a-z]+[_-]/, "sk-") }, { value: v.slice(0, 32) }, { value: v.slice(-40) });
  }
  cases.push({ value: "" }, { value: "sk-" }, { value: "hello world" });
  return cases;
}

Deno.test("identify: certainty and candidates match §7.3 (reference transcription) for every fake value and variants", async () => {
  const cat = await catalog();
  const st: Record<string, string[]> = (await refOracle({ selfTests: true })).selfTests;
  const envs = [...new Set(cat.types.flatMap((k) => k.envVars))];
  const cases = identifyCases(st, envs);
  const py = (await refOracle({ identify: cases })).identify;
  const seen = new Set<string>();
  cases.forEach((c, i) => {
    const r = cat.identify(c.value, { envVar: c.envVar });
    const got = r ? { certainty: r.certainty, ids: r.candidates.map((x) => x.id).sort() } : null;
    assertEquals(got, py[i], JSON.stringify({ len: c.value.length, envVar: c.envVar }));
    if (r) seen.add(r.certainty);
    if (c.value.length >= 8) {
      assert(!JSON.stringify(r).includes(c.value), "identify echoed the value");
      for (const cand of r?.candidates ?? []) {
        assert(c.value.startsWith(cand.prefix) && cand.prefix.length < c.value.length);
      }
    }
  });
  assertEquals([...seen].sort(), ["by-env-var", "certain", "unknown"]);
  // every prefixed type's own value is certain and names it; prefixless types come back as candidates
  for (const kt of cat.types) {
    for (const v of st[kt.id]) {
      const r = cat.identify(v)!;
      if (kt.prefixes.length) assertEquals([r.certainty, r.candidates[0].id], ["certain", kt.id]);
      else assert(r.certainty === "unknown" && r.candidates.some((x) => x.id === kt.id), kt.id);
    }
  }
  const mistral = cat.identify(st["mistral.api"][0], { envVar: "MISTRAL_API_KEY" })!;
  assertEquals([mistral.certainty, mistral.candidates.map((c) => c.id)], ["by-env-var", ["mistral.api"]]);
  const aws = cat.identify(st["aws.accesskey.id"][0])!.candidates[0];
  assertEquals([aws.site, aws.secret, aws.prefix], ["aws", false, "AKIA"]);
});

Deno.test("identify: two prefixed types matching one value are ambiguous, ranked by longest prefix", async () => {
  const cat = await catalog();
  const extra: KeyType = {
    ...structuredClone(cat.get("deepseek.api")!),
    id: "dashscope.api",
    site: "dashscope",
    displayName: "DashScope key",
  };
  const wider: KeyType = { ...extra, id: "zz.generic", site: "zz", prefixes: ["s"], regex: "s[a-z-]+[a-f0-9]{32}" };
  const c2 = compileCatalog([...cat.types, extra, wider]);
  const v = expandFakeSpec({ len: 35 }, extra);
  const r = c2.identify(v)!;
  assertEquals(r.certainty, "ambiguous");
  assertEquals(r.candidates.map((c) => c.id), ["deepseek.api", "dashscope.api", "zz.generic"]);
});

// ---- scanText ----

const SEPS = [" ", "\n", "=", '"', "'", ": ", '="', "\t", ",", "(", "`", " export X=", "\n# ", "?key=", "|"];

function corpus(st: Record<string, string[]>, seed: number): string {
  const R = rng(seed);
  const noise = () => {
    const n = R.int(30);
    let s = "";
    for (let i = 0; i < n; i++) {
      s += R.pick([...BASE62, " ", "_", "-", ".", "/", "=", "\n", "sk", "eyJ", "AKIA", "fw_", "re_"]);
    }
    return s;
  };
  const parts: string[] = [];
  for (const [, vs] of Object.entries(st)) {
    for (const v of vs) {
      parts.push(noise(), R.pick(SEPS), v, R.pick(SEPS));
      // near misses: glued to a token char, truncated, extended, duplicated prefix
      if (!R.int(3)) parts.push("x" + v, " ");
      if (!R.int(3)) parts.push(" ", v.slice(0, -2), " ");
      if (!R.int(3)) parts.push(" ", v + "Z", " ");
      if (!R.int(4)) parts.push(" ", v.slice(0, 6) + v, " ");
    }
  }
  return parts.join("");
}

function key(h: ScanHit) {
  return `${h.start}-${h.end}-${h.typeId}`;
}

Deno.test("scanText: the Aho-Corasick prefilter finds exactly what trying every regex everywhere finds", async () => {
  const cat = await catalog();
  const st: Record<string, string[]> = (await refOracle({ selfTests: true })).selfTests;
  let total = 0;
  for (const seed of [1, 2, 3, 4]) {
    const text = corpus(st, seed);
    for (const includePrefixless of [false, true]) {
      const fast = cat.scanText(text, { includePrefixless });
      const brute = cat.scanText(text, { includePrefixless, prefilter: false });
      assertEquals(fast.map(key), brute.map(key), `seed ${seed} prefixless ${includePrefixless}`);
      total += fast.length;
      for (const h of fast) {
        assertEquals(Object.keys(h).sort(), ["end", "length", "prefixed", "secret", "site", "start", "typeId"]);
        assert(cat.identify(text.slice(h.start, h.end)) !== null, "a hit that identify doesn't know");
      }
    }
  }
  assert(total > 300, `only ${total} hits`);
});

Deno.test("scanText: every prefixed type's fake value is found at its exact span, once, with its type", async () => {
  const cat = await catalog();
  const st: Record<string, string[]> = (await refOracle({ selfTests: true })).selfTests;
  for (const kt of cat.types.filter((k) => k.prefixes.length)) {
    for (const v of st[kt.id]) {
      for (const [l, r] of [["KEY=", "\n"], ['"', '"'], ["", ""], ["token: ", ". next"]]) {
        const text = `# a file\n${l}${v}${r}`;
        const hits = cat.scanText(text);
        const at = text.indexOf(v);
        assertEquals(
          hits.map((h) => [h.start, h.end, h.typeId]),
          [[at, at + v.length, kt.id]],
          `${kt.id} in ${l}…${r}`,
        );
      }
      assertEquals(cat.scanText("x" + v), [], `${kt.id} glued to a word`);
    }
  }
  // prefixless types only with includePrefixless, and never where a prefixed type matched the same span
  const m = st["mistral.api"][0];
  assertEquals(cat.scanText(`MISTRAL_API_KEY=${m}`), []);
  const ids = cat.scanText(`MISTRAL_API_KEY=${m}`, { includePrefixless: true }).map((h) => h.typeId).sort();
  assertEquals(ids, ["algolia.key", "assemblyai.api", "currents.api", "mistral.api", "twilio.apikey.secret"]);
  const ghp = st["github.pat.classic"][0];
  assertEquals(cat.scanText(` ${ghp} `, { includePrefixless: true }).map((h) => h.typeId), ["github.pat.classic"]);
});

Deno.test("scanText: random text with prefix fragments and pieces of fake keys: prefilter = brute force", async () => {
  const cat = await catalog();
  const st: Record<string, string[]> = (await refOracle({ selfTests: true })).selfTests;
  const values = Object.values(st).flat();
  const R = rng(11);
  const prefixes = [...new Set(cat.types.flatMap((k) => k.prefixes))];
  let hits = 0;
  for (let k = 0; k < 40; k++) {
    let text = "";
    for (let i = 0; i < 300; i++) {
      const r = R.int(16);
      if (r < 12) text += R.pick([...BASE62, " ", "-", "_", ".", "\n", "+", "/", "="]);
      else if (r < 14) text += R.pick(prefixes);
      else {
        const v = R.pick(values), a = R.int(4) ? 0 : R.int(v.length), b = R.int(3) ? v.length : a + R.int(v.length - a);
        text += R.pick(["", " ", "="]) + v.slice(a, b) + R.pick(["", " ", ".", "\n"]);
      }
    }
    const fast = cat.scanText(text, { includePrefixless: true });
    const brute = cat.scanText(text, { includePrefixless: true, prefilter: false });
    assertEquals(fast.map(key), brute.map(key));
    assertEquals(cat.scanText(text).map(key), cat.scanText(text, { prefilter: false }).map(key));
    hits += fast.length;
  }
  assert(hits > 200, `only ${hits} hits`);
});
