# Keystand Terms of Use

Version: 2026-12-17

## In short

- **You must be 18 or older to use Keystand.**
- Keystand is free, open-source software. It runs on your computer and acts in your own accounts, on your
  instructions or your AI agent's.
- It comes as it is, with no warranty. It may fail, stop halfway, make a key you didn't expect or delete one. Keep
  your own backups.
- Keystand automates steps you could do by hand on a website. **Some services may consider that a violation of their
  terms of service.** Whether to use it on a service is your decision, and the risk and the liability are yours.
- You are responsible for your accounts, for following each site's rules, for the settings you choose and for what
  your AI agents do.
- As far as the law allows, the people who make Keystand are not liable for losses from using it, and you agree to
  indemnify them against claims that come from your use of it.
- Nothing here takes away rights the law gives you that can't be signed away.

## 1. Who these terms are between

These terms cover Keystand: the command-line tool and helper (including its Playwright runner), the Keystand Chrome extension, the signed recipe feed, the
anonymous usage receiver and the website at keystand.dev (together, "Keystand"). Keystand is made by an individual
maintainer (indraneelk on GitHub) and its contributors, not by a company; "we" and "us" means them. "You" means the
person using Keystand, and anything you let act for you, including AI agents and other programs. If you use Keystand
for an organisation, you confirm you may accept these terms for it, and "you" includes it.

By installing, connecting or using Keystand, you agree to these terms. If you don't agree, don't use it.

**You must be at least 18 years old to use Keystand.** By using it, you confirm that you are. If a site asks you to
confirm your age during a sign-up and your consent in Keystand includes that statement, Keystand may confirm it on the
site for you. You remain responsible for that being true and for meeting any higher age a site requires.

## 2. What Keystand does

When you or your agent ask it to, Keystand drives your own web browser, using your own signed-in accounts, to create,
fetch, check, rotate and revoke API keys on other companies' websites. It hands each key to the places you choose
(for example a password manager, a secrets vault, a deploy platform's secrets, your operating system's credential
store or a `.env` file) and keeps a record of the keys it made on your computer.

Keystand reaches your browser in one of two ways: through Microsoft's Playwright Extension, which you install from the
Chrome Web Store and connect with that extension's token, or through the Keystand Chrome extension. The Playwright
Extension is Microsoft's software, not ours; it comes under its own licence and terms, and we don't control it, what it
does or whether it stays available. Its token lets a program open and use tabs in that Chrome profile, with everything
you are signed in to there. Keystand is built to act only on the pages a task needs, but the token itself is not
limited that way.

We don't operate your accounts, we don't receive your keys and we don't run a service that holds them. The only
services we run are the signed recipe feed, the website and the receiver for anonymous usage events (see the privacy
policy).

## 3. The open-source licences

- Keystand's code (the command-line tool, the helper and the extension) is licensed under the Apache License,
  Version 2.0. That licence has its own disclaimer of warranty (its section 7) and limitation of liability (its
  section 8), and they apply to the code.
- The recipes are licensed under the Creative Commons Attribution 4.0 licence (CC-BY-4.0), which has its own
  disclaimer and limitation of liability (its section 5).
- Nothing in these terms limits what those licences let you do with the code or the recipes (use, copy, change and
  share them). If these terms and a licence disagree about the code or the recipes, the licence wins. These terms add
  rules for using Keystand as a product and the services we run, and they repeat the licences' disclaimers in plain
  words.

## 4. Your responsibilities

- **Your accounts and keys.** Every key Keystand creates or handles belongs to an account you control. You are
  responsible for those accounts and keys, for where you tell Keystand to store them, for keeping them secret, and for
  rotating or revoking keys you no longer need or that may have leaked.
- **Your backups.** Keystand is not a backup. Keep your own copies of anything you can't afford to lose, including
  keys, your stores and the `~/.keystand` folder.
- **Other sites' rules.** Keystand provides an automation of a procedure you could carry out yourself, by hand, in your
  own browser. **Some services may consider automating it a violation of their terms of service or usage policies**,
  even though the same steps done manually are allowed, and a service may limit, suspend or close an account, or take
  other action against you, because of it. That Keystand has a recipe for a service, or lists it on keystand.dev, is
  not a statement that the service permits automation. You are responsible for reading each service's terms and for
  deciding whether to use Keystand there. If you do, you do it at your own risk and you bear all responsibility and
  liability for it, including for any breach of that service's terms.
