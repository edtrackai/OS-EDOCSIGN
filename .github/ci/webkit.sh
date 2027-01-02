#!/usr/bin/env bash
set -euo pipefail

# Install the precisely pinned browser on the runner, then run it in Debian 12.
browser_dir=$(mktemp -d "$(dirname "$PWD")/.webkit-ci.XXXXXX")
trap 'rm -rf "$browser_dir"' EXIT
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --prefix "$browser_dir" --no-package-lock --no-audit --no-fund playwright@1.52.0
archive="$browser_dir/webkit-debian-12.zip"
curl --fail --silent --show-error --location --retry 3 \
  https://cdn.playwright.dev/dbazure/download/playwright/builds/webkit/2158/webkit-debian-12.zip \
  --output "$archive"
printf '%s  %s\n' '60534054df19eda793100046e2ea01a68e760175dca2a5283fb0ebb56d1c8a14' "$archive" | sha256sum -c -
mkdir -p "$browser_dir/browsers/webkit-2158"
unzip -q "$archive" -d "$browser_dir/browsers/webkit-2158"

# The Compose service must already be running. Use a fresh disposable API key.
account=$(docker compose exec -T app node dist/index.js create-account 'WebKit browser trial')
API_KEY=$(docker compose exec -T app node dist/index.js create-key "$account" 'Browser test' documents:write,documents:read,requests:write,requests:read | node -e 'let s="";process.stdin.on("data",b=>s+=b);process.stdin.on("end",()=>console.log(JSON.parse(s).plaintext))')
export API_KEY BASE_URL=http://localhost:3000 MAIL_URL=http://localhost:8025

# A browser can crash with the small shared memory that Docker gives by default.
# The workflow keeps the system packages for the next run.
mkdir -p "$HOME/ci-packages"
docker run --rm -i --init --ipc=host --network host \
  --mount "type=bind,source=$PWD,target=/app,readonly" --workdir /app \
  --mount "type=bind,source=$browser_dir,target=/browser" \
  --mount "type=bind,source=$HOME/ci-packages,target=/packages" \
  -e API_KEY -e BASE_URL -e MAIL_URL node:22-bookworm bash -se <<'CONTAINER'
set -euo pipefail
export PLAYWRIGHT_MODULE=/browser/node_modules/playwright
export PLAYWRIGHT_BROWSERS_PATH=/browser/browsers
bash .github/ci/system-packages.sh /packages node "$PLAYWRIGHT_MODULE/cli.js" install-deps webkit
node scripts/page-browser-journeys.mjs webkit 18.4 --real-service iphone
CONTAINER
