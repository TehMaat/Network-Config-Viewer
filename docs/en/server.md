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
| Create customers, load and delete files, change map, racks and migrations | no | yes | yes |
| Delete customers, choose who sees them, manage the users | no | no | yes |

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

## Two people on the same customer

For now, if two people change the map, the racks or the same migration together, the last save stays. The warning when someone else has changed something comes with the next part of [phase 6](https://github.com/TehMaat/Network-Config-Viewer/issues/103).

## Moving the customers of a PC to the server

From the app on the PC export every customer (customer menu, *Export to a zip file*), then import it in the app on the server. The same zip file is also a backup.
