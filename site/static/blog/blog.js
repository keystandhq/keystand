// The image comparisons on the FLUX post: a wipe slider and a "which one cost money" game. No dependencies.
(() => {
  const M = {
    "nbp": ["Nano Banana Pro", "$0.134"], "nb2": ["Nano Banana 2", "$0.067"], "nb3": ["Nano Banana 3", "$0.034"],
    "dev": ["FLUX 2 Dev", "FREE"], "klein": ["FLUX 2 Klein", "FREE"], "schnell": ["FLUX 1 Schnell", "FREE"],
  };
  const S = ["place", "person", "flowers", "all"];
  const src = (s, m) => `/blog/flux/${s}-${m}.jpg`;
  const tag = (el, m) => {
    el.classList.toggle("free", M[m][1] === "FREE");
    el.replaceChildren(document.createTextNode(M[m][0]), Object.assign(document.createElement("b"), { textContent: M[m][1] }));
  };
  const c = document.querySelector("[data-fx-compare]");
  if (c) {
    const st = { scene: "place", left: "nbp", right: "dev" };
    const stage = c.querySelector(".fx-stage"), range = c.querySelector(".fx-range");
    const draw = () => {
      for (const side of ["left", "right"]) {
        const img = c.querySelector(`.fx-${side}`);
        img.src = src(st.scene, st[side]);
        img.alt = `${M[st[side]][0]}, same prompt`;
        tag(c.querySelector(`.fx-tag.${side[0]}`), st[side]);
      }
      for (const b of c.querySelectorAll("[data-k]")) b.setAttribute("aria-pressed", String(st[b.dataset.k] === b.dataset.v));
    };
    let touched = false;
    const set = (x) => { stage.style.setProperty("--x", x + "%"); range.value = x; };
    range.addEventListener("input", () => { touched = true; set(range.value); });
    c.addEventListener("click", (e) => {
      const b = e.target.closest("[data-k]");
      if (b) { st[b.dataset.k] = b.dataset.v; draw(); }
    });
    draw();
    // one little wiggle the first time it is on screen, so people know it moves
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const io = new IntersectionObserver((es) => {
        if (!es[0].isIntersecting) return;
        io.disconnect();
        const t0 = performance.now();
        const step = (t) => {
          if (touched) return;
          const p = Math.min(1, (t - t0) / 1900);
          set(50 + 22 * Math.sin(p * Math.PI * 2) * (1 - p * 0.3));
          if (p < 1) requestAnimationFrame(step); else set(50);
        };
        requestAnimationFrame(step);
      }, { threshold: 0.6 });
      io.observe(stage);
    }
  }
  const g = document.querySelector("[data-fx-guess]");
  if (g) {
    const btns = [...g.querySelectorAll(".fx-choice")], say = g.querySelector("[data-say]"), again = g.querySelector(".fx-btn");
    const paid = ["nbp", "nb2", "nb3"];
    const win = ["Ok you are good at this.", "Correct. Suspicious.", "You have the eye.", "Right. Go outside."];
    const lose = ["That one was FREE.", "Nope. You just tried to pay for a free picture.", "FLUX got you.", "Incorrect, and I love that for FLUX."];
    const pick = (a) => a[Math.floor(Math.random() * a.length)];
    let right = 0, total = 0, scene = -1;
    const deal = () => {
      scene = (scene + 1) % S.length;
      const pair = [pick(paid), "dev"];
      if (Math.random() < 0.5) pair.reverse();
      btns.forEach((b, i) => {
        b.disabled = false;
        b.classList.remove("paid", "free");
        b.dataset.m = pair[i];
        b.querySelector("img").src = src(S[scene], pair[i]);
        tag(b.querySelector(".fx-tag"), pair[i]);
      });
      say.textContent = "Which one cost money?";
      again.hidden = true;
    };
    btns.forEach((b) => b.addEventListener("click", () => {
      const ok = paid.includes(b.dataset.m);
      total++; right += ok;
      btns.forEach((x) => { x.disabled = true; x.classList.add(paid.includes(x.dataset.m) ? "paid" : "free"); });
      say.textContent = `${pick(ok ? win : lose)}  ${right}/${total}`;
      again.hidden = false;
    }));
    again.addEventListener("click", deal);
    deal();
  }
})();
