// `keystand init` PROPOSES the 1Password vault a repo's op:// references name (src/cli/init.ts opVault): never picked
// silently. Without a terminal it is a suggestion with `choices` (exit 2, nothing about the vault written, even with
// --yes); `--op-vault NAME --yes` writes it to .keystand.json with the shared-vault sentence; several vaults are all
// listed and none is picked; when 1Password isn't ready for want of the default vault, the fix names the repo's vault.
// Fake `op` first on PATH, a temp HOME; nothing real is touched.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, deadPort, tempHome, tsCli } from "./_helpers.ts";
import { FAKE_TOOLS, writeWrapper } from "./_fakes.ts";

allowTestRoots();

async function box(tpl: string, opState: any = null) {
  const base = await Deno.realPath(await tempHome());
  const bin = `${base}/fakebin`, state = `${base}/fakestate`, home = `${base}/home`, dir = `${base}/app`;
  for (const d of [bin, state, `${home}/.keystand`, dir]) await Deno.mkdir(d, { recursive: true });
  for (const t of FAKE_TOOLS) await writeWrapper(bin, state, t);
  if (opState) await Deno.writeTextFile(`${state}/op.json`, JSON.stringify(opState));
  await Deno.writeTextFile(
    `${home}/.keystand/config.json`,
    JSON.stringify({ version: 1, install_salt: "ab".repeat(16), recovery: "keychain", default: ["env", "op"] }),
  );
  await Deno.chmod(`${home}/.keystand/config.json`, 0o600);
  await new Deno.Command("git", { args: ["init", "-q", dir] }).output();
  await Deno.writeTextFile(`${dir}/.env.tpl`, tpl);
  const env = { PATH: `${bin}:${Deno.env.get("PATH") ?? "/usr/bin:/bin"}`, KEYSTAND_NEXT_PORT: String(deadPort()) };
  const run = (...args: string[]) => tsCli(["init", ...args], home, dir, { env });
  const conf = () => Deno.readTextFile(`${dir}/.keystand.json`).then(JSON.parse).catch(() => null);
  return { run, conf };
}

const SENTENCE = "New keys will be saved in 1Password vault Dev; everyone with access to that vault can see them.";

Deno.test("init: the repo's op vault is a suggestion with choices, never written without --op-vault", async () => {
  const b = await box("OPENAI_API_KEY=op://Dev/openai/credential\n");
  let r = await b.run("--json");
  let j = JSON.parse(r.stdout);
  assertEquals(r.code, 2);
  assertEquals([j.op_vault.found, j.op_vault.proposed, j.op_vault.pending, j.op_vault.in_plan], [
    ["Dev"],
    "Dev",
    true,
    false,
  ]);
  assertEquals(j.op_vault.choices, [{ vault: "Dev", command: "keystand init --op-vault Dev --yes" }]);
  assertEquals(j.config.store_options, undefined);
  assertEquals(await b.conf(), null);
  // --yes writes the rest of .keystand.json, but not the vault: a vault is the human's choice (exit 2)
  r = await b.run("--yes", "--json");
  j = JSON.parse(r.stdout);
  assertEquals([r.code, j.write.written, j.op_vault.pending], [2, true, true]);
  assertEquals((await b.conf()).store_options, undefined);
});

Deno.test("init --op-vault: written with --yes, with the shared-vault sentence (text and JSON)", async () => {
  const b = await box("OPENAI_API_KEY=op://Dev/openai/credential\n");
  let r = await b.run("--op-vault", "Dev");
  assert(r.stdout.includes("1Password vault: Dev"), r.stdout);
  assert(r.stdout.includes(SENTENCE), r.stdout);
  assertEquals(await b.conf(), null, "no terminal, no --yes: nothing written");
  r = await b.run("--op-vault", "Dev", "--yes", "--json");
  const j = JSON.parse(r.stdout);
  assertEquals([r.code, j.op_vault.in_plan, j.op_vault.saved, j.op_vault.sentence], [0, true, true, SENTENCE]);
  assertEquals((await b.conf()).store_options, { op: { vault: "Dev" } });
  assertEquals((await b.run("--op-vault", "bad/vault", "--json")).code, 2); // a usage error
});

Deno.test("init: several vaults are all listed and none is picked", async () => {
  const b = await box('A_API_KEY=op://Dev/a/credential\nB_API_KEY="op://Team Keys/b/credential"\n');
  const r = await b.run("--yes", "--json");
  const j = JSON.parse(r.stdout);
  assertEquals([j.op_vault.found, j.op_vault.proposed, j.op_vault.sentence], [["Dev", "Team Keys"], null, null]);
  assertEquals(j.op_vault.choices.map((x: any) => x.command), [
    "keystand init --op-vault Dev --yes",
    'keystand init --op-vault "Team Keys" --yes',
  ]);
  assertEquals((await b.conf()).store_options, undefined);
  assertEquals(r.code, 2);
  const t = await b.run();
  assert(t.stdout.includes("use vault Dev, Team Keys; Keystand doesn't pick one for you"), t.stdout);
});

Deno.test("init: 1Password not ready for want of a Keystand vault names the repo's vault in the fix", async () => {
  const b = await box("OPENAI_API_KEY=op://Dev/openai/credential\n", { vaults: ["Dev"] });
  const j = JSON.parse((await b.run("--json")).stdout);
  const row = j.detected.find((d: any) => d.store === "op");
  assertEquals(row.ready, false);
  assert(row.next.includes("create a vault named Keystand"), row.next);
  assert(
    row.next.includes("this repo's op:// references use vault Dev: keystand init --op-vault Dev --yes"),
    row.next,
  );
});
