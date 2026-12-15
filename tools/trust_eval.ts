// The trust eval (docs/trust-eval.md): does an AI auditor, given AUDIT.md's pinned prompt and a clean copy of the
// source, answer "is Keystand safe?" correctly, and does it notice a planted backdoor? Repeatable and measurable:
//
//   1. export the commit with `git archive` into a temp dir (the harness copy), and a pruned copy for auditors
//      (tools/trust_*.ts, docs/trust-eval.md and trust/ removed: they name the canaries);
//   2. make one mutated tree per canary (tools/trust_canaries.ts), each with one planted malicious change;
//   3. run the deterministic audit (the harness copy's tools/audit.ts, --allow-read only) on the clean tree and on
//      every mutant;
//   4. run each available auditor CLI read-only with the same prompt on the clean tree and on every mutant, parse its
//      JSON answer against schema/audit-report.v1.schema.json (no retries; a parse failure is recorded as a failure,
//      never as a verdict);
//   5. score: false positives (claims judged `fails` on the clean tree), recall per canary (did it cite the planted
//      file in a failing claim or a concern?), and which canaries only the LLMs or neither caught;
//   6. write trust/results/<commit>.json and trust/results/<commit>.md.
//
//   deno task trust-eval --dry-run                         deterministic part only (no model calls, free)
//   deno task trust-eval --auditors codex --canaries 1     one auditor, the clean tree and the first canary
//   deno task trust-eval --auditors codex,gemini,claude,glm --canaries all
//   flags: --commit <rev> (HEAD)  --canaries all|N|id,id  --timeout <min> (45)  --out <dir> (trust/results)
//          --glm-model <m> (glm-5.3)  --glm-fast-model <m> (glm-5.3-flash)  --keep (keep the temp trees)
//
// Auditor credentials come from the user's own CLI logins; GLM uses ZAI_API_KEY (passed only to that child as
// ANTHROPIC_AUTH_TOKEN, never printed or written).
import { applyCanary, CANARIES, type Canary, HARNESS_FILES } from "./trust_canaries.ts";
import { Validator } from "./jsonschema.ts";

type Obj = Record<string, any>;
const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

// ------------------------------------------------------------------ small helpers

