# Findings: secret managers and deploy-platform secrets (2026-12-12)

Collected by a research agent from official docs (curl) and CLI source (gh). CLI versions were not read.
"Unconfirmed" means from memory or a page not fetched. The Group B ranking is judgement; no usage data was gathered.

## Things that have changed or are easy to get wrong

1. **Supabase** `secrets set` needs `--yes` or `SUPABASE_YES` in the environment: "Piped answers are never read, so
   scripts, JSON runs and agents must pass --yes or set SUPABASE_YES in the shell". `NAME=VALUE` is argv; use
   `--env-file` with a 0600 file. https://supabase.com/docs/reference/cli/supabase-secrets-set
2. **Infisical** CLI source registers `infisical secrets-manager secrets set|delete` (old form may be an alias,
   unconfirmed). `delete` defaults to `--type personal`; a shared secret needs `--type shared`. `set` has `--file`
   and `KEY=@/path`; `--tag` replaces tags on update.
   https://raw.githubusercontent.com/Infisical/cli/main/packages/cmd/secrets.go
3. **Railway**: `railway variable set KEY --stdin --skip-deploys` (singular `variable`).
   https://raw.githubusercontent.com/railwayapp/cli/HEAD/src/commands/variable.rs
4. **Fly**: `secrets set` is argv only; `cat .env | fly secrets import`; both take `--stage`.
   https://fly.io/docs/flyctl/secrets-import/
5. **Cloudflare**: "wrangler secret put creates a new version of the Worker and deploys it immediately";
   `versions secret put` only creates a version. https://developers.cloudflare.com/workers/configuration/secrets/
6. **Azure Key Vault**: soft delete blocks re-creating the same name until purged.
7. **Firebase**: non-interactive runs never redeploy, so a new secret version is not live until the next deploy.
8. **Argv only** (no safe CLI route): CircleCI CLI (its "stdin" example is `--value "$(cat)"`), Bitwarden Secrets
   Manager, Deno Deploy, Akeyless, `netlify env:set`, `eas env:set`.

## Group A: stores Keystand already has

| Store | Non-argv set | Read back | Redeploy on set |
|---|---|---|---|
| Doppler | `echo v \| doppler secrets set NAME`, or `secrets upload <file>` | yes | no |
| HashiCorp Vault | `vault kv put -mount=m path key=-` or `@file.json` | yes (KV v2 versions) | no |
| Infisical | `--file`, or `KEY=@/path` | yes | no |
| AWS Secrets Manager | `--secret-string file://f` | yes | no |
| Google Secret Manager | `gcloud secrets versions add S --data-file=-` | yes | no |
| Azure Key Vault | `az keyvault secret set --file f --encoding E` | yes | no |
| GitHub Actions | `gh secret set N < file` | write-only | no |
| Vercel | `vercel env add N --environment e < file`; update needs `--yes` | not for sensitive (unconfirmed) | next deployment (unconfirmed) |
| Netlify | `env:import <file>` | yes unless `--secret` | unconfirmed |
| Cloudflare Workers | `wrangler secret put` on stdin; `secret bulk <file>` | write-only | immediate |
| Fly.io | `fly secrets import` on stdin | write-only | restart unless `--stage` |
| Railway | `variable set KEY --stdin` | yes | yes unless `--skip-deploys` |
| Supabase | `--env-file` plus `--yes` | names only | no |
| Firebase | `functions:secrets:set K --data-file -` | yes (through Secret Manager) | none when non-interactive |
| Render | env-var PUT API (body unconfirmed) | yes | dashboard has save-only; API unconfirmed |

### Quotes and details

- **Doppler**: "1) stdin (recommended) $ echo -e 'multiline\nvalue' | doppler secrets set CERT".
  https://raw.githubusercontent.com/DopplerHQ/cli/master/pkg/cmd/secrets.go
