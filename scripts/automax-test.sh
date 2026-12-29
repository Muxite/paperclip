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
# Usage: scripts/automax-test.sh [--gate] [--quick] [--list] [--batch N] [--cap GiB] [--base TAG] [--from N]
#   --gate    the short set that decides whether a build may go live (scripts/automax-gate-tests.txt, ~5 min); the full
#             run is the nightly job, alone on the host (deploy/systemd/automax-paperclip-fulltest.*)
#   --quick   only changed tests + tests next to changed files (skip the importer sweep)
#   --list    print the selected files with the reason and exit
#   --from N  start at batch N (resume after a failure)
set -uo pipefail
# Upstream CI runs with umask 022. Under a desktop umask of 002 the test fixtures' fake sandbox copies (fs.cp)
# leave group-writable parents, and the restore helper's safety check rightly refuses them (unsafe_restore_lock).
umask 022
# The host's run cap belongs to the running service, not to the tests. An agent's own environment can carry
# AUTOMAX_MAX_LOCAL_RUNS=4 (AUT-515: it made P6-23 AgentRunSlotsFull fail in batch 8). Unset here, so every suite
# run sees the code's defaults whatever the caller exports.
unset AUTOMAX_MAX_LOCAL_RUNS AUTOMAX_RESERVED_LOCAL_RUNS
# A later job starts with a near-empty environment; vitest then colours its summary line, and the pass check below
# (^ +Tests +N passed) misses it. NO_COLOR keeps the line plain (AUT-515).
export NO_COLOR=1
# A later job's PATH has no ~/.cargo/bin, so the dot-runner test's cargo build stops with spawnSync cargo ENOENT (AUT-515).
if ! command -v cargo >/dev/null 2>&1 && [ -x "$HOME/.cargo/bin/cargo" ]; then export PATH="$HOME/.cargo/bin:$PATH"; fi

cd "$(git rev-parse --show-toplevel)"

# Run every test in a private temp dir with no git metadata above it (AUT-356). A stray /tmp/.git (empty dir
# found 2026-12-20) made git-mount-boundary, heartbeat-stop-queued-task, heartbeat-native-restart-suspension,
# heartbeat-retry-scheduling and low-trust-red-team-routes fail: their fixtures under os.tmpdir() see a
# "git repo" above them. Refuse to run rather than report failures that are the host's, not the code's.
tmp_base=${AUTOMAX_TEST_TMP_BASE:-$HOME/.cache/automax-test}
mkdir -p "$tmp_base" && run_tmp=$(mktemp -d "$tmp_base/run.XXXXXX") || { echo "cannot make test temp dir under $tmp_base" >&2; exit 2; }
trap 'rm -rf "$run_tmp"' EXIT
export TMPDIR="$run_tmp"
d=$run_tmp
while :; do
  for name in .git HEAD objects refs; do
    if [ -e "$d/$name" ] || [ -L "$d/$name" ]; then
      echo "refusing to run: git metadata at $d/$name sits above the test temp dir; set AUTOMAX_TEST_TMP_BASE or remove it" >&2
      exit 2
    fi
  done
  [ "$d" = / ] && break
  d=$(dirname "$d")
done

batch=8 cap=5 gate=0 quick=0 list=0 base="" from=1
while [ $# -gt 0 ]; do
  case "$1" in
    --gate) gate=1 ;;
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
if [ "$gate" = 1 ]; then
  mapfile -t files < <(grep -vE '^\s*(#|$)' scripts/automax-gate-tests.txt | while read -r f; do [ -f "$f" ] && echo "$f" || echo "gate list names a missing file: $f" >&2; done)
  [ "$(grep -cvE '^\s*(#|$)' scripts/automax-gate-tests.txt)" -eq "${#files[@]}" ] || { echo "gate list is stale; fix scripts/automax-gate-tests.txt" >&2; exit 2; }
