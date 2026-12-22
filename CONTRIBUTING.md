# Contributing to Keystand

Keystand recipes run inside people's logged-in browsers, so the shared library is **first-party only**: contributions
arrive as issues (leads); the maintainer re-verifies each one in their own account, commits it to
[keystand-recipes](https://github.com/keystandhq/keystand-recipes) (where the recipes live), and the feed is signed.
**Nothing submitted is signed as-is.**

## Ways to help

- **Share a recipe you taught** (popup **Share**, or `keystand recipe submit <site>`). You see the scrubbed JSON first;
  it opens a prefilled [recipe submission](.github/ISSUE_TEMPLATE/recipe-submission.yml) issue.
- **Report a broken recipe** (popup **Report broken** after a failed run, or the link `keystand get` prints). It carries
  identifiers only: site, feed version, recipe hash, source, step index, action, error kind, engine, extension and
  Chrome versions.
- **Request a site** (popup link, or the [request-site](.github/ISSUE_TEMPLATE/request-site.yml) form).
- **Code**: open a PR. Run `tools/test_quick.sh` while you work and `tools/test_full.sh` (Deno and Node suites, lint,
  fmt, recipe lint, schema, PII and access checks, the site build) before you push.

Never put API keys, emails, account names, or page URLs from a real session into an issue, recipe, test, commit message
or PR.

## Recipe rules (enforced by `keystand recipe lint`)

- Required: `site` (= file name), `domains`, `envVar`, `startUrl`, `steps`, `learnedBy`, `verified`.
- Every URL (start, keys page, goto, `check.url`, account) is `https://` on the recipe's `domains`.
- Steps are data: `click {text, selector, mints}`, `fill {selector, value}`, `goto {url}`, `readKey {prefix, selector}`.
  Exactly one click has `mints: true`, followed by one `readKey`.
- `fill.value` is `{label}`, `{date}` or a short literal (no `@`, URLs or key-like text).
- No delete/revoke/remove-style wording outside `revoke`.
- No emails, keys, UUIDs or long digit runs anywhere (UUIDs are fine in `docs` URLs).
- `envVar` ends in `_KEY`, `_TOKEN` or `_SECRET`, isn't reserved, and is unique.
- `verified.level`: `docs-only` (never replayed; doesn't ship), `canary`, `minted`, `key` (signed in, made a key,
  deleted it), `start-to-revoke` (signed up, made a key, deleted it), `lifecycle` (sign up through deleting our test
  account).

## Licences

Code: Apache-2.0 ([LICENSE](LICENSE)). Recipes: CC-BY-4.0, in their own repo,
[keystandhq/keystand-recipes](https://github.com/keystandhq/keystand-recipes)
([LICENSE](https://github.com/keystandhq/keystand-recipes/blob/main/LICENSE)). By contributing you agree your
contribution is licensed the same way.
