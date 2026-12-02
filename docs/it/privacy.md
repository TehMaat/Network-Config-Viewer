# Riservatezza

[English](../en/privacy.md)

Le config dei clienti sono dati delicati: l'app è fatta perché non lascino mai il tuo PC.

- I file vengono letti ed elaborati nel browser. Quando li salvi in un cliente vanno al container, sul tuo PC, che li conserva nel suo volume così come sono: non arrivano a nessun altro server.
- L'app risponde solo al tuo PC (`127.0.0.1`): gli altri computer della rete non la raggiungono.
- Il server dell'archivio accetta solo richieste indirizzate a `localhost`, `127.0.0.1` o `[::1]` e modifiche che arrivano dall'app: una pagina di un altro sito aperta nel browser non può leggere né cambiare l'archivio. Gira senza privilegi di amministratore, con il filesystem in sola lettura tranne il volume dei dati, e sceglie lui i nomi dei file sul disco.
- Il browser riceve una regola di sicurezza (Content Security Policy) che blocca qualsiasi collegamento ad altri siti. I test automatici lo verificano.
- Nessuna telemetria, nessun font o script scaricato da fuori.
- Nella repo, nei test, nella documentazione e negli screenshot ci sono solo dati inventati: vedi [`samples/`](../../samples/README.md).
