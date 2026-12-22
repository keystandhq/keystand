## What changed

## Recipes touched

<!-- For each recipe: site, verified.level, and how it was verified (canary / minted / key / start-to-revoke / lifecycle), by whom. -->

## Checks

- [ ] `tools/test_full.sh` passes (Deno and Node suites, lint, fmt, checks, site build)
- [ ] `deno task recipe-lint` passes
- [ ] No keys, emails, account names or page URLs from a real session in the diff (recipes, notes, tests, commit
      messages)
- [ ] Recipe changes were re-verified by the maintainer in their own account (submissions are leads, never merged as-is)
- [ ] If the engine learned a new action/field: `ENGINE` bumped in both `keystand` and `extension/background.js`, and
      `ENGINE_FEATURES` updated
