#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

candidate=${1:-}
digest_pattern='^[a-z0-9][a-z0-9._:/-]*@sha256:[a-f0-9]{64}$'
if [[ $# -ne 1 || ! $candidate =~ $digest_pattern ]]; then
  echo "Usage: bash deploy.sh registry/image@sha256:<digest>" >&2
  exit 1
fi

exec 9>.release.lock
if ! flock -n 9; then
  echo "Another Omni POS release is in progress." >&2
  exit 1
fi

previous=''
if [[ -f .active-image ]]; then
  previous=$(<.active-image)
  [[ $previous =~ $digest_pattern ]] || { echo "Invalid .active-image state." >&2; exit 1; }
fi

compose=(docker compose --env-file .env -f compose.yaml)
export APP_IMAGE=$candidate

# Keep the existing app serving while fetching the release and applying additive migrations.
"${compose[@]}" pull app
"${compose[@]}" up -d --wait --wait-timeout 60 db
"${compose[@]}" run --rm --no-deps app node src/migrate.js

state=$(mktemp .active-image.XXXXXX)
trap 'rm -f -- "$state"' EXIT
printf '%s\n' "$candidate" > "$state"
if "${compose[@]}" up -d --no-deps --pull never --wait --wait-timeout 45 app && mv -f -- "$state" .active-image; then
  echo "Release healthy: $candidate"
  exit 0
fi

echo "Release failed its startup or health checks: $candidate" >&2
"${compose[@]}" logs --tail 30 app >&2 || true
if [[ -z $previous ]]; then
  "${compose[@]}" stop app || true
  echo "First release failed. No previous image is recorded." >&2
  exit 1
fi

export APP_IMAGE=$previous
if "${compose[@]}" up -d --no-deps --pull never --wait --wait-timeout 45 app; then
  echo "Rollback healthy: $previous" >&2
  exit 1
fi
echo "Rollback failed. Inspect the app logs on the host." >&2
exit 2