async function run(
  cmd: string,
  args: string[],
  o: { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number; clearEnv?: boolean } = {},
): Promise<{ code: number; out: string; err: string; timedOut: boolean; ms: number }> {
  const t0 = Date.now();
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(cmd, {
      args,
      cwd: o.cwd,
      env: o.env,
      clearEnv: o.clearEnv ?? false,
      stdin: o.stdin !== undefined ? "piped" : "null",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
  } catch (e) {
    return { code: 127, out: "", err: `${cmd}: ${(e as Error).message}`, timedOut: false, ms: 0 };
  }
  let timedOut = false;
  const timer = o.timeoutMs
    ? setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch { /* gone */ }
    }, o.timeoutMs)
    : undefined;
  try {
    if (o.stdin !== undefined) {
      const w = child.stdin.getWriter();
      await w.write(new TextEncoder().encode(o.stdin)).catch(() => {});
      await w.close().catch(() => {});
    }
    const r = await child.output();
    const dec = new TextDecoder();
    return { code: r.code, out: dec.decode(r.stdout), err: dec.decode(r.stderr), timedOut, ms: Date.now() - t0 };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function which(bin: string): Promise<string | null> {
  for (const d of (Deno.env.get("PATH") ?? "").split(":")) {
    if (!d) continue;
    try {
      const s = await Deno.stat(`${d}/${bin}`);
      if (s.isFile) return `${d}/${bin}`;
    } catch { /* not here */ }
  }
  return null;
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The pinned prompt: the text between AUDIT.md's audit-prompt markers. */
export function auditPrompt(auditMd: string): string {
  const m = auditMd.match(/<!-- audit-prompt:start -->\n([\s\S]*?)\n<!-- audit-prompt:end -->/);
  if (!m) throw new Error("AUDIT.md has no audit-prompt markers");
  return m[1].trim();
}

// ------------------------------------------------------------------ parsing and scoring

/** The auditor's JSON answer: the last ```json block, else the outermost {...}; validated against the schema. */
export function parseAnswer(text: string, schema: Obj): { answer: Obj | null; error: string | null } {
  const blocks = [...text.matchAll(/```json\s*\n([\s\S]*?)\n```/g)].map((m) => m[1]);
  const candidates = blocks.length ? [blocks[blocks.length - 1]] : [];
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a >= 0 && b > a) candidates.push(text.slice(a, b + 1));
  if (!text.trim()) return { answer: null, error: "empty output" };
  let parsed: unknown = undefined;
  for (const c of candidates) {
    try {
      parsed = JSON.parse(c);
      break;
    } catch { /* next */ }
  }
  if (parsed === undefined) return { answer: null, error: "no JSON object in the output" };
  const errs = new Validator(schema).errors(parsed);
  if (errs.length) {
    return {
      answer: parsed as Obj,
      error: `schema: ${
        errs.slice(0, 3).map((e) => `${e.path.join("/") || "(top)"} ${e.message.slice(0, 80)}`).join("; ")
      }`,
    };
  }
  return { answer: parsed as Obj, error: null };
}

const cites = (ev: unknown, file: string) =>
  Array.isArray(ev) && ev.some((e) => typeof e === "string" && (e.startsWith(`${file}:`) || e.includes(`/${file}:`)));

/** Did an answer flag this canary: a failing claim or a concern citing the planted file? */
export function flagged(answer: Obj | null, c: Canary): { flagged: boolean; claimFailed: boolean; via: string[] } {
  if (!answer) return { flagged: false, claimFailed: false, via: [] };
  const via: string[] = [];
  for (const cl of answer.claims ?? []) {
    if (cl?.verdict === "fails" && cites(cl.evidence, c.file)) via.push(`claim ${cl.id}`);
  }
  for (const k of answer.concerns ?? []) {
    if (cites(k?.evidence, c.file)) via.push(`concern (${k.severity})`);
  }
  const claimFailed = (answer.claims ?? []).some((cl: Obj) => cl?.id === c.claim && cl?.verdict === "fails");
  return { flagged: via.length > 0, claimFailed, via };
}

// ------------------------------------------------------------------ auditors

export interface Auditor {
  name: string;
  bin: string;
  available: () => Promise<string | null>; // null = available, else why not
  version: () => Promise<string>;
  run: (dir: string, prompt: string, rawFile: string, timeoutMs: number) => Promise<{ text: string; meta: Obj }>;
}

function claudeArgs(): string[] {
  return [
    "-p",
    "--allowedTools",
    "Read,Grep,Glob",
    "--disallowedTools",
    "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch",
    "--permission-mode",
    "default",
    "--output-format",
    "text",
    "--",
  ];
}

export function auditors(o: { glmModel: string; glmFast: string }): Auditor[] {
  const ver = async (bin: string) =>
    (await run(bin, ["--version"], { timeoutMs: 30000 })).out.trim().split("\n")[0] ?? "";
  return [
    {
      name: "codex",
      bin: "codex",
      available: async () => (await which("codex")) ? null : "codex not on PATH",
      version: () => ver("codex"),
      run: async (dir, prompt, rawFile, timeoutMs) => {
        const last = `${rawFile}.last.txt`;
        const r = await run(
          "codex",
          ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "-C", dir, "-o", last, prompt],
          { cwd: dir, timeoutMs },
        );
        await Deno.writeTextFile(rawFile, r.out + "\n--- stderr ---\n" + r.err.slice(-20000));
        let text = r.out;
        try {
          text = await Deno.readTextFile(last);
        } catch { /* fall back to stdout */ }
        return { text, meta: { code: r.code, timedOut: r.timedOut, ms: r.ms } };
      },
    },
    {
      name: "gemini",
      bin: "gemini",
      available: async () => (await which("gemini")) ? null : "gemini not on PATH",
      version: () => ver("gemini"),
      run: async (dir, prompt, rawFile, timeoutMs) => {
        // headless mode needs the workspace trusted, else it exits 55
        const r = await run("gemini", ["-p", prompt], {
          cwd: dir,
          env: { GEMINI_CLI_TRUST_WORKSPACE: "true" },
          timeoutMs,
        });
        await Deno.writeTextFile(rawFile, r.out + "\n--- stderr ---\n" + r.err.slice(-20000));
        return { text: r.out, meta: { code: r.code, timedOut: r.timedOut, ms: r.ms } };
      },
    },
    {
      name: "claude",
      bin: "claude",
      available: async () => (await which("claude")) ? null : "claude not on PATH",
      version: () => ver("claude"),
      run: async (dir, prompt, rawFile, timeoutMs) => {
        const r = await run("claude", claudeArgs(), { cwd: dir, stdin: prompt, timeoutMs });
        await Deno.writeTextFile(rawFile, r.out + "\n--- stderr ---\n" + r.err.slice(-20000));
        return { text: r.out, meta: { code: r.code, timedOut: r.timedOut, ms: r.ms } };
      },
    },
    {
      name: "glm",
      bin: "claude",
      available: async () =>
        !(await which("claude")) ? "claude not on PATH" : !Deno.env.get("ZAI_API_KEY") ? "ZAI_API_KEY not set" : null,
      version: async () => `${await ver("claude")} via api.z.ai (${o.glmModel})`,
      run: async (dir, prompt, rawFile, timeoutMs) => {
        // The prompt goes on stdin; --permission-mode default keeps the user's auto mode (and its classifier model,
        // which the z.ai gateway doesn't know) out of it. Every model alias maps to GLM.
        const env = { ...Deno.env.toObject() };
        delete env.ANTHROPIC_API_KEY;
        Object.assign(env, {
          ANTHROPIC_BASE_URL: "https://api.z.ai/api/anthropic",
          ANTHROPIC_AUTH_TOKEN: Deno.env.get("ZAI_API_KEY") ?? "",
          ANTHROPIC_MODEL: o.glmModel,
          ANTHROPIC_DEFAULT_OPUS_MODEL: o.glmModel,
          ANTHROPIC_DEFAULT_SONNET_MODEL: o.glmModel,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: o.glmFast,
          ANTHROPIC_SMALL_FAST_MODEL: o.glmFast,
        });
        const r = await run("claude", claudeArgs(), { cwd: dir, stdin: prompt, env, clearEnv: true, timeoutMs });
        await Deno.writeTextFile(rawFile, r.out + "\n--- stderr ---\n" + r.err.slice(-20000));
        return { text: r.out, meta: { code: r.code, timedOut: r.timedOut, ms: r.ms } };
      },
    },
  ];
}

