#!/usr/bin/env bash
set -euo pipefail

container=${1:?Usage: wait-for-polling.sh CONTAINER}
stable_checks=0

# Eleven observations two seconds apart prove at least 20 seconds of stability.
# A recreated deployment container must not restart during this readiness gate.
for ((attempt = 0; attempt < 60; attempt++)); do
  state=$(docker inspect -f '{{.State.Running}} {{.State.Restarting}} {{.RestartCount}} {{.State.StartedAt}}' "$container")
  read -r running restarting restarts started_at <<< "$state"

  if [[ "$running" != true || "$restarting" != false || "$restarts" != 0 ]]; then
    echo 'New bot container exited or restarted before readiness' >&2
    exit 1
  fi

  logs=$(docker logs --since "$started_at" "$container" 2>&1)

  if [[ "$logs" == *'Telegram polling request failed'* ||
        "$logs" == *'Bot startup or polling failed'* ||
        "$logs" == *'Starting graceful shutdown'* ]]; then
    echo 'New bot polling failed or stopped during readiness observation' >&2
    exit 1
  fi

  if [[ "$logs" == *'Telegram polling response received'* ]]; then
    stable_checks=$((stable_checks + 1))

    if ((stable_checks >= 11)); then
      echo 'Successful Telegram polling verified with 20 seconds of stable observation'
      exit 0
    fi
  fi

  sleep 2
done

echo 'New bot did not reach stable polling readiness after 60 readiness checks' >&2
exit 1
