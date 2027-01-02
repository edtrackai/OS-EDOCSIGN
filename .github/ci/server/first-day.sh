#!/usr/bin/env bash
# "Your first day" in docs/operators.md: every block of it runs as it stands there, with the systemd and the SSH server of this machine.
# This machine is also the other computer that fetches the backups. Only in between there is no real internet.
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
guide=docs/operators.md
folder=/opt/osedocsign
echo "127.0.0.1 signing.example.com" | sudo tee -a /etc/hosts >/dev/null
start_mail
override "$space/for-machine"
sudo mkdir -p "$folder"
sudo cp "$space/for-machine/compose.override.yaml" "$folder/"
answers_for "$space/answers" 'PRODUCT=My product'
sudo bash "$repository/server/osedocsign.sh" install --answers "$space/answers" --local | cat >"$space/installed" || { grep -v '^Key: ' "$space/installed"; wrong 'the installation failed'; }

step 'How a good installation looks'
sudo osedocsign backup
sudo osedocsign status | tee "$space/status"
block "$guide" 'How a good installation looks' 'Running:' >"$space/shown"
[ "$(wc -l <"$space/shown")" = 9 ]
# What stays the same in every line: everything that is no number, no name of a file and no date.
words() { sed -E 's/[0-9][0-9.]*|X\.Y\.Z/N/g; s/(daily|manual)-[a-zN]*\.backup/FILE/; s/N(-N)+/DATE/g; s/N:N/TIME/g; s/ +$//' "$1"; }
diff <(words "$space/shown") <(words "$space/status") || wrong 'the guide shows something else than the command'

