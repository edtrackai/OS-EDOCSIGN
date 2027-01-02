#!/usr/bin/env bash
# Install a browser for the office screens. The download sometimes hangs, so a slow attempt is stopped and repeated.
set -euo pipefail
for attempt in 1 2 3; do
  if timeout --kill-after=10 150 pnpm exec playwright-core install --with-deps "$1"; then exit 0; fi
  echo "Attempt $attempt to install $1 did not finish" >&2
done
exit 1
