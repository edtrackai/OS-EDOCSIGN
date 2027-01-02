#!/usr/bin/env bash
# run.sh <language> <docker image>: start a real signing service, run all cases, then take out every protection once.
# For a fresh checkout on a machine for tests (GitHub): it uses ports 443, 3000 and 8025 and an address of the internet.
set -euo pipefail
mkdir -p dist/hooks
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Test authority' -keyout dist/hooks/ca.key -out dist/hooks/ca.crt 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj '/CN=hooks.example.com' -keyout dist/hooks/server.key -out dist/hooks/server.csr 2>/dev/null
openssl x509 -req -in dist/hooks/server.csr -CA dist/hooks/ca.crt -CAkey dist/hooks/ca.key -CAcreateserial -days 2 \
  -extfile <(echo 'subjectAltName=DNS:hooks.example.com') -out dist/hooks/server.crt 2>/dev/null
chmod 644 dist/hooks/ca.crt
export COMPOSE_FILE=compose.yaml:connect/tests/compose.yaml
bash scripts/compose-demo.sh
sudo sysctl -q net.ipv4.ip_unprivileged_port_start=443

product=$(docker compose exec -T app node dist/index.js create-account "Example product")
key=$(docker compose exec -T app node dist/index.js create-key "$product" "Server" accounts:manage,sessions:create,documents:write,requests:write,requests:read,templates:write,webhooks:manage,look:manage)
SIGNING_KEY=$(jq -er .plaintext <<< "$key")
key=$(docker compose exec -T app node dist/index.js create-key "$product" "Only the screens" accounts:manage,sessions:create)
SCREENS_KEY=$(jq -er .plaintext <<< "$key")
single=$(docker compose exec -T app node dist/index.js create-account "One company")
key=$(docker compose exec -T app node dist/index.js create-key "$single" "Server" sessions:create,documents:write,requests:write,requests:read,webhooks:manage)
SINGLE_KEY=$(jq -er .plaintext <<< "$key")
export SIGNING_KEY SCREENS_KEY SINGLE_KEY HOOKS_TLS=dist/hooks
node connect/tests/run.mjs "$1" "$2"
node connect/tests/run.mjs --breaks "$1" "$2"
node connect/tests/example.mjs "$1" "$2"
node connect/tests/events.mjs "$1" "$2"
