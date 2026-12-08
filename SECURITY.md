# Security policy

Keystand drives a logged-in browser and handles API keys, so security reports are taken seriously.

## Reporting a vulnerability

Please report privately. Do not open a public issue or pull request for a security problem.

1. Use GitHub private vulnerability reporting: go to the **Security** tab of this repository and choose **Report a vulnerability** (https://github.com/indraneelk/keystand/security/advisories/new).
2. Include what you found, the steps to reproduce, the affected version or commit, and the impact you expect.
3. Never include real API keys, tokens or personal data in a report. If you captured one by accident, revoke it first.

You can expect an acknowledgement within 7 days and a status update within 30 days. Fixes are released first, then the advisory is published and credit given (if you want it).

## What is in scope

- The helper (`keystand serve`, loopback server on 127.0.0.1:8798), the CLI, the Chrome extension, and the key stores (`src/helper/stores/`).
- The signed recipe feed: signature verification, anti-rollback, the domain guard, and recipe lint. A recipe that could run outside its declared domains, leak a key, or clobber an environment variable is a vulnerability.
- Anything that lets a web page, another local user, or a malicious recipe read a key, or make Keystand mint or revoke keys without the user's approval.

## What is out of scope

- A site changing its dashboard so a recipe stops working (file a "broken recipe" issue instead).
- Keys the user already stored somewhere else, or weaknesses in third-party stores (1Password, Doppler and so on).
- Attacks that need an already-compromised machine or browser profile.

## Recipes and trust

Only recipes verified and signed by the maintainer are shipped in the feed. Recipe submissions are leads: they are re-verified and re-signed, never merged or signed as-is. If you believe a published recipe is malicious or unsafe, report it privately as above.
