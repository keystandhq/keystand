#!/usr/bin/env bash
# Live store tests: bring up throwaway local services, run every store's real lifecycle with a fake key
# (tests/live/), then tear everything down. Never part of default CI.
#
#   tools/live_stores.sh                      # every store whose tool is available
#   tools/live_stores.sh vault bw secret-tool # just these
#
# Stores: pass secret-tool (Linux container: pass, gnupg, gnome-keyring, libsecret-tools), vault (vault
# server -dev), openbao (bao server -dev), aws (LocalStack 4.14 + aws CLI v2), bw (Vaultwarden over TLS
# with a throwaway CA + bw CLI), infisical (self-hosted: postgres + redis + infisical), latchkey, and two real
# cloud accounts the human set up once (they have no local emulator):
#   doppler: a throwaway project (default keystand-live-test; KEYSTAND_LIVE_DOPPLER_PROJECT) that holds nothing real.
#     The human's own `doppler login` is used ONLY to mint a 30-minute read/write service token for that project's dev
#     config (written to the 0700 scratch dir, never printed) and to revoke it on exit; the test sees only that token.
#   gcp: KEYSTAND_LIVE_GCP_PROJECT=<a throwaway project id> with Secret Manager enabled, and `gcloud auth login` done.
#     gcloud's own config (~/.config/gcloud) is passed through CLOUDSDK_CONFIG; secrets are keystand-kgtest-* only.
#   onecli: KEYSTAND_LIVE_ONECLI_VAULT=<a throwaway vault> after `onecli login`; the scratch HOME gets a link to the
#     human's ~/.onecli (the sign-in) and nothing else of theirs. Services are keystand-kgtest-<id> and kgtest-foreign,
#     for a host under the reserved .example TLD, deleted by the test.
#   gh: KEYSTAND_LIVE_GH_REPO=<owner/name of a throwaway private repo> after `gh auth login`; the test gets
#     `gh auth token` alone (gh keeps it in the login Keychain); the secret is the test's own name, deleted by the test.
#   vercel: KEYSTAND_LIVE_VERCEL_PROJECT=<a throwaway project> after `vercel login` (a link to its login dir only).
#   wrangler: KEYSTAND_LIVE_WORKER=<a throwaway Worker with no route>; CLOUDFLARE_API_TOKEN/ACCOUNT_ID from Doppler.
#   supabase: KEYSTAND_LIVE_SUPABASE_REF=<a project ref>; SUPABASE_ACCESS_TOKEN from Doppler keystand/dev SUPABASE_LIVE_TOKEN
#             (a short-lived token scoped to that one project; the CLI's own login is not used: HOME is moved).
# And one local tool with no account:
#   authsome: every authsome command waits until the install is claimed in a browser, so the test uses a test install
#     the human claimed once: KEYSTAND_LIVE_AUTHSOME_HOME (default ~/.keystand-live/authsome) on port 7991, never
#     ~/.authsome or its 7998 daemon. One-time setup, in an empty folder so onboard imports no real key:
#       mkdir -p ~/.keystand-live/authsome/empty && cd ~/.keystand-live/authsome/empty && env -i HOME=$HOME PATH=$PATH \
#         AUTHSOME_HOME=$HOME/.keystand-live/authsome AUTHSOME_PORT=7991 AUTHSOME_BASE_URL=http://127.0.0.1:7991 \
#         sh -c 'authsome daemon start; sleep 20; authsome onboard'      (open the link, register, press Claim)
#     With no master.key file authsome puts its master key in the login Keychain (service "authsome"), shared by
#     every install; move it into the test install's server/master.key (and ui_session_secret.key) so the test works
#     with the scratch HOME. The daemon is stopped on exit.
# Needs Docker for pass/secret-tool/aws/bw/infisical, and deno (the tests and the Vaultwarden signup are Deno).
#
# Safety: everything lives in a 0700 scratch dir; HOME points there (vault token, aws/bw/latchkey
# config), so the real ~/.keystand (and ~/.keyrack), ~/.aws, Bitwarden config, Keychain and GnuPG are never touched.
# Only dummy credentials, localhost ports (random, never 8799), and kgtest_FAKE_ keys. Containers,
# dev servers and the scratch dir are removed on exit, even on failure.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ALL="pass secret-tool vault openbao aws bw infisical latchkey doppler gcp onecli authsome gh vercel wrangler supabase"
WANT=" ${*:-$ALL} "
want() { [[ "$WANT" == *" $1 "* ]]; }