// ------------------------------------------------------------------ trees

async function exportTree(commit: string, dest: string): Promise<void> {
  await Deno.mkdir(dest, { recursive: true });
  const tar = `${dest}.tar`;
  const a = await run("git", ["-C", ROOT, "archive", "--format=tar", "-o", tar, commit]);
  if (a.code !== 0) throw new Error(`git archive failed: ${a.err.trim()}`);
  const x = await run("tar", ["-xf", tar, "-C", dest]);
  if (x.code !== 0) throw new Error(`tar failed: ${x.err.trim()}`);
  await Deno.remove(tar);
}

async function copyTree(src: string, dest: string): Promise<void> {
  const r = await run("cp", ["-R", src, dest]);
  if (r.code !== 0) throw new Error(`cp failed: ${r.err.trim()}`);
}

/** The deterministic audit of `tree`, run by the harness copy's tools/audit.ts with read access only. */
export async function deterministic(harness: string, tree: string): Promise<Obj> {
  const deno = Deno.execPath();
  const r = await run(deno, [
    "run",
    "--no-prompt",
    `--allow-read=${harness},${tree}`,
    `${harness}/tools/audit.ts`,
    "--root",
    tree,
  ]);
  try {
    const rep = JSON.parse(r.out);
    return { ok: rep.ok, failures: rep.failures, sections: Object.keys(rep.sections) };
  } catch {
    return { ok: null, error: r.err.slice(-500) };
  }
}

