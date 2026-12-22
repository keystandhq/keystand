# What the safety labels mean

Each site page shows one plain label for its recipe. A label says what Keystand tested, on which domains and on what
date. It never says a site is good. Keystand does not review a site's security, privacy, pricing, ownership or terms of
service, and no label means it did.

## The labels

### Key tested

Keystand signed in, created an API key and deleted it, on the recipe's domains on the date shown. Sign-up and account
deletion were not tested.

### Sign-up and key tested

Keystand signed up with a new account, created an API key and deleted it. Account deletion was not tested.

### Sign-up to account deletion tested

Keystand signed up, created and deleted an API key, then deleted the account.

None of these three means Keystand reviewed the site's security, privacy, pricing, ownership or terms of service.

### Steps tested

Keystand tested the dashboard steps up to key creation, or created one key without testing revoke, on the recipe's
domains on the date shown. It does **not** mean revoke works, or that the site is safe, honest or allows automation.

### Local or unreviewed

The recipe lives only on your machine (`~/.keystand/recipes/`), or targets a domain Keystand has not pinned. Keystand
has not tested or signed these steps and has not reviewed the site.

### Blocked

Keystand refuses to run on these domains because of a security incident or a vendor opt-out. It does **not** revoke keys
you already made. Revoke those yourself.

## How a label is earned and lost

- **Earned:** a maintainer runs the recipe in their own account, and the recipe passes lint. The date is that test run,
  never a date copied from a site's docs or pricing page. Recipes are signed, so a recipe nobody here signed is shown as
  local or unreviewed.
- **Lost:** a failing nightly canary drops the label back until the recipe is tested again. A domain change drops it
  until the recipe is reviewed again. A signed block (a security incident or a vendor opt-out) removes it at once.

## What Keystand never claims

- That a site or recipe is "verified", "safe", "vetted" or "trusted". No green ticks, shields or padlocks.
- A "last verified" date taken from a site's docs or pricing page. Only a recipe's own test date is shown.
- That a signed recipe means the vendor is honest, its terms are fair or automation is allowed.
- That Keystand protects you from an account ban or a terms-of-service breach.
- That a canary catches a vendor that changes its behaviour on purpose.
- That prompt injection is solved.
- That an agent can never see a key, without saying that a plaintext `.env` file or an unlocked Keychain can be read by
  other programs running as you.
