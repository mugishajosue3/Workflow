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