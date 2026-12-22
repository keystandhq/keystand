// tools/pii_check.ts: masks with and without a prefix, short heads, tail-only masks; placeholders and prose pass;
// --staged reads the index, not the working tree. Every "real-looking" value below is built at runtime.
import { assert, assertEquals } from "./_assert.ts";
import { fragment, splitlines } from "../../tools/pii_check.ts";

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const R4 = "Q" + "m7" + "k"; // a random-looking 4-character run, never written whole in this file
const R5 = "9" + "fZ" + "c2";

Deno.test("pii: masks are caught", () => {
  for (
    const line of [
      `sk-...${R4}`,
      `hf_…${R4}`,
      `cohere_O…${R4}`,
      `••••${R4}`,
      `*****${R4}`,
      `${R5}...${R4}`,
      `or-v1-${R5}…${R4}`,
      `"display": "sk-proj-${R5}…${R4}"`,
    ]
  ) assert(fragment(line) !== null, line);
});

Deno.test("pii: placeholders and prose pass", () => {
  for (
    const line of [
      "sk-...wxyz",
      "hf_abcd…wxyz",
      "••••1ab2",
      "sk-ant-api03-A1B...zzAA",
      "sk-or-v1-0a1...2b34",
      "cohere_A…a12B",
      "rk_live_...Ab1c",
      "sk-...T3BlbkFJ",
      "wait... Then we go",
      "and so on...Next",
      "abc...xyz",
      "{...rest, ...permsFields}",
      "return [...byKind]",
      "Checking status…",
      "Loading...OK",
      "see §3...§4",
      "page 1...10",
    ]
  ) assertEquals(fragment(line), null, line);
});

Deno.test("pii: lines split like Python's str.splitlines", () => {
  assertEquals(splitlines("a\r\nb\rc\nd\x0be\x85f g\n"), ["a", "b", "c", "d", "e", "f", "g"]);
  assertEquals(splitlines(""), []);
  assertEquals(splitlines("a\n\n"), ["a", ""]);
});

async function sh(cmd: string, args: string[], cwd: string, env: Record<string, string>) {
  const o = await new Deno.Command(cmd, { args, cwd, env, stdout: "piped", stderr: "piped" }).output();
  return { code: o.code, out: new TextDecoder().decode(o.stdout) + new TextDecoder().decode(o.stderr) };
}

Deno.test("pii: --staged checks the index, not the working tree", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-pii-" });
  try {
    const env = { PATH: Deno.env.get("PATH") ?? "", HOME: d, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = async (...a: string[]) => assertEquals((await sh("git", a, d, env)).code, 0, a.join(" "));
    await git("init", "-q");
    await Deno.mkdir(`${d}/tools`);
    await Deno.copyFile(`${ROOT}/tools/pii_check.ts`, `${d}/tools/pii_check.ts`);
    await Deno.writeTextFile(`${d}/note.md`, `row shows sk-...${R4}\n`);
    await git("add", "note.md");
    await Deno.writeTextFile(`${d}/note.md`, "row shows sk-...wxyz\n"); // the working tree is clean, the index is not
    const run = () => sh(Deno.execPath(), ["run", "-A", "--quiet", `${d}/tools/pii_check.ts`, "--staged"], d, env);
    const staged = await run();
    assertEquals(staged.code, 1, staged.out);
    assert(staged.out.includes("note.md:1: key fragment"), staged.out);
    assert(!staged.out.includes(R4), staged.out);
    await git("add", "note.md");
    assertEquals((await run()).code, 0);
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});
