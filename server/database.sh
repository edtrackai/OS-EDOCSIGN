#!/usr/bin/env bash
# Starts PostgreSQL inside its container, for the service and for the throwaway database that tries a backup out.
#
# The image runs PostgreSQL as its user number 999, and the files of the database belong to that number. On the server the same number can
# belong to another program, which could then read the memory, the settings and the files of the database through /proc. Linux allows that
# only to somebody who has every right that the process has. So PostgreSQL keeps one small right (to open ports below 1024, which it does
# not use), and whoever has nothing but the same number is refused.
set -Eeuo pipefail
# shellcheck source=/dev/null # It is in the image, and only makes functions when it is read like this.
. /usr/local/bin/docker-entrypoint.sh
docker_create_db_directories
export HOME=/var/lib/postgresql
# shellcheck disable=SC2054 # These commas belong to setpriv.
as_postgres=(setpriv --reuid=postgres --regid=postgres --init-groups --inh-caps=-all,+net_bind_service --ambient-caps=-all,+net_bind_service)
# It says each time that the database is there already.
"${as_postgres[@]}" docker-ensure-initdb.sh "$@"
# Only the first start needs it.
unset POSTGRES_PASSWORD
exec "${as_postgres[@]}" docker-entrypoint.sh "$@"
