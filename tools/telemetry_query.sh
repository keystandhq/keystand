#!/bin/sh
# Saved queries over the anonymous telemetry in D1 (docs/telemetry.md). Prints to the terminal only: never write the
# results into the repo (they are collected data).
#   tools/telemetry_query.sh <query> [days]       days: how far back (default 30)
#   tools/telemetry_query.sh list                 the saved queries
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment, and telemetry/worker/wrangler.local.toml
# (gitignored; the real database_id: see the comment in telemetry/worker/wrangler.toml).
cd "$(dirname "$0")/../telemetry/worker" || exit 1
q=${1:-list}
days=${2:-30}
case "$days" in *[!0-9]*|"") echo "days: a number" >&2; exit 2 ;; esac
since="received_day >= date('now', '-$days days')"
case "$q" in
  events-per-day)
    sql="SELECT received_day, COUNT(*) AS events FROM events WHERE $since GROUP BY 1 ORDER BY 1" ;;
  failures)
    sql="SELECT site, kind, outcome, COUNT(*) AS n FROM events WHERE $since AND outcome IN ('error','needs_human','partial') GROUP BY 1,2,3 ORDER BY n DESC LIMIT 50" ;;
  top-actions)
    sql="SELECT action, outcome, COUNT(*) AS n FROM events WHERE $since GROUP BY 1,2 ORDER BY n DESC LIMIT 50" ;;
  top-sites)
    sql="SELECT site, COUNT(*) AS gets, SUM(outcome = 'ok') AS ok FROM events WHERE $since AND action = 'get' AND site IS NOT NULL GROUP BY 1 ORDER BY gets DESC LIMIT 50" ;;
  steps)
    sql="SELECT action, step, COUNT(*) AS n FROM events WHERE $since AND step IS NOT NULL GROUP BY 1,2 ORDER BY n DESC LIMIT 50" ;;
  stores)
    sql="SELECT store, COUNT(*) AS n FROM events WHERE $since AND store IS NOT NULL GROUP BY 1 ORDER BY n DESC" ;;
  versions)
    sql="SELECT version, COUNT(*) AS batches FROM batches WHERE $since GROUP BY 1 ORDER BY batches DESC" ;;
  platforms)
    sql="SELECT os, browser, COUNT(*) AS events FROM events WHERE $since GROUP BY 1,2 ORDER BY events DESC" ;;
  daily-installs)
    sql="SELECT received_day, COUNT(*) AS active_installs, SUM(install_age = '0') AS new_today FROM batches WHERE $since GROUP BY 1 ORDER BY 1" ;;
  first-keys)
    sql="SELECT received_day, COUNT(*) AS first_keys FROM events WHERE $since AND first_key = 1 GROUP BY 1 ORDER BY 1" ;;
  durations)
    sql="SELECT action, duration, COUNT(*) AS n FROM events WHERE $since GROUP BY 1,2 ORDER BY 1, n DESC" ;;
  pages)
    # the page sequences browser runs went through (run details, docs/telemetry.md), by site and outcome
    sql="SELECT site, outcome, pages, COUNT(*) AS n FROM events WHERE $since AND pages IS NOT NULL GROUP BY 1,2,3 ORDER BY n DESC LIMIT 50" ;;
  stops)
    sql="SELECT site, route, stop, COUNT(*) AS n FROM events WHERE $since AND stop IS NOT NULL GROUP BY 1,2,3 ORDER BY n DESC LIMIT 50" ;;
  routes)
    sql="SELECT route, outcome, COUNT(*) AS n FROM events WHERE $since AND route IS NOT NULL GROUP BY 1,2 ORDER BY n DESC" ;;
  waits)
    sql="SELECT action, t_run, t_signin, t_mail, t_human, COUNT(*) AS n FROM events WHERE $since AND t_run IS NOT NULL GROUP BY 1,2,3,4,5 ORDER BY n DESC LIMIT 50" ;;
  anomalies)
    # a version/os whose batches on one day are 3x+ its daily average over the window (and at least 20): bursts
    # that don't look like real installs (the numbers are anonymous and can't be authenticated)
    sql="WITH d AS (SELECT received_day, version, os, COUNT(*) AS n, SUM(events) AS ev FROM batches WHERE $since GROUP BY 1,2,3), a AS (SELECT version, os, AVG(n) AS avg_n FROM d GROUP BY 1,2) SELECT d.received_day, d.version, d.os, d.n AS batches, d.ev AS events, ROUND(a.avg_n, 1) AS avg_batches FROM d JOIN a USING (version, os) WHERE d.n >= 20 AND d.n >= 3 * a.avg_n ORDER BY d.received_day DESC, d.n DESC" ;;
  list|*)
    echo "queries: events-per-day failures top-actions top-sites steps stores versions platforms daily-installs first-keys durations pages stops routes waits anomalies"
    [ "$q" = list ] && exit 0
    exit 2 ;;
esac
if [ ! -f wrangler.local.toml ]; then
  echo "telemetry/worker/wrangler.local.toml is missing (see telemetry/worker/wrangler.toml)" >&2
  exit 1
fi
exec npx -y wrangler@4 d1 execute keystand_telemetry --remote --config wrangler.local.toml --command "$sql"
