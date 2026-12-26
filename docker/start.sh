#!/bin/sh
# Builds and starts OrgSpec in Docker, then opens the dashboard.
#   docker/start.sh          your own OrgSpec
#   docker/start.sh --demo   a separate copy with made-up people, tickets and messages
set -eu
cd "$(dirname "$0")"

project=orgspec
if [ "${1:-}" = --demo ]; then
  project=orgspec-demo
  export ORGSPEC_DEMO=1 ORGSPEC_PORT="${ORGSPEC_PORT:-47330}" ORGSPEC_OAUTH_PORT="${ORGSPEC_OAUTH_PORT:-47329}"
elif [ $# -gt 0 ]; then
  echo 'Usage: docker/start.sh [--demo]' >&2
  exit 2
fi

# Sync hours and reminders follow the machine's time zone.
if [ -z "${TZ:-}" ] && [ -L /etc/localtime ]; then
  TZ=$(readlink /etc/localtime | sed 's|.*/zoneinfo/||')
  export TZ
fi

docker compose -p "$project" up --detach --build --wait
url=$(docker compose -p "$project" exec -T orgspec orgspec-login-url)
echo "OrgSpec is running: $url"
if command -v open >/dev/null 2>&1; then open "$url"
elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1 || true
fi
