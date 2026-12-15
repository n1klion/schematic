#!/usr/bin/env bash
# Creates the local development users (idempotent). Server must be running on $SERVER (default 127.0.0.1:8080).
#   dev@schematic.test  / schematic-dev   (Dev User)
#   dev2@schematic.test / schematic-dev   (Second User, for sharing and notification checks)
set -euo pipefail
server="${SERVER:-http://127.0.0.1:8080}"
seed() {
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$server/api/auth/signup" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$1\",\"name\":\"$2\",\"password\":\"schematic-dev\"}")
  case "$code" in
    201) echo "created $1" ;;
    409) echo "$1 already exists" ;;
    *) echo "signup of $1 failed with HTTP $code" >&2; exit 1 ;;
  esac
}
seed dev@schematic.test "Dev User"
seed dev2@schematic.test "Second User"
