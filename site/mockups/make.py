#!/usr/bin/env python3
"""Builds the three design-direction mockups (a.html, b.html, c.html). Static HTML; the only script shows/hides tabs."""
from pathlib import Path

HERE = Path(__file__).parent
SITES = [  # name, id, env var, keys host, colour, price
    ("OpenAI", "openai", "OPENAI_API_KEY", "platform.openai.com", "#10a37f", "Paid"),
    ("Groq", "groq", "GROQ_API_KEY", "console.groq.com", "#f55036", "Free tier"),
    ("DeepSeek", "deepseek", "DEEPSEEK_API_KEY", "platform.deepseek.com", "#4d6bfe", "Paid"),
    ("Anthropic", "anthropic", "ANTHROPIC_API_KEY", "platform.claude.com", "#d97757", "Paid"),
    ("Stripe", "stripe", "STRIPE_API_KEY", "dashboard.stripe.com", "#635bff", ""),
    ("Resend", "resend", "RESEND_API_KEY", "resend.com", "#222222", "Free tier"),
    ("Cohere", "cohere", "COHERE_API_KEY", "dashboard.cohere.com", "#39594d", "Free tier"),
    ("Pinecone", "pinecone", "PINECONE_API_KEY", "app.pinecone.io", "#1c17ff", "Free tier"),
]
KEY_SVG = ('<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="{c}" stroke-width="{w}" '
           'stroke-linecap="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.8-9.8M17 6l3 3M14.5 8.5l2 2"/></svg>')
TOGGLE_JS = """<script>
document.querySelectorAll("[data-group]").forEach(btn => btn.addEventListener("click", () => {
  const g = btn.dataset.group, k = btn.dataset.key;
  document.querySelectorAll(`[data-group="${g}"]`).forEach(b => b.classList.toggle("on", b === btn));
  document.querySelectorAll(`[data-panel="${g}"]`).forEach(p => { p.hidden = p.dataset.key !== k; });
}));
</script>"""
FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>'


