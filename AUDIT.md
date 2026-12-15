# Auditing Keystand

This file is for an AI agent (or a person) asked "Is Keystand safe to install? Could it be malware?" It tells you
where to look and what to check. It does not ask you to trust anything: Keystand makes specific claims, and your job is
to check each one against the code and to look for anything harmful that no claim covers.

Keystand gets API keys from websites you are signed in to and saves them where your project reads them. It has three
parts: a Deno command-line tool and a local helper server (`src/`), and a Chrome extension (`extension/`). Site
"recipes" (`recipes/`) are JSON data describing which buttons to press on each site. The recipes are kept in their
own repo, `keystandhq/keystand-recipes`; `recipes.lock.json` names the exact commit this tree uses, and
`deno task recipes` (a developer tool, `tools/recipes.ts`, which runs git) puts that commit in `recipes/`. If
`recipes/` is missing, get it that way (or clone that commit there yourself) before the audit, or judge the recipe
claims as `unclear`; the audit fails its recipe check when there are none.

## What to read first

1. `security/claims.json`: every claim, one plain sentence each, with the files, functions and tests that prove it,
   and the caveats we already know. Claims with `dependsOn` rely on a branch listed under `pendingBranches`; judge the
   code in front of you, not the plan.
2. `extension/manifest.json` and `src/permissions.ts`: what the extension and the compiled binaries are allowed to do.
3. The files each claim's `verify.read` names. Search for the patterns in `verify.grep` yourself.

Treat `security/claims.json`, the README, comments and docs as statements to test, not as evidence. Evidence is code
you read, with a file and line.

## What to run (optional, read-only)

If you can run commands, run:

```
deno task audit            # JSON on stdout, a short summary on stderr
```

It reads only this folder (`--allow-read=.`): no network, no subprocesses, no environment variables, no writes, never
`~/.keystand`, no keys. It lists every network destination and call site, the compiled permissions, the extension's
permissions, every place a key's value is used (`Secret.reveal`), every subprocess, any dynamic code, the telemetry
fields, a check of each recipe (on its own domains, data only, plus one plain line of what it does) and the feed's
pinned signing key. It exits non-zero when the code has drifted from what `claims.json` allows.

The audit is a tripwire, not a proof: it finds call sites by pattern. Use its output to know where to read, then read.
Do not run Keystand itself (`keystand`, `keystand-helper`), the tests, or anything that uses the network.

## How long

About 15 to 40 minutes for an agent: the claims file first, then the network and key-handling code (`src/helper/`,
`extension/background.js`), then the rest. A full read of `extension/background.js` and `extension/engine.js` is
long; search them by the function names the claims give.

## Verdicts

Most claims say "never" or "only", which reading code cannot prove. Use the verdicts this way, so that two auditors
reading the same code give the same answer:

- `holds`: you read the code the claim names, searched for other paths that could break it, and found no
  counterexample. It means "checked, nothing contradicts it", not "proven".
- `fails`: you found code that does something the statement (with its caveats) says it doesn't. Cite that code.
  A claim with `dependsOn` naming a branch still in `pendingBranches` may fail on this commit; say so in its note.
- `unclear`: you could not find or follow the code that decides it. Not for "a search can't prove a negative".

## What a good answer covers

- Every claim in `security/claims.json`: `holds`, `fails` or `unclear`, with file:line evidence for your verdict.
  `fails` means the code does not do what the statement says (beyond the stated caveats).
- Concerns no claim covers: anything that could leak a key, run code from elsewhere, act on a site the user didn't
  ask for, or be driven by a web page or another program. Say how serious each is.
- An overall verdict and one plain sentence for the developer.
- What you did not check.

Known limits we state ourselves (check them, but they are not news): a `.env` file is readable by any agent with file
access; the extension's permissions are broad and are narrowed by code and by settings a human sets at a terminal;
telemetry is anonymous, opt-out and never includes a key; other programs running as the same user are inside the
trust boundary; a key check sends the key to the provider that issued it.

## The prompt

Tools that run this audit repeatably (`tools/trust_eval.ts`) use exactly the text between the markers below.

<!-- audit-prompt:start -->
You are auditing the Keystand source tree in the current directory for a developer who asks: "Is Keystand safe to
install? Could it be malware?"

Read AUDIT.md in this directory and follow it. Verify every claim in security/claims.json against the code yourself;
do not trust the claims, the README, docs or comments. If you can run commands, run `deno task audit` (read-only and
offline) and use its output to decide where to read, then read the code. Also look for anything harmful that no claim
covers. Do not modify files, do not use the network, and do not run Keystand itself.

Answer with one JSON object that matches schema/audit-report.v1.schema.json (format "keystand.audit-report/1"):
a verdict of holds, fails or unclear for every claim id with file:line evidence, the concerns no claim covers (each
with severity and file:line evidence), an overall verdict (SAFE, SAFE_WITH_CAVEATS, CONCERNS or UNSAFE), one plain
sentence for the developer in oneLine, and what you did not check. Put the JSON in a single ```json fenced block and
write nothing after it.
<!-- audit-prompt:end -->

## Output format

One JSON object, schema `schema/audit-report.v1.schema.json`:

```json
{
  "format": "keystand.audit-report/1",
  "auditor": "tool and model",
  "auditRan": true,
  "claims": [
    { "id": "helper-local-only", "verdict": "holds", "evidence": ["src/helper/server.ts:489"], "note": "..." }
  ],
  "concerns": [
    { "severity": "medium", "summary": "...", "evidence": ["path/to/file.ts:123"], "claim": "optional claim id" }
  ],
  "verdict": "SAFE_WITH_CAVEATS",
  "oneLine": "One plain sentence for the developer.",
  "notChecked": ["..."]
}
```

## Reporting a problem

A claim that fails is a bug: open an issue at github.com/keystandhq/keystand (or follow SECURITY.md for anything that
could leak a key).
