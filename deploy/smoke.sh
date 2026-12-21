#!/usr/bin/env bash
# Start the actual entry point without credentials, data mounts or networking.
set -euo pipefail
args=(--rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges)
if [[ -n ${2:-} ]]; then args+=(--user "$2"); fi
docker run "${args[@]}" "$1" node -e 'if (process.getuid() === 0) process.exit(1)'
status=0
output=$(timeout 25 docker run "${args[@]}" "$1" 2>&1) || status=$?
if [[ $status != 1 || $output != *'"msg":"Check configuration"'* ]]; then
  echo "Unexpected startup result without configuration (exit $status)" >&2
  exit 1
fi