- **Actions in your name.** Depending on your settings, Keystand may sign in, sign up for an account, accept a site's
  terms or a sign-in consent screen, read a verification code or sign-in link from your Gmail, and create, rotate or
  delete keys. Each of these is done on your instructions and in your name, and you are bound by what is accepted for
  you.
- **Your settings.** By default Keystand asks you before it creates or revokes a key. If you loosen a setting (for
  example `mint_approval trusted`, `revoke_approval trusted` or `keystand settings set --all trusted-defaults`),
  Keystand and your agents act without asking you first, and you authorise those actions in advance.
- **Your browser connection.** If you connect through the Playwright Extension, you are responsible for keeping its
  token secret, for choosing which Chrome profile you connect, and for resetting the token in that extension if it may
  have leaked.
- **Your agents.** If you let an AI agent or any other program use Keystand, you are responsible for everything it
  does with Keystand, as if you had done it yourself, and for what your agent shares with the company that runs it.
- **Costs.** Any charges, usage fees, quota use or plan changes on your accounts at other companies are yours,
  including ones caused by keys Keystand created for you or by a key that leaked.
- **Your devices.** Keystand is only as safe as the computer, browser, accounts and stores it runs on. Keeping them
  secure and up to date is your responsibility.
- **The law.** Use Keystand only on accounts you are allowed to use and only lawfully. Don't use it to get around a
  site's security measures or someone else's rights.

- **Acceptable use.** Keystand is for getting keys for your own use. Don't use it to:
  - create accounts in bulk, or more than one account on a service that allows one per person;
  - farm free tiers, trials, credits or referral rewards, or get around a service's usage limits, rate limits or bans
    with extra accounts or keys;
  - create, sell, share or pool accounts or keys for other people to use;
  - sign up or act as someone else, or with an email address or identity that isn't yours;
  - spam, scrape or attack a service, or do anything else unlawful or abusive with the accounts or keys it gets.

## 5. Other companies' sites and trademarks

Keystand is not affiliated with, endorsed by or sponsored by the sites it works with, by the makers of the stores
it writes to, or by Microsoft or the Playwright project. Their names and trademarks belong to their owners and are used only to say what Keystand works with.

Sites change without notice. A recipe that worked yesterday may fail, stop partway, create a key you didn't expect,
or leave a key behind on a site or in a store. The site information and recipes on keystand.dev are provided for
convenience, may be wrong or out of date, and are not advice.

## 6. No warranty

KEYSTAND IS PROVIDED "AS IS" AND "AS AVAILABLE", WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, EXPRESS OR IMPLIED. To
the fullest extent the law allows, we disclaim all warranties, including any warranty of merchantability, fitness for
a particular purpose, title, non-infringement, accuracy, availability and **security**.

In particular, we don't promise that:

- Keystand works, or works with any particular site, browser, store or operating system;
- a recipe works, or that a key is created, delivered, checked, rotated or revoked;
- a site accepts automation, or won't act against your account because of it;
- your keys stay secret, or are never lost, duplicated, revoked or deleted;
- Keystand acts only as intended on every page, or is free of bugs and vulnerabilities;
- the recipe feed, the website or any other part of Keystand stays available.

**You use Keystand at your own risk.**

## 7. Limitation of liability

To the fullest extent the law allows, we are not liable to you or anyone else for any loss or damage arising from or
related to Keystand or these terms, however caused and on any legal theory (contract, tort, negligence, strict
liability or otherwise), even if we were told it was possible. This includes:

- API keys, credentials or secrets that are lost, leaked, exposed, stolen, duplicated, revoked, deleted or misused;
- lost or damaged data, records, stores or configuration;
- suspension, termination, banning or restriction of your accounts at other companies;
- charges, fees or usage on your accounts at other companies;
- security incidents on your computer, in your browser, in your stores or at another company;
- anything Keystand, an AI agent or another program did using Keystand, including actions your settings allowed
  without asking you;
