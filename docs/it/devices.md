# Leggere dagli apparati

[English](../en/devices.md)

Invece di raccogliere config e `show` a mano, l'app può collegarsi agli apparati via SSH, o con la loro API per FortiGate, FortiManager, UniFi, TP-Link Omada, Cisco Meraki e Aruba Central, leggerli e salvare il risultato nel cliente. Funziona sul PC e sul [server per il team](server.md): il collegamento parte dal container, quindi quel computer deve arrivare agli apparati, per esempio con la VPN del cliente accesa.

> [!IMPORTANT]
> L'app usa **solo comandi e chiamate di lettura**, da un elenco fisso scritto nel codice: non cambia niente sugli apparati e nessuno può farle eseguire altro. Le altre righe che scrive servono solo a entrare (`enable`, la voce 8 del menu di pfSense e OPNsense, `cli` o `clish` dalla shell), a non dividere la risposta in pagine, solo per quella sessione (`terminal length 0`, `no page` e simili), a girare tra le VDOM di un FortiGate (`config global`, `end`) e a uscire (`exit`). Con l'API valgono le stesse regole: quali chiamate fa a [FortiGate e FortiManager](#fortigate-e-fortimanager-con-lapi), a [UniFi](#unifi-con-lapi), a [Omada](#omada-con-lapi) e a [Meraki](#meraki-con-lapi).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/devices-dark.png">
    <img src="../img/screenshot/it/devices-light.png" width="720" alt="L'elenco degli apparati da leggere: un core già letto, uno switch con l'impronta da confermare, un firewall con la password salvata, un FortiManager con il token salvato, un controller Omada, una console UniFi, la Dashboard di Meraki e Aruba Central, letti dal cloud">
  </picture>
</p>

## Quali apparati

| Sistema | Cosa legge |
|---|---|
| Cisco IOS e IOS XE | `show running-config`, `version`, `inventory`, `interfaces status`, `vlan brief`, `etherchannel summary`, `cdp neighbors detail`, `lldp neighbors detail`, `mac address-table`, `ip arp`, `power inline`, `ip access-lists` |
| Cisco Nexus (NX-OS) | `show running-config`, `version`, `inventory`, `vpc`, `interface status`, `vlan brief`, `port-channel summary`, `cdp neighbors detail`, `lldp neighbors detail`, `mac address-table`, `ip arp vrf all` |
| Cisco Small Business | `show running-config`, `version`, `inventory`, `interfaces status`, `vlan`, `lldp neighbors`, `mac address-table`, `power inline` |
| Cisco ASA | `show running-config`, `version`, `interface ip brief`, `route`, `crypto ipsec sa`, `arp` |
| FortiGate | `show`, `get system status`, `system interface physical`, `vpn ipsec tunnel summary`, `router info routing-table all`, `router info bgp summary`, `diagnose vpn ike gateway list`, `sys sdwan health-check`, `sys sdwan service4`, e lo stato dei FortiSwitch gestiti (`switch-controller`) |
| FortiSwitch | `show`, `get system status`, `switch lldp neighbors-detail`, `switch poe inline-status`, `diagnose switch physical-ports summary`, `switch mac-address list` |
| Aruba CX | `show running-config`, `version`, `system`, `vsf`, `vsx brief`, `vsx status`, `interface brief`, `lacp interfaces`, `mac-address-table`, `arp all-vrfs`, `power-over-ethernet brief`, `lldp neighbor-info` |
| ArubaOS-Switch | `show running-config`, `version`, `system`, `vsf`, `stacking`, `interfaces brief`, `trunks`, `lacp`, `vlans`, `mac-address`, `arp`, `lldp info remote-device`, `power-over-ethernet brief`, `ip route` |
| Aruba Instant | `show running-config`, `version`, `aps`, `clients`, `clients wired`, `port status`, `arp`, `ip route` |
| HPE Comware | `display current-configuration`, `version`, `device manuinfo`, `irf`, `interface brief`, `link-aggregation verbose`, `vlan brief`, `mac-address`, `arp`, `lldp neighbor-information`, `poe interface`, `ip routing-table`, `bgp peer` |
| Juniper (Junos) | `show configuration \| display set`, `version`, `chassis hardware`, `interfaces terse`, `route`, `security ipsec security-associations detail`, `bgp summary`, `lldp neighbors`, `arp no-resolve` |
| Check Point (Gaia) | `show configuration`: solo il gateway. Le regole stanno sul management: si caricano a parte |
| pfSense, OPNsense | `cat /conf/config.xml`, `/etc/version` o `opnsense-version`, `ifconfig`, `netstat -rn -f inet`, `swanctl --list-sas`, `arp -an` |
| Ubiquiti EdgeRouter | `show configuration commands`, `version`, `interfaces`, `ip route`, `vpn ipsec sa`, `arp` |
| Ubiquiti EdgeSwitch | `show running-config`, `version`, `sysinfo`, `interfaces status all`, `vlan`, `mac-addr-table`, `arp`, `lldp remote-device all`, `port-channel all`, `poe status all`, `ip route` |
| Gateway UniFi (SSH) | `cat …/ubios-udapi-server.state`: solo lo stato, con le rotte che il gateway usa davvero. La configurazione arriva [con l'API](#unifi-con-lapi) o con il backup `.unf`, da caricare a parte |
| TP-Link JetStream | `show running-config`, `system-info`, `interface status`, `vlan`, `etherchannel summary`, `mac address-table`, `arp`, `lldp neighbor-information interface`, `power inline information interface`, `ip route` |

Sophos Firewall non si legge così, perché da terminale non dà la sua configurazione: serve l'esportazione. Un comando che l'apparato non ha, o che l'utente non può usare, viene saltato e segnalato; senza la configurazione, invece, non si salva niente.

Su un **FortiGate con più VDOM** la config arriva intera e lo stato si chiede a ogni VDOM, con `sudo <vdom> …`. Serve un amministratore che le veda tutte: uno di una sola VDOM legge solo la sua.

## FortiGate e FortiManager con l'API

Un FortiGate si legge via SSH **oppure** con l'API: scegli *FortiGate* o *FortiGate (API)*. Conviene partire da SSH, con un utente di sola lettura; l'API serve quando SSH è chiuso, e aggiunge i contatori di utilizzo delle policy. Il FortiManager si legge solo con l'API.

| Sistema | Cosa chiede |
|---|---|
| FortiGate (API) | Il backup della configurazione (`monitor/system/config/backup`) e, con `GET /api/v2/monitor/…`: `system/status`, `system/interface`, `network/lldp/neighbors`; per ogni VDOM `firewall/policy` (i contatori), `router/ipv4`, `router/bgp/neighbors`, `vpn/ipsec`, `virtual-wan/health-check`, `network/arp` e i FortiSwitch gestiti (`switch-controller`). Se il backup è rifiutato, i nomi delle VDOM (`cmdb/system/vdom`) |
| FortiManager | Con `get`: stato, ADOM, apparati gestiti, pacchetti di policy con regole, NAT centrale e local-in, oggetti, interfacce normalizzate, template CLI, di sistema e SD-WAN. Poi l'ultima revisione della configurazione di ogni FortiGate gestito |

Sono tutte letture. Non sono `GET` o `get` solo il login e il logout del FortiManager, la richiesta di una revisione che ha già (`checkout/revision`) e il backup da FortiOS 7.6, che Fortinet ha reso una `POST`. L'app non blocca mai un ADOM e non installa niente.

**FortiGate: il token.** Crea un amministratore *REST API* con un profilo di sola lettura e, tra gli host fidati, l'indirizzo di chi legge. Scrivi il token nella scheda dell'apparato: resta nella pagina finché il cliente è aperto. Per scaricare la configurazione alcune versioni chiedono di più della sola lettura: dalla 7.6.5 serve il profilo `super_admin`. Se il token non basta, l'app legge **solo lo stato** e lo dice: la config si prende via SSH o si carica a mano, e i due file si uniscono da soli.

**FortiManager: l'utente.** Serve un amministratore con accesso **JSON API** in lettura (*JSON API Access: Read*), con la password o con un token. Se usi gli ADOM scrivi quale leggere: ogni ADOM è una voce dell'elenco. Se non ti servono le config dei FortiGate gestiti, togli la spunta. Quelle che arrivano sono l'ultima revisione che ha il FortiManager: se qualcuno ha cambiato un apparato a mano, possono essere più vecchie.

**Certificato.** Al posto della chiave SSH si conferma l'impronta SHA-256 del certificato HTTPS, la stessa che mostra il browser. Se l'apparato cambia certificato, va confermata di nuovo.

La lettura di un FortiManager è un file per l'ADOM (`<nome>_<data>_<ora>.txt`), con le risposte come sono arrivate, e un `.conf` per ogni FortiGate. Cosa si vede è in [Usare l'app](usage.md).

## UniFi con l'API

La Network application ha la configurazione di tutto: gateway, switch, access point e reti Wi-Fi. L'app la legge con gli stessi dati del backup `.unf`, e in più prende lo **stato di adesso**. Ci sono due modi:

| Sistema | Quando |
|---|---|
| UniFi (API del controller) | Il controller si raggiunge in rete o con la VPN: un Cloud Gateway, una Dream Machine, una Cloud Key, o l'applicazione installata su un server (di solito porta 8443; per una console 443) |
| UniFi (dal cloud) | Il controller non si raggiunge, ma la console è collegata a `unifi.ui.com`. Serve UniFi OS 5.0.3 o successivo |

Legge, sito per sito: gli apparati adottati, le reti, i profili delle porte, gli SSID, i server RADIUS, le rotte statiche, i gruppi, le regole o le policy tra zone, i port forward e i client collegati. Sono tutte `GET`: `stat/sysinfo`, `stat/device`, `stat/sta`, `rest/networkconf`, `portconf`, `wlanconf`, `radiusprofile`, `routing`, `firewallgroup`, `firewallrule`, `portforward`, `firewall/zone` e `firewall-policies`. Oltre a queste ci sono solo il login e il logout, l'elenco dei siti e, dal cloud, quello delle console.

**Dal controller: l'utente.** Crea un amministratore **locale** (*Restrict to local access only*) con il ruolo di sola visualizzazione sulla Network application, e scrivi il suo utente e la sua password. Un account `ui.com`, o uno con il secondo fattore, non va bene: l'app non può chiedere il codice. Al posto dell'utente puoi scrivere una **chiave API** del controller nella scheda dell'apparato; ma non tutte le versioni la accettano per queste chiamate, e una chiave può scrivere quanto chi l'ha creata.

**Dal cloud: la chiave.** Si crea su `unifi.ui.com`, nella pagina *API*, con l'account che vede la console. L'indirizzo è sempre `api.ui.com`, quindi non si scrive e non c'è un'impronta da confermare: il certificato si controlla come fa il browser. Il container deve poter uscire verso `api.ui.com` in HTTPS. Se la chiave vede più console, scrivi quale leggere; se ti sbagli, l'app dice quali ci sono.

**Siti.** Senza un sito l'app li legge tutti: il primo è quello principale e gli altri diventano contesti, come le VDOM di un FortiGate. Se il controller ospita anche **altri clienti**, scrivi il sito di questo: gli altri non vengono letti.

Il risultato è un file solo, con le risposte come sono arrivate. Nell'app lo vedi in ordine, nella forma del backup. Come il backup, **contiene i segreti** della rete, per esempio le password del Wi-Fi, a meno che il controller non li nasconda a chi legge. I tunnel aperti e le rotte in uso non ci sono: per quelle c'è la lettura via SSH del gateway, che si unisce a questa.

## Omada con l'API

Il controller di TP-Link Omada ha la configurazione di gateway, switch e access point. L'app la legge con la sua **Open API**, quella ufficiale, insieme allo **stato di adesso**. Ci sono due modi:

| Sistema | Quando |
|---|---|
| TP-Link Omada (API del controller) | Il controller si raggiunge in rete o con la VPN: il software su un server o un controller hardware (OC200, OC300, OC400). Serve la versione **5.12** o successiva; la porta di solito è 8043, 443 per i controller hardware |
| TP-Link Omada (dal cloud) | Il controller è ospitato da TP-Link (Omada Central, piano Standard). Il piano gratuito, Essentials, non ha la Open API |

Un controller locale non si legge dal cloud, anche se è collegato al tuo account: la sua API risponde solo al suo indirizzo. Non si leggono neanche i gateway che fanno da controller da soli, né le versioni prima della 5.12.

**L'applicazione.** Al posto di utente e password si usa un'applicazione del controller. In vista globale apri *Impostazioni › Integrazione della piattaforma › Open API* e creane una in modalità **Client**, con il ruolo di **sola lettura** e i siti da leggere. Scrivi **Client ID** e **Client secret** nella scheda dell'apparato: valgono solo per quel controller.

**Dal cloud** scegli anche la regione e scrivi l'**Omada ID**, che è nella stessa pagina del Client ID. L'indirizzo lo sa l'app e non c'è un'impronta da confermare. Il container deve poter uscire in HTTPS verso l'indirizzo della regione: `euw1-omada-northbound.tplinkcloud.com` (Europa), `use1-…` (America) o `aps1-…` (Asia e Pacifico).

**Siti.** Come per UniFi: senza un sito l'app li legge tutti, e se il controller ospita **altri clienti** scrivi quello di questo.

Legge, sito per sito: gli apparati, le reti e i profili delle porte, le porte degli switch e gli stack, le tre liste di ACL, i gruppi, gli SSID, WAN, rotte, NAT e VPN del gateway, i vicini LLDP, i canali Wi-Fi e i client. Sono tutte `GET`; l'unica `POST` è la richiesta del permesso temporaneo, che dura due ore. Una chiamata che la tua versione non ha viene saltata e segnalata.

Il risultato è un file solo, con le risposte come sono arrivate. Le password del Wi-Fi non ci sono, perché l'app non le chiede; possono esserci invece le **chiavi delle VPN** e le password delle connessioni PPPoE, quindi trattalo come un backup.

## Meraki con l'API

La configurazione di una rete Cisco Meraki sta solo nella Dashboard, nel cloud. L'app la legge con la **Dashboard API**, quella ufficiale, insieme allo **stato di adesso**: firewall MX e Z, switch MS e access point MR e CW.

**La chiave.** Nella Dashboard apri il tuo profilo e in *API access* genera una chiave. Ha gli stessi permessi del tuo utente: la scelta migliore è un amministratore dell'organizzazione in **sola lettura**. Con un amministratore di una sola rete la lettura riesce, ma mancano gli oggetti e le regole della VPN, che sono dell'organizzazione. Scrivi la chiave nella scheda dell'apparato, con il sistema *Cisco Meraki (Dashboard API)*.

**Regione.** Per quasi tutti è *Globale (meraki.com)*; le organizzazioni in Canada, India e Cina e quelle del governo degli Stati Uniti hanno un indirizzo loro. L'indirizzo lo sa l'app e non c'è un'impronta da confermare. Il container deve poter uscire in HTTPS verso `api.meraki.com` e gli altri nomi di `meraki.com`, perché la Dashboard può rimandare al server che ospita l'organizzazione.

**Organizzazione e rete.** Se la chiave vede più organizzazioni, scrivi quale. Senza una rete l'app le legge tutte; se nell'organizzazione ci sono reti di **altri clienti** scrivi quella di questo. Due organizzazioni con lo stesso nome si distinguono con il loro ID, che l'app mostra.

Legge, rete per rete: gli apparati, le VLAN e le porte del firewall, le regole di livello 3 e 7, quelle da Internet e quelle della VPN, le group policy, i port forward e i NAT, le rotte, l'AutoVPN e le VPN verso altri, le porte, gli stack, i LAG e le ACL degli switch, le interfacce di quelli che instradano con il loro **relay DHCP**, gli SSID con le loro regole, i vicini e i client dell'ultimo giorno. Sono tutte `GET`. La Dashboard accetta poche richieste al secondo da tutta l'organizzazione: l'app resta sotto il limite, quindi con molte reti ci vuole qualche minuto. Il relay DHCP è una chiamata in più per ogni interfaccia VLAN degli switch. Una chiamata che la rete non ha viene saltata.

Il risultato è **un file per ogni rete**, con le risposte come sono arrivate. Dentro possono esserci le **chiavi del Wi-Fi e delle VPN**, quindi trattalo come un backup. Telecamere, sensori e telefoni non si leggono.

## Aruba Central con l'API

Se gli apparati HPE Aruba di un cliente sono in **Aruba Central**, l'app li legge da lì, senza dover arrivare a ognuno: switch AOS-CX e ArubaOS-Switch, cluster Aruba Instant e access point con AOS 10. Usa l'API ufficiale del **nuovo Central**, quello che si apre da HPE GreenLake; quella del Central classico no.

**Il client.** In HPE GreenLake apri *Manage Workspace › Personal API clients* e crea un client per il servizio Aruba Central. Scrivi **Client ID** e **Client secret** nella scheda dell'apparato, con il sistema *Aruba Central (HPE GreenLake)*. Il client ha gli stessi permessi del tuo utente: basta un utente che vede i siti da leggere e può lanciare i comandi `show`.

**Regione.** È quella dell'account di Central, per esempio *EU-1*. L'indirizzo lo sa l'app e non c'è un'impronta da confermare. Il container deve poter uscire in HTTPS verso `sso.common.cloud.hpe.com`, che riceve il Client secret, e verso l'indirizzo della regione, come `de1.api.central.arubanetworks.com`.

**Sito.** Senza un sito l'app li legge tutti; se nell'account ci sono **altri clienti** scrivi quello di questo.

| Apparato | Che cosa legge | File |
|---|---|---|
| Switch AOS-CX e ArubaOS-Switch | Central gli fa eseguire gli stessi `show` della [lettura via SSH](#quali-apparati) | uno per switch; uno stack è uno switch solo |
| Aruba Instant | gli stessi `show`, chiesti al virtual controller | uno per cluster |
| Access point AOS 10 | l'elenco, gli SSID di ognuno, a quale porta dello switch è collegato, i client | uno per sito |

Le chiamate sono tutte `GET`, tranne due `POST`: la richiesta del permesso temporaneo, che dura due ore, e quella che fa eseguire i comandi, che prende **solo `show`** e solo dall'elenco scritto nel codice. Central accetta poche richieste al secondo e ogni apparato impiega un po' a rispondere: con molti apparati servono diversi minuti.

- Di un AOS-CX Central lascia eseguire solo i comandi di un suo elenco: l'app lo chiede prima, e quelli che non ci sono compaiono tra i «Non disponibili». Se manca `show running-config`, leggi quello switch via SSH.
- Gli access point con AOS 10 non hanno una configurazione loro. Gli SSID nel tunnel verso un gateway si vedono, i gateway no: l'app non ha un lettore per loro. Le autorizzazioni e i server RADIUS non ci sono.
- Un apparato spento non si legge: resta tra i «Non disponibili», con il suo nome.

I file degli switch e dei cluster contengono la configurazione, quindi trattali come un backup.

> [!NOTE]
> L'app è provata con un server che risponde come dice la documentazione di HPE, non ancora con un account vero. Se qualcosa non torna, apri una issue con le righe del messaggio, senza dati del cliente.

### Rete aziendale che ispeziona HTTPS

Se il firewall dell'azienda apre il traffico HTTPS verso Internet, la lettura dal cloud si ferma con «Il certificato del cloud non è valido». La soluzione migliore è escludere dall'ispezione `api.ui.com`, l'indirizzo della regione di Omada, `*.meraki.com`, o `sso.common.cloud.hpe.com` e l'indirizzo della regione di Aruba Central. In alternativa metti il certificato della CA aziendale nella cartella `certs`, visibile nel container come [la chiave delle password](#salvarle-cifrate), e aggiungi la variabile `NODE_EXTRA_CA_CERTS: /certs/ca-aziendale.pem` in `environment`.

> [!NOTE]
> I comandi e le chiamate seguono la documentazione delle marche e gli output già letti dall'app, ma non tutti sono stati provati su apparati veri. Se una lettura non riesce, apri una issue con il messaggio, senza dati del cliente.

## Come si fa

1. Apri il cliente e scegli *Leggi dagli apparati…* dal suo menu.
2. Aggiungi gli apparati. Quelli già caricati si aggiungono tutti insieme, con l'indirizzo scritto nella config: controllalo.
3. Scrivi utente e password, e quella di `enable` se il tuo utente non entra già con tutti i permessi. Il token, la chiave o l'applicazione di un'API si scrivono invece nella scheda del loro apparato. Restano nella pagina finché il cliente è aperto.
4. Leggi un apparato solo, o tutti.
5. La prima volta l'app mostra l'**impronta** della chiave SSH, o del certificato, di ogni apparato. Confrontala con quella vera e conferma: la password o il token partono solo dopo. Per i cloud di UniFi, di Omada, di Meraki e di Aruba non c'è niente da confermare.

Ogni lettura è un nuovo file del cliente, `<apparato>_<data>_<ora>.txt`: un normale log di sessione, con la config e gli `show`. Diventa la versione attuale dell'apparato; le precedenti restano, per confrontarle. Lo stato mostrato nelle viste è quello dell'ultima lettura.

## Password

- Una password rifiutata **non si riprova**: né sullo stesso apparato né sugli altri della stessa lettura, così l'account non si blocca. Per questo il primo apparato si legge da solo e gli altri quattro alla volta.
- Se l'impronta di un apparato cambia, l'app si ferma prima di mandare la password. Se lo hai davvero sostituito, modificalo e scegli *Dimentica l'impronta confermata*.
- I token, le chiavi e le applicazioni di Omada seguono le stesse regole, ma ognuno è di un solo apparato: se uno è rifiutato, gli altri si leggono lo stesso.
- Usa un utente di sola lettura che possa vedere la configurazione, se il tuo sistema lo permette.

### Salvarle cifrate

Di base le password si scrivono ogni volta. Per poterle salvare serve una **chiave**, in un file fuori dall'archivio:

```bash
mkdir -p certs && openssl rand -base64 32 > certs/credentials.key
sudo chown 1000 certs/credentials.key && sudo chmod 400 certs/credentials.key
```

- **Sul server per il team** aggiungi al file `.env` la riga `NCV_CREDENTIALS_KEY=/certs/credentials.key` e riavvia con `docker compose -f compose.server.yaml up -d`.
- **Sul PC** crea accanto a `compose.yaml` un file `compose.override.yaml`, poi lancia `docker compose up -d`:

  ```yaml
  services:
    app:
      environment:
        NCV_CREDENTIALS_KEY: /certs/credentials.key
      volumes:
        - ./certs:/certs:ro
  ```

Nella finestra compare la casella *Salva la password*. Ogni password salvata:

- è cifrata (AES-256-GCM) e vale solo per quell'apparato, a quell'indirizzo e con quell'impronta (e per quell'ADOM, console o sito): se qualcuno li cambia non parte;
- non si può rivedere: l'app mostra solo che c'è, e con quale utente;
- non finisce nello zip del cliente né nella copia dell'archivio. Dopo un ripristino si scrive di nuovo.

Sul server la può usare, senza vederla, chiunque possa modificare quel cliente. Se perdi la chiave, le password salvate non si leggono più: si scrivono di nuovo.

## Riconoscere le porte staccando i cavi

Durante il [rilievo delle prese](usage.md), dal telefono o dal PC, l'app può seguire lo stato delle porte di alcuni apparati: stacchi un cavo dal patch panel e la porta che si spegne viene proposta per quella presa.

> [!WARNING]
> Staccare un cavo interrompe chi lo sta usando. Scegli un momento adatto e avvisa chi lavora.

1. Apri il rilievo, scegli il patch panel e premi *Riconosci le porte staccando i cavi*.
2. Scegli gli apparati da seguire e scrivi come entrare, come per una lettura. L'elenco, le impronte e le password salvate sono gli stessi.
3. Stacca il cavo della presa indicata. Quando compare la porta conferma con *È questa*: l'app passa alla prossima presa. Poi riattacca il cavo.

- **Più porte cambiate insieme**: riattacca il cavo, aspetta che la porta torni attiva e staccalo di nuovo. La porta giusta cambia ancora e va in cima.
- **Non succede niente**: il cavo non arriva a un apparato seguito, oppure la porta era già spenta.
- **L'apparato non risponde più**: forse hai staccato il cavo che porta all'apparato. Riattaccalo: l'app riprova da sola, ma mai dopo una password rifiutata.

Funziona con gli apparati letti via SSH, tranne Check Point, Aruba Instant e gateway UniFi, e con le API di FortiGate, UniFi e Omada. Restano fuori Meraki e Aruba Central, che danno lo stato in ritardo, e il FortiManager. L'app usa uno solo dei comandi di lettura dell'elenco sopra, quello dello stato delle porte, ogni due o tre secondi e sempre nella stessa sessione. La sessione si chiude quando premi *Ferma* o, da sola, dopo 30 secondi che la pagina è chiusa o il telefono è bloccato. Con le API di UniFi e Omada è il controller a sapere dopo quanto una porta si è spenta: può volerci di più.

## Se non funziona

| Messaggio | Cosa controllare |
|---|---|
| Non risponde | Indirizzo e porta, VPN, e se l'apparato accetta SSH dall'indirizzo di chi legge (`access-class`, ACL di gestione) |
| Usa solo algoritmi vecchi | L'apparato conosce solo cifrature superate. Aggiornalo; se non puoi, nella modifica dell'apparato c'è *Permetti gli algoritmi vecchi* |
| Password rifiutata | Utente e password, e che l'account non sia bloccato |
| Serve la password di enable | L'utente entra senza privilegi: scrivila nel suo campo |
| L'utente non può vedere la configurazione | Serve un livello di privilegio più alto: di solito 15 su Cisco, un amministratore sulle altre marche. Su pfSense e OPNsense l'utente deve poter usare la shell |
| È entrata, ma l'apparato non mostra il prompt | Controlla di aver scelto il sistema giusto nella modifica dell'apparato |
| Risponde, ma non come l'API di questo sistema | Porta e sistema scelto, e che sull'interfaccia sia permesso HTTPS |
| Utente, password o token rifiutati (API) | Token o password, host fidati dell'amministratore, e *JSON API Access* sul FortiManager |
| Non dà lo stato delle porte | Durante il rilievo: che l'utente possa usare il comando dello stato delle porte, e il sistema scelto |
| Letto solo lo stato | Il token non può scaricare la configurazione: vedi [il token](#fortigate-e-fortimanager-con-lapi) |
| Questo utente chiede il codice a tempo (UniFi) | Serve un amministratore locale, senza secondo fattore |
| La chiave API è stata rifiutata (UniFi) | Che la chiave sia giusta e non scaduta. Sul controller prova con un amministratore locale in sola lettura |
| Questo controller non ha la Open API (Omada) | La versione del controller: serve la 5.12 o successiva |
| Client ID o Client secret rifiutati (Omada) | Che l'applicazione sia in modalità *Client* e di questo controller; dal cloud, anche la regione e l'Omada ID |
| Client ID o Client secret rifiutati (Aruba Central) | Che il client sia di *Personal API clients*, per il servizio Aruba Central, e non revocato |
| Questa chiave vede più organizzazioni (Meraki) | Sotto il messaggio ci sono i nomi: scrivi quale leggere |
| Non c'è un sito, una console, una rete o un'organizzazione con questo nome | Sotto il messaggio ci sono i nomi che l'app ha trovato |
| La console non risponde al cloud | Che sia accesa e collegata a `unifi.ui.com`, e la versione di UniFi OS |
| Il certificato del cloud non è valido | [La rete ispeziona HTTPS](#rete-aziendale-che-ispeziona-https) |
| Questo ADOM non c'è | Il nome dell'ADOM, maiuscole comprese, e che l'amministratore possa vederlo |

Con Docker Desktop, se il PC raggiunge un apparato con la VPN e l'app no, prova a riavviare Docker Desktop con la VPN già accesa.
