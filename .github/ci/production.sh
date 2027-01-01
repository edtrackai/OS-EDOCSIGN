#!/usr/bin/env bash
set -euo pipefail
umask 077
compose=(docker compose --project-name esign-ci-production --env-file .env.ci -f compose.production.example.yaml -f .github/ci/production.override.yaml)
postgres_password=$(openssl rand -hex 24)
app_password=$(openssl rand -hex 24)
admin_password=$(openssl rand -hex 24)
cat > .env.ci <<ENV
POSTGRES_PASSWORD=$postgres_password
DATABASE_URL=postgres://osedocsign:$app_password@db:5432/osedocsign?sslmode=disable
BASE_URL=https://localhost
LINK_KEY=$(openssl rand -base64 32)
WEBHOOK_ENCRYPTION_KEY=$(openssl rand -base64 32)
PROOF_SIGNING_KEY=$(openssl rand -base64 32)
SMTP_HOST=localhost
SMTP_PORT=1025
SMTP_FROM=signing@example.com
SMTP_USER=trial
SMTP_PASSWORD=$(openssl rand -hex 24)
ENV
trap ' "${compose[@]}" down --volumes || true; rm -f .env.ci' EXIT
"${compose[@]}" up -d --wait db
"${compose[@]}" exec -T db psql -U postgres -v ON_ERROR_STOP=1 -v password="$app_password" -v admin_password="$admin_password" <<'SQL'
CREATE ROLE osedocsign LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'password';
CREATE ROLE osedocsign_migrator LOGIN NOSUPERUSER BYPASSRLS PASSWORD :'admin_password';
CREATE DATABASE osedocsign OWNER osedocsign_migrator;
SQL
"${compose[@]}" build app
"${compose[@]}" run --rm -e "ADMIN_DATABASE_URL=postgres://osedocsign_migrator:$admin_password@db:5432/osedocsign?sslmode=disable" app migrate
# Only this start publishes the proxy ports; the migration run publishes none.
port_filter='( sport = :80 or sport = :443 )'
port_listeners() {
  if command -v ss >/dev/null; then
    ss -H -ltn "$port_filter" | awk '$4 ~ /^(127\.0\.0\.1|0\.0\.0\.0|\*|\[::\]):(80|443)$/'
  else
    node --input-type=module <<'JS'
import net from 'node:net';
async function probe(port) {
  const host = '127.0.0.1';
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', error => {
      if (error.code === 'EADDRINUSE') console.log(host + ':' + port + ' is occupied');
      else if (!['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) {
        console.error('Cannot check ' + host + ':' + port + ': ' + error.code);
        process.exitCode = 1;
      }
      resolve();
    });
    server.listen({port, host}, () => server.close(resolve));
  });
}
for (const port of [80, 443]) {
  await probe(port);
}
JS
  fi
}
show_listeners() {
  if command -v ss >/dev/null; then
    if command -v sudo >/dev/null && sudo -n ss -ltnp "$port_filter"; then return; fi
    ss -ltnp "$port_filter"
  else
    echo 'ss is unavailable; checking whether the proxy ports can be bound.'
    port_listeners
  fi
}
show_listeners
listeners=$(port_listeners)
if [[ -n "$listeners" ]]; then
  echo 'Waiting up to 60 seconds for ports 80 and 443 to become free.'
  deadline=$((SECONDS + 60))
  while [[ -n "$listeners" ]]; do
    if (( SECONDS >= deadline )); then
      echo 'Production proxy ports are still occupied.' >&2
      show_listeners >&2
      exit 1
    fi
    sleep 1
    listeners=$(port_listeners)
  done
  show_listeners
fi
if ! "${compose[@]}" up -d app proxy mail; then
  show_listeners >&2
  exit 1
fi
cert=$(mktemp)
trap ' "${compose[@]}" down --volumes || true; rm -f .env.ci "$cert"' EXIT
for attempt in $(seq 1 60); do
  if "${compose[@]}" exec -T proxy cat /data/caddy/pki/authorities/local/root.crt > "$cert" 2>/dev/null &&
     curl --resolve localhost:443:127.0.0.1 --fail --silent --cacert "$cert" https://localhost/readyz >/dev/null; then break; fi
  sleep 1
done
curl --resolve localhost:443:127.0.0.1 --fail --silent --cacert "$cert" https://localhost/readyz >/dev/null
account=$("${compose[@]}" exec -T app node dist/index.js create-account "Proxy trial")
key=$("${compose[@]}" exec -T app node dist/index.js create-key "$account" "Proxy trial" documents:write,documents:read,requests:write,requests:read)
export API_KEY
API_KEY=$(jq -er .plaintext <<< "$key")
NODE_EXTRA_CA_CERTS="$cert" BASE_URL=https://localhost node --dns-result-order=ipv4first .github/ci/proxy-sign.mjs
