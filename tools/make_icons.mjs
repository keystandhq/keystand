// One-off dev script: the toolbar icon variants (extension/icons/icon-<state>-<size>.png) from the o>> mark
// (design/logo/keystand-mark.svg, cropped full-bleed like the default icon-<size>.png), rendered by the click lab's
// Chromium so the strokes match the SVG. Not shipped and not run in CI; rerun after the mark or a state colour changes:
//   (cd tests/e2e && npm ci && npx playwright install chromium) && node tools/make_icons.mjs
// States (extension/background.js TOOLBAR): the default icon = ready / pair / working (brand blue); "off" = needs
// setup or consent (grey); "attn" = needs you (amber, navy strokes); "error" (design/tokens.css --ks-danger).
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(join(ROOT, "tests/e2e/package.json"))("playwright");
const MARK = readFileSync(join(ROOT, "design/logo/keystand-mark.svg"), "utf8");
const VARIANTS = { off: ["#8a94ad", "#ffffff"], attn: ["#f5a524", "#0f1b3d"], error: ["#c2410c", "#ffffff"] };
const SIZES = [16, 32, 48, 128];

const browser = await chromium.launch();
try {
  for (const [name, [fill, ink]] of Object.entries(VARIANTS)) {
    for (const size of SIZES) {
      const svg = MARK.replace(/<title>.*?<\/title>/, "")
        .replace('viewBox="0 0 40 40" width="40" height="40"', `viewBox="2 2 36 36" width="${size}" height="${size}"`)
        .replace('fill="#2f5bea"', `fill="${fill}"`)
        .replaceAll('stroke="#ffffff"', `stroke="${ink}"`);
      const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
      await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
      const file = join(ROOT, "extension/icons", `icon-${name}-${size}.png`);
      await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
      await page.close();
      console.log(file.slice(ROOT.length + 1));
    }
  }
} finally {
  await browser.close();
}