- lost profits, revenue, business or goodwill, downtime, and any indirect, incidental, special, consequential,
  exemplary or punitive damages.

Where the law does not allow liability to be excluded entirely, our total liability for all claims together is
limited to the greater of what you paid us for Keystand in the 12 months before the claim (Keystand is free, so
normally nothing) and fifty US dollars (USD 50).

**What this section doesn't do.** It doesn't exclude or limit liability that the law says can't be excluded or
limited, for example (depending on where you live) liability for fraud, for death or personal injury caused by
negligence, or for gross negligence or wilful misconduct. In those cases our liability is limited only as far as the
law allows.

## 8. Release and indemnity

To the fullest extent the law allows, you release us from, and will not bring against us, any claim arising from a
service treating your use of Keystand as a violation of its terms, or from anything that service does in response.

You agree to indemnify, defend and hold harmless Keystand, its maintainer and its contributors against any claim,
demand, proceeding, loss, damage, fine or cost (including reasonable legal fees) arising from your use of Keystand,
your breach of these terms, your breach of a service's terms or of the law, or what your agents did with Keystand,
including a claim brought by a service whose terms were broken. You are not owed any indemnity by us. This applies only as far as the law
allows: it does not apply where you use Keystand as a consumer and the law where you live doesn't allow such a term,
and it never covers a claim caused by our own fraud or wilful misconduct.

## 9. No duty to support; changes to Keystand

Keystand is offered free. We have no obligation to maintain, support, update or fix it, to answer issues, or to keep
any recipe working. We may change, suspend or stop any part of Keystand at any time, with or without notice, including
the recipe feed, a recipe, the website and the anonymous usage receiver.

The signed recipe feed can carry a block list. We may use it to stop Keystand from working with a site, a recipe or a
domain (for example if a recipe is unsafe or a site asks us to). The helper then refuses that site, and there is no
local override. Keys already in your stores and on the sites stay where they are, and code you already have keeps the
rights its licence gives you.

## 10. Security reports

No software is perfectly secure. If you find a vulnerability, please report it privately through GitHub's
vulnerability reporting on github.com/keystandhq/keystand instead of disclosing it publicly. Reporting it doesn't
create any obligation on us, and doesn't change sections 6 to 8.

## 11. Privacy

Keystand runs on your computer and does not send your keys to us. What it does send, and to whom, is described in the
privacy policy at keystand.dev/privacy.

## 12. Changes to these terms

We may change these terms. When we do, the version date at the top changes, and we note the change in the release
notes. The Keystand extension's setup page, or `keystand consent` in a terminal, records which version you agreed to. If you keep using Keystand after a change, you
accept the new terms; if you don't agree, stop using it.

## 13. Stopping

You can stop using Keystand at any time: remove the Keystand extension and the command-line tool, reset the token in
(or remove) the Playwright Extension if you connected it, and delete the
`~/.keystand` folder and the `keystand` items in your operating system's credential store. Keys stay on the sites and
in your stores until you revoke them, so revoke the ones you no longer need first (`keystand revoke`). Sections 3 to
8 and 13 to 14 continue to apply after you stop.

## 14. General

- **Severability.** If any part of these terms can't be enforced, it is applied as far as it can be, and the rest
  still applies.
- **No waiver.** If we don't enforce a part of these terms, we haven't given up the right to enforce it later.
- **Entire agreement.** These terms, the privacy policy and the open-source licences in section 3 are the whole
  agreement between you and us about Keystand.
- **Transfer.** We may transfer these terms to whoever maintains Keystand after us. You may not transfer them without
  our agreement.
- **Your rights as a consumer.** Nothing in these terms limits rights you have under consumer law that can't be
  limited by agreement.
- **Governing law and disputes.** These terms, and any dispute about them or about Keystand, are governed by the laws
  of Singapore, and the courts of Singapore have exclusive jurisdiction. If you use Keystand as a consumer, this doesn't
  take away any protection the law where you live gives you, or any right to bring a claim in your local courts. Before
  starting any formal claim, please raise the problem with us on GitHub so we can try to settle it informally.

Contact: github.com/keystandhq/keystand (issues for questions, private vulnerability reporting for security).
