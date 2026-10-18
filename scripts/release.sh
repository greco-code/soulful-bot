#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo 'Usage: bash scripts/release.sh build|check|status|logs|stop IMAGE' >&2
  echo '       bash scripts/release.sh migrate IMAGE --production' >&2
  echo '       bash scripts/release.sh deploy IMAGE --activate' >&2
  exit 1
}

command=${1:-}
image=${2:-}
flag=${3:-}
[[ $# -ge 2 && $# -le 3 && "$image" =~ ^[a-zA-Z0-9][a-zA-Z0-9._/:-]+$ ]] || usage
# Require a concrete tag, never an implicit/latest release.
[[ "${image##*/}" == *:* && "${image##*:}" != latest ]] || usage
case "$command" in
  deploy) [[ "$flag" == --activate ]] || usage ;;
  migrate) [[ "$flag" == --production ]] || usage ;;
  build|check|status|logs|stop) [[ -z "$flag" ]] || usage ;;
  *) usage ;;
esac

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
env_file=${RELEASE_ENV_FILE:-"$root/.env.prod"}
export RELEASE_IMAGE="$image"
compose=(docker compose --project-name soulful-v2 --file "$root/docker-compose.yml" --env-file "$env_file")

# Prevent simultaneous local/CI releases. A crash leaves a lock for operator inspection.
lock=${RELEASE_LOCK_DIR:-"$root/.release.lock"}
if [[ "$command" != status && "$command" != logs ]]; then
  mkdir "$lock" 2>/dev/null || { echo 'Release lock exists; check for another release before removing it' >&2; exit 1; }
  trap 'rmdir "$lock"' EXIT
fi

# Recovery and diagnostics must still work if the environment file is broken/missing.
case "$command" in
  stop) docker stop --time 120 soulful-bot-v2; exit ;;
  status) docker inspect -f '{{.Name}} running={{.State.Running}} restarts={{.RestartCount}} image={{.Config.Image}}' soulful-bot-v2; exit ;;
  logs) docker logs --tail 200 soulful-bot-v2; exit ;;
esac

[[ -r "$env_file" ]] || { echo 'Production environment file is missing' >&2; exit 1; }
"${compose[@]}" config --quiet

validate() {
  "${compose[@]}" run --rm --no-deps --pull never app node -e '
    try { require("./build/config/config").readConfig(process.env); }
    catch { console.error("Production configuration is invalid"); process.exit(1); }
  '
}

case "$command" in
  build)
    # Build never starts a consumer and does not connect to the database.
    "${compose[@]}" build app
    validate
    ;;
  check)
    validate
    "${compose[@]}" run --rm --no-deps --pull never app node build/db/check.js
    ;;
  migrate)
    validate
    "${compose[@]}" run --rm --no-deps --pull never app node build/db/migrate.js --production
    "${compose[@]}" run --rm --no-deps --pull never app node build/db/check.js
    ;;
  deploy)
    validate
    "${compose[@]}" run --rm --no-deps --pull never app node build/db/check.js

    # --activate is the operator's acknowledgement that the old token consumer is stopped.
    # Stop on failure; automatic rollback could duplicate delivery or use an incompatible schema.
    if "${compose[@]}" up -d --no-deps --no-build --pull never --force-recreate app &&
       container=$("${compose[@]}" ps -q app) &&
       [[ -n "$container" ]] &&
       bash "$root/scripts/wait-for-polling.sh" "$container"; then
      echo "Release ready: $image"
    else
      echo 'Activation failed; stopping the new consumer. Inspect logs before explicit recovery.' >&2
      "${compose[@]}" stop app
      exit 1
    fi
    ;;
esac
