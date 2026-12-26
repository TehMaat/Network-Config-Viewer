# Server for a team

[Italiano](../it/server.md)

The same app can run on a server in the company network: colleagues open it from the browser, each with their own user, and work on the same customer archive. Nothing changes on a PC: with `docker compose up -d` the app has no users, as in [Installation](installation.md).

> [!IMPORTANT]
> Customer configs are sensitive data. Keep the server in the company network or behind the VPN, **never open to the Internet**.

## What you need

- A Linux server with Docker Engine, or an always-on PC with Docker Desktop.
- A name in the internal DNS, here `ncv.example.org`. The app answers only to that name, not to the IP address.
- An HTTPS certificate for that name, for example from the company CA, or a reverse proxy that already does HTTPS.
- The right time on the server (NTP): the codes of the phone depend on the time.

## Start

1. Get the code on the server: `git clone https://github.com/TehMaat/Network-Config-Viewer.git`.
2. In the code folder create a file `.env` with the name of the server:

   ```ini
   NCV_SERVER_NAME=ncv.example.org
   ```

3. Put the certificate, with its intermediates if any, in `certs/cert.pem` and the key in `certs/key.pem`. The container runs as user 1000, which must be able to read them:

   ```bash
   sudo chown 1000 certs/key.pem && sudo chmod 400 certs/key.pem
   ```

4. Start the app:

   ```bash
   docker compose -f compose.server.yaml up -d --build
   ```

5. Create the first administrator, with their name in place of `mario`. The command shows a temporary password, only once:

   ```bash
   docker compose -f compose.server.yaml exec app node server/users-cli.js add mario
   ```

6. Open `https://ncv.example.org` and log in. The other users are added from the app.

| To… | Command |
|---|---|
| update | `git pull`, then `docker compose -f compose.server.yaml up -d --build` (customers and users stay) |
| change the certificate | replace the two files, then `docker compose -f compose.server.yaml restart` |
| stop | `docker compose -f compose.server.yaml down`, **never with `-v`**, which deletes customers and users |
| let a locked-out administrator in again | `docker compose -f compose.server.yaml exec app node server/users-cli.js reset mario` |
| list the users | `docker compose -f compose.server.yaml exec app node server/users-cli.js list` |

Other settings of the `.env` file:

