#!/usr/bin/env bash
# Download images before a check uses them. The registry sometimes answers with an error for a moment.
set -euo pipefail
for image; do
  for wait in 5 15 30 0; do
    if docker pull --quiet "$image"; then continue 2; fi
    sleep "$wait"
  done
  echo "Could not download $image" >&2
  exit 1
done
