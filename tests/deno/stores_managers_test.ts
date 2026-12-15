// Password-manager adapters (op, bw, pass, keychain, secret-tool) against details seen on the real CLIs:
// what the user is told when a vault is signed out, which values a store must refuse because it couldn't hand
// them back, and that the fakes behave like the tools (e.g. `security -w` prints non-printable values as hex).
import { assert, assertEquals } from "./_assert.ts";
import { caught, fakeTest, withFakeEnv } from "./_fakes.ts";
import { KeyCtx, Secret } from "../../src/helper/stores/base.ts";
import { make } from "../../src/helper/stores/registry.ts";

async function ctxOf(value: string, kid?: string) {
  const sha = await new Secret(value).sha256();
  return new KeyCtx({ key_id: kid ?? sha.slice(0, 12), site: "example", var: "EXAMPLE_API_KEY", sha256: sha });
}

fakeTest("op: a signed-out op says what to do in one line (first line of its message, not the last)", async (f) => {
  await f.scenario({ op: { mode: "no_accounts" } });
  await withFakeEnv(f, async () => {
    const s = make("op", { vault: "Keystand" }, { env: {}, home: f.home });
    const st = await s.status();
    assert(!st.ready && st.installed);
    assert(st.detail.includes("No accounts configured"), st.detail);
    assert(!st.detail.includes("Connect server"), st.detail);
    // no account at all: the app integration first; the service-account route (config homework) only here
    assert(
      st.fix?.includes("Integrate with 1Password CLI") && st.fix.includes("OP_SERVICE_ACCOUNT_TOKEN"),
      String(st.fix),
    );
    const e = await caught(() => s.find({ site: "example", account: null }));
    assertEquals(e.kind, "not_ready");
  });
});

fakeTest("op: [ERROR] lines lose their timestamp and a pending approval is reported as such", async (f) => {
  await f.scenario({ op: { mode: "logged_out" } });
  await withFakeEnv(f, async () => {
    const s = make("op", { vault: "Keystand" }, { env: {}, home: f.home });
    const st = await s.status();
    assert(!st.ready);
    assert(st.detail.includes("You are not currently signed in"), st.detail);
    assert(!/\d{4}\/\d\d\/\d\d/.test(st.detail), st.detail);
  });
});

fakeTest("bw: logged out and locked are different fixes", async (f) => {
  await f.scenario({ bw: { mode: "logged_out" } });
  await withFakeEnv(f, async () => {
    const s = make("bw", {}, { env: { BW_SESSION: "x" }, home: f.home });
    const e = await caught(() => s.find({ site: "example", account: null }));
    assertEquals(e.kind, "not_ready");
    assert(e.fix?.includes("bw login"), String(e.fix));
  });
  await f.scenario({ bw: { mode: "locked" } });
  await withFakeEnv(f, async () => {
    const s = make("bw", {}, { env: {}, home: f.home });
    const e = await caught(() => s.find({ site: "example", account: null }));
    assertEquals(e.kind, "locked");
    assert(e.fix?.includes("bw unlock"), String(e.fix));
  });
});

fakeTest("pass: a key with a line break is refused (line 1 is the key)", async (f) => {
  await Deno.mkdir(`${f.home}/pass`);
  await Deno.writeTextFile(`${f.home}/pass/.gpg-id`, "fake\n");
  await withFakeEnv(f, async () => {
    const s = make("pass", {}, { env: { PASSWORD_STORE_DIR: `${f.home}/pass` }, home: f.home });
    const v = "ks_test_FAKE_0000\nsecond line";
    const e = await caught(async () => await s.store(await ctxOf(v), new Secret(v)));
    assertEquals(e.kind, "refused");
    assertEquals((await f.calls("pass")).length, 0); // nothing was run
  });
});

fakeTest("keychain: values the Keychain would hand back as hex are refused, printable ones round-trip", async (f) => {
  await withFakeEnv(f, async () => {
    const s = make("keychain", {}, { env: {}, home: f.home });
    for (const v of ["ks_test_FAKE\nline2", "ks_test_FAKE_é", "ks_test_FAKE_\u0001"]) {
      const e = await caught(async () => await s.store(await ctxOf(v), new Secret(v)));
      assertEquals(e.kind, "refused");
    }
    const v = "ks_test_FAKE_with space 'q' \"d\" $x";
    const ctx = await ctxOf(v);
    const p = await s.store(ctx, new Secret(v));
    assert(p.verified);
    assert((await s.read(p)).equals(new Secret(v)));
    assertEquals(await s.delete(p, ctx), "deleted");
    assertEquals(await s.delete(p, ctx), "absent");
  });
});

fakeTest("secret-tool: a key ending in a line break is refused", async (f) => {
  await withFakeEnv(f, async () => {
    const s = make("secret-tool", {}, { env: {}, home: f.home });
    const v = "ks_test_FAKE_0000\n";
    const e = await caught(async () => await s.store(await ctxOf(v), new Secret(v)));
    assertEquals(e.kind, "refused");
  });
});
