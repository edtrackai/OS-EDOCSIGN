#!/usr/bin/env bash
# The role that owns the tables makes the backups. It sees everything that the administrator sees, and it cannot leave its database.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
install_first
client sign first
# Two products and a customer, so that the protection of the rows would hide something from a role that it applies to.
key=$(<"$space/key")
server product 'Another product' --scopes accounts:manage,documents:write,requests:write,requests:read | sed -n 's/^Key: //p' >"$space/key"
client sign other
echo "$key" >"$space/key"
everything_sent
docker stop osedocsign-app-1 >/dev/null
db=osedocsign-db-1

step 'Its dump is the same as the one of the administrator'
for role in postgres osedocsign_migrator; do
  docker exec "$db" pg_dump --format=custom --username="$role" --dbname=osedocsign >"$space/$role.dump"
  docker exec -i "$db" pg_restore --file=- <"$space/$role.dump" | grep -v -E '^.(un)?restrict ' >"$space/$role.sql"
done
cmp "$space/postgres.sql" "$space/osedocsign_migrator.sql" || wrong 'the backup would miss something'
grep -c '^CREATE POLICY' "$space/osedocsign_migrator.sql"
[ "$(docker exec "$db" psql -U postgres -d osedocsign -Atc "SELECT DISTINCT relowner::regrole FROM pg_class WHERE relnamespace='esign'::regnamespace")" = osedocsign_migrator ] || wrong 'something belongs to another role'

step 'It reaches nothing outside of its database'
for command in "COPY (SELECT 1) TO PROGRAM 'id'" "SELECT pg_read_file('/etc/passwd')" 'CREATE EXTENSION dblink' 'CREATE DATABASE more' 'CREATE ROLE more SUPERUSER' 'ALTER SYSTEM SET work_mem=1000' \
  'CREATE EVENT TRIGGER t ON ddl_command_start EXECUTE FUNCTION pg_catalog.suppress_redundant_updates_trigger()'; do
  refuses 'permission denied\|must be superuser' docker exec "$db" psql -U osedocsign_migrator -d osedocsign -c "$command"
done

step 'The daily backup and the commands work as this role, and never as the administrator in this database'
docker start osedocsign-app-1 >/dev/null
docker exec "$db" psql -q -U postgres -c 'ALTER SYSTEM SET log_connections=on' -c 'SELECT pg_reload_conf()' >/dev/null
sleep 2
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
daily_again
timeout 120 bash -c "until ls '$folder'/backups/daily-*.backup 2>/dev/null; do sleep 1; done"
server status
server products
docker logs --since "$since" "$db" 2>&1 | grep -o 'authorized: user=[a-z_]* database=[a-z_]*' | sort | uniq -c | tee "$space/who"
grep -q 'user=osedocsign_migrator database=osedocsign$' "$space/who"
if grep 'user=postgres database=osedocsign$' "$space/who"; then wrong 'the administrator worked inside the database of the service'; fi
client same first
no_foreign_tools
