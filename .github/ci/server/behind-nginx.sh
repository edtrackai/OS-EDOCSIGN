#!/usr/bin/env bash
# Install behind an nginx that is there already, with exactly the lines that the script prints.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
echo "127.0.0.1 signing.example.com" | sudo tee -a /etc/hosts >/dev/null
mkdir -m 755 "$space/nginx"
(umask 022 && openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=signing.example.com' -addext 'subjectAltName=DNS:signing.example.com' \
  -keyout "$space/nginx/key.pem" -out "$space/nginx/cert.pem" 2>/dev/null && chmod 644 "$space/nginx"/*)
start_nginx() {
  (umask 022 && printf 'server {\nlisten 127.0.0.1:443 ssl;\nserver_name signing.example.com;\nssl_certificate /nginx/cert.pem;\nssl_certificate_key /nginx/key.pem;\n%s\n}\n' "$1" >"$space/nginx/site.conf")
  docker rm --force test-nginx >/dev/null 2>&1 || true
  docker run -d --name test-nginx --network host -v "$space/nginx:/nginx:ro" -v "$space/nginx/site.conf:/etc/nginx/conf.d/default.conf:ro" nginx:stable >/dev/null
  timeout 20 bash -c 'until (exec 3<>/dev/tcp/127.0.0.1/443) 2>/dev/null; do sleep 0.2; done'
}
start_nginx ''
start_mail
folder=$space/server
override "$folder" usual-ports
answers_for "$space/answers" 'PRODUCT=My product'
refuses 'install with --way behind' first install --answers "$space/answers"
[ -z "$(docker volume ls --quiet --filter label=com.docker.compose.project=osedocsign)" ]
first install --answers "$space/answers" --way behind --port 3100 | tee "$space/said"
[ "$(docker ps --filter label=com.docker.compose.project=osedocsign --format '{{.Ports}}' | grep -- '->')" = '127.0.0.1:3100->3000/tcp' ] || wrong 'the port is open to others'

step 'Use the printed lines'
lines=$(sed -n '/client_max_body_size/,/^    }$/p' "$space/said")
[ "$(wc -l <<<"$lines")" -ge 9 ] || wrong 'the lines for nginx were not printed'
start_nginx "$lines"
product_key
authority=$space/nginx/cert.pem
client sign first
client address first 127.0.0.1
client same first
