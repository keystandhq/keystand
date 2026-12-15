---
title: "Contact and support"
nav: "Contact"
order: 11
desc: "How to reach the Keystand team: report a broken site, ask for a new one, ask for help, or report a security problem privately."
lede: "Most things go through GitHub, so the answer is public and the next person can find it. Security problems go through a private channel."
---

## Something is broken

Run `keystand doctor` first. It checks the whole setup and says what to do next. If that doesn't fix it, see
[Questions and troubleshooting](/docs/guides/troubleshooting/).

If a site's page changed and Keystand stopped, use the "Report broken" link in the error. It sends only the site's name
and the step that failed. You can also open a
[broken recipe issue](https://github.com/keystandhq/keystand/issues/new/choose).

## A site you want added

Open a [site request](https://github.com/keystandhq/keystand/issues/new/choose). You can also teach Keystand a site
yourself (see [Teach it a new site](/docs/guides/teach-a-site/)) and share it. A shared recipe is a lead: we check it
in our own account and sign it before anyone else runs it.

## Questions and ideas

Open an issue at [github.com/keystandhq/keystand](https://github.com/keystandhq/keystand/issues). When you report a
problem, paste the output of `keystand doctor`. It contains no keys.

## A security problem

Please report it privately, not in a public issue. Use
[GitHub's private vulnerability reporting](https://github.com/keystandhq/keystand/security/advisories/new). We aim to
acknowledge a report within 7 days and send a status update within 30. Never include a real key or personal data in a
report. See [Security and trust](/docs/guides/security/) for what is in scope.
