#!/usr/bin/env bash
# Install a browser for the office screens. A download sometimes hangs, so a slow attempt is stopped and repeated.
# What was downloaded stays, so the next attempt goes on from there.
set -euo pipefail
cli=node_modules/playwright-core/cli.js
sudo install -m 644 .github/ci/apt.conf /etc/apt/apt.conf.d/99-ci-slow-mirror
# WebKit needs many more system packages than the others.
limit=100
if [ "$1" = webkit ]; then limit=160; fi
for attempt in 1 2 3; do
  # The system packages are installed as root, so that stopping an attempt also stops apt. It would keep its lock.
  if sudo timeout --kill-after=10 "$limit" "$(command -v node)" "$cli" install-deps "$1" &&
    timeout --kill-after=10 60 node "$cli" install "$1"; then exit 0; fi
  echo "Attempt $attempt to install $1 did not finish" >&2
  sudo dpkg --configure -a
done
exit 1
