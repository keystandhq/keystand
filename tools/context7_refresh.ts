// Ask Context7 to re-index keystandhq/keystand: `deno task refresh:context7`.
// Context7 does not re-index a public repo on push. Its API does it with a key; Keystand made one
// (`keystand get context7 --to doppler:project=keystand,config=dev`), so run this under Doppler:
//   doppler run -p keystand -c dev --only-secrets CONTEXT7_API_KEY -- deno task refresh:context7
// Context7 allows a refresh once every 10 days; "too early" is reported, not an error. The key is read from
// the environment and goes only into the request header.
const LIBRARY = "/keystandhq/keystand";
const key = Deno.env.get("CONTEXT7_API_KEY");
if (!key) {
  console.error(
    "refresh:context7: CONTEXT7_API_KEY is not set. Run it under Doppler:\n" +
      "  doppler run -p keystand -c dev --only-secrets CONTEXT7_API_KEY -- deno task refresh:context7\n" +
      "No key yet: keystand get context7 --to doppler:project=keystand,config=dev",
  );
  Deno.exit(2);
}
const r = await fetch("https://context7.com/api/v1/refresh", {
  method: "POST",
  headers: { "Content-Type": "application/json", "Authorization": `Bearer ${key}` },
  body: JSON.stringify({ libraryName: LIBRARY }),
  signal: AbortSignal.timeout(30_000),
});
const body = await r.json().catch(() => ({}));
if (r.ok) {
  console.log(`refresh:context7: asked Context7 to re-index ${LIBRARY}`);
} else if (body?.error === "too-early") {
  console.log(`refresh:context7: not needed yet. ${String(body.message ?? "").slice(0, 160)}`);
} else if (r.status === 401 || r.status === 403) {
  console.error(
    `refresh:context7: Context7 refused the key (${r.status}). Make a new one: keystand get context7 --new`,
  );
  Deno.exit(1);
} else {
  console.error(`refresh:context7: HTTP ${r.status} ${String(body?.message ?? "").slice(0, 160)}`);
  Deno.exit(1);
}
