#!/usr/bin/env bash
# The oldest Docker Compose that the script accepts is one that works, and an older one is refused.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
plugin=$HOME/.docker/cli-plugins/docker-compose
mkdir -p "$(dirname "$plugin")"
use_compose() {
  curl --fail --silent --show-error --location --retry 3 --output "$plugin" "https://github.com/docker/compose/releases/download/v$1/docker-compose-linux-x86_64"
  chmod 755 "$plugin"
  docker compose version --short | grep -x -E "v?$1"
}
use_compose 2.29.7
folder=$space/server
refuses 'needs Docker Compose 2.30.0 or newer' first install
use_compose 2.30.0
install_first
client sign first
server backup
server status
server export --plain "$space/export.backup"
server check-backup "$space/export.backup"
server allow https://app.example.com
client same first
