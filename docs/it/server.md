# Server per il team

[English](../en/server.md)

La stessa app può girare su un server della rete aziendale: i colleghi la aprono dal browser, ognuno con il suo utente, e lavorano sullo stesso archivio di clienti. Sul PC non cambia niente: chi usa `docker compose up -d` continua senza utenti, come in [Installazione](installation.md).

> [!IMPORTANT]
> Le config dei clienti sono dati delicati. Tieni il server nella rete aziendale o dietro la VPN, **mai aperto a Internet**.

## Cosa serve

- Un server Linux con Docker Engine, o un PC sempre acceso con Docker Desktop.
- Un nome nel DNS interno, qui `ncv.example.org`. L'app risponde solo a quel nome, non all'indirizzo IP.
- Un certificato HTTPS per quel nome, per esempio della CA aziendale, oppure un reverse proxy che fa già HTTPS.
- L'ora del server giusta (NTP): i codici del telefono dipendono dall'ora.

## Avvio

1. Scarica il codice sul server: `git clone https://github.com/TehMaat/Network-Config-Viewer.git`.
2. Nella cartella del codice crea un file `.env` con il nome del server:

   ```ini
   NCV_SERVER_NAME=ncv.example.org
   ```

3. Metti il certificato, con gli eventuali intermedi, in `certs/cert.pem` e la chiave in `certs/key.pem`. Il container gira con l'utente 1000, che deve poterli leggere:

   ```bash
   sudo chown 1000 certs/key.pem && sudo chmod 400 certs/key.pem
   ```

4. Avvia l'app:

   ```bash
   docker compose -f compose.server.yaml up -d --build
   ```

5. Crea il primo amministratore, con il suo nome al posto di `mario`. Il comando mostra una password provvisoria, una volta sola:

   ```bash
   docker compose -f compose.server.yaml exec app node server/users-cli.js add mario
   ```

6. Apri `https://ncv.example.org` ed entra. Gli altri utenti si aggiungono dall'app.

| Per… | Comando |
|---|---|
| aggiornare | `git pull`, poi `docker compose -f compose.server.yaml up -d --build` (clienti e utenti restano) |
| cambiare il certificato | sostituisci i due file, poi `docker compose -f compose.server.yaml restart` |
| fermare | `docker compose -f compose.server.yaml down`, **mai con `-v`**, che cancella clienti e utenti |
| dare un nuovo accesso a un amministratore rimasto fuori | `docker compose -f compose.server.yaml exec app node server/users-cli.js reset mario` |
| vedere gli utenti | `docker compose -f compose.server.yaml exec app node server/users-cli.js list` |

Altre impostazioni del file `.env`:

