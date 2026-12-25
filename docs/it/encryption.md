# Cifratura dell'archivio

[English](../en/encryption.md)

Di base i file dei clienti stanno in chiaro nel volume dei dati. Se vuoi, l'app li cifra con una password: chi copia il volume, il disco o una copia dell'archivio non legge niente.

> [!WARNING]
> **Se perdi la password e la chiave di recupero, i dati sono persi.** Nessuno li può recuperare, nemmeno chi ha scritto l'app.

## Attivarla

Dal menu del cliente, *Cifratura dell'archivio…*, o dalla pagina iniziale, *Cifratura…*. Sul [server per il team](server.md) la vedono solo gli amministratori.

1. Se ci sono già dei clienti, **scarica una copia** dell'archivio. Questa è ancora in chiaro: eliminala quando la cifratura è finita.
2. Scegli una password di almeno 12 caratteri, diversa da quella con cui entri nell'app.
3. L'app mostra **una volta sola** la chiave di recupero, che apre l'archivio al posto della password. Conservala lontano dal computer, per esempio in un gestore di password o stampata.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/encryption-dark.png">
    <img src="../img/screenshot/it/encryption-light.png" width="720" alt="La finestra per attivare la cifratura: l'avviso, la copia da scaricare prima e la password da scegliere">
  </picture>
</p>

L'archivio si cifra sul posto, un file alla volta, e intanto si può usare. Se il server si ferma, riprende da dove era quando apri di nuovo l'archivio.

## Dopo ogni avvio

Quando il container riparte, per esempio per un aggiornamento, l'archivio è **chiuso**: l'app chiede la password, o la chiave di recupero, e fino ad allora non mostra nemmeno i nomi dei clienti. Sul server per il team la scrive un amministratore; per gli altri la pagina prosegue da sola appena l'archivio è aperto. Dopo 5 password sbagliate bisogna aspettare 15 minuti.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/encryption-closed-dark.png">
    <img src="../img/screenshot/it/encryption-closed-light.png" width="720" alt="L'archivio chiuso dopo un avvio, con il campo per la password o la chiave di recupero">
  </picture>
</p>

### Aprirlo da solo, sul server

Se il server deve ripartire senza nessuno davanti, può leggere la password da un file. **Così è meno protetto**: chi copia tutto il disco del server ha anche la password. Tieni il file fuori dal volume dei dati e fuori dalle copie.

1. Scrivi la password, da sola, in `certs/archive.password`, leggibile dall'utente 1000 del container.
2. Nel file `.env` aggiungi `NCV_ARCHIVE_PASSWORD_FILE=/certs/archive.password`.
3. Riavvia con `docker compose -f compose.server.yaml up -d`.

Se cambi la password dall'app, cambiala anche nel file: con quella vecchia il server parte lo stesso, ma l'archivio resta chiuso.

## Le copie dell'archivio

- Le copie sono **cifrate** come l'archivio, sia dall'app sia dalla riga di comando. Quella da riga di comando si fa anche con l'archivio chiuso, senza password: lo [script per ogni notte](server.md#copia-e-ripristino-dellarchivio) non cambia.
- Una copia si apre con la password, o con la chiave di recupero, **di quando è stata fatta**. Se poi cambi la password, conserva anche quella vecchia finché tieni quelle copie. Nello stesso archivio il ripristino dall'app non chiede niente.
- I clienti ripristinati prendono lo stato dell'archivio dove arrivano: cifrati se è cifrato, in chiaro se non lo è.
- *Esporta in un file zip*, di un solo cliente, resta **in chiaro**, perché serve a passarlo a un altro.

Per il ripristino da riga di comando la password è la prima riga di ciò che si invia:

```bash
read -rs -p "Password: " p
{ printf '%s\n' "$p"; cat ncv-2026-12-24.tar.gz; } | docker compose -f compose.server.yaml exec -T app node server/archive-cli.js restore --password
```

Su un server nuovo i clienti tornano in chiaro: poi attiva di nuovo la cifratura dall'app.

## Cambiare o togliere

Nella stessa finestra:

- **Cambia password**: è immediato, perché i file non si riscrivono. Se l'hai dimenticata, vale la chiave di recupero.
- **Nuova chiave di recupero**, se quella di prima è finita in mani sbagliate o non la trovi più.
- **Togli la cifratura**: i file tornano com'erano, byte per byte.

## Che cosa protegge, e che cosa no

| | |
|---|---|
| Cifrati | file dei clienti, nomi, percorsi, mappe, rack, conversioni, apparati da leggere, cronologia |
| In chiaro | numero dei clienti e dei file, le loro dimensioni e date; sul server per il team, gli utenti, con le password solo come hash |

- Protegge ciò che sta **sul disco e nelle copie**. Con l'archivio aperto la chiave è nella memoria del server: chi lo controlla mentre è in funzione può leggere tutto.
- I file che stavano sul disco in chiaro, prima di attivarla, possono essere recuperati con strumenti appositi finché lo spazio non viene riusato. Se il disco è stato in mani altrui, o per i dati più delicati, usa anche un disco cifrato.
- Un file cifrato modificato si riconosce, e l'app non lo apre.
- Non tornare a una versione dell'app prima della 0.54.0 con l'archivio cifrato: non vedrebbe nessun cliente. Prima togli la cifratura.

Tecnicamente: AES-256-GCM con una chiave casuale, chiusa dalla password con scrypt e dalla chiave di recupero (circa 198 bit) con HKDF. Le chiavi chiuse stanno in `encryption.json`, nel volume dei dati e nelle copie: **senza quel file l'archivio non si apre**.
