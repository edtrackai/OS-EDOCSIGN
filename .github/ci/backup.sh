#!/usr/bin/env bash
# Back up a database with the job of the production example. It must work with a
# certificate that the job can check, and with no other encrypted connection.
set -euo pipefail
umask 077
folder=$(mktemp -d)
cat > "$folder/env" <<ENV
DATABASE_URL=unused
BASE_URL=https://localhost
LINK_KEY=unused
WEBHOOK_ENCRYPTION_KEY=unused
PROOF_SIGNING_KEY=unused
SMTP_HOST=unused
SMTP_FROM=unused
SMTP_USER=unused
SMTP_PASSWORD=unused
CERTIFICATES=$folder/certificates
ENV
compose=(docker compose --project-name esign-ci-backup --env-file "$folder/env" -f compose.production.example.yaml -f .github/ci/backup.override.yaml)
trap '"${compose[@]}" --profile backup down --volumes || true; rm -rf "$folder"' EXIT

mkdir -m 755 "$folder/certificates"
cd "$folder/certificates"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Test authority' -keyout ../ca.key -out ca.crt 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj '/CN=database' -keyout server.key -out ../server.csr 2>/dev/null
openssl x509 -req -days 2 -in ../server.csr -CA ca.crt -CAkey ../ca.key -CAcreateserial -extfile <(echo 'subjectAltName=DNS:database') -out server.crt 2>/dev/null
chmod 644 ./*
cd - >/dev/null

"${compose[@]}" up -d --wait database
"${compose[@]}" exec -T database psql -q -U postgres -c 'CREATE TABLE backup_probe(id int)'

job() { "${compose[@]}" run --rm -T "${@:2}" -e "BACKUP_DATABASE_URL=$1" backup; }
succeeds() {
  "${compose[@]}" run --rm -T --entrypoint sh backup -c 'rm -f /backups/*'
  job "$@"
  grep -q 'TABLE public backup_probe' <<<"$("${compose[@]}" run --rm -T --entrypoint sh backup -c 'pg_restore --list /backups/*.dump')"
  echo "backed up: $1"
}
refuses() {
  local output
  if output=$(job "${@:2}" 2>&1); then echo "accepted: $2" >&2; exit 1; fi
  grep -q "$1" <<<"$output" || { echo "another error for $2: $output" >&2; exit 1; }
  echo "refused: $2"
}
address=postgres://postgres:secret@database/postgres
authority=(-v "$folder/certificates/ca.crt:/database-ca.crt:ro")

succeeds "$address?sslrootcert=/database-ca.crt" "${authority[@]}"
succeeds "$address?sslmode=verify-full&sslrootcert=/database-ca.crt" "${authority[@]}"
# The public authorities are used when the address names no other.
succeeds "$address" -v "$folder/certificates/ca.crt:/etc/ssl/certs/ca-certificates.crt:ro"
public=$("${compose[@]}" run --rm -T --entrypoint grep backup -c 'BEGIN CERTIFICATE' /etc/ssl/certs/ca-certificates.crt)
[ "$public" -gt 50 ]
succeeds "$address?sslmode=disable" -e DATABASE_ALLOW_INSECURE=true

# What this image wrote is restored into a new database of another image, never by taking over its data.
"${compose[@]}" exec -T database psql -q -U postgres -c "INSERT INTO backup_probe VALUES(7)" -c 'CREATE DATABASE again'
succeeds "$address?sslmode=disable" -e DATABASE_ALLOW_INSECURE=true
"${compose[@]}" run --rm -T --entrypoint sh backup -c 'cat /backups/*.dump' | "${compose[@]}" exec -T database pg_restore --exit-on-error -U postgres -d again
[ "$("${compose[@]}" exec -T database psql -U postgres -d again -Atc 'SELECT id FROM backup_probe')" = 7 ]

# Everybody on the computer can see the words of a command. The password must not be one of them.
cat > "$folder/pg_dump" <<'SH'
#!/bin/sh
printf '%s|' "$PGPASSWORD" "$@"
SH
chmod 755 "$folder/pg_dump"
said=$(job 'postgres://backup:p%40 s%5cx%2541\n@database/postgres?sslmode=disable' -e DATABASE_ALLOW_INSECURE=true -v "$folder/pg_dump:/usr/local/bin/pg_dump:ro")
[[ $said == 'p@ s\x%41\n|--format=custom|'*'|postgres://backup@database/postgres?sslmode=disable|' ]] || { echo "the password is not where it should be: $said" >&2; exit 1; }

for query in '' '?sslmode=disable' '?sslmode=require' '?sslmode=verify-full&sslmode=disable' '?sslmode=verify-full&ssl=true' \
  '?sslmode=verify-full&requiressl=1' '?sslmode=verify-full&requiressl=0' '?sslmode=verify-full&ssl%6Dode=disable' '&sslmode=verify-full'; do
  refuses 'certificate verify failed' "$address$query"
done
refuses 'certificate verify failed' 'postgres://postgres:secret?sslmode=disable&b@database/postgres'
refuses 'does not match host name' "${address/@database/@other}?sslrootcert=/database-ca.crt" "${authority[@]}"
for other in '' 'host=database user=postgres password=secret sslmode=disable' "host=database sslmode = disable password=x&sslmode=verify-full"; do
  refuses 'Set BACKUP_DATABASE_URL' "$other"
done
