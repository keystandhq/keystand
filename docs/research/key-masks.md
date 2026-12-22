# Key masks: how sites show existing keys, and matching them to local copies

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

Research for **discover and link** (v2 plan, Phase 4): `discover` records keys that already exist on a site (no value,
only what the keys page or list API shows), and the `where` scanner's local copies are matched to those rows so they can
be tracked, linked and rotated. This doc owns the **data and matching** side: what sites show (§1), the shapes that come
out of it (§2), how a local value is graded against a row (§3), what is stored (§4), how a display is parsed (§5), what
goes wrong (§6), a **key pattern catalog** that identifies any key found locally (§7), and the sites where matching from
the page is impossible and what to do instead (§8). UX and decision branches are another agent's.

Fixtures, checked by a reference implementation (research code, not shipped):

```
tests/fixtures/masks/patterns.seed.json   62 key types, 39 sites (the §7 seed catalog)
tests/fixtures/masks/vectors.json         27 parse/fit vectors + 12 grading cases
tests/fixtures/masks/reference.ts         (the TS copy of the Python reference; used as the masks tests' oracle)
```

No key values appear anywhere: vectors describe values as `{prefix, head, tail, len, fill}` specs that the test expands
into obviously fake strings (`fake0fake0…`, `feedface0…`), like `tests/recordings`. Displays in this doc are made up in
the shape each site uses, except AWS's documented example id.

Confidence marks: **V** = read in official docs/API reference or seen live by Keystand (recipes' `verified` notes);
**O** = observed live by Keystand; **U** = unverified (memory, third-party posts, inference). Research date 2026-12-05.

## 1. Catalog: how 39 providers show existing keys

"Page" is what the dashboard's keys list shows for an existing key; "API" is a list endpoint (usually needing an
admin/management key, so for discover it is an option, not the default). "Once" = the full value is shown only at
creation. Regexes are anchored (`fullmatch`); the full set with lengths, alphabets and env vars is in
`patterns.seed.json`. GL = gitleaks rule (MIT), TH = format facts from a trufflehog detector (AGPL: cited, regex
re-authored), docs = provider docs.

### 1.1 AI / model APIs

