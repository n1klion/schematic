#!/usr/bin/env bash
# Creates the local development user (idempotent). Server must be running on $SERVER (default 127.0.0.1:8080).
#   email: dev@schematic.test   password: schematic-dev
set -euo pipefail
server="${SERVER:-http://127.0.0.1:8080}"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$server/api/auth/signup" -H 'Content-Type: application/json' \
  -d '{"email":"dev@schematic.test","name":"Dev User","password":"schematic-dev"}')
case "$code" in
  201) echo "created dev@schematic.test" ;;
  409) echo "dev@schematic.test already exists" ;;
  *) echo "signup failed with HTTP $code" >&2; exit 1 ;;
esac
