// Vendor company icons for the website from a pinned Simple Icons release (CC0-1.0), once, into the repo.
//
//   V=16.38.1; cd "$(mktemp -d)" && npm pack "simple-icons@$V" && tar xzf "simple-icons-$V.tgz"   # npm checks integrity
//   deno run --allow-read --allow-write tools/vendor_icons.ts <that dir>/package
//
// Writes site/static/icons/<site>.svg for every site with a page (site/data) or a recipe, and site/icons.json (the
// manifest: source, version, license and, per site, the Simple Icons slug or the monogram fallback and why). The
// site never fetches an icon: build and view are offline (site/build.ts, tests/deno/site_test.ts).
//
// Rules (2026-12-09): Simple Icons only; a brand it lacks or removed at the owner's request gets a monogram (the first
// letter on a tinted square: the brand colour only when Simple Icons gives one, else neutral). No favicons or logos
// from company sites. Every icon sits on a light rounded square in both themes, so a fill is the brand hex only where
// it has 3:1 contrast with that square, else near-black.

const ROOT = new URL("..", import.meta.url).pathname;
const VERSION = "16.38.1";
const INTEGRITY = "sha512-q4JnGp1cgeASp4jzEsmSh/7BD/e2y7aYO8XST+QBEvOJ5wzZ/9WRmKsI+QUwkfPUSiXC+sfh2+QetD38zl3N0g==";
/** The tile behind every icon (site/lib.ts .tile, both themes). */
const TILE = "#ffffff";
const DARK = "#1f2328";
const NEUTRAL = { bg: "#e8ebef", fg: "#3b4350" };

/** site id -> Simple Icons slug, when Simple Icons has the brand. Checked by hand against the release's titles. */
export const SLUGS: Record<string, string> = {
  airtable: "airtable",
  algolia: "algolia",
  anthropic: "anthropic",
  appwrite: "appwrite",
  atlassian: "atlassian",
  braintrust: "braintrust",
  clerk: "clerk",
  cloudflare: "cloudflare",
  deepgram: "deepgram",
  deepseek: "deepseek",
  elevenlabs: "elevenlabs",
  github: "github",
  gitlab: "gitlab",
  godaddy: "godaddy",
  "google-ai-studio": "googlegemini",
  huggingface: "huggingface",
  kimi: "kimi",
  linear: "linear",
  mailgun: "mailgun",
  mistral: "mistralai",
  neon: "neon",
  npm: "npm",
  postman: "postman",
  "supabase-publishable": "supabase",
  "supabase-secret": "supabase",
  netlify: "netlify",
  notion: "notion",
  openrouter: "openrouter",
  perplexity: "perplexity",
  posthog: "posthog",
  qdrant: "qdrant",
  railway: "railway",
  replicate: "replicate",
  resend: "resend",
  sentry: "sentry",
  stripe: "stripe",
  supabase: "supabase",
  upstash: "upstash",
  vercel: "vercel",
  zai: "zdotai",
};
/** The vaults, stores and browser on the setup page: site/static/icons/store-<id>.svg. Ids are site/build.ts's. */
export const STORE_SLUGS: Record<string, string> = {
  op: "1password",
  bw: "bitwarden",
  vault: "vault",
  keychain: "apple",
  "secret-tool": "linux",
  "gcp-sm": "googlecloud",
  firebase: "firebase",
  fly: "flydotio",
  render: "render",
  chrome: "googlechrome",
};

/** Sites Simple Icons has a match for that we deliberately don't use. */
const SKIP: Record<string, string> = {
  cursor: "renamed (Grok Build); the Cursor icon would be out of date",
  logfire: "only the parent brand (Pydantic) is in Simple Icons",
};

const lum = (hex: string) => {
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

function monogram(letter: string, hex: string | null): string {
  const bg = hex ? `${hex}` : NEUTRAL.bg;
  const fg = hex ? (contrast(hex, "#ffffff") >= 3 ? "#ffffff" : DARK) : NEUTRAL.fg;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="${bg}"/>` +
    `<text x="12" y="16.5" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" ` +
    `font-size="13" font-weight="700" fill="${fg}">${letter}</text></svg>\n`;
}

async function sites(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const dir of ["site/data", "recipes"]) {
    for await (const e of Deno.readDir(`${ROOT}${dir}`)) {
      if (!e.name.endsWith(".json")) continue;
      const id = e.name.slice(0, -5);
      const j = JSON.parse(await Deno.readTextFile(`${ROOT}${dir}/${e.name}`));
      if (!out.has(id) || dir === "site/data") out.set(id, String(j.shortName ?? j.name ?? id));
    }
  }
  return new Map([...out].sort());
}