else
mapfile -t files < <(
  {
    echo "$changed" | "${selector[@]}" $([ "$quick" = 1 ] && echo --no-importers)
    find ui/src/automax -name "*.test.ts" -o -name "*.test.tsx" 2>/dev/null
  } | sort -u
)
fi
if [ "$list" = 1 ]; then echo "$changed" | "${selector[@]}" --why $([ "$quick" = 1 ] && echo --no-importers); exit 0; fi
# Group by vitest project (nearest dir with a vitest.config.*): each batch runs from its project root, so the
# CLI's longer timeouts win over the project config (root-level flags do not reach projects). Under RAM
# pressure module graphs load slowly and the default 30 s hooks time out with no test run at all.
pkg_of() { local d; d=$(dirname "$1"); while [ "$d" != . ] && ! ls "$d"/vitest.config.* >/dev/null 2>&1; do d=$(dirname "$d"); done; echo "$d"; }
mapfile -t files < <(for f in "${files[@]}"; do printf '%s\t%s\n' "$(pkg_of "$f")" "$f"; done | sort | cut -f2)
chunks=(); cur=""; cnt=0; line=""
for f in "${files[@]}"; do
  p=$(pkg_of "$f")
  if [ "$p" != "$cur" ] || [ "$cnt" -ge "$batch" ]; then [ -n "$line" ] && chunks+=("$line"); line="$p"; cur="$p"; cnt=0; fi
  line+=$'\t'"${f#"$p"/}"; cnt=$((cnt + 1))
done
[ -n "$line" ] && chunks+=("$line")
n=${#files[@]}
batches=${#chunks[@]}
# An empty selection is not a green run (AUT-356: "0 batches green" was stamped as tests-green).
if [ "$n" -eq 0 ] || [ "$batches" -eq 0 ]; then echo "no test files selected; nothing ran, refusing to report green" >&2; exit 1; fi
echo "selected $n test files in $batches batches of <= $batch (grouped by vitest project)"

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
ran_ok=0
log_dir=${AUTOMAX_TEST_LOG_DIR:-$(mktemp -d "$tmp_base/logs.XXXXXX")}  # outside run_tmp: logs outlive the run
start=$(date +%s)
for ((b = 0; b < batches; b++)); do
  num=$((b + 1))
  [ "$num" -lt "$from" ] && continue
  IFS=$'\t' read -r -a chunk <<<"${chunks[$b]}"; pdir=${chunk[0]}; chunk=("${chunk[@]:1}")
  wait_for_ram
  log="$log_dir/batch-$num.log"
  printf 'batch %d/%d (%s, %d files) ... ' "$num" "$batches" "$pdir" "${#chunk[@]}"
  # A batch counts as green only if vitest exits 0 AND reports a test count: exit 0 with no "Tests" line ran nothing.
  if (cd "$pdir" && nice -n 10 "$capped" "$cap" -- npx vitest run --maxWorkers="${AUTOMAX_TEST_WORKERS:-1}" \
       --hookTimeout="${AUTOMAX_TEST_HOOK_MS:-180000}" --testTimeout="${AUTOMAX_TEST_MS:-120000}" "${chunk[@]}") >"$log" 2>&1 \
     && grep -qE '^ +Tests +[0-9]+ passed' "$log"; then
    echo "ok  $(grep -E '^ +Tests ' "$log" | tail -1 | sed 's/^ *//')"
    ran_ok=$((ran_ok + 1))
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
expected=$((batches - from + 1)); [ "$expected" -lt 1 ] && expected=0
if [ "$ran_ok" -eq 0 ] || [ "$ran_ok" -ne "$expected" ]; then
  echo "only $ran_ok of $expected batches ran green; refusing to report green" >&2
  exit 1
fi
[ "$gate" = 1 ] && echo "automax gate passed: $ran_ok/$batches batches green, $n files" && exit 0
echo "all automax regression tests passed: $ran_ok/$batches batches green, $n files"
