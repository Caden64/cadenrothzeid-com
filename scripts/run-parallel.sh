#!/usr/bin/env bash
# Run independent commands concurrently, print each one's output as a block, and fail if any fail.
set -uo pipefail

logs=$(mktemp -d)
trap 'rm -rf -- "$logs"' EXIT
pids=()
index=0
for command in "$@"; do
  bash -c "$command" >"$logs/$index" 2>&1 &
  pids+=("$!")
  index=$((index + 1))
done

status=0
index=0
for command in "$@"; do
  if wait "${pids[$index]}"; then result=ok; else result=failed; status=1; fi
  echo "::group::$command ($result)"
  cat -- "$logs/$index"
  echo "::endgroup::"
  index=$((index + 1))
done
exit "$status"