def page(title, fonts, css, body):
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
{FONTS}
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?{fonts}&display=swap">
<style>{css}</style>
</head>
<body>
{body}
{TOGGLE_JS}
</body>
</html>
"""


def tile(name, color, cls="mono-tile"):
    return f'<span class="{cls}" style="background:{color}">{name[0]}</span>'


# ---------------- A: light and sharp (Vercel / Mintlify) ----------------
A_CSS = """
:root{--bg:#fff;--text:#0a0a0a;--muted:#666;--faint:#999;--line:#ebebeb;--soft:#fafafa}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:400 16px/1.6 Geist,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit}
code,pre,.mono{font-family:"Geist Mono",ui-monospace,monospace}
.wrap{max-width:1180px;margin:0 auto;padding:0 24px}
nav{display:flex;align-items:center;gap:28px;padding:16px 24px;max-width:1180px;margin:0 auto;font-size:.9rem}
.logo{display:flex;align-items:center;gap:8px;font-weight:600;font-size:1rem;letter-spacing:-.02em}
.links{display:flex;gap:22px;color:var(--muted)}
.links a{text-decoration:none}
.right{margin-left:auto;display:flex;gap:8px}
.b{border:1px solid var(--line);border-radius:8px;padding:6px 12px;text-decoration:none;font-weight:500}
.b.dark{background:var(--text);color:#fff;border-color:var(--text)}
.hero{display:grid;grid-template-columns:1.1fr .9fr;gap:56px;align-items:center;padding:96px 24px 80px;max-width:1180px;margin:0 auto}
.pill{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--line);border-radius:6px;padding:4px 10px;font-size:.8rem;color:var(--muted);margin-bottom:28px}
.pill b{font-family:"Geist Mono",monospace;font-weight:500;background:#eefbf2;color:#15803d;padding:1px 6px;border-radius:4px}
h1{font-size:clamp(2.6rem,5.6vw,4.4rem);line-height:1;letter-spacing:-.055em;font-weight:600;margin:0 0 28px}
.toggle{display:inline-flex;gap:2px;font-size:.8rem;margin-bottom:8px}
.toggle button{font:inherit;border:0;background:none;color:var(--faint);padding:4px 10px;border-radius:6px;cursor:pointer}
.toggle button.on{background:var(--soft);color:var(--text);box-shadow:inset 0 0 0 1px var(--line)}
.cmdrow{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.cmd{display:inline-flex;align-items:center;gap:12px;border:1px solid var(--line);border-radius:8px;padding:10px 14px;font:.9rem "Geist Mono",monospace;min-height:44px}
.cmd .d{color:var(--faint)}
.agentnote{max-width:34rem;font-size:.92rem;color:var(--muted);border:1px solid var(--line);border-radius:8px;padding:10px 14px;margin:0}
.agentnote code{color:var(--text)}
.sub{color:var(--muted);font-size:1.05rem;max-width:32rem;margin:24px 0 0}
.viz{position:relative}
.card{border:1px solid var(--line);border-radius:12px;background:#fff;box-shadow:0 1px 1px rgba(0,0,0,.02),0 8px 24px rgba(0,0,0,.05)}
.chat{padding:16px 18px;font-size:.92rem}
.who{font:500 .7rem "Geist Mono",monospace;color:var(--faint);text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px}
.msg{margin:0 0 14px}
.line{height:28px;margin-left:28px;border-left:1px dashed #d4d4d4}
.env{padding:12px 16px;font:.86rem "Geist Mono",monospace}
.env .f{color:var(--faint);margin-right:8px}
.dots{color:#c4c4c4}
.ok{color:#15803d}
.badge{position:absolute;right:-10px;top:-12px;background:#0a0a0a;color:#fff;font:500 .72rem "Geist Mono",monospace;padding:4px 8px;border-radius:6px}
.sec{border-top:1px solid var(--line);padding:72px 0}
.sec h2{font-size:2rem;letter-spacing:-.04em;font-weight:600;margin:0 0 8px}
.sec p.lead{color:var(--muted);margin:0 0 28px}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
.tab{font:500 .85rem Geist,sans-serif;border:1px solid var(--line);background:#fff;border-radius:999px;padding:6px 12px 6px 8px;cursor:pointer;display:flex;gap:8px;align-items:center}
.tab.on{background:var(--text);color:#fff;border-color:var(--text)}
.mono-tile{width:18px;height:18px;border-radius:5px;display:inline-grid;place-items:center;font-size:.65rem;color:#fff;font-weight:600}
.code{border:1px solid var(--line);border-radius:12px;overflow:hidden}
.code .bar{padding:10px 16px;border-bottom:1px solid var(--line);font:.78rem "Geist Mono",monospace;color:var(--faint);background:var(--soft)}
.code pre{margin:0;padding:20px;font-size:.9rem;line-height:1.8}
.dim{color:#999}
.grid{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.g{padding:20px;border-right:1px solid var(--line);border-bottom:1px solid var(--line)}
.g:nth-child(4n){border-right:0}
.g b{display:block;margin:10px 0 4px;font-weight:500}
.g .mono{font-size:.8rem;color:var(--muted)}
.tag{font:.7rem "Geist Mono",monospace;color:var(--faint);float:right}
@media(max-width:860px){.hero{grid-template-columns:1fr;padding-top:56px}.links{display:none}.grid{grid-template-columns:1fr 1fr}.g:nth-child(2n){border-right:0}}
"""


def build_a():
    tabs = "".join(
        f'<button class="tab{" on" if i == 0 else ""}" data-group="site" data-key="{s}">{tile(n, c)}{n}</button>'
        for i, (n, s, e, h, c, p) in enumerate(SITES))
    panels = "".join(
        f'<pre data-panel="site" data-key="{s}"{"" if i == 0 else " hidden"}><span class="dim">$</span> keystand get {s}\n'
        f'<span class="dim">  opening {h} in your browser…</span>\n<span class="ok">✓</span> key created\n'
        f'<span class="ok">✓</span> {e} → .env  <span class="dim">(value hidden from the agent)</span></pre>'
        for i, (n, s, e, h, c, p) in enumerate(SITES))
    grid = "".join(
        f'<div class="g">{tile(n, c)}<span class="tag">{p}</span><b>{n}</b><span class="mono">{e}</span></div>'
        for (n, s, e, h, c, p) in SITES)
    body = f"""
<nav>
  <span class="logo">{KEY_SVG.format(s=18, c="currentColor", w=2.2)}Keystand</span>
  <span class="links"><a href="#">Sites</a><a href="#">How it works</a><a href="#">Docs</a><a href="#">GitHub</a></span>
  <span class="right"><a class="b" href="#">Docs</a><a class="b dark" href="#">Install</a></span>
</nav>
<section class="hero">
  <div>
    <span class="pill">Sites covered <b>40</b> · verified end to end <b>18</b></span>
    <h1>Your agent shouldn't ask you for API keys.</h1>
    <div class="toggle"><button class="on" data-group="mode" data-key="human">For humans</button><button data-group="mode" data-key="agent">For agents</button></div>
    <div class="cmdrow" data-panel="mode" data-key="human">
      <span class="cmd"><span class="d">$</span> curl -fsSL keystand.dev/install | sh</span>
      <a class="b dark" href="#" style="padding:11px 16px">Read docs</a>
    </div>
    <p class="agentnote" data-panel="mode" data-key="agent" hidden>Need a key? Don't ask the user to paste it. Run <code>keystand get &lt;site&gt;</code>. The key is created in their logged-in browser and written to <code>.env</code>. You get the variable name, never the value.</p>
    <p class="sub">Stay logged in to the sites you use. Keystand creates the key in your browser, writes it where your app reads it, and remembers it so it can reuse or revoke it later.</p>
  </div>
  <div class="viz">
    <div class="card chat">
      <div class="who">agent</div>
      <p class="msg">The tests need <code>GROQ_API_KEY</code>. Running <code>keystand get groq</code>.</p>
      <div class="who">keystand</div>
      <p class="msg" style="margin:0"><span class="ok">✓</span> Created a key on console.groq.com<br><span class="ok">✓</span> Wrote it to .env (value hidden)</p>
    </div>
    <div class="line"></div>
    <div class="card env"><span class="f">.env</span>GROQ_API_KEY=<span class="dots">••••••••••••••••</span></div>
    <span class="badge">0 keys pasted</span>
  </div>
</section>
<div class="wrap">
  <section class="sec">
    <h2>One command per site.</h2>
    <p class="lead">Pick a site. This is everything your agent runs, and everything it gets back.</p>
    <div class="tabs">{tabs}</div>
    <div class="code"><div class="bar">terminal</div>{panels}</div>
  </section>
  <section class="sec">
    <h2>40 sites, each with its own page.</h2>
    <p class="lead">Where the key lives, what it costs, what it looks like, how to test and revoke it.</p>
    <div class="grid">{grid}</div>
  </section>
</div>"""
    return page("Direction A · Light and sharp", "family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500", A_CSS, body)


# ---------------- B: dark and polished (Resend) ----------------
B_CSS = """
*{box-sizing:border-box}
body{margin:0;background:#000;color:#ededed;font:400 15px/1.6 "Inter Tight",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
code,pre{font-family:"Geist Mono",monospace}
nav{display:flex;align-items:center;gap:28px;max-width:1120px;margin:0 auto;padding:18px 24px;font-size:.88rem;color:#a1a1a1}
.logo{color:#fff;font-weight:600;font-size:1rem}
.right{margin-left:auto;display:flex;gap:16px;align-items:center}
.btn{background:#ffffff14;border:1px solid #ffffff1f;color:#fff;padding:7px 14px;border-radius:9px;font-weight:500}
.btn.w{background:#fff;color:#000}
.hero{text-align:center;padding:96px 24px 88px;background:radial-gradient(600px 300px at 50% 0%,#1d1d22,transparent 70%)}
.icon{width:88px;height:88px;margin:0 auto 36px;border-radius:24px;display:grid;place-items:center;background:linear-gradient(160deg,#2a2a30,#0c0c0e 70%);border:1px solid #ffffff1a;box-shadow:inset 0 1px 0 #ffffff26,0 20px 50px #000,0 10px 40px #f5b84f22}
h1{font:400 clamp(3rem,7vw,5.2rem)/1 "Instrument Serif",serif;letter-spacing:-.02em;margin:0 0 22px;color:#fff}
h1 em{color:#f5c56b}
.sub{max-width:34rem;margin:0 auto 34px;color:#a1a1a1;font-size:1.05rem}
.ctas{display:flex;gap:16px;justify-content:center;align-items:center}
.ghost{color:#a1a1a1}
.sec{max-width:880px;margin:0 auto;padding:72px 24px;text-align:center}
h2{font:400 2.8rem/1.05 "Instrument Serif",serif;margin:0 0 12px;color:#fff}
h2 em{background:linear-gradient(90deg,#f5c56b,#f08a5d);-webkit-background-clip:text;background-clip:text;color:transparent}
.lead{color:#a1a1a1;margin:0 auto 34px}
.icons{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-bottom:18px}
.ic{display:flex;flex-direction:column;align-items:center;gap:6px;font:400 .75rem "Inter Tight",sans-serif;color:#7a7a7a;cursor:pointer;background:none;border:0}
.ic span{width:46px;height:46px;border-radius:12px;display:grid;place-items:center;border:1px solid #ffffff17;background:#0d0d0f;color:#fff;font-weight:600;font-size:.95rem}
.ic.on{color:#fff}.ic.on span{border-color:#ffffff59;box-shadow:0 0 0 3px #ffffff0f}
.panel{text-align:left;border:1px solid #ffffff17;border-radius:14px;background:#0a0a0b;overflow:hidden}
.ptabs{display:flex;gap:4px;padding:10px;border-bottom:1px solid #ffffff12}
.ptabs span{font:.78rem "Geist Mono",monospace;padding:4px 10px;border-radius:6px;color:#7a7a7a}
.ptabs span.on{background:#ffffff12;color:#fff}
.panel pre{margin:0;padding:22px 24px;font-size:.88rem;line-height:1.9;color:#d4d4d4}
.ln{color:#3f3f46;margin-right:18px}
.dim{color:#7a7a7a}.ok{color:#4ade80}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:16px;max-width:1040px;margin:0 auto;padding:0 24px 96px}
.c{border:1px solid #ffffff14;border-radius:16px;background:linear-gradient(180deg,#0e0e10,#070708);padding:22px;min-height:300px;display:flex;flex-direction:column}
.c h3{font-size:1rem;font-weight:500;margin:auto 0 6px;color:#fff}
.c p{color:#8a8a8a;font-size:.9rem;margin:0}
.row{display:flex;gap:12px;align-items:center;font:.8rem "Geist Mono",monospace;color:#a1a1a1;padding:9px 0;border-bottom:1px solid #ffffff0d}
.chip{margin-left:auto;font:.7rem "Geist Mono",monospace;padding:2px 7px;border-radius:5px}
.g{background:#0f2a1a;color:#4ade80}.y{background:#2a210f;color:#f5c56b}.r{background:#2a0f12;color:#f87171}
@media(max-width:760px){.cards{grid-template-columns:1fr}}
.hlswitch{position:fixed;right:16px;bottom:16px;z-index:9;background:#18181b;border:1px solid #ffffff26;border-radius:10px;padding:6px 8px;font-size:.78rem;color:#a1a1a1;display:flex;gap:4px;align-items:center}
.hlswitch button{font:inherit;width:26px;height:26px;border-radius:6px;border:1px solid #ffffff1f;background:none;color:#ededed;cursor:pointer}
.hlswitch button.on{background:#fff;color:#000}
h1{max-width:20ch;margin-left:auto;margin-right:auto;text-wrap:balance}
"""


B_HL = [
    "The only thing holding<br>your AI back is <em>an API key</em>",
    "What holds your AI back?<br><em>Getting API keys.</em>",
    "Your AI can build anything.<br><em>Except get its own API keys.</em>",
    "Your agent is ready.<br><em>The API key isn't.</em>",
]


def build_b():
    B_HEADLINES = "\n".join(
        f'  <h1 data-panel="hl" data-key="{i}"{"" if i == 0 else " hidden"}>{h}</h1>' for i, h in enumerate(B_HL))
    switch = "".join(
        f'<button class="{"on" if i == 0 else ""}" data-group="hl" data-key="{i}">{i + 1}</button>' for i in range(len(B_HL)))
    icons = "".join(
        f'<button class="ic{" on" if i == 0 else ""}" data-group="site" data-key="{s}"><span>{n[0]}</span>{n}</button>'
        for i, (n, s, e, h, c, p) in enumerate(SITES))
    panels = "".join(
        f'<pre data-panel="site" data-key="{s}"{"" if i == 0 else " hidden"}>'
        f'<span class="ln">1</span><span class="dim">$</span> keystand get {s}\n'
        f'<span class="ln">2</span><span class="dim">  opening {h} in your browser…</span>\n'
        f'<span class="ln">3</span><span class="ok">✓</span> key created\n'
        f'<span class="ln">4</span><span class="ok">✓</span> {e} → .env  <span class="dim">(value hidden)</span></pre>'
        for i, (n, s, e, h, c, p) in enumerate(SITES))
    body = f"""
<div class="hlswitch">Headline {switch}</div>
<nav><span class="logo">Keystand</span><span>Sites</span><span>Docs</span><span>Pricing</span><span class="right"><span>GitHub</span><a class="btn" href="#">Install</a></span></nav>
<section class="hero">
  <div class="icon">{KEY_SVG.format(s=38, c="#f5c56b", w=1.8)}</div>
{B_HEADLINES}
  <p class="sub">Keystand gets the key from your logged-in browser with one command and writes it to .env. No dashboards, no copy-paste, and your agent never sees the value.</p>
  <div class="ctas"><a class="btn w" href="#">Install Keystand</a><a class="ghost" href="#">Browse 40 sites →</a></div>
</section>
<section class="sec">
  <h2>Get a key <em>this morning</em></h2>
  <p class="lead">One command per site. Pick one.</p>
  <div class="icons">{icons}</div>
  <div class="panel"><div class="ptabs"><span class="on">terminal</span><span>.env</span><span>keystand list</span></div>{panels}</div>
</section>
<div class="cards">
  <div class="c">
    <div class="row"><span>k_7f3a</span><span>openai</span><span class="chip g">active</span></div>
    <div class="row"><span>k_21c9</span><span>groq</span><span class="chip g">active</span></div>
    <div class="row"><span>k_b04e</span><span>deepseek</span><span class="chip y">expires in 4 days</span></div>
    <div class="row"><span>k_9d12</span><span>resend</span><span class="chip r">revoked</span></div>
    <h3>Remembers every key</h3><p>Which site, which account, which row on the keys page. It reuses a working key instead of making another.</p>
  </div>
  <div class="c">
<pre style="margin:0;font-size:.8rem;line-height:1.9;color:#a1a1a1">$ keystand revoke k_9d12 --yes
<span class="ok">✓</span> matched the row on resend.com
<span class="ok">✓</span> revoked on the site
<span class="ok">✓</span> removed from .env and the Keychain</pre>
    <h3>Revokes on the site itself</h3><p>Only keys it made, only after it has matched the exact row. Then it cleans up every copy.</p>
  </div>
</div>"""
    return page("Direction B · Dark and polished",
                "family=Instrument+Serif:ital@0;1&family=Inter+Tight:wght@400;500;600&family=Geist+Mono:wght@400;500", B_CSS, body)


# ---------------- C: warm and editorial (Autosend) ----------------
C_CSS = """
:root{--bg:#f6f4ef;--paper:#fffdf8;--text:#1b1a17;--muted:#6f6a60;--line:#e4dfd4;--accent:#5b4ce0}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:400 15px/1.65 Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
code,pre{font-family:"IBM Plex Mono",monospace}
.frame{max-width:1180px;margin:0 auto;border-left:1px solid var(--line);border-right:1px solid var(--line)}
nav{display:flex;align-items:center;gap:26px;padding:16px 28px;border-bottom:1px solid var(--line);font:500 .76rem "IBM Plex Mono",monospace;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.logo{font:500 1.2rem Newsreader,serif;letter-spacing:0;text-transform:none;color:var(--text)}
.mid{display:flex;gap:26px;margin:0 auto}
.btn{border:1px solid var(--line);padding:5px 12px;border-radius:6px;color:var(--text);background:var(--paper)}
.btn.p{background:var(--accent);border-color:var(--accent);color:#fff}
.hero{display:grid;grid-template-columns:.9fr 1.1fr;gap:44px;align-items:center;padding:80px 28px}
h1{font:400 clamp(2.6rem,5vw,3.9rem)/1.05 Newsreader,serif;letter-spacing:-.02em;margin:0 0 20px}
h1 em{font-style:italic}
.sub{color:var(--muted);font-size:1.02rem;max-width:30rem;margin:0 0 26px}
.ctas{display:flex;gap:10px}
.ctas .btn{padding:9px 16px;font:500 .8rem "IBM Plex Mono",monospace;text-transform:uppercase;letter-spacing:.05em}
.panel{background:var(--paper);border:1px solid var(--line);border-radius:12px;box-shadow:0 18px 40px rgba(60,50,30,.08);overflow:hidden}
.tabs{display:flex;border-bottom:1px solid var(--line);overflow-x:auto}
.tab{font:500 .8rem "IBM Plex Mono",monospace;padding:10px 14px;border:0;border-right:1px solid var(--line);background:none;color:var(--muted);cursor:pointer;white-space:nowrap}
.tab.on{color:var(--text);box-shadow:inset 0 -2px 0 var(--accent)}
.panel pre{margin:0;padding:22px;font-size:.86rem;line-height:1.85}
.cm{color:#8a8478}.dots{color:#b8b0a0}
.stats{display:grid;grid-template-columns:260px 1fr;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.stat{padding:22px 28px;border-right:1px solid var(--line)}
.stat b{display:block;font:400 2.4rem/1.1 Newsreader,serif}
.stat span{font-size:.82rem;color:var(--muted)}
.names{display:flex;flex-wrap:wrap;align-items:center;gap:10px 30px;padding:22px 28px;font:500 1.15rem Newsreader,serif;color:#8a8478}
.story{display:grid;grid-template-columns:1fr 1.3fr;gap:56px;padding:80px 28px}
.story h2{font:400 2.4rem/1.1 Newsreader,serif;margin:0}
.story p{font:400 1.14rem/1.75 Newsreader,serif;margin:0 0 16px}
.by{font:500 .76rem "IBM Plex Mono",monospace;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
@media(max-width:860px){.hero,.story{grid-template-columns:1fr}.mid{display:none}.stats{grid-template-columns:1fr}}
"""


def build_c():
    shown = "deepseek"
    tabs = "".join(
        f'<button class="tab{" on" if s == shown else ""}" data-group="site" data-key="{s}">{s}</button>'
        for (n, s, e, h, c, p) in SITES[:6])
    panels = "".join(
        f'<pre data-panel="site" data-key="{s}"{"" if s == shown else " hidden"}><span class="cm"># your agent runs</span>\n'
        f'$ keystand get {s}\n\n<span class="cm"># Keystand opens {h}, makes the key, and writes</span>\n'
        f'{e}=<span class="dots">••••••••••••••••••••</span>\n\n<span class="cm"># the agent sees the name, never the value</span></pre>'
        for (n, s, e, h, c, p) in SITES[:6])
    body = f"""
<div class="frame">
<nav><span class="logo">Keystand</span><span class="mid"><span>Sites</span><span>Docs</span><span>Blog</span></span><a class="btn" href="#">Log in</a><a class="btn p" href="#">Install</a></nav>
<section class="hero">
  <div>
    <h1>API keys for your agent,<br><em>without the dashboard chores.</em></h1>
    <p class="sub">Stay logged in to the sites you use. Keystand creates the key in your browser and writes it to .env. Nothing gets pasted into chat.</p>
    <div class="ctas"><a class="btn p" href="#">Install</a><a class="btn" href="#">Browse sites</a></div>
  </div>
  <div class="panel"><div class="tabs">{tabs}</div>{panels}</div>
</section>
<div class="stats"><div class="stat"><b>40</b><span>sites, each with a page, a recipe and sources</span></div>
<div class="names">OpenAI · Groq · DeepSeek · Anthropic · Stripe · Resend · Cohere · Pinecone · Mistral · Supabase</div></div>
<section class="story">
  <h2>Why DeepSeek</h2>
  <div>
    <p>DeepSeek models are amazing, and the deal around them is simple: pay as you go. No tiers to climb, no daily caps to babysit, no limit nonsense.</p>
    <p>My favourite part, though, is that they have honour. When the API went down for nearly five hours in October, DeepSeek gave every API user back a week of spend, as credit. Nobody had to ask.</p>
    <span class="by">Neel, maker of Keystand</span>
  </div>
</section>
</div>"""
    return page("Direction C · Warm and editorial",
                "family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;1,6..72,400&family=Inter:wght@400;500&family=IBM+Plex+Mono:wght@400;500",
                C_CSS, body)


if __name__ == "__main__":
    for name, fn in (("a", build_a), ("b", build_b), ("c", build_c)):
        (HERE / f"{name}.html").write_text(fn())
    print("wrote a.html b.html c.html")