| Variabile | Cosa fa |
|---|---|
| `NCV_LISTEN` | Porta, o indirizzo e porta, su cui il server ascolta. Di base `443`, su tutti gli indirizzi |
| `NCV_CERTS` | Cartella del certificato. Di base `./certs` |
| `NCV_CREDENTIALS_KEY` | File con la chiave per salvare cifrate le password degli apparati: vedi [Leggere dagli apparati](devices.md#salvarle-cifrate). Di base manca, e non si salva nessuna password |
| `NCV_ARCHIVE_PASSWORD_FILE` | File con la password dell'archivio cifrato, per aprirlo da solo all'avvio: vedi [Cifratura dell'archivio](encryption.md#aprirlo-da-solo-sul-server). Di base manca, e la password si scrive nell'app |

### Dietro un reverse proxy

Se HTTPS lo fa già un reverse proxy (nginx, Caddy, Traefik) sullo stesso server, l'app può ascoltare in HTTP solo in locale. Nel file `.env`:

```ini
NCV_SERVER_NAME=ncv.example.org
NCV_PROXY=1
NCV_TLS_CERT=
NCV_TLS_KEY=
NCV_LISTEN=127.0.0.1:8080
```

Il proxy deve passare il nome originale (`Host`), `X-Forwarded-Proto: https` e l'indirizzo di chi si collega in `X-Forwarded-For`, e accettare file grandi. Con nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    client_max_body_size 1g;
}
```

## Il primo accesso

Chi entra la prima volta usa la password provvisoria, che dura 7 giorni, poi:

1. sceglie una password sua, di almeno 12 caratteri;
2. inquadra il codice QR con un'app di autenticazione sul telefono e scrive le 6 cifre. Da lì in poi servono a ogni accesso.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/team-access-dark.png">
    <img src="../img/screenshot/it/team-access-light.png" width="720" alt="Il primo accesso: il codice QR da inquadrare con l'app di autenticazione e la casella per le sei cifre">
  </picture>
</p>

La sessione si chiude dopo 2 ore senza usare l'app, e comunque dopo 12 ore o al riavvio del server. Se scade mentre lavori, l'app chiede di nuovo l'accesso sopra la pagina: niente di quello che stavi facendo si perde.

## Utenti e ruoli

Gli amministratori gestiscono gli utenti dal menu con il loro nome, in alto a destra.

| | Sola lettura | Modifica | Amministratore |
|---|---|---|---|
| Vedere i clienti, cercare, provare flussi, esportare | sì | sì | sì |
| Creare clienti, caricare ed eliminare file, [leggere gli apparati](devices.md), cambiare mappa, rack e migrazioni, rilevare le prese dal telefono | no | sì | sì |
| Eliminare clienti, scegliere chi li vede, gestire gli utenti, copiare, ripristinare e [cifrare](encryption.md) l'archivio | no | no | sì |

- **Sola lettura**: chi guarda può comunque spostare apparati sulla mappa o provare una conversione, ma i cambi restano nella sua pagina e non si salvano. L'app lo dice.
- **Nuovo accesso**: se qualcuno dimentica la password o perde il telefono, un amministratore gli dà una nuova password provvisoria, e il telefono si collega di nuovo.
- **Disattiva** ed **Elimina** chiudono subito anche le sessioni aperte. Almeno un amministratore resta sempre.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/team-users-dark.png">
    <img src="../img/screenshot/it/team-users-light.png" width="720" alt="L'elenco degli utenti con il ruolo, l'ultimo accesso e i pulsanti per dare un nuovo accesso, disattivare ed eliminare">
  </picture>
</p>

## Chi vede un cliente

Di base ogni cliente è visibile a tutti gli utenti. Dal menu del cliente, *Chi lo vede…*, un amministratore lo riserva ad alcune persone: per le altre è come se non esistesse. Gli amministratori vedono sempre tutto.

## Più persone sullo stesso cliente

Niente si sovrascrive in silenzio. Se due persone cambiano insieme la mappa, i rack o una conversione:

- **cose diverse** si uniscono da sole, e un avviso dice chi ha cambiato cosa;
- **la stessa cosa**, per esempio lo stesso nodo o lo stesso posto nel rack: chi salva per secondo vede l'elenco e sceglie se tenere le sue modifiche o prendere quelle dell'altro. Il resto rimane di tutti e due.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/team-conflict-dark.png">
    <img src="../img/screenshot/it/team-conflict-light.png" width="720" alt="La scelta quando due persone hanno cambiato lo stesso nodo della mappa: tieni le mie o prendi le sue">
  </picture>
</p>

Con un cliente aperto, la pagina controlla ogni 15 secondi: le modifiche degli altri compaiono da sole, i file caricati o eliminati da altri sono segnalati con un pulsante *Aggiorna*, e sotto il nome del cliente si legge chi altro lo ha aperto.

### Cronologia

Dal menu del cliente, *Cronologia…*: chi ha fatto cosa e quando, per file, mappa, rack, conversioni e nome del cliente. Le modifiche ravvicinate della stessa persona compaiono una volta sola. La cronologia dice che cosa è cambiato, non conserva le versioni di prima; resta sul server e non entra nello zip del cliente.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/team-history-dark.png">
    <img src="../img/screenshot/it/team-history-light.png" width="720" alt="La cronologia di un cliente: data, persona e modifica fatta">
  </picture>
</p>

## Copia e ripristino dell'archivio

La copia è un solo file `.tar.gz` con tutti i clienti: file originali, mappe, rack, conversioni, elenco degli apparati e cronologia. **Contiene le config dei clienti**: conservala cifrata, su un'altra macchina. Se hai attivato la [cifratura dell'archivio](encryption.md), la copia è già cifrata.

| | Dall'app (amministratori) | Dalla riga di comando |
|---|---|---|
| Dove | menu del cliente o pagina iniziale, *Copia dell'archivio…* | `archive-cli.js` nel container |
| Clienti | sì | sì |
| Utenti, con password (hash) e chiavi dei codici | no | sì |

Per una copia ogni notte, salva questo script sul server, per esempio in `/usr/local/bin/ncv-backup`, con la cartella del codice e quella delle copie giuste:

```bash
#!/bin/bash
set -euo pipefail
umask 077
cd /opt/Network-Config-Viewer
copia="/srv/backup/ncv-$(date +%F).tar.gz"
docker compose -f compose.server.yaml exec -T app node server/archive-cli.js backup > "$copia.tmp"
mv "$copia.tmp" "$copia"
# Le copie più vecchie di 30 giorni si cancellano.
find /srv/backup -name 'ncv-*.tar.gz' -mtime +30 -delete
```

Poi rendilo eseguibile e chiamalo con cron, per esempio alle 2:17 (`17 2 * * * /usr/local/bin/ncv-backup`).

Il ripristino riporta **solo i clienti che mancano**: quelli ancora nell'archivio non cambiano. Per tornare alla versione della copia, prima elimina il cliente. Ogni file è controllato con il suo sha256, e un cliente rovinato nella copia non viene ripristinato.

- **Dall'app**: *Copia dell'archivio…*, *Ripristina da una copia…*.
- **Su un server nuovo**, dopo l'avvio e prima di creare utenti, così tornano anche quelli:

  ```bash
  docker compose -f compose.server.yaml exec -T app node server/archive-cli.js restore < ncv-2026-12-24.tar.gz
  ```

Dietro un reverse proxy, il ripristino dall'app deve stare nel limite del proxy (`client_max_body_size` in nginx); per una copia più grande usa la riga di comando.

## Portare sul server i clienti del PC

Dall'app sul PC scarica la copia dell'archivio (*Copia dell'archivio…*) e ripristinala nell'app sul server. Per un cliente solo: menu del cliente, *Esporta in un file zip*, poi importalo sul server.