export PATH="$HOME/.local/bin:$PATH"      # vault/bao/aws installed per-user if Homebrew couldn't
export DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"   # keep Docker's context while HOME moves
REAL_HOME="$HOME"   # used only for the Doppler token mint/revoke and the gcloud config below
S="$(mktemp -d "${TMPDIR:-/tmp}/kg-live.XXXXXX")"; chmod 700 "$S"
mkdir -p "$S/home"; export HOME="$S/home"
for v in $(env | grep -oE '^(AWS_|VAULT_|BAO_|BW_|BITWARDENCLI_|INFISICAL_|LATCHKEY_|PASSWORD_STORE_|GNUPGHOME|OP_|DOPPLER_|CLOUDSDK_|ONECLI_|AUTHSOME_|GH_|VERCEL_|CLOUDFLARE_|SUPABASE_)[A-Z_]*' ); do unset "$v"; done
export KEYSTAND_LIVE=1
PIDS=(); CTRS=(); NET=""
LINUX_IMAGE="keystand-live-linux-deno"

cleanup() {
  if [ -n "${AUTHSOME_HOME:-}" ] && command -v authsome >/dev/null; then
    authsome daemon stop >/dev/null 2>&1 && echo "live: throwaway authsome daemon stopped"
  fi
  if want authsome && [ -z "${AUTHSOME_HAD_REAL_HOME:-}" ] && [ -e "$REAL_HOME/.authsome" ]; then
    echo "live: WARNING: $REAL_HOME/.authsome appeared during this run (it should all go to the scratch dir)"
  fi
  if [ -n "${DOPPLER_SLUG:-}" ]; then
    HOME="$REAL_HOME" env -u DOPPLER_TOKEN doppler configs tokens revoke --slug "$DOPPLER_SLUG" -p "$DOPPLER_PROJ" -c dev >/dev/null 2>&1 \
      && echo "live: Doppler test token revoked" || echo "live: Doppler test token NOT revoked (it expires in 30 minutes)"
  fi
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  for c in "${CTRS[@]:-}"; do [ -n "$c" ] && docker rm -f "$c" >/dev/null 2>&1; done
  [ -n "$NET" ] && docker network rm "$NET" >/dev/null 2>&1
  rm -rf "$S"
  echo "live: cleaned up (servers stopped, containers removed, scratch dir deleted)"
}
trap cleanup EXIT INT TERM

port() { deno eval 'const l = Deno.listen({ hostname: "127.0.0.1", port: 0 }); console.log(l.addr.port); l.close();'; }
wait_for() { for _ in $(seq 1 "${2:-60}"); do eval "$1" >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }
skip() { echo "live: skip $1 ($2)"; }
have_docker() { command -v docker >/dev/null && docker info >/dev/null 2>&1; }
SFX="$$"

# ---- Linux container: secret-tool + pass ----
if want pass || want secret-tool; then
  if have_docker; then
    docker image inspect "$LINUX_IMAGE" >/dev/null 2>&1 || printf '%s\n' \
      'FROM denoland/deno:debian' \
      'RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libsecret-tools dbus gnome-keyring pass gnupg procps ca-certificates && rm -rf /var/lib/apt/lists/*' \
      'RUN useradd -m kg' 'USER kg' 'WORKDIR /home/kg' | docker build -q -t "$LINUX_IMAGE" - >/dev/null
    c="kg-live-linux-$SFX"; docker run -d --name "$c" -v "$ROOT":/src:ro "$LINUX_IMAGE" sleep 3600 >/dev/null && CTRS+=("$c")
    export KEYSTAND_LIVE_LINUX_CONTAINER="$c"
  else skip "pass/secret-tool" "no Docker"; fi
fi

