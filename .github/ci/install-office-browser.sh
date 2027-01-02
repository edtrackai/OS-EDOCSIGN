#!/usr/bin/env bash
# Install a browser for the office screens. A download sometimes hangs, so a slow attempt is stopped and repeated.
# What was downloaded stays, so the next attempt goes on from there.
set -euo pipefail
cli=node_modules/playwright-core/cli.js
# The workflow keeps this folder and the one of the browsers for the next run.
packages=$HOME/ci-packages
for attempt in 1 2 3; do
  # The system packages are installed as root, so that stopping an attempt also stops apt. It would keep its lock.
  if sudo timeout --kill-after=10 160 bash .github/ci/system-packages.sh "$packages" "$(command -v node)" "$cli" install-deps "$1" &&
    timeout --kill-after=10 60 node "$cli" install "$1"; then exit 0; fi
  echo "Attempt $attempt to install $1 did not finish" >&2
  # apt ends what it is unpacking before it stops, and holds its lock until then.
  sudo timeout 90 bash -c 'while fuser --silent /var/lib/dpkg/lock-frontend; do sleep 1; done' || true
  sudo dpkg --configure -a
done
exit 1
