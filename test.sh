#!/usr/bin/env bash
set -euo pipefail

url=${1:-http://127.0.0.1:3000}
fixtures="$(dirname "$0")/test/decisions.json"
jq -e '.decisions | type == "array" and length > 0' "$fixtures" >/dev/null

if [[ -n ${AUTHZEN_PDP_API_KEY:-} && $url != https://* ]]; then
  echo 'Use an HTTPS gateway URL when sending AUTHZEN_PDP_API_KEY.' >&2
  exit 1
fi

jq -c '.decisions[]' "$fixtures" | while IFS= read -r entry; do
  request=$(jq -c '.request' <<<"$entry")
  expected=$(jq -r '.expected | select(type == "boolean")' <<<"$entry")
  decision=$(
    printf 'Authorization: %s\n' "${AUTHZEN_PDP_API_KEY:-}" |
      curl --fail --silent --show-error --max-time 30 --header @- \
        --header 'Content-Type: application/json' --data "$request" \
        --url "${url%/}/access/v1/evaluation" |
      jq -r '.decision | select(type == "boolean")'
  )
  if [[ -z $decision || $decision != "$expected" ]]; then
    printf 'Failed %s. Expected %s, got %s\n' "$request" "$expected" "${decision:-no decision}" >&2
    exit 1
  fi
  printf 'PASS %s\n' "$request"
done
