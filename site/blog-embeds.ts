// Interactive blocks a blog post can place with a {{name}} paragraph. Markup only; behaviour is in static/blog/blog.js.
const pills = (k: string, items: [string, string][]) =>
  `<div class="fx-pills">${
    items.map(([v, t]) => `<button type="button" class="fx-pill" data-k="${k}" data-v="${v}">${t}</button>`).join("")
  }</div>`;

const EMBEDS: Record<string, string> = {
  compare: `<div class="fx" data-fx-compare><div class="fx-card">${
    pills("scene", [["place", "The place"], ["person", "The person"], ["flowers", "The flowers"], [
      "all",
      "All of it",
    ]])
  }<div class="fx-stage"><img class="fx-left" src="/blog/flux/place-nbp.jpg" alt="Nano Banana Pro, same prompt"><img class="fx-right" src="/blog/flux/place-dev.jpg" alt="FLUX 2 Dev, same prompt"><span class="fx-line"></span><span class="fx-knob"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 7-5 5 5 5m6-10 5 5-5 5"/></svg></span><span class="fx-tag l">Nano Banana Pro<b>$0.134</b></span><span class="fx-tag r free">FLUX 2 Dev<b>FREE</b></span><input class="fx-range" type="range" min="0" max="100" value="50" aria-label="Slide between the two images"></div><div class="fx-sides"><div class="fx-side"><p>Costs money</p>${
    pills("left", [["nbp", "Nano Banana Pro"], ["nb2", "Nano Banana 2"], [
      "nb3",
      "Nano Banana 3",
    ]])
  }</div><div class="fx-side"><p>Costs nothing</p>${
    pills("right", [["dev", "FLUX 2 Dev"], ["klein", "FLUX 2 Klein"], [
      "schnell",
      "FLUX 1 Schnell",
    ]])
  }</div></div></div></div>`,
  guess:
    `<div class="fx" data-fx-guess><div class="fx-card"><div class="fx-duo"><button type="button" class="fx-choice" aria-label="The left image cost money"><img src="/blog/flux/place-dev.jpg" alt="Coffee shop, first candidate"><span class="fx-tag"></span></button><button type="button" class="fx-choice" aria-label="The right image cost money"><img src="/blog/flux/place-nb3.jpg" alt="Coffee shop, second candidate"><span class="fx-tag"></span></button></div><div class="fx-say"><span data-say aria-live="polite">Which one cost money?</span><button type="button" class="fx-btn" hidden>Again</button></div></div></div>`,
  spelling:
    `<div class="fx fx-fails"><figure class="fx-pol"><img src="/blog/flux/typo-valentimes.jpg" alt="A card that reads Happy Valentimes Day" loading="lazy"><figcaption>Happy Valentimes Day<small>FLUX 2 Dev. My favourite. I defended you.</small></figcaption></figure><figure class="fx-pol"><img src="/blog/flux/typo-coffe.jpg" alt="A wooden shop sign that reads Keystand Coffe" loading="lazy"><figcaption>Keystand Coffe<small>FLUX 2 Klein. I asked for coffee twice and got coffe twice.</small></figcaption></figure><figure class="fx-pol"><img src="/blog/flux/typo-valentines.jpg" alt="A card that reads Happy Valentine's's" loading="lazy"><figcaption>Happy Valentine's's<small>FLUX 1 Schnell. One apostrophe was not enough.</small></figcaption></figure></div>`,
};

export function embed(html: string): { html: string; used: boolean } {
  let used = false;
  const out = html.replace(/<p>\{\{(\w+)\}\}<\/p>/g, (all, name) => {
    if (!EMBEDS[name]) return all;
    used = true;
    return EMBEDS[name];
  });
  return {
    html: used ? `<link rel="stylesheet" href="/blog/blog.css">${out}<script src="/blog/blog.js" defer></script>` : out,
    used,
  };
}
