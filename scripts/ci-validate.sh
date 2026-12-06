#!/usr/bin/env bash
# Validate the checked-out revision. The CI state cache records that each task passed for its
# exact inputs, so every check that gates deployment belongs here, not in the workflow.
#   full    run every check using the dependency DAG (default)
#   format  only `prettier --check`
#   plan    run the comma-separated tasks listed in $CI_TASKS
#
# DAG execution (two phases to avoid CPU/browser contention on small runners):
# - Phase 1 (t=0): run format:check, light unit tests, heavy unit tests, and astro build
#   concurrently (unit tests build fixtures in temp directories and never read portfolio/dist
#   or .astro). Starting heavy units at t=0 alongside the build — rather than deferring them
#   until after post-build checks — minimizes wall-clock time (two serial phases instead of
#   three) while eliminating overlap with post-build checks.
# - Barrier: wait for astro build (and verify portfolio/dist matches Git), and before starting
#   any post-build check wait for heavy unit tests to finish so their Astro fixture builds and
#   Chromium instances never compete with Playwright e2e or astro check.
# - Phase 2: launch post-build checks (types, content, workers, e2e) concurrently while light
#   unit tests and format:check (if still running) finish alongside them.
# - Finalize: wait for all remaining launched jobs (including heavy unit tests even if build
#   failed or portfolio/dist differed) and emit grouped logs cleanly.
#
# Serial mode: on a runner with one CPU or under 2 GB of memory, overlapping jobs starve each
# other (the Astro dev server in the Markdown tests timed out on a 1-vCPU, 1 GB runner). There
# every job runs alone, in the same order and with the same barriers, and `node --test` runs one
# file at a time. CI_SERIAL is exported so tests can run their own subtests one at a time too.
# Set CI_SERIAL=1 or CI_SERIAL=0 to override the detection.
set -euo pipefail

serial="${CI_SERIAL:-}"
if [[ -z $serial ]]; then
  serial=0
  cpus=$(nproc 2>/dev/null || echo 2)
  mem_kb=$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo 2>/dev/null || echo 0)
  if [[ $cpus -le 1 || ( $mem_kb -gt 0 && $mem_kb -lt 2097152 ) ]]; then
    serial=1
  fi
fi
if [[ $serial != 0 && $serial != 1 ]]; then
  echo "CI_SERIAL must be 0 or 1, not $serial" >&2
  exit 2
fi
export CI_SERIAL="$serial"
test_concurrency=4
if [[ $serial -eq 1 ]]; then
  test_concurrency=1
fi

# Browser/build-heavy unit tests (Astro fixture builds, dev server, Chromium).
# Partitioned from light unit tests so they never run concurrently with post-build checks.
heavy_unit_set=(
  "tests/frontend-interactions.test.mjs"
  "tests/markdown-content.test.mjs"
)

is_heavy_unit() {
  local candidate="$1"
  local heavy
  for heavy in "${heavy_unit_set[@]}"; do
    if [[ "$candidate" == "$heavy" ]]; then
      return 0
    fi
  done
  return 1
}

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

