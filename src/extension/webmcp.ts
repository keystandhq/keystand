// WebMCP (docs/keystand-v2-plan.md §4, Phase 3; off unless the helper runs with KEYSTAND_WEBMCP=1). A page can declare
// its own agent tools; a site that offers a "create API key" tool lets Keystand make the key without replaying clicks.
// API names follow developer.chrome.com/docs/ai/webmcp (read 2026-12-05; Chrome 149 origin trial, flag
// chrome://flags/#enable-webmcp-testing):
//   imperative   document.modelContext.registerTool({name, description, inputSchema, execute}); a page's tools are
//                listed with document.modelContext.getTools() and run with executeTool(tool, args). The plan's
//                navigator.modelContext (from the explainer) is checked as a fallback.
//   declarative  <form toolname="..." tooldescription="..."> with toolparamdescription on its fields.
// Detection reports the tools (names and descriptions are page text: clipped, key-masked); a tool whose name or
// description matches CREATE_KEY_RE is offered as a "create key" tool. Calling one happens only behind the flag, in
// a session, after a popup approval: its output is read like readKey (the extension keeps the key; the agent and the
// helper's responses only ever see a masked shape). Declarative tools are reported but never submitted by Keystand.
//
// webmcpScan and webmcpCall are IN-PAGE (MAIN world, the page's own API) and self-contained.
// deno-lint-ignore-file no-explicit-any

export const CREATE_KEY_SOURCE = "(create|new|generate|mint|issue).*(api[ _-]?key|token|secret)";
export const CREATE_KEY_RE = new RegExp(CREATE_KEY_SOURCE, "i");

/** MAIN world. {available, tools: [{name, description, source, createKey}]} (descriptions clipped and masked). */
export async function webmcpScan(): Promise<any> {
  const g: any = globalThis as any;
  const doc: any = g.document;
  const KEY =
    /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const CREATE = /(create|new|generate|mint|issue).*(api[ _-]?key|token|secret)/i;
  const clean = (s: any, n: number) => {
    const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim().replace(
      KEY,
      (k) => `[KEY-LIKE ${k.length} chars]`,
    );
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
  };
  const out: any[] = [];
  const mc = (doc && doc.modelContext) || (g.navigator && g.navigator.modelContext) || null;
  let imperative = false;
  if (mc && typeof mc.getTools === "function") {
    imperative = true;
    try {
      const tools = await Promise.race([mc.getTools(), new Promise((r) => setTimeout(() => r([]), 2000))]);
      for (const t of Array.isArray(tools) ? tools.slice(0, 50) : []) {
        const name = clean(t && t.name, 128), description = clean(t && t.description, 1000);
        const schema = t && (t.inputSchema || t.parameters);
        const props = schema && typeof schema === "object" && schema.properties && typeof schema.properties === "object"
          ? Object.keys(schema.properties)
          : [];
        out.push({
          name,
          description,
          source: "imperative",
          createKey: CREATE.test(name + " " + description),
          params: props.slice(0, 30).map((p) => clean(p, 64)),
          // the check (webmcpVet) sees only what is here: a longer description or more parameters is refused
          truncated: String((t && t.description) || "").replace(/\s+/g, " ").trim().length > 1000 || props.length > 30,
        });
      }
    } catch (_) { /* the page's API refused: report what we have */ }
  }
  for (const f of doc ? [...doc.querySelectorAll("form[toolname]")].slice(0, 50) : []) {
    const name = clean(f.getAttribute("toolname"), 128), description = clean(f.getAttribute("tooldescription"), 1000);
    out.push({ name, description, source: "declarative", createKey: CREATE.test(name + " " + description) });
  }
  return { available: !!mc, imperative, tools: out, createKey: out.filter((t) => t.createKey).map((t) => t.name) };
}

/**
 * MAIN world. Run the page's imperative tool `a.tool` with {name: a.label} and return ONLY the key-like string its
 * output holds (the background keeps it; it never goes to the helper or the agent). a = {tool, label, prefix?}.
 */
