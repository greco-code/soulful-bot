#!/usr/bin/env bash
# Deploy the staging v2 bot only. Never touches live v1, v2 production, or club setup.
set -euo pipefail

expected_sha=${1:-}
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ ]] || {
  echo 'Usage: bash scripts/deploy-staging.sh <40-char-commit-sha>' >&2
  exit 1
}

root=/root/soulful-bot-v2
live_root=/root/soulful-bot
staging_env="$root/.env.staging"
v2_prod_env="$root/.env.prod"
live_env="$live_root/.env.prod"
image="soulful-bot:$expected_sha"
expected_bot_id=7180220402
expected_bot_username=soulfulTestBot

# Compose prefers process environment over env files. Drop any inherited secrets.
unset BOT_TOKEN DATABASE_URL ADMIN_ID GEMINI_API_KEY GEMINI_MODEL \
  PGUSER PGPASSWORD PGPASSWORD_ENCODED PGDATABASE PGHOST PGPORT \
  RELEASE_ENV_FILE RELEASE_IMAGE RELEASE_CONTAINER_NAME || true

fingerprint() {
  docker inspect -f '{{.Id}} {{.State.StartedAt}} {{.State.Running}} {{.RestartCount}} {{.Config.Image}}' "$1"
}

require_running() {
  local name=$1
  local running
  running=$(docker inspect -f '{{.State.Running}}' "$name")
  [[ "$running" == true ]] || {
    echo "Required container $name is not running" >&2
    exit 1
  }
}

require_mode_600() {
  local file=$1
  [[ -f "$file" && -r "$file" ]] || {
    echo "Required environment file is missing: $file" >&2
    exit 1
  }
  [[ "$(stat -c '%a' "$file")" == 600 ]] || {
    echo "Environment file must be mode 600: $file" >&2
    exit 1
  }
}

require_running soulful-bot
require_running soulful-postgres
live_bot_before=$(fingerprint soulful-bot)
live_db_before=$(fingerprint soulful-postgres)
live_checkout_before=$(git -C "$live_root" rev-parse HEAD)

if docker inspect soulful-bot-v2 >/dev/null 2>&1; then
  prod_v2_running=$(docker inspect -f '{{.State.Running}}' soulful-bot-v2)
  [[ "$prod_v2_running" != true ]] || {
    echo 'Refusing staging deploy while the v2 production container is running' >&2
    exit 1
  }
fi

require_mode_600 "$staging_env"
require_mode_600 "$v2_prod_env"
require_mode_600 "$live_env"

python3 - "$staging_env" "$v2_prod_env" "$live_env" <<'PY'
import sys
from urllib.parse import urlparse, unquote

def load_env(path):
    values = {}
    with open(path, encoding="utf-8") as handle:
        for raw in handle:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
                value = value[1:-1]
            values[key.strip()] = value
    return values

staging = load_env(sys.argv[1])
v2_prod = load_env(sys.argv[2])
live = load_env(sys.argv[3])

def require(mapping, key, label):
    value = mapping.get(key, "")
    if not value:
        raise SystemExit(f"{label} is missing {key}")
    return value

staging_token = require(staging, "BOT_TOKEN", "staging env")
staging_db = require(staging, "DATABASE_URL", "staging env")
v2_prod_token = require(v2_prod, "BOT_TOKEN", "v2 production env")
v2_prod_db = require(v2_prod, "DATABASE_URL", "v2 production env")
live_token = require(live, "BOT_TOKEN", "live v1 env")

if staging_token == live_token or staging_token == v2_prod_token:
    raise SystemExit("Staging bot token matches a live or production token")
if staging_db == v2_prod_db:
    raise SystemExit("Staging database URL matches the v2 production database")

parsed = urlparse(staging_db)
host = (parsed.hostname or "").lower()
database = unquote((parsed.path or "").lstrip("/")).lower()
live_db_name = (live.get("PGDATABASE") or "").lower()
live_hosts = {
    "localhost",
    "127.0.0.1",
    "::1",
    "postgres",
    "soulful-postgres",
    "165.227.32.234",
}
if parsed.scheme not in {"postgres", "postgresql"}:
    raise SystemExit("Staging DATABASE_URL is not a Postgres URL")