# ---- HashiCorp Vault / OpenBao dev servers (in-memory) ----
devserver() {  # name binary addr-var token-var
  local p t; p="$(port)"; t="kgdev-$(openssl rand -hex 12)"
  "$2" server -dev -dev-listen-address="127.0.0.1:$p" -dev-root-token-id="$t" > "$S/$1.log" 2>&1 &
  PIDS+=($!)
  if wait_for "curl -sf http://127.0.0.1:$p/v1/sys/health" 20; then export "$3=http://127.0.0.1:$p" "$4=$t"
  else skip "$1" "dev server didn't start"; fi
}
if want vault; then command -v vault >/dev/null && devserver vault vault VAULT_ADDR VAULT_TOKEN || skip vault "no vault binary"; fi
if want openbao; then command -v bao >/dev/null && devserver openbao bao BAO_ADDR BAO_TOKEN || skip openbao "no bao binary"; fi

# ---- AWS Secrets Manager on LocalStack (4.14: later images need a LocalStack account token) ----
if want aws; then
  if have_docker && command -v aws >/dev/null; then
    p="$(port)"; c="kg-live-localstack-$SFX"
    docker run -d --name "$c" -p "127.0.0.1:$p:4566" -e SERVICES=secretsmanager,sts localstack/localstack:4.14 >/dev/null && CTRS+=("$c")
    if wait_for "curl -sf http://127.0.0.1:$p/_localstack/health" 60; then
      mkdir -p "$S/aws"; printf '[default]\nregion = us-east-1\n' > "$S/aws/config"
      printf '[default]\naws_access_key_id = test\naws_secret_access_key = test\n' > "$S/aws/credentials"
      export AWS_CONFIG_FILE="$S/aws/config" AWS_SHARED_CREDENTIALS_FILE="$S/aws/credentials" KEYSTAND_LIVE_AWS_ENDPOINT="http://127.0.0.1:$p"
    else skip aws "LocalStack didn't start"; fi
  else skip aws "needs Docker and the aws CLI"; fi
fi

# ---- Bitwarden: Vaultwarden over TLS (bw refuses http) with a throwaway CA ----
if want bw; then
  if have_docker && command -v bw >/dev/null; then
    t="$S/tls"; mkdir -p "$t"
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=Keystand live test CA" -keyout "$t/ca.key" -out "$t/ca.pem" \
      -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" 2>/dev/null
    openssl req -newkey rsa:2048 -nodes -subj "/CN=127.0.0.1" -keyout "$t/key.pem" -out "$t/req.csr" 2>/dev/null
    printf 'subjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' > "$t/ext.cnf"
    openssl x509 -req -in "$t/req.csr" -CA "$t/ca.pem" -CAkey "$t/ca.key" -CAcreateserial -days 1 -extfile "$t/ext.cnf" -out "$t/cert.pem" 2>/dev/null
    chmod 644 "$t/cert.pem" "$t/key.pem"
    p="$(port)"; c="kg-live-vaultwarden-$SFX"
    docker run -d --name "$c" -p "127.0.0.1:$p:80" -v "$t":/ssl:ro -e ROCKET_TLS='{certs="/ssl/cert.pem",key="/ssl/key.pem"}' \
      -e SIGNUPS_ALLOWED=true -e I_REALLY_WANT_VOLATILE_STORAGE=true -e DOMAIN="https://127.0.0.1:$p" vaultwarden/server >/dev/null && CTRS+=("$c")
    if wait_for "curl -sf --cacert $t/ca.pem https://127.0.0.1:$p/alive" 30; then
      export NODE_EXTRA_CA_CERTS="$t/ca.pem" BITWARDENCLI_APPDATA_DIR="$S/bw"
      mkdir -p -m 700 "$S/bw"
      export KG_BW_EMAIL="keystand-test-$(openssl rand -hex 4)@example.com" KG_BW_PW="$(openssl rand -hex 20)"
      if DENO_CERT="$t/ca.pem" deno run --no-prompt --allow-net=127.0.0.1,localhost --allow-env --allow-read="$t" "$ROOT/tests/live/vw_register.ts" "https://127.0.0.1:$p" >/dev/null \
         && bw config server "https://127.0.0.1:$p" >/dev/null 2>&1 \
         && BW_SESSION="$(bw login "$KG_BW_EMAIL" --passwordenv KG_BW_PW --raw --nointeraction 2>/dev/null)" && [ -n "$BW_SESSION" ]; then
        export BW_SESSION
      else skip bw "Vaultwarden signup/login failed"; unset BITWARDENCLI_APPDATA_DIR; fi
      unset KG_BW_EMAIL KG_BW_PW
    else skip bw "Vaultwarden didn't start"; fi
  else skip bw "needs Docker and bw"; fi
