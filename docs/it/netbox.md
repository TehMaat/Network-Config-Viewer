# Leggere da NetBox

[English](../en/netbox.md)

Se i rack del cliente sono già in **NetBox**, l'app li legge da lì con la sua API: rack, apparati, patch panel e prese, con la porta dello switch all'altro capo di ogni cavo. Funziona sul PC e sul [server per il team](server.md), con un cliente aperto e un utente che lo può modificare.

> [!IMPORTANT]
> L'app fa solo richieste `GET`, da un elenco fisso scritto nel codice: in NetBox non scrive niente. Anche nell'app non cambia niente finché non confermi.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/netbox-dark.png">
    <img src="../img/screenshot/it/netbox-light.png" width="720" alt="L'importazione da NetBox: il sito dell'app per ogni sito di NetBox, ciò che non entra nei rack, i rack e gli apparati nuovi con le loro unità, e le prese con la porta all'altro capo del cavo">
  </picture>
</p>

## Cosa serve

- **NetBox 3.7 o successivo**, raggiungibile in HTTPS dal computer dove gira l'app.
- Un **token** in sola lettura: si crea in NetBox dal proprio profilo, in *API Tokens*, senza *Write enabled*. Vanno bene quelli di prima e quelli nuovi, che iniziano con `nbt_`.
- Il suo utente deve poter vedere siti, rack, dispositivi, tipi di dispositivo, front port e rear port. Senza le porte si importano i rack, ma non le prese.

NetBox deve rispondere alla radice del suo indirizzo, non in una sottocartella come `https://example.org/netbox/`.

## Come si fa

1. Apri il cliente, vai in *Rack* e scegli *Importa › Rack e prese da NetBox*.
2. Scrivi l'indirizzo e il token. Se NetBox ha i rack di **altri clienti**, scrivi il **tenant** di questo: gli altri non entrano nell'app. Puoi leggere anche un sito solo.
3. Premi *Leggi*. Se il certificato di NetBox non è tra quelli che un browser accetta, l'app ne mostra l'**impronta**: confrontala con quella vera e conferma. Il token parte solo dopo.
4. Per ogni sito di NetBox scegli il sito dell'app, o *Non importare*. L'app propone quello con lo stesso nome, o quello dove sono gli apparati di quei rack.
5. Controlla cosa cambia e conferma.

Puoi rileggere quando vuoi: se in NetBox non è cambiato niente, l'app non propone niente.

## Cosa si importa

| In NetBox | Nell'app |
|---|---|
| Rack | Un rack con lo stesso nome nel sito scelto, con le sue unità. Se NetBox le numera dall'alto, l'app mette lo stesso ogni cosa al suo posto |
| Dispositivo con lo stesso nome di un apparato del cliente | L'apparato, con il suo frontale. Ogni membro di uno stack va nella sua unità |
| Dispositivo con front port | Un patch panel da 24 o 48 prese |
| Passacavi, mensole, PDU, UPS, pannelli ciechi | L'elemento dell'app, riconosciuto dal ruolo o dal nome |
| Gli altri dispositivi | Un apparato con il suo nome. Con un interruttore si lasciano fuori |
| Front port | La presa, con il suo numero, l'etichetta e la descrizione |
| Cavo di una front port | La porta collegata alla presa |

- **Quello che c'è già resta**: l'app non toglie mai niente dai rack. Se una cosa è in un altro posto, o una presa ha un'altra porta, vince NetBox; con l'interruttore *Cambia anche ciò che c'è già* spento si aggiunge solo ciò che manca.
- Una presa senza cavo **non si segna libera**: in NetBox il cavo può mancare e basta.
- Un dispositivo montato sul retro entra solo se la sua unità è libera davanti: i rack dell'app hanno un lato solo.
- Un pannello con più di 48 prese entra con le prime 48.

Ciò che non entra è in un elenco, con il motivo: un dispositivo senza unità, un posto già occupato, una porta che lo switch non ha.

## Dati e token

- L'indirizzo, il tenant e il sito restano nel cliente per la volta dopo. Il token si scrive ogni volta, o si salva cifrato come le [password degli apparati](devices.md#salvarle-cifrate): vale solo per quell'indirizzo, quel tenant e quel sito, quindi se li cambi va scritto di nuovo.
- Le risposte di NetBox non diventano un file del cliente: restano in memoria per qualche minuto, e solo ciò che confermi entra nei rack.

## Se non funziona

| Messaggio | Cosa controllare |
|---|---|
| Utente, password o token rifiutati | Che il token non sia scaduto, e che accetti l'indirizzo di chi legge (*Allowed IPs*) |
| Risponde, ma non come l'API di questo sistema | Indirizzo e porta, e che NetBox non sia in una sottocartella |
| È entrata, ma non può leggere niente | Che l'utente del token possa vedere siti, rack e dispositivi |
| Il token non può vedere tutto | Mancano i permessi sulle chiamate indicate: di solito front port e rear port |
| Questo tenant non ha rack, o non c'è un sito con questo nome | Sotto il messaggio ci sono i nomi che l'app ha trovato |

> [!NOTE]
> Le chiamate vengono dal codice di NetBox (3.7, 4.0, 4.4 e 4.7), e l'app è provata con un server che risponde allo stesso modo, non ancora con un NetBox vero. Se qualcosa non torna, apri una issue con il messaggio, senza dati del cliente.
