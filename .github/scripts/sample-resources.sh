#!/usr/bin/env bash
# usage: sample-resources.sh OUT.csv (epoch,mem_used_mb,disk_used_mb every 2 s)
out="${1:-/tmp/res.csv}"
while true; do
 mem=$(free -m | awk '/^Mem:/ {print $3}')
 dsk=$(df -m / | awk 'NR==2 {print $3}')
 echo "$(date +%s),$mem,$dsk" >> "$out"
 sleep 2
done