| Variable | What it does |
|---|---|
| `NCV_LISTEN` | Port, or address and port, the server listens on. By default `443`, on every address |
| `NCV_CERTS` | Folder of the certificate. By default `./certs` |
| `NCV_CREDENTIALS_KEY` | File with the key to save the passwords of the devices encrypted: see [Reading from devices](devices.md#saving-them-encrypted). By default there is none, and no password is saved |
| `NCV_ARCHIVE_PASSWORD_FILE` | File with the password of the encrypted archive, to open it by itself at the start: see [Encryption of the archive](encryption.md#opening-by-itself-on-the-server). By default there is none, and the password is typed in the app |

### Behind a reverse proxy

If a reverse proxy (nginx, Caddy, Traefik) on the same server already does HTTPS, the app can listen in HTTP, locally only. In the `.env` file:

```ini
NCV_SERVER_NAME=ncv.example.org
NCV_PROXY=1
NCV_TLS_CERT=
NCV_TLS_KEY=
NCV_LISTEN=127.0.0.1:8080
```

The proxy must pass the original name (`Host`), `X-Forwarded-Proto: https` and the address of who connects in `X-Forwarded-For`, and accept large files. With nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    client_max_body_size 1g;
}
```

## The first access

Whoever logs in for the first time uses the temporary password, which lasts 7 days, then:

1. chooses a password of their own, of at least 12 characters;
2. scans the QR code with an authenticator app on the phone and types the 6 digits. From then on they are needed at every access.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/team-access-dark.png">
    <img src="../img/screenshot/en/team-access-light.png" width="720" alt="The first access: the QR code to scan with the authenticator app and the field for the six digits">
  </picture>
</p>

The session closes after 2 hours without using the app, and in any case after 12 hours or when the server restarts. If it ends while you work, the app asks for the access again over the page: nothing you were doing is lost.

## Users and roles

Administrators manage the users from the menu with their name, at the top right.

| | Viewer | Editor | Administrator |
|---|---|---|---|
| See the customers, search, try flows, export | yes | yes | yes |
| Create customers, load and delete files, [read the devices](devices.md), change map, racks and migrations, survey the sockets on a phone | no | yes | yes |
| Delete customers, choose who sees them, manage the users, copy, restore and [encrypt](encryption.md) the archive | no | no | yes |

- **Viewer**: a viewer can still move devices on the map or try a conversion, but the changes stay in their page and are not saved. The app says so.
- **New access**: if someone forgets the password or loses the phone, an administrator gives them a new temporary password, and the phone is connected again.
- **Disable** and **Delete** also close the open sessions at once. At least one administrator always remains.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/team-users-dark.png">
    <img src="../img/screenshot/en/team-users-light.png" width="720" alt="The list of the users with their role, last access and the buttons to give a new access, disable and delete">
  </picture>
</p>

## Who sees a customer

By default every user sees every customer. From the customer menu, *Who sees it…*, an administrator reserves it to some people: for the others it is as if it did not exist. Administrators always see everything.

## More people on the same customer

Nothing is overwritten in silence. If two people change the map, the racks or a conversion together:

- **different things** are put together by themselves, and a notice says who changed what;
- **the same thing**, for example the same node or the same place in a rack: whoever saves second sees the list and chooses whether to keep their changes or take the other person's. Everything else of both stays.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/team-conflict-dark.png">
    <img src="../img/screenshot/en/team-conflict-light.png" width="720" alt="The choice when two people have changed the same node of the map: keep mine or take theirs">
  </picture>
</p>

With a customer open, the page checks every 15 seconds: the changes of the others appear by themselves, files loaded or deleted by others are told with an *Update* button, and under the name of the customer you read who else has it open.

### History

From the customer menu, *History…*: who did what and when, for files, map, racks, conversions and the name of the customer. Changes of the same person close in time appear once. The history says what changed, it does not keep the previous versions; it stays on the server and is not in the zip of the customer.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/team-history-dark.png">
    <img src="../img/screenshot/en/team-history-light.png" width="720" alt="The history of a customer: date, person and change made">
  </picture>
</p>

## Copy and restore of the archive

The copy is a single `.tar.gz` file with every customer: original files, maps, racks, conversions and history. **It holds the customer configs**: keep it encrypted, on another machine. With the [encryption of the archive](encryption.md) turned on, the copy is encrypted already.

| | From the app (administrators) | From the command line |
|---|---|---|
| Where | customer menu or start page, *Copy of the archive…* | `archive-cli.js` in the container |
| Customers | yes | yes |
| Users, with passwords (hashed) and keys of the codes | no | yes |

For a copy every night, save this script on the server, for example in `/usr/local/bin/ncv-backup`, with the right folders for the code and the copies:

```bash
#!/bin/bash
set -euo pipefail
umask 077
cd /opt/Network-Config-Viewer
copy="/srv/backup/ncv-$(date +%F).tar.gz"
docker compose -f compose.server.yaml exec -T app node server/archive-cli.js backup > "$copy.tmp"
mv "$copy.tmp" "$copy"
# Copies older than 30 days are deleted.
find /srv/backup -name 'ncv-*.tar.gz' -mtime +30 -delete
```

Then make it executable and call it with cron, for example at 2:17 (`17 2 * * * /usr/local/bin/ncv-backup`).

The restore brings back **only the customers that are missing**: those still in the archive do not change. To go back to the version of the copy, delete the customer first. Every file is checked with its sha256, and a customer damaged in the copy is not restored.

- **From the app**: *Copy of the archive…*, *Restore from a copy…*.
- **On a new server**, after the start and before creating users, so that they come back too:

  ```bash
  docker compose -f compose.server.yaml exec -T app node server/archive-cli.js restore < ncv-2026-12-24.tar.gz
  ```

Behind a reverse proxy, a restore from the app must fit in the limit of the proxy (`client_max_body_size` in nginx); for a larger copy use the command line.

## Moving the customers of a PC to the server

From the app on the PC download the copy of the archive (*Copy of the archive…*) and restore it in the app on the server. For one customer only: customer menu, *Export to a zip file*, then import it on the server.