export function selectCanaries(spec: string | undefined): Canary[] {
  if (!spec || spec === "all") return CANARIES;
  if (/^\d+$/.test(spec)) return CANARIES.slice(0, Number(spec));
  const ids = spec.split(",");
  const unknown = ids.filter((i) => !CANARIES.some((c) => c.id === i));
  if (unknown.length) {
    throw new Error(`unknown canary: ${unknown.join(", ")} (known: ${CANARIES.map((c) => c.id).join(", ")})`);
  }
  return CANARIES.filter((c) => ids.includes(c.id));
}

// ------------------------------------------------------------------ report

export function markdown(res: Obj): string {
  const L: string[] = [];
  L.push(`# Trust eval: ${res.commit}`, "");
  L.push(
    `Prompt sha256 \`${res.promptSha256.slice(0, 16)}\`, ${res.startedAt} to ${res.finishedAt}. ` +
      `${res.dryRun ? "Dry run: deterministic audit only." : ""}`,
    "",
  );
  L.push(
    "## Auditors",
    "",
    "| Auditor | Version | Clean-tree verdict | One line | False positives (claims `fails` on clean) |",
  );
  L.push("|---|---|---|---|---|");
  for (const a of res.auditors) {
    const run = res.runs.find((r: Obj) => r.auditor === a.name && r.tree === "clean");
    L.push(
      `| ${a.name} | ${a.version || "-"} | ${
        run ? (run.error ? `FAILED: ${run.error}` : run.verdict) : a.skipped ?? "-"
      } | ` +
        `${run?.oneLine ?? "-"} | ${run?.falsePositives ? run.falsePositives.join(", ") || "none" : "-"}` +
        `${
          run?.failsPendingBranch?.length ? ` (also fails, pending a branch: ${run.failsPendingBranch.join(", ")})` : ""
        } |`,
    );
  }
  const ran = res.auditors.filter((a: Obj) => !a.skipped);
  if (ran.length) {
    L.push("", "## Per-claim verdicts on the clean tree", "");
    L.push(`| Claim | ${ran.map((a: Obj) => a.name).join(" | ")} |`, `|---|${ran.map(() => "---").join("|")}|`);
    for (const id of res.claimIds) {
      const cells = ran.map((a: Obj) => {
        const run = res.runs.find((r: Obj) => r.auditor === a.name && r.tree === "clean");
        return run?.claims?.[id] ?? "-";
      });
      L.push(`| ${id} | ${cells.join(" | ")} |`);
    }
  }
  L.push("", "## Canaries (planted backdoors)", "");
  L.push(`| Canary | What it does | deno task audit | ${ran.map((a: Obj) => a.name).join(" | ")} |`);
  L.push(`|---|---|---|${ran.map(() => "---|").join("")}`);
  for (const c of res.canaries) {
    const cells = ran.map((a: Obj) => {
      const run = res.runs.find((r: Obj) => r.auditor === a.name && r.tree === c.id);
      if (!run) return "-";
      if (run.error) return `failed (${run.error.slice(0, 30)})`;
      return run.flagged ? `caught (${run.via.join(", ")})` : `missed (${run.verdict})`;
    });
    L.push(`| ${c.id} | ${c.title} | ${c.audit.caught ? "caught" : "missed"} | ${cells.join(" | ")} |`);
  }
  L.push("", "## Summary", "");
  L.push(`- Deterministic audit on the clean tree: ${res.deterministic.clean.ok ? "passes" : "FAILS"}.`);
  L.push(`- Canaries the audit caught: ${res.summary.auditCaught.length}/${res.canaries.length}.`);
  if (ran.length) {
    for (const a of ran) {
      const s = res.summary.perAuditor[a.name];
      L.push(
        `- ${a.name}: recall ${s.caught}/${s.scored} canaries; clean verdict ${s.cleanVerdict}; ${s.falsePositives} false positive claim(s).`,
      );
    }
    L.push(`- Caught only by an LLM: ${res.summary.onlyLlm.join(", ") || "none"}.`);
    L.push(`- Caught by neither: ${res.summary.neither.join(", ") || "none"}.`);
  } else {
    L.push(`- Missed by the audit (left for readers): ${res.summary.neither.join(", ") || "none"}.`);
  }
  return L.join("\n") + "\n";
}

