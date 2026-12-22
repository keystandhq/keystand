// Per-site social preview cards: site/static/og/<site>.png (1200x630), one per site/data/<site>.json.
//
//     deno run -A tools/og_images.ts [site ...]      # macOS only: qlmanage renders the SVG, sips crops it
//
// The build never runs this (it only copies the PNGs and points each page's og:image at its own card). Run it when a
// site is added or its name or free-tier facts change, look at a couple of the results, and commit them.
// Text uses a system font (Hanken Grotesk is not installed on the maintainer machine). No key formats, no key values.
const ROOT = new URL("..", import.meta.url).pathname;
const OUT = `${ROOT}site/static/og`;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FONT = "Helvetica Neue, Helvetica, Arial, sans-serif";

function wrap(text: string, max: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const w of text.split(/\s+/)) {
    if ((line + " " + w).trim().length > max && line) {
      out.push(line);
      line = w;
    } else line = (line + " " + w).trim();
  }
  if (line) out.push(line);
  return out.slice(0, 2);
}

function card(site: string, d: any, icon: string): string {
  const name: string = d.name ?? site;
  const title: string = d.seo?.h1 ?? `${name} API key`;
  const lines = wrap(title, 22);
  const p = d.pricing?.value ?? {};
  const free = p.freeTier === true
    ? (p.cardRequired === false
      ? "Free tier · no card needed"
      : p.cardRequired === true
      ? "Free tier · card first"
      : "Free tier")
    : p.freeTier === false
    ? "No free tier"
    : "Pricing and limits";
  const b64 = btoa(icon);
  const cmd = `keystand get ${site}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1200 1200" width="1200" height="1200">
<rect width="1200" height="1200" fill="#ffffff"/>
<g transform="translate(0 285)">
<rect width="1200" height="630" fill="#f4f6fb"/>
<rect width="1200" height="14" fill="#2f5bea"/>
<image x="80" y="90" width="132" height="132" xlink:href="data:image/svg+xml;base64,${b64}"/>
${
    lines.map((l, i) =>
      `<text x="250" y="${
        lines.length > 1 ? 150 + i * 80 : 190
      }" font-family="${FONT}" font-weight="800" font-size="72" letter-spacing="-2" fill="#0f1b3d">${esc(l)}</text>`
    ).join("\n")
  }
<text x="80" y="330" font-family="${FONT}" font-weight="700" font-size="40" fill="#2549c9">${esc(free)}</text>
<text x="80" y="388" font-family="${FONT}" font-size="32" fill="#5a6683">Pricing, limits and the one command that gets the key.</text>
<rect x="80" y="436" width="${Math.max(520, 60 + cmd.length * 22)}" height="84" rx="14" fill="#0f1b3d"/>
<text x="112" y="490" font-family="Menlo, Monaco, monospace" font-weight="600" font-size="34" fill="#ffffff">$ ${
    esc(cmd)
  }</text>
<text x="1120" y="580" text-anchor="end" font-family="${FONT}" font-weight="800" font-size="34" letter-spacing="-1" fill="#0f1b3d">keystand.dev</text>
</g></svg>`;
}

async function run(cmd: string, args: string[]) {
  const o = await new Deno.Command(cmd, { args, stdout: "null", stderr: "null", clearEnv: true, env: {} }).output();
  if (!o.success) throw new Error(`${cmd} failed`);
}

const want = Deno.args;
await Deno.mkdir(OUT, { recursive: true });
const tmp = await Deno.makeTempDir({ prefix: "ks-og-" });
let n = 0;
for await (const e of Deno.readDir(`${ROOT}site/data`)) {
  if (!e.name.endsWith(".json")) continue;
  const site = e.name.slice(0, -5);
  if (want.length && !want.includes(site)) continue;
  const d = JSON.parse(await Deno.readTextFile(`${ROOT}site/data/${e.name}`));
  let icon = "";
  try {
    icon = await Deno.readTextFile(`${ROOT}site/static/icons/${site}.svg`);
  } catch { /* no icon: the card shows the name only */ }
  if (!icon) icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/>`;
  const svg = `${tmp}/${site}.svg`;
  await Deno.writeTextFile(svg, card(site, d, icon));
  await run("qlmanage", ["-t", "-s", "1200", "-o", tmp, svg]);
  await run("sips", ["-c", "630", "1200", `${svg}.png`, "-o", `${OUT}/${site}.png`]);
  n++;
}
await Deno.remove(tmp, { recursive: true });
console.log(`og: ${n} cards -> site/static/og/`);
