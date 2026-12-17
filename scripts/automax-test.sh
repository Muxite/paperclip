#!/usr/bin/env bash
# automax: regression suite for the automax patch branch. One command, non-zero exit on any failure.
#
# Runs, against the newest release tag the branch sits on (git describe):
#   - every test file the fork added or changed (incl. ui/src/automax, AgentConfigForm.render automax: cases)
#   - upstream tests next to each file the fork changed
#   - upstream server/shared tests that import a changed server/shared source (catches a rebase breaking upstream)
# and warns when an upstream (non-automax) file carries more than 30 changed lines, so rebases stay clean.
#
# Memory-safe for jifan (2026-12-16 OOM): files run in serial batches, each batch under
# ~/projects/automax/scripts/capped with nice -n 10 and --maxWorkers=1 (AUTOMAX_TEST_WORKERS), and a batch waits until
# `available` RAM is at least AUTOMAX_TEST_MIN_FREE_GIB (default 8).
#
# Usage: scripts/automax-test.sh [--quick] [--list] [--batch N] [--cap GiB] [--base TAG] [--from N]
#   --quick   only changed tests + tests next to changed files (skip the importer sweep)
#   --list    print the selected files with the reason and exit
#   --from N  start at batch N (resume after a failure)
set -uo pipefail

cd "$(git rev-parse --show-toplevel)"
batch=8 cap=5 quick=0 list=0 base="" from=1
while [ $# -gt 0 ]; do
  case "$1" in
    --quick) quick=1 ;;
    --list) list=1 ;;
    --batch) batch=$2; shift ;;
    --cap) cap=$2; shift ;;
    --base) base=$2; shift ;;
    --from) from=$2; shift ;;
    -h|--help) sed -n 2,18p "$0"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
base=${base:-$(git describe --tags --abbrev=0 --match 'v[0-9]*' HEAD)}
min_free=${AUTOMAX_TEST_MIN_FREE_GIB:-8}
capped=${AUTOMAX_CAPPED:-$HOME/projects/automax/scripts/capped}
[ -x "$capped" ] || { echo "missing $capped (RAM cap wrapper); refusing to run uncapped" >&2; exit 2; }

# Committed and uncommitted changes since the base, plus new untracked files, so it also checks work in progress.
changed=$({ git diff --name-only --diff-filter=d "$base"; git ls-files --others --exclude-standard; } | sort -u)
echo "automax-test: base $base, $(echo "$changed" | grep -c .) files changed since base"

# --- upstream diff size check -------------------------------------------------------------------
warn=0
while IFS=$'\t' read -r added removed file; do
  case "$file" in
    */automax/*|*automax*|AUTOMAX.md|scripts/automax-test*|pnpm-lock.yaml|*.test.ts|*.test.tsx) continue ;;
  esac
  [ "$added" = "-" ] && continue   # binary (fonts)
  total=$((added + removed))
  if [ "$total" -gt 30 ]; then
    echo "WARN upstream file with $total changed lines (+$added -$removed): $file"
    warn=$((warn + 1))
  fi
done < <(git diff --numstat "$base")
[ "$warn" -eq 0 ] && echo "upstream diff check: every touched upstream file is within 30 lines"

# --- test selection -----------------------------------------------------------------------------
selector=(node scripts/automax-test-select.mjs)
mapfile -t files < <(
  {
    echo "$changed" | "${selector[@]}" $([ "$quick" = 1 ] && echo --no-importers)
    find ui/src/automax -name "*.test.ts" -o -name "*.test.tsx" 2>/dev/null
  } | sort -u
)
if [ "$list" = 1 ]; then echo "$changed" | "${selector[@]}" --why $([ "$quick" = 1 ] && echo --no-importers); exit 0; fi
n=${#files[@]}
batches=$(( (n + batch - 1) / batch ))
echo "selected $n test files in $batches batches of $batch"

wait_for_ram() {
  local avail
  while :; do
    avail=$(free -g | awk '/^Mem:/ {print $7}')
    [ "${avail:-0}" -ge "$min_free" ] && return
    echo "  waiting: ${avail} GiB available < ${min_free} GiB"
    sleep 30
  done
}

failed_batches=()
log_dir=${AUTOMAX_TEST_LOG_DIR:-$(mktemp -d -t automax-test.XXXXXX)}
start=$(date +%s)
for ((b = 0; b < batches; b++)); do
  num=$((b + 1))
  [ "$num" -lt "$from" ] && continue
  chunk=("${files[@]:$((b * batch)):$batch}")
  wait_for_ram
  log="$log_dir/batch-$num.log"
  printf 'batch %d/%d (%d files) ... ' "$num" "$batches" "${#chunk[@]}"
  if nice -n 10 "$capped" "$cap" -- npx vitest run --maxWorkers="${AUTOMAX_TEST_WORKERS:-1}" "${chunk[@]}" >"$log" 2>&1; then
    echo "ok  $(grep -E '^ +Tests ' "$log" | tail -1 | sed 's/^ *//')"
  else
    echo "FAIL $(grep -E '^ +Tests ' "$log" | tail -1 | sed 's/^ *//')  log: $log"
    grep -E '^ (FAIL|×) ' "$log" | sort -u | head -20 | sed 's/^/    /'
    failed_batches+=("$num")
  fi
done
echo "done in $(( $(date +%s) - start ))s; logs in $log_dir"
if [ ${#failed_batches[@]} -gt 0 ]; then
  echo "FAILED batches: ${failed_batches[*]} (rerun one with --from N, or open its log)"
  exit 1
fi
echo "all automax regression tests passed"
