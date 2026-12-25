# Installation

[Italiano](../it/installation.md)

Network Config Viewer runs in a container on your PC. To use it with colleagues from a server in the company network, with users and HTTPS, see [Server for a team](server.md).

## Start

You need Docker:
- on Windows and macOS, Docker Desktop;
- on Linux, Docker Engine.

Docker Desktop is free for personal use and for companies with fewer than 250 employees and less than 10 million in revenue. Podman Desktop or Rancher Desktop, both free, work too.

1. Get the code: `git clone https://github.com/TehMaat/Network-Config-Viewer.git`, or *Code → Download ZIP* on GitHub.
2. In the code folder run `docker compose up -d`.
3. Open http://localhost:8080.

The first time Docker downloads what it needs and builds the image: it needs the Internet and takes a few minutes. After that, the app works without a network too.

| To… | Command |
|---|---|
| update | `git pull`, then `docker compose up -d --build` (the customer archive stays) |
| stop | `docker compose down` |
| use another port | `NCV_PORT=9090 docker compose up -d` (in PowerShell: `$env:NCV_PORT=9090; docker compose up -d`) |

## The customer archive

- Customers live in the Docker volume `ncv-data`, on your PC: they stay when you stop, restart or update the app.
- **Never use `docker compose down -v`**: `-v` deletes the volume and all the customers with it. The same happens when you reset Docker Desktop to factory defaults or delete its data.
- On Windows and macOS the volume lives inside Docker and doesn't open like a normal folder. To have the files at hand, export the customer from the app: customer menu, *Export to a zip file*.
- **Backup**: *Copy of the archive…*, on the start page or in the customer menu, downloads one file with every customer and, when needed, brings back those that are missing. It holds the configs: keep it encrypted.
- **Encryption**: by default the files in the volume are not encrypted. You can [encrypt the archive](encryption.md) with a password, to be typed after every start.
