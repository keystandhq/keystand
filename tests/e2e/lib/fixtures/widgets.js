// Third-party widgets as real pages carry them: CAPTCHAs and payment frames, shown and hidden. The markup follows
// what the vendors' scripts inject (reCAPTCHA's parked challenge frame at top:-10000px, Stripe's 1px controller
// frames with visibility:hidden, ...). The frames themselves are served by the lab server on the vendors' hostnames.
"use strict";

const SITEKEY = "lab-sitekey-not-real";

const W = {
  // reCAPTCHA v3 / invisible: the corner badge (an anchor frame with size=invisible) and the challenge frame parked
  // off the page. Present on every page of a site that uses it; nothing is shown to anyone. (Bug 1, 2026-12-07.)
  "recaptcha-v3": () => `
<div class="grecaptcha-badge" data-style="bottomright" style="width:256px;height:60px;display:block;transition:right 0.3s;position:fixed;bottom:14px;right:-186px;box-shadow:gray 0 0 5px;border-radius:2px;overflow:hidden">
  <div class="grecaptcha-logo"><iframe title="reCAPTCHA" width="256" height="60" role="presentation" name="a-lab1" frameborder="0" scrolling="no"
    src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=${SITEKEY}&co=aHR0cHM6&hl=en&v=lab&size=invisible&cb=lab"></iframe></div>
  <div class="grecaptcha-error"></div>
  <textarea id="g-recaptcha-response-100000" name="g-recaptcha-response" class="g-recaptcha-response" style="width:250px;height:40px;border:1px solid rgb(193,193,193);margin:10px 25px;padding:0;resize:none;display:none"></textarea>
</div>
<div style="visibility:hidden;position:absolute;width:100%;top:-10000px;left:0;right:0;transition:visibility 0s linear 0.3s, opacity 0.3s linear;opacity:0">
  <div style="width:100%;height:100%;position:fixed;top:0;left:0;z-index:2000000000;background-color:#fff;opacity:0.05"></div>
  <div style="border:11px solid transparent;width:0;height:0;position:absolute;pointer-events:none;margin-top:-11px;z-index:2000000000"></div>
  <div style="z-index:2000000000;position:relative"><iframe title="recaptcha challenge expires in two minutes" name="c-lab1" frameborder="0" scrolling="no"
    src="https://www.google.com/recaptcha/api2/bframe?hl=en&v=lab&k=${SITEKEY}" style="width:100%;height:100%"></iframe></div>
</div>`,
  // reCAPTCHA v2 checkbox: the "I'm not a robot" widget, shown. Always the human's.
  "recaptcha-v2": () => `
<div class="g-recaptcha" data-sitekey="${SITEKEY}"><div style="width:304px;height:78px"><div>
  <iframe title="reCAPTCHA" width="304" height="78" role="presentation" name="a-lab2" frameborder="0" scrolling="no"
    src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=${SITEKEY}&co=aHR0cHM6&hl=en&v=lab&size=normal&cb=lab2"></iframe></div></div></div>`,
  // hCaptcha checkbox, shown (with its parked challenge frame, as hCaptcha renders it).
  "hcaptcha": () => `
<div class="h-captcha" data-sitekey="${SITEKEY}"><iframe src="https://newassets.hcaptcha.com/captcha/v1/lab/static/hcaptcha.html#frame=checkbox&sitekey=${SITEKEY}"
  title="Widget containing checkbox for hCaptcha security challenge" tabindex="0" frameborder="0" scrolling="no" style="width:303px;height:78px;overflow:hidden"></iframe></div>
<div style="visibility:hidden;position:absolute;top:-10000px;left:0;opacity:0"><iframe src="https://newassets.hcaptcha.com/captcha/v1/lab/static/hcaptcha.html#frame=challenge"
  title="Main content of the hCaptcha challenge" frameborder="0" scrolling="no" style="width:400px;height:600px"></iframe></div>`,
  // hCaptcha in invisible mode: only the parked challenge frame.
  "hcaptcha-invisible": () => `
<div class="h-captcha" data-size="invisible" data-sitekey="${SITEKEY}"></div>
<div style="visibility:hidden;position:absolute;top:-10000px;left:0;opacity:0"><iframe src="https://newassets.hcaptcha.com/captcha/v1/lab/static/hcaptcha.html#frame=challenge"
  title="Main content of the hCaptcha challenge" frameborder="0" scrolling="no" style="width:400px;height:600px"></iframe></div>`,
  // Cloudflare Turnstile, shown (managed challenge widget).
  "turnstile": () => `
<div class="cf-turnstile" data-sitekey="${SITEKEY}"><div><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/lab/${SITEKEY}/auto/fbE/new/normal/auto/"
  title="Widget containing a Cloudflare security challenge" allow="cross-origin-isolated; fullscreen; autoplay" sandbox="allow-same-origin allow-scripts allow-popups"
  tabindex="0" style="border:none;overflow:hidden;width:300px;height:65px"></iframe></div></div>`,
  // Turnstile in interaction-only mode before it decides to show anything: an empty, zero-size container.
  "turnstile-idle": () => `<div class="cf-turnstile" data-appearance="interaction-only" data-sitekey="${SITEKEY}" style="width:0;height:0;overflow:hidden"></div>`,
  // Stripe.js on a login page: the metrics controller and m-outer frames, 1px, visibility:hidden. (Bug 2.)
  "stripe-hidden": () => `
<iframe name="__privateStripeMetricsController0" frameborder="0" allowtransparency="true" scrolling="no" role="presentation" allow="payment *"
  src="https://js.stripe.com/v3/m-outer-lab.html#url=https%3A%2F%2Fapp.keylab.test%2Flogin&title=Sign%20in&referrer=&muid=NA&sid=NA&version=6&preview=false"
  aria-hidden="true" tabindex="-1" style="border:none!important;margin:0!important;padding:0!important;width:1px!important;min-width:100%!important;overflow:hidden!important;display:block!important;visibility:hidden!important;position:fixed!important;height:1px!important;pointer-events:none!important;user-select:none!important"></iframe>
<iframe name="__privateStripeController0" frameborder="0" allowtransparency="true" scrolling="no" role="presentation" allow="payment *"
  src="https://js.stripe.com/v3/controller-with-preconnect-lab.html#apiKey=pk_test_lab&stripeJsId=lab&firstStripeInstanceCreatedLatency=1&controllerCount=1"
  aria-hidden="true" tabindex="-1" style="border:none!important;margin:0!important;padding:0!important;width:1px!important;min-width:100%!important;overflow:hidden!important;display:block!important;visibility:hidden!important;position:fixed!important;height:1px!important;pointer-events:none!important;user-select:none!important"></iframe>`,
  // PayPal's zoid helper frames, hidden.
  "paypal-hidden": () => `
<div id="zoid-paypal-lab" style="display:none"><iframe name="__zoid__paypal_checkout__lab" src="https://www.paypal.com/smart/buttons?sdkMeta=lab" title="PayPal" style="width:150px;height:45px"></iframe></div>
<iframe src="https://www.paypal.com/tagmanager/pptm.html?lab=1" title="ppfniframe" aria-hidden="true" style="display:none;width:0;height:0;border:0"></iframe>`,
  // A visible Stripe Payment Element (the tall multi-field frame).
  "stripe-payment-element": () => `
<form id="payment-form"><div id="payment-element" class="StripeElement"><div class="__PrivateStripeElement" style="margin:0!important;padding:0!important;border:none!important;display:block!important;background:transparent!important;position:relative!important;opacity:1!important">
  <iframe name="__privateStripeFrame5" frameborder="0" allowtransparency="true" scrolling="no" role="presentation" allow="payment *; publickey-credentials-get *"
    src="https://js.stripe.com/v3/elements-inner-payment-lab.html#wait=false" title="Secure payment input frame"
    style="border:0!important;margin:-4px;padding:0!important;width:calc(100% + 8px);min-width:100%!important;overflow:hidden!important;display:block!important;user-select:none!important;height:228px"></iframe></div></div></form>`,
  // A visible single-line Stripe Card Element: its frame is one text line tall (19.2px at 16px).
  "stripe-card-element": () => `
<form id="card-form"><label>Card</label><div id="card-element" class="StripeElement StripeElement--empty" style="padding:10px 12px;border:1px solid #ccc;border-radius:4px;width:360px"><div class="__PrivateStripeElement" style="margin:0!important;padding:0!important;border:none!important;display:block!important;background:transparent!important;position:relative!important;opacity:1!important">
  <iframe name="__privateStripeFrame3" frameborder="0" allowtransparency="true" scrolling="no" role="presentation" allow="payment *"
    src="https://js.stripe.com/v3/elements-inner-card-lab.html#style[base][fontSize]=16px" title="Secure card payment input frame"
    style="border:none!important;margin:0!important;padding:0!important;width:1px!important;min-width:100%!important;overflow:hidden!important;display:block!important;user-select:none!important;transform:translate(0px)!important;color-scheme:light only!important;height:19.2px"></iframe></div></div></form>`,
};

// What the vendor frames serve (minimal pages; the parent's markup is what the extension inspects).
function installVendorHosts(server) {
  const frame = (title) => `<!doctype html><html><head><title>${title}</title></head><body style="margin:0;font:12px sans-serif">${title}</body></html>`;
  server.host("www.google.com", ({ url }) => url.pathname.startsWith("/recaptcha/") ? frame("recaptcha frame") : null);
  server.host("www.recaptcha.net", () => frame("recaptcha frame"));
  server.host("js.stripe.com", () => frame("stripe frame"));
  server.host("m.stripe.network", () => frame("stripe frame"));
  server.host("www.paypal.com", () => frame("paypal frame"));
  server.host("newassets.hcaptcha.com", () => frame("hcaptcha frame"));
  server.host("js.hcaptcha.com", () => frame("hcaptcha frame"));
  server.host("challenges.cloudflare.com", () => frame("turnstile frame"));
}

function widgets(list) { return (list || []).map((k) => { if (!W[k]) throw new Error(`no widget ${k}`); return W[k](); }).join("\n"); }

module.exports = { widgets, installVendorHosts, WIDGETS: Object.keys(W) };
