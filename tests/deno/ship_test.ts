import { assertEquals } from "./_assert.ts";
Deno.test("ship: versions must agree, and a release is complete only with every asset", async () => {
  const { versionsAgree, missingAssets } = await import("../../tools/ship.ts");
  assertEquals(versionsAgree({ a: "1.0.1", b: "1.0.1" }).ok, true);
  assertEquals(versionsAgree({ a: "1.0.1", b: "1.0.0" }).ok, false);
  const all = [
    "keystand-1.0.1-darwin-arm64.tar.gz",
    "keystand-1.0.1-darwin-x64.tar.gz",
    "keystand-1.0.1-linux-arm64.tar.gz",
    "keystand-1.0.1-linux-x64.tar.gz",
    "keystand-extension-1.0.1.zip",
    "SHA256SUMS",
    "SHA256SUMS.sig",
    "SHA256SUMS.ed25519",
  ];
  assertEquals(missingAssets("1.0.1", all), []);
  assertEquals(missingAssets("1.0.1", all.filter((n) => n !== "SHA256SUMS.sig")), ["SHA256SUMS.sig"]);
});