fi

# ---- Infisical self-hosted (postgres + redis + infisical) ----
if want infisical; then
  if have_docker; then
    NET="kg-live-net-$SFX"; docker network create "$NET" >/dev/null
    dbpw="$(openssl rand -hex 12)"; db="kg-live-inf-db-$SFX"; rd="kg-live-inf-redis-$SFX"; c="kg-live-infisical-$SFX"; p="$(port)"
    docker run -d --name "$db" --network "$NET" -e POSTGRES_USER=infisical -e POSTGRES_PASSWORD="$dbpw" -e POSTGRES_DB=infisical postgres:16-alpine >/dev/null && CTRS+=("$db")
    docker run -d --name "$rd" --network "$NET" redis:7-alpine >/dev/null && CTRS+=("$rd")
    sleep 5
    docker run -d --name "$c" --network "$NET" -p "127.0.0.1:$p:8080" -e HOST=0.0.0.0 -e ENCRYPTION_KEY="$(openssl rand -hex 16)" \
      -e AUTH_SECRET="$(openssl rand -base64 32)" -e DB_CONNECTION_URI="postgresql://infisical:$dbpw@$db:5432/infisical" \
      -e REDIS_URL="redis://$rd:6379" -e SITE_URL="http://127.0.0.1:$p" -e TELEMETRY_ENABLED=false infisical/infisical:latest >/dev/null && CTRS+=("$c")
    if wait_for "curl -sf http://127.0.0.1:$p/api/status" 90 && mkdir -p -m 700 "$S/inf" \
       && deno run --no-prompt --allow-net=127.0.0.1,localhost --allow-write="$S/inf" "$ROOT/tests/live/infisical_bootstrap.ts" "http://127.0.0.1:$p" "$S/inf" >/dev/null; then
      export INFISICAL_TOKEN="$(cat "$S/inf/token")" KEYSTAND_LIVE_INFISICAL_DOMAIN="http://127.0.0.1:$p" KEYSTAND_LIVE_INFISICAL_PROJECT="$(cat "$S/inf/project")"
    else skip infisical "server didn't come up or bootstrap failed"; fi
  else skip infisical "no Docker"; fi
fi

# ---- Latchkey: throwaway store + encryption key (never the system keychain) ----
if want latchkey; then
  if command -v latchkey >/dev/null; then
    mkdir -p -m 700 "$S/latchkey"; export LATCHKEY_DIRECTORY="$S/latchkey/store" LATCHKEY_ENCRYPTION_KEY="$(openssl rand -base64 32)"
  else skip latchkey "no latchkey (npm install -g latchkey)"; fi
fi

# ---- Doppler: a throwaway project in the human's account, a 30-minute token for its dev config ----
if want doppler; then
  DOPPLER_PROJ="${KEYSTAND_LIVE_DOPPLER_PROJECT:-keystand-live-test}"
  if command -v doppler >/dev/null && HOME="$REAL_HOME" doppler configs -p "$DOPPLER_PROJ" --json >/dev/null 2>&1; then
    # the CLI's JSON goes straight into a Deno reader: the token to a 0600 file, only the slug is printed
    DOPPLER_SLUG="$(HOME="$REAL_HOME" doppler configs tokens create "keystand-live-$SFX" -p "$DOPPLER_PROJ" -c dev \
      --access read/write --max-age 30m --json 2>/dev/null | deno run --no-prompt --allow-write="$S" \
      "$ROOT/tests/live/doppler_token.ts" "$S/doppler.token")"
    if [ -n "$DOPPLER_SLUG" ] && [ -s "$S/doppler.token" ]; then
      DOPPLER_TOKEN="$(cat "$S/doppler.token")"; export DOPPLER_TOKEN KEYSTAND_LIVE_DOPPLER_PROJECT="$DOPPLER_PROJ"
    else skip doppler "couldn't make a test token (is doppler login done?)"; fi
  else skip doppler "no doppler CLI, or no project $DOPPLER_PROJ (doppler projects create $DOPPLER_PROJ)"; fi
