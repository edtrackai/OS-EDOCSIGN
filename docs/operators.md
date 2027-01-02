# Operator procedures

**New here? Begin with [Your first day](#your-first-day).** Everything after that page is for looking things up.

Did you install with `server/osedocsign.sh`? Then read [A server made with the script](#a-server-made-with-the-script). The
commands in the sections after that one are for a setup without it.

Run these commands in the repository directory after the direct Node setup in
[README.md](../README.md). Use test data first. The private `.env` contains the
restricted database connection and service keys. The file `.env.admin` contains only the
migration/administrative database connection. Keep both outside version control
and restrict access. Replace the sample IDs and reasons with your own values.

## Your first day

For a server made with [the script](../README.md#put-it-on-a-server). Read this page before you rent a server, and do its steps before the first real document.

### Which server is enough

- **4 GB of memory and 10 GB of free disk space to begin with.** That is what we advise, and not a limit that we measured: the automatic checks run on computers with more memory.
  With less, the build during the installation is the first thing that can fail. Documents stay in the database, and the daily backups of 14 days are on the same disk, so count: the database once,
  14 daily backups, four nightly exports if you follow [the example below](#a-backup-in-another-place), and about two and a half times to make one. Together that is **about 22 times the space of your documents**.
- **Linux with a normal (x86-64, "Intel or AMD") processor.** Every version is installed by the checks on Ubuntu 24.04. Other Linux systems should work when they have Docker with Compose 2.30 or newer, but nobody tried them.
- **ARM was never tried.** Everything that the service is built from exists for ARM too, so it may work. We do not know. Take the normal processor if you can choose.
- **Look after the server itself:** let it install security updates by itself, and sign in with a key and not with a password.
- **Close the other ports, but only on a server with nothing else on it.** It needs 80, 443 and the port of SSH. Look first which one that is, with `sudo sshd -T | grep '^port '`: it is not always 22, and with the wrong one you lock
  yourself out. Stay signed in while you change the firewall, and try a second sign-in from another window before you leave.
- **Give nobody else an account on it,** for the reasons under [Whom you trust](#whom-you-trust).

### Emails that arrive

People sign through links in emails, so this is what most often goes wrong.

1. **Use the mail account of a mail provider**, the one of your company or a service for sending emails. Do not run a mail server of your own for this.
2. **Look whether the server can reach it.** Many hosting companies block the mail ports 25, 465 and 587 until you ask them. Some mail providers also offer 2525, which is seldom blocked. If a port is blocked, the
   installation says that the mail server cannot be reached.
3. **Let your domain say that this provider may send for it.** That is two records in the DNS of the domain in the address of the sender, and your provider shows you their text:
   **SPF** lists who may send, and **DKIM** is the key that emails are signed with. Without them many emails end among the unwanted ones, or are refused.
   A third one, **DMARC**, says what should happen with emails that fail both. Large mail services want it from senders of many emails.
4. **Try it**, best with an address at another company, for example Gmail or Outlook:

```sh
sudo osedocsign check-mail you@example.com
```

It signs in to the mail server, sends one test email without any link, and says what is wrong if that fails.

**See whether SPF and DKIM passed:** open the test email and let your mail program show its source. In Gmail this is the menu with three dots, **Show original**, which lists SPF, DKIM and DMARC with `PASS` or `FAIL` at the top.
In other programs it is called "source" or "headers": look for the line `Authentication-Results` with `spf=pass` and `dkim=pass`. With `fail` or `none` the record is missing or wrong. New records can need some hours.

Your provider also has a limit of emails for each day. Ask for it before you send a table to many people.

### A backup in another place

The daily backups are on the disk of the service. When the server is lost, they are lost too. In this example the server makes one more every night with a password, and another computer of yours
fetches it. That way the server knows nothing about the place where the copies are, and somebody who breaks into the server cannot delete or change the copies that are there already.
It is for Ubuntu and Debian. First on the server, a user who can only read this one folder, and a password for the files:

```sh
sudo useradd --system --shell /usr/sbin/nologin signing-fetch
sudo install -d -o root -g signing-fetch -m 750 /srv/signing-exports
sudo sh -c 'umask 077; openssl rand -base64 24 > /root/signing-export-password'
sudo cat /root/signing-export-password
```

**Write this password down and keep it away from the server and from the copies.** Nobody can open a copy without it. Then what runs every night:

```sh
sudo tee /usr/local/sbin/signing-export >/dev/null <<'END'
#!/bin/bash
set -euo pipefail
file=/srv/signing-exports/signing-$(date -u +%F).backup
rm -f /srv/signing-exports/*.backup.new*
[ ! -e "$file" ] || exit 0
/opt/osedocsign/osedocsign export "$file.new" --password-file /root/signing-export-password
chown root:signing-fetch "$file.new"
chmod 640 "$file.new"
mv "$file.new" "$file"
find /srv/signing-exports -name 'signing-*.backup' -mtime +3 -delete
END
sudo chmod 755 /usr/local/sbin/signing-export
sudo tee /etc/systemd/system/signing-export.service >/dev/null <<'END'
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/signing-export
END
sudo tee /etc/systemd/system/signing-export.timer >/dev/null <<'END'
[Timer]
OnCalendar=*-*-* 03:30:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
END
sudo systemctl daemon-reload
sudo systemctl enable --now signing-export.timer
sudo systemctl start signing-export.service
sudo ls -l /srv/signing-exports
```

On the other computer, which must be on at night and needs only `sftp` (Linux or a Mac), make a key for this alone, and show its public half:

```sh
ssh-keygen -q -t ed25519 -N '' -f ~/.ssh/signing-fetch
cat ~/.ssh/signing-fetch.pub
```

Back on the server, put that line in the place of `PUBLIC_KEY`. This key can then read the files of the folder, and nothing else: no commands, no other folder, and it can change nothing.

```sh
echo 'PUBLIC_KEY' | sudo tee /etc/ssh/signing-fetch.keys
sudo chmod 644 /etc/ssh/signing-fetch.keys
sudo tee /etc/ssh/sshd_config.d/signing-fetch.conf >/dev/null <<'END'
Match User signing-fetch
  AuthorizedKeysFile /etc/ssh/signing-fetch.keys
  AuthenticationMethods publickey
  ChrootDirectory /srv/signing-exports
  ForceCommand internal-sftp -R
  DisableForwarding yes
END
sudo sshd -t && sudo systemctl reload ssh
```

If `sudo sshd -T | grep -i '^allow[ug]'` shows a list of users or groups, only these may sign in: add `signing-fetch` to that list, or it is refused.

And on the other computer again. The first time it asks whether it is the right server. Answer `yes`, look around with `ls`, and leave with `bye`:

```sh
sftp -i ~/.ssh/signing-fetch signing-fetch@signing.example.com
```

Then the command that fetches what is new. It never opens a copy again that is there already, so nobody can change one from the server:

```sh
mkdir -p ~/signing-copies
cat >~/signing-copies/fetch.sh <<'END'
#!/bin/sh
set -eu
cd ~/signing-copies
server=signing-fetch@signing.example.com
offered=$(echo 'ls -1' | sftp -q -b - -i ~/.ssh/signing-fetch "$server")
new=''
names=$(printf '%s\n' "$offered" | grep -E -x 'signing-[0-9]{4}-[0-9]{2}-[0-9]{2}[.]backup') || { date; echo 'The server has no backup to fetch.'; exit 1; }
for name in $names; do
  if [ -e "$name" ]; then continue; fi
  # A name of its own, because this can run twice at the same time.
  sftp -q -o BatchMode=yes -i ~/.ssh/signing-fetch "$server:$name" "arriving.$$"
  mv -n "arriving.$$" "$name"
  new=yes
done
# What was cut off, and is not being written any more.
find . -name 'arriving.*' -mtime +1 -delete
# Old copies go only when a new one has come.
if [ -n "$new" ]; then find . -name 'signing-*.backup' -mtime +60 -delete; fi
END
chmod 700 ~/signing-copies/fetch.sh
~/signing-copies/fetch.sh && ls -l ~/signing-copies
```

When this works, let it run by itself. Type `crontab -e` and add this line, which does it each morning at six and writes into `problems.txt` what went wrong:

```text
0 6 * * * ~/signing-copies/fetch.sh >>~/signing-copies/problems.txt 2>&1
```

Look there once a week whether the newest file has a date of today or yesterday. The server keeps four days, so a computer that was off for a night misses nothing. Each copy needs as much space as all your documents together,
and it keeps them for 60 days. Somebody who has broken into the server cannot change or delete these copies. But everything that comes after that can be wrong, so do not wait long with looking.

**When the key that fetches is lost or stolen:** whoever has it can read the exports, but cannot open them without the password. Delete the two files `~/.ssh/signing-fetch` and `~/.ssh/signing-fetch.pub`, make a new key as above, and run the line
with `PUBLIC_KEY` again: the new key takes the place of the old one. `sudo pkill -u signing-fetch` ends connections that are still open. With no new computer yet, `sudo rm /etc/ssh/signing-fetch.keys` keeps everybody out.
If somebody may have the password too, they can read all documents and keys: put another password into `/root/signing-export-password`, delete the files in `/srv/signing-exports`, and go on with [When somebody may have read the keys](#when-somebody-may-have-read-the-keys).

**Try one of these copies now. A backup that nobody has tried is none.** On a Linux computer with Docker, which must not be the server (the program does not run on a Mac or on Windows itself; a virtual machine with Linux is enough), [download the program](../README.md#put-it-on-a-server) without installing it, and run:

```sh
sudo bash osedocsign-download/server/osedocsign.sh check-backup signing-DATE.backup
```

It asks for the password that you wrote down, restores the copy into a throwaway database, compares every document with its hash and its proof, and sends nothing to anybody. Do this again every few months.
[Restore on an empty server](#restore-on-an-empty-server) is what you do when you really need it.

### How you hear that the service is down

It starts again by itself after a crash and after a restart of the server. **It tells nobody when it is down.** Only something outside the server can do that. Let a monitoring service, or another computer of yours,
open this address every five minutes, and write to you when the answer is not 200:

```sh
curl --fail --silent --show-error --max-time 20 --output /dev/null https://signing.example.com/readyz
```

| What goes wrong | Does this notice it? |
|---|---|
| The server is off or cannot be reached, or the certificate has ended | Yes |
| The service or its database does not run | Yes. The service asks its database, at most once in a second |
| **Emails cannot be sent** | **No** |
| **The disk is full** | **Not by itself.** Reading can go on while nothing new can be stored. Only when the database stops because of it, the answer is not 200 any more |
| **No backup was made, or none was fetched** | **No** |

For the last three, look at `sudo osedocsign status` once a week: it shows the emails that wait, the ones that failed, the free space and the last good backup.

### How a good installation looks

`sudo osedocsign status` shows this, with your own numbers:

```text
Version X.Y.Z in /opt/osedocsign
Running: app backup caddy db
Reached: https://signing.example.com answers on this server
Certificate until: 2027-04-02 (renewed by itself)
Failed jobs: none
Database: 12 MB, version 11
0 emails, 0 webhook messages and 0 documents to finish are waiting.
Free space: 31204 MB for backups
Last good backup: daily-20270102t020114z.backup, 1 MB, 2027-01-02 02:01
```

All four of `app`, `backup`, `caddy` and `db` must be there; `caddy` is missing if you use a web server of your own. Everything in CAPITAL LETTERS is a problem, and says what to do.
"Reached" is what the server sees of itself: open the address on a phone without your own network too. Then send one document to yourself and sign it, all the way to the finished file.

## A server made with the script

Everything is in one folder, `/opt/osedocsign` unless you chose another one with `--folder`. The command for it is `sudo osedocsign`, and
without anything behind it, it lists what it can do. With another folder, or if your system does not find it, write the whole path:
`sudo /opt/osedocsign/osedocsign`.

| In the folder | What it is |
|---|---|
| `settings/service.env` | The address, the mail account and the keys of the service. One `KEY=value` on a line; everything after the first `=` is the value, without quotes. |
| `settings/accepted.env` | The same as it is in use, and as the backups have it. `apply` makes it; do not change it yourself. |
| `proxy.env` | How the service knows its own Caddy. Made again when it is missing, and in no backup. |
| `settings/admin.env`, `settings/owner.env` | The administrator of the database, and the owner of its tables. The running service does not get them. |
| `backups/` | The daily backups of the last 14 days, and the ones you made. |
| `exports/` | Backups for another computer, until you move them. |
| `versions/` | The program of this version and of the ones before. |

Whoever can use Docker on this computer, or read this folder, has all documents and keys.

The script cannot take over a service that was set up in another way, such as with the Compose examples. That one stays as it is. Never give the data folder of another PostgreSQL to this one.

### Install without questions

Put the answers into a file `answers.env`, one `KEY=value` on a line and without quotes:

```
ADDRESS=https://signing.example.com
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=signing@example.com
SMTP_PASSWORD=the password, exactly as it is
SMTP_FROM=signing@example.com
OFFICE_FRAME_ORIGINS=https://app.example.com
PRODUCT=My product
TEST_EMAIL=you@example.com
```

```sh
chmod 600 answers.env
sudo bash osedocsign-download/server/osedocsign.sh install --answers answers.env
rm answers.env
```

`OFFICE_FRAME_ORIGINS`, `PRODUCT` and `TEST_EMAIL` can be left out. If people sign in to the service itself, add these four. The
installation then shows the setup code for the first manager, once:

```
SIGN_IN=email
COMPANY=Example Ltd
MANAGER_NAME=Ada Example
MANAGER_EMAIL=ada@example.com
```

`COMPANY` and `PRODUCT` are two separate accounts and need different names.

`WAY=behind` and `LOCAL_PORT=3000` put the service behind a web server
that this computer has already. It is then reachable only from the computer itself, and the script prints the lines for nginx and Caddy.
Use them as they are: the service believes the address in `X-Forwarded-For` and writes it into the evidence.

### Whom you trust

- **Only people you trust may have an account on this server.** Another user of the same computer needs no special rights to reach the
  service directly, past the web server in front of it. With the built-in Caddy the service does not believe the internet address that they name, because
  only Caddy knows the secret in `proxy.env`. With a web server of your own (`behind`), or a Caddyfile of your own in `compose.override.yaml`, somebody with a
  signing link could choose the address that goes into the evidence. If you configure Caddy there in another way, it must send this to the
  service, or every signature gets the address of Caddy, and `status` says so: `header_up Proxy-Authorization "Bearer {env.PROXY_SECRET}"`.
- **The keys can be read by** the administrator of the server (`root`), by everybody who may use `sudo` or Docker, and by nobody else. The service
  runs with the user number 61071, which no person and no program gets by itself. Do not give it to anybody. All keys
  that the script knows stand in the settings, and only `root` can read these files. If you give the services `app` and `tools` a file of your own in `compose.override.yaml`, put
  it into `/opt/osedocsign`: the script lets the service read it there, and nobody else. Somewhere else, a certificate needs `sudo chmod 644 FILE`, and a private key
  `sudo chown 61071 FILE` and `sudo chmod 600 FILE`. **Never make a private key readable for everybody.**
  **Before 0.12.0 it had the number 1000 in every container**, and so the first user of the server could read the keys: see
  [When somebody may have read the keys](#when-somebody-may-have-read-the-keys).
- **Whoever controls the project on GitHub decides what runs on your server.** A download comes over HTTPS and the script checks its version number,
  but there is no signature to check. You can [compare a download](#compare-a-download-with-the-project) with the project. Read the change notes before you upgrade.
- Whoever has an export and its password, or a file in `backups`, has all documents and keys.

### Compare a download with the project

The downloads have no checksum and no signature. What you can check is that the files are exactly those of one commit of the project. Do it in the folder
where you unpacked the download, before you run anything from it, and write its version instead of `VERSION`:

```sh
git clone --quiet --depth 1 --branch vVERSION https://github.com/edtrackai/OS-EDOCSIGN.git osedocsign-check
diff -r --exclude=.git osedocsign-check osedocsign-download && echo 'The same files'
git -C osedocsign-check rev-parse HEAD
```

If `diff` names a file, do not use the download. The last line is the commit. It should be the one that GitHub shows for this version under
[Tags](https://github.com/edtrackai/OS-EDOCSIGN/tags).

This finds a download that was damaged, or that came from somewhere else and is not ours. It does not help against somebody who controls the project on GitHub,
because both copies come from there. If you wrote down the commit of a version earlier and it is another one now, somebody has moved the tag: do not install it.

### Products, addresses and settings

```sh
sudo osedocsign product "My product"                  # a new product and its key, shown once
sudo osedocsign products                              # all products and keys, without the secrets
sudo osedocsign new-key "My product"                  # one more key that reaches the same customers
sudo osedocsign new-key "My product" --replace        # the same, and its earlier keys end
sudo osedocsign revoke KEY_ID                         # end one key, with the id that products shows
sudo osedocsign allow https://app.example.com         # this website may show the signing screens
sudo nano /opt/osedocsign/settings/service.env        # the mail account and everything else
sudo osedocsign apply                                 # use what you changed there
sudo osedocsign check-mail you@example.com            # see whether emails still go out
```

`apply` checks the settings first, and refuses names that the service does not have. Anything else for its containers belongs in [`compose.override.yaml`](#several-installations-and-additions-of-your-own). If they are wrong, the service and the backups go on with the ones from before, and `status` says so. The address of the service cannot
change, because it is in every link that was sent. Do not change the keys here, except as described in
[Proof verification and key changes](#proof-verification-and-key-changes). With this script you change them in the same file, run `sudo osedocsign apply`,
and after a new `LINK_KEY` also `sudo osedocsign operator reissue-links`. `apply` refuses a new `PROOF_SIGNING_KEY` when the public key
from before is not in `PROOF_RETIRED_PUBLIC_KEYS`, because the proofs of your documents would no longer fit.

To put a [digital signature into the finished PDFs](#a-digital-signature-inside-the-finished-pdfs), write the settings that are described
there into `settings/service.env` instead of `.env`, one `KEY=value` on a line, and run `sudo osedocsign apply`. They are in every
backup, and so is the key when it is in `PDF_SIGNING_KEY`. An adapter for an outside signer goes into `compose.override.yaml`, as described [below](#several-installations-and-additions-of-your-own).
If the certificate has ended when you restore an old backup, put in a new one as described there.

### People who sign in here

People can open the address of the service, sign in there and use its screens, with or without other software. If you did not choose this at the installation,
write `SIGN_IN=email` into `settings/service.env` and run `sudo osedocsign apply`. Then:

```sh
sudo osedocsign company "Example Ltd" ada@example.com "Ada Example"   # a company and its first manager
sudo osedocsign person list                                          # who can sign in
sudo osedocsign person add ben@example.com "Ben Example" sender      # or manager
sudo osedocsign person remove ben@example.com                        # signed out at once; the documents stay
sudo osedocsign person new-device ada@example.com                    # a new setup code; the devices from before no longer work
sudo osedocsign end-sign-ins                                         # everybody is signed out at once
```

With more than one company add `--company "Example Ltd"`. Usually the managers add and remove people themselves, under **People**.

- **A setup code** is for the first device of a manager. It is shown once, works once, for 24 hours, and not after five wrong tries. Give it in person or by phone,
  never by email: it is what keeps somebody out who can read the mailbox. All managers get an email when a device was set up.
- **Whoever has this server can add managers without an email to the others.** Managers get one when another manager adds a manager or takes devices away, but not for these commands.
  They only hear of it when the new device is set up.
- **A lost device:** another manager chooses "New device" under People, or you use `person new-device`. Encourage every manager to set up a second device, and every company to have a second manager.
- **The last manager with a device cannot be removed**, so that nobody is locked out. If they have to go, use `person new-device`, then `person remove`, and add another manager.
- **A name or an address cannot be changed.** Remove the person and add them again. They then start without the earlier documents, which the managers still see.
- Whoever signs in stays signed in for 8 hours at most, and for 2 hours without using it.
- **When somebody may have the cookie of another person**, for example from a stolen computer: `sudo osedocsign end-sign-ins`. Everybody signs in again. Devices stay, and setup codes that were not used yet no longer work.
  It also closes the screens that are open in your software; people open them there again. A new `LINK_KEY` does not do this. It only ends the codes that were given out.
- **To close it for everybody**, write `SIGN_IN=` into `settings/service.env` and run `sudo osedocsign apply`. It signs everybody out too, so that nobody is still signed in when you switch it on again. Nobody is deleted.
  Without the script, run `node --env-file=.env --env-file=.env.admin dist/cli/index.js end-sign-ins` after you started the service without `SIGN_IN`.
- **The emails with codes count towards the daily limit of your mail provider**, and not towards the email allowance of an account. A stranger who knows the address of somebody can cause up to 64 of them a day for this person, two every 45 minutes.
  If your mail server takes the connection and then does not answer, the two tries count as well: this person can ask for a new code after 45 minutes. Managers with a device can sign in all the time.

### Backups

A backup holds the whole database, the settings and the keys. It is made in one moment while the service runs, and read again before it gets
its name. One is made every day after 02:00 UTC, and `sudo osedocsign status` shows the last good one and the last problem. They are on the same disk as
the service, so they do not help when the computer is lost.

```sh
sudo osedocsign backup                                # one more now, in /opt/osedocsign/backups
sudo osedocsign export signing.backup                 # for another computer, into the folder that you are in
sudo osedocsign check-backup signing.backup
```

`export` asks for a password of at least 12 characters, or reads it from the first line of a file: `--password-file FILE`. Spaces belong to the
password, the end of the line does not. Without a file name the export goes to `/opt/osedocsign/exports`. Copy the file to another
computer, for example by running `scp you@signing.example.com:signing.backup .` there, and keep the password somewhere else. [Your first day](#a-backup-in-another-place) has an example that does this every night.
**Nobody can open it without the password.** `--plain` leaves the
password out; whoever has such a file has everything. `check-backup` restores a file into a throwaway database, compares every document with its hash and
its proof, and writes to nobody. On another Linux computer that has Docker and the downloaded program it is
`sudo bash osedocsign-download/server/osedocsign.sh check-backup signing.backup`.

Making an export needs free space for about two and a half times the size of the database.

### Restore on an empty server

Download the same version or a newer one [as for an installation](../README.md#put-it-on-a-server), copy the exported file to the new server,
point the DNS record at it, and run:

```sh
sudo bash osedocsign-download/server/osedocsign.sh restore signing.backup
```

The address, the keys and all documents are as they were when the backup was made. Links that people received before still work.
Add `--way behind --port 3000` or `--way https` if the new server is set up differently from the old one.

**Nothing is sent at first, and nobody can sign in here.** No emails, no webhooks, no finished documents. If the old server still runs, people would
otherwise get everything twice, and there would be two different states of the same documents. Make sure that the old server is off for good and run:

```sh
sudo osedocsign send-waiting
```

Only an outside signer is asked for one trial signature at each start, if you use one; it learns nothing about your documents.

`send-waiting` lists the emails and webhooks that wait, with the reminders that became due since the backup, and asks first. Tables that were being sent to many people are
stopped and never go on by themselves, because this database cannot know which of their documents went out after the backup. No `batch.finished` tells connected software about that: it sees `restored` when it asks for the batch. They are in the list too, and whoever sent them can press the button to send the rest. Some of them may have been sent by the old server after the backup was made; those people get them again.
If people sign in here, it also lists who can. **Anybody you removed after the backup was made is back.** If somebody is in the list who should not be, type
`no`, remove them with `person remove` and start again. The only manager who has a device cannot be removed like that: use `person new-device` first, which takes the device away, then `person remove`, and add another manager. Everybody is signed out by a restore, and setup codes that were not used yet no longer work.

Restore only files that you or somebody you trust made: whoever wrote the file knows its keys and decides what is in it.

A backup also brings back what was removed after it was made: revoked keys, deleted webhooks and erased documents. Look at your
notes and remove them again.

**Customers who were erased after the backup are back too, and open.** An empty server cannot know about them. Before `send-waiting`, compare `sudo osedocsign products` and the accounts of your software
with your notes, or ask the software: it has kept the id of every account that it asked to erase. Erase these once more, which tells nobody and does not wait for anything:

```sh
sudo osedocsign operator erase-account ACCOUNT_ID --again
```

This works only until `send-waiting`. Later, [close and erase](#erase-a-customer) them in the ordinary way, which also tells the people who still had something to sign.

An erase that was only planned when the backup was made does not happen by itself after a restore, because it can have been called back since then. `send-waiting` names those accounts.

### Go back to a backup on the same server

`sudo ls /opt/osedocsign/backups` shows the backups, and `sudo osedocsign restore /opt/osedocsign/backups/NAME` restores one of them, or an exported file. The script first tries the backup out
in a database of its own that reaches nothing else, checks it, and then shows what would be missing and which revoked keys,
deleted webhooks, erased documents and customers, removed people and lost devices would come back. Nothing changes until you type the address of the service. Here too, nothing is sent until
`send-waiting`.

The database from before is not deleted. `sudo osedocsign use-old` lists the ones that were put aside, `use-old NAME` uses one again, and `delete-old NAME` deletes it. If
documents were erased for a person who asked for it, they are also in the database that was put aside: delete that one too.

Customers who were erased after the backup come back shut: their links do not work, nothing is sent for them, and their software gets `account_closed`. `send-waiting` names each one with the command that
erases it again. If an account was erased by mistake and is the reason for the restore, open it with `operator reopen-account`; the emails and webhooks that waited for it are gone.

### Upgrade and going back

```sh
sudo osedocsign upgrade VERSION
```

Read the [changelog](../CHANGELOG.md) first. The script downloads the version and builds it while the service still runs, and looks for repairs of PostgreSQL 16 and Caddy 2. Then it stops the service, makes a backup,
brings the database to the new version and starts it. This takes a minute or so, longer with a large database. If something fails before the database changed, the old version goes
on by itself. If it fails later, the script prints the exact command that goes back with the backup it just made. If the upgrade is cut off, run the same command again.

An older version cannot be installed over a newer one. To go back later, the script of the old version restores the backup that was made before the
upgrade. What was signed after the upgrade is then missing. Write the earlier version instead of `VERSION`, and the name that the first command shows:

```sh
sudo ls /opt/osedocsign/backups
sudo bash /opt/osedocsign/versions/VERSION/server/osedocsign.sh restore /opt/osedocsign/backups/before-upgrade-from-VERSION-TIME.backup
sudo osedocsign send-waiting
```

Going back to a version before 0.16.0 also brings customers back who were erased since then, and opens the closed ones, because those versions know nothing about it. Erase them again after the next upgrade.

The programs and images of earlier versions stay. When you are sure that you do not need one any more:
`sudo docker image rm osedocsign:VERSION` and delete its folder in `versions/`.

To install a version that you downloaded yourself, add `--from FOLDER`.

### Failed jobs and deletion

```sh
sudo osedocsign operator retry-failed
sudo osedocsign operator end-failed ACCOUNT_ID REQUEST_ID "Reason"
sudo osedocsign operator delete-request ACCOUNT_ID REQUEST_ID "Reason"
sudo osedocsign operator delete-document ACCOUNT_ID DOCUMENT_ID "Reason"
sudo osedocsign operator delete-batch ACCOUNT_ID BATCH_ID "Reason"
sudo osedocsign operator delete-template ACCOUNT_ID TEMPLATE_ID "Reason"
sudo osedocsign operator reissue-links
```

`ACCOUNT_ID` and the ID of the request are on each certificate, and your software gets them from the API. [Later in this guide](#failed-jobs) is what
each of them does. The script stops and starts the service for the ones that need it. A deleted document stays in the backups that were made before, for up to
14 days in the daily ones and for good in the ones that you made.

A whole customer is closed and erased with [commands of its own](#erase-a-customer).

### Several installations, and additions of your own

Give each one a name and a folder: `install --name second --folder /opt/second --way behind --port 3001`. Only one can use the ports 80 and 443.
`sudo osedocsign` is always the one in `/opt/osedocsign`. Every other one has a command in its own folder: `sudo /opt/second/osedocsign status`.

A file `compose.override.yaml` in the folder is added to the [Compose](https://docs.docker.com/compose/) files of the script, for example for a mail server with a certificate of your
own authority. Put such settings on the services `app` and `tools`. To use the ports
of one address only, give the service `caddy` other `ports` there, for example `ports: !override ["192.0.2.10:80:80", "192.0.2.10:443:443"]`. The script does not check this file.

It can also add a container. This one is an adapter to an outside signer, which the service reaches at `PDF_SIGNING_URL=http://127.0.0.1:8790/`:

```yaml
services:
  signer:
    image: node:22-bookworm-slim
    restart: unless-stopped
    network_mode: "service:app"
    command: ["node", "/adapter.mjs"]
    env_file: [{ path: /opt/osedocsign/signer.env, format: raw }]
    volumes: ["/opt/osedocsign/adapter.mjs:/adapter.mjs:ro"]
```

These files of your own are not in the backups of the service. Keep copies of them. When the service has restarted by itself after a crash, this container
does not reach it any more until you run `sudo osedocsign stop` and `sudo osedocsign start`.

### When something does not work

`sudo osedocsign status` comes first, then `sudo osedocsign logs`, or `logs caddy` for the certificate. The certificate needs a DNS record that
leads to this server and the ports 80 and 443 open from outside. When you have put that right, `sudo osedocsign install` goes on where it stopped.
If you mistyped the address itself, nobody has a link to it yet: remove the installation as below and install again. `sudo osedocsign stop` and `start` turn the service off and on. After a restart of
the computer it starts by itself.

If `status` says that the sorting rules changed, the image of PostgreSQL came with a newer system, and searches can miss something.
Build the database again from a backup. This takes a few minutes, and nobody should sign in between:

```sh
sudo osedocsign backup
sudo osedocsign restore /opt/osedocsign/backups/NAME
sudo osedocsign send-waiting
```

### Remove an installation

**This deletes all documents and keys for good.** First say which installation you mean. Write its folder instead of `FOLDER_TO_DELETE`; the usual one
is `/opt/osedocsign`. Use the same terminal for everything that follows, and look at the address that the last line shows:

```sh
folder=FOLDER_TO_DELETE
name=$(sudo sed -n 's/^OSEDOCSIGN_PROJECT=//p' "$folder/settings/server.env")
sudo "$folder/osedocsign" status
```

Did you set up [a backup in another place](#a-backup-in-another-place)? Then remove its parts on this server first, with the exports and their password.
The copies on the other computer stay until you delete them there, and nobody can open them without the password that you wrote down:

```sh
sudo systemctl disable --now signing-export.timer
sudo rm /etc/systemd/system/signing-export.timer /etc/systemd/system/signing-export.service /usr/local/sbin/signing-export
sudo systemctl daemon-reload
sudo rm /etc/ssh/sshd_config.d/signing-fetch.conf /etc/ssh/signing-fetch.keys
sudo sshd -t && sudo systemctl reload ssh
sudo userdel signing-fetch
sudo rm -r /srv/signing-exports /root/signing-export-password
```

Make a last export if you may ever need the documents. It goes into the folder that you are in, which must not be the one that you delete:

```sh
sudo "${folder:?}/osedocsign" export last.backup
```

**Copy `last.backup` to another computer now**, for example by running `scp you@signing.example.com:last.backup .` there, and look that it has arrived.
Everything inside the folder of the installation is deleted next, also its `backups` and `exports`:

```sh
sudo "${folder:?}/osedocsign" stop
sudo docker ps --all --quiet --filter label=com.docker.compose.project="${name:?}" | xargs -r sudo docker rm
sudo docker volume ls --quiet --filter label=com.docker.compose.project="${name:?}" | xargs -r sudo docker volume rm
sudo docker network ls --quiet --filter label=com.docker.compose.project="${name:?}" | xargs -r sudo docker network rm
sudo docker image ls --format '{{.Repository}}:{{.Tag}}' "${name:?}" | xargs -r sudo docker image rm
if [ "$(sudo readlink -f /usr/local/bin/osedocsign)" = "${folder:?}/osedocsign" ]; then sudo rm /usr/local/bin/osedocsign; fi
sudo rm -rf "${folder:?}"
```

### When somebody may have read the keys

Before 0.12.0, in every container of the service, also with the Compose examples, a user of the server with the number 1000 could read the keys and passwords of the running service, without `sudo` and without Docker.
On Ubuntu and Debian that is the first person who got an account. A program with the number 999 could do the same with the database. The upgrade changes both on a server made with the script. In `compose.yaml`, which is for trials,
0.12.0 changes the service and 0.16.0 the database. Look who has these numbers:

```sh
getent passwd 1000 999
```

If 1000 is yourself and you may use `sudo` anyway, or nobody has these numbers, nobody else could read anything in this way, and the upgrade is enough.
Think also of a web site or program that runs as this user: whoever broke into it could do the same. If it was somebody else, upgrade first, and then replace
everything that they could have read. They could also have read or changed the documents, and new keys do not undo that.

| What | How | What stops working |
|---|---|---|
| The passwords of the database | `sudo osedocsign new-passwords` | Nothing. The service is off for some seconds. |
| `SMTP_PASSWORD` | Change it at your mail provider, write it into `settings/service.env`, then `sudo osedocsign apply` | No email goes out in between. |
| `LINK_KEY` | A new one from `openssl rand -base64 32` into the same file, `apply`, then `sudo osedocsign operator reissue-links` | All links that were sent. Everybody who has to sign, or can still fetch files, gets a new one by email. |
| `WEBHOOK_ENCRYPTION_KEY` | The same way, and then a [new secret for every webhook address](#proof-verification-and-key-changes), with `revokePrevious` | Webhooks, until each address has its new secret and your software knows it. |
| `PROOF_SIGNING_KEY` | The same way, and in the same step the old public key into `PROOF_COMPROMISED_PUBLIC_KEYS`, as the [README](../README.md#rotate-or-report-a-compromised-proof-key) shows | Old proofs are reported as made with a key that somebody else may have. |
| `PDF_SIGNING_KEY` or `PDF_SIGNING_TOKEN`, if you use them | Have the certificate revoked and [put in a new one](#when-the-certificate-ends), or change the token on both sides | Ask who issued the certificate what happens to PDFs that are signed already. |

New keys do not remove what somebody added. Look at `sudo osedocsign products` and `revoke` every key that you do not know, and let your software check
its webhook addresses. `sudo docker exec osedocsign-db-1 psql -U postgres -c '\du'` lists the roles of the database: there must be only `postgres`, `osedocsign` and `osedocsign_migrator`.

If you go back to a version before 0.12.0, the service has the number 1000 again, and the same user can read the keys again, also the new ones.

The keys of your products and the secret of Caddy need no change: the service keeps only a check value of the first, and makes the second one new with this upgrade.
These commands are for a server made with the script. Without it, [change the keys in your environment file](#proof-verification-and-key-changes), and the passwords in the database with `ALTER ROLE`.
Then run `sudo osedocsign backup`. Backups from before still have the old keys in them, and a restore brings those back, except for the passwords of the database.

## Start, stop and commands

```sh
node --env-file=.env dist/index.js --help
node --env-file=.env --env-file=.env.admin dist/index.js migrate
node --env-file=.env dist/index.js serve
```

Keep `serve` running in its own terminal; use a second terminal for the client and other commands unless a maintenance step says to stop it. Send SIGTERM or press Ctrl+C in the service terminal to stop it. Wait for the
process to exit before maintenance. The service waits for active work up to its
shutdown deadline.

Create an account and a scoped key.

```sh
account_id=$(node --env-file=.env dist/index.js create-account "Test account")
key_result=$(node --env-file=.env dist/index.js create-key "$account_id" "Test key" documents:write,documents:read,requests:write,requests:read,webhooks:manage)
key_id=$(printf '%s' "$key_result" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).apiKeyId)')
API_KEY=$(printf '%s' "$key_result" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).plaintext)')
unset key_result
export API_KEY
```

Retain the key ID alongside the secret. To replace a key, create a second key
with the needed scopes, configure your client to use the new plaintext, check
it works, and revoke the old ID.

```sh
node --env-file=.env dist/index.js revoke-key "$account_id" "$key_id"
```

A key with the scope `accounts:manage` serves a whole product: it makes an account for each of the product's
customers and works in all of them, so protect it like a master key. Make one account per product for it, and
never give two products the same one. The customers belong to that account and not to the key, so a new key made in the same
account reaches the same customers. **If such a key leaks,** revoke it at once. That ends every open office session
it opened, for all customers, and refuses calls that are still being sent. Then make a new key in the same account,
and check the webhooks and the recent requests of every customer: delete a webhook that you do not know, because it
stays when the key is gone, and cancel requests that nobody in the company made. If the key had `templates:write`,
also open the templates that were saved since then and look at their PDF: put away or correct what nobody in the company changed. If it had `look:manage`, look at the logo and the colour of every customer that
`GET /v1/account/look` shows with a `changedAt` after the leak: `changedByApiKeyId` is the key that made the last change. Commands that need a customer's own account
ID, such as `delete-request`, take the `id` that `PUT /v1/accounts/{accountReference}` returns. It is also on each certificate.

The optional final argument to create-key is an expiry date in YYYY-MM-DD format.
A revoked or expired key is refused immediately.

## Local webhook verification

The service requires a public HTTPS webhook address in production. To test the
real worker's signature and the example receiver without a public recipient, run
the isolated integration test against a PostgreSQL test administrator connection.
It creates and removes its own test database and role, substitutes a local mail
and webhook transport and verifies actual signed deliveries over HTTP.

```sh
export TEST_DATABASE_URL='postgres://postgres:password@127.0.0.1:5432/postgres'
pnpm exec vitest run src/http/__tests__/release-webhook-receiver.test.ts
unset TEST_DATABASE_URL
```

Replace the URL with your test administrator connection. Do not use a production
database for the test.

## Proof verification and key changes

The direct Node demo saves four PDFs and the detached proof under `dist/demo`.
Retrieve the current trusted HTTPS key list again before verifying, as key compromise reports can change. For a disposable local trial use the loopback service; in production replace the URL with the known HTTPS origin:

```sh
curl --fail --silent --show-error http://localhost:3000/.well-known/esign-proof-keys.json > dist/demo/keys.json
```

```sh
node examples/outside-client/proof.mjs dist/demo/proof.json dist/demo/keys.json dist/demo/sealed.pdf dist/demo/certificate.pdf
node dist/cli/index.js verify dist/demo/sealed.pdf dist/demo/certificate.pdf dist/demo/proof.json dist/demo/keys.json
```

Both return exit code 0 for verification, 1 for a mismatch or invalid input, and 2 if the files match under a compromised key. Both check the supplied sealed PDF and certificate; the proof also carries the original and presented hashes. See the README for compromise handling. The demo also checks the
proof payload against the hashes of the original and presented PDFs.

To rotate the private proof seed, save the current public key and every prior
retired public key. Stop all instances, generate a new independent 32-byte
base64 seed with `openssl rand -base64 32`, set `PROOF_SIGNING_KEY` to that
value and set `PROOF_RETIRED_PUBLIC_KEYS` to the comma-separated raw base64url
public keys you retained (without spaces). Restart and check
`/.well-known/esign-proof-keys.json`. The new key is active and prior keys are
retired and remain available to verify existing proofs. Keep the compromised-key list as well; never move compromised keys back into the retired list.

To replace a compromised signing-link key, stop all service instances, generate
a new independent base64 key, replace `LINK_KEY` in .env, then run:

```sh
node --env-file=.env dist/cli/index.js reissue-links
node --env-file=.env dist/index.js serve
```

Active signing invitations and unexpired completed-file links are queued for reissue by email. Placement sessions and outcome-only signing links are revoked. Placement sessions need new links.

For normal webhook secret rotation, call the endpoint's rotate-secret route
and safely install the returned secret in the receiver. The previous readable secret remains valid for 24 hours unless you send `{"revokePrevious":true}`. Allow both secrets in your receiver during an ordinary rotation, then remove the old secret after the overlap. A second ordinary rotation during the overlap is refused. For example, after retaining the endpoint ID from registration:

```sh
rotation_result=$(curl --fail --show-error --silent -X POST "http://localhost:3000/v1/webhook-endpoints/$endpoint_id/rotate-secret" \
  -H "Authorization: Bearer $API_KEY" -H 'Content-Type: application/json' \
  -d '{"revokePrevious":true}')
WEBHOOK_SECRET=$(printf '%s' "$rotation_result" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).secret)')
unset rotation_result
export WEBHOOK_SECRET
```

Keep the returned secret private and update the receiver. If the webhook
encryption key is compromised or lost, stop the service, replace
`WEBHOOK_ENCRYPTION_KEY`, restart and rotate every endpoint with immediate
revocation. Previously initiated HTTP deliveries cannot be recalled.

## A digital signature inside the finished PDFs

Without these settings, the finished PDFs are checked with our separate proof file only. With them, the sealed PDF and its
certificate also carry a digital signature (PAdES) of your organisation, which ordinary PDF programs can check. It shows that
nothing was changed, and who finished the document. It is the seal of your organisation and not the personal signature of
the people who signed. It is also not a "qualified" signature in the sense of the European rules.

### Choose a certificate

| You have | You set | What people see |
|---|---|---|
| A certificate that you made yourself | `PDF_SIGNING_CERTIFICATE`, `PDF_SIGNING_KEY` | Nothing was changed, but the program does not know you |
| A certificate from your company's own authority | the same | Trusted on computers that know this authority |
| A bought certificate for signing documents, with its key in certified hardware or a cloud service | `PDF_SIGNING_CERTIFICATE`, `PDF_SIGNING_URL`, `PDF_SIGNING_TOKEN` | Trusted wherever the program knows the seller |

For Adobe's own list of trusted sellers (AATL), the key has to be in certified hardware. The trusted lists of the European
Union have their own rules. Ask the seller which programs trust the certificate before you buy it.

### With a key in a file

Write the names of your organisation into `examples/pdf-signer/certificate.cnf`. Then make a key and a certificate for five years:

```sh
umask 077
openssl req -x509 -newkey rsa:3072 -sha256 -days 1825 -nodes -config examples/pdf-signer/certificate.cnf -keyout seal.key -out seal.pem
```

Put both into the private environment file, each on one line:

```sh
echo "PDF_SIGNING_CERTIFICATE=$(openssl base64 -A -in seal.pem)" >> .env
echo "PDF_SIGNING_KEY=$(openssl base64 -A -in seal.key)" >> .env
```

If the settings are already in the file without a value, remove those empty lines first. Restart the service. Keep `seal.key`
somewhere safe and away from the server, and give `seal.pem` to people who want to check your documents.

With a certificate from an authority, put your certificate first in the file and after each certificate the one that issued it.
RSA keys of 2048 to 8192 bits and EC keys on P-256 and P-384 work. The service does not start with a key that does not belong to
the certificate, or with a certificate that may not sign documents, such as one for a website or one of an authority.
Certificates for documents often have other uses too, for example email, and that is fine. Two warnings at the start tell you to ask the seller:
`pdf_signing_certificate_unknown_purpose` names a use that the service does not know, and `pdf_signing_certificate_without_non_repudiation`
says that the certificate lacks the usage nonRepudiation (also called content commitment). Some strict programs then do not accept the signature.

### With an outside signer

The service never talks to a cloud provider itself. It asks a small program of your own, the adapter, and that one asks the
provider. [`examples/pdf-signer/google-kms.mjs`](../examples/pdf-signer/google-kms.mjs) is one for Google Cloud KMS. It was
tested with a stand-in and not with a real account. The adapter gets a `POST` with `Authorization: Bearer` and your `PDF_SIGNING_TOKEN`:

```json
{ "algorithm": "ES256", "digest": "…base64…" }
```

and answers with status 200 and:

```json
{ "signature": "…base64…" }
```

- `digest` is a finished hash. Sign exactly these bytes and do not hash them again.
- `RS256` is an RSA key with SHA-256 and the padding of PKCS#1 version 1.5. `ES256` is P-256 with SHA-256, `ES384` is P-384 with SHA-384. The certificate decides which one is asked for.
- An EC signature can be in DER, or the two numbers side by side.
- `PDF_SIGNING_URL` has to be an `https` address. `http` is only allowed on the same computer, for example `http://127.0.0.1:8790/`.
- In Docker, `127.0.0.1` is the container itself. Run the adapter as a second container with `network_mode: "service:app"`, or give it an `https` address. Give `PDF_SIGNING_TOKEN` to both.
- Use a long random token, for example from `openssl rand -hex 32`. Whoever has it can have anything signed in your name.
- Each answer has 15 seconds. The service checks every signature against your certificate before it saves anything.

The service asks for one signature when it starts and two for each document. Providers may charge for each. If the adapter uses
another key than the certificate, the service does not start. If the adapter cannot be reached, it starts and logs `pdf_signing_trial_failed`.

### With a timestamp

`PDF_TIMESTAMP_URL` is the address of a timestamp server (RFC 3161), which confirms the time. Programs can then still accept the
signature after your certificate has ended. The server only gets a hash and learns nothing about the document. Many of these servers
have only an `http` address. Prefer `https` where there is one, because somebody on the way could otherwise answer in its place.
The service checks that the answer belongs to this signature, that it is not damaged, and that its time is at most ten minutes away
from its own clock, so keep that clock right. It does not check the server against a list of trusted ones: whether a program trusts
the time depends on the server that you choose.

### When something does not work

A finished PDF is never saved without its signature or with a wrong one. The service tries again, eight times in about an hour.
After that the request stays `completing` with the problem `completion_failed`, and nothing that people signed is lost. **When the signer or the
timestamp server was away for longer than about an hour, repair the cause and run `retry-failed`** (see [Failed jobs](#failed-jobs)).
The lines `job_retry` and `job_failed` in the log name the cause:

| Code | What to do |
|---|---|
| `EPDF_CERTIFICATE_EXPIRED`, `EPDF_CERTIFICATE_TOO_EARLY` | Put in a certificate that is valid today, or set the clock of the server right |
| `EPDF_SIGNER_UNREACHABLE` | The adapter did not answer in time, or answered with an error of its own (500 and above). Look at its log |
| `EPDF_SIGNER_REFUSED` | The adapter said no. Compare `PDF_SIGNING_TOKEN` on both sides and the address |
| `EPDF_SIGNER_ANSWER` | The adapter answered something that is not a signature |
| `EPDF_SIGNATURE_WRONG` | The adapter uses another key or another algorithm than the certificate |
| `EPDF_SIGNATURE_TOO_LARGE` | The timestamp is unusually large. Choose another server |
| `EPDF_TIMESTAMP_UNREACHED`, `EPDF_TIMESTAMP_REFUSED`, `EPDF_TIMESTAMP_ANSWER` | The timestamp server did not answer, refused, or gave a wrong answer or a wrong time. Check the clock of your server, or choose another timestamp server |

### When the certificate ends

From 30 days before, the service logs `pdf_signing_certificate_expires_soon` at the start and once a day, with the days that are left in `count`.
The first certificate of the chain that ends counts. Afterwards it logs `pdf_signing_certificate_expired`, and:

- nobody can send a new document. The answer is `signing_certificate_invalid` (503). Drafts stay.
- people can still sign and read what was already sent. Documents that everybody has signed wait to be finished.

Put the new certificate and its key into the settings, restart, and run `retry-failed`. Documents that were finished before keep
their old signature. Keep the old certificate, because people need it to check them.

If somebody may have stolen the key, or the token of the adapter, stop the service, tell whoever issued the certificate to
revoke it, and put in a new one. The separate proof file has a key of its own and is not affected.

### How to read the result

In **poppler's `pdfsig`**, a good result has both of these lines:

```text
  - Signature Validation: Signature is Valid.
  - Total document signed
```

Look for the second one. When somebody adds something to a signed file, the first line still says "Signature is Valid", because the signed
part is as it was. Only "Not total document signed" gives it away. `Certificate issuer is unknown` is normal for a
certificate that you made yourself.

In **Adobe Reader**, a good result is a green tick and "Signed and all signatures are valid", with "Document has not been modified
since this signature was applied" in the signature panel. With a certificate that Adobe does not know, it shows a warning sign
instead and says that the validity is unknown, because it cannot confirm who you are. The panel still says whether the document was modified. Whoever wants to
trust you can add `seal.pem` to the trusted certificates in their Adobe Reader. We describe Adobe Reader from its
documentation and have not tested these files in it yet.

People can add a signature of their own to a finished PDF later, and yours stays valid. The file is then another one than the
one you have: **our separate proof file covers every byte**, so a file with anything added no longer fits it. When in doubt, check the file with the proof, as
described in [Proof verification](#proof-verification-and-key-changes).

A finished PDF cannot be uploaded to be signed again. The answer is `document_already_signed`, because stamping it would break the signature.

## Failed jobs

Inspect the service logs for `job_failed` and correct the cause. The retry
command makes all permanently failed jobs due again.

```sh
node --env-file=.env dist/index.js retry-failed
```

If a request has a permanent finishing failure and you decide to end it
instead, supply the account ID, request ID and reason.

```sh
node --env-file=.env dist/cli/index.js end-failed "$account_id" "$request_id" "Reason for ending the failed request"
```

The request must be completing with a permanently failed finalisation job. The command voids it, releases its storage reservation, records the reason and queues notices to people who may have been contacted. Send a new request if necessary.

## Deletion

Stop the service and ensure the record is eligible for permanent deletion.
A request must be terminal (completed, declined, voided or expired). A document
can be deleted only when no request references it. The reason is recorded.
Review retention obligations and ensure you have any necessary backup first.

```sh
node --env-file=.env --env-file=.env.admin dist/cli/index.js delete-request "$account_id" "$request_id" "Reason for deletion"
node --env-file=.env --env-file=.env.admin dist/cli/index.js delete-document "$account_id" "$document_id" "Reason for deletion"
node --env-file=.env --env-file=.env.admin dist/cli/index.js delete-batch "$account_id" "$batch_id" "Reason for deletion"
node --env-file=.env --env-file=.env.admin dist/cli/index.js delete-template "$account_id" "$template_id" "Reason for deletion"
```

Deletion refuses while outcome notices are waiting or failed. Wait for delivery or retry failed jobs. To override, append `--without-notices` and review the count of people who may miss a notice before confirming. Type the exact record ID when each command prompts you. The request deletion
erases its evidence, request-specific files and associated jobs. The document
deletion erases the original and presented files as well as its record.
When the request was made by filling in a template, its PDF holds the texts that were filled in. Nobody uploaded that PDF, so
`delete-request` also deletes it, unless another request uses it. A draft that was corrected stays as a cancelled request with
its own PDF and texts. To erase what was filled in, delete those requests too.
Your users' software can open the office screens with names and texts from its own record. They wait in the session and are
erased when the draft is made or the session is ended, and otherwise with the whole session after about a day. Both commands also erase everything that is waiting
in the account at that moment; whoever has such a link open gets the list of documents, and can press the button again.
`delete-document` refuses while a request uses the PDF, or any version of a template, also when that template was put away.
`delete-template` erases a template with all its versions and their PDFs. It refuses while a table that was made from it is not finished, also a stopped one. Documents that were made from it stay as they are, and so does a
PDF that one of them still uses; the command says how many of those there are.
A table that was sent to many people holds names, addresses and texts of its rows until 30 days after each was sent, and of the ones that did not go out until 30 days after it ended.
`delete-request` also takes them out of the row it came from. `delete-batch` deletes a whole table that is not being sent any more; the documents that were made from it
stay, and each can be deleted by itself. For those 30 days each row also has a fingerprint, by which the service notices that somebody sends the same again. It can only be compared with the link key of this service.
Copies already delivered to third parties or held in backups remain subject
to your retention and erasure processes.

## Erase a customer

The software of a product does this [by itself](connect.md#when-a-customer-leaves), with its own key. These commands are for an account that belongs to no such software, and for when the software cannot do it.
The service goes on working. Without the script, write `node --env-file=.env dist/cli/index.js` instead of `sudo osedocsign operator`, and add `--env-file=.env.admin` for `closed-accounts` and `--again`.

```sh
sudo osedocsign operator account ACCOUNT_ID
sudo osedocsign operator close-account ACCOUNT_ID finish
sudo osedocsign operator erase-account ACCOUNT_ID
sudo osedocsign operator reopen-account ACCOUNT_ID
sudo osedocsign operator closed-accounts
```

- `account` shows the name of the account, how many documents it sent, how many of these are finished or still out for signing, when the last one was sent, and until when people were promised their download links.
- `close-account` ends everything that is open. With `finish` documents that are out for signing can still be finished; with `cancel` instead they are cancelled, and the people who were invited are told.
- `erase-account` shows the same as `account`, asks for the name, and then plans the erase: after `ERASE_AFTER_DAYS`, 30 unless you changed it, and not before the last of those links ends. You can write another number of days
  after the id. With `0` it happens at once, if no such link is left; `--end-file-links` at the end does not wait for them. It says first how many emails about cancelled documents did not go out yet: nobody gets those any more after the erase. `--again` instead of the days erases at once, also an account that is open, and tells nobody, also not people who still have something to sign. It works only while nothing is sent after a restore, for which it looks for half a minute after a start, and is only for an account that was erased before and [came back with a backup](#restore-on-an-empty-server).
- `reopen-account` opens it again and takes a planned erase back, until the erase has begun. It says how many documents the closing had cancelled. They stay cancelled.
- `closed-accounts` lists every account that is closed, will be erased or was erased, and who asked for it: the id of a key, or `operator`.

The account of a product that has customers of its own can be neither closed nor erased. Erase its customers one by one, and end its keys.

The service erases in small steps beside its other work. If it stops in the middle, it goes on at the next start. An email or webhook that is being sent at that moment ends first, which can take up to ten minutes.
If `account_work_failed` is in the log, an erase does not get on: the line names the account and the cause, and it is tried again every ten seconds.

**Backups keep the customer until they run out**: 14 days for the daily ones of the script, and for good in every backup or export that you made yourself, in databases that a restore put aside, and in the one that each upgrade makes.
Delete those when the erase has to be complete, and tell your customer until when the daily ones exist. The database itself can use the disk space again, but does not give it back to the computer.

## Backup and restore

Stop the service for this simple maintenance procedure. The migration role
owns the schema and has row-security bypass for a complete backup. Load its
connection privately and create a PostgreSQL custom-format dump. For remote PostgreSQL include `sslmode=verify-full` in the backup and restore connection URLs and configure a trusted certificate; the standalone PostgreSQL tools use their own TLS settings.

```sh
umask 077
ADMIN_DATABASE_URL=$(node --env-file=.env.admin -p 'process.env.ADMIN_DATABASE_URL')
mkdir -p ../osedocsign-backups
chmod 700 ../osedocsign-backups
backup_file="../osedocsign-backups/osedocsign-$(date -u +%Y%m%dT%H%M%SZ).dump"
# Other users of the computer can see the words of a command, so the password goes another way.
export PGPASSWORD=$(ADMIN_DATABASE_URL=$ADMIN_DATABASE_URL node -p 'decodeURIComponent(new URL(process.env.ADMIN_DATABASE_URL).password)')
pg_dump --format=custom --file="$backup_file" "$(ADMIN_DATABASE_URL=$ADMIN_DATABASE_URL node -p 'const a = new URL(process.env.ADMIN_DATABASE_URL); a.password = ""; a.href')"
unset ADMIN_DATABASE_URL PGPASSWORD
```

Back up service keys, retired public keys and database role configuration
separately and securely. PostgreSQL database dumps do not contain role login
passwords. Keep encrypted copies off-site.

Test the restore in a separate database owned by the migration role. Provision
the same role names (with fresh passwords if necessary) before restoring the
dump. Do not restore over a live database. For example, using psql as a database
administrator, create an empty database:

```sql
CREATE DATABASE osedocsign_restore OWNER osedocsign_migrator;
```

Set `PGPASSWORD` to the password of the migration role and `RESTORE_ADMIN_DATABASE_URL` to its connection for the new database, without the password (the database name in the URL must be `osedocsign_restore`) and `backup_file` to the actual dump path. Then run:

```sh
pg_restore --exit-on-error --dbname="$RESTORE_ADMIN_DATABASE_URL" "$backup_file"
```

Use a separate private `.env.restore` with the restricted `DATABASE_URL` for the restored database and the original service keys. Store the restored migration connection separately in `.env.restore.admin`, containing only `ADMIN_DATABASE_URL`.
Set a different `PORT` and matching loopback `BASE_URL` in `.env.restore` for the isolated trial. Before starting it, isolate mail and webhook delivery from real recipients (restored pending jobs may send emails or webhooks, and so may reminders that became due since the backup, one for each person). Test migration, then start with the restricted database connection:

```sh
node --env-file=.env.restore --env-file=.env.restore.admin dist/index.js migrate
node --env-file=.env.restore --env-file=.env.restore.admin dist/cli/index.js end-sign-ins
node --env-file=.env.restore dist/index.js serve --outgoing-work=hold
```

With `--outgoing-work=hold` the service answers and sends nothing. It also stops every table that was being sent to many people when the backup was made, and that start must come first:
otherwise the rest of them goes out at once, also what was sent after the backup. Without the option the service then works as usual.

`end-sign-ins` ends everything that was open when the backup was made: office screens, sign-ins and codes. People who were removed since then, and devices that were lost, are back; see
them with `person list` and remove them again before you let anybody in.

Accounts that were erased since the backup are back, and open. Run `closed-accounts` on the database in use before you replace it, and erase them again in the restored one with `erase-account ACCOUNT_ID --again`, after its first start with `--outgoing-work=hold` and before it may send anything.
The start with `--outgoing-work=hold` also takes back every erase that was planned in the backup. Ask for those again that are still wanted.

Verify a known completed request and its downloaded file hashes using the original account's key and the restored service URL. Stop the restored service when done. Preserve compromised public keys, the link key, webhook encryption key and proof seed along with any retired keys.

## Upgrade

Stop all old instances, make and test a backup, then obtain the new release. An old
instance left running does not know the new rules and must not use the upgraded database.
Run `pnpm install --frozen-lockfile`, `pnpm build` and the documented migration
command using the private administrative connection. Restart with the restricted
application role and check `/readyz`, a sample signing, and file verification.
Version 0.1.0 uses database version 3, versions 0.2.0 and 0.2.1 use version 4, version
0.3.0 uses version 5, versions 0.4.0 to 0.7.0 use version 6, versions 0.8.0 to 0.10.0 use version 7, versions 0.11.0 and 0.12.0 use version 8, version 0.13.0 uses version 9, versions 0.14.0 and 0.15.0 use version 10, and versions from 0.16.0 on use version 11. The migration keeps all documents, requests, signatures and evidence, and runs as one
step: it either finishes or changes nothing.
An empty or outdated schema will be refused at startup. If the upgrade fails,
restore the pre-upgrade backup into a separate database before using the earlier
release. Do not attempt to downgrade a migrated live schema.
No version before 0.16.0 starts with its database, because they would send documents for an account that is closed.
Version 0.14.0 starts with the database of 0.15.0, but knows no other languages than English. Before you go back to it, finish or cancel every request with a signer in another language:
it would show that signer an English page, and its certificate would have the words that somebody agreed to without the English ones beside them.
No version before 0.14.0 starts with its database, because they do not know which documents of a table are still to be sent.
No version before 0.13.0 starts with the database of 0.13.0, because they do not know the people who sign in here. Nothing else changes for anybody who does not switch that on.
No version before 0.11.0 starts with the database of 0.11.0, because they know neither reminders nor logos: a new link from them would leave the time of the next reminder as it was.
Documents that were sent before get no reminders until somebody asks for them.
No version before 0.8.0 starts with the database of 0.8.0. They would let somebody sign without the answers they were asked for. That is only checked when
a service starts, so stop every old instance before you run the migration.
An old instance that is left running can still let somebody sign without the answers, and then finishes that document for good without them,
in the PDF and on its certificate. It leaves alone what was signed in version 0.8.0 with boxes to fill in: those documents wait until an instance of 0.8.0 runs.
Version 0.4.0 starts with the database of 0.5.0, but it knows nothing of blanks and would send the form without the texts.
Do not go back to it once a template has blanks.
Version 0.5.0 starts with it too. It refuses the calls behind a "Send for signing" button (`start`), and everything that was made with them stays.
Going back to 0.5.0 after 0.6.0 was used has three more effects. The names and texts that were prepared for a session stay after it has ended,
until the daily clean-up removes the session. `delete-request` does not clear the ones that are still waiting, so wait a day before you rely on it. And when
somebody corrects such a document in 0.5.0, the button shows the cancelled draft once 0.6.0 runs again; **Make it again** works from there.
Version 0.6.0 starts with it as well, without the PDF signature: what it finishes has none, and what was finished before keeps its own.