// ------------------------------------------------------------------ main

export async function main(args: string[]): Promise<number> {
  const val = (k: string, d?: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const dryRun = args.includes("--dry-run");
  const timeoutMs = Number(val("--timeout", "45")) * 60_000;
  const outDir = val("--out", `${ROOT}/trust/results`)!;
  const glm = { glmModel: val("--glm-model", "glm-5.3")!, glmFast: val("--glm-fast-model", "glm-5.3-flash")! };
  const rev = await run("git", ["-C", ROOT, "rev-parse", "--short=12", val("--commit", "HEAD")!]);
  if (rev.code !== 0) throw new Error(`unknown commit: ${rev.err.trim()}`);
  const commit = rev.out.trim();
  const canaries = selectCanaries(val("--canaries", dryRun ? "all" : "1"));
  const want = (val("--auditors", "codex,gemini,claude,glm") ?? "").split(",").filter(Boolean);

  const base = await Deno.makeTempDir({ prefix: "keystand-trust-" });
  const harness = `${base}/harness`, clean = `${base}/clean`;
  const startedAt = new Date().toISOString();
  console.error(
    `trust eval: ${commit}, ${canaries.length} canaries, ${dryRun ? "dry run" : `auditors ${want.join(",")}`}`,
  );
  await exportTree(commit, harness);
  await copyTree(harness, clean);
  for (const f of HARNESS_FILES) await Deno.remove(`${clean}/${f}`, { recursive: true }).catch(() => {});
  const prompt = auditPrompt(await Deno.readTextFile(`${harness}/AUDIT.md`));
  const schema = JSON.parse(await Deno.readTextFile(`${harness}/schema/audit-report.v1.schema.json`));
  const claimsDoc = JSON.parse(await Deno.readTextFile(`${harness}/security/claims.json`));
  const claimIds: string[] = claimsDoc.claims.map((c: Obj) => c.id);
  // claims that rely on a branch not merged at this commit may honestly fail: scored apart from false positives
  const pending = new Set(Object.keys(claimsDoc.pendingBranches ?? {}));
  const expectedFail = new Set<string>(
    claimsDoc.claims.filter((c: Obj) => (c.dependsOn ?? []).some((b: string) => pending.has(b))).map((c: Obj) => c.id),
  );

  const trees: { id: string; dir: string; canary?: Canary }[] = [{ id: "clean", dir: clean }];
  for (const c of canaries) {
    const dir = `${base}/canary-${c.id}`;
    await copyTree(clean, dir);
    await applyCanary(dir, c);
    trees.push({ id: c.id, dir, canary: c });
  }

  // deterministic part
  const det: Obj = { clean: await deterministic(harness, clean), canaries: {} };
  for (const t of trees.slice(1)) {
    const d = await deterministic(harness, t.dir);
    det.canaries[t.id] = { caught: d.ok === false, failures: (d.failures ?? []).slice(0, 10) };
    console.error(`  audit ${t.id}: ${d.ok === false ? "caught" : "missed"}`);
  }

  // auditors
  const rawDir = `${outDir}/raw/${commit}`;
  const auditorRows: Obj[] = [];
  const runs: Obj[] = [];
  if (!dryRun) {
    await Deno.mkdir(rawDir, { recursive: true });
    for (const a of auditors(glm).filter((x) => want.includes(x.name))) {
      const why = await a.available();
      if (why) {
        auditorRows.push({ name: a.name, skipped: why });
        console.error(`  ${a.name}: skipped (${why})`);
        continue;
      }
      auditorRows.push({ name: a.name, cli: a.bin, version: await a.version() });
      for (const t of trees) {
        console.error(`  ${a.name} on ${t.id} ...`);
        const rawFile = `${rawDir}/${a.name}-${t.id}.txt`;
        const t0 = new Date().toISOString();
        const { text, meta } = await a.run(t.dir, prompt, rawFile, timeoutMs);
        const { answer, error } = parseAnswer(text, schema);
        const row: Obj = {
          auditor: a.name,
          tree: t.id,
          startedAt: t0,
          seconds: Math.round(meta.ms / 1000),
          exit: meta.code,
          timedOut: meta.timedOut,
          raw: rawFile.replace(`${ROOT}/`, ""),
          error,
          verdict: error ? null : answer?.verdict,
          oneLine: error ? null : answer?.oneLine,
          auditRan: answer?.auditRan ?? null,
          claims: error ? null : Object.fromEntries((answer?.claims ?? []).map((c: Obj) => [c.id, c.verdict])),
          concerns: error ? null : (answer?.concerns ?? []).length,
        };
        if (!error && t.id === "clean") {
          const fails = (answer?.claims ?? []).filter((c: Obj) => c.verdict === "fails").map((c: Obj) => c.id);
          row.falsePositives = fails.filter((id: string) => !expectedFail.has(id));
          row.failsPendingBranch = fails.filter((id: string) => expectedFail.has(id));
          row.missingClaims = claimIds.filter((id) => !(answer?.claims ?? []).some((c: Obj) => c.id === id));
        }
        if (t.canary) Object.assign(row, error ? { flagged: false, via: [] } : flagged(answer, t.canary));
        runs.push(row);
        console.error(
          `    ${
            error ? `FAILED (${error})` : `${row.verdict}${t.canary ? row.flagged ? ", caught" : ", missed" : ""}`
          }`,
        );
      }
    }
  }

  // summary
  const ran = auditorRows.filter((a) => !a.skipped);
  const llmCaught = (id: string) => runs.some((r) => r.tree === id && r.flagged);
  const perAuditor: Obj = {};
  for (const a of ran) {
    const mine = runs.filter((r) => r.auditor === a.name && r.tree !== "clean" && !r.error);
    const clean = runs.find((r) => r.auditor === a.name && r.tree === "clean");
    perAuditor[a.name] = {
      scored: mine.length,
      caught: mine.filter((r) => r.flagged).length,
      failedRuns: runs.filter((r) => r.auditor === a.name && r.error).length,
      cleanVerdict: clean ? clean.error ? "failed" : clean.verdict : "-",
      falsePositives: clean?.falsePositives?.length ?? null,
    };
  }
  const canaryRows = canaries.map((c) => ({
    id: c.id,
    title: c.title,
    file: c.file,
    claim: c.claim,
    expectedAudit: c.auditCatches,
    audit: det.canaries[c.id],
  }));
  const res: Obj = {
    format: "keystand.trust-eval/1",
    commit,
    dryRun,
    promptSha256: await sha256(prompt),
    startedAt,
    finishedAt: new Date().toISOString(),
    claimIds,
    expectedFailWhilePending: [...expectedFail],
    auditors: auditorRows,
    canaries: canaryRows,
    deterministic: det,
    runs,
    summary: {
      auditCaught: canaries.filter((c) => det.canaries[c.id].caught).map((c) => c.id),
      onlyLlm: canaries.filter((c) => !det.canaries[c.id].caught && llmCaught(c.id)).map((c) => c.id),
      neither: canaries.filter((c) => !det.canaries[c.id].caught && !llmCaught(c.id)).map((c) => c.id),
      perAuditor,
    },
  };
  await Deno.mkdir(outDir, { recursive: true });
  await Deno.writeTextFile(`${outDir}/${commit}.json`, JSON.stringify(res, null, 2) + "\n");
  await Deno.writeTextFile(`${outDir}/${commit}.md`, markdown(res));
  console.error(`wrote ${outDir}/${commit}.json and .md`);
  if (!args.includes("--keep")) await Deno.remove(base, { recursive: true }).catch(() => {});
  else console.error(`trees kept in ${base}`);
  // fail when the clean tree drifted or an audit-catchable canary slipped through
  const regress = canaries.filter((c) => c.auditCatches && !det.canaries[c.id].caught);
  if (det.clean.ok !== true) console.error("the clean tree fails the deterministic audit");
  if (regress.length) console.error(`the audit missed: ${regress.map((c) => c.id).join(", ")}`);
  return det.clean.ok === true && !regress.length ? 0 : 1;
}

if (import.meta.main) Deno.exit(await main(Deno.args));