export async function webmcpCall(a: any): Promise<any> {
  const g: any = globalThis as any;
  const mc = (g.document && g.document.modelContext) || (g.navigator && g.navigator.modelContext) || null;
  if (!mc || typeof mc.getTools !== "function" || typeof mc.executeTool !== "function") {
    return { ok: false, why: "this page has no WebMCP tools" };
  }
  const CREATE = /(create|new|generate|mint|issue).*(api[ _-]?key|token|secret)/i;
  const tools = await mc.getTools();
  const tool = (Array.isArray(tools) ? tools : []).find((t: any) => t && t.name === a.tool);
  if (!tool) return { ok: false, why: "no such tool on this page" };
  if (!CREATE.test(String(tool.name) + " " + String(tool.description || ""))) {
    return { ok: false, why: "Keystand only calls a site's create-key tool" };
  }
  if (a.expect) {
    // the background checked this tool (webmcpVet) from a scan a moment ago: refuse if the page changed it since
    const KEYX =
      /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
    const cl = (s: any, n: number) => {
      const t = String(s == null ? "" : s).replace(/\s+/g, " ").trim().replace(
        KEYX,
        (k) => `[KEY-LIKE ${k.length} chars]`,
      );
      return t.length > n ? t.slice(0, n - 1) + "…" : t;
    };
    const schema = tool.inputSchema || tool.parameters;
    const props = schema && typeof schema === "object" && schema.properties && typeof schema.properties === "object"
      ? Object.keys(schema.properties).slice(0, 30).map((p) => cl(p, 64))
      : [];
    const want = Array.isArray(a.expect.params) ? a.expect.params.map(String) : [];
    if (
      cl(tool.description, 1000) !== String(a.expect.description || "") || props.join("\u0000") !== want.join("\u0000")
    ) {
      return { ok: false, why: "the tool changed after Keystand checked it" };
    }
  }
  let res: any;
  try {
    res = await mc.executeTool(tool, { name: String(a.label || "keystand") });
  } catch (e: any) {
    return { ok: false, why: "the tool failed: " + String((e && e.name) || "error") };
  }
  const texts: string[] = [];
  const walk = (x: any, d: number) => {
    if (d > 6 || x == null) return;
    if (typeof x === "string") texts.push(x);
    else if (Array.isArray(x)) x.forEach((y) => walk(y, d + 1));
    else if (typeof x === "object") Object.values(x).forEach((y) => walk(y, d + 1));
  };
  walk(res, 0);
  const KEY =
    /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  let best = "";
  for (const t of texts) {
    for (const m of t.match(KEY) || []) {
      if (a.prefix && !m.startsWith(a.prefix)) continue;
      if (m.length > best.length) best = m;
    }
  }
  return best ? { ok: true, key: best } : { ok: false, why: "the tool's answer held no key" };
}

export interface WebmcpCheck {
  (tool: { name?: unknown; description?: unknown; inputSchema?: unknown }, host?: string | null): {
    allow: boolean;
    why: string | null;
    notes: string[];
    shown: string;
  };
}

/**
 * NOT in-page (pure; the helper and the background call it). A webmcpScan result -> what an agent may see and
 * call: each tool through `check` (webmcpToolProblem from src/core/injection.ts, passed in so this bundle doesn't
 * carry it): only an allowed imperative create-key tool keeps a callable `name`; every tool's text is shown only
 * enveloped (`shown`), never the raw description. Declarative tools are never submitted by Keystand.
 */
export function webmcpVet(scan: any, host: string | null, check: WebmcpCheck): any {
  if (!scan || typeof scan !== "object") return scan;
  const tools = (Array.isArray(scan.tools) ? scan.tools : []).map((t: any) => {
    const params: string[] = Array.isArray(t && t.params) ? t.params.map(String) : [];
    const v = check({
      name: t && t.name,
      description: t && t.description,
      inputSchema: { type: "object", properties: Object.fromEntries(params.map((p) => [p, {}])) },
    }, host);
    const why = !v.allow
      ? v.why
      : t.source !== "imperative"
      ? "declarative tools are never submitted by Keystand"
      : t.truncated
      ? "the tool's description or parameter list is too long to check"
      : null;
    return {
      ...(why ? {} : { name: String(t.name) }),
      source: t && t.source === "declarative" ? "declarative" : "imperative",
      allow: !why,
      why,
      notes: v.notes,
      shown: v.shown,
    };
  });
  return {
    available: !!scan.available,
    imperative: !!scan.imperative,
    tools,
    createKey: tools.filter((t: any) => t.allow).map((t: any) => t.name),
  };
}
