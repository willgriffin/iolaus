#!/usr/bin/env bash
# Runs a built site image the way a hosted deployment does: production mode,
# read-only, with the memory limits of the shipped manifests, on an empty
# PostgreSQL database. Source-tree checks run without NODE_ENV=production and
# cannot catch a refusal or memory failure that only the image has.
#
# Usage: verify-hosted-image.sh IMAGE POSTGRES_ADMIN_URL [DOCKER_NETWORK]
# Extra docker arguments can be passed in VERIFY_IMAGE_DOCKER_ARGS.
set -euo pipefail

image="$1"
admin_url="$2"
network="${3:-host}"
app_id="iolaus-image-check"
database="iolaus_image_check_$$"
name="iolaus-image-check-$$"
logs="$(mktemp -d)"
read -r -a extra <<<"${VERIFY_IMAGE_DOCKER_ARGS:-}"

psql_admin() {
  docker run --rm --network "${network}" postgres:16-alpine \
    psql "${admin_url}" -v ON_ERROR_STOP=1 -qc "$1"
}

cleanup() {
  docker rm -f "${name}-web" "${name}-worker" >/dev/null 2>&1 || true
  psql_admin "DROP DATABASE IF EXISTS ${database} WITH (FORCE)" || true
  rm -rf "${logs}"
}
trap cleanup EXIT

# shellcheck disable=SC2054 # the commas are docker mount options
common=(
  --network "${network}" --read-only --cap-drop ALL
  --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,size=512m
  --env HOME=/tmp --env XDG_CACHE_HOME=/tmp/cache
  --env "DATABASE_URL=${admin_url%/*}/${database}"
  --env "SMRT_APP_ID=${app_id}" --env SMRT_BACKGROUND_JOBS=false
  --env IOLAUS_DB_POOL_MAX=2 --env IOLAUS_WORKSPACE_MODE=shared
  --env IOLAUS_PUBLIC_URL=https://127.0.0.1:1
  --env IOLAUS_PUBLIC_SEARCH_ENABLED=true
  --env "IOLAUS_PUBLIC_READ_DATABASE_URL=${admin_url%/*}/${database}"
  --env IOLAUS_PUBLIC_CURSOR_SECRET=synthetic-image-check-cursor-secret
  --env IOLAUS_OIDC_SERVER_URL=https://127.0.0.1:1
  --env IOLAUS_OIDC_REALM=image-check --env IOLAUS_OIDC_CLIENT_ID=image-check
  ${extra[@]+"${extra[@]}"}
)

run() {
  local label="$1" memory="$2"
  shift 2
  if ! docker run --rm --memory "${memory}" --memory-swap "${memory}" \
    "${common[@]}" "${image}" sh -ec "$*" >"${logs}/${label}" 2>&1; then
    echo "${label}: failed"
    tail -40 "${logs}/${label}"
    return 1
  fi
  echo "${label}: ok"
}

# Waits for a long-running container to pass a check, then stops it.
serve() {
  local label="$1" memory="$2" check="$3"
  shift 3
  docker run -d --name "${name}-${label}" --memory "${memory}" \
    --memory-swap "${memory}" "${common[@]}" --env PORT=3971 \
    "${image}" "$@" >/dev/null
  for _ in $(seq 90); do
    if eval "${check}" >/dev/null 2>&1; then
      echo "${label}: ok"
      docker rm -f "${name}-${label}" >/dev/null
      return 0
    fi
    [ "$(docker inspect -f '{{.State.Running}}' "${name}-${label}")" = true ] ||
      break
    sleep 1
  done
  echo "${label}: failed"
  docker logs --tail 40 "${name}-${label}" 2>&1
  return 1
}

migrate='NODE_OPTIONS=--max-old-space-size=768 node --import tsx apps/site/scripts/db-migrate.ts'
ready='NODE_OPTIONS=--max-old-space-size=768 node --import tsx apps/site/scripts/db-monitor-readiness.mjs'
monitor='node --import tsx apps/site/scripts/deployment-monitor.ts'
# shellcheck disable=SC2016
page='fetch("http://127.0.0.1:3971/opportunities/").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))'

psql_admin "CREATE DATABASE ${database}"
run migrate 1g "${migrate} --maintenance-window"
run migrate-again 1g "${migrate}"
run monitor-readiness 1g "${ready}"
# Limits of deploy/self-hosted/base/queue-provider-monitor.yaml.
run monitor 256m "${monitor}"
serve web 1g "docker exec ${name}-web node -e '${page}'" node apps/site/build
serve worker 1g \
  "docker logs ${name}-worker 2>&1 | grep -q 'SMRT jobs worker started'" \
  node --import tsx apps/site/scripts/jobs-worker.ts
