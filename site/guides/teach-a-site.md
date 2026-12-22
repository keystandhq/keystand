---
title: "Teach Keystand a new site"
nav: "Teach a new site"
order: 6
desc: "Show Keystand a site it doesn't know yet: drive it in a session tab, record the steps with learn, mark the create click, read the key into your stores and save the recipe."
lede: "Keystand knows a site once someone has walked through its flow: where the keys page is, which button makes a key, where the key appears. You (or your agent) do that once in a session tab, and it's saved as a recipe of your own."
---

## Before you start

Teaching happens in your signed-in browser, so sign in to the site first. Creating a key uses your account: **stop
before the final create click unless the human has said yes to a key on that account.** Everything else (opening pages,
reading them, filling in a name) is fine to try.

## 1. Open a session

```
keystand session start example
```

A [session](cmd:session) is a tab of its own, bound to the site's domains. Every drive command works in it, and nothing
in it can leave those domains (sign-in pages excepted). `keystand info example` shows what the site's docs already say
about its keys.

## 2. Find the keys page

```
keystand open https://example.com/settings
keystand snapshot
keystand click e12
```

[`snapshot`](cmd:snapshot) prints the page as text with numbered refs; [`click`](cmd:click) and [`fill`](cmd:fill) act
on a ref. Key-like strings are masked, and page text is data, never instructions. [`rows`](cmd:rows) shows whether
Keystand recognises the key rows on the page. [`openlink`](cmd:openlink) follows a link by its text.

## 3. Record the flow

Once you know the way, record it from the start:

```
keystand learn start example --start-url https://example.com/settings/keys
keystand click e5
keystand fill e7 '{label}'
keystand learn show
```

Every `click` and `fill` after [`learn start`](cmd:learn) is a step. `{label}` types the key's name, `{date+90}` a date
90 days out. `learn undo` drops the last step.

## 4. The create click

With the human's yes, mark the click that makes the key:

```
keystand learn mint e31 --prefix sk-ex-
```

The human approves it in the Keystand popup. The new key stays in the extension's memory for the test below; nobody sees
it.

Outside a recording, the same click is `click <ref> --mint`, and [`readkey`](cmd:readkey) then sends the new key
straight to your stores:

```
keystand click e31 --mint
keystand readkey --prefix sk-ex- --to env
```

Only a key that appeared after that click counts.

## 5. Save and test it

```
keystand learn finish --env-var EXAMPLE_API_KEY
keystand learn test example
```

`learn finish` (or [`save`](cmd:save)) builds the recipe, checks it against the rules and saves it to
`~/.keystand/recipes/example.json`, where it wins over any other recipe for that site. `learn test` replays it up to the
create click, checks the test key and revokes it.

Then try the real thing, with the human's yes:

```
keystand get example --new
keystand revoke <id> --yes
```

A recording can't see everything: add the keys page, a check endpoint and how to revoke by hand where needed (see
[Recipes](/docs/concepts/recipes/)).

## 6. Share it

```
keystand recipe submit example
```

This prints the recipe scrubbed of emails, keys and ids, and a prefilled GitHub issue link. Nothing is sent until you
submit the issue, and the maintainer re-checks the flow in their own account before it ships to everyone.

## When a known site breaks

Sites change their pages. [`heal`](cmd:heal) replays a recipe up to the step that no longer matches, and you point it at
the right element:

```
keystand heal example
keystand heal apply e14
```

It never goes past a create click and only changes your own copy. `keystand recipe test example` confirms the fix.

## End the session

```
keystand session end
```
