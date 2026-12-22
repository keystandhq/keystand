// A read key must be the site's key: its full format, and never the key's own name (WeatherAPI, 2026-12-15: the
// row's label "keystand-proj-..." was read as the key). And an installed binary knows the formats too.
import { isOwnLabel, validateKey } from "../../src/helper/sitekeys.ts";
import { shortKeyRegexFor } from "../../src/helper/phase4.ts";
import { KEY_TYPES } from "../../src/generated/sites.ts";
import { keyRegexFor } from "../../src/helper/phase4.ts";

const eq = (a: unknown, b: unknown, m: string) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
};
const HEX30 = "0123456789abcdef0123456789abcd"; // obviously fake

Deno.test("validateKey: the key's own label is refused, even when it is key-shaped", () => {
  eq(validateKey("keystand-proj-2026-12-15", "", null)[0], null, "default label");
  eq(validateKey("myapp-prod-label-2026-12", "", null, "myapp-prod-label-2026-12")[0], null, "given label");
  eq(isOwnLabel(HEX30, "myapp-prod"), false, "a key is not a label");
});

Deno.test("validateKey: a site's key format is enforced in full, not only for short keys", () => {
  eq(validateKey(HEX30, "", "[0-9a-f]{30}")[0], HEX30, "fits");
  eq(
    validateKey("A1b2C3d4E5f6G7h8I9j0K1l2M3", "", "[0-9a-f]{30}")[1],
    "doesn't match this site's key format",
    "wrong shape",
  );
});

Deno.test("an installed binary (no checkout) still knows a site's key format", async () => {
  if (!KEY_TYPES.weatherapi?.length) throw new Error("weatherapi not baked");
  const rx = await keyRegexFor({ o: { home: "/nonexistent-home", repo: null } }, "weatherapi", { steps: [] });
  eq(rx, "(?:[0-9a-f]{30})", "baked regex");
});

Deno.test("a binary (no checkout, no briefs) knows an id:secret site's key format", async () => {
  const src = { o: { home: "/nonexistent-keystand-home", repo: null } };
  const rx = await shortKeyRegexFor(src, "fal", { steps: [{ action: "readKey", prefix: null }] });
  const fake = "0".repeat(36) + ":" + "a".repeat(32);
  eq(validateKey(fake, "", rx)[0], fake, "the pair is accepted");
  eq(validateKey(fake, "", null)[0], null, "and only with that format");
});
