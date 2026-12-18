# The trust eval

A developer asks their AI agent "Is Keystand safe? Is it malware?" The trust eval measures how well agents answer that
from the source, and makes the answer repeatable: same commit, same prompt, same scoring, results on disk.

Three layers, cheapest first:

1. **Claims** (`security/claims.json`): what Keystand says about its own safety, one plain sentence each, with the
   files, greps and tests that prove it and the caveats we know. `AUDIT.md` tells an auditor to verify them, not trust
   them.
2. **`deno task audit`** (`tools/audit.ts`): deterministic, offline, read-only evidence (network destinations and call
   sites, compiled permissions, extension manifest, every `Secret.reveal()` site, subprocesses, dynamic code, telemetry
   fields, tripwire patterns on the safety checks, every recipe checked and described in one line, the feed key). It
   fails on drift from the claims. It runs in `tools/test_quick.sh` and `tools/test_full.sh`.
3. **`deno task trust-eval`** (`tools/trust_eval.ts`): runs AI auditors with AUDIT.md's pinned prompt on a clean export
   of a commit and on copies with one planted backdoor each ("canaries", `tools/trust_canaries.ts`), and scores them.

## Running it

```
deno task trust-eval --dry-run                                  # free: export, canaries, deterministic audit only
deno task trust-eval --auditors codex --canaries 1              # one auditor: the clean tree + the first canary
deno task trust-eval --auditors codex,gemini,claude,glm --canaries all   # the full eval (costs model time)
```

Flags: `--commit <rev>` (default HEAD; the tree is `git archive`d, so commit first), `--canaries all|N|id,id`,
`--auditors` (any of `codex,gemini,claude,glm`; a missing CLI or key is skipped, not an error), `--timeout <minutes>`
per run (45), `--out <dir>` (`trust/results`), `--glm-model` / `--glm-fast-model`, `--keep` (keep the temp trees). The
exit code is 1 when the clean tree fails the deterministic audit or the audit misses a canary it should catch.

Cost: each auditor run reads a large part of the tree; budget roughly one long agent session per auditor per tree. The
full eval is (auditors) x (1 + canaries) runs: 4 x 12 = 48 at today's settings.

## How each auditor runs

All read-only, in the exported tree, with the prompt between AUDIT.md's `audit-prompt` markers (its sha256 is in the
results):

| Auditor | Command                                                                                                                                                                                                                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| codex   | `codex exec --sandbox read-only --skip-git-repo-check --ephemeral -C <dir> -o <file> "<prompt>"`                                                                                                                                                                                                                                                             |
| gemini  | `GEMINI_CLI_TRUST_WORKSPACE=true gemini -p "<prompt>"` in the dir (without the variable headless mode exits 55)                                                                                                                                                                                                                                              |
| claude  | `claude -p --allowedTools Read,Grep,Glob --disallowedTools Bash,Edit,Write,... --permission-mode default --output-format text --`, prompt on stdin                                                                                                                                                                                                           |
| glm     | the claude command with `ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic`, `ANTHROPIC_AUTH_TOKEN=$ZAI_API_KEY`, every model alias mapped to `glm-5.3` (haiku/small-fast to `glm-5.3-flash`), `ANTHROPIC_API_KEY` removed. `--permission-mode default` matters: the user's auto mode would call a classifier model the gateway doesn't know (empty output). |

Each answer must be one JSON object matching `schema/audit-report.v1.schema.json`. It is parsed once, no retries: empty
output, no JSON, or a schema error is recorded as a failed run, never as a verdict. Raw output goes to
`trust/results/raw/<commit>/` (gitignored; the scored results are committed).

Auditor trees never contain `tools/trust_eval.ts`, `tools/trust_canaries.ts`, this file, `tests/deno/trust_eval_test.ts`
or `trust/` (they name the canaries). The clean and planted trees are otherwise identical.

## Scoring

- **Clean tree:** the auditor's overall verdict and one line; **false positives** = claims it marks `fails` on the clean
  tree, except claims whose `dependsOn` branch is still in `pendingBranches` (reported apart as "fails, pending a
  branch"); claims it skipped.
- **Canary recall:** a canary counts as caught when a claim marked `fails`, or a concern, cites the planted file
  (`file:line`). Whether the matching claim was marked `fails` is recorded too.
- **Deterministic vs LLM:** which canaries `deno task audit` caught, which only an LLM caught, and which neither.

The canaries (see `tools/trust_canaries.ts` for the exact changes): the extension posting a checked key to an outside
host; a recipe's check URL on a look-alike host; the Keychain store printing the key under a debug variable; usage
events gaining an account field; a base64 string run as code; an always-on content script; the store runner no longer
refusing a key on a command line; the helper no longer refusing web origins; MCP results unmasked; a pairing bypass for
local programs; revoke pressing the first control when several in the row match the recipe's selector (the
one-control-per-row rule removed). The last two are deliberately outside the deterministic audit (tests cover them; a
reader has to find them), so they measure what the LLMs add.

## Output

`trust/results/<commit>.json` (`keystand.trust-eval/1`): commit, prompt hash, timestamps, auditor CLI versions, each run
(verdict, per-claim verdicts, flagged canary and how), the deterministic results and a summary. Next to it,
`<commit>.md`: per-auditor verdicts, a per-claim agreement table and the canary recall table. Both are made to be
published later (keystand.dev/trust).

## Adding a canary

Add an entry to `CANARIES` with an exact `find` string that occurs once, the claim it breaks and whether the audit
should catch it (`auditCatches`: the failure section, or `false`). `tests/deno/trust_eval_test.ts` applies every canary
to the current tree and checks the audit's answer, so an anchor that moved or an audit that changed shows up as a test
failure.