if [[ $all_units -eq 1 ]]; then
  shopt -s nullglob
  unit_files=(tests/*.test.mjs)
  shopt -u nullglob
  if [[ ${#unit_files[@]} -eq 0 ]]; then
    echo "No unit tests match tests/*.test.mjs. Run from the repository root." >&2
    exit 1
  fi
fi

light_unit_files=()
heavy_unit_files=()
if [[ ${#unit_files[@]} -gt 0 ]]; then
  for file in "${unit_files[@]}"; do
    if is_heavy_unit "$file"; then
      heavy_unit_files+=("$file")
    else
      light_unit_files+=("$file")
    fi
  done
fi

light_unit_cmd=()
light_unit_label=""
if [[ ${#light_unit_files[@]} -gt 0 ]]; then
  light_unit_cmd=(node --test "--test-concurrency=$test_concurrency" "${light_unit_files[@]}")
  if [[ $all_units -eq 1 ]]; then
    light_unit_label="unit tests (light)"
  else
    light_unit_label="${light_unit_cmd[*]}"
  fi
fi

heavy_unit_cmd=()
heavy_unit_label=""
if [[ ${#heavy_unit_files[@]} -gt 0 ]]; then
  heavy_unit_cmd=(node --test "--test-concurrency=$test_concurrency" "${heavy_unit_files[@]}")
  if [[ $all_units -eq 1 ]]; then
    heavy_unit_label="unit tests (heavy)"
  else
    heavy_unit_label="${heavy_unit_cmd[*]}"
  fi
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

has_light_units=$((${#light_unit_cmd[@]} > 0 ? 1 : 0))
has_heavy_units=$((${#heavy_unit_cmd[@]} > 0 ? 1 : 0))

# Fast path: single non-build task runs directly without temp-dir/subshell overhead.
total_tasks=$((need_format + need_build + has_light_units + has_heavy_units + ${#post_cmds[@]}))
if [[ $total_tasks -eq 0 ]]; then
  exit 0
fi
if [[ $total_tasks -eq 1 && $need_build -eq 0 ]]; then
  if [[ $need_format -eq 1 ]]; then
    exec npm run format:check
  elif [[ $has_light_units -eq 1 ]]; then
    exec "${light_unit_cmd[@]}"
  elif [[ $has_heavy_units -eq 1 ]]; then
    exec "${heavy_unit_cmd[@]}"
  else
    exec bash -c "${post_cmds[0]}"
  fi
fi

# DAG execution (see header comment for phase ordering).
logs=$(mktemp -d)
trap 'rm -rf -- "$logs"' EXIT

pids=()
labels=()
log_files=()
waited=()
job_ok=()

launch() {
  local label="$1"
  shift
  local idx=${#pids[@]}
  local log="$logs/$idx"
  "$@" >"$log" 2>&1 &
  pids+=("$!")
  labels+=("$label")
  log_files+=("$log")
  waited+=(0)
  job_ok+=(1)
  if [[ $serial -eq 1 ]]; then
    finish_job "$idx"
  fi
}

status=0
finish_job() {
  local idx="$1"
  local result=ok
  if [[ ${waited[$idx]} -eq 1 ]]; then
    return 0
  fi
  waited[$idx]=1
  if ! wait "${pids[$idx]}"; then
    job_ok[$idx]=0
    result=failed
    status=1
  fi
  echo "::group::${labels[$idx]} ($result)"
  cat -- "${log_files[$idx]}"
  echo "::endgroup::"
}

build_idx=-1
heavy_idx=-1
if [[ $need_format -eq 1 ]]; then
  launch "npm run format:check" npm run format:check
fi
if [[ $has_light_units -eq 1 ]]; then
  launch "$light_unit_label" "${light_unit_cmd[@]}"
fi
if [[ $has_heavy_units -eq 1 ]]; then
  heavy_idx=${#pids[@]}
  launch "$heavy_unit_label" "${heavy_unit_cmd[@]}"
fi
if [[ $need_build -eq 1 ]]; then
  build_idx=${#pids[@]}
  launch "npm run build" npm run build
fi

build_ok=1
if [[ $need_build -eq 1 ]]; then
  finish_job "$build_idx"
  if [[ ${job_ok[$build_idx]} -eq 0 ]]; then
    build_ok=0
  elif [[ -n $(git status --porcelain --untracked-files=all -- portfolio/dist) ]]; then
    git status --short --untracked-files=all -- portfolio/dist
    echo "Run npm run build and commit the updated portfolio/dist files." >&2
    build_ok=0
    status=1
  fi
fi

if [[ $build_ok -eq 1 && ${#post_cmds[@]} -gt 0 ]]; then
  # Drain heavy unit tests before launching post-build checks so they never overlap with e2e.
  if [[ $heavy_idx -ge 0 ]]; then
    finish_job "$heavy_idx"
  fi
  for i in "${!post_cmds[@]}"; do
    launch "${post_labels[$i]}" bash -c "${post_cmds[$i]}"
  done
fi

for i in "${!pids[@]}"; do
  finish_job "$i"
done

exit "$status"
