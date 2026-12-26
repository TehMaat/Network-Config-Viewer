# Installazione

[English](../en/installation.md)

Network Config Viewer gira in un container sul tuo PC. Per usarlo in più persone da un server della rete aziendale, con utenti e HTTPS, vedi [Server per il team](server.md).

## Avvio

Serve Docker:
- su Windows e macOS, Docker Desktop;
- su Linux, Docker Engine.

Docker Desktop è gratuito per uso personale e per le aziende con meno di 250 dipendenti e meno di 10 milioni di fatturato. In alternativa vanno bene Podman Desktop o Rancher Desktop, gratuiti.

1. Scarica il codice: `git clone https://github.com/TehMaat/Network-Config-Viewer.git`, oppure *Code → Download ZIP* su GitHub.
2. Nella cartella del codice lancia `docker compose up -d`.
3. Apri http://localhost:8080.

La prima volta Docker scarica il necessario e costruisce l'immagine: serve internet e ci vuole qualche minuto. Dopo, l'app funziona anche senza rete.

| Per… | Comando |
|---|---|
| aggiornare | `git pull`, poi `docker compose up -d --build` (l'archivio dei clienti resta) |
| fermare | `docker compose down` |
| usare un'altra porta | `NCV_PORT=9090 docker compose up -d` (in PowerShell: `$env:NCV_PORT=9090; docker compose up -d`) |

## L'archivio dei clienti

- I clienti stanno nel volume Docker `ncv-data`, sul PC: restano quando fermi, riavvii o aggiorni l'app.
- **Non usare mai `docker compose down -v`**: `-v` cancella il volume e con lui tutti i clienti. Lo stesso succede ripristinando Docker Desktop ai valori di fabbrica o cancellandone i dati.
- Su Windows e macOS il volume sta dentro Docker e non si apre come una cartella normale. Per avere i file a portata di mano, esporta il cliente dall'app: menu del cliente, *Esporta in un file zip*.
- **Copia di sicurezza**: *Copia dell'archivio…*, nella pagina iniziale o nel menu del cliente, scarica un solo file con tutti i clienti e, quando serve, riporta quelli che mancano. Contiene le config: conservalo cifrato.
- **Cifratura**: di base i file stanno in chiaro nel volume. Puoi [cifrare l'archivio](encryption.md) con una password, da scrivere dopo ogni avvio.
