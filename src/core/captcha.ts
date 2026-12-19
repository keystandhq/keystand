// The one "a CAPTCHA the person can see" decision (a hard limit: a CAPTCHA is never solved or bypassed, so a shown one
// stops the run). Three callers use exactly this code:
//   - src/playwright/run.ts `captchaShown` (no mail is waited for behind one; revoke's look too),
//   - src/playwright/snapshot.ts `collectDom` (the screen classifier's `signs.captcha`),
//   - extension/signin.js `signInPage` (the sign-in routine's stop line): `deno task build` copies this file into it
//     between its "generated from src/core/captcha.ts" lines; `deno task build --check` fails when the copy is stale.
//
// What counts: a challenge frame or widget that is actually shown (not display:none / visibility:hidden / opacity 0
// anywhere up the tree, at least 20x20, not parked above or left of the page), also inside open shadow roots; any other
// element whose id or class names a captcha when it is shown and holds a challenge's parts or a challenge's words; and,
// with `words`, a challenge's words in the page text.
// What does not: reCAPTCHA v3 / invisible reCAPTCHA (the corner badge, a data-size="invisible" widget, a size=invisible
// frame, a submit button carrying the widget class), hCaptcha's invisible mode, a hidden challenge frame kept loaded
// off-page, the token field or script of a widget, a "protected by reCAPTCHA" notice. None of these is a challenge
// anyone could solve, so none of them is a reason to stop (PATTERNS-1219 pattern 5: 27 false stops).

/** Challenge frames by host and widgets by their vendors' ids and classes. Also used by signin.js to name a form part. */
export const CAPTCHA_SEL = [
  "iframe[src*=captcha i]",
  "iframe[src*=recaptcha i]",
  "iframe[src*=hcaptcha i]",
  "iframe[src*=turnstile i]",
  'iframe[src*="challenges.cloudflare.com"]',
  "iframe[src*=arkoselabs i]",
  "iframe[src*=funcaptcha i]",
  "iframe[src*=geetest i]",
  'iframe[src*="captcha.qq.com"]',
  'iframe[src*="captcha.qcloud.com"]',
  "iframe[src*=tcaptcha i]",
  'iframe[src*="dun.163"]',
  'iframe[src*="captcha.aliyuncs.com"]',
  "iframe[src*=aliyuncaptcha i]",
  "iframe[title*=captcha i]",
  "iframe[title*=challenge i]",
  ".g-recaptcha",
  ".h-captcha",
  ".cf-turnstile",
  "[data-sitekey]",
  "[id*=arkose i]",
  "[id*=funcaptcha i]",
  "[class*=geetest_]",
  "[id*=geetest i]",
  "[id*=aliyunCaptcha i]",
  "[class*=aliyunCaptcha i]",
  "[id^=nc_][id*=wrapper]",
  ".nc-container",
  ".nc_wrapper",
  "[id*=tcaptcha i]",
  "[class*=tcaptcha i]",
  "[class*=yidun_]",
  ".yidun",
].join(", ");

export interface CaptchaLook {
  /** CAPTCHA_SEL (handed in: this function is serialised into the page and can read nothing outside itself) */
  sel: string;
  /** also a challenge's words in the visible page text ("I'm not a robot", "drag the slider") */
  words?: boolean;
}

/** In the page: is a CAPTCHA shown that a person could solve? Self-contained (serialised into the page). Can't tell = shown. */
export function captchaOnPage(o: CaptchaLook): boolean {
  const ANY = "[id*=captcha i], [class*=captcha i]";
  const PARTS = "iframe, canvas, img, [role=slider], [class*=slider i], [class*=puzzle i]";
  const TEXT =
    /\b(i'?m not a robot|verify (that )?you are (a )?human|are you a robot|drag the (slider|puzzle|piece)|slide (the slider )?to (verify|complete|unlock)|complete the (security|human) (check|verification|challenge)|please complete the captcha)\b|安全验证|拖动滑块|向右滑动|请完成验证|请按住滑块|滑动验证|人机验证/;
  const QUIET = '.grecaptcha-badge, [data-size="invisible"]';
  const lower = (s: unknown) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const all = (sel: string, root: ParentNode): Element[] => {
    try {
      return Array.from(root.querySelectorAll(sel));
    } catch (_) {
      return [];
    }
  };
  // the light DOM and every open shadow root under it
  const deepAll = (sel: string): Element[] => {
    const out: Element[] = [];
    const visit = (r: ParentNode, depth: number) => {
      out.push(...all(sel, r));
      if (depth > 6) return;
      for (const x of all("*", r)) if (x.shadowRoot) visit(x.shadowRoot, depth + 1);
    };
    visit(document, 0);
    return out;
  };
  const shown = (el: Element) => {
    try {
      const h = el as HTMLElement;
      if (!(h.offsetWidth || h.offsetHeight || el.getClientRects().length)) return false;
      if (typeof getComputedStyle === "function") {
        for (let n: Element | null = el; n && n.nodeType === 1; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
          if (cs.opacity !== "" && cs.opacity != null && parseFloat(cs.opacity) === 0) return false;
        }
      }
      if (typeof el.getBoundingClientRect === "function") {
        const r = el.getBoundingClientRect();
        if (r.width < 20 || r.height < 20) return false;
        const sx = globalThis.scrollX || 0, sy = globalThis.scrollY || 0;
        if (r.bottom + sy <= 0 || r.right + sx <= 0) return false; // above or left of the page: parked
      }
    } catch (_) {
      return true; // can't tell: treat it as shown (stop)
    }
    return true;
  };
  const invisibleFrame = (el: Element) => /[?&]size=invisible\b/i.test(el.getAttribute("src") || "");
  // a widget's token field, its script, and a control that only carries the widget (invisible reCAPTCHA bound to a
  // submit button: <button class="g-recaptcha" data-sitekey ...>) are not the challenge
  const notChallenge = (el: Element) =>
    /^(INPUT|TEXTAREA|SELECT|BUTTON|A|LABEL|SCRIPT|STYLE|LINK|META|NOSCRIPT)$/i.test(String(el.tagName || "")) ||
    el.getAttribute("role") === "button";
  // invisible mode: the badge, a data-size="invisible" widget, a size=invisible frame, or a box whose only frames are those
  const quiet = (el: Element) => {
    if (el.closest(QUIET) || invisibleFrame(el)) return true;
    const frames = all("iframe", el);
    return frames.length > 0 && frames.every((f) => invisibleFrame(f) || !!f.closest(QUIET)) &&
      all("canvas, img, [role=slider]", el).length === 0;
  };
  if (deepAll(o.sel).some((el) => !notChallenge(el) && !quiet(el) && shown(el))) return true;
  const generic = (el: Element) => {
    if (notChallenge(el) || quiet(el)) return false;
    const t = lower((el as HTMLElement).innerText);
    if (/protected by (re|h)?captcha/.test(t)) return false;
    const parts = all(PARTS, el).filter((p) => !quiet(p));
    return (parts.length > 0 || TEXT.test(t)) && shown(el);
  };
  if (deepAll(ANY).some(generic)) return true;
  return !!o.words && TEXT.test(lower(document.body ? document.body.innerText : ""));
}
