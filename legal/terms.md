# Keystand Terms of Use

Version: 2026-12-07 (draft: to be reviewed by a lawyer before public launch)

These terms cover Keystand: the command-line tool and helper, the Chrome extension, the signed recipe feed and the
website at keystand.dev (together, "Keystand"). "We" and "us" means Keystand's authors and contributors. "You" means
the person using Keystand, and anything you let act for you, including AI agents.

By installing, connecting or using Keystand, you agree to these terms. If you don't agree, don't use it.

## 1. What Keystand is

Keystand is open-source software that runs on your own computer. When you or your agent ask it to, it drives your
own web browser, using your own signed-in accounts, to create, fetch, rotate and revoke API keys, and it passes those
keys to the places you choose (for example a password manager, a secrets vault, your macOS Keychain or a `.env`
file). We don't operate your accounts, we don't receive your keys, and we don't run a service that holds them.

The source code is licensed under the Apache License, Version 2.0. For the code itself, that license governs. These
terms govern your use of Keystand as a whole, including the extension, the recipe feed and the website.

## 2. You are responsible for how you use it

- **Your accounts and keys.** Every key Keystand creates or handles belongs to an account you control. You are
  responsible for those accounts, for the keys, for where you tell Keystand to store them, and for keeping them
  secret.
- **Your agents.** If you let an AI agent or any other program use Keystand, you are responsible for everything it
  does with Keystand, as if you had done it yourself.
- **Actions in your name.** Depending on your settings, Keystand may sign in to sites, sign up for accounts, accept a
  site's terms of service, accept a sign-in consent screen, read verification codes or open sign-in links from your
  email, and create or delete keys. Each of these is done on your instructions and in your name. Turning a setting
  on means you authorise Keystand to take those actions for you.
- **Other sites' rules.** Keystand automates websites run by other companies. You are responsible for following
  their terms of service, usage policies and laws that apply to you. Some sites may not allow automation; using
  Keystand on them is your decision.
- **Costs.** Any charges, usage fees, quota use or plan changes on third-party accounts are yours, including ones
  caused by keys Keystand created for you.
- **Your device.** Keystand is only as safe as the computer, browser and accounts it runs on. Keeping them secure,
  locked and up to date is your responsibility.

## 3. Third-party services

Keystand is not affiliated with, endorsed by or sponsored by the sites it works with. Names and trademarks belong to
their owners. Sites change without notice, and a recipe that worked yesterday may fail, create a key you didn't
expect, or stop partway. Recipes and site information on keystand.dev are provided for convenience, may be wrong or
out of date, and are not advice.

## 4. No warranty

KEYSTAND IS PROVIDED "AS IS" AND "AS AVAILABLE", WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED. To the fullest
extent the law allows, we disclaim all warranties, including any warranty of merchantability, fitness for a
particular purpose, title, non-infringement, accuracy, availability, and **security**.

In particular, we do not promise that Keystand is free of bugs or vulnerabilities, that it will keep your keys
secret, that it won't expose, lose, revoke or duplicate a key, that it will act only as intended on every site, that
it will work with any particular site, or that the recipe feed or website will be available.

**You use Keystand entirely at your own risk.**

## 5. Limitation of liability

To the fullest extent the law allows, we are not liable to you or anyone else for any damages or losses of any kind
arising from or related to Keystand or these terms, however caused and on any legal theory (contract, tort,
negligence, strict liability or otherwise), even if we were told they were possible. This includes, without
limitation:

- leaked, stolen, exposed, lost, revoked or misused API keys, credentials or secrets;
- security incidents, vulnerabilities or unauthorised access to your accounts, devices or data;
- charges, fees or usage on third-party accounts;
- suspension, termination or restriction of your third-party accounts;
- data loss, downtime, lost profits, lost revenue or business interruption;
- anything an AI agent or other program did using Keystand;
- indirect, incidental, special, consequential, exemplary or punitive damages.

Where the law does not allow liability to be excluded entirely, our total liability for all claims is limited to
the greater of the amount you paid us for Keystand in the 12 months before the claim (Keystand is free, so normally
zero) and fifty US dollars (USD 50).

## 6. Indemnity

You agree to defend, indemnify and hold harmless Keystand's authors and contributors from any claims, damages,
losses, liabilities, costs and expenses (including reasonable legal fees) arising from or related to: your use of
Keystand; anything your agents or other programs did using Keystand; keys or accounts you created, used or stored
with Keystand; your breach of these terms; or your breach of any third party's terms or rights.

## 7. Security reports

No software is perfectly secure. If you find a vulnerability, please report it privately through GitHub's
vulnerability reporting on github.com/indraneelk/keystand instead of disclosing it publicly. Reporting it doesn't
create any obligation on us, and doesn't change sections 4 to 6.

## 8. Privacy

Keystand runs on your machine and does not send your keys to us. What it does send is described in the privacy
notice at keystand.dev/privacy.

## 9. Changes and ending

We may change these terms; the version date at the top changes when we do, and continuing to use Keystand after a
change means you accept it. You can stop using Keystand at any time by removing the extension and the command-line
tool; `keystand forget` clears its local records. Sections 2 to 6 and 10 continue to apply after you stop.

## 10. General

- If any part of these terms can't be enforced, the rest still applies.
- These terms are the whole agreement between you and us about Keystand.
- Nothing in these terms limits rights you have under consumer law that can't be limited by agreement.
- Governing law and venue: [to be set before public launch].

Contact: github.com/indraneelk/keystand (issues for questions, private vulnerability reporting for security).