step 'Emails that arrive'
before=$(mails)
bash -e <(block "$guide" 'Emails that arrive' check-mail)
[ "$(mails you@example.com)" = 1 ] && [ "$(mails)" = $((before + 1)) ] || wrong 'the test email did not arrive'
id=$(curl --fail --silent http://127.0.0.1:8025/api/v1/messages | jq -r '[.messages[]|select(.To[0].Address=="you@example.com")][0].ID')
curl --fail --silent "http://127.0.0.1:8025/api/v1/message/$id" | tee "$space/message" | jq -r .Text
jq -er '.Text|test("only a test.*signing\\.example\\.com sent it on 20")' "$space/message" >/dev/null || wrong 'it does not say what it is'
if jq -r '.Text+.HTML' "$space/message" | grep -E 'https?:|href'; then wrong 'there is a link in it'; fi
sudo osedocsign check-mail
[ "$(mails)" = $((before + 1)) ] || wrong 'an email without an address'
# What goes wrong, in words that help, and never the password.
settings=$folder/settings/service.env
sudo cp "$settings" "$space/good"
for change in 'SMTP_HOST=missing.example.com|was not found' 'SMTP_PORT=2526|Some hosting companies block mail ports' "SMTP_PASSWORD=${mail_password}x|refused the user name or the password"; do
  sudo cp "$space/good" "$settings"
  sudo sed -i "/^${change%%=*}=/d" "$settings"
  printf '%s\n' "${change%|*}" | sudo tee -a "$settings" >/dev/null
  sudo osedocsign apply >/dev/null
  if said=$(sudo osedocsign check-mail you@example.com 2>&1); then wrong 'this cannot work'; fi
  echo "$said"
  grep -q "${change##*|}" <<<"$said" || wrong 'it does not say what is wrong'
  if grep -q -F "$mail_password" <<<"$said"; then wrong 'the password was shown'; fi
done
sudo cp "$space/good" "$settings"
sudo osedocsign apply
if sudo osedocsign check-mail nobody; then wrong 'this is no address'; fi

step 'How you hear that the service is down'
block "$guide" 'How you hear that the service is down' readyz | sed "s#^curl #curl --cacert $space/authority.crt #" >"$space/ask"
sudo cat "$folder/local-authority.crt" | cat >"$space/authority.crt"
bash -e "$space/ask"
sudo docker stop osedocsign-db-1 >/dev/null
# The service uses one answer of its database for a second.
sleep 3
if bash -e "$space/ask"; then wrong 'it does not notice that the database is off'; fi
sudo osedocsign stop
if bash -e "$space/ask"; then wrong 'it does not notice that the service is off'; fi
sudo osedocsign start
docker stop test-mail >/dev/null
bash -e "$space/ask" || wrong 'the guide says that it does not notice emails that cannot be sent'
docker start test-mail >/dev/null

step 'A backup in another place: the server'
off='A backup in another place'
bash -e <(block "$guide" "$off" 'useradd') >"$space/shown-password"
password=$(tail -n 1 "$space/shown-password")
[ "${#password}" -ge 12 ] && [ "$(sudo stat -c '%U %a' /root/signing-export-password)" = 'root 600' ] || wrong 'the password is not kept well'
bash -e <(block "$guide" "$off" 'signing-export.timer')
systemctl list-timers --no-pager signing-export.timer | grep 'signing-export.service'
today=signing-$(date -u +%F).backup
[ "$(sudo stat -c '%U %G %a' "/srv/signing-exports/$today")" = 'root signing-fetch 640' ] || wrong 'others can read or change the export'

step 'And the other computer'
sudo systemctl start ssh
bash -e <(block "$guide" "$off" 'ssh-keygen')
block "$guide" "$off" 'PUBLIC_KEY' | sed "s#PUBLIC_KEY#$(cat ~/.ssh/signing-fetch.pub)#" >"$space/allow"
bash -e "$space/allow"
block "$guide" "$off" 'sftp -i' >"$space/first"
printf 'continue connecting\tyes\nsftp>\tls\nsftp>\tbye\n' >"$space/typed"
python3 -I "$here/type.py" "$space/typed" bash -e "$space/first" | grep "$today" || wrong 'the first look does not work'
bash -e <(block "$guide" "$off" 'mkdir -p ~/signing-copies')
sudo cmp ~/signing-copies/"$today" "/srv/signing-exports/$today"

step 'The key that fetches can do nothing else'
there=signing-fetch@signing.example.com
may() { sftp -q -b - -i ~/.ssh/signing-fetch "$there" <<<"$1" 2>&1; }
may "ls $today" | grep "$today" || wrong 'it cannot even look, so this shows nothing'
echo change >"$space/change"
cd "$space"
for try in "put change" "put change $today" "rm $today" "rename $today other" "chmod 777 $today" "get /etc/passwd taken" "get ../../etc/passwd taken"; do
  if may "$try"; then wrong "it can: $try"; fi
done
# Only this folder is there.
[ "$(may 'ls -1 /' | grep -v '^sftp>' | sed 's#^/##')" = "$today" ] || { may 'ls -1 /'; wrong 'it sees more than this folder'; }
said=$(ssh -i ~/.ssh/signing-fetch "$there" id </dev/null 2>&1 || true)
if grep -q uid= <<<"$said"; then wrong 'it can run commands'; fi
said=$(timeout 10 ssh -i ~/.ssh/signing-fetch -W 127.0.0.1:8025 "$there" <<<$'GET / HTTP/1.0\r\n\r' 2>&1 || true)
if grep -q HTTP/ <<<"$said"; then wrong 'it reaches programs of the server'; fi
sudo cmp ~/signing-copies/"$today" "/srv/signing-exports/$today"

step 'The next nights'
cd /
old=signing-$(date -u -d '5 days ago' +%F).backup yesterday=signing-$(date -u -d yesterday +%F).backup
sudo mv "/srv/signing-exports/$today" "/srv/signing-exports/$old"
sudo touch -d '5 days ago' "/srv/signing-exports/$old"
sudo cp -p "/srv/signing-exports/$old" "/srv/signing-exports/$yesterday"
sudo touch -d yesterday "/srv/signing-exports/$yesterday"
sudo chown root:signing-fetch "/srv/signing-exports/$yesterday"
# And one that was cut off.
sudo touch "/srv/signing-exports/$today.new" "/srv/signing-exports/$old.new.part.abcdef"
sudo systemctl start signing-export.service
[ "$(sudo ls /srv/signing-exports | tr '\n' ' ')" = "$yesterday $today " ] || { sudo ls -l /srv/signing-exports; wrong 'the old one is still there, or too much is gone'; }
before=$(sha256sum <~/signing-copies/"$today")
mv ~/signing-copies/"$today" ~/signing-copies/"$old"
touch -d '61 days ago' ~/signing-copies/signing-2026-01-01.backup
line=$(grep -F '0 6 * * * ' "$repository/$guide")
cron() { (cd && env -i HOME="$HOME" PATH=/usr/bin:/bin sh -c "${line#0 6 \* \* \* }"); } # A small shell, and the home folder.
cron || { cat ~/signing-copies/problems.txt; wrong 'the line for cron does not work'; }
[ ! -s ~/signing-copies/problems.txt ] || { cat ~/signing-copies/problems.txt; wrong 'there was a problem'; }
[ "$(ls ~/signing-copies | tr '\n' ' ')" = "fetch.sh problems.txt $old $yesterday $today " ] || { ls -l ~/signing-copies; wrong 'not the right copies'; }
[ "$(sha256sum <~/signing-copies/"$old")" = "$before" ]

step 'Somebody has broken into the server'
(cd ~/signing-copies && sha256sum signing-*) >"$space/copies"
for name in "$old" "$yesterday" "$today"; do
  sudo cp ~/signing-copies/"$name" "/srv/signing-exports/$name"
  echo 'more at the end' | sudo tee -a "/srv/signing-exports/$name" >/dev/null
  sudo chown root:signing-fetch "/srv/signing-exports/$name"
  sudo chmod 640 "/srv/signing-exports/$name"
done
echo 'what=$(touch here)' | sudo tee '/srv/signing-exports/signing-$(touch here).backup' >/dev/null
touch -d '61 days ago' ~/signing-copies/signing-2026-01-01.backup
cron || wrong 'a name with a command in it stops the fetching'
(cd ~/signing-copies && sha256sum --check --quiet "$space/copies" && [ -e signing-2026-01-01.backup ] && [ ! -e here ]) || wrong 'a copy was changed or deleted'
rm ~/signing-copies/signing-2026-01-01.backup

step 'Two at the same time, something cut off, and nothing to fetch'
# The first one has downloaded everything and not renamed it yet. Then the second one is in the middle of its download.
mkdir "$space/slow"
cat >"$space/slow/sftp" <<'END'
#!/bin/bash
if [[ "$*" != *arriving* ]]; then exec /usr/bin/sftp "$@"; fi
if [ "$WHO" = second ]; then echo half >"${@: -1}"; else /usr/bin/sftp "$@"; fi
touch "$SPACE/$WHO-waits"
timeout 60 sh -c 'until [ -e "$SPACE/$WHO-goes" ]; do sleep 0.2; done'
if [ "$WHO" = second ]; then exec /usr/bin/sftp "$@"; fi
END
chmod 755 "$space/slow/sftp"
rm ~/signing-copies/"$today"
waiting=()
for who in first second; do
  WHO=$who SPACE=$space PATH="$space/slow:$PATH" ~/signing-copies/fetch.sh &
  waiting+=($!)
  timeout 60 bash -c "until [ -e '$space/$who-waits' ]; do sleep 0.2; done"
done
touch "$space/first-goes"
wait "${waiting[0]}" || true
sudo cmp ~/signing-copies/"$today" "/srv/signing-exports/$today" || wrong 'half a file took the name of a copy'
touch "$space/second-goes"
wait "${waiting[1]}"
sudo cmp ~/signing-copies/"$today" "/srv/signing-exports/$today" || wrong 'the second one changed the copy'
touch -d '3 days ago' ~/signing-copies/arriving.1
~/signing-copies/fetch.sh
if [ -e ~/signing-copies/arriving.1 ]; then wrong 'what was cut off stays for ever'; fi
rm -f ~/signing-copies/arriving.*
(cd ~/signing-copies && sha256sum signing-*) >"$space/copies"
sudo mkdir "/srv/signing-exports/aside"
sudo sh -c 'mv /srv/signing-exports/signing-*.backup /srv/signing-exports/aside/'
if cron; then wrong 'it does not say that there is nothing'; fi
grep 'no backup to fetch' ~/signing-copies/problems.txt
sudo sh -c 'mv /srv/signing-exports/aside/* /srv/signing-exports/; rmdir /srv/signing-exports/aside'
echo 'short' | sudo tee "/srv/signing-exports/$yesterday" >/dev/null
cron
(cd ~/signing-copies && sha256sum --check --quiet "$space/copies") || wrong 'a copy was changed'
sudo systemctl stop ssh ssh.socket
if cron; then wrong 'it does not say that the server cannot be reached'; fi
[ -s ~/signing-copies/problems.txt ] || wrong 'nothing was written down'
sudo systemctl start ssh

step 'Try the copy'
cd "$space"
cp -r "$repository" osedocsign-download
cp ~/signing-copies/"$today" .
block "$guide" "$off" check-backup | sed "s/signing-DATE.backup/$today/" >"$space/try"
printf 'Password of the backup\t%s\n' "$password" >"$space/typed"
python3 -I "$here/type.py" "$space/typed" bash -e "$space/try" | tee "$space/said"
grep -q 'The backup is good' "$space/said" || wrong 'the copy cannot be used'

step 'The key that fetches was stolen'
mkdir "$space/stolen"
mv ~/.ssh/signing-fetch ~/.ssh/signing-fetch.pub "$space/stolen/"
bash -e <(block "$guide" "$off" 'ssh-keygen')
bash -e <(block "$guide" "$off" 'PUBLIC_KEY' | grep '^echo' | sed "s#PUBLIC_KEY#$(cat ~/.ssh/signing-fetch.pub)#")
may 'ls' >/dev/null || wrong 'the new key does not work'
if sftp -q -b - -i "$space/stolen/signing-fetch" -o IdentitiesOnly=yes "$there" <<<ls; then wrong 'the old key still works'; fi

step 'Remove an installation: what belongs to the backup in another place'
parts() { sudo find /etc /usr/local /srv /root /var/spool/cron /home -xdev \( -name '*signing-export*' -o -name '*signing-fetch*' \) -not -path "$HOME/*"; getent passwd signing-fetch; getent group signing-fetch; sudo sshd -T -C user=signing-fetch,host=x,addr=127.0.0.1 | grep signing-; }
[ "$(parts | wc -l)" -ge 11 ] || { parts; wrong 'too few parts, so this shows nothing'; }
bash -e <(block "$guide" 'Remove an installation' signing-export.timer)
left=$(parts || true)
[ -z "$left" ] || wrong "this is left: $left"
systemctl list-timers --all --no-pager | grep signing-export && wrong 'the timer is left'
sudo osedocsign status >/dev/null