if not host or host in live_hosts or host.endswith(".local"):
    raise SystemExit("Staging DATABASE_URL points at a local or live v1 host")
if parsed.port in {5432} and host.replace(".", "").isdigit():
    raise SystemExit("Staging DATABASE_URL points at a raw host address")
if database in {"soulfuldb", live_db_name} or "soulfuldb" in staging_db.lower():
    raise SystemExit("Staging DATABASE_URL points at the live v1 database")
if "neon.tech" not in host:
    raise SystemExit("Staging DATABASE_URL is not the Neon staging database")

print("Staging credentials are distinct from live v1 and v2 production")
PY

cd "$root"
test -z "$(git status --porcelain --untracked-files=no)"
git fetch --no-tags https://github.com/greco-code/soulful-bot.git refs/heads/codex/v2
test "$(git rev-parse FETCH_HEAD)" = "$expected_sha"
git checkout --detach "$expected_sha"
test "$(git rev-parse HEAD)" = "$expected_sha"

docker image inspect "$image" >/dev/null

export RELEASE_TARGET=staging
bash "$root/scripts/release.sh" migrate "$image" --production
bash "$root/scripts/release.sh" check "$image"
bash "$root/scripts/release.sh" deploy "$image" --activate

require_running soulful-bot-v2-staging
staging_image=$(docker inspect -f '{{.Config.Image}}' soulful-bot-v2-staging)
[[ "$staging_image" == "$image" ]] || {
  echo "Staging container image is $staging_image, expected $image" >&2
  exit 1
}

python3 - "$staging_env" "$expected_bot_id" "$expected_bot_username" <<'PY'
import json
import sys
import urllib.error
import urllib.request

def load_token(path):
    with open(path, encoding="utf-8") as handle:
        for raw in handle:
            line = raw.strip()
            if line.startswith("BOT_TOKEN="):
                value = line.split("=", 1)[1].strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
                    value = value[1:-1]
                return value
    raise SystemExit("Staging env is missing BOT_TOKEN")

token = load_token(sys.argv[1])
expected_id = int(sys.argv[2])
expected_username = sys.argv[3]
request = urllib.request.Request(f"https://api.telegram.org/bot{token}/getMe")
try:
    with urllib.request.urlopen(request, timeout=20) as response:
        payload = json.load(response)
except urllib.error.URLError:
    raise SystemExit("Staging bot identity check failed")

result = payload.get("result") or {}
bot_id = result.get("id")
username = result.get("username")
if not payload.get("ok") or bot_id != expected_id or username != expected_username:
    raise SystemExit("Staging container is not the test bot")
print(f"Staging bot identity confirmed: id={bot_id} username={username}")
PY

live_bot_after=$(fingerprint soulful-bot)
live_db_after=$(fingerprint soulful-postgres)
live_checkout_after=$(git -C "$live_root" rev-parse HEAD)
[[ "$live_bot_after" == "$live_bot_before" ]] || {
  echo 'Live v1 bot container changed during staging deploy' >&2
  exit 1
}
[[ "$live_db_after" == "$live_db_before" ]] || {
  echo 'Live v1 database container changed during staging deploy' >&2
  exit 1
}
[[ "$live_checkout_after" == "$live_checkout_before" ]] || {
  echo 'Live v1 checkout changed during staging deploy' >&2
  exit 1
}

if docker inspect soulful-bot-v2 >/dev/null 2>&1; then
  prod_v2_running=$(docker inspect -f '{{.State.Running}}' soulful-bot-v2)
  [[ "$prod_v2_running" != true ]] || {
    echo 'v2 production container started during staging deploy' >&2
    exit 1
  }
fi

echo "Staging deploy ready: $image"
echo "Live v1 bot fingerprint unchanged: $live_bot_after"
echo "Live v1 database fingerprint unchanged: $live_db_after"
