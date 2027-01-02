#!/usr/bin/env bash
# Install a browser for the office screens. A download sometimes hangs, so a slow attempt is stopped and repeated.
set -euo pipefail
cli=node_modules/playwright-core/cli.js
for attempt in 1 2 3; do
  # The system packages are installed as root, so that stopping an attempt also stops apt. It would keep its lock.
  if sudo timeout --kill-after=10 100 "$(command -v node)" "$cli" install-deps "$1" &&
    timeout --kill-after=10 60 node "$cli" install "$1"; then exit 0; fi
  echo "Attempt $attempt to install $1 did not finish" >&2
  sudo dpkg --configure -a
done
exit 1
