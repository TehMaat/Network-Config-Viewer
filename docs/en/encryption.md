# Encryption of the archive

[Italiano](../it/encryption.md)

By default the files of the customers are not encrypted in the volume of the data. If you want, the app encrypts them with a password: whoever copies the volume, the disk or a copy of the archive cannot read anything.

> [!WARNING]
> **If you lose both the password and the recovery key, the data is lost.** Nobody can get it back, not even who wrote the app.

## Turning it on

From the menu of the customer, *Encryption of the archive…*, or from the start page, *Encryption…*. On the [server for a team](server.md) only the administrators see it.

1. If there are customers already, **download a copy** of the archive. This one is not encrypted yet: delete it when the encryption is over.
2. Choose a password of at least 12 characters, different from the one you log in to the app with.
3. The app shows the recovery key **only once**: it opens the archive in place of the password. Keep it away from the computer, for example in a password manager or printed.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/encryption-dark.png">
    <img src="../img/screenshot/en/encryption-light.png" width="720" alt="The window that turns the encryption on: the warning, the copy to download first and the password to choose">
  </picture>
</p>

The archive is encrypted in place, one file at a time, and can be used meanwhile. If the server stops, it goes on from where it was when you open the archive again.

## After every start

When the container starts again, for example for an update, the archive is **closed**: the app asks for the password, or the recovery key, and until then it does not even show the names of the customers. On the server for a team an administrator types it; for the others the page goes on by itself as soon as the archive is open. After 5 wrong passwords there are 15 minutes to wait.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/encryption-closed-dark.png">
    <img src="../img/screenshot/en/encryption-closed-light.png" width="720" alt="The archive closed after a start, with the field for the password or the recovery key">
  </picture>
</p>

### Opening by itself, on the server

If the server has to start with nobody around, it can read the password from a file. **It is less protected this way**: whoever copies the whole disk of the server has the password too. Keep the file out of the volume of the data and out of the copies.

1. Write the password, alone, in `certs/archive.password`, readable by the user 1000 of the container.
2. In the `.env` file add `NCV_ARCHIVE_PASSWORD_FILE=/certs/archive.password`.
3. Restart with `docker compose -f compose.server.yaml up -d`.

If you change the password in the app, change it in the file too: with the old one the server starts all the same, but the archive stays closed.

## The copies of the archive

- The copies are **encrypted** like the archive, both from the app and from the command line. The one from the command line is made also while the archive is closed, without the password: the [script for every night](server.md#copy-and-restore-of-the-archive) does not change.
- A copy opens with the password, or the recovery key, **of when it was made**. If you then change the password, keep the old one too for as long as you keep those copies. In the same archive, the restore from the app asks for nothing.
- The customers that are restored become like the archive they go to: encrypted if it is, not encrypted if it is not.
- *Export to a zip file*, of a single customer, is **not encrypted**, because it is meant for someone else.

For the restore from the command line, the password is the first line of what is sent:

```bash
read -rs -p "Password: " p
{ printf '%s\n' "$p"; cat ncv-2026-12-24.tar.gz; } | docker compose -f compose.server.yaml exec -T app node server/archive-cli.js restore --password
```

On a new server the customers come back not encrypted: turn the encryption on again from the app afterwards.

## Changing it or removing it

In the same window:

- **Change password**: it takes a moment, because the files are not written again. If you have forgotten it, the recovery key works too.
- **New recovery key**, if the one before is in the wrong hands or you cannot find it.
- **Remove the encryption**: the files are again as they were, byte for byte.

## What it protects, and what it does not

| | |
|---|---|
| Encrypted | files of the customers, names, paths, maps, racks, conversions, devices to read, history |
| Not encrypted | how many customers and files there are, their sizes and dates; on the server for a team, the users, with their passwords only as hashes |

- It protects what is **on the disk and in the copies**. While the archive is open, the key is in the memory of the server: whoever controls it while it is running can read everything.
- The files that were on the disk before turning it on can be recovered with special tools until their space is used again. If the disk has been in the hands of others, or for the most sensitive data, use an encrypted disk too.
- An encrypted file that was changed is recognised, and the app does not open it.
- Do not go back to a version of the app before 0.54.0 with an encrypted archive: it would not see any customer. Remove the encryption first.

Technically: AES-256-GCM with a random key, closed by the password with scrypt and by the recovery key (about 198 bits) with HKDF. The closed keys are in `encryption.json`, in the volume of the data and in the copies: **without that file the archive does not open**.
