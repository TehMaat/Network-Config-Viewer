# Riservatezza

[English](../en/privacy.md)

Le config dei clienti sono dati delicati: l'app è fatta perché non lascino mai il tuo PC o, se la usi in più persone, il server della tua azienda.

- I file vengono letti ed elaborati nel browser. Quando li salvi in un cliente vanno al container, sul tuo PC, che li conserva nel suo volume così come sono: non arrivano a nessun altro server.
- L'app risponde solo al tuo PC (`127.0.0.1`): gli altri computer della rete non la raggiungono.
- Il server dell'archivio accetta solo richieste indirizzate a `localhost`, `127.0.0.1` o `[::1]` e modifiche che arrivano dall'app: una pagina di un altro sito aperta nel browser non può leggere né cambiare l'archivio. Gira senza privilegi di amministratore, con il filesystem in sola lettura tranne il volume dei dati, e sceglie lui i nomi dei file sul disco.
- Il browser riceve una regola di sicurezza (Content Security Policy) che blocca qualsiasi collegamento ad altri siti. I test automatici lo verificano.
- Con la [lettura dagli apparati](devices.md) e [da NetBox](netbox.md) il container si collega solo in SSH o in HTTPS, solo agli indirizzi che scrivi tu (o ad `api.ui.com`, agli indirizzi `…-omada-northbound.tplinkcloud.com` a quelli di `meraki.com`, o a `sso.common.cloud.hpe.com` e all'indirizzo `….api.central.arubanetworks.com` della tua regione, se scegli di leggere UniFi, Omada, Meraki o Aruba Central dal cloud), e solo quando lo chiedi. Password e token vanno all'apparato dopo la conferma della sua impronta, o al cloud dopo il controllo del suo certificato; non finiscono in log, esportazioni e copie, e si salvano, cifrate, solo se lo decidi tu.
- Password, chiavi e community delle config sono coperte a schermo finché non chiedi di vederle. Il file conservato resta com'è, segreti compresi.
- Se lo scegli, l'archivio e le sue copie sono [cifrati con una password](encryption.md): chi copia il disco o una copia non legge niente.
- Nessuna telemetria, nessun font o script scaricato da fuori.
- Nella repo, nei test, nella documentazione e negli screenshot ci sono solo dati inventati: vedi [`samples/`](../../samples/README.md).

## Sul server per il team

Con il [server per il team](server.md) i file stanno nel volume del server invece che sul PC, e valgono queste protezioni in più:

- si entra solo in HTTPS, con password e codice del telefono; senza accesso il server non dà nessun dato dei clienti;
- il server risponde solo al nome configurato, e dopo troppi tentativi sbagliati blocca gli accessi per 15 minuti;
- ogni richiesta passa dal controllo del ruolo e di chi può vedere quel cliente, sul server e non solo nell'interfaccia;
- le password si conservano solo come hash (scrypt); le sessioni stanno in memoria e si chiudono al riavvio;
- di base i file dei clienti non sono cifrati sul disco: chi amministra il server, o ne ha una copia, li può leggere. Attiva la [cifratura dell'archivio](encryption.md), che però non copre gli utenti e le chiavi dei codici del telefono, o usa un disco cifrato. Proteggi le copie dell'archivio, che contengono tutte le config;
- la cronologia dei clienti conserva i nomi degli utenti e le loro azioni; resta sul server e non entra nello zip esportato;
- va tenuto nella rete aziendale o dietro la VPN, mai aperto a Internet.
