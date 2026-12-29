# Uso

[English](../en/usage.md)

Cosa fa Network Config Viewer, vista per vista. Le immagini mostrano il cliente di esempio di [`samples/`](../../samples/README.md): dati inventati.

- [Stato del progetto](#stato-del-progetto)
- [Funzioni](#funzioni)
- [Schermate](#schermate)

## Stato del progetto

Le fasi 0 e 1 della roadmap sono realizzate: trascini un backup FortiGate o Cisco e l'app lo legge e lo mostra in forma grafica, apparato per apparato, sempre collegato alla config originale, identica al file. Se aggiungi gli output dei comandi show, le viste mostrano anche lo stato reale. I file di ogni cliente restano nell'archivio dell'app, sul PC, raggruppati per apparato, e ogni apparato si esporta in Excel.

Anche la fase 2 è realizzata: gli apparati di un cliente si vedono insieme nella **mappa dell'infrastruttura**, con i **problemi** trovati confrontandoli tra loro, e nella **vista VPN** del cliente, con ADVPN. La mappa si **corregge a mano** e si **esporta** in draw.io, PNG e SVG. I **FortiSwitch e i FortiAP gestiti dal FortiGate** sono apparati del cliente, con le loro viste e sulla mappa. Anche la fase 3, analisi e rack ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)), è realizzata: con la prima parte si **prova un flusso** sulle policy di un FortiGate e sulle ACL di uno switch, con la seconda ogni apparato ha il suo **report di pulizia**, con la terza si **confrontano due versioni** dello stesso apparato, con la quarta si **segue un flusso tra le sedi**, da un apparato all'altro, andata e ritorno, con la quinta ogni sito ha i suoi **rack**, con i frontali disegnati dalle porte (dal modello della NetBox devicetype-library, quando c'è), con la sesta ogni **presa dei patch panel** è collegata alla sua porta, con il rilievo fatto dal PC. Le fasi dopo sono descritte nello [studio](../STUDIO.md). Il [mockup](../mockup/index.html) mostra con dati di esempio come potrebbero apparire le viste future: scaricalo e aprilo nel browser.

## Funzioni

- **Carica più file insieme**, anche dentro archivi zip, tar, tar.gz e gz, anche uno dentro l'altro. Si può trascinare anche una cartella intera.
- **Conserva i file di ogni cliente** nell'archivio dell'app, sul PC: crei un cliente e ci carichi config, show e versioni precedenti, anche in più volte. L'app li ritrova sempre, da qualsiasi browser, anche dopo averlo pulito o dopo aver aggiornato l'app, e li tiene identici all'originale.
  - Raggruppa i file per apparato: la config attuale, le versioni precedenti e gli show. L'attuale è la più recente, per la data scritta nella config, nel nome del file o del file stesso; se serve, si sceglie a mano.
  - Le correzioni a mano restano salvate con il cliente.
  - Un cliente si esporta in un file zip, come copia di sicurezza o per passarlo a un collega, e si reimporta. Per provare l'app c'è un cliente di esempio da importare: [`samples/cliente-esempio.zip`](../../samples/cliente-esempio.zip).
  - Su un [server per il team](server.md) l'archivio è di tutti: ognuno entra con il suo utente e il suo ruolo, e un cliente si può riservare ad alcune persone.
  - Senza un cliente aperto i file restano solo nella scheda del browser: va bene per un'occhiata veloce.
- **Riconosce** marca, sistema operativo, versione, modello, hostname, stack e VDOM, e per ogni dato mostra la riga da cui viene. Se sbaglia, si corregge a mano.
  - FortiGate (FortiOS) e FortiSwitch, Cisco IOS e IOS-XE, Cisco NX-OS (Nexus), Aruba AOS-CX, ArubaOS-Switch (gli ex HP ProCurve), HPE Comware, Aruba Instant, TP-Link JetStream, Ubiquiti EdgeSwitch, Cisco Small Business, Cisco ASA, Check Point (la config di Gaia e i file JSON della policy), Sophos Firewall (l'`Entities.xml` dell'esportazione), Juniper SRX (Junos, `show configuration | display set`), pfSense e OPNsense (il `config.xml` del backup; un backup cifrato con una password è riconosciuto, ma non si legge), Ubiquiti EdgeRouter (EdgeOS, `show configuration commands` o `config.boot`; anche il vecchio UniFi Security Gateway), Ubiquiti UniFi (il backup `.unf` della Network application, che l'app decifra: la vista della config mostra il suo database in JSON, e si scarica il backup così com'è), TP-Link Omada (le risposte dell'API del controller, [lette dall'app](devices.md#omada-con-lapi)), Cisco Meraki (le risposte della Dashboard API, [lette dall'app](devices.md#meraki-con-lapi)). I FortiSwitch (FortiSwitchOS 7.6 e successivi) si leggono sia dalla loro config sia, se gestiti, dalla config del FortiGate.
  - Output dei comandi show, con o senza prompt.
- **Legge le config** di FortiGate (FortiOS 7.0–8.0, anche con VDOM multiple), FortiSwitch (FortiSwitchOS 7.6 e successivi), Cisco IOS e IOS-XE, Cisco Nexus (NX-OS 7 e successivi), Aruba CX (AOS-CX 10), switch Aruba e HP ProCurve con ArubaOS-Switch (16.x), switch HPE con Comware (5.20 e 7.1), access point Aruba Instant (6.4 e successivi), switch TP-Link JetStream (anche con il nome Omada), Ubiquiti EdgeSwitch, Cisco Small Business, Cisco ASA (9.x), Check Point (Gaia R81 e successivi, con la policy esportata in JSON) Sophos Firewall (SFOS 18 e successivi), Juniper SRX (Junos, nel formato `display set`), pfSense (2.5 e successivi), OPNsense (23.1 e successivi), Ubiquiti EdgeRouter (EdgeOS 1.10 e 2.0), i gateway UniFi (Network application 8 e 9, dal backup), le reti Cisco Meraki (dalla Dashboard API) e le reti TP-Link Omada (controller 5.12 e successivi, dall'API), e per ogni apparato mostra le sue viste:
  - **riepilogo**: IP di gestione, stack o VDOM, conteggi, funzioni in uso, avvisi e copertura della lettura, con le sezioni non interpretate;
  - **switch**, anche un FortiSwitch autonomo: pannello delle porte di ogni membro dello stack (colori per VLAN, trunk a strisce, porte spente, L3, PoE, 802.1X/MAB, VLAN voce, port-channel), VLAN con porte e gateway, ACL con la ricerca per IP, routing;
  - **Cisco Nexus**, con le stesse viste degli switch: nel riepilogo la **coppia vPC** (dominio, l'altro switch, ruolo, peer-link, keepalive e la tabella dei vPC con le porte dei due switch affiancate), le VRF con le loro rotte, i gateway virtuali **HSRP** e **VRRP** accanto agli indirizzi delle VLAN, BGP con i template, i moduli di uno chassis e i **FEX** ognuno con il suo pannello. Se la config non scrive se una porta è di livello 2 o 3, o se è accesa, lo si deduce dalle altre porte, e il valore è segnato come predefinito; il modello viene dagli show, perché la config di un Nexus non lo dice;
  - **Aruba CX**, con le stesse viste degli switch: nel riepilogo la **coppia VSX** (MAC di sistema, l'altro switch, ruolo, ISL, keepalive e la tabella dei LAG multi-chassis con le porte dei due switch affiancate), gli indirizzi **active gateway** con il loro MAC accanto agli indirizzi delle VLAN, i membri di uno **stack VSF** ognuno con il suo pannello, le schede di un 6400, le ACL con i gruppi di indirizzi e di porte, 802.1X e autenticazione MAC con i loro ruoli, port security e PoE. Una porta senza niente scritto è spenta e di livello 3 sulle serie 8000, 9300 e 10000, accesa e di livello 2 sulle 4100i e 6000, e il valore è segnato come predefinito; la config di uno switch senza VSF non dice il modello, che viene dagli show;
  - **ArubaOS-Switch** (Aruba da 2530 a 5400R, HP ProCurve), con le stesse viste degli switch. Qui la config elenca le porte sotto ogni VLAN (`untagged 1-24,Trk1`): l'app mostra per ogni porta le sue VLAN, e la porta conduce al suo blocco e alle righe delle VLAN che la nominano. Un `trunk` è un LAG, con i suoi membri; una porta con una sola VLAN con tag, segnata `voice`, è una porta di accesso con la sua VLAN voce. I membri di uno stack (`stacking` o `vsf`) hanno ognuno il suo pannello, le schede di un 5400R sono moduli; indirizzi, helper, VRRP e OSPF scritti nelle VLAN sono sulle interfacce VLAN; ACL su VLAN e porte, 802.1X (solo se c'è `aaa port-access authenticator active`), autenticazione MAC, ruoli utente, port security e PoE;
  - **HPE Comware** (FlexNetwork da 1910 a 5510, FlexFabric da 5700 a 5980, 5.20 e 7.1), con le stesse viste degli switch. Un trunk porta solo le VLAN elencate da `port trunk permit vlan`, con la VLAN 1 finché non la si toglie; una porta `hybrid` ha le sue VLAN con tag e senza tag, e davanti a un telefono è una porta di accesso con la sua VLAN voce. `Bridge-Aggregation` e `Route-Aggregation` sono LAG, con i loro membri e il loro modo; i membri di uno stack IRF hanno ognuno il suo pannello, e le porte che li uniscono non hanno VLAN. Indirizzi, VRRP, helper e istanze VPN delle interfacce VLAN, rotte statiche, OSPF, BGP, route policy, ACL per numero e per nome, 802.1X e autenticazione MAC (solo se accese su tutto lo switch), port security e PoE. Ciò che nessuna regola di un `packet-filter` prende passa, a meno che ci sia `packet-filter default deny`: la prova di un flusso lo dice;
  - **Aruba Instant** (6.4 e successivi): la config è una sola per tutto il cluster, e l'app la mostra come il suo virtual controller. La vista **Wi-Fi** ha gli SSID con sicurezza, server RADIUS, VLAN (anche quelle date da una regola, e le reti che restano dietro il NAT del cluster), banda, zona e captive portal, e gli access point con gli SSID della loro zona; le regole di accesso sono nella vista ACL, con gli SSID e le porte che le usano, e la pulizia trova quelle che nessuno usa. Le porte `eth0`, `eth1`… prendono le VLAN dal profilo assegnato; `eth0` è il cavo verso lo switch. Nella config degli access point c'è solo l'indirizzo MAC, a meno che `per-ap-settings` dia loro un nome: nomi, indirizzi e modelli vengono da `show aps`. La regolazione delle radio (`arm`), `ids`, AirGroup e il blocco `uplink` sono tra le righe non lette;
  - gli **access point con AOS 10 di Aruba Central**, [dall'API](devices.md#aruba-central-con-lapi), un file per ogni sito: nella vista **Wi-Fi** gli SSID con sicurezza, VLAN e banda, sulla LAN o nel tunnel verso un gateway, e per ogni access point le reti che trasmette, lo switch e la porta a cui è collegato, e i client di adesso. Gli switch e i cluster Instant letti da Central sono come quelli letti via SSH;
  - **TP-Link JetStream** (da T1500 a T3700 e i modelli TL-SG, TL-SL e TL-SX della linea Omada, con la loro config), con le stesse viste degli switch. Una porta è senza tag nella VLAN 1 finché non la toglie `no switchport general allowed vlan 1`: con un'altra VLAN senza tag accanto l'app la mostra come `general`, con tutte e due, perché da lì esce anche il traffico della VLAN 1. Una porta con la VLAN voce con tag è una porta di accesso con il suo telefono; si leggono anche le modalità dei firmware più vecchi (`switchport mode access`, `trunk`). Le ACL si vedono con le maschere delle porte tradotte in porte e intervalli, e con le porte e le VLAN a cui sono applicate. RIP, le rotte IPv6 e `access-list action` sono tra le righe non lette. Le guide TP-Link non mostrano una config intera: è da verificare con una reale;
  - **Ubiquiti EdgeSwitch** (da ES-8 a ES-48, ES-12F ed ES-16-XG, da `show running-config`), con le stesse viste degli switch. Lo switch non scrive le porte che non hanno niente di proprio: quando il modello è noto l'app le aggiunge, senza tag nella VLAN 1 e con i valori segnati come predefiniti. Una porta sta nelle VLAN di `vlan participation include`, con tag in quelle di `vlan tagging`, e resta nella VLAN 1 finché non c'è `vlan participation exclude 1`: con un'altra VLAN senza tag accanto l'app la mostra come `general`. Si legge anche lo `switchport mode` dei firmware più nuovi. `lag 1` è l'interfaccia `3/1` delle porte e degli show, `network` è l'indirizzo dello switch stesso (`network parms`). Con l'802.1X acceso lo chiede ogni porta, tranne quelle con `force-authorized`. Gli EdgeSwitch X (ES-10X) e XP hanno un altro sistema e non si leggono. La guida Ubiquiti non mostra una config intera: è da verificare con una reale;
  - **FortiGate**: interfacce e zone, VLAN, policy nell'ordine reale (lista unica o per coppia di interfacce) con la ricerca per IP anche tramite subnet, gruppi, VIP e "all", oggetti con "dove è usato", routing, VPN IPsec, SD-WAN;
  - **Cisco ASA**, con le stesse viste di un FortiGate: interfacce con nameif e security level, le access list applicate con `access-group` come regole nell'ordine in cui l'ASA le valuta (quelle in ingresso, poi la globale, poi quelle in uscita), ognuna con la sua access list e la sua riga, oggetti e gruppi (gli indirizzi scritti nelle regole non compaiono come oggetti), una scheda **NAT** con le regole twice NAT e object NAT nell'ordine reale (manuali, automatiche, after-auto), routing, VPN IPsec dalle crypto map e dalle VTI;
  - **Check Point**: dalla config di Gaia (`show configuration`) interfacce, VLAN, bond, alias, rotte statiche, BGP e OSPF; dalla policy esportata in JSON con ShowPolicyPackage o con `mgmt_cli` (si caricano tutti i file del pacchetto insieme) le regole di accesso nei loro layer, ordinati e in linea, numerate come in SmartConsole (6.1, 6.2) e con le sezioni, la scheda **NAT** con le regole automatiche degli oggetti e quelle manuali nell'ordine reale, gli oggetti e le community VPN come tunnel. Di ogni regola valgono solo i gateway del suo «Install On». I file della policy vanno da soli con il gateway che nominano, e il riepilogo del gateway li elenca; un file che non trova il suo gateway lo dice, e si abbina a mano scrivendo l'hostname del gateway. Il pulsante di una regola apre il file JSON e ne seleziona proprio il testo, anche quando il file è una riga sola;
  - **Sophos Firewall**: dall'`Entities.xml` dell'esportazione (Backup & firmware → Import export), da solo o nel .tar che la dà, zone, porte, VLAN, LAG, alias e rotte statiche, le regole firewall di rete e utente nell'ordine di Sophos con i gruppi di regole come sezioni, la scheda **NAT** con il nome, le interfacce e le regole legate a una regola firewall, gli oggetti e le VPN IPsec da sede a sede. Le regole WAF e le rotte SD-WAN restano tra le sezioni non interpretate. Il pulsante di una regola seleziona proprio il suo elemento nel file XML;
  - **Juniper SRX**: dalla config esportata con `show configuration | display set` (una riga `set` per comando; il formato con le graffe è riconosciuto ma non letto, e il riepilogo lo dice), interfacce con le loro unità (`ge-0/0/2.20`), VLAN, LAG `ae`, zone di sicurezza, rotte statiche, routing instance, BGP e OSPF; le policy per coppia di zone e poi quelle globali, nell'ordine in cui l'SRX le valuta, con quelle disattivate con `deactivate`; la scheda **NAT** con il NAT statico, di destinazione (anche con la porta del pool) e di sorgente, nell'ordine di Junos; rubriche degli indirizzi, applicazioni (anche quelle predefinite `junos-*` usate) e VPN IPsec col nome della VPN e l'interfaccia `st0` a cui è legata. La config si apre a blocchi: le righe che cominciano con le stesse parole si piegano insieme;
  - **pfSense e OPNsense**: dal `config.xml` del backup (Diagnostica › Backup e ripristino), le porte col nome del sistema (`igb1`, `igb1.20`, `lagg0`) e le interfacce col nome delle regole (LAN, OSPITI), VLAN, LAGG, bridge, IP virtuali, gruppi di interfacce, gateway e rotte statiche; le regole nell'ordine di pf, ognuna sulla sua interfaccia: le automatiche (anti-lockout, blocco delle reti private e bogon), su OPNsense quelle della pagina Automazione, le floating con quick, quelle dei gruppi e quelle dell'interfaccia, poi le floating senza quick; la scheda **NAT** con il NAT 1:1, i port forward e il NAT in uscita (automatico, ibrido, manuale) con le regole automatiche che pfSense crea; alias (host, reti, porte; quelli da URL o GeoIP sono dinamici), le VPN IPsec da sede a sede (anche quelle di OPNsense in swanctl) e le VTI. Il pulsante di una regola seleziona proprio il suo elemento nel file XML;
  - **Ubiquiti EdgeRouter**: dalla config esportata con `show configuration commands` o dal `config.boot` del backup (con le graffe; la versione di EdgeOS è nell'ultima riga), le porte `eth`, lo switch interno `switch0` con le sue porte, le VLAN (`switch0.20`, `eth1.10`), i bond, PPPoE e le VTI; i gruppi di indirizzi, reti e porte; i **ruleset** di ogni interfaccia come regole in ordine di numero, con la default-action in fondo, divisi tra in, out e **local** (verso il router), con lo stato della connessione (`state established`); la scheda **NAT** con i port forward della procedura guidata (e le loro regole automatiche), il NAT di destinazione, di sorgente e il masquerade; rotte statiche (anche nelle tabelle delle policy route), BGP, OSPF, le policy route dei ruleset `modify` e le VPN IPsec da sede a sede, legate a una VTI o a delle reti, con le esclusioni automatiche dal NAT;
  - **gateway UniFi** (Cloud Gateway, Dream Machine, UXG): dal backup `.unf` della Network application (Impostazioni › Sistema › Backup, anche quelli automatici), o [dalla sua API](devices.md#unifi-con-lapi), le porte del gateway con la WAN, le reti con la loro VLAN, le rotte statiche (anche blackhole), i gruppi di indirizzi e di porte; dalla versione 9 le **zone** (Internal, External, Gateway, VPN, Hotspot, DMZ e quelle fatte a mano) con le **policy tra le zone** nell'ordine in cui il gateway le valuta e quelle predefinite in fondo; nelle versioni precedenti le **regole** di LAN_IN, GUEST_IN, WAN_IN e degli altri ruleset, con le automatiche; i **port forward** con la loro regola automatica, il NAT di uscita su ogni WAN e le VPN da sede a sede IPsec. Le VPN Site Magic e WireGuard e le funzioni che la Network application non scrive nel backup non sono interpretate, e il riepilogo lo dice. I nomi dei campi e le policy predefinite sono da verificare su backup reali;
  - **switch e access point UniFi** dello stesso backup o della stessa lettura: per ogni switch le porte con il loro profilo (VLAN nativa e con tag), gli aggregati, il PoE e le porte spente, e l'uplink visto dal controller; per gli access point il modello, l'indirizzo, l'uplink e gli SSID con sicurezza, server RADIUS e VLAN. Ogni switch ha la sua pagina sotto il gateway nell'elenco a sinistra. Con l'API c'è anche lo stato: porte su e giù con la velocità, PoE erogato, MAC e vicini LLDP di ogni porta, switch e access point collegati, canali e client Wi-Fi;
  - **firewall, switch e access point Cisco Meraki**, [dalla Dashboard API](devices.md#meraki-con-lapi), un file per ogni rete: le porte dell'MX con le WAN, anche di una coppia con l'indirizzo in comune, le VLAN, le rotte, gli oggetti, i **port forward** e i NAT 1:1 e 1:molti, l'**AutoVPN** con le reti che annuncia e le VPN verso altri; le **regole** del firewall in un ordine solo, comprese le group policy delle VLAN, quelle degli SSID e le ACL degli switch; per ogni switch, anche in stack, le porte con VLAN, voce, LAG, PoE e autenticazione, e le interfacce VLAN di quelli che instradano, con OSPF e le coppie di riserva; gli SSID con sicurezza e VLAN. C'è anche lo stato: porte, PoE, MAC, vicini LLDP e CDP, WAN, VPN, canali e client. Una rete senza firewall mostra solo switch e access point. Le applicazioni e i siti bloccati si vedono, ma non decidono un flusso. L'ordine tra le regole di livello 7, le group policy e quelle di livello 3 è da verificare su reti reali;
  - **gateway, switch e access point TP-Link Omada**, [dall'API del controller](devices.md#omada-con-lapi): le porte del gateway con le WAN, le reti con la loro VLAN, le rotte, i gruppi, i **port forward** e il NAT 1:1, le VPN da sede a sede; le **ACL** dei tre elenchi, degli access point, degli switch e del gateway, con quelle che il gateway aggiunge da solo in fondo; per ogni switch, anche in stack, le porte con profilo, VLAN, LAG e PoE, e le interfacce VLAN di quelli che instradano; gli SSID con sicurezza e VLAN. C'è anche lo stato: porte, PoE, MAC, vicini LLDP, WAN, canali e client. Un sito senza gateway mostra solo switch e access point. Le regole predefinite del gateway e l'ordine tra i tre elenchi sono da verificare su reti reali;
  - **FortiSwitch gestiti dal FortiGate**: l'elenco degli switch con la coppia MCLAG (l'ICL e i trunk su tutti e due gli switch), e per ogni switch la sua pagina, sotto il FortiGate nell'elenco a sinistra: riepilogo, pannello delle porte e VLAN, con i colori delle VLAN del FortiGate e le righe della config del FortiGate. Se è caricata anche la config presa sullo switch, si unisce allo switch del FortiGate: il FortiGate resta la fonte principale, lo switch aggiunge versione, indirizzo di gestione e le sue interfacce, e le porte impostate in modo diverso dalle due parti sono segnalate tra i problemi. La VLAN `quarantine`, che il FortiGate mette su ogni porta, non conta tra le VLAN della porta: una porta di accesso resta tale, e la quarantena è scritta nel suo dettaglio;
  - **FortiAP gestiti dal FortiGate**: SSID con sicurezza, server RADIUS, VLAN e traffico, access point con modello, profilo e SSID, profili con le radio.
- **Prova un flusso** (IP sorgente e destinazione, protocollo, porta e, se le conosci, le interfacce) e dice quale regola lo gestisce, e perché le precedenti no:
  - **FortiGate**, nella vista delle policy: interfaccia d'ingresso dalla rotta verso la sorgente, VIP che cambia la destinazione (e la porta), interfaccia d'uscita da policy route, regole SD-WAN e rotte (quelle reali degli show, se ci sono), poi le policy nell'ordine reale fino a quella che decide, la zona con intrazone allow o la policy implicita;
  - **Cisco ASA**, nella vista delle policy: l'un-NAT della destinazione, le access list dell'interfaccia d'ingresso e quella globale, i security level quando l'interfaccia non ha un'access list (con `same-security-traffic` per i livelli uguali), l'access list in uscita e il NAT della sorgente (PAT sull'interfaccia, NAT statico, identity NAT);
  - **Check Point**, nella vista delle policy: il NAT della destinazione, poi i layer ordinati uno dopo l'altro (il flusso passa solo se tutti lo accettano), il layer in linea aperto da una regola con la sua regola di cleanup, la colonna VPN confrontata con le community dei tunnel, e il NAT della sorgente (hide dietro al gateway o a un indirizzo, statico);
  - **Sophos Firewall**, nella vista delle policy: prima il DNAT (la prima regola NAT che corrisponde), poi le regole firewall, che guardano la destinazione originale e la zona in cui il traffico esce dopo il DNAT, fino allo scarto implicito; poi il NAT della sorgente (MASQ sull'indirizzo dell'interfaccia, un indirizzo, nessun NAT), con una sola regola NAT per flusso e le regole legate che valgono solo per il traffico della loro regola. Il traffico delle VPN IPsec sta nella zona VPN;
  - **Juniper SRX**, nella vista delle policy: prima il NAT statico e quello di destinazione (che può cambiare anche la porta), poi il routing, le policy della coppia di zone, quelle globali e la default-policy (deny-all, o permit-all se è scritta); le policy vedono la destinazione e la porta tradotte. Poi il NAT statico al ritorno o il NAT di sorgente (sull'interfaccia, un pool, `off`);
  - **pfSense e OPNsense**, nella vista delle policy: prima il NAT 1:1 e il port forward (che può cambiare anche la porta), poi le regole dell'interfaccia d'ingresso nell'ordine di pf, dove decide la prima regola con quick e, tra le floating senza quick, l'ultima che corrisponde; ciò che non corrisponde a nessuna è bloccato. In uscita non ci sono regole: ciò che entra, esce. Poi il NAT in uscita (sull'indirizzo dell'interfaccia, un indirizzo, nessun NAT). Il traffico dei tunnel IPsec entra dall'interfaccia IPsec;
  - **Ubiquiti EdgeRouter**, nella vista delle policy: prima il port forward e il NAT di destinazione (che può cambiare anche la porta), poi i ruleset `in` dell'interfaccia d'ingresso, in ordine di numero fino alla default-action, e quelli `out` dell'interfaccia d'uscita; un'interfaccia senza ruleset lascia passare tutto. Un flusso verso il router stesso passa dal ruleset `local`. Le regole vedono anche le **risposte**: un flusso si prova anche come risposta, e solo le regole con `state established` la lasciano passare. Le regole automatiche del port forward valgono solo per le connessioni che ha tradotto;
  - **gateway UniFi**, nella vista delle policy: prima il port forward (che può cambiare anche la porta), poi le policy tra la zona d'ingresso e quella d'uscita fino a quelle predefinite, o nelle versioni precedenti le regole del ruleset di ingresso fino alla sua azione di default;
  - **reti Meraki**, nella vista delle policy: il traffico deve passare le regole del suo SSID, le ACL degli switch e le regole dell'MX. Da Internet entra solo ciò che un port forward o un NAT lascia entrare, e verso un'altra sede dell'AutoVPN decidono solo le regole della VPN;
  - **reti Omada**, nella vista delle policy: il traffico deve passare le regole degli access point, poi quelle degli switch, poi quelle del gateway; ciò che non corrisponde a nessuna regola passa. Una regola che vale solo su alcune porte, su una VLAN o su un SSID resta «da verificare»;
  - **switch Cisco**, nella vista delle ACL: le ACL che il flusso incontra in ingresso e in uscita, dopo il policy routing, voce per voce fino al deny implicito; lo stesso flusso si prova anche su una sola ACL, come quelle di VTY, SNMP e accesso di gestione;
  - quello che offline non si conosce (FQDN, utenti, Internet Service, orari, routing dinamico senza la tabella degli show) non decide mai: la regola è "forse" e la risposta è "da verificare", con il perché.
- **Segue un flusso tra le sedi**, dalla mappa o dalla vista VPN del cliente: dal gateway della sorgente (o dall'apparato che scegli) il flusso va da un apparato all'altro lungo i collegamenti della mappa, fino a quello che ha la destinazione, e poi torna la risposta:
  - su ogni apparato, il suo lookup (policy del FortiGate, ACL e policy routing dello switch), l'uscita, il collegamento preso e l'apparato dall'altra parte, con il dettaglio che apre le regole alle loro righe;
  - la risposta: i FortiGate la lasciano passare con la sessione dell'andata, ma solo se arriva da dove l'andata era uscita (altrimenti è asimmetrica); gli switch rifanno le loro ACL, dove `established` corrisponde solo alle risposte, e gli EdgeRouter rifanno i loro ruleset, dove passa solo ciò che una regola con `state established` accetta. Si seguono anche il controllo del percorso inverso di FortiOS, il NAT della sorgente, i VIP, le regole NAT dell'ASA, di Check Point, di Sophos e di Junos, e come tunnel le crypto map dell'ASA, le community di Check Point, le VPN di Sophos, le VPN legate a `st0` di Junos, i tunnel IPsec di pfSense e OPNsense e quelli di EdgeOS;
  - con più strade possibili (membri SD-WAN, rotte equivalenti, scorciatoia ADVPN o passaggio dall'hub) si vedono tutte, raggruppate per esito: passa e torna, passa ma non torna, bloccato, esce dal cliente, non si può seguire fino in fondo;
  - il lookup si ferma e dice perché quando il flusso va verso Internet o verso un apparato fuori dal cliente, quando l'apparato successivo offline non si conosce (routing dinamico senza la tabella di routing degli show) o quando la strada gira in tondo;
  - la strada scelta si accende sulla mappa, apparati e collegamenti, andata e ritorno;
  - un apparato con una **versione proposta** dalla migrazione si prova al posto di quella attuale, solo nel lookup: si vede prima del cambio se i flussi tra le sedi passano ancora. I passaggi sulla proposta hanno il segno «proposta», e un tunnel con la chiave segnaposto `CHANGE-ME` rende la strada da verificare, perché non sale finché non si scrive la chiave vera. La mappa e gli altri controlli restano sulla versione attuale.
- **Prepara la pulizia** di ogni FortiGate, di ogni ASA, di ogni gateway Check Point (layer per layer), di ogni Sophos Firewall, di ogni Juniper SRX, di ogni pfSense e OPNsense, di ogni EdgeRouter (ruleset per ruleset, con le regole local a parte), di ogni gateway UniFi, di ogni rete Omada e Meraki e di ogni switch con ACL, nella scheda Pulizia: policy e voci ACL **oscurate** (che le regole prima, anche più d'una insieme, coprono del tutto), **ridondanti** (che una regola dopo, con lo stesso effetto, rende inutili) o **coperte in parte** da una regola con un'azione diversa; **oggetti non usati** o **duplicati**, gruppi vuoti o con membri che non esistono, ACL non usate; le policy disattivate, senza log o troppo aperte. Ogni voce dice perché e cosa fare, apre la regola nella sua vista e si esporta in Excel; le regole oscurate hanno il loro segno anche nelle policy e nelle ACL. Chi usa FQDN, utenti, Internet Service od orari non viene mai dichiarato in grado di coprire un'altra regola.
  - **Contatori di utilizzo** ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44)): con i contatori degli show il report dice anche quali regole **non vedono traffico**. Su un FortiGate è senza traffico una policy senza hit, o con l'ultimo hit di più di 90 giorni fa; su uno switch Cisco una voce di un'ACL applicata senza match. Una regola oscurata che invece vede traffico è un avviso: la config caricata non è quella in uso, oppure il traffico prende una strada che l'analisi non segue. Il report dice quanti giorni coprono i contatori: quelli del FortiGate sopravvivono al riavvio e contano dal primo hit più vecchio, quelli di Cisco ripartono a ogni riavvio (l'uptime di `show version`). Con meno di 90 giorni una regola senza traffico è solo un indizio. Un'ACL applicata con tutte le voci a zero è «da verificare»: alcuni switch non contano le ACL gestite in hardware. Senza contatori, il report mostra i comandi da incollare nella CLI per leggerli; sul FortiGate c'è una riga ogni 50 policy, VDOM per VDOM.
- **Converte un firewall verso FortiGate**, nella scheda Migrazione di ogni ASA, gateway Check Point, Sophos Firewall, Juniper SRX, pfSense, OPNsense, gateway UniFi e Omada e firewall Meraki, e rifà un FortiGate su un FortiGate nuovo (refresh), una VDOM alla volta:
  - si sceglie il FortiGate tra i modelli della NetBox devicetype-library (o si scrivono le sue porte), la versione di FortiOS (dalla 7.0 alla 8.0) e il nome; l'app propone dove va ogni interfaccia (la WAN sulle `wan`, la gestione su `mgmt`, le altre sulle porte numerate, le VLAN sulla porta del loro trunk) e ogni scelta si cambia nella tabella delle interfacce, anche per non portarne una;
  - si traducono interfacce fisiche, VLAN, aggregati e loopback con indirizzi, DHCP e PPPoE; zone (sciolte nelle loro interfacce quando una regola nomina l'interfaccia); indirizzi, gruppi, servizi e gruppi di servizi, con gli oggetti predefiniti del FortiGate quando sono uguali e i valori scritti nelle regole come oggetti con nome; regole nell'ordine, con l'interfaccia di uscita (o d'ingresso) dedotta dalle rotte quando la sorgente non la dice; NAT come VIP e IP pool (il NAT di uscita sulla policy, divisa quando vale solo per una parte), NAT statico come VIP e pool, NAT d'identità come policy senza NAT; rotte statiche e blackhole;
  - le **VPN IPsec** diventano tunnel su interfaccia (phase1 e phase2, con le rotte e le regole sul tunnel): le crypto map dell'ASA e le community di Check Point prendono le rotte verso le reti dell'altro capo; la chiave condivisa non si copia mai dal backup, nel file c'è `CHANGE-ME`; gli algoritmi deboli si sostituiscono e si segnalano;
  - **BGP** e **OSPF** (vicini, gruppi, reti, aree, interfacce passive, ridistribuzione, prefix-list), **policy route** e **SD-WAN**: i gateway group di pfSense e OPNsense diventano membri e regole SD-WAN nell'ordine dei loro livelli;
  - le regole per il firewall stesso diventano **accessi di gestione** (`allowaccess`) o **local-in policy**; dalla WAN si apre solo il ping, il resto è una scelta;
  - con l'opzione **central NAT** il NAT di origine va nella `central-snat-map` invece che nelle policy;
  - di una rete **Meraki** si convertono le regole dell'MX, i NAT, le rotte e le VPN verso altri; l'**AutoVPN** no, perché funziona solo tra apparati Meraki: al suo posto serve una VPN IPsec da progettare. Le regole degli SSID e degli switch restano nella lista di ciò che non si porta;
  - di una rete **Omada** si convertono le regole del gateway; quelle degli switch e degli access point restano nella lista di ciò che non si porta, perché il FortiGate non vede il traffico che filtrano;
  - da un FortiGate si portano anche VIP, IP pool e NAT delle policy così come sono; profili di sicurezza, HA, FortiSwitch e FortiAP gestiti, le altre VDOM e le sezioni non scritte sono nella lista di ciò che non si porta;
  - ogni elemento della sorgente è **tradotto**, **da rivedere** (scritto, con una scelta da controllare: utenti, orari, NAT parziale, regole in uscita…) o **non supportato** con il motivo, mai lasciato fuori in silenzio; le VPN sono sempre da rivedere, per la chiave e per l'altro capo;
  - le regole e gli oggetti che la pulizia dice inutili si possono non portare in un clic, o uno per uno;
  - la **verifica** rilegge la config generata come un backup FortiOS (ogni riga capita, nessun nome mancante) e prova gli stessi flussi, presi da ogni regola, sul firewall di origine e sul FortiGate: decisione, NAT di destinazione e di origine uguali, o diversi per un motivo già nella lista; i flussi delle VPN si seguono dentro i tunnel;
  - la config si copia, si scarica o si salva nel cliente come **versione proposta** dell'apparato, che non diventa mai attuale da sola; le scelte si salvano nel cliente (`migration.json`, anche nell'esportazione); il report va in Excel e in una pagina HTML;
  - per **FortiManager** la stessa config esce in due script CLI: uno per «Policy Package o ADOM Database» (oggetti, servizi, VIP, pool, policy, central NAT) e uno per «Device Database» (interfacce, zone, SD-WAN, VPN, rotte, routing, local-in).
- **Converte uno switch verso un Catalyst 9200/9300 (IOS-XE), un Aruba CX (AOS-CX), un Meraki MS o un FortiSwitch, da solo o gestito da un FortiGate**, nella scheda Migrazione di ogni switch, di qualsiasi marca, compresi i FortiSwitch e gli switch UniFi, Omada e Meraki, che stanno nel file del loro gateway:
  - si scelgono il sistema, la versione (IOS-XE dalla 17.9 alla 17.15, AOS-CX dalla 10.10 alla 10.16, FortiSwitchOS 7.6, FortiOS 7.4 e 7.6 per il FortiGate che lo gestisce), il nome e i **membri dello stack**, ognuno con il suo modello della NetBox devicetype-library e, per un Catalyst o un MS390, il modulo di rete;
  - **più switch vanno sullo stesso nuovo**: si aggiungono dal cliente, e le loro porte vanno dopo quelle del primo. I cavi tra loro, noti dalla mappa, non si portano, perché non servono più. VLAN, ACL e rotte uguali si uniscono; un secondo indirizzo sulla stessa VLAN si segnala e non si porta;
  - l'app **propone dove va ogni porta**: lo stesso numero, gli uplink sugli uplink, quelle non usate per ultime. Una porta si sposta **trascinandola sui frontali**, cliccando prima lei e poi il suo nuovo posto, o dalla tabella; se il nuovo posto è occupato, le due porte si scambiano. Una porta si può anche non portare;
  - nella sezione **Cablaggio**, anche dal pulsante *Pianifica la sostituzione* di uno switch nel suo rack, il nuovo switch **prende il posto del vecchio nel rack** e si vedono i cavi delle prese rilevate sui patch panel, oggi e dopo la migrazione. Le porte possono tenere il loro numero, seguire la **colonna della presa**, così i cavi sono dritti, o essere raggruppate **per VLAN**; la configurazione segue sempre la presa. Si vedono gli incroci prima e dopo e quanti cavi servono per ogni lunghezza. Il rack e l'unità di ogni nuovo switch si possono cambiare, e una presa si sposta trascinandola su un'altra porta o dal suo pannello, che mostra la configurazione della porta nuova. Le lunghezze sono **stimate** dalle unità e dalle colonne, senza il giro nei passacavi; un cavo verso un altro rack non ne ha. Quello "dopo" è un'anteprima: i rack del cliente cambiano solo quando lo dici tu, a lavoro finito;
  - la sezione **Patch list** è la lista per chi sposta i cavi in sede: una riga per cavo, rack per rack, con la presa e la sua etichetta, la porta di oggi, quella nuova, la lunghezza stimata, la VLAN e la descrizione. Ci sono anche i **cavi diretti**, senza presa (firewall, server, access point), con il vicino visto dagli `show`, e i **cavi da togliere**, come quelli tra due vecchi switch. Esce in **PDF** da stampare, con una casella per riga, in **Excel**, e come **pagina per il telefono**: un file HTML solo, da mandare a chi è in sede, dove si spunta ogni cavo. Le spunte restano nel browser di quel telefono e ci sono ancora se la pagina si chiude; il file va aperto nel browser, perché l'anteprima di alcune app (per esempio File su iPhone) non le salva, e in quel caso la pagina lo dice;
  - la sezione **Dopo il cambio** controlla il lavoro. Carica nel cliente gli `show` dei vecchi switch **prima di spegnerli**, e quelli del nuovo a lavoro finito: stato delle porte, tabella MAC e vicini LLDP o CDP. L'app riconosce il file del nuovo switch dal nome, anche quando è lo stesso del vecchio se i nomi delle porte sono diversi; altrimenti lo scegli tu. Per ogni cavo dice se è **arrivato** sulla porta prevista, **su un'altra porta** e quale, **collegato, da controllare** quando la porta è su ma non si sa chi c'è, **non visto** quando prima era su e ora è giù, o **spento anche prima**, con la prova: il vicino o il MAC. Il MAC è un indizio: un PC spostato di ufficio risulta su un'altra porta anche se il cavo è giusto. Elenca anche le porte accese che il piano lascia libere, e va in Excel;
  - a lavoro finito **Aggiorna i rack del cliente** mette il nuovo switch nei rack al posto dei vecchi, con le prese sulle porte nuove. Da quel momento porte e posti del piano sono fissi e da lì non si torna indietro; carica anche la configurazione del nuovo switch, così il rack ne mostra le porte;
  - si traducono VLAN, porte access e trunk, VLAN voce, VLAN nativa, LAG, PoE, porte di accesso STP e BPDU guard, 802.1X e autenticazione MAC, port security, velocità, MTU, interfacce VLAN, relay DHCP, HSRP, VRRP e active gateway, loopback, porta di gestione, VRF, rotte statiche, OSPF, ACL e gruppi di indirizzi;
  - una **coppia vPC o VSX** può diventare una coppia VSX, uno switch alla volta su un Aruba CX che la supporta, con il ruolo e gli indirizzi presi dall'altra metà; oppure i due vanno **su uno stack solo**, dove gli aggregati tornano interi e il gateway virtuale diventa l'indirizzo dello stack;
  - ogni elemento è **tradotto**, **da rivedere**, **non supportato** o **non portato**, sempre con il motivo. Utenti, password, chiavi RADIUS, SNMP, NTP, QoS, spanning tree globale, BGP e route-map non si scrivono: sono nella lista, da rifare a mano;
  - la **verifica** rilegge la config generata come un backup e confronta ogni porta con quella di origine, campo per campo; ciò che cambia per un motivo già nella lista è segnato come spiegato;
  - la config si copia, si scarica o si salva nel cliente come **versione proposta**, le scelte restano nel cliente e il report va in Excel e in una pagina HTML, come per i firewall. La config è stata controllata solo rileggendola con l'app, non su switch veri: provala su quello nuovo prima del cambio;
  - verso un **Meraki** non c'è una config ma le **chiamate della Dashboard API**, in ordine, e uno script Python che le esegue: vedi [Verso un Meraki](#verso-un-meraki);
  - verso un **FortiSwitch** la config è di uno switch **da solo**. Non si mette in stack. ACL, OSPF e porte con un indirizzo sono da rifare a mano. I modelli della serie 100 instradano solo con il processore e non fanno VRRP; VRF e VRRP chiedono la licenza Advanced Features: l'app avvisa. HTTPS e SSH sono aperti solo sull'interfaccia da cui lo switch si gestiva;
  - verso un **FortiSwitch gestito da un FortiGate** ci sono i **comandi per il FortiGate**: porte e VLAN, e se vuoi anche i gateway, con le policy proposte e spente. Vedi [Verso un FortiSwitch gestito da un FortiGate](#verso-un-fortiswitch-gestito-da-un-fortigate).
- **Legge i template CLI di FortiManager**: un template esportato si riconosce dalle variabili `$(nome)`, si legge come una config FortiOS parziale e le righe con le variabili sono segnate nel riepilogo.
- **Legge un FortiManager** ([con l'API](devices.md#fortigate-e-fortimanager-con-lapi)), un ADOM alla volta:
  - la scheda *FortiManager* mostra gli apparati gestiti, con il collegamento e se la configurazione è sincronizzata, i pacchetti di policy e dove sono installati, i template CLI con i comandi, quelli di sistema e SD-WAN, le interfacce normalizzate e i valori diversi per apparato;
  - ogni pacchetto si sceglie in alto, come una VDOM: policy, NAT centrale e oggetti sono nelle schede di sempre, e la pulizia segnala un oggetto non usato solo se non lo usa nessun pacchetto;
  - quando un oggetto ha un valore diverso su qualche apparato, policy e pulizia usano quello comune, e il riepilogo lo segnala;
  - non è un firewall: non sta sulla mappa e non ha il lookup di un flusso, perché non conosce le rotte. Per quello usa le config dei FortiGate, che arrivano con la stessa lettura;
  - gruppi di VIP, profili di sicurezza e blocchi di policy globali non sono ancora letti: restano nel testo originale o non vengono chiesti.

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/fortimanager-dark.png">
    <img src="../img/screenshot/it/fortimanager-light.png" width="720" alt="La scheda FortiManager: tre apparati gestiti, uno non sincronizzato, due pacchetti di policy e i comandi del template CLI SYSLOG">
  </picture>
- **Confronta due versioni** dello stesso apparato, nella scheda Confronto: nel significato, con gli elementi aggiunti, tolti e cambiati campo per campo (policy anche spostate nell'ordine, oggetti, porte, VLAN, rotte, tunnel, ACL voce per voce…), le righe delle due versioni ed export Excel; e nel testo, con le due config affiancate e i pulsanti per passare da una differenza all'altra. Le regole di Check Point si abbinano per UID, anche quando cambiano numero; quelle di Sophos e di Junos per nome, quelle di pfSense e OPNsense per il loro identificativo (tracker o uuid), quelle di EdgeOS per ruleset e numero, anche tra `config.boot` e `show configuration commands`.
- **Legge gli output dei comandi show** di Cisco IOS e IOS-XE, Cisco Nexus, Aruba CX, ArubaOS-Switch, HPE Comware, Aruba Instant, TP-Link JetStream, Ubiquiti EdgeSwitch, Cisco Small Business, Cisco ASA, Juniper SRX, pfSense, OPNsense, Ubiquiti EdgeRouter, gateway UniFi, FortiGate e FortiSwitch, da file singoli o da log di sessione, e li abbina da solo al loro apparato: per hostname, numero di serie o nome del file, con la correzione a mano. Le viste mostrano lo stato reale accanto alla config, e ogni dato porta alla sua riga dello show:
  - **switch**: stato delle porte, vicini CDP e LLDP, PoE, nomi delle VLAN tenute dal VTP e i **MAC dei dispositivi collegati** a ogni porta configurata (con l'IP, se lo switch ha la tabella ARP), con un segno sulle porte configurate senza MAC: forse non sono usate;
  - **FortiGate**: stato delle interfacce e dei tunnel IPsec (anche dial-up), tabella di routing reale, sessioni BGP, health check SD-WAN e membro in uso da ogni regola; i **contatori di utilizzo** delle policy (`diagnose firewall iprope show 100004` seguito dagli ID delle policy), in una colonna Hit delle policy e nel dettaglio di ogni policy: hit, primo e ultimo hit, traffico e hit degli ultimi 8 giorni. Una data scritta prima che l'orologio del FortiGate fosse impostato (anno 2000) è sconosciuta;
  - **Cisco IOS e IOS-XE**: i match di ogni voce delle ACL (`show ip access-lists`), in una colonna Match delle voci; le ACL che IOS-XE crea da solo (`implicit_deny`, `preauth_v4`…) restano fuori;
  - **Cisco Nexus**: `show version`, `show inventory` (il modello esatto), `show vpc`, `show interface status`, `show port-channel summary`, `show mac address-table`, `show ip arp vrf all`, `show cdp neighbors detail` e `show lldp neighbors detail`, per lo stato delle porte e della coppia vPC e i MAC sulle porte. I formati sono da verificare con un output reale;
  - **Aruba CX**: `show version`, `show system` (il modello esatto), `show vsf`, `show vsx brief` e `show vsx status`, `show interface brief`, `show lacp interfaces`, `show vlan`, `show mac-address-table`, `show arp` (anche `all-vrfs`), `show lldp neighbor-info` (anche `detail`) e `show power-over-ethernet brief`, per lo stato delle porte, dello stack e della coppia VSX, il PoE e i MAC sulle porte. I formati sono da verificare con un output reale;
  - **ArubaOS-Switch**: `show version`, `show system`, `show stacking`, `show vsf`, `show interfaces brief`, `show interfaces status`, `show trunks`, `show lacp`, `show vlans`, `show mac-address`, `show arp`, `show ip route`, `show lldp info remote-device` (anche `detail`), `show cdp neighbors detail` e `show power-over-ethernet brief`, per lo stato delle porte, dei LAG e dello stack, il PoE, i MAC sulle porte e i vicini. I formati di `show stacking`, `show vsf`, `show lacp` e `show power-over-ethernet brief` sono da verificare con un output reale;
  - **HPE Comware**: `display version`, `display device manuinfo`, `display irf`, `display interface brief`, `display link-aggregation verbose`, `display vlan brief`, `display vlan all`, `display mac-address`, `display arp`, `display lldp neighbor-information` (`list` e `verbose`), `display poe interface`, `display ip routing-table` e `display bgp peer`, per lo stato delle porte, dei LAG e dello stack, il modello di ogni membro, il PoE, i MAC sulle porte, i vicini e le rotte. I formati di `display irf`, `display device manuinfo` e `display poe interface` sono da verificare con un output reale;
  - **Aruba Instant**: `show version`, `show aps`, `show clients`, `show port status`, `show arp` e `show ip route`, presi su un access point qualsiasi del cluster: vanno con il cluster grazie al nome dell'access point nel prompt. Danno gli access point accesi, con modello, numero di serie, zona, canali e client, e l'elenco dei client Wi-Fi. I formati vengono dalla guida ufficiale dei comandi e sono da verificare con un output reale, soprattutto le colonne della 8.x;
  - **TP-Link JetStream**: `show system-info`, `show interface status`, `show vlan`, `show mac address-table`, `show arp`, `show lldp neighbor-information interface`, `show etherchannel summary`, `show ip route` e `show power inline information interface`. I formati vengono dalle guide ufficiali e sono da verificare con un output reale;
  - **Ubiquiti EdgeSwitch**, col prompt `(nome) #`: `show version`, `show sysinfo`, `show interfaces status all`, `show interfaces description`, `show vlan`, `show mac-addr-table`, `show arp`, `show arp switch`, `show lldp remote-device all` e `detail`, `show port-channel 3/1`, `show ip route` e `show poe status all`. Le interfacce delle VLAN restano con il numero che dà lo switch, come `4/1`. I formati vengono dalla guida ufficiale e sono da verificare con un output reale;
  - **Cisco ASA**: `show version`, `show interface ip brief`, `show route` e `show crypto ipsec sa`, per lo stato delle interfacce, la tabella di routing reale e i tunnel;
  - **Juniper SRX**, con il prompt `utente@host>`: `show version`, `show chassis hardware`, `show interfaces terse`, `show route` (la tabella `inet.0`), `show security ipsec security-associations detail` (il `detail` dà il nome della VPN di ogni tunnel), `show bgp summary`, `show lldp neighbors` e `show arp no-resolve`. Il `show configuration` in una sessione è la config dello SRX, non uno show;
  - **pfSense e OPNsense**, dalla shell (opzione 8 della console, o SSH) col prompt `[2.7.2-RELEASE][admin@host]/root:` di pfSense o `root@host:~ #` di OPNsense: `cat /etc/version` o `opnsense-version`, `ifconfig`, `netstat -rn`, `swanctl --list-sas` (il tunnel si riconosce anche dal nome che gli dà strongSwan: `con1` su pfSense, l'uuid della connessione su OPNsense) e `arp -an`. I formati sono da verificare con un output reale;
  - **Ubiquiti EdgeRouter**, col prompt `utente@host:~$`: `show version` (versione, modello e numero di serie), `show interfaces`, `show ip route`, `show vpn ipsec sa` (il tunnel si riconosce dal nome che gli dà EdgeOS, come `peer-203.0.113.2-tunnel-vti`) e `show arp`. I formati sono da verificare con un output reale;
  - **gateway UniFi**, con SSH: il file di stato di `ubios-udapi-server` (`cat /data/udapi-config/ubios-udapi-server/ubios-udapi-server.state`), cioè la config che il gateway usa davvero, salvato in un file. Da solo dà le porte, gli indirizzi e le rotte del gateway; caricato con il backup si unisce al suo gateway per hostname, e le reti e le rotte che i due non hanno uguali diventano problemi del gateway (l'invio della config non è riuscito, o una modifica è stata fatta a mano sul gateway). I nomi dei campi sono da verificare con un file reale;
  - **FortiSwitch**: dallo switch stesso, stato delle porte, tabella MAC, vicini LLDP e PoE (`diagnose switch physical-ports summary`, `diagnose switch mac-address list`, `get switch lldp neighbors-summary` o `neighbors-detail`, `get switch poe inline-status`);
  - **FortiSwitch gestiti**: dallo show del FortiGate lo stato di ogni switch, i MAC sulle sue porte, vicini LLDP e PoE di ogni switch (`execute switch-controller get-conn-status`, `diagnose switch-controller switch-info mac-table`, `lldp` e `poe`), con lo stesso segno sulle porte configurate senza MAC; gli show presi su uno switch gestito vanno con lui, per hostname o numero di serie. I formati dei comandi dei FortiSwitch sono da verificare con un output reale.
- **Mette insieme gli apparati di un cliente nella mappa dell'infrastruttura**, che si apre dall'elenco a sinistra, sopra gli apparati raggruppati per sito:
  - i siti vengono dalla location SNMP, dal codice nell'hostname (FGT-BR1, SW-BR1-ACC) o dai cavi;
  - i collegamenti: cavi e LAG dai vicini LLDP e CDP o dalle descrizioni delle porte, subnet condivise, uscite Internet, tunnel IPsec (anche verso hub dial-up), sessioni BGP (anche nei `neighbor-range` dell'hub), adiacenze OSPF e scorciatoie ADVPN viste negli show; ognuno dice se è **verificato** da uno show o **dedotto** dalla config;
  - i FortiSwitch gestiti, collegati al loro FortiGate con la FortiLink, i due switch di una coppia MCLAG uniti dall'ICL, i due Nexus di una coppia vPC uniti dal peer-link, i due Aruba CX di una coppia VSX uniti dall'ISL, e i FortiAP come un gruppo sotto il FortiGate; gli switch e gli access point UniFi e Omada, collegati dall'uplink che vede il controller anche senza LLDP; quelli di Meraki, collegati dai vicini che ogni apparato vede; le reti Meraki unite dall'AutoVPN, con lo stato del tunnel; gli access point AOS 10 di un sito di Aruba Central, con un cavo ognuno verso la porta dello switch che vede Central; gli access point di un cluster Aruba Instant, come gruppo sotto il loro virtual controller, con un cavo per ognuno dalla porta del suo switch, da LLDP o dalla descrizione della porta;
  - livelli che si accendono e si spengono; il clic su un collegamento mostra i due lati affiancati, parametro per parametro, con i pulsanti che aprono la config o lo show alla riga, e il clic su un apparato apre le sue viste;
  - con gli show, lo stato reale dei due lati: porte, tunnel, sessioni BGP, health check SD-WAN;
  - sotto la mappa, l'elenco dei collegamenti con filtro ed export Excel; nelle viste di ogni apparato, l'altro estremo di porte, tunnel e sessioni BGP porta all'altro apparato;
  - dal pulsante **Siti** si sceglie quali siti vedere: un sito nascosto sparisce con i suoi collegamenti (sotto la mappa un avviso dice quanti ne restano fuori), un sito chiuso diventa un solo riquadro con il numero di apparati e di problemi, e i collegamenti verso gli altri siti partono da lui. Un sito si chiude anche dal suo riquadro sulla mappa e si riapre con un doppio clic; la scelta resta salvata per ogni cliente. Quando un collegamento, un problema o un percorso passa da un sito nascosto o chiuso, il sito si riapre da solo.
- **Controlla gli apparati di un cliente a vicenda** e segnala quello che non torna, con la gravità (errore, avviso, informazione), il perché, come sistemarlo e le righe dei due lati:
  - tunnel IPsec (versione IKE, autenticazione, proposte e gruppi DH, selettori, PFS, ruoli ADVPN), sessioni BGP (AS, neighbor, sessione giù), trunk (modalità, VLAN nativa e permesse), LAG, coppie vPC (dominio, keepalive, peer-link, vPC su un solo switch, modalità, VLAN e gateway virtuali diversi tra i due, stato di `show vpc`) e VSX (gli stessi controlli, con il MAC di sistema, il ruolo e il MAC dell'active gateway), MTU, le VLAN delle reti Wi-Fi di un cluster Aruba Instant che mancano sulla porta dello switch di un access point, OSPF, IP duplicati e subnet sovrapposte tra siti, rotte annunciate che mancano nella tabella di routing, descrizioni in contrasto con LLDP e CDP, porte con LLDP e CDP spenti, ADVPN, porte di un FortiSwitch gestito impostate in modo diverso dal FortiGate e nella config dello switch (VLAN, porta accesa o spenta), reti e rotte statiche di un gateway UniFi diverse tra il backup e il file di stato;
  - un valore che viene da un default non ancora confermato non dà mai errore, ma un avviso "da verificare";
  - i problemi sono segnati sulla mappa, sugli apparati e sui collegamenti, elencati sotto la mappa (con export Excel), nel dettaglio di ogni collegamento con i valori che non tornano colorati, e nel riepilogo di ogni apparato.
- **Mostra la VPN del cliente**: tutti i tunnel con i due estremi, il tipo, lo stato e l'esito del confronto ("9 parametri coerenti", "2 incoerenze", "un solo lato"); per ADVPN ruoli, controlli e, per ogni coppia di filiali, se la scorciatoia è attiva, possibile o no, e perché.
- **Trova il gateway di una VLAN** anche su un altro apparato, seguendo i trunk: nella vista VLAN di uno switch di accesso compare il FortiGate o il centro stella che fa da gateway, con il percorso.
- **Si corregge a mano**, e le modifiche restano nel cliente, in `map.json`, senza mai toccare le config:
  - apparati e nodi si spostano trascinandoli; i siti si rinominano e si uniscono, e un apparato si sposta in un altro sito;
  - si aggiungono nodi senza config (un router del provider, un NAS) e collegamenti da porta a porta: cavi, LAG, WAN private;
  - i collegamenti dedotti si confermano, si scartano (e si ripristinano) o si correggono;
  - un collegamento a mano verso un apparato che non c'è più resta, ed è segnalato;
  - senza un cliente aperto le modifiche restano nella scheda, e vanno nel cliente con i file.
- **Ha una pagina per ogni sito**, che si apre dal nome del sito nell'elenco a sinistra, dal suo riquadro sulla mappa o dal pulsante Siti. Ha quattro schede:
  - **Mappa**: il sito da solo, con le stesse posizioni della mappa del cliente; gli altri siti con cui parla sono riquadri chiusi, e da lì si apre la loro pagina;
  - **Rack**: i rack del sito;
  - **Hardware**: l'elenco di quello che c'è nel sito (apparati, nodi aggiunti a mano, elementi generici dei rack) con tipo, modello, sistema, rack e problemi. Gli apparati si spuntano e si spostano insieme in un altro sito, e un nodo senza config si aggiunge già nel sito. Gli apparati senza un sito sono in cima, da assegnare uno per uno o tutti insieme. Un apparato spostato che è ancora in un rack del vecchio sito è segnalato, sia qui che nei rack, con i pulsanti per toglierlo dal rack o riportarlo nel suo sito;
  - **Problemi**: solo quelli del sito, che aprono la mappa sul punto.
- **Esporta la mappa** in draw.io, da ritoccare, e come immagine PNG o SVG, con i livelli accesi.
- **Compone i rack del cliente**, nella vista Rack sotto la mappa nell'elenco a sinistra: ogni sito ha uno o più rack, e le modifiche restano nel cliente, in `rack.json`, senza mai toccare le config:
  - nelle loro unità vanno gli apparati del cliente, anche i FortiSwitch gestiti dal FortiGate e ogni membro di uno stack, ed elementi generici: patch panel da 24 o 48 prese, passacavi, mensole, UPS, PDU, pannelli ciechi. Un elemento va solo dove c'è posto: mai fuori dal rack né sopra un altro;
  - i frontali sono disegnati dalle porte della config, con i colori delle VLAN come nel pannello porte, i trunk a righe, le porte spente e il PoE; cliccando una porta si apre l'apparato su quella porta;
  - quando il modello è nella [NetBox devicetype-library](https://github.com/netbox-community/devicetype-library) (FortiGate, FortiWiFi, FortiSwitch, Catalyst 2960X, 3850, 9200 e 9300, Small Business 250, 350, 550X, 1200 e 1300, ASA 5500 e 5500-X, Firepower da 1000 a 4200, Nexus, Aruba CX, Aruba da 2530 a 3810M e ProCurve, HPE FlexNetwork e FlexFabric), il frontale ha tutte le porte del modello, anche quelle che la config non usa (vuote, con il bordo tratteggiato), le gabbie SFP e QSFP, la porta di gestione e la console a parte; il pannello a lato dice quale modello della libreria è stato usato. Le porte della config che il modello non ha sono segnalate, perché di solito vuol dire un modello sbagliato; quelle dei moduli di rete (per esempio gli uplink di un Catalyst 9300) no. La libreria non dice dove sta ogni porta: la disposizione è quella tipica, dispari sopra e pari sotto. I dati della libreria sono nell'app: niente viene scaricato;
  - un elemento si aggiunge cliccando un'unità libera, oppure dall'elenco degli apparati del sito non ancora in un rack; le unità dei modelli della libreria e dei modelli tipici sono note, le altre le indichi a mano;
  - gli elementi si spostano trascinandoli o con le frecce; etichetta, note, altezza e membro dello stack si cambiano nel pannello a lato;
  - un apparato che non è più tra le config resta al suo posto, ed è segnalato;
  - ogni **presa di un patch panel** si collega a una porta di uno switch, o si segna libera, e ha un nome e una nota; un clic sulla presa la apre. L'app propone la porta, dalle descrizioni delle porte (il nome della presa, il patch panel e il suo numero, lo stesso numero in fondo) o dall'ordine con lo switch più vicino nel rack: sono solo ipotesi, mai prese senza una conferma, una per una o tutte insieme, e qualsiasi porta del cliente si può scegliere a mano. Della porta collegata o proposta si vede quello che vedono le show: VLAN, stato, indirizzi MAC con il loro IP, vicini LLDP/CDP e PoE. Le prese si numerano in sequenza (PDL-201, PDL-202…); due prese sulla stessa porta, o una porta che non c'è, sono segnalate;
  - il **rilievo si fa anche davanti al rack**, dal telefono, con *Rilievo sul posto* nella vista Rack o *Rilievo delle prese* nella barra a sinistra, sotto i rack. La pagina mostra un patch panel e una presa alla volta, con i pulsanti grandi: si conferma la porta proposta, se ne sceglie un'altra o si segna la presa libera, e si passa da sola alla prossima da rilevare. Le prese sono le stesse della vista Rack:
    - **sul [server per il team](server.md)** *Rilievo sul posto* mostra un codice QR: inquadralo con il telefono ed entra con il tuo utente. **Sul PC** l'app risponde solo al PC stesso, quindi la pagina si apre lì: va bene con un portatile davanti al rack;
    - chi può modificare il cliente può anche **riconoscere le porte staccando i cavi**: scegli gli switch da seguire, stacca un cavo e la porta che si spegne compare sulla pagina dopo qualche secondo. Come funziona e con quali apparati è in [Leggere dagli apparati](devices.md#riconoscere-le-porte-staccando-i-cavi);
  - le **prese già documentate si importano** da un file, con *Importa › Prese da un file* (*Importa prese*, senza un cliente aperto). Il file riempie i patch panel che sono nei rack, non li crea, e non esce dal PC:
    - **Excel o CSV**: il modello Excel da scaricare ha una riga per ogni presa dei rack, con quello che si sa già. Va bene anche il foglio di un installatore: le colonne sito, rack, patch panel, presa, nome, apparato, porta, libera e nota si trovano dal nome, in italiano o in inglese, in qualsiasi ordine e anche sotto un titolo. Servono solo patch panel e presa. Vanno bene i nomi corti delle porte (`Gi1/0/5`), e una cella vuota non cancella niente;
    - **NetBox**: il CSV di *Export → All Data* di front port, rear port e cavi, un file solo o tutti insieme, con le intestazioni in inglese o in italiano. Il patch panel è il dispositivo con lo stesso nome della sua etichetta nel rack, e la presa è il numero nel nome della porta. La porta dello switch è all'altro capo del cavo della front port, il nome della presa è l'etichetta della front port o della sua rear port. Una presa senza cavo non si segna libera. I formati vengono dal codice di NetBox (3.4, 3.7, 4.2 e quello attuale) e sono da verificare con un'esportazione reale;
    - **prima di confermare** si vedono le prese nuove, quelle che cambiano, con quello che avevano, e le righe che non tornano, con la riga e il motivo: un rack, un patch panel, una presa, un apparato o una porta che non c'è, la stessa presa o la stessa porta due volte, una porta che Excel ha trasformato in una data. Se non torna solo la porta, il nome e la nota si importano lo stesso. Con un interruttore le prese già compilate restano come sono;
  - **rack e prese si leggono da NetBox** con la sua API, con *Importa › Rack e prese da NetBox*: l'app crea i rack e i patch panel che mancano, mette ogni cosa nella sua unità e collega le prese. Prima di confermare vedi cosa cambia, e ciò che è solo nell'app resta. Come si fa è in [Leggere da NetBox](netbox.md);
  - ogni rack si esporta come immagine PNG o SVG;
  - senza un cliente aperto i rack restano nella scheda, e vanno nel cliente con i file.
- **Esporta in Excel**, con il file creato nel browser:
  - ogni apparato, con un foglio per vista: porte, VLAN, ACL, routing e MAC degli switch; interfacce e VLAN del FortiGate, e policy, oggetti, routing, VPN e SD-WAN di ogni VDOM. Con gli show c'è anche lo stato reale;
  - ogni tabella, così come è filtrata e ordinata, con il pulsante accanto al filtro.
- **Crea il report del cliente**, dal menu del cliente: una sola pagina HTML da consegnare, o da stampare in PDF dal browser (A4 orizzontale), senza bisogno dell'app per leggerla:
  - si scelgono i siti e le sezioni: mappa di tutta la rete e di ogni sito, hardware, collegamenti e VPN, rack e prese, viste di ogni apparato, regole. Lo stato letto dagli apparati e i problemi si aggiungono solo se li chiedi;
  - le tabelle sono quelle dell'Excel di ogni apparato; password, chiavi e community non ci sono. Descrive comunque la rete del cliente: trattalo come le sue config;
  - con molti apparati e tutte le regole è lungo: per il cliente di esempio, con 19 siti, sono quasi 200 pagine.
- **Indica i valori di default**: quello che la config non scrive ma l'apparato usa è in corsivo, e i default ancora da confermare su apparati reali sono segnati "da verificare".
- **Mostra la config originale** con evidenziazione, blocchi piegabili, numeri di riga, ricerca e una struttura navigabile: blocchi `config`, VDOM, interfacce, banner… Per gli apparati letti, i nomi portano alla loro definizione, le righe non interpretate sono evidenziate e da ogni elemento delle viste si salta alle sue righe.
- **Copre i segreti a schermo**, per quando lo condividi: password, chiavi e community SNMP, anche cifrate, sono dei pallini nella config e nel confronto nel testo. Un clic ne scopre uno, *Mostra segreti* li scopre tutti finché non ricarichi la pagina. Cambia solo ciò che si vede: copiando dalla config, o scaricandola, hai sempre l'originale. Un formato che l'app non conosce può sfuggire: prima di condividere lo schermo dai un'occhiata.
- **Non modifica mai le config**: il testo si copia o si scarica identico al file, byte per byte, anche con i fine riga di Windows.
- **Legge la config dentro un log di sessione**: se in una sessione SSH ci sono la config intera (`show running-config`, `display current-configuration` su Comware, `show configuration` su Junos ed EdgeOS, `show` su FortiOS) e altri comandi, il file è la config dell'apparato, letta solo sulle sue righe, e gli altri comandi sono i suoi show. Il pannello del riconoscimento dice da che riga a che riga va la config; con più config nello stesso log vale l'ultima. Una parte della config (`show running-config interface 1/1/1`) resta tra gli show. Il prompt `host#` non basta per dire la marca: la dice il contenuto, per esempio `!Version AOS-CX` o l'intestazione `AOS-CX` di `show version`.
- **Legge gli apparati via SSH o con la loro API**: gli apparati del cliente (Cisco, Fortinet, HPE Aruba, Juniper, Check Point, pfSense, OPNsense, Ubiquiti e TP-Link) si leggono dall'app, uno o tutti insieme, solo in lettura; il log arriva nel cliente come nuova versione. Vedi [Leggere dagli apparati](devices.md).
- **Legge anche le config copiate da un terminale**: se una sessione SSH ha tagliato le righe lunghe di un FortiGate alla larghezza della finestra, l'app riconosce il taglio e legge ogni riga insieme alla sua continuazione. Il testo resta quello del file; la vista della config segnala il primo punto ricomposto.
- **Segnala i file che non si possono leggere**: binari, vuoti, archivi danneggiati o protetti da password, backup FortiGate cifrati.
- Interfaccia in **italiano e inglese**, a scelta.
- Tema **chiaro, scuro o come il sistema**, a scelta. La scelta resta salvata nel browser.

## Verso un Meraki

Uno switch Meraki non ha un file di configurazione: tutto sta sul pannello. Se come nuovo switch scegli *Meraki MS*, la sezione *Configurazione* mostra le **chiamate della Dashboard API**, nell'ordine in cui servono: nomi, stack, porte, aggregati, interfacce, rotte, ACL, indirizzo di gestione. **L'app non le esegue**: *Scarica lo script* dà un file Python 3, senza altro da installare, che lanci dal tuo computer.

1. Sul pannello metti il nuovo switch nella sua rete. Se ci sono porte con 802.1X crea anche le **policy di accesso**, con i loro server RADIUS: lo script ha bisogno del loro numero e senza non parte, così una porta protetta non resta aperta.
2. Lancia lo script senza opzioni: **mostra** soltanto le chiamate e non parla con nessuno.
3. Lancialo con `--apply`. La chiave API deve poter scrivere; si digita quando lo script la chiede, o si legge da `MERAKI_DASHBOARD_API_KEY`. Non è mai nello script, in ciò che stampa o nei file che salva.

```bash
python3 SW-ESEMPIO.py --apply --network L_1234 --serial Q2XX-XXXX-XXXX
```

| Opzione | A cosa serve |
|---|---|
| `--serial` | Il numero di serie dello switch; in uno stack una volta per ogni membro, in ordine |
| `--set NOME=VALORE` | Gli altri nomi tra parentesi graffe, per esempio `--set policyDot1x=1` o `--set dns=192.0.2.53` |
| `--region` | `canada`, `china`, `india` o `us-gov`; senza, la Dashboard mondiale |
| `--replace` | Sostituisce l'ACL e le impostazioni OSPF che la rete ha già. Senza, lo script si ferma, perché valgono per tutti gli switch della rete |
| `--start N` | Riprende da una chiamata, dopo un errore |
| `--yes` | Non chiede conferma prima di scrivere |

Prima di scrivere lo script controlla che modelli e porte siano quelli giusti, e salva com'era in un file `before-….json`. Si ferma al primo errore e dice come riprendere.

## Verso un FortiSwitch gestito da un FortiGate

Un FortiSwitch collegato in FortiLink prende tutto dal FortiGate. Se come nuovo sistema scegli *FortiSwitch gestito da FortiGate*, la sezione *Comandi* mostra **i comandi da incollare sul FortiGate**, non sullo switch. **L'app non li esegue** e non si collega al FortiGate.

Le scelte sono tre:

| Scelta | Che cosa cambia |
|---|---|
| **FortiGate che lo gestisce** | Un FortiGate del cliente, con la sua config caricata. L'app usa la sua interfaccia FortiLink, le VLAN, gli oggetti e i nomi che ha già, e avvisa se qualcosa si scontra. Senza, valgono i nomi di base |
| **Numero di serie** | Facoltativo. Senza, nei comandi c'è `CHANGE-ME-SERIAL`, da sostituire prima di incollare |
| **Porta i gateway sul FortiGate** | Spenta di base: si portano solo **porte e VLAN**, e il gateway resta sul vecchio switch. Accesa, passano sul FortiGate anche gli indirizzi delle VLAN, il relay DHCP e le rotte statiche |

Con i gateway sul FortiGate, il traffico tra le VLAN passa solo se una policy lo permette. L'app **propone le policy dalle ACL** dello switch, una per riga e nello stesso ordine, **tutte spente**: niente si apre da solo. Le righe che servivano solo alle risposte non diventano policy, perché il FortiGate le lascia passare da sé. Per le VLAN senza ACL in ingresso l'app non propone niente e lo dice: sul vecchio switch passavano ovunque.

1. Fai un **backup del FortiGate**.
2. Leggi gli avvisi e l'elenco *Elementi*, poi scrivi i segnaposto `CHANGE-ME`: il numero di serie e, con 802.1X, il gruppo di utenti con i server RADIUS.
3. Incolla i comandi nella CLI, o caricali come script. Con più VDOM entra prima in quella scritta in cima.
4. Se lo switch è già stato usato, riportalo ai valori di fabbrica. Poi collegalo alla porta FortiLink.
5. Se sposti i gateway, spegnili sul vecchio switch nello stesso momento: due apparati con lo stesso indirizzo non funzionano.
6. Controlla le policy e accendile tu. Il FortiGate le mette in fondo al suo elenco: guarda che prima non ce ne sia una più larga.

Da sapere:

- la porta del cavo verso il FortiGate, nota dalla mappa, non si scrive: FortiLink la configura da solo;
- la rotta predefinita non si porta, perché il FortiGate ha la sua. OSPF, BGP e policy routing sono da rifare a mano, e un indirizzo che il FortiGate ha già non si cambia;
- le ACL sulle porte, l'MTU e i ruoli di 802.1X non hanno un equivalente semplice: sono nell'elenco, da rifare;
- dove una porta ha un elenco di VLAN con il tag, l'elenco sostituisce quello di base, che contiene la VLAN `quarantine`: se usi la quarantena, aggiungila;
- la **verifica** rilegge i comandi come parte della config di un FortiGate e confronta porte, VLAN, indirizzi, rotte e policy. I comandi non sono stati provati su apparati veri: provali prima su un FortiGate di prova, o fuori orario.

Ciò che un Meraki non ha è nella sezione *Elementi* con il motivo: nomi delle VLAN, VRF, loopback, porte con un indirizzo, distanza delle rotte, rotte che scartano, ACL in uscita e sulle porte, velocità fissa. Alcune cose funzionano in un altro modo:

- **ACL**: ce n'è una per tutta la rete, per il traffico in ingresso, e **non tiene lo stato**. Le liste in ingresso delle VLAN diventano le sue righe, ognuna con la sua VLAN; controlla le risposte e il DHCP prima di caricarla. MS390 e Catalyst gestiti da Meraki non guardano la VLAN di una riga;
- **indirizzi**: uno switch che instrada ha le sue interfacce VLAN, a partire da quella del gateway predefinito; uno solo gestito ha l'indirizzo di gestione, nell'ultima chiamata. Quella chiamata si salta senza `--set dns=…`, e allora resta l'indirizzo che c'è;
- **aggregati**: solo LACP, da 2 a 8 porte. Se quello vecchio era statico, cambia anche l'altro capo;
- **modelli piccoli**: la documentazione non dice se MS120, MS125 e MS130 instradano. L'app avvisa: controlla prima di sceglierne uno.

Per la verifica **dopo il cambio** carica la lettura della rete Meraki ([con l'API](devices.md#meraki-con-lapi)): il nuovo switch è tra i file da scegliere.

Le chiamate sono state controllate applicandole a una rete vuota e rileggendola con l'app, e lo script contro un server finto, non su una Dashboard vera: provali prima su una rete di prova.

## Schermate

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/flow-lookup-dark.png">
    <img src="../img/screenshot/it/flow-lookup-light.png" width="720" alt="Un flusso provato sulle policy del FortiGate di sede: la posta da Internet passa dal VIP al server interno, e per ogni policy prima di quella che decide c'è il motivo per cui non corrisponde">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/asa-nat-dark.png">
    <img src="../img/screenshot/it/asa-nat-light.png" width="720" alt="Le regole NAT dell'ASA della filiale 4 nell'ordine reale: il twice NAT identity verso la sede, il NAT statico del server web della DMZ e il PAT sull'interfaccia outside">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/checkpoint-dark.png">
    <img src="../img/screenshot/it/checkpoint-light.png" width="720" alt="Le regole del gateway Check Point della filiale 5 nei loro layer: la regola 6 apre il layer in linea Ospiti, con le regole 6.1 e 6.2, e il dettaglio della regola">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/sophos-dark.png">
    <img src="../img/screenshot/it/sophos-light.png" width="720" alt="Le regole NAT del Sophos della filiale 6: il NAT degli ospiti legato alla loro regola firewall, il no-NAT verso la sede, il DNAT del server web e il MASQ su Port2">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/juniper-dark.png">
    <img src="../img/screenshot/it/juniper-light.png" width="720" alt="Un flusso da Internet al server web dell'SRX della filiale 7: il NAT di destinazione porta l'indirizzo a 10.27.30.10 e la porta da 443 a 8443, poi decide la policy Web-da-Internet della coppia di zone untrust e dmz">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/pfsense-dark.png">
    <img src="../img/screenshot/it/pfsense-light.png" width="720" alt="Un flusso dagli ospiti della filiale 8 verso la posta di Internet sul pfSense: le regole automatiche non corrispondono, decide la regola floating Niente posta diretta da ospiti e DMZ">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/edgeos-dark.png">
    <img src="../img/screenshot/it/edgeos-light.png" width="720" alt="Un flusso dagli ospiti della filiale 10 verso l'SSH dell'EdgeRouter: le regole DNS e DHCP del ruleset local GUEST_LOCAL non corrispondono, decide la sua default-action">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/unifi-dark.png">
    <img src="../img/screenshot/it/unifi-light.png" width="720" alt="Un flusso dagli uffici della filiale 11 verso il server web sul gateway UniFi: decide la policy tra le zone Internal e Server, prima di quelle predefinite">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/omada-dark.png">
    <img src="../img/screenshot/it/omada-light.png" width="720" alt="Un flusso SSH dagli uffici della filiale 13 verso un server su una rete Omada: lo blocca una regola degli switch, prima di arrivare al gateway">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/meraki-dark.png">
    <img src="../img/screenshot/it/meraki-light.png" width="720" alt="Un flusso dagli uffici della filiale 14 verso le condivisioni della 15, due reti Meraki unite dall'AutoVPN: lo blocca una regola della VPN">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/nexus-dark.png">
    <img src="../img/screenshot/it/nexus-light.png" width="720" alt="La coppia vPC di due Nexus nel datacenter: dominio, peer-link e keepalive con il loro stato, i vPC con le porte dei due switch affiancate e i problemi trovati tra i due">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/vsx-dark.png">
    <img src="../img/screenshot/it/vsx-light.png" width="720" alt="La coppia VSX di due Aruba CX nello stabilimento: MAC di sistema, ISL e keepalive con il loro stato, i LAG multi-chassis con le porte dei due switch affiancate e i problemi trovati tra i due">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/arubaos-dark.png">
    <img src="../img/screenshot/it/arubaos-light.png" width="720" alt="Le porte di uno stack di due Aruba 2930F nella filiale 4: i frontali dei due membri con le VLAN prese dagli elenchi della config, e il dettaglio di una porta con 802.1X, VLAN voce e il telefono trovato da LLDP">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/comware-dark.png">
    <img src="../img/screenshot/it/comware-light.png" width="720" alt="Le porte di uno stack IRF di due HPE 5130 nella filiale 5: i frontali dei due membri con le loro VLAN, e il dettaglio della porta della reception con il telefono, la VLAN voce e il PoE">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/instant-dark.png">
    <img src="../img/screenshot/it/instant-light.png" width="720" alt="La vista Wi-Fi del cluster Aruba Instant della filiale 5: gli SSID con sicurezza, VLAN, banda e zona, gli access point con gli SSID della loro zona e il loro stato, e i client collegati">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/central-dark.png">
    <img src="../img/screenshot/it/central-light.png" width="720" alt="La vista Wi-Fi di un sito di Aruba Central: gli SSID con sicurezza, VLAN e banda, quello degli ospiti nel tunnel verso un gateway, e gli access point AOS 10 con le reti di ognuno e la porta dello switch a cui sono collegati">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/jetstream-dark.png">
    <img src="../img/screenshot/it/jetstream-light.png" width="720" alt="Le porte di un TP-Link T2600G-52TS nella filiale 7: il frontale con la VLAN di ogni porta, e il dettaglio della porta della reception con la VLAN voce, l'802.1X e lo stato reale">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/edgeswitch-dark.png">
    <img src="../img/screenshot/it/edgeswitch-light.png" width="720" alt="Le porte di un Ubiquiti EdgeSwitch 24 nella filiale 10: il frontale con la VLAN di ogni porta, anche di quelle che la config non scrive, e il dettaglio di una porta con telefono, 802.1X e stato reale">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/migration-dark.png">
    <img src="../img/screenshot/it/migration-light.png" width="720" alt="La conversione dell'ASA della filiale 4 verso un FortiGate 100F: gli elementi con il loro stato e il perché, e il suggerimento di non portare quelli che la pulizia dice inutili">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/switch-migration-dark.png">
    <img src="../img/screenshot/it/switch-migration-light.png" width="720" alt="Due switch della filiale 7 su uno stack di due Aruba 6300M: i frontali degli switch di origine e del nuovo, con il colore della VLAN di ogni porta, e la tabella di dove va ogni porta">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/switch-cabling-dark.png">
    <img src="../img/screenshot/it/switch-cabling-light.png" width="720" alt="Il rack della filiale 7 dopo la migrazione: cavi dritti dai due patch panel ai due Aruba 6300M, colorati per VLAN, con gli incroci prima e dopo, le lunghezze dei cavi e il pannello di una presa con la configurazione della sua porta nuova">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/switch-patch-phone-dark.png">
    <img src="../img/screenshot/it/switch-patch-phone-light.png" width="300" alt="La patch list sul telefono: due cavi su 41 già fatti, poi ogni presa con la sua etichetta, la porta di oggi, quella nuova, la lunghezza e la VLAN">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/switch-meraki-dark.png">
    <img src="../img/screenshot/it/switch-meraki-light.png" width="720" alt="La conversione di un Catalyst verso un Meraki MS: che cosa fa lo script e le chiamate della Dashboard API, porta per porta">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/switch-fortilink-dark.png">
    <img src="../img/screenshot/it/switch-fortilink-light.png" width="720" alt="La conversione di un Aruba CX verso un FortiSwitch gestito dal FortiGate del campus: la scelta del FortiGate, il numero di serie, i gateway da portare, gli avvisi e i comandi da incollare">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/switch-arrival-dark.png">
    <img src="../img/screenshot/it/switch-arrival-light.png" width="720" alt="La verifica dopo il cambio: undici cavi arrivati, uno su un'altra porta, uno non visto, quattro da controllare, con la porta prevista, quella dove è stato visto e la prova">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/path-dark.png">
    <img src="../img/screenshot/it/path-light.png" width="720" alt="Un flusso tra le sedi sulla mappa del cliente di esempio: dalla filiale 1 al server di posta della sede, sui due tunnel dell'overlay, andata e ritorno, con la strada accesa sulla mappa">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/path-proposal-dark.png">
    <img src="../img/screenshot/it/path-proposal-light.png" width="720" alt="Un flusso tra le sedi con la versione proposta della filiale 4: il FortiGate convertito dall'ASA al posto di quello attuale, con i passaggi segnati come proposta e il tunnel verso la sede da verificare per la chiave segnaposto">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/cleanup-dark.png">
    <img src="../img/screenshot/it/cleanup-light.png" width="720" alt="Il report di pulizia del FortiGate del datacenter: una policy di deny oscurata da quella prima, una policy ridondante, oggetti duplicati e non usati, e i comandi che leggono i contatori di utilizzo">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/compare-dark.png">
    <img src="../img/screenshot/it/compare-light.png" width="720" alt="Il confronto tra due versioni del centro stella: porte di riserva diventate prese, un nuovo LAG e il cambio di rack, con il dettaglio di una porta">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/map-dark.png">
    <img src="../img/screenshot/it/map-light.png" width="720" alt="La mappa del cliente di esempio con i problemi segnati, e il dettaglio del LAG tra SW-HQ-ACC3 e il centro stella, dove i protocolli dei due lati non si accordano">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/map-manual-dark.png">
    <img src="../img/screenshot/it/map-manual-light.png" width="720" alt="La mappa del cliente di esempio con i collegamenti aggiunti a mano: quello verso lo switch del vecchio magazzino, che non c'è più, è segnalato">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/map-sites-collapsed-dark.png">
    <img src="../img/screenshot/it/map-sites-collapsed-light.png" width="720" alt="La mappa del cliente di esempio con le filiali chiuse: ogni filiale è un riquadro con il numero di apparati e di problemi, e i tunnel verso la sede partono da lì">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/site-map-dark.png">
    <img src="../img/screenshot/it/site-map-light.png" width="720" alt="La pagina della filiale 1 del cliente di esempio: la mappa del sito, con la sede e la filiale 2 come riquadri chiusi">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/site-hardware-dark.png">
    <img src="../img/screenshot/it/site-hardware-light.png" width="720" alt="L'hardware della sede del cliente di esempio: apparati, nodi ed elementi dei rack con modello, rack e problemi, e uno switch spuntato da spostare in un altro sito">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/vpn-dark.png">
    <img src="../img/screenshot/it/vpn-light.png" width="720" alt="La vista VPN del cliente di esempio: i tunnel con l'esito del confronto, e il dettaglio del tunnel WAN2 della filiale 2, senza proposte e gruppi DH in comune con l'hub">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/rack-dark.png">
    <img src="../img/screenshot/it/rack-light.png" width="720" alt="Il rack del CED della sede di esempio: patch panel, passacavi, i tre membri dello stack del centro stella e il FortiGate con le porte colorate per VLAN, mensola e pannello cieco, con il dettaglio del FortiGate">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/sockets-dark.png">
    <img src="../img/screenshot/it/sockets-light.png" width="720" alt="Il rack della filiale 1: la prima presa del patch panel collegata a una porta dello switch, con la VLAN, gli indirizzi MAC e il telefono PoE che le show vedono lì; le prese ancora da rilevare sono tratteggiate">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/survey-dark.png">
    <img src="../img/screenshot/it/survey-light.png" width="300" alt="Il rilievo sul telefono: le prese del patch panel della filiale 1, lo switch seguito e la porta che si è spenta staccando il cavo della presa 5, con il pulsante per confermarla">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/sockets-import-dark.png">
    <img src="../img/screenshot/it/sockets-import-light.png" width="720" alt="L'importazione delle prese della filiale 1 dal foglio dell'installatore: le righe che non tornano, con il motivo, e le prese che cambiano, con la porta che avevano">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/netbox-dark.png">
    <img src="../img/screenshot/it/netbox-light.png" width="720" alt="L'importazione da NetBox: il sito dell'app per ogni sito di NetBox, ciò che non entra nei rack, i rack e gli apparati nuovi con le loro unità, e le prese con la porta all'altro capo del cavo">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/cisco-dark.png">
    <img src="../img/screenshot/it/cisco-light.png" width="720" alt="Il pannello delle porte di uno stack Catalyst 9300, con il dettaglio di un uplink in port-channel">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/status-dark.png">
    <img src="../img/screenshot/it/status-light.png" width="720" alt="Lo stesso stack con gli show caricati: stato reale sulle porte, segno sulle porte configurate senza MAC e dettaglio di una porta con telefono e PC">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/fortiswitch-dark.png">
    <img src="../img/screenshot/it/fortiswitch-light.png" width="720" alt="Un FortiSwitch gestito dal FortiGate del campus: porte con i colori delle VLAN del FortiGate e il dettaglio di una porta con il MAC preso dagli show del FortiGate">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/fortiswitch-own-dark.png">
    <img src="../img/screenshot/it/fortiswitch-own-light.png" width="720" alt="Lo stesso FortiSwitch con caricata anche la config presa sullo switch: il file accanto allo switch del FortiGate, e le porte impostate in modo diverso tra i suoi problemi, con le righe dei due file">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/report-dark.png">
    <img src="../img/screenshot/it/report-light.png" width="720" alt="La finestra del report del cliente: le sezioni da mettere nella pagina, con lo stato letto dagli apparati e i problemi non spuntati, e i siti">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/it/config-dark.png">
    <img src="../img/screenshot/it/config-light.png" width="720" alt="La config originale con evidenziazione, struttura navigabile e righe non interpretate">
  </picture>
</p>
