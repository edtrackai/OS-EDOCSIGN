#!/usr/bin/env bash
set -euo pipefail

if [ -e .env ]; then
  echo 'The local trial requires a fresh checkout without an existing .env.' >&2
  exit 1
fi

pnpm install --frozen-lockfile
pnpm build
# Generate throwaway credentials without printing them.
postgres_password=$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")
admin_password=$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")
app_password=$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")
link_key=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))")
webhook_key=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))")
proof_key=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))")
umask 077
cat > .env <<ENV
POSTGRES_PASSWORD=$postgres_password
DATABASE_URL=postgres://osedocsign:$app_password@db:5432/osedocsign
ADMIN_DATABASE_URL=postgres://osedocsign_migrator:$admin_password@db:5432/osedocsign
BASE_URL=http://localhost:3000
LINK_KEY=$link_key
WEBHOOK_ENCRYPTION_KEY=$webhook_key
PROOF_SIGNING_KEY=$proof_key
SMTP_FROM=signing@example.com
OFFICE_FRAME_ORIGINS=http://localhost:4000
ENV

docker compose up -d --wait db
docker compose exec -T db psql -U postgres -v ON_ERROR_STOP=1 -v password="$app_password" -v admin_password="$admin_password" <<'SQL'
CREATE ROLE osedocsign LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'password';
CREATE ROLE osedocsign_migrator LOGIN NOSUPERUSER BYPASSRLS PASSWORD :'admin_password';
CREATE DATABASE osedocsign OWNER osedocsign_migrator;
SQL
export ADMIN_DATABASE_URL="postgres://osedocsign_migrator:$admin_password@db:5432/osedocsign"
docker compose build app
docker compose run --rm -e ADMIN_DATABASE_URL app migrate
unset ADMIN_DATABASE_URL
docker compose up -d app mail

for attempt in $(seq 1 60); do
  if curl --fail --silent http://localhost:3000/readyz >/dev/null; then break; fi
  sleep 1
done
curl --fail --silent http://localhost:3000/readyz >/dev/null

account_id=$(docker compose exec -T app node dist/index.js create-account "Test account")
key_result=$(docker compose exec -T app node dist/index.js create-key "$account_id" "Test key" documents:write,documents:read,requests:write,requests:read,webhooks:manage)
API_KEY=$(node -e "process.stdin.on('data', b => console.log(JSON.parse(b).plaintext))" <<<"$key_result")
unset key_result
export API_KEY
node examples/outside-client/compose-demo.mjs
unset API_KEY
