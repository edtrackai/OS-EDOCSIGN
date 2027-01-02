#!/usr/bin/env bash
# Another program of this computer with the number of PostgreSQL cannot read the database of the trial. The trial has to run.
set -euo pipefail
id=$(docker compose ps --quiet db)
docker run --rm -d --name test-user-999 --user 999:999 --entrypoint sleep postgres:16-trixie 600 >/dev/null
trap 'docker rm --force test-user-999 >/dev/null' EXIT
as_999() { sudo setpriv --reuid=999 --regid=999 --clear-groups "$@" 2>/dev/null; }
# It can read a container without the extra right, or else finding nothing would mean nothing.
as_999 cat "/proc/$(docker inspect --format '{{.State.Pid}}' test-user-999)/environ" | grep -a -q PGDATA || { echo 'The user 999 could not even read its own container'; exit 1; }
seen=0
for process in $(docker top "$id" -eo pid | tail -n +2); do
  [ "$(stat -c %u "/proc/$process" 2>/dev/null)" ] || continue
  grep -q '^Uid:[[:space:]]*999[[:space:]]' "/proc/$process/status" && seen=$((seen + 1))
  for what in environ maps; do if as_999 head -c 1 "/proc/$process/$what" | grep -a -q .; then echo "The user 999 can read $what of a process of the database"; exit 1; fi; done
  if as_999 ls "/proc/$process/root/"; then echo 'The user 999 can read the files of the database'; exit 1; fi
done
[ "$seen" -ge 5 ] || { echo "Only $seen processes of the database were seen"; exit 1; }
echo "Nobody else could read the $seen processes of the database"