| provider             | format (regex)                                                                                                                             | page display                                                                                                                          | list API (fields)                                                                                                                                                                                                                                                                                     | once                                                | conf. / source                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OpenAI**           | `sk-proj-…T3BlbkFJ…` (also `sk-svcacct-`, `sk-admin-`; legacy `sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}`), ~132–164 chars, base64url (GL) | `sk-…abcd`-style short form (U)                                                                                                       | `GET /v1/organization/projects/{id}/api_keys` (admin key): `id` (`key_…`), `name`, `redacted_value` (`sk-abc...def`: head+tail, ASCII `...`), `created_at`, `last_used_at`, `owner` (V)                                                                                                               | yes (V)                                             | API V, page U. [list](https://developers.openai.com/api/reference/resources/organization/subresources/projects/subresources/api_keys/methods/list), [help](https://help.openai.com/en/articles/4936850) |
| **Anthropic**        | `sk-ant-api03-[A-Za-z0-9_-]{93}AA` (108); admin `sk-ant-admin01-…AA` (GL)                                                                  | same hint style as API (U)                                                                                                            | `GET /v1/organizations/api_keys` (admin key): `id` (`apikey_…`), `name`, `partial_key_hint` = prefix + 3 + `...` + last 4 (`sk-ant-api03-A1B...zzAA`), `created_at`, `created_by`, `expires_at`, `status`, `scope.workspace_id` (V)                                                                   | yes (U)                                             | V. [list-api-keys](https://platform.claude.com/docs/en/api/admin-api/apikeys/list-api-keys)                                                                                                             |
| **Google AI Studio** | standard `AIza[0-9A-Za-z_-]{35}` (39, GL); new "auth keys" `AQ.…` (length undocumented, U)                                                 | AI Studio: name, key type, restriction labels, copy button; Cloud console "Show key" = **FULL_VALUE** (U)                             | Cloud API Keys API `keys.list` (`uid`, `displayName`, restrictions) and `getKeyString` (full value) (U)                                                                                                                                                                                               | no for AIza (U)                                     | mixed. [api-key](https://aistudio.google.com/docs/api-key.md.txt), [AQ. report](https://dev.to/rapls/i-created-a-gemini-api-key-and-got-aq-instead-of-aiza-3dp3)                                        |
| **Groq**             | `gsk_[A-Za-z0-9]{52}` (56, TH)                                                                                                             | names; masked column unknown (U)                                                                                                      | none found                                                                                                                                                                                                                                                                                            | yes                                                 | format V, display U. console.groq.com/keys                                                                                                                                                              |
| **Mistral**          | 32 base62, **no prefix** (U; a prefixed "v2" format reportedly exists)                                                                     | type, workspace, last used, expiry (V); hint U                                                                                        | `GET /v1/admin/api-keys`: `key_id` (UUID), `name`, `hidden_key` (`ABCd...Wx1Y`, head 4 + tail 4), `created_at`, `expiration_date`, `last_used`, `workspace_id` (V); can filter by last 4                                                                                                              | yes (V)                                             | API V. [admin api-keys](https://docs.mistral.ai/api/endpoint/beta/admin/api-keys)                                                                                                                       |
| **Cohere**           | 40 base62, no prefix (GL, context-anchored)                                                                                                | unknown (U)                                                                                                                           | none                                                                                                                                                                                                                                                                                                  | U                                                   | low. recipe notes                                                                                                                                                                                       |
| **Together AI**      | `tgp_v1_…` (recipe guess, **unconfirmed**); legacy 64 hex                                                                                  | **NAME_ONLY**: Name, Last seen, Status, "Deprecated" badge (V)                                                                        | none                                                                                                                                                                                                                                                                                                  | yes (V)                                             | [api-keys](https://docs.together.ai/docs/api-keys-authentication)                                                                                                                                       |
| **Fireworks**        | `fw_[A-Za-z0-9]{20,40}` (TH)                                                                                                               | U                                                                                                                                     | `GET /v1/accounts/{a}/users/{u}/apiKeys`: `keyId`, `displayName`, `prefix` (first chars), `createTime`, `expireTime`, `lastUsed` (V)                                                                                                                                                                  | yes (V)                                             | [list-api-keys](https://docs.fireworks.ai/api-reference/list-api-keys)                                                                                                                                  |
| **Replicate**        | `r8_[A-Za-z0-9]{37}` (40, docs: "40 chars, always r8_")                                                                                    | historically full token + copy (U)                                                                                                    | none                                                                                                                                                                                                                                                                                                  | U (maybe no)                                        | format V. [api-tokens](https://replicate.com/docs/topics/security/api-tokens)                                                                                                                           |
| **Hugging Face**     | `hf_[A-Za-z]{34}` (37, letters only, GL); org `api_org_`                                                                                   | **HEAD_TAIL** "first and last few characters, with … in between" (Unicode `…`; counts U); no copy, "Invalidate and refresh" (V forum) | none; introspect `GET /api/whoami-v2` returns the token's own `displayName`, role (U)                                                                                                                                                                                                                 | yes                                                 | [forum](https://discuss.huggingface.co/t/cant-view-or-copy-access-token/149346)                                                                                                                         |
| **ElevenLabs**       | `sk_[a-f0-9]{48}` (51, TH)                                                                                                                 | U (`sk_…1a2b`-style tail from a mirror, U); row menu "Copy Key ID" = HASH_ID (O)                                                      | service accounts: `GET /v1/service-accounts/{id}/api-keys`: `name`, `hint`, `key_id`, `hashed_xi_api_key`, `permissions`, `is_disabled`, `expires_at_unix` (V); hint format undocumented                                                                                                              | yes (V)                                             | [list](https://elevenlabs.io/docs/api-reference/service-accounts/api-keys/list)                                                                                                                         |
| **Deepgram**         | 40 `[a-z0-9]`, no prefix (TH; recipe says hex)                                                                                             | U                                                                                                                                     | `GET /v1/projects/{id}/keys`: `api_key_id`, `comment` (name), `scopes`, `created`; no partial value (V)                                                                                                                                                                                               | yes (U)                                             | [keys/list](https://developers.deepgram.com/reference/manage/keys/list)                                                                                                                                 |
| **AssemblyAI**       | 32 `[a-z0-9]`, no prefix (TH)                                                                                                              | sources conflict: partly hidden with reveal vs shown once (U)                                                                         | none                                                                                                                                                                                                                                                                                                  | U                                                   | low                                                                                                                                                                                                     |
| **DeepSeek**         | `sk-[a-f0-9]{32}` (35; TH, narrowed to hex)                                                                                                | **HEAD_TAIL** `sk-xxxxx*****xxxx` + Name, **Tracking ID**, Created, Last used (O, recipe notes; x = placeholders)                     | none                                                                                                                                                                                                                                                                                                  | yes (U)                                             | O. recipes/deepseek.json                                                                                                                                                                                |
| **OpenRouter**       | `sk-or-v1-[a-f0-9]{64}` (73, TH)                                                                                                           | **LABEL_PLUS_TAIL** `Name(abc)`, abc = last 3 of the key (O, full lifecycle run)                                                      | `GET /api/v1/keys` (management key): `hash`, `name`, `label` (masked: `sk-or-v1-0a1...2b34`), `disabled`, `limit`, `usage`, `created_at`, `updated_at`, `expires_at`, `last_used_at`, `workspace_id`; `GET /api/v1/key` (introspect) returns `label` (V). Whether `hash` = SHA-256(key) is unverified | yes                                                 | [list-api-keys](https://openrouter.ai/docs/api/api-reference/api-keys/list-api-keys)                                                                                                                    |
| **z.ai / Zhipu**     | `{32 hex id}.{16 char secret}` (structure V from SDK; lengths O)                                                                           | masked id (`feed...face` style) and the row key `data-row-key` = the **id** (O, `tests/recordings/zai-dotted.json`)                   | none public                                                                                                                                                                                                                                                                                           | yes (O)                                             | [bigmodel http](https://docs.bigmodel.cn/cn/guide/develop/http/introduction)                                                                                                                            |
| **Luma AI**          | `luma-api-…` (length undocumented)                                                                                                         | **PREFIX_HEAD(7)** `luma-api-` + 7 chars + `**********` (O, full lifecycle run)                                                       | none                                                                                                                                                                                                                                                                                                  | yes (V: "shown exactly once, server stores a hash") | [faq](https://docs.agents.lumalabs.ai/guides/faq/index.md)                                                                                                                                              |
| **Pinecone**         | `pcsk_{5–6 char label}_{63 base62}` (74–75, TH)                                                                                            | "partial values" (shape U, probably `pcsk_<label>_` + mask)                                                                           | Admin `GET /admin/projects/{id}/api-keys`: `id` (UUID), `name`, `roles`, `created_at`; CLI `pc api-key list` (V)                                                                                                                                                                                      | yes (V)                                             | [manage-api-keys](https://docs.pinecone.io/guides/projects/manage-api-keys)                                                                                                                             |

### 1.2 Search, scraping, email, messaging

| provider      | format                                                                                              | page display                                                                                           | list API                                                                                                                                                                       | once            | conf. / source                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | --------------------------------------------------------------------------------------------------------- |
| **Tavily**    | `tvly-` (new `tvly-dev-` / `tvly-prod-`), length undocumented                                       | U (reveal/copy believed)                                                                               | enterprise key generator only                                                                                                                                                  | U               | prefix V. [generate-keys](https://docs.tavily.com/documentation/enterprise/generate-keys)                 |
| **Exa**       | opaque, likely UUID (U)                                                                             | conflicting (eye icon vs shown once)                                                                   | `GET admin-api.exa.ai/team-management/api-keys` (service key): `id` **is the full secret** ("despite the field name"), `publicId`, `name`, limits (V)                          | U               | [list-api-keys](https://exa.ai/docs/reference/team-management/list-api-keys)                              |
| **Firecrawl** | `fc-` + 32 hex (U); older UUIDs                                                                     | copy button suggests FULL_VALUE (U)                                                                    | none                                                                                                                                                                           | probably no (U) | [dashboard](https://docs.firecrawl.dev/dashboard)                                                         |
| **Resend**    | `re_[base58]{8}_[base58]{24}` (36, TH)                                                              | name, permission, domain, last used (V); token column `re_XXXXXXXX…` (U)                               | `GET /api-keys`: `id` (UUID), `name`, `created_at`, `last_used_at`; no partial (V)                                                                                             | yes (V)         | [list](https://resend.com/docs/api-reference/api-keys/list-api-keys)                                      |
| **SendGrid**  | `SG.{22}.{43}` (69, `[A-Za-z0-9_-]`)                                                                | Name, **API Key ID** (V); secret never                                                                 | `GET /v3/api_keys`: `api_key_id`, `name`; scopes per key (V). API Key ID = the 22-char middle segment (widely relied on, **U**)                                                | yes (V)         | [api-keys](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/api-keys)                         |
| **Twilio**    | API key SID `SK[0-9a-f]{32}` (GL) + 32-char secret; Account SID `AC[0-9a-f]{32}`; auth token 32 hex | keys list: friendly name, **SID in full** (ID_VISIBLE), type, created; auth token masked with Show (U) | `GET /2010-04-01/Accounts/{AC}/Keys.json`: `sid`, `friendly_name`, `date_created` (V)                                                                                          | secret yes (V)  | [keys-in-console](https://www.twilio.com/docs/iam/api-keys/keys-in-console)                               |
| **Postmark**  | server/account tokens are UUIDs                                                                     | **FULL_VALUE** with copy (V)                                                                           | Account API `GET /servers` includes `ApiTokens` (U)                                                                                                                            | no              | [article 1008](https://postmarkapp.com/support/article/1008-what-are-the-account-and-server-api-tokens)   |
| **Mailgun**   | new `[a-f0-9]{32}-[a-f0-9]{8}-[a-f0-9]{8}` (50); legacy `key-[a-f0-9]{32}` (GL)                     | description, role, created/expiry, **Key ID** (shape U)                                                | `GET /v1/keys`: `id`, `description`, `role`, `created_at`, `expires_at`, `is_disabled`; no secret (V). Key ID = **last two segments of the value** (V from one worked example) | yes             | [get-v1-keys](https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/keys/get-v1-keys) |
| **Slack**     | `xoxb-{10–13 digits}-{10–13 digits}-{24}`, `xoxp-…`, `xapp-1-…` (GL)                                | **FULL_VALUE** on OAuth & Permissions; app tokens revealed on click (U, high)                          | none for tokens; `auth.test` introspect → team/user/bot ids                                                                                                                    | no              | gitleaks                                                                                                  |

### 1.3 Payments, dev platforms, infra

| provider        | format                                                                                                                                                         | page display                                                                                                                                                                             | list API                                                                                                                                                                                                                                                    | once                                    | conf. / source                                                                                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stripe**      | `sk_live_` / `sk_test_` / `rk_live_` / `rk_test_` / `pk_live_` + base62, 24–247 (bodies ~99 now)                                                               | Standard and Restricted key lists with name, note, expiry; "Reveal live key" only for Stripe-generated keys; test keys revealable; publishable full (V); token column shape `…last4` (U) | none public                                                                                                                                                                                                                                                 | live keys you create: yes; test: no (V) | [keys](https://docs.stripe.com/keys), [restricted](https://docs.stripe.com/keys/restricted-api-keys)                                                                  |
| **GitHub PATs** | classic `ghp_[A-Za-z0-9]{36}` (40, last 6 = CRC32); fine-grained `github_pat_\w{82}` (93) (GL)                                                                 | **NAME_ONLY**: note, scopes/repos, "Last used within…", "Expires on…"                                                                                                                    | org admins: `GET /orgs/{org}/personal-access-tokens`: `id`, `token_name`, `token_expires_at`, `token_last_used_at`; nothing for your own classic PATs                                                                                                       | yes                                     | [managing PATs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)                                  |
| **Vercel**      | since 2026-02: `vcp_` personal, `vci_`, `vca_`, `vcr_`, `vck_`; legacy 24 base62                                                                               | name, scope, expiry, last active; no value (V)                                                                                                                                           | `GET /v6/user/tokens`: `id`, `name`, `prefix`, **`suffix`** (last chars), `scopes`, `createdAt`, `activeAt`, `expiresAt`, `revokedAt`, `leakedAt` (V)                                                                                                       | yes (V)                                 | [list-auth-tokens](https://vercel.com/docs/rest-api/authentication/list-auth-tokens), [changelog](https://vercel.com/changelog/new-token-formats-and-secret-scanning) |
| **Netlify**     | `nfp_[A-Za-z0-9_]{36}` (40; also `nfc_`, `nfo_`, `nfu_`, `nfb_`); legacy 40–46 no prefix                                                                       | **NAME_ONLY** (U)                                                                                                                                                                        | none                                                                                                                                                                                                                                                        | yes (U)                                 | [format change](https://answers.netlify.com/t/change-to-the-netlify-authentication-token-format/106146)                                                               |
| **Supabase**    | `sb_secret_…` / `sb_publishable_…` (22 random + 8 checksum); legacy anon/service_role **JWTs** (`eyJ…`); PATs `sbp_` + 40                                      | secret: **PREFIX_HEAD(5)** `sb_secret_Fk7Qz••••••••` with reveal (U, from a snapshot); publishable and legacy JWTs FULL_VALUE                                                            | `GET /v1/projects/{ref}/api-keys`: `id`, `type`, `prefix`, `name`, `hash`, `inserted_at`, `updated_at`; `?reveal=true` returns `api_key` (V)                                                                                                                | no (reveal with permission)             | [api-keys](https://supabase.com/docs/guides/api/api-keys)                                                                                                             |
| **Cloudflare**  | since 2026-04: `cfut_` (user), `cfat_` (account), `cfk_` (global), + 40 base62 + 8 hex checksum (53); legacy 40 `[A-Za-z0-9_-]`; legacy global key 37 hex (GL) | **NAME_ONLY** + permissions, resources, status, last used                                                                                                                                | `GET /user/tokens` (and `/accounts/{id}/tokens`): `id`, `name`, `status`, `issued_on`, `modified_on`, `last_used_on`, `expires_on`, `policies`, `token_prefix`, `token_suffix` (last 4) (V); `GET /user/tokens/verify` returns the calling token's `id` (V) | yes (V; O: `cfut_` minted live)         | [token-formats](https://developers.cloudflare.com/fundamentals/api/get-started/token-formats/), [R2 tokens](https://developers.cloudflare.com/r2/api/tokens/)         |
| **AWS IAM**     | access key id `(AKIA\|ASIA)[A-Z2-7]{16}` (20, GL) + 40-char secret                                                                                             | **ID_VISIBLE**: full access key id, description, status, created, last used (time, service, region)                                                                                      | `aws iam list-access-keys`: `AccessKeyId`, `Status`, `CreateDate`; `get-access-key-last-used` (V)                                                                                                                                                           | secret yes                              | [access keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html)                                                                       |
| **Algolia**     | App ID `[A-Z0-9]{10}`; keys 32 `[a-z0-9]` (GL, context-anchored)                                                                                               | **FULL_VALUE** (search, write; admin behind an eye) (U, high)                                                                                                                            | `GET /1/keys`: `value` (full), `description`, `acl`, `validity`, `createdAt`                                                                                                                                                                                | no                                      | [rest api](https://www.algolia.com/doc/rest-api/search/#list-api-keys)                                                                                                |
| **Sentry**      | user `sntryu_[a-f0-9]{64}` (71); org `sntrys_eyJ…_{43}` (base64 JSON payload with org + region) (GL, docs)                                                     | **TAIL**: last characters only (V for org tokens)                                                                                                                                        | `GET /api/0/api-tokens/`, `/organizations/{org}/org-auth-tokens/` (fields incl. `tokenLastCharacters`, `dateLastUsed`: U)                                                                                                                                   | yes                                     | [token-formats](https://docs.sentry.io/security-legal-pii/security/token-formats/)                                                                                    |
| **PostHog**     | personal `phx_[A-Za-z0-9_]{43,48}` (TH); project `phc_…` is public                                                                                             | **PREFIX_TAIL** `phx_***1234` (docs); org table "Masked value", Last used, Created (V)                                                                                                   | `GET /api/personal_api_keys/`: `id`, `label`, `mask_value`, `created_at`, `last_used_at`, `scopes` (U)                                                                                                                                                      | yes (V)                                 | [personal-api-keys](https://posthog.com/docs/api/personal-api-keys)                                                                                                   |
| **Linear**      | `lin_api_[A-Za-z0-9]{40}` (48, GL)                                                                                                                             | **NAME_ONLY**: label, created, scopes (U)                                                                                                                                                | GraphQL `apiKeys`: `id`, `label`, `createdAt` (U)                                                                                                                                                                                                           | yes (U)                                 | [api-and-webhooks](https://linear.app/docs/api-and-webhooks)                                                                                                          |
| **Notion**      | `ntn_` + 11 digits + 35 base62 (50, GL); legacy `secret_` + 43                                                                                                 | masked with **Show** + copy → FULL_VALUE on demand                                                                                                                                       | none                                                                                                                                                                                                                                                        | no                                      | [credential security](https://developers.notion.com/guides/authorization/credential-security)                                                                         |

Summary of what the page alone gives:

- **Mask evidence on the page**: Luma, DeepSeek, Hugging Face, OpenRouter (label + 3), Supabase, PostHog, Sentry, z.ai,
  Anthropic/OpenAI/Mistral (likely; their APIs certainly).
- **A value-derived id on the page**: AWS, Twilio, z.ai (row key), Mailgun, SendGrid (U).
- **Names only**: GitHub, Vercel, Netlify, Linear, Cloudflare, Together, Deepgram, Groq (U), Resend (U).
- **Full value on the page** (hazard; §6): Algolia, Postmark, Slack, Notion (Show), Supabase publishable and legacy
  JWTs, Stripe test keys, Google Cloud console, Replicate/Firecrawl/Tavily (U).
- **List APIs that return a mask**: OpenAI, Anthropic, Mistral, OpenRouter, Vercel (`suffix`), Cloudflare
  (`token_suffix`), Fireworks (`prefix`), ElevenLabs (`hint`), PostHog (`mask_value`, U).

## 2. Mask shape taxonomy

A **display** is the text a keys page (or list API) shows for one existing key. Parsing turns it into
`(shape, prefix, head, tail, segments, maskChar, maskLen)`. `prefix` is the provider's fixed, public prefix (`sk-proj-`,
`luma-api-`); `head` is the visible random characters right after it; `tail` is the visible random characters at the
end. Only `head`, `tail` and any middle segments carry evidence.

| shape                | example display                                                | what it pins down                             | seen at                                                                                                                                                                     |
| -------------------- | -------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PREFIX_ONLY`        | `sk-proj-••••••••` , `sk-…`                                    | nothing (0 bits)                              | some OpenAI views, many "copy" chips                                                                                                                                        |
| `PREFIX_HEAD(h)`     | `luma-api-Fk7Qz2a**********`                                   | first h random chars                          | Luma (h=7, observed), Supabase `sb_secret_Fk7Qz••••` (h=5), Fireworks API `prefix`, Resend (h=8, unverified)                                                                |
| `HEAD(h)`            | `Ab1c…` (no fixed prefix)                                      | first h chars                                 | prefixless keys; rare alone                                                                                                                                                 |
| `TAIL(t)`            | `••••1ab2`                                                     | last t chars                                  | Sentry org/user tokens ("last characters")                                                                                                                                  |
| `PREFIX_TAIL(t)`     | `sk-…wXyZ`, `phx_***1a2B`, `cfut_…1a2b`                        | last t chars                                  | PostHog (docs), Vercel and Cloudflare list APIs (`prefix`+`suffix`), OpenAI/Stripe pages (unverified)                                                                       |
| `HEAD_TAIL(h,t)`     | `sk-ant-api03-A1B...zzAA`, `sk-ab12c*****f9e2`, `ABCd...Wx1Y`  | first h and last t                            | Anthropic API (3,4), DeepSeek page (5,4, observed), Mistral API (4,4), OpenAI API `redacted_value`, OpenRouter API `label` (3,4), Hugging Face page (`…`), z.ai (of the id) |
| `MULTI`              | `sk-ab**cd**wxyz`                                              | several visible segments in order             | rare; supported by the parser                                                                                                                                               |
| `LABEL_PLUS_TAIL(t)` | `ci-runner(3f9)`                                               | label + last t                                | OpenRouter (t=3)                                                                                                                                                            |
| `ID_VISIBLE`         | `AKIA` + 16 chars (AWS docs example `AKIA` `IOSFODNN7EXAMPLE`) | a non-secret id that is **part of the value** | AWS access key id, Twilio `SK…` sid, z.ai row key (`{id}` of `{id}.{secret}`), SendGrid API Key ID (`SG.<id>.…`, unverified), Mailgun Key ID (last two segments)            |
| `HASH_ID`            | a UUID / `key_abc` / `apikey_01…`                              | nothing about the value; identifies the row   | Cloudflare token id, OpenAI `key_…`, Anthropic `apikey_…`, Mistral `key_id`, Deepgram `api_key_id`, ElevenLabs "Copy Key ID", Virlo React key                               |
| `NAME_ONLY`          | `production`                                                   | nothing                                       | GitHub PATs, Vercel and Cloudflare pages, Netlify, Linear, Together, Deepgram, Groq (unverified)                                                                            |
| `NONE`               | (row not listed / page shows no keys)                          | nothing                                       | single-key accounts (Tavily default key), "key hidden" sites                                                                                                                |
| `FULL_VALUE`         | the whole key in the DOM                                       | everything; **a hazard, not a mask**          | Algolia, Postmark, Slack app pages, Supabase publishable + legacy JWTs, Stripe test keys, Google Cloud "Show key", Notion (Show)                                            |

A row can carry two shapes at once: e.g. ElevenLabs `HEAD_TAIL` display plus a `HASH_ID`; z.ai a masked display plus an
`ID_VISIBLE` row key. Store both; the stronger one wins in matching.

### Mask characters and what they count

| glyph                                                   | where seen                                                           | count meaningful?                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `*` (U+002A)                                            | Luma (`**********`), DeepSeek (`*****`)                              | no: a fixed-width run, not one star per hidden char                                 |
| `•` (U+2022), `●` (U+25CF), `·` (U+00B7), `∙`, `◦`, `⋅` | Virlo (`••••`), React/MUI password-style chips                       | no                                                                                  |
| `...` (3+ ASCII dots)                                   | Anthropic API `partial_key_hint`, OpenAI `redacted_value`, z.ai list | no (stands for "some")                                                              |
| `…` (U+2026)                                            | Keystand's own hints, many dashboards                                | no                                                                                  |
| `x`/`X` runs                                            | doc placeholders (`sk-xxxxx*****xxxx`), a few UIs                    | only when the key type declares `display.xIsMask` (x is a valid key char otherwise) |

Rule: **a mask run stands for ≥ 1 hidden character, count unknown**, unless the key type's `display.maskCountExact` is
true (none of the providers below are confirmed to do this). Mixed adjacent glyphs (`…****`) are one run. Whitespace and
zero-width characters next to a run are dropped (the prefix and the dots often sit in separate DOM nodes).

## 3. Matching model

Inputs: a local **candidate** `V` (a value the `where` scanner found: `.env`, store listing, shell or git history, rc
file), identified to a key type by the pattern catalog (§7); and the **site rows** `R` of the same site and key type,
each with `display`, `siteLabel`, `created`, `lastUsed`, `expiresAt`, `siteKeyId`, `status`. Values are held in memory
only for the duration of the comparison.

### 3.1 Evidence types

| evidence              | when available                                                                                                                                                                                                                                                                                                                             | strength                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `fingerprint`         | the row is a key Keystand made (ledger has HMAC fingerprint) and `HMAC(salt, V)` equals it                                                                                                                                                                                                                                                 | decisive (EXACT)                                                                                            |
| `site-id`             | the row id is **derivable from the value**: AWS access key id (`AKIA…` is the public half of the pair), z.ai `{32-hex id}.{secret}`, Twilio `SK…` sid (the API key's username), Mailgun Key ID (last two segments of the value), SendGrid `SG.<keyId>.<secret>` (unverified), Cloudflare R2 (id = token id, secret = SHA-256 of the token) | decisive when the derived id has ≥ 64 bits and equals the row's id (EXACT); identity only, not validity     |
| `mask-fit`            | the row has a display with head/tail/segments                                                                                                                                                                                                                                                                                              | `b` bits, see 3.2                                                                                           |
| `label`               | the local copy carries a name (a vault item name, a `# comment` above the line, a store secret name) and it equals the row's `siteLabel` after normalising (case, `-`/`_`/space)                                                                                                                                                           | tiebreak only; never raises a grade by itself, because names repeat across rotations                        |
| `time`                | `created` on the row vs. the earliest time the value is seen locally (first git commit containing it, shell history timestamp, store version `createdAt`, file mtime as the weakest)                                                                                                                                                       | consistency check; a value seen locally **before** the key existed is a conflict                            |
| `usage`               | `lastUsed` on the row vs. where the value lives (a CI secret, a running app's `.env`)                                                                                                                                                                                                                                                      | weak; shown to the human, never used to pick                                                                |
| `status`              | the row is `revoked`/`expired`/`disabled`                                                                                                                                                                                                                                                                                                  | not a grade input; the match is reported with "fits a dead key"                                             |
| `introspect` (opt-in) | calling the provider's own check endpoint with `V` returns something comparable: Cloudflare `/user/tokens/verify` returns the token **id**; Hugging Face `/api/whoami-v2` returns the token's **display name**; OpenRouter `/api/v1/key` returns its **label**                                                                             | `site-id` or `label` strength; only to the recipe's `check` domain, never during `discover`, off by default |

### 3.2 Visible bits

Only random characters count. For a parsed display:

```
b = (len(head) + len(middle segments) + len(tail) - fixed) × log2(|alphabet|)
```

- **checksums still count** (GitHub `ghp_` last 6, Supabase last 8, Cloudflare `cfut_` last 8 hex): for two different
  keys they differ like random chars, but they are counted in _their_ alphabet (Cloudflare's tail is hex, 4 bits a char,
  not base62);
- the **prefix carries 0 bits** (every key of that type has it), and so do structural constants: Anthropic keys end in
  `AA` (gitleaks: `sk-ant-api03-[A-Za-z0-9_-]{93}AA`), so a tail of `zzAA` gives 2 random chars, not 4; OpenAI's
  `T3BlbkFJ` marker inside `sk-proj-…` keys is constant if it ever shows; Notion `ntn_` is followed by 11 digits (digits
  only: 3.32 bits each);
- `|alphabet|`: hex 16 (4 bits), lower36 (5.17), base32 upper (5), letters 52 (5.70), base62 (5.95), base64url 64 (6);
- a case-folded display (the site lowercases or uppercases what it shows, or the font makes `l`/`I` indistinguishable
  and we compare folded) uses the folded alphabet: base62 → 36 (5.17 bits).

| display                      | key type                                          | visible random      | bits                                                        |
| ---------------------------- | ------------------------------------------------- | ------------------- | ----------------------------------------------------------- |
| `sk-proj-••••`               | OpenAI project                                    | 0                   | 0                                                           |
| `ci-runner(3f9)`             | OpenRouter page, hex tail                         | 3 hex               | 12.0                                                        |
| `cfut_…1a2b`                 | Cloudflare API suffix (inside the 8-hex checksum) | 4 hex               | 16.0                                                        |
| `phx_***1a2B`                | PostHog, base62 tail                              | 4                   | 23.8                                                        |
| `sk-or-v1-0a1...2b34`        | OpenRouter API `label`                            | 7 hex               | 28.0                                                        |
| `sk-ant-api03-A1B...zzAA`    | Anthropic                                         | 3 + 2 (AA constant) | 30.0 (base64url)                                            |
| `luma-api-Fk7Qz2a**********` | Luma                                              | 7 base62            | 41.7                                                        |
| `sk-ab12c*****f9e2`          | DeepSeek, hex                                     | 9 hex               | 36.0                                                        |
| `AKIA` + 16 base32           | AWS id (ID_VISIBLE)                               | 16 base32           | 80 nominal; count 64 (the leading chars encode the account) |
| `feed...face`                | z.ai (the 32-hex id masked to 4+4)                | 8 hex               | 32                                                          |

### 3.3 False-match probability

If `V` is **not** the key behind row `R`, and the key's random part is uniform, `V` fits `R` by chance with probability
`p = 2^-b` (the mask agrees on `b` bits). With `N` distinct local candidates of this key type and `M` site rows, the
expected number of false fits is

```
E_false ≈ N × M × 2^-b         (union bound; exact enough for E_false ≪ 1)
```

Examples: `N = 20` local values, `M = 10` rows:

- `b = 12` (OpenRouter last 3): `E = 200 / 4096 = 0.049`: one wrong pairing in ~20 scans. Not enough alone.
- `b = 16` (hex last 4): `E = 0.0031`.
- `b = 23.8` (base62 last 4): `E = 1.4e-5`.
- `b = 30` (Anthropic hint): `E = 1.9e-7`.
- `b = 41.7` (Luma head 7): `E = 6e-11`.

Uniqueness: build the bipartite fit graph between the `N` distinct values (dedupe copies of the same value by HMAC
fingerprint first; ten `.env` files holding one key are one candidate with ten places) and the `M` rows. A pair `(V, R)`
is **unique both ways** when `V` fits only `R` and `R` is fitted only by `V`.

### 3.4 Grades and exact thresholds

Evaluated per (candidate, row) pair, first rule that applies wins:

1. **EXACT**: `fingerprint` equal, or `site-id` derived from `V` (≥ 64 bits) equals the row's id.
2. **NONE**: `V` fits no row of its key type on this account (report "a key Keystand can't place": another account, a
   deleted key, or a site that shows no masks).
3. **AMBIGUOUS**: `V` fits ≥ 2 rows, or the row is fitted by ≥ 2 distinct values. List the candidates; `label` and
   `time` may be shown as hints but never auto-pick.
4. **CONFLICT**: unique both ways, but hard evidence disagrees: the value is seen locally (git commit, history
   timestamp, store version) more than 48 h **before** the row's `created`; or a `site-id` / `introspect` id derived
   from `V` differs from the row's id; or the row's `siteKeyId` is value-derived and differs. Link refuses; the human
   sees both facts.
5. **STRONG**: unique both ways, `b ≥ 20` and `N × M × 2^-b ≤ 1e-4`, no soft conflict.
6. **PROBABLE**: unique both ways but the bit test fails (e.g. OpenRouter `label(last3)`, hex last 4 with many
   candidates), or STRONG with a soft conflict (file mtime earlier than `created` − 48 h: mtimes are rewritten by
   checkouts and copies, so this is soft; `label` disagreement where both sides have one).

The `N × M` term makes the bar rise with the haystack: `b ≥ 20` for `N × M ≤ 100`, `b ≥ 23.3` at 1,000, `b ≥ 26.6` at
10,000 (the "≈ 24 bits" rule of thumb for a typical laptop). Base62 last-4 (23.8 bits) is STRONG up to `N × M ≈ 1,450`.

What each grade allows: EXACT and STRONG → `link` without `--include-unconfirmed`, places listed as `display` certainty
in `where`; PROBABLE → link only with explicit confirmation naming the row (`--yes <siteLabel>`), never rotate/revoke
without link; AMBIGUOUS / CONFLICT / NONE → no link; list. Link's confidence stays `strong` at most (never `certain`;
that comes only from a creation diff), as the v2 plan says.

### 3.5 Worked examples (one per shape)

- **PREFIX_HEAD (Luma)**: row `luma-api-Fk7Qz2a**********`; local `.env` has `luma-api-Fk7Qz2a…` (fits); another project
  has `luma-api-Pq81…` (does not). `b = 7 × 5.95 = 41.7`; `N = 2`, `M = 3`: `E = 6 × 2^-41.7 ≈ 2e-12` → **STRONG**.
- **PREFIX_TAIL (PostHog)**: rows `phx_***wXyZ`, `phx_***a1B2`; a value ending `wXyZ` fits one row; `b = 23.8`, `N = 4`,
  `M = 2`: `E = 8 × 6.8e-8 = 5e-7 ≤ 1e-4` → **STRONG**.
- **HEAD_TAIL (Anthropic)**: row `sk-ant-api03-A1B...zzAA`; `b = (3 + 2) × 6 = 30`; one fit → **STRONG**. If git history
  shows that value committed 10 days before the row's `created_at` → **CONFLICT**.
- **HEAD_TAIL hex (DeepSeek)**: `sk-ab12c*****f9e2`, 9 hex = 36 bits → **STRONG** when unique.
- **TAIL hex**: 4 hex = 16 bits, `N = 10`, `M = 10`: `E = 100 / 65536 = 1.5e-3 > 1e-4` → **PROBABLE** even when unique.
- **LABEL_PLUS_TAIL (OpenRouter)**: `ci-runner(3f9)`; `b = 12`. Unique fit → **PROBABLE** (with `N × M = 1`:
  `E = 2.4e-4`, still above 1e-4). The label is the site's name, which the local copy usually doesn't carry. Two ways
  up: the management API (`GET /api/v1/keys`) returns each key's `label`, which is a HEAD_TAIL mask
  (`sk-or-v1-0a1...2b34`, 28 bits) → STRONG; or opt-in `introspect` (`GET /api/v1/key` with the local value returns its
  own `label`, compared verbatim to the row's) → EXACT-equivalent for that row.
- **PREFIX_ONLY (OpenAI page with `sk-proj-••••`)**: `b = 0`; every value fits every row → AMBIGUOUS when `M ≥ 2`; with
  `M = 1` and `N = 1` the bit test still fails (`E = 1`) → **PROBABLE** at best, and only if the local value is valid
  (`check`). Fallback: use the list API (OpenAI admin `redacted_value`, which shows head+tail), or `introspect`, or ask
  the human to pick.
- **ID_VISIBLE (AWS)**: console row `AKIA…` (full, 20 chars); local `AWS_ACCESS_KEY_ID` equal → **EXACT** (`site-id`,
  counted as 64 bits). If the local secret doesn't pair with that id, `check` (STS GetCallerIdentity) fails; the match
  is still EXACT for identity, the copy is reported broken.
- **ID_VISIBLE (z.ai)**: key `{32 hex}.{secret}`; the row's `data-row-key`/id is the 32-hex id (128 bits); equal →
  **EXACT**. The masked display alone (`feed...face`, 8 hex = 32 bits) would give STRONG.
- **HASH_ID / NAME_ONLY (Cloudflare, GitHub, Vercel)**: `b = 0` from the page. Cloudflare: opt-in `introspect`
  (`GET /user/tokens/verify` returns `id`) → EXACT against the list API's `id`. GitHub/Vercel/ Netlify: no derivable id
  from the page. Vercel's list API returns `prefix` + `suffix` (PREFIX_TAIL) → normal mask matching. GitHub/Netlify: at
  best PROBABLE by `time` + `label` with human confirmation (§8).
- **Value-derived secrets (Cloudflare R2)**: the R2 Secret Access Key is the SHA-256 hex of the API token value and the
  R2 Access Key ID is the token id (Cloudflare R2 docs). A local R2 credential pair therefore links to a token row by id
  equality (EXACT) and to a local token value by hashing it (EXACT).

## 4. Data model

Nothing below holds a value, a hash of an unlinked value, or a filesystem path. Places stay pointers (project id + VAR,
store + name), as the ledger already does.

### 4.1 Tracked ledger entry (one per site row)

```jsonc
{
  "id": "k_…", // Keystand's id
  "site": "lumalabs",
  "account": "…",
  "profile": "…",
  "siteScope": { "org": "…", "project": "…", "workspace": "…" }, // display names/ids as the site shows them; null when single-tenant
  "managed": false,
  "valueKnown": false,
  "source": "discover",
  "keyType": "luma.api", // pattern catalog id (§7), from the display prefix or the recipe; null if unknown
  "siteLabel": "ci-runner", // the site's name for the key
  "siteKeyId": "…", // the site's own row id when it has one
  "siteKeyIdKind": "site-internal", // or "value-derived" (AWS, Twilio SK, z.ai id, Mailgun): a local value can be compared to it
  "siteRecord": {
    "display": "luma-api-Fk7Qz2a**********", // verbatim, as today
    "mask": { // parsed (§5); recomputable from display + keyType
      "shape": "PREFIX_HEAD",
      "prefix": "luma-api-",
      "head": "Fk7Qz2a",
      "tail": "",
      "segments": ["luma-api-Fk7Qz2a", ""],
      "maskChar": "*",
      "maskLen": 10,
      "maskLenMeaningful": false,
      "caseFolded": false,
      "bits": 41.7,
      "of": "value", // "id" when the site masks the id part (z.ai)
      "parser": 1
    },
    "rowText": "…",
    "rowBy": "display" // as today (revoke identity)
  },
  "created": "2026-11-02T10:31:00Z",
  "createdPrecision": "day", // pages often show dates only
  "lastUsed": "2026-12-04",
  "lastUsedPrecision": "day", // null = "never" shown; absent = not shown
  "expiresAt": null,
  "status": "active", // active | revoked | expired | disabled | gone
  "scopes": ["…"],
  "permsSource": "site",
  "observedAt": "2026-12-05T09:00:00Z", // first discover
  "lastObservedAt": "2026-12-05T09:00:00Z",
  "observedVia": "page", // page | api
  "observedFrom": { "recipe": "lumalabs", "recipeVersion": "…", "engine": 4 }
}
```

Re-discover keys rows by `siteKeyId`, else (`display`, `siteLabel`), else `display` alone when unique; rows that
vanished get `status: "gone"`. When the page and the API disagree, keep both (`siteRecord.display` from the page,
`siteRecord.apiDisplay` from the API) and record which one matched.

### 4.2 Match record (one per candidate × row pair worth keeping)

```jsonc
{
  "entry": "k_…", // the tracked ledger entry
  "candidate": {
    "kind": "env",
    "pointer": { "project": "p_…", "var": "LUMA_API_KEY" }, // or {"store": "1password", "name": "…"}, {"history": "zsh"}, {"git": "p_…"}
    "keyType": "luma.api",
    "fp": "hmac:…"
  }, // fp: HMAC fingerprint (kgstores/fingerprint.py), only to dedupe copies; dropped if not linked within the cache TTL
  "grade": "STRONG", // EXACT | STRONG | PROBABLE | AMBIGUOUS | NONE | CONFLICT
  "evidence": [
    { "type": "mask-fit", "bits": 41.7, "shape": "PREFIX_HEAD" },
    { "type": "uniqueness", "n": 2, "m": 3, "eFalse": 6.0e-13 },
    { "type": "time", "result": "consistent", "localFirstSeen": "git", "deltaDays": 1 },
    { "type": "label", "result": "absent" }
  ],
  "alternatives": ["k_…"], // other rows this candidate fits (AMBIGUOUS)
  "computedAt": "2026-12-05T09:01:00Z",
  "matcher": 1
}
```

Matches are a cache: recomputed on every `discover`/`where` run, never trusted across a re-discover (the row set changes
`M`). Only `link` turns one into durable state (the entry becomes managed, its fingerprint is stored, as the plan says).

## 5. Parsing a display

Input: display string `D` (the `display` from `listKeyRows`, an API field, or a synthesized
`token_prefix + "…" + token_suffix`) and the key type `K` from the catalog (prefixes, alphabet, regex, display hints).
Output: the parse in §4.1, or `not-a-mask` / `full-value`.

1. **Normalize.** NFC; delete zero-width chars (U+200B–U+200D, U+2060, U+FEFF, soft hyphen); trim. Do **not** delete
   inner whitespace yet.
2. **Value-derived id?** If `K.idRegex` full-matches → `ID_VISIBLE` with `siteKeyId = D`.
3. **Full value?** If `K.regex` full-matches → `FULL_VALUE`. Do not store `D`; store
   `display: null, displayHazard: "full-value"`, and tell the human the page shows the whole key.
4. **Mask runs.** Find runs of `[*•·●∙◦⋅]`, `…`, `\.{3,}` (adjacent mixed glyphs are one run; whitespace around a run
   belongs to it). If `K.display.xIsMask`, first turn `x{3,}`/`X{3,}` runs into `*`.
5. **No run** → if `K.display.shape == LABEL_PLUS_TAIL` and `D` is `label(t)` with 2–8 chars in the parens →
   `LABEL_PLUS_TAIL`; otherwise `not-a-mask` (`NAME_ONLY`).
6. **Segments** = the literal text between runs. Whitespace left inside a segment → `not-a-mask` (a truncated label like
   `My production key for…`).
7. **Prefix** = the longest of `K.prefixes` that the first segment starts with (case-folded compare if
   `K.display.caseFolded`). If none, but the first segment is itself the start of a prefix (`sk-…wXyZ` for `sk-proj-`),
   all of it is prefix (0 bits). If `K` has prefixes, the first segment is non-empty and neither applies → `not-a-mask`
   (`Production…`).
8. **Alphabet check.** Every visible non-prefix char must be in `K.alphabet` ∪ `K.structural`, else `not-a-mask`
   (catches doc placeholders `sk-xxxxx*****xxxx` for a hex key, and labels).
9. **Shape**: >2 segments → `MULTI`; no head and no tail → `PREFIX_ONLY`; head and tail → `HEAD_TAIL`; head only →
   `PREFIX_HEAD`/`HEAD`; tail only → `PREFIX_TAIL`/`TAIL`.
10. **maskLen** = glyph count of the run (null for `…`/`...`); `maskLenMeaningful = K.display.maskCountExact` (false for
    every provider so far).
11. **Bits** (§3.2): random chars only; structural chars, `K.fixedTail` overlap and the prefix are 0; `K.tailAlphabet`
    (checksums) counted in its own alphabet; folded alphabet when case-folded.

**Fit** (`V`, parse): `V` must full-match `K.regex` first (a value of another key type never fits). If
`K.display.of == "id"`, compare against the id extracted with `K.idFromValue`. Then the segments must appear in order:
`^seg0 .+ seg1 .+ … segN$` (`.{maskLen}` only when meaningful), compared case-folded when the display is. `ID_VISIBLE`
fits when the id extracted from `V` equals `siteKeyId`. `LABEL_PLUS_TAIL` fits when `V` ends with the tail. This is
today's `mask_fits` plus the type gate, the fold and the id rule.

The vectors in `tests/fixtures/masks/vectors.json` cover every shape: `*`, `•`, `...`, `…`, mixed runs, display split
across DOM nodes with zero-width spaces, a case-folded display, a display that cuts inside the prefix, MULTI, a doc
placeholder, truncated labels, a full value in the DOM, AWS id, z.ai's masked id, structural `_` in a Pinecone head, the
Cloudflare checksum tail, and the `sk-`/`sk_` prefix collisions (DeepSeek vs OpenAI legacy, ElevenLabs vs Stripe, Stripe
`rk_live_` vs `sk_live_`).

## 6. Pitfalls

- **Truncation that isn't a mask.** CSS `text-overflow: ellipsis` shows `…` but `innerText` holds the **full text**; if
  that text is the key, step 3 catches it (`FULL_VALUE`). A long _name_ truncated by the site in text
  (`My production key for…`) is rejected by steps 6–8. A site that truncates the key in text (`sk-proj-abc…`, no tail)
  is a real PREFIX_HEAD.
- **CSS-hidden text.** Keys pages sometimes render the full key in a hidden element next to the mask (`display:none`,
  `visibility:hidden`, `opacity:0`, off-screen, inside a closed `<details>`, a hidden `input value`, or a `data-*`/React
  prop). `listKeyRows` already looks only at visible elements and replaces key-like ids with a shape; discover must keep
  that rule and also run the catalog regexes over every string it keeps (`text`, `ids`, `rowText`). A hit means **stop
  and store nothing for that row**, not "mask it and continue": the extension has then held a value it was not meant to.
- **Copy / reveal / eye buttons.** Never click during discover: "Copy", "Reveal live key", "Show", eye icons, "Copy Key
  ID" (fine in itself, but the menu often sits next to "Copy key"), row menus. Discover is read-only and click-free; the
  only page action is navigation and scrolling/pagination. A recipe's discover block may name a "next page" control;
  anything else is refused by lint.
- **Clipboard.** Even reading the clipboard after a page load is out: some sites auto-copy on create.
- **Case.** Fonts make `l`/`I`/`1` and `O`/`0` ambiguous to a human, not to `innerText`; compare exactly unless the site
  really changes case (then `caseFolded` and the lower bit count). Never "fuzzy match" look-alikes: a fuzzy fit doubles
  the false-match rate per fuzzed char.
- **Mask counts lie.** `**********` is a fixed-width run on Luma; `•••` on another site; never infer length from it
  unless the key type says `maskCountExact`.
- **Rotated keys keep the name.** Rotate creates a new row with the same `siteLabel` (Keystand does this on purpose).
  Name agreement is therefore never evidence on its own; two rows with one name and a prefix-only display are AMBIGUOUS,
  and the newer `created` is only a hint.
- **"Roll"/regenerate in place.** Some sites (Stripe roll, Supabase, Hugging Face "Invalidate and refresh", Notion
  "Refresh") keep the **same row and id** with a new value. A STRONG/EXACT match by `siteKeyId` from an older discover
  can then point at a dead value: re-check the mask fit, not only the id, and run `check` before calling a place
  current.
- **Several accounts, orgs, projects, workspaces.** OpenAI keys live per project, Anthropic per workspace, Mistral per
  workspace, Supabase per project, Pinecone per project, Deepgram per project, Vercel per team, Cloudflare user vs
  account tokens, Stripe per account and live/test. Discover must record `siteScope` and the matcher works **within one
  (site, account, scope)** at a time; a value that fits nothing there is reported "not on this account/project", never
  matched across accounts. A value that fits rows in two scopes (prefix-only displays) is AMBIGUOUS across scopes.
- **Pagination and filters.** A keys page that lists 10 of 40 keys under-counts `M` and turns AMBIGUOUS into a false
  STRONG. Discover records `rowsSeen` and `rowsTotal` when the page states it; if the list may be partial, every grade
  is capped at PROBABLE.
- **Disabled/revoked rows still shown** (Together "Revoked", Mailgun `is_disabled`, OpenRouter disabled): they are rows;
  a local value that fits one is reported "fits a revoked key" (useful: dead copies to clean up).
- **Dates.** Pages show "3 days ago" or a date in the viewer's timezone. Store precision; time evidence uses a ±48 h
  tolerance and only the **earliest** local sighting (git commit or history timestamp; mtime is soft).
- **Public ids that look like keys.** `pk_live_`, `phc_`, Supabase anon/publishable, Algolia search-only, Firebase
  `AIza` web config are public by design: catalog `secret: false`. They never become rotation targets, but they do tell
  which account a project uses (useful for the multi-account pitfall).
- **Doc placeholders.** `sk-xxxxx*****xxxx`, `YOUR_API_KEY`, `sk-...` in README files must not become candidates: the
  alphabet check and the catalog regex reject them.

## 7. Key pattern catalog (third feed file)

Goal: any key-like value found anywhere (a `.env`, shell history, a vault) is identified **locally** as "Stripe live
secret key", "OpenAI project key", "Luma key", and linked to its site, brief and recipe; that gives the matcher its `K`,
`where` its labels, and `list` an "unknown keys on this machine" view.

### 7.1 Format

One file per site, `patterns/<site>.json`, bundled into the signed feed like recipes and briefs (one `patterns.json` in
the bundle; per-site files in the repo for review). Schema `schema/patterns.v1.schema.json`. Per key type:

| field                                        | meaning                                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                         | `<site>.<type>[.<mode>]`, e.g. `stripe.restricted.live`                                                                                                             |
| `site`                                       | the site id (same as `recipes/<site>.json`, `briefs/<site>.json`, `sites/registry.json`)                                                                            |
| `displayName`                                | "Stripe live restricted key"                                                                                                                                        |
| `secret`                                     | `false` for public ids (`pk_`, `phc_`, anon/publishable, Twilio `SK`/`AC` sids, AWS key id)                                                                         |
| `regex`                                      | matched with **fullmatch**, prefix included; RE2-safe (no lookbehind/backrefs), lint rejects catastrophic patterns (the existing `catastrophic-regex` fixture rule) |
| `prefixes`                                   | literal prefixes, longest first; `[]` for prefixless types                                                                                                          |
| `length {min,max}`, `alphabet`, `structural` | for parsing and bits; `alphabet` one of `hex`, `lower36`, `base62`, `base64url`, `base64`, `alpha`, `upper32`, `digits`                                             |
| `fixedTail`, `tailAlphabet`, `entropyNotes`  | constant chars (Anthropic `AA`), checksum tails (Cloudflare 8 hex), notes (OpenAI `T3BlbkFJ`)                                                                       |
| `prefixCollisions`                           | which other types share the prefix and what separates them                                                                                                          |
| `needsContext`                               | set for prefixless types: identified only with an env var / file-context hint, never from the value                                                                 |
| `envVars`                                    | official SDK env var names (from the brief's `envVars`; recipe `envVar` + `envAliases`)                                                                             |
| `brief`, `recipe`                            | links; `recipe` null when none exists yet                                                                                                                           |
| `display`                                    | `{shape, head, tail, maskChar, caseFolded, maskCountExact, xIsMask, of, example, confidence}` (§2)                                                                  |
| `idRegex`, `idFromValue`                     | value-derived id: how to read it from a display and from a value                                                                                                    |
| `shownOnce`, `listApi`                       | facts for discover (from the brief)                                                                                                                                 |
| `regexFrom`, `sources`, `confidence`         | provenance: `gitleaks (MIT)`, `docs`, `observed`, `trufflehog-fact`; `docs`/`observed`/`unverified`                                                                 |
| `selfTest.matches`                           | value specs that must match (expanded to fakes at test time)                                                                                                        |

The brief's `keyFormat` (§7.1 of the v2 plan) becomes a pointer to catalog ids, so there is one source of truth for
regexes. Brief lint's "no keys" rule stays; catalog lint adds: every `selfTest` expands and full-matches; no two types
with prefixes match each other's self-tests unless listed in `prefixCollisions`; no literal key-shaped strings outside
`selfTest` specs.

### 7.2 Seed

`tests/fixtures/masks/patterns.seed.json`: 62 key types across 39 sites (every provider in §1, with secret and public
variants: OpenAI ×4, Anthropic ×2, Google ×2, Stripe ×4, GitHub ×2, Twilio ×4, Supabase ×3, Cloudflare ×3, AWS ×2,
Sentry ×2, Slack ×2, Notion ×2, PostHog ×2, Mailgun ×2, Together ×2, …). Every entry's self-test expands and
full-matches its regex (`reference.py` checks). Unverified formats are marked (`confidence: "unverified"`): Together
`tgp_v1_`, Luma length, Tavily body, Firecrawl body, Exa UUID, Google `AQ.`, z.ai lengths,
Mistral/Cohere/Deepgram/AssemblyAI shapes.

### 7.3 Identification algorithm (local only)

```
identify(V, hint={envVar?, fileName?, storeItemName?}):
  P = [K for K in catalog if K.prefixes and fullmatch(K.regex, V)]
  if len(P) == 1: return P[0], "certain"
  if len(P) > 1:  return candidates(P), "ambiguous"          # e.g. sk- + 32 hex: DeepSeek or DashScope
  Q = [K for K in catalog if not K.prefixes and fullmatch(K.regex, V)]
  if hint.envVar: Q = [K for K in Q if hint.envVar in K.envVars]
  if len(Q) == 1 and hint.envVar: return Q[0], "by-env-var"
  return candidates(Q), "unknown" if Q else None
```

- **Prefixed types win over prefixless ones**: in the seed, a `ghp_`, `r8_` or `nfp_` value also matches the prefixless
  40-char Cloudflare legacy rule; the prefixed match decides.
- **Prefixless types need context** and come back as candidates otherwise. Seed collisions measured by
  `reference.py`-style expansion: 32 base62 → Mistral / AssemblyAI / Twilio secret / Algolia; 40 chars → Cohere /
  Deepgram / Cloudflare legacy / AWS secret; UUID → Exa / Postmark.
- **Shared prefixes are resolved by the full regex, not the prefix**: `sk-` (OpenAI legacy has `T3BlbkFJ`, DeepSeek is
  32 hex, DashScope also 32 hex → candidates), `sk_` (ElevenLabs 48 hex vs Stripe `sk_live_`), `secret_` (Notion legacy;
  generic word, requires env var).
- **Never sent anywhere.** Identification runs in the CLI/helper against the downloaded catalog, verified with the
  feed's Ed25519 signature before use (same `verify_bundle` path as recipes). No network call carries a value or a hash
  of one to identify it. (Calling the provider's own `check` endpoint with the key is a separate, opt-in action on the
  recipe's domain.)
- **Ambiguous returns candidates, never a guess.** Output is `{candidates: [{id, site, displayName}],
  certainty}`; the
  UI asks.

### 7.4 Reusing existing rule sets

| source                                           | license                                                       | what we can take                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| gitleaks `config/gitleaks.toml`                  | **MIT** (Copyright (c) 2019 Zachary Rice), checked 2026-12-05 | Regexes and keywords, copied with attribution (license text + notice in `THIRD_PARTY_NOTICES`, `regexFrom: "gitleaks (MIT)"` on each entry). Strip gitleaks' context prefixes (`[\w.-]{0,50}?(?:cohere)…=`) and boundary suffixes; keep the token pattern and anchor it. Seed entries from it: OpenAI ×4, Anthropic ×2, Google AIza, Hugging Face, GitHub ×2, Linear, Notion, Slack, Sentry, Stripe prefixes, Twilio SK, AWS, Mailgun legacy, Cloudflare global, Cohere/Algolia (context-anchored there). |
| GitHub secret scanning "supported patterns" docs | docs content **CC-BY-4.0** (`github/docs`; code samples MIT)  | The list of token **types and providers** (e.g. `groq_api_key`, `anthropic_user_api_key`, `tavily_api_key`) with attribution, to know which providers have a format worth adding. GitHub does not publish most regexes, so this is a to-do list, not a rule source.                                                                                                                                                                                                                                       |
| trufflehog `pkg/detectors`                       | **AGPL-3.0**                                                  | **Nothing copied** (no code, no regex files, no test data). Facts about a format (prefix, length, alphabet, "the label inside a Pinecone key is its id") are not copyrightable; we cite the detector as a source and write our own regex from those facts, ideally confirmed in provider docs. Entries: Groq, Fireworks, Replicate, ElevenLabs, Resend, Pinecone, PostHog, Netlify, DeepSeek, OpenRouter, Notion legacy.                                                                                  |
| provider docs                                    | n/a                                                           | Formats stated in docs (Replicate "40 chars, r8_", Cloudflare token formats, Sentry token formats, Supabase checksum) are facts; cite the URL.                                                                                                                                                                                                                                                                                                                                                            |

## 8. Where matching from the page is impossible, and the fallback

| site                                                                               | why                                                                  | fallback, in order                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **GitHub PATs**                                                                    | names only; no list API for your own classic PATs                    | `time` (created vs earliest local sighting) + `label` (vault item name vs PAT note) → PROBABLE with human confirmation; or rotate: mint a new PAT, write it to the found places, let the human delete the old one                                                                             |
| **Netlify, Linear**                                                                | names only                                                           | as GitHub                                                                                                                                                                                                                                                                                     |
| **Together, Deepgram, Groq (U), Cohere (U), Resend (U)**                           | names only on the page; Deepgram/Resend APIs return no partial value | as GitHub; Deepgram's `comment` and Resend's `name` via API add nothing new                                                                                                                                                                                                                   |
| **Cloudflare** (page)                                                              | names only                                                           | list API `token_suffix` (16 bits, PREFIX_TAIL) + opt-in `introspect` `GET /user/tokens/verify` → `id` → **EXACT**                                                                                                                                                                             |
| **Vercel** (page)                                                                  | names only                                                           | list API `prefix` + `suffix` → normal mask matching                                                                                                                                                                                                                                           |
| **OpenAI** (if the page shows prefix only)                                         | 0 bits                                                               | admin list API `redacted_value` (head+tail); else AMBIGUOUS + human pick                                                                                                                                                                                                                      |
| **Stripe** (most live keys)                                                        | no list API; tail shape U                                            | page tail if present; else name/note + human pick                                                                                                                                                                                                                                             |
| **SendGrid**                                                                       | page shows names + API Key ID                                        | the API Key ID is the middle segment of the value (U): if confirmed, **EXACT** for free                                                                                                                                                                                                       |
| **Exa**                                                                            | conflicting display                                                  | list API returns the full secret as `id`: compare in memory, never store → **EXACT**; treat the API as hazardous (§6)                                                                                                                                                                         |
| **Algolia, Postmark, Slack, Notion, Supabase publishable/legacy JWT, Stripe test** | the page shows the full value                                        | don't read the page's value. Match by fingerprinting in the extension: the page computes `HMAC(salt, value)` in-page and only the fingerprint leaves the page; Keystand compares it to local fingerprints → **EXACT**. Requires the salt in the extension; until then, NAME_ONLY + human pick |
| **Single key, single candidate, 0 bits** (any site)                                | `E_false = 1`                                                        | `check` the local value (valid on _some_ account) + account `whoami` equal to the discovered account → PROBABLE; human confirms                                                                                                                                                               |

General fallback: when nothing places a local key, Keystand can still **rotate by replacement**: mint a new managed key
with the same name and perms, write it to every place the old value was found (those places are known locally, by
fingerprint), wait for the old row's `lastUsed` to stop moving, and only then ask the human which old row to revoke (row
identity per the existing revoke rules).

## 9. To verify live (next discover runs)

- OpenAI, Anthropic, Mistral, Groq, Stripe, Resend, ElevenLabs, Hugging Face page displays (exact head/tail counts and
  glyph).
- Whether `maskCountExact` holds anywhere (count stars on two keys of different lengths).
- SendGrid API Key ID = middle segment; OpenRouter `hash` = SHA-256(key); ElevenLabs `hashed_xi_api_key` algorithm;
  Supabase `hash`. Each would turn a site into an EXACT-by-derivation site.
- Together `tgp_v1_` prefix and length; Luma length/alphabet; z.ai id/secret lengths; Google `AQ.` format.
- Pagination limits on keys pages (OpenAI, Cloudflare, GitHub) for the `rowsTotal` rule.
