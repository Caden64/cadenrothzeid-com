#!/usr/bin/env bash
# Validate the checked-out revision. The CI state cache records that each task passed for its
# exact inputs, so every check that gates deployment belongs here, not in the workflow.
#   full    run every check using the dependency DAG (default)
#   format  only `prettier --check`
#   plan    run the comma-separated tasks listed in $CI_TASKS
set -euo pipefail

mode="${1:-full}"
need_format=0
need_build=0
need_types=0
need_content=0
need_workers=0
need_e2e=0
all_units=0
unit_files=()

case "$mode" in
  format)
    npm run format:check
    exit
    ;;
  full)
    need_format=1
    need_build=1
    need_types=1
    need_content=1
    need_workers=1
    need_e2e=1
    all_units=1
    ;;
  plan)
    if [[ -z ${CI_TASKS:-} ]]; then
      exit 0
    fi
    IFS=',' read -r -a requested <<< "$CI_TASKS"
    for task in "${requested[@]}"; do
      case "$task" in
        '') ;;
        format) need_format=1 ;;
        build) need_build=1 ;;
        types) need_types=1 ;;
        content) need_content=1 ;;
        workers) need_workers=1 ;;
        e2e) need_e2e=1 ;;
        unit:*)
          name="${task#unit:}"
          if [[ ! $name =~ ^[A-Za-z0-9._-]+$ ]]; then
            echo "Invalid unit test task: $task" >&2
            exit 2
          fi
          unit_files+=("tests/$name.test.mjs")
          ;;
        *)
          echo "Unknown validation task: $task" >&2
          exit 2
          ;;
      esac
    done
    ;;
  *)
    echo "Usage: bash scripts/ci-validate.sh [full|format|plan]" >&2
    exit 2
    ;;
esac

unit_cmd=()
unit_label=""
if [[ $all_units -eq 1 ]]; then
  unit_cmd=(npm test)
  unit_label="npm test"
elif [[ ${#unit_files[@]} -gt 0 ]]; then
  unit_cmd=(node --test --test-concurrency=4 "${unit_files[@]}")
  unit_label="${unit_cmd[*]}"
fi

post_labels=()
post_cmds=()
if [[ $need_types -eq 1 ]]; then
  if [[ $need_build -eq 1 || -d .astro ]]; then
    post_labels+=("npm run check:types")
    post_cmds+=("npm run check:types")
  else
    post_labels+=("npm run check")
    post_cmds+=("npm run check")
  fi
fi
if [[ $need_content -eq 1 ]]; then
  post_labels+=("npm run check:content")
  post_cmds+=("npm run check:content")
fi
if [[ $need_workers -eq 1 ]]; then
  post_labels+=("npm run check:workers")
  post_cmds+=("npm run check:workers")
fi
if [[ $need_e2e -eq 1 ]]; then
  post_labels+=("npm run test:e2e")
  post_cmds+=("npm run test:e2e")
fi

# Fast path: single non-build task runs directly without temp-dir/subshell overhead.
total_tasks=$((need_format + need_build + (${#unit_cmd[@]} > 0 ? 1 : 0) + ${#post_cmds[@]}))
if [[ $total_tasks -eq 0 ]]; then
  exit 0
fi
if [[ $total_tasks -eq 1 && $need_build -eq 0 ]]; then
  if [[ $need_format -eq 1 ]]; then
    exec npm run format:check
  elif [[ ${#unit_cmd[@]} -gt 0 ]]; then
    exec "${unit_cmd[@]}"
  else
    exec bash -c "${post_cmds[0]}"
  fi
fi

# DAG execution:
# - t=0: start format:check, unit tests, and astro build concurrently (unit tests build fixtures
#   in temp directories and never read portfolio/dist or .astro).
# - As soon as astro build completes and portfolio/dist matches Git, launch post-build checks
#   (types, content, workers, e2e) concurrently while unit tests and format:check keep running.
# - Wait for all launched jobs and emit grouped logs cleanly.
logs=$(mktemp -d)
trap 'rm -rf -- "$logs"' EXIT

pids=()
labels=()
log_files=()

launch() {
  local label="$1"
  shift
  local idx=${#pids[@]}
  local log="$logs/$idx"
  "$@" >"$log" 2>&1 &
  pids+=("$!")
  labels+=("$label")
  log_files+=("$log")
}

build_idx=-1
if [[ $need_format -eq 1 ]]; then
  launch "npm run format:check" npm run format:check
fi
if [[ ${#unit_cmd[@]} -gt 0 ]]; then
  launch "$unit_label" "${unit_cmd[@]}"
fi
if [[ $need_build -eq 1 ]]; then
  build_idx=${#pids[@]}
  launch "npm run build" npm run build
fi

status=0
build_ok=1
if [[ $need_build -eq 1 ]]; then
  if wait "${pids[$build_idx]}"; then
    result=ok
  else
    result=failed
    build_ok=0
    status=1
  fi
  echo "::group::${labels[$build_idx]} ($result)"
  cat -- "${log_files[$build_idx]}"
  echo "::endgroup::"

  if [[ $build_ok -eq 1 ]]; then
    if [[ -n $(git status --porcelain --untracked-files=all -- portfolio/dist) ]]; then
      git status --short --untracked-files=all -- portfolio/dist
      echo "Run npm run build and commit the updated portfolio/dist files." >&2
      build_ok=0
      status=1
    fi
  fi
fi

if [[ $build_ok -eq 1 ]]; then
  for i in "${!post_cmds[@]}"; do
    launch "${post_labels[$i]}" bash -c "${post_cmds[$i]}"
  done
fi

for i in "${!pids[@]}"; do
  if [[ $i -eq $build_idx ]]; then
    continue
  fi
  if wait "${pids[$i]}"; then
    result=ok
  else
    result=failed
    status=1
  fi
  echo "::group::${labels[$i]} ($result)"
  cat -- "${log_files[$i]}"
  echo "::endgroup::"
done

exit "$status"