if (import.meta.main) {
  const pkg = Deno.args[0];
  if (!pkg) throw new Error("usage: tools/vendor_icons.ts <unpacked simple-icons package dir>");
  const meta = JSON.parse(await Deno.readTextFile(`${pkg}/package.json`));
  if (meta.name !== "simple-icons" || meta.version !== VERSION) throw new Error(`want simple-icons@${VERSION}`);
  const raw = JSON.parse(await Deno.readTextFile(`${pkg}/data/simple-icons.json`));
  const list: { slug?: string; title: string; hex: string }[] = Array.isArray(raw) ? raw : raw.icons;
  const bySlug = new Map(list.map((i) => [i.slug ?? "", i]));
  await Deno.mkdir(`${ROOT}site/static/icons`, { recursive: true });
  const icons: Record<string, unknown> = {};
  for (const [site, name] of await sites()) {
    const slug = SLUGS[site];
    const info = slug ? bySlug.get(slug) : undefined;
    if (slug && !info) throw new Error(`${site}: slug ${slug} is not in simple-icons@${VERSION}`);
    if (info && !SKIP[site]) {
      const hex = `#${info.hex.toLowerCase()}`;
      const fill = contrast(hex, TILE) >= 3 ? hex : DARK;
      const svg = (await Deno.readTextFile(`${pkg}/icons/${slug}.svg`)).trim()
        .replace(/<title>[^<]*<\/title>/, "").replace("<svg ", `<svg fill="${fill}" `);
      if (/<(script|image|use|foreignObject)\b|href=|url\(/i.test(svg)) {
        throw new Error(`${site}: unexpected SVG content`);
      }
      await Deno.writeTextFile(`${ROOT}site/static/icons/${site}.svg`, svg + "\n");
      icons[site] = { kind: "simple-icons", slug, title: info.title, hex, fill };
    } else {
      const letter = name.replace(/^[^A-Za-z0-9]+/, "").slice(0, 1).toUpperCase() || "?";
      await Deno.writeTextFile(`${ROOT}site/static/icons/${site}.svg`, monogram(letter, null));
      icons[site] = { kind: "monogram", letter, reason: SKIP[site] ?? "not in Simple Icons" };
    }
  }
  for (const [store, slug] of Object.entries(STORE_SLUGS)) {
    const info = bySlug.get(slug);
    if (!info) throw new Error(`store ${store}: slug ${slug} is not in simple-icons@${VERSION}`);
    const hex = `#${info.hex.toLowerCase()}`;
    const fill = contrast(hex, TILE) >= 3 ? hex : DARK;
    const svg = (await Deno.readTextFile(`${pkg}/icons/${slug}.svg`)).trim()
      .replace(/<title>[^<]*<\/title>/, "").replace("<svg ", `<svg fill="${fill}" `);
    if (/<(script|image|use|foreignObject)\b|href=|url\(/i.test(svg)) {
      throw new Error(`${store}: unexpected SVG content`);
    }
    await Deno.writeTextFile(`${ROOT}site/static/icons/store-${store}.svg`, svg + "\n");
  }
  const manifest = {
    format: "keystand.icons/1",
    source: {
      name: "Simple Icons",
      url: "https://simpleicons.org",
      package: "simple-icons",
      version: VERSION,
      integrity: INTEGRITY,
      license: "CC0-1.0",
      note:
        "Brand icons are trademarks of their owners; Simple Icons' disclaimer applies. Fills changed for contrast; titles removed (the icons are decorative).",
    },
    icons,
  };
  await Deno.writeTextFile(`${ROOT}site/icons.json`, JSON.stringify(manifest, null, 2) + "\n");
  const n = Object.values(icons).filter((i) => (i as { kind: string }).kind === "simple-icons").length;
  console.log(`icons: ${n} from Simple Icons, ${Object.keys(icons).length - n} monograms -> site/static/icons/`);
}
