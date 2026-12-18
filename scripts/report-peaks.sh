#!/usr/bin/env bash
awk -F, 'NR==1 {d0=$3} { if ($2>m) m=$2; if ($3>d) d=$3 }
 END { printf "peak_mem_mb=%d peak_disk_delta_mb=%d samples=%d\n", m, d-d0, NR }' "${1:-/tmp/res.csv}"