fi

# ---- GCP Secret Manager: a throwaway project the human made, through gcloud's own login ----
if want gcp; then
  if [ -n "${KEYSTAND_LIVE_GCP_PROJECT:-}" ] && command -v gcloud >/dev/null; then
    export CLOUDSDK_CONFIG="$REAL_HOME/.config/gcloud" KEYSTAND_LIVE_GCP_PROJECT
  else skip gcp "set KEYSTAND_LIVE_GCP_PROJECT to a throwaway project with Secret Manager, after gcloud auth login"; fi
fi

# ---- OneCLI: a throwaway vault in the human's account, through their own `onecli login` ----
if want onecli; then
  if [ -n "${KEYSTAND_LIVE_ONECLI_VAULT:-}" ] && command -v onecli >/dev/null; then
    # onecli reads its sign-in from ~/.onecli: a link in the scratch HOME to the human's, nothing else of theirs
    [ -d "$REAL_HOME/.onecli" ] && ln -s "$REAL_HOME/.onecli" "$HOME/.onecli"
    if onecli whoami --json >/dev/null 2>&1; then export KEYSTAND_LIVE_ONECLI_VAULT
    else skip onecli "onecli whoami failed (run onecli login)"; unset KEYSTAND_LIVE_ONECLI_VAULT; fi
  else skip onecli "set KEYSTAND_LIVE_ONECLI_VAULT to a throwaway vault, after onecli login"; fi
fi

# ---- GitHub Actions secrets: a throwaway private repo, through the human's own gh login ----
if want gh; then
  if [ -n "${KEYSTAND_LIVE_GH_REPO:-}" ] && command -v gh >/dev/null; then
    # gh keeps its token in the login Keychain, out of reach with the scratch HOME: hand the test that token alone
    if GH_TOKEN="$(HOME="$REAL_HOME" gh auth token 2>/dev/null)" && [ -n "$GH_TOKEN" ]; then export GH_TOKEN KEYSTAND_LIVE_GH_REPO
    else skip gh "gh auth token failed (run gh auth login)"; unset KEYSTAND_LIVE_GH_REPO; fi
  else skip gh "set KEYSTAND_LIVE_GH_REPO to a throwaway private repo (owner/name)"; fi
fi

# ---- Vercel: a throwaway project, through the human's own vercel login ----
if want vercel; then
  if [ -n "${KEYSTAND_LIVE_VERCEL_PROJECT:-}" ] && command -v vercel >/dev/null; then
    # vercel keeps its login under ~/Library/Application Support/com.vercel.cli: a link to it, nothing else of theirs
    v="Library/Application Support/com.vercel.cli"
    if [ -d "$REAL_HOME/$v" ]; then mkdir -p "$HOME/Library/Application Support"; ln -s "$REAL_HOME/$v" "$HOME/$v"
      export KEYSTAND_LIVE_VERCEL_PROJECT
    else skip vercel "no vercel login (run vercel login)"; unset KEYSTAND_LIVE_VERCEL_PROJECT; fi
  else skip vercel "set KEYSTAND_LIVE_VERCEL_PROJECT to a throwaway project"; fi
fi

# ---- Cloudflare Worker secrets: a throwaway Worker, with the maintainer's token from Doppler ----
if want wrangler; then
  if [ -n "${KEYSTAND_LIVE_WORKER:-}" ] && command -v wrangler >/dev/null && command -v doppler >/dev/null; then
    CLOUDFLARE_API_TOKEN="$(HOME="$REAL_HOME" doppler secrets get CLOUDFLARE_API_TOKEN -p keystand -c dev --plain 2>/dev/null)"
    CLOUDFLARE_ACCOUNT_ID="$(HOME="$REAL_HOME" doppler secrets get CLOUDFLARE_ACCOUNT_ID -p keystand -c dev --plain 2>/dev/null)"
    if [ -n "$CLOUDFLARE_API_TOKEN" ]; then export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID KEYSTAND_LIVE_WORKER
    else skip wrangler "no CLOUDFLARE_API_TOKEN in Doppler keystand/dev"; unset KEYSTAND_LIVE_WORKER; fi
  else skip wrangler "set KEYSTAND_LIVE_WORKER to a throwaway Worker (and have doppler)"; fi
fi

# ---- Supabase Edge Function secrets: one project, with a short-lived token scoped to it (Doppler SUPABASE_LIVE_TOKEN) ----
if want supabase; then
  if [ -n "${KEYSTAND_LIVE_SUPABASE_REF:-}" ] && command -v supabase >/dev/null && command -v doppler >/dev/null; then
    SUPABASE_ACCESS_TOKEN="$(HOME="$REAL_HOME" doppler secrets get SUPABASE_LIVE_TOKEN -p keystand -c dev --plain 2>/dev/null)"
    if [ -n "$SUPABASE_ACCESS_TOKEN" ]; then export SUPABASE_ACCESS_TOKEN KEYSTAND_LIVE_SUPABASE_REF
    else skip supabase "no SUPABASE_LIVE_TOKEN in Doppler keystand/dev"; unset KEYSTAND_LIVE_SUPABASE_REF; fi
  else skip supabase "set KEYSTAND_LIVE_SUPABASE_REF to a project ref (and have supabase and doppler)"; fi
fi

# ---- authsome: a throwaway home and daemon port (the user's ~/.authsome and its 7998 daemon are never used) ----
if want authsome; then
  if command -v authsome >/dev/null; then
    # authsome waits for a human's claim before any command works, so the test uses a test install the human
    # claimed once (KEYSTAND_LIVE_AUTHSOME_HOME, default ~/.keystand-live/authsome on port 7991), never ~/.authsome
    AUTHSOME_HAD_REAL_HOME=""; [ -e "$REAL_HOME/.authsome" ] && AUTHSOME_HAD_REAL_HOME=1
    ah="${KEYSTAND_LIVE_AUTHSOME_HOME:-$REAL_HOME/.keystand-live/authsome}"; p="${KEYSTAND_LIVE_AUTHSOME_PORT:-7991}"
    export AUTHSOME_HOME="$ah" AUTHSOME_PORT="$p" AUTHSOME_BASE_URL="http://127.0.0.1:$p"
    # the first start sets up a database and keys and can outlast authsome's own wait: start, then wait for /health
    authsome daemon start >/dev/null 2>&1
    if ! wait_for "curl -sf http://127.0.0.1:$p/health" 30; then
      skip authsome "its daemon didn't come up on 127.0.0.1:$p"; unset AUTHSOME_BASE_URL
    elif ! (cd "$S" && perl -e 'alarm 10; exec @ARGV' authsome whoami </dev/null 2>/dev/null | grep -q '"registered"'); then
      skip authsome "the test install at $ah isn't claimed (docs/testing.md: claim it once)"; unset AUTHSOME_BASE_URL
    fi
  else skip authsome "no authsome (uv tool install authsome)"; fi
fi

tname() { case "$1" in pass) echo pass;; secret-tool) echo secret_tool_linux;; vault) echo vault;;
  openbao) echo openbao;; aws) echo aws_sm;; bw) echo bw;; infisical) echo infisical;;
  latchkey) echo latchkey;; doppler) echo doppler;; gcp) echo gcp_sm;; onecli) echo onecli;;
  authsome) echo authsome;; gh) echo gh_secret;; vercel) echo vercel;; wrangler) echo wrangler;; supabase) echo supabase;; esac; }   # bash 3.2 (macOS): no associative arrays
F=""; for n in $WANT; do t="$(tname "$n")"; [ -n "$t" ] && F="$F|$t"; done
deno test --no-prompt -A --filter "/^(${F#|})$/" "$ROOT/tests/live/live_stores_test.ts" 2>&1 | tee "$S/test-output"
rc=${PIPESTATUS[0]}
# the maintainer's dev test log (src/core/devlog.ts): only when their ~/.keystand/devlog.jsonl exists
deno run --no-prompt --allow-read --allow-write "$ROOT/tools/devlog_live.ts" "$REAL_HOME/.keystand" < "$S/test-output" || true
exit "$rc"
