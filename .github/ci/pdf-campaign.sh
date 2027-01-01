#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
seed="${1:?Provide a campaign seed}"

# The package manager is pinned in package.json and the PDF dependencies in the lockfile.
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
corepack pnpm install --frozen-lockfile

# Compile the PDF and contract entry points independently of the service build.
corepack pnpm exec tsc --ignoreConfig --target ES2023 --module NodeNext \
  --moduleResolution NodeNext --lib ES2023 --types node --rootDir src --outDir dist \
  --strict --noUncheckedIndexedAccess --noImplicitReturns --noFallthroughCasesInSwitch \
  --isolatedModules --esModuleInterop --skipLibCheck src/pdf/index.ts
node scripts/copy-assets.mjs

campaign_venv="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/pdf-campaign.XXXXXXXX")"
trap 'rm -rf "$campaign_venv"' EXIT
python3 -m venv "$campaign_venv"
"$campaign_venv/bin/python" -m pip install --disable-pip-version-check --only-binary=:all: \
  'PyMuPDF==1.26.6' 'numpy==2.3.5'
export PATH="$campaign_venv/bin:$PATH"
# Every seed checks the same 200 mutations, with two inspection lanes. The
# safety deadline fails an incomplete run instead of changing its coverage.
node scripts/pdf-campaign.mjs --seed "$seed" --variants 200 --safety-seconds 300 --jobs 2