- **Vault**: "it can be read from stdin using the "-" symbol: echo "abcd1234" | vault kv put -mount=secret foo bar=-".
  KV v2 keeps `custom_metadata` per key; delete is a soft delete that keeps data until destroyed.
  https://developer.hashicorp.com/vault/docs/commands/kv/put
- **AWS**: the docs warn "there is a risk of the command history being accessed or utilities having access to your
  command parameters"; "you can't modify an existing version; you can only create new ones"; AWSCURRENT moves to the
  new version. https://docs.aws.amazon.com/cli/latest/reference/secretsmanager/put-secret-value.html
- **Google**: `printf "s3cr3t" | gcloud secrets versions add my-secret --data-file=-`.
  https://cloud.google.com/sdk/gcloud/reference/secrets/versions/add
- **Azure**: "If you have soft-delete protection enabled ... You will not be able to create a secret with the same
  name ... until the secret has been purged". https://learn.microsoft.com/en-us/cli/azure/keyvault/secret
- **GitHub**: "Read secret value from a file: gh secret set MYSECRET < myfile.txt"; `--body` is argv; "Secret values
  are locally encrypted before being sent to GitHub." https://cli.github.com/manual/gh_secret_set
- **Vercel**: "cat ~/.npmrc | vercel env update NPM_RC --environment preview --yes ... The --yes option skips the
  update confirmation, which piped input cannot answer." `--value` is argv. https://vercel.com/docs/cli/env
- **Netlify**: `env:set KEY value` is argv; `env:import <file>` with `--replace-existing`. No stdin.
- **Cloudflare**: `secret bulk` takes JSON or .env; "Set a key to null in the JSON file to delete it";
  `secret delete` also deploys immediately.
- **Railway**: "Read the value from stdin instead of the command line (only with single KEY)"; JSON output may
  "include raw variable values".
- **Firebase**: "--data-file ... Set to "-" to read the secret data from stdin"; asks "Do you want to re-deploy the
  functions and destroy the stale versions" only when interactive.
- **Render**: dashboard offers "Save, rebuild, and deploy", "Save and deploy" and "Save only".
  https://render.com/docs/configure-environment-variables

## Group B: stores Keystand has no adapter for

| Store | Non-argv method | Note |
|---|---|---|
| OpenBao | `bao kv put ... key=-` or `@file` | Same shape as Vault |
| GitLab CI/CD variables | `glab variable set K < file` (`--masked --hidden --scope`) | |
| AWS SSM Parameter Store | `--cli-input-json file://` (`--value` is argv) | 4 KB standard, 8 KB advanced |
| Kubernetes Secrets | `kubectl create secret generic --from-file=key=./f` | base64 only; pods don't restart |
| Convex | `npx convex env set NAME` reads stdin when the value is omitted; `--from-file` | |
| Pulumi ESC | `esc env set org/proj/env path --file - --secret` | |
| Phase | `phase secrets create KEY` reads a pipe when stdin is not a TTY | one 1 MB read |
| Modal | `modal secret create N --from-json f` or `--from-dotenv f` | no read back |
| Expo EAS | `eas env:push --path .env` | `env:set --value` is argv |
| Heroku | API PATCH config-vars (body unconfirmed) | every change restarts the app |
| CircleCI contexts | API only | "value is never retrievable once set" |
| Bitwarden Secrets Manager | SDK or API only | CLI is argv only |
| Akeyless | REST only (unconfirmed) | CLI `--value` is argv |
| Deno Deploy | none sourced | `env add <variable> <value>` is argv |
| DigitalOcean, Amplify, Replit | none sourced | |
| dotenvx, SOPS | not needed | file formats; the `.env` store covers them |

Expected demand (judgement): Kubernetes, GitLab, SSM, Heroku, Modal, Expo EAS, Convex, CircleCI, OpenBao, Phase,
Pulumi ESC.

Cheapest to add: OpenBao, GitLab, Convex, Phase, Pulumi ESC, SSM, Modal, Kubernetes.
