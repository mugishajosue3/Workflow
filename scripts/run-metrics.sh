#!/usr/bin/env bash
# usage: run-metrics.sh RUN_ID
set -euo pipefail

if [[ $# -ne 1 || -z "${1:-}" ]]; then
  echo "usage: run-metrics.sh RUN_ID" >&2
  exit 2
fi

RUN="$1"
run=$(gh run view "$RUN" --json startedAt,updatedAt,conclusion)
jobs=$(gh api "repos/{owner}/{repo}/actions/runs/$RUN/jobs")

jq -r --arg run "$RUN" \
  '"run=\($run) total_s=\((.updatedAt|fromdateiso8601)-(.startedAt|fromdateiso8601)) conclusion=\(.conclusion)"' \
  <<<"$run"

jq -r '
  .jobs[] | .name as $job | .steps[]
  | select(.started_at != null and .completed_at != null)
  | [$job, .name, .conclusion,
     ((.completed_at|fromdateiso8601) - (.started_at|fromdateiso8601))]
  | @tsv' <<<"$jobs"

step_duration() {
  jq -r --arg pattern "$1" '
    [.jobs[].steps[]
      | select(.name | test($pattern; "i"))
      | select(.started_at != null and .completed_at != null)
      | ((.completed_at|fromdateiso8601) - (.started_at|fromdateiso8601))]
    | if length == 0 then "unavailable" else .[0] end
  ' <<<"$jobs"
}

e2e=$(step_duration 'E2E')
build=$(step_duration 'Production build|Build')

peaks=$(gh run view "$RUN" --log |
  sed -nE 's/.*peak_mem_mb=([0-9]+) peak_disk_delta_mb=([0-9]+) samples=[0-9]+.*/\1 \2/p' |
  tail -n 1)

if [[ -n "$peaks" ]]; then
  read -r peak_ram peak_disk <<<"$peaks"
else
  peak_ram=unavailable
  peak_disk=unavailable
fi

printf 'e2e_s=%s build_s=%s peak_ram_mb=%s peak_disk_delta_mb=%s\n' \
  "$e2e" "$build" "$peak_ram" "$peak_disk"

start=$(jq -r '.startedAt' <<<"$run")
failure=$(jq -r '
  [.jobs[].steps[] | select(.conclusion == "failure") | .completed_at]
  | map(select(. != null))
  | min // empty' <<<"$jobs")

if [[ -n "$failure" ]]; then
  elapsed=$(( $(date -u -d "$failure" +%s) - $(date -u -d "$start" +%s) ))
  echo "time_to_first_failure_s=$elapsed"
else
  echo "time_to_first_failure_s=none"
fi
