# Studio preliminare: Network Config Viewer

> **Stato:** dicembre 2026. La [fase 0](#fase-0-fondamenta-realizzata) è realizzata: l'app si avvia in locale con Docker, riconosce le config FortiGate e Cisco e le mostra navigabili. Anche la [fase 1](#fase-1-lettura-dei-singoli-apparati-fortigate-cisco-iosios-xe-e-cisco-small-business-mvp-realizzata) è realizzata: i driver FortiOS, Cisco IOS/IOS-XE e Small Business leggono le config e l'app mostra le viste di ogni apparato (vedi il [README](../README.md)); gli output dei comandi show vanno con il loro apparato e aggiungono lo stato reale alle viste; i file di ogni cliente restano nell'archivio dell'app, sul PC, raggruppati per apparato; ogni apparato e ogni tabella si esportano in Excel. Anche la [fase 2](#fase-2-mappa-dellinfrastruttura-realizzata) è realizzata ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)), in quattro parti. Con la prima parte gli apparati di un cliente si vedono insieme nella mappa dell'infrastruttura, con i siti, i cavi e i LAG, le subnet condivise, le uscite Internet, i tunnel IPsec, le sessioni BGP e le adiacenze OSPF, ognuno con i due lati affiancati e le righe da cui viene. Con la seconda parte gli apparati si controllano a vicenda: quello che non torna tra i due lati di un collegamento (tunnel IPsec, BGP, trunk, LAG, MTU, OSPF, indirizzi, rotte attese, descrizioni, LLDP e CDP, ADVPN) è segnato sulla mappa, in un elenco e nel riepilogo di ogni apparato; la vista VPN del cliente mostra tutti i tunnel con ADVPN, e la vista VLAN trova il gateway anche su un altro apparato. Con la terza parte la mappa si corregge a mano (siti, posizioni, collegamenti e nodi aggiunti, collegamenti dedotti confermati, scartati o corretti), le modifiche restano nel cliente in `map.json`, e la mappa si esporta in draw.io, PNG e SVG. Con la quarta parte i FortiSwitch e i FortiAP gestiti dal FortiGate sono apparati del cliente: ogni switch ha la sua pagina con porte e VLAN, con i colori delle VLAN del FortiGate e i MAC dagli show del FortiGate; la coppia MCLAG ha la sua vista; access point e SSID sono elencati; sulla mappa gli switch sono collegati al FortiGate con la FortiLink e gli access point sono un gruppo. Con [#41](https://github.com/TehMaat/Network-Config-Viewer/issues/41) i FortiSwitch (FortiSwitchOS 7.6 e successivi) si leggono anche dalla loro config e dai loro show: uno switch autonomo è uno switch come gli altri, e la config presa su uno switch gestito si unisce allo switch del FortiGate, con le differenze tra le due segnalate. Anche la [fase 3](#fase-3-analisi-e-rack-realizzata) è realizzata ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)), in sei parti: con la prima si prova un flusso sulle policy di un FortiGate e sulle ACL di uno switch, e l'app dice quale regola lo gestisce e perché le precedenti no (vedi [5.7](#57-policy-firewall) e il [capitolo 6](#6-analisi)); con la seconda ogni apparato ha il suo report di pulizia, con le regole mai usate o che si possono togliere, gli oggetti non usati o duplicati e i gruppi rotti; con la terza due versioni dello stesso apparato si confrontano nel significato e nel testo; con la quarta un flusso si segue tra le sedi, da un apparato all'altro, all'andata e al ritorno, con la strada accesa sulla mappa; con la quinta ogni sito ha i suoi rack, con gli apparati e gli elementi generici nelle loro unità e i frontali disegnati dalle porte con i colori delle VLAN (con [#43](https://github.com/TehMaat/Network-Config-Viewer/issues/43), per i modelli della NetBox devicetype-library, con tutte le porte del modello); con la sesta ogni presa dei patch panel è collegata alla sua porta o segnata libera, con il rilievo fatto dal PC: l'app propone le porte, che si confermano o si scelgono a mano, e mostra cosa c'è su ogni porta dalla tabella MAC e da LLDP/CDP. Dalla terza parte ogni parte ha la sua issue, sotto-issue di #20. Con [#56](https://github.com/TehMaat/Network-Config-Viewer/issues/56) un cliente con più sedi si legge sito per sito: sulla mappa del cliente i siti si mostrano, si nascondono o si chiudono in un riquadro, e ogni sito ha la sua pagina con mappa, rack, hardware e problemi. Anche la fase 4 è realizzata ([#45](https://github.com/TehMaat/Network-Config-Viewer/issues/45)), in nove parti: l'app legge anche Cisco ASA, Check Point, Sophos Firewall, Juniper SRX, pfSense, OPNsense, Ubiquiti EdgeRouter e i gateway UniFi, con le stesse viste e nella mappa, e converte i firewall verso FortiGate, tranne gli EdgeRouter (anche un FortiGate verso un FortiGate nuovo), con VPN, routing, SD-WAN, accessi di gestione e NAT, gli script per FortiManager e la verifica integrata; con [#72](https://github.com/TehMaat/Network-Config-Viewer/issues/72) la versione proposta di un apparato si prova nel lookup tra le sedi al posto di quella attuale. Il resto del documento raccoglie le decisioni prese e il piano delle fasi successive. Il [mockup](mockup/index.html) mostra con dati di esempio come potrebbero apparire le viste future: scarica il file e aprilo nel browser.

## 1. In breve

- **Cosa**: uno strumento per **vedere l'infrastruttura di un cliente** partendo dai backup di configurazione. Per ogni cliente si caricano nell'app config, output di show e versioni precedenti, e l'app li conserva. Si caricano tutti gli apparati (firewall, switch, wireless) e si ottengono:
  - una mappa grafica con collegamenti fisici, VPN, SD-WAN, scorciatoie ADVPN e routing/BGP;
  - le viste di dettaglio di ogni apparato: policy, porte e VLAN, ACL, regole SD-WAN, routing;
  - la vista dei rack, con patch panel e cavi.

  Sulla stessa base lo strumento aiuta a preparare e verificare le migrazioni, comprese quelle degli switch pianificate sul rack da chi lavora da remoto.
- **Come**: un'app web che si avvia **sul PC con Docker** e si usa nel browser. I file vengono elaborati nel browser e conservati dal container, sul PC, nell'archivio dei clienti: non vengono mai inviati altrove. Più avanti la stessa immagine Docker potrà girare su un server per il lavoro in team e per leggere gli apparati in diretta via SSH/API.
- **Primo traguardo (MVP)**: FortiGate, Cisco IOS/IOS-XE e Cisco Small Business, prima apparato per apparato, poi messi insieme nella mappa dell'infrastruttura.
- **Migrazioni**: arrivano dopo la parte di visualizzazione, su cui si appoggiano. Si parte da ASA, Check Point, Sophos e Juniper verso FortiGate (poi pfSense e OPNsense), in config diretta o tramite FortiManager, con verifica automatica del risultato. Poi le migrazioni switch, pianificate sul rack con la patch list per i tecnici in sede.
- **Licenza**: open source, AGPL-3.0 (fino alla 0.6.0 MIT).
- **Lingua**: interfaccia in italiano e in inglese, a scelta di chi la usa.
- **Chi scrive il codice**: Claude. Tu definisci le priorità, fornisci config di esempio e provi le versioni. Ogni modifica passa da un'issue e parte solo con il tuo okay.

![La mappa dell'infrastruttura nel mockup: sede e filiali con cavi, tunnel IPsec, sessioni BGP e i problemi trovati confrontando gli apparati](img/mockup-mappa.png)

## 2. Decisioni prese

| Tema | Decisione |
|---|---|
| Obiettivo principale | Visualizzare l'infrastruttura del cliente: più apparati insieme, con VPN, SD-WAN, BGP/routing e switch. Non solo convertire config |
| Utenti | All'inizio uso personale in locale, poi il team |
| Avvio in locale | Solo in locale, con Docker sul PC (`docker compose up -d`); l'app si usa nel browser su `http://localhost:8080`. Nel container c'è il server dell'app, che serve l'interfaccia e conserva l'archivio dei clienti. Nessuna pubblicazione online, né dell'app né dell'immagine Docker |
| Server | Con Docker o simili, nella fase 6: la stessa immagine usata in locale, a partire dal server dell'archivio della fase 1 |
| Config caricate | Restano 1:1: lo strumento non le modifica mai; ciò che si vede, si copia o si scarica è identico all'originale |
| Anonimizzatore | Non previsto: le config non lasciano il PC, quindi non c'è niente da proteggere |
| Marche da supportare nel tempo | FortiGate, FortiManager, FortiSwitch, FortiAP, Cisco IOS/IOS-XE/NX-OS, Cisco ASA, Cisco Small Business (Sx300–Sx550X, CBS, Catalyst 1200/1300), Aruba/HPE switch (AOS-CX, ArubaOS-Switch, Comware), Aruba Central, Meraki, Check Point, Juniper, Sophos, Netgate pfSense, OPNsense, Ubiquiti (UniFi, EdgeRouter, EdgeSwitch), TP-Link (Omada, JetStream) |
| Primo firewall | FortiGate |
| Primo switch | Cisco IOS/IOS-XE e, insieme, Cisco Small Business, frequenti tra i clienti |
| Casi d'uso | Tutti: visualizzazione, migrazione switch, migrazione firewall, in sequenza (vedi [Roadmap](#11-roadmap)) |
| Migrazioni firewall | Tutte le sorgenti verso FortiGate: prima ASA, Check Point, Sophos e Juniper, poi pfSense e OPNsense, e i gateway UniFi ([#61](https://github.com/TehMaat/Network-Config-Viewer/issues/61): dal modello neutro, con zone e policy, port forward, NAT di uscita; Site Magic e WireGuard da ripensare come IPsec) |
| Destinazioni delle migrazioni | FortiGate, Aruba (CX/AP), Cisco, Meraki |
| FortiConverter | Insufficiente (qualità scarsa, nessun supporto switch): la conversione la facciamo noi, con verifica integrata |
| FortiManager | Sia in lettura (template e policy package esistenti) sia in generazione |
| Input | File caricati a mano e output dei comandi show; lettura live SSH/API in una fase successiva |
| Analisi | Pulizia policy, policy lookup, topologia, confronto tra versioni, controlli di coerenza tra apparati |
| Organizzazione | Clienti gestiti dall'app: all'app non si dà mai una cartella, i file si caricano (anche dentro archivi zip e tar) e l'app li conserva per cliente, raggruppati per apparato: config attuale, versioni precedenti, show, e più avanti file delle prese e collegamenti inseriti a mano |
| Archivio locale | Su disco già nella fase 1: un volume Docker sul PC (`ncv-data`), gestito dal server dell'app nel container (Node.js con Fastify), che serve l'app al posto di nginx. Per ogni cliente una cartella con i file originali, 1:1, e un indice in JSON leggibile anche a mano, con percorsi, date, correzioni e versione scelta a mano. Lo stesso archivio si vede da qualsiasi browser e non si perde pulendo il browser. Un cliente si esporta e si reimporta in un file zip, con il controllo byte per byte di ogni file. Dei file non leggibili si mostra l'avviso ma non si salvano. Senza un cliente aperto i file restano solo nella scheda del browser |
| Apparati e versioni | Nel cliente i file sono raggruppati per apparato, per hostname: config attuale, versioni precedenti e show. L'attuale è la più recente: conta la data dell'ultima modifica scritta nella config (Cisco), poi la data nel nome del file, poi la data del file sul computer, poi quella del caricamento. Si può scegliere a mano un'altra versione; il raggruppamento si corregge correggendo l'hostname. Gli show vanno con la versione attuale |
| Protezioni del server | Risponde solo ai nomi `localhost`, `127.0.0.1` e `[::1]`, contro il DNS rebinding. Ogni modifica richiede l'intestazione `X-NCV-Request` e non può arrivare da un altro sito: il server non dà mai permessi CORS e rifiuta le origini diverse. I nomi dei file sul disco li sceglie il server; limiti di 256 MB per file e di 1 GB per un cliente importato; scritture atomiche. Container senza root, con il filesystem in sola lettura tranne il volume dei dati |
| Browser | Chrome, Edge, Firefox e Safari; i test nel browser girano su Chromium, Firefox e WebKit |
| Copertura della lettura | Ogni riga è compresa, ignorata di proposito (commenti, banner, certificati, messaggi sostitutivi) o sconosciuta. Il riepilogo mostra la percentuale e le sezioni non interpretate; le righe sconosciute sono evidenziate nella config |
| Config copiate da un terminale ([#50](https://github.com/TehMaat/Network-Config-Viewer/issues/50)) | Una config FortiOS presa da una sessione SSH può avere le righe lunghe tagliate alla larghezza del terminale. La larghezza si riconosce da sola: è quella della riga più lunga, quando almeno tre righe sono lunghe esattamente così e nessuna è più lunga (da 80 colonne in su, così i certificati a 64 non contano). Una riga lunga quanto la larghezza, o un carattere meno quando il terminale ha tolto lo spazio su cui cadeva il taglio, continua nella riga dopo, se questa non comincia un'istruzione (`config`, `edit`, `set`, `next`, `end`…). Parser, driver e pulizia leggono la riga intera; il nodo va dalla prima all'ultima riga fisica e i nomi portano alla definizione dalla riga in cui si trovano. Il testo resta quello del file: la vista della config segnala solo il primo punto ricomposto. Un `\` a fine riga dentro una stringa vale per il primo carattere della riga dopo, anche quando la larghezza non si riconosce |
| Valori di default | Tabelle per marca e versione; nelle viste i valori che vengono da un default sono in corsivo, e quelli non ancora confermati su apparati reali sono segnati "da verificare" |
| Collegamenti tra apparati | Verificati con LLDP/CDP, dedotti da descrizioni e indirizzi, oppure inseriti a mano; le differenze tra le fonti vengono segnalate |
| Correlazione | In `packages/core`, senza dipendenze dal browser: dalla versione attuale di ogni apparato di un cliente e dai suoi show ricava siti, collegamenti e nodi fuori dal cliente (Internet, provider, peer, vicini non caricati). Ogni collegamento dice da dove viene: *verificato* da uno show (LLDP, CDP, tunnel, BGP) o *dedotto* dalla config (descrizioni, indirizzi, `remote-gw`, DDNS, neighbor), con le righe di config e show dei due lati |
| Siti | Proposti dalla location SNMP (la parte prima del primo separatore: `Sede - CED piano terra` → "Sede"), poi dal codice nell'hostname (`FGT-BR1` e `SW-BR1-ACC` → "BR1"), poi dai cavi: due apparati collegati da un cavo stanno nello stesso sito. Si correggono a mano: si rinominano, si uniscono dando lo stesso nome, e un apparato si sposta in un altro sito. Le correzioni valgono prima dei controlli: una subnet di due siti uniti è nello stesso sito |
| Mappa | React Flow con la disposizione automatica di dagre, caricati solo quando si apre la mappa. Dentro ogni sito gli apparati dall'alto in basso lungo i cavi (firewall, centro stella, accesso), i siti intorno a Internet. Livelli che si accendono e si spengono, con la scelta salvata nel browser. La stessa subnet in siti diversi è una sovrapposizione di indirizzi, non un collegamento, salvo le reti punto-punto (/30, /31). Le VDOM link restano dentro l'apparato. Due apparati alla stessa altezza collegati tra loro, come i due switch di una coppia MCLAG, restano affiancati. I testi troppo lunghi dei riquadri finiscono con i puntini: il dettaglio completo è nel pannello |
| Controlli di coerenza | In `packages/core`, dopo la correlazione: confrontano i due lati dei collegamenti e gli apparati tra loro (vedi [capitolo 6](#6-analisi)). Ogni problema ha un codice, la gravità, gli apparati, il collegamento se c'è, i valori che non tornano e le righe di config e show dei due lati; il perché e il suggerimento per sistemarlo sono testi dell'app, in italiano e in inglese. I problemi sono segnati sulla mappa, sugli apparati e sui collegamenti, in un elenco con export Excel e nel riepilogo di ogni apparato |
| Gravità dei problemi | Errore, avviso, informazione. Un valore che viene da un default non confermato non dà mai errore, ma un avviso "da verificare". La chiave condivisa dei tunnel non si confronta: nella config è cifrata, e la stessa chiave risulta diversa su ogni apparato |
| Dati della mappa | Siti corretti, nodi e collegamenti aggiunti a mano, decisioni sui collegamenti dedotti (per id del collegamento) e posizioni stanno in `map.json`, nella cartella del cliente accanto a `client.json`, in JSON leggibile a mano. Apparati e porte si indicano per hostname e interfaccia, così una nuova versione della config li tiene. Un collegamento a mano verso un apparato che non c'è più resta, ed è segnalato come problema. Le posizioni si contano dall'angolo del sito nella disposizione automatica, così seguono il loro sito. Il server controlla `map.json` campo per campo, con le stesse protezioni degli altri file; l'export del cliente lo comprende, con lo sha256, e i clienti esportati prima si importano ancora. Senza un cliente aperto le modifiche restano nella scheda, lo dice un avviso, e vanno nel cliente con i file quando questi si salvano. Due schede che modificano la stessa mappa: vale l'ultima scrittura |
| Export della mappa | draw.io scritto nel progetto, senza librerie: i siti come contenitori, apparati e nodi nelle posizioni della mappa, i collegamenti dei livelli accesi con le loro etichette. PNG e SVG di tutta la mappa così come è disegnata, con html-to-image (MIT), caricato solo all'export. Tutto nel browser |
| FortiSwitch e FortiAP gestiti | Apparati del cliente ricavati dalla config del FortiGate, senza file in più. Ogni FortiSwitch gestito è un apparato con la sua pagina, sotto il suo FortiGate nell'elenco: riepilogo, porte e VLAN, con le righe della config del FortiGate. Ha tutte le VLAN del suo FortiGate, quindi gli stessi colori; modello e numero di porte vengono dal numero di serie. Una porta con VLAN con tag oltre alla nativa è un trunk, come in FortiSwitch (`vlan` è la nativa, `allowed-vlans` le VLAN con tag); una porta che permette solo la sua nativa è di accesso. La coppia MCLAG si riconosce dall'ICL. I FortiAP sono un elenco con profilo e SSID; gli SSID hanno sicurezza, server RADIUS, VLAN e dove va il traffico. La chiave degli SSID resta solo nella config originale. Sulla mappa: la FortiLink tra il FortiGate e ogni switch, verificata quando gli show dicono che lo switch è su; l'ICL come LAG tra i due switch della coppia; i FortiAP come un gruppo sotto il FortiGate |
| Pulizia delle regole | Nel core (`src/analysis/cleanup.ts`), calcolata nel worker per ogni apparato. Ogni regola diventa un insieme confrontabile: interfacce (zone espanse), intervalli di indirizzi (gruppi con esclusioni e negazioni), servizi come protocollo e porte, utenti e orario. Una regola è **oscurata** se una regola precedente la contiene, o se più regole precedenti la contengono insieme, uguali in tutto tranne una condizione (per esempio due policy che si dividono la stessa rete); è un errore se l'azione è diversa, un avviso se è la stessa. È **ridondante** se una regola successiva con lo stesso effetto (azione, NAT, profili, log) la contiene e in mezzo nessuna regola con un'azione diversa potrebbe toccarla. È **coperta in parte** se una regola precedente con un'azione diversa si incrocia con lei senza esserne contenuta: un'eccezione voluta, più stretta e prima, non si segnala. Le policy disattivate non coprono e non sono coperte ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)) |
| Pulizia e incertezza | Una regola con FQDN, indirizzi per paese, utenti, Internet Service, orari diversi da `always` od opzioni come `established` e `time-range` non copre mai un'altra regola; lo stesso FQDN, o gli stessi utenti, contengono sé stessi. Il report dice quante regole non ha potuto giudicare e che senza i contatori di utilizzo non si sa quali regole non vedono traffico ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)) |
| Oggetti non usati | Un oggetto è usato se il suo nome compare in una riga `set` (FortiOS) o come parola (Cisco) fuori dalla sua definizione, in tutta la config: così valgono anche le sezioni che lo strumento non legge, come le local-in policy. Gli oggetti predefiniti di FortiOS non si segnalano. Duplicati: stesso valore con nomi diversi (indirizzi, servizi, gruppi con gli stessi membri, object-group con gli stessi indirizzi) ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)) |
| Fase 3 in sei parti | Ognuna con la sua pull request e la sua versione, in ordine: policy lookup sul singolo apparato (0.6.0), pulizia delle policy e delle ACL (0.7.0), confronto tra versioni (0.8.0), policy lookup tra le sedi (0.9.0), rack (0.10.0), patch panel e rilievo delle prese dal PC (0.11.0). Prima l'analisi, poi il rack ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)) |
| Policy lookup | Nel core (`src/analysis`), sul modello neutro: dato un flusso (IP sorgente e destinazione, protocollo, porta, ed eventualmente porta sorgente e interfacce), la regola che lo decide e, per ogni regola prima, il motivo per cui non corrisponde. Sul FortiGate nell'ordine di FortiOS: interfaccia d'ingresso dalla rotta verso la sorgente (il controllo del percorso inverso), VIP, interfaccia d'uscita da policy route, regole SD-WAN e rotte, poi le policy; sugli switch le ACL in ingresso e in uscita, dopo il policy routing. Le rotte vengono dalla tabella degli show, se c'è, altrimenti dalla config, e allora con BGP o OSPF la risposta è "da verificare". Ogni condizione è sì, no o forse: FQDN, indirizzi per paese, utenti, Internet Service e orari sono "forse" e non decidono mai; il risultato elenca le regole "forse" prima di quella che decide. Solo IPv4; local-in policy e central NAT non si seguono, e il central NAT è segnalato ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)) |
| Policy lookup e VIP | Un VIP cambia destinazione e porta prima del routing e delle policy; una policy corrisponde se ha il VIP tra le destinazioni. Una policy che contiene l'IP interno con un indirizzo normale è "forse", perché dipende dalla versione di FortiOS; una policy di deny con `match-vip` corrisponde. Due interfacce della stessa zona con intrazone allow si parlano senza policy, se nessuna policy decide prima ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)) |
| Policy lookup tra le sedi | Nel core (`src/analysis/path.ts`), sopra il lookup di ogni apparato e i collegamenti della correlazione: il flusso parte dagli apparati che hanno la sorgente nella rete più specifica (o da quello scelto, o, per una destinazione pubblica, da chi ha l'indirizzo o il VIP) e passa all'apparato dall'altra parte dell'uscita: proprietario del gateway, altro capo del tunnel (scorciatoie ADVPN comprese), VDOM link. Il ritorno è la risposta del flusso: i FortiGate hanno stato e la lasciano passare con la sessione dell'andata solo se arriva dall'interfaccia da cui l'andata era uscita (altrimenti è asimmetrica, e senza l'andata non c'è sessione); gli switch non hanno stato e rifanno le ACL, dove `established` corrisponde solo alle risposte TCP. Controllo del percorso inverso di FortiOS sull'ingresso, NAT della sorgente e VIP seguiti e annullati al ritorno. Più uscite possibili (SD-WAN, ECMP, più tunnel) aprono più strade, fino a 24 e 16 passi; si mostrano tutte, raggruppate per esito (passa e torna, passa ma non torna, bloccato, esce dal cliente, non si segue) e per certezza. Si ferma e dice perché verso Internet o fuori dal cliente, quando il prossimo apparato non si conosce offline (più candidati, o solo la rotta di default della config su un apparato con routing dinamico) e sui giri. Nella mappa, nel pannello accanto al disegno, e nella vista VPN, che apre la mappa sulla strada ([#30](https://github.com/TehMaat/Network-Config-Viewer/issues/30)) |
| FortiSwitch dallo switch stesso | La config e gli show di un FortiSwitch si leggono anche presi sullo switch, da FortiSwitchOS 7.6 in poi ([#41](https://github.com/TehMaat/Network-Config-Viewer/issues/41)). Il FortiGate resta la via principale: uno switch gestito è quello della config del FortiGate, con le sue porte e le sue righe. La config presa sullo switch, quando c'è, si unisce a lui (prima per numero di serie negli show, poi per hostname) e non è un apparato in più: aggiunge versione, indirizzo di gestione, luogo, interfacce di sistema, rotte e le VLAN che il FortiGate non nomina, senza righe perché sono in un altro file; le porte impostate in modo diverso (VLAN senza e con tag, porta accesa o spenta) sono problemi del controllo di coerenza, con le righe dei due file. Gli show presi su uno switch gestito vanno con lui per hostname o numero di serie, anche senza la sua config. Uno switch senza FortiGate è uno switch come gli altri, con le sue viste. L'indirizzo di fabbrica della porta mgmt (192.168.1.99) è uguale su tutti i FortiSwitch: non è mai un indirizzo duplicato |
| Fase 2 in quattro parti | Ognuna con la sua pull request e la sua versione: mappa e collegamenti (0.2.0), controlli e VPN (0.3.0), modifiche a mano ed export (0.4.0), FortiSwitch e FortiAP gestiti (0.5.0) ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)) |
| Indirizzi MAC sulle porte | Ogni porta configurata degli switch riporta i MAC dei dispositivi collegati, con la VLAN, letti dalla tabella MAC dello switch (`show mac address-table`), non dalla config; per i FortiSwitch gestiti, dalla tabella degli switch negli show del FortiGate (`diagnose switch-controller switch-info mac-table`). Lo strumento li mostra e segnala le porte senza MAC e lo show mancante (vedi [5.5](#55-pannello-porte-dello-switch)) |
| Show e apparati | Ogni file di show va con il suo apparato: per hostname (dal prompt o dall'output), poi per numero di serie, poi per nome del file; se serve, si corregge a mano l'hostname del file di show. Un log di sessione si divide per prompt, anche dentro le VDOM del FortiGate, oppure dalla forma degli output. Lo stato reale si mostra accanto alla config, mai al suo posto, e ogni dato rimanda alla sua riga dello show |
| Export Excel | Nel browser, con ExcelJS caricato solo al primo export. Per ogni apparato un file con un foglio per vista, con le stesse colonne delle tabelle dell'app: porte, VLAN, ACL, routing e MAC degli switch; interfacce e VLAN del FortiGate, e policy, oggetti, routing, VPN e SD-WAN di ogni VDOM; con gli show anche lo stato reale. Su ogni tabella un pulsante la esporta così come è filtrata e ordinata. I valori restano valori: nessun testo diventa una formula |
| VPN | Vista VPN del cliente: tutti i tunnel con i due estremi abbinati, il tipo, lo stato e l'esito del confronto dei due lati. Anche ADVPN: ruoli, controlli e, per ogni coppia di filiali, scorciatoia attiva, possibile o non possibile, e perché |
| Migrazioni switch | Pianificate sul rack con i patch panel, per gestire i cablaggi da remoto; arrivano dopo la visualizzazione |
| Prese e patch panel | Oggi i clienti non li documentano: si parte da un rilievo in sede guidato dallo strumento, che poi resta come documentazione. Nella fase 3 il rilievo si fa dal PC; la pagina da telefono arriva nella fase 6, con il server per il team, perché l'app risponde solo a `localhost` e non si apre alla rete ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)) |
| Patch list | In tre forme: PDF da stampare per rack, Excel, pagina da telefono con spunta |
| Rack | Si compongono scegliendo cosa mettere e in quali unità: apparati del progetto (firewall, switch…), patch panel, passacavi, mensole, UPS, PDU, pannelli ciechi |
| Wireless | Meraki, FortiAP e Aruba Central |
| Controller UniFi e Omada | Sia locali sia in cloud: servono entrambi i modi di lettura |
| Frontali degli apparati | Nella fase 3 l'app li disegna dalle porte che conosce ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)). Con [#43](https://github.com/TehMaat/Network-Config-Viewer/issues/43) i modelli che sono nella NetBox devicetype-library hanno tutte le porte del modello; per gli altri resta il frontale dalle porte della config |
| Frontali dalla NetBox devicetype-library | Dati estratti a mano con `scripts/devicetypes.py` in `packages/core/src/rack/devicetypes.json`, a un commit fissato e scritto nel file, perché l'app non fa chiamate esterne: solo le serie che l'app legge (FortiGate, FortiWiFi, FortiSwitch, Catalyst 2960X, 3850, 9200 e 9300, Small Business 250, 350, 550X, 1200 e 1300), con altezza, profondità, console e porte (nome, rame/SFP/QSFP, PoE, gestione), circa 50 kB. Solo i dati, non le immagini dei frontali: sono foto e disegni dei produttori, con un dubbio sui diritti, e non dicono dove cliccare. La libreria non dà la posizione delle porte: la disposizione resta quella tipica (dispari sopra, pari sotto; gabbie, gestione e console a parte). Il modello letto si cerca per numero di parte (`FortiGate-100F` → `FG-100F`, `SG350-28P` → `SG350-28P-K9`); le porte si abbinano per nome sul membro dello stack, poi per velocità, slot e numero (`GigabitEthernet5` di un Small Business è `GigabitEthernet1/0/5` della config). Una porta del modello che la config non ha è vuota e non si apre; una porta della config che il modello non ha si disegna a parte ed è un problema del rack, salvo quelle dei moduli di rete (slot 1 e oltre) sui modelli che li hanno. L'altezza della libreria vale prima della tabella dei modelli tipici ([#43](https://github.com/TehMaat/Network-Config-Viewer/issues/43)) |
| Confronto tra versioni | Il diff a righe delle config è scritto nel progetto, senza librerie ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)): l'algoritmo di Myers, dopo aver tolto l'inizio e la fine uguali, fino a 4000 righe diverse; oltre, le righe diverse in mezzo si mostrano tutte tolte e poi tutte aggiunte, e lo si dice. Il confronto nel significato, nel core (`src/analysis/compare.ts`), abbina gli elementi dei due modelli per chiave: nome, uuid della policy (o id, se manca), destinazione della rotta, numero della voce ACL; un elemento rinominato è tolto e aggiunto, mai indovinato. Lo spostamento di una policy nell'ordine si trova con la sottosequenza comune più lunga, così inserire una policy in cima non sposta tutte le altre. Le due versioni si mettono in ordine di data: a sinistra la più vecchia [#29](https://github.com/TehMaat/Network-Config-Viewer/issues/29) |
| Rack del cliente | In `rack.json`, accanto a `map.json`, con le stesse protezioni: controllato campo per campo dal server, scritto in modo atomico, nell'export del cliente con lo sha256; gli export di prima si importano ancora. Ogni rack ha il nome del sito come lo mostra la mappa (`-` per gli apparati senza sito) e le unità; ogni elemento ha l'unità più bassa, contata da 1 in basso, e l'altezza, e non esce mai dal rack né si sovrappone a un altro. Gli apparati si indicano per hostname, mai per file, così una nuova versione della config li tiene; uno stack ha un elemento per membro. Le altezze dei modelli tipici vengono da una tabella nel core (FortiGate per serie, FortiSwitch, Catalyst, Small Business), le altre si indicano a mano. Un apparato che non è più tra le config resta al suo posto ed è segnalato ([#31](https://github.com/TehMaat/Network-Config-Viewer/issues/31)) |
| Prese dei patch panel | Nel rack, dentro il loro patch panel in `rack.json`: ogni presa ha il numero, e può avere un nome, la porta (apparato per hostname e interfaccia, sempre insieme) o "libera", e una nota; le prese vuote non si scrivono, così una presa mai toccata è "da rilevare". Le proposte le calcola il core (`src/rack/sockets.ts`) e non si salvano mai: prima le descrizioni delle porte degli apparati del sito (il nome della presa come parola, il nome del patch panel con il numero, lo stesso numero di almeno tre cifre in fondo), poi l'ordine, presa n con la porta n dello switch più vicino sotto il patch panel (sopra, se sotto non c'è), con i patch panel dello stesso switch in fila. Una porta già collegata a un'altra presa non si propone. Ogni proposta si conferma a mano, una per una o tutte insieme quando per la presa ce n'è una sola di quel tipo; qualsiasi porta del cliente si sceglie a mano. Due prese sulla stessa porta, una porta o un apparato che non ci sono si segnalano. Quello che c'è sulla porta (MAC, ARP, LLDP/CDP, PoE) viene dagli show dell'apparato, anche di un FortiSwitch gestito ([#32](https://github.com/TehMaat/Network-Config-Viewer/issues/32)) |
| Una issue per parte | Dalla parte 3 della fase 3 ogni parte ha la sua issue, sotto-issue di #20, e la sua pull request la chiude con `Closes #N`, come chiede lo standard comune; #20 si chiude con l'ultima parte (#29, #30, #31, #32) |
| Contatori di utilizzo delle regole ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44)) | Si leggono dagli show, con i formati presi da output reali con i valori cambiati a mano (FortiOS 7.4, IOS-XE 16.12). Sul FortiGate `diagnose firewall iprope show 100004 <id>…` (non `iprope list`, che non li ha), con più ID nello stesso comando: l'app scrive, VDOM per VDOM, le righe da incollare nella CLI, 50 ID per riga. Una policy senza la riga `hit count` ha zero hit; gli 8 valori tra parentesi sono oggi e i 7 giorni prima; pacchetti e byte comprendono quelli dell'accelerazione hardware (`asic_`); una data dell'anno 2000 è scritta prima che l'orologio fosse impostato ed è sconosciuta. I contatori del FortiGate sopravvivono al riavvio: il periodo è dal primo hit più vecchio all'ora di `get system status` (o all'ultimo hit), non l'uptime. Su Cisco `show ip access-lists`, voce per numero di sequenza (10, 20… per le voci scritte senza); i contatori ripartono a ogni riavvio, quindi il periodo è l'uptime di `show version`; le ACL che IOS-XE crea da solo non incontrano mai una regola. Nella pulizia (calcolata nella pagina, perché gli show sono file a parte): «senza traffico», informazione, una policy senza hit o con l'ultimo hit di 90 giorni fa o più, una voce di un'ACL applicata senza match; con meno di 90 giorni di contatori è solo un indizio. Una regola oscurata che vede traffico è un avviso. Un'ACL applicata con tutte le voci a zero è «da verificare» (ACL in hardware che non contano), con un solo avviso per l'ACL. Le policy disattivate e le ACL non applicate non hanno controlli sui contatori: lo dicono già gli altri controlli. Il CSV della GUI non si legge per ora |
| Lingua dell'interfaccia | Italiano e inglese, a scelta di chi la usa |
| Tema dell'interfaccia | Chiaro, scuro o come il sistema, a scelta di chi la usa; si parte da "sistema" e la scelta resta salvata nel browser. Il tema salvato si applica prima dell'avvio dell'app con un piccolo script separato, senza allentare la Content Security Policy |
| Config reali per lo sviluppo | Nessuna repo con config dei clienti, nemmeno privata. Si sviluppa su config sintetiche; quando un parser sbaglia su una config reale, l'utente passa in chat solo le righe che danno problemi, con i valori sensibili cambiati a mano |
| Documentazione e screenshot | Solo con dati sintetici, generati dalle config di esempio in `samples/` |
| Licenza | Open source, AGPL-3.0 dalla versione dopo la 0.6.0, come tutti i progetti del maintainer; le versioni fino alla 0.6.0 restano MIT |
| Regole di lavoro | Lo standard comune di [TehMaat/unified-docs](https://github.com/TehMaat/unified-docs), copiato nel repo e aggiornato da solo: issue, versioni, CHANGELOG in inglese, Dependabot, pulizia dei branch (#22) |
| Codice | Scritto da Claude: lo stack si sceglie per semplicità d'uso, non per familiarità |
| Strumenti | TypeScript, npm workspaces, React + Vite, Mantine, i18next, CodeMirror 6, TanStack Table e TanStack Virtual, React Flow e dagre, html-to-image, fflate, ExcelJS, Fastify, Vitest, Playwright (vedi [capitolo 8](#8-scelte-tecniche)) |
| Test automatici | Su GitHub Actions a ogni pull request: lint, tipi, test, build, immagine Docker e test nel browser sul container, su Chromium, Firefox e WebKit, anche dopo il riavvio del container. Su `main`, con tutto verde, la CI crea il tag e la release della versione con le note del registro; non si pubblicano pacchetti, immagini o pagine |
| Metodo di lavoro | Ogni proposta viene analizzata e diventa un'issue; si lavora solo dopo l'okay. Registro delle modifiche in `CHANGELOG.md`, documentazione sempre aggiornata, Semantic Versioning: ogni pull request unita è una versione, rilasciata dalla CI con tag e note del registro. Regole complete in [`CLAUDE.md`](../CLAUDE.md) |
| Lingue delle docs | README e docs per chi usa l'app in inglese e in italiano (`docs/en/`, `docs/it/`), con gli screenshot nelle due lingue; questo studio resta in italiano, come documento di lavoro (#23) |
| Firewall con regole a righe e NAT a parte ([#47](https://github.com/TehMaat/Network-Config-Viewer/issues/47)) | Il modello neutro resta quello del FortiGate, reso generico: le access list applicate di un ASA (e poi le regole degli altri firewall) diventano `FirewallPolicy` con la fase (ingresso o uscita), l'access list, dove si applica e la riga; interfacce senza nome nella regola valgono «any». Il NAT scritto a parte diventa `NatRule` nell'ordine reale (manuale, automatico, after-auto), con le due parti tradotte e l'identity NAT. Il contesto dice cosa succede senza regola: `implicit` è il deny del FortiGate o i **security level** dell'ASA (con `same-security-traffic`). Gli indirizzi scritti nelle regole sono oggetti `inline`, che non compaiono tra gli oggetti e non si contano nella pulizia. Lookup, policy lookup tra le sedi, pulizia e confronto lavorano su questo modello e non sul vendor. Le crypto map diventano tunnel IPsec basati su policy, con i nomi delle proposte di FortiOS per confrontare le due estremità. Il controllo del percorso inverso resta solo per FortiOS: sull'ASA va chiesto con `ip verify reverse-path` |
| Check Point: policy in JSON e config di Gaia ([#49](https://github.com/TehMaat/Network-Config-Viewer/issues/49)) | La policy sta sul Management Server, le interfacce sui gateway: si leggono due file di tipo diverso e si uniscono. La config di Gaia (`show configuration`) dà il modello del gateway; i file JSON di ShowPolicyPackage o di `mgmt_cli` (anche in un tar.gz) sono un nuovo tipo di file, «policy», che non è un apparato. Le parti che condividono gli UID dello stesso pacchetto stanno insieme, e vanno con il gateway che nominano (per nome o per indirizzo, anche come membro di un cluster), oppure con quello scritto a mano nell'hostname del file; ogni regola vale solo per i gateway del suo «Install On», e gli oggetti usati solo dalle regole degli altri gateway non si contano. Il JSON si legge con un lettore che ricorda la posizione di ogni oggetto: il rimando di una regola porta al file e ai caratteri esatti (`LineRange` con un terzo elemento), perché un export è spesso una riga sola di molti megabyte, e il testo mostrato resta quello originale. I layer ordinati diventano `PolicyLayer` del contesto, valutati uno dopo l'altro (ognuno deve accettare, con la sua regola di cleanup); il layer in linea è una regola con azione «apre il layer», numerata come in SmartConsole (6.1, 6.2). Il NAT automatico viene dagli oggetti (prima lo statico, poi l'hide) tra le regole manuali prima e dopo; le regole manuali sono a senso unico. La colonna VPN si confronta con le community, che diventano tunnel con i nomi delle proposte di FortiOS. Nel confronto le regole si abbinano per UID |
| Sophos Firewall: Entities.xml ([#54](https://github.com/TehMaat/Network-Config-Viewer/issues/54)) | Si legge l'`Entities.xml` dell'esportazione, da solo o nel .tar che la dà, con un lettore XML che ricorda la posizione di ogni elemento: il rimando di una regola porta ai caratteri esatti nel file, come per i JSON di Check Point. Le zone di Sophos sono le zone del contesto; l'ordine delle regole viene da Position/After/Before, i gruppi di regole diventano sezioni, le regole utente portano le identità. Le regole WAF (HTTPBased) e le rotte SD-WAN restano «non interpretate». La valutazione segue Sophos, con due indicatori generici del contesto: prima il DNAT (la prima regola NAT che corrisponde, anche sulle interfacce d'ingresso), poi le regole firewall, che confrontano la destinazione originale e la zona dopo il DNAT (`ruleDestination: original`); per ogni flusso vale una sola regola NAT, che dà anche la sorgente tradotta (`natOneRule`); una regola NAT legata a una regola firewall vale solo per il traffico di quella regola e ne eredita i campi. MASQ è l'indirizzo dell'interfaccia d'uscita. Le VPN IPsec basate su policy hanno una zona propria (`IpsecTunnel.zone`): il traffico del tunnel entra ed esce dalla zona VPN con il nome del tunnel, nel lookup e nel percorso tra le sedi. Le proposte prendono i nomi di FortiOS. I nomi degli elementi seguono l'API XML di Sophos e vanno verificati su export reali |
| Più siti per cliente ([#56](https://github.com/TehMaat/Network-Config-Viewer/issues/56)) | La correlazione resta quella del cliente intero: la vista di un sito è un ritaglio (`scopeMap` nel core), non un calcolo a parte, così i collegamenti tra i siti e i problemi sono gli stessi ovunque. Un sito nascosto sparisce con i suoi collegamenti; un sito chiuso diventa un nodo riepilogo (`site:<id>`, tipo `site`) e i collegamenti che lo toccano partono da lui, con lo stesso id, così il dettaglio e i problemi restano. Ogni sito si chiude allo stesso modo, anche con un solo apparato. La scelta di siti visti e chiusi resta nel browser per ogni cliente (non in `map.json`: è un modo di guardare, non una correzione), e un sito si riapre da solo quando un collegamento, un problema o un percorso lo attraversa. La pagina del sito usa le posizioni della mappa del cliente, che sono relative all'angolo del sito, e gli altri siti con cui parla sono riquadri chiusi. Nessun dato proprio del sito (indirizzo, referente): il sito resta un nome. L'hardware del sito è un elenco di apparati, nodi a mano ed elementi generici dei rack (questi in sola lettura); lo spostamento in un altro sito scrive `deviceSites` in `map.json`, e un apparato rimasto nel rack del vecchio sito è un problema del rack (`other-site`), mai tolto da solo |
| Juniper SRX: `display set` ([#57](https://github.com/TehMaat/Network-Config-Viewer/issues/57)) | Si legge la config in comandi `set` (`show configuration | display set`), con una nuova famiglia di sintassi «set» che raggruppa le righe per le parole in comune e ricorda la riga di ognuna; le `deactivate` spengono quello che nominano. La config a graffe si riconosce ma non si legge: l'app chiede di riesportarla con `display set`. Le zone di sicurezza sono le zone del contesto, le policy sono nell'ordine di Junos: prima quelle della coppia di zone, poi le globali, infine la `default-policy` (`implicit: accept` quando è `permit-all`). Il NAT segue Junos con un nuovo campo `NatRule.direction`: static e destination NAT si applicano prima del routing e delle policy, che vedono la destinazione e la porta tradotte; il source NAT dopo; la static vale anche al contrario per il traffico che esce dal server. I rule-set si scelgono per contesto (interfaccia prima della zona, poi la routing instance). Le VPN con interfaccia `st0` sono tunnel con il nome della VPN e l'interfaccia legata (`IpsecTunnel.bindInterface`): il traffico entra ed esce dalla zona di `st0`, anche nel percorso tra le sedi. Nel confronto le policy si abbinano per nome (`policyIdentity: name`), perché in Junos il nome è unico nella coppia di zone. Gli show di Junos si riconoscono dal prompt `utente@host>` e si leggono con lettori propri; lo stato dei tunnel viene dalle SA IPsec in `detail`, che danno il nome della VPN. Il modello hardware non è nella config: viene da `show version` o `show chassis hardware` |
| pfSense e OPNsense: `config.xml` ([#60](https://github.com/TehMaat/Network-Config-Viewer/issues/60)) | Si legge il `config.xml` del backup con lo stesso lettore XML di Sophos, con il rimando ai caratteri esatti; un backup cifrato con una password si riconosce dalle righe `BEGIN config.xml` e non si legge. Le porte hanno il nome del sistema (`igb1`, `igb1.20`, `lagg0`), le interfacce il nome che usano le regole (la descrizione, o la chiave in maiuscolo) come `nameif`, e ogni interfaccia è una zona di una porta; i gruppi di interfacce sono zone. Le regole sono per interfaccia d'ingresso, nell'ordine di pf: automatiche (anti-lockout, reti private e bogon), regole di Automazione di OPNsense, floating con quick, gruppi, interfaccia, poi le floating senza quick, dove decide l'ultima che corrisponde; senza una regola, il traffico è bloccato. In uscita non ci sono regole: un nuovo `LogicalContext.outboundDefault: accept` dice che ciò che entra esce. NAT nell'ordine di pf: 1:1 (statico nei due sensi), port forward (con la porta locale) e NAT in uscita automatico, ibrido o manuale, con le regole automatiche costruite come le crea pfSense (ogni rete delle interfacce senza gateway, su ogni interfaccia con un gateway) e la negazione `!` di una regola manuale (`NatSide.negate`). Gli oggetti scritti nelle regole («LAN net», «LAN address», «any») sono oggetti inline; gli alias da URL o GeoIP sono dinamici e rendono incerto il lookup. I tunnel IPsec legati a una policy entrano ed escono dall'interfaccia IPsec (`enc0`), come la zona VPN di Sophos; le VTI sono interfacce legate (`ipsec1000`). Gli show si riconoscono dai prompt della shell (`[2.7.2-RELEASE][admin@host]/root:` e `root@host:~ #`); strongSwan chiama i tunnel `con1` o con l'uuid della connessione, che il modello ricorda in `IpsecTunnel.stateName`. Nel confronto le regole si abbinano per tracker o uuid (`policyIdentity: uuid`), perché l'ID è solo il posto. pf non registra le regole che lasciano passare se non lo si chiede: l'avviso delle policy senza log non vale qui |
| Ubiquiti EdgeRouter: comandi `set` e `config.boot` ([#63](https://github.com/TehMaat/Network-Config-Viewer/issues/63)) | Un solo driver per `show configuration commands` e `config.boot`: la sintassi «set» accetta gli apici singoli, e l'albero con le graffe si legge con un proprio lettore che dà gli stessi percorsi, con la riga di ognuno; la versione viene dall'ultima riga del `config.boot` o da `show version`. Ogni interfaccia (porta, `switch0`, VLAN, bond, PPPoE, VTI) è una zona di una porta. Ogni `firewall name` legato a un'interfaccia dà le sue regole in ordine di numero, con un nuovo `FirewallPolicy.stage` (`in`, `out`, `local`) e l'azione di default come ultima regola, che si chiama `default-action` e ha la sua riga; un'interfaccia senza ruleset lascia passare tutto. Le regole hanno lo stato della connessione (`FirewallPolicy.state`): un flusso nuovo è `new`, una risposta è `established`. Con il nuovo `LogicalContext.replyRules` le risposte rifanno i ruleset: il percorso tra le sedi le prova al ritorno e segna la risposta bloccata (`reply-blocked`). I ruleset `local` valgono per i flussi verso il router stesso, anche nel lookup (diversamente da quanto scritto nella issue: il flusso verso il router è un caso comune, e la regola che decide si vede). Le regole automatiche del port forward valgono solo per le connessioni che ha tradotto (`FirewallPolicy.natRule`); nella pulizia sono parziali. La pulizia giudica le regole `local` a parte, e una regola che vale solo per le risposte non copre né è coperta da quelle dei flussi nuovi. `ipsec match-ipsec` rende la regola incerta. Le VTI sono interfacce legate ai tunnel (`vti bind`), come `st0` di Junos; con `auto-firewall-nat-exclude` i tunnel policy-based hanno le loro regole automatiche e l'esclusione dal NAT. Nel confronto le regole si abbinano per ruleset e numero (`policyIdentity: name`). Gli show si riconoscono dal prompt `utente@host:~$` e si leggono con lettori propri; i tunnel si abbinano per il nome che dà EdgeOS (`peer-<indirizzo>-tunnel-vti`). I servizi del router (DHCP, DNS, UPnP e simili) si contano come ignorati |
| Switch HPE Aruba riconosciuti prima dei lettori ([#64](https://github.com/TehMaat/Network-Config-Viewer/issues/64)) | AOS-CX (`!Version AOS-CX`), ArubaOS-Switch (l'intestazione `; J… Configuration Editor`) e Comware (`version …, Release …` o `sysname` con le righe `#`) si riconoscono prima di NX-OS e della sintassi Cisco, con modello, hostname e stack (VSF, membri dello stack, IRF); gli show di AOS-CX (`show version`, `show system`) e di Comware (`display version`, prompt `<host>`) danno la marca dal loro contenuto, perché il prompt `host#` da solo fa pensare a Cisco. Un apparato riconosciuto senza lettore entra nella mappa e nella correlazione con un modello segnaposto (`unread`): solo hostname, location SNMP e membri dello stack, nessuna vista e copertura zero; così va nel suo sito, si sposta in un altro e i suoi show si abbinano a lui. Con il lettore Comware (#83) ogni sistema riconosciuto ha un lettore e il segnaposto è stato tolto |
| Log di sessione con la config ([#66](https://github.com/TehMaat/Network-Config-Viewer/issues/66)) | Un file con prompt in cui c'è un comando che stampa la config intera (`show running-config`, `display current-configuration`, `show configuration`, `show` di FortiOS) è la config dell'apparato: la si legge solo sulle sue righe (`configLines`), con le altre righe vuote perché i numeri di riga restino quelli del file, e gli altri comandi sono i suoi show. Con più config nello stesso file vale l'ultima; una parte della config (`show running-config interface …`) resta uno show. Il file resta uno solo e intatto: nell'elenco compare una volta, come config |
| Gateway, switch e access point UniFi: il backup del controller ([#61](https://github.com/TehMaat/Network-Config-Viewer/issues/61)) | Si legge il backup `.unf` della Network application, decifrato nel browser (zip cifrato in AES-128-CBC con la chiave nota, poi il database `db.gz` in BSON): una nuova fase dell'ingresso dei file trasforma il backup in un testo JSON, con le collezioni del database in ordine, e quel testo è la config che si vede, si cerca e su cui puntano le righe; il download resta il `.unf` originale. Un backup è un apparato: il gateway del sito, con dentro gli switch e gli access point come apparati gestiti (`ManagedSwitch.platform`/`WirelessController.platform: unifi`), come i FortiSwitch e i FortiAP di un FortiGate; un controller con più siti dà un contesto per sito. Le reti sono interfacce (SVI con la VLAN), le porte del gateway vengono da una tabella dei modelli, la WAN dalla rete WAN. Con la collezione `firewall_zone` (Network 9) le policy sono tra zone, nell'ordine di `index`, con le predefinite in fondo e segnate da verificare; senza, le regole sono quelle dei ruleset (LAN_IN, GUEST_IN, WAN_IN…), con le automatiche nella posizione di UniFi (prima della 3000) e la default-action. I port forward sono NAT di destinazione con la loro regola automatica, il NAT di uscita è sulle WAN. Le VPN da sede a sede IPsec sono tunnel con un'interfaccia; Site Magic, WireGuard e OpenVPN si contano come non interpretati. Gli uplink che il controller conosce (`last_uplink`) sono cavi di una nuova fonte, `controller`, che vale come verificata; gli access point sono nodi della mappa. Lo stato del gateway viene dal file di `ubios-udapi-server` preso via SSH, letto come uno show (`cat ubios-udapi-server.state`) e unito al gateway per hostname: le reti e le rotte statiche diverse tra backup e stato sono problemi (`unifi-not-applied`, `unifi-not-in-backup`). Il vecchio USG si legge con il lettore di EdgeOS, riconosciuto dalle reti DHCP e dai ruleset che scrive UniFi. I nomi dei campi, le tabelle dei modelli e le policy predefinite vengono da fonti pubbliche e sono da verificare su backup reali. Le API del controller restano alla fase 6 |
| Conversione verso FortiGate ([#69](https://github.com/TehMaat/Network-Config-Viewer/issues/69)) | La conversione parte dal modello neutro, quindi vale per ogni lettore di firewall (ASA, Check Point, Sophos, Junos, pfSense, OPNsense, UniFi): le scelte dell'utente sono un piano (modello e versione del FortiGate, nome, porta di ogni interfaccia, regole e oggetti da non portare), salvato nel cliente in `migration.json` e controllato campo per campo come `map.json` e `rack.json`. Le porte vengono dalla NetBox devicetype-library o si scrivono a mano; la proposta mette la WAN (rotta di default, DHCP, nome) sulle `wan`, la gestione su `mgmt` e il resto sulle porte numerate. NAT come VIP e IP pool sulle policy (niente central NAT, che resta una scelta della parte 9): il NAT di uscita si applica alla policy quando la copre tutta, la divide con una policy prima quando vale per una parte stretta, e la segna da rivedere quando si sovrappone solo in parte; i VIP si aggiungono alla destinazione delle regole che coprono l'indirizzo tradotto. L'interfaccia che la sorgente non dice (ASA, pfSense, Check Point) si deduce dalle rotte, altrimenti è `any`. Le zone restano zone, tranne quando una regola nomina un'interfaccia della zona: allora la zona si scioglie. Ogni elemento è tradotto, da rivedere o non supportato, con codici di motivo tradotti nell'app. Il generatore scrive solo le chiavi che il lettore FortiOS dell'app capisce, così la verifica rilegge la config (righe non capite e nomi mancanti) e prova sulla sorgente e sul FortiGate gli stessi flussi, presi dagli indirizzi e dai servizi di ogni regola; una differenza è spiegata quando la regola che decide non è tradotta del tutto o il flusso passa da una VPN. La config salvata nel cliente è un file con il segno `proposed`, legato al suo apparato con la correzione del nome: non diventa mai la versione attuale da sola, e non entra nella mappa finché l'utente non la sceglie |
| Conversione completa verso FortiGate ([#71](https://github.com/TehMaat/Network-Config-Viewer/issues/71)) | Ogni tunnel IPsec diventa un tunnel su interfaccia: quello che la sorgente ha già su un'interfaccia (VTI, `st0`, VPN-SEDE di UniFi) resta su quella; quello basato su policy (crypto map dell'ASA, community di Check Point, IPsec di pfSense, OPNsense e Sophos) diventa un'interfaccia nuova sulla WAN da cui parte, con le rotte verso le reti dell'altro capo quando la sorgente non le ha. Per l'ASA e Check Point, dove il traffico del tunnel passa dall'interfaccia della WAN, le regole e il NAT di quella interfaccia valgono anche per il tunnel quando le reti dell'altro capo sono nella regola. La chiave condivisa non si copia mai dal backup: nel file c'è `CHANGE-ME` e il tunnel è sempre da rivedere. Le proposte si portano nella forma di FortiOS; gli algoritmi deboli (DES, 3DES, MD5, gruppi DH 1, 2 e 5) si sostituiscono e si segnalano. BGP e OSPF (il primo processo) si portano con vicini, gruppi, reti, aree, interfacce passive, ridistribuzione e prefix-list; le route-map sono da rifare a mano. I gateway group di pfSense e OPNsense nelle regole diventano membri SD-WAN e regole SD-WAN nell'ordine dei livelli, con la rotta di default sulla zona SD-WAN. Le regole per il firewall stesso diventano accessi di gestione sulle interfacce o local-in policy: un blocco di tutto non si scrive (il FortiGate blocca già, e una local-in che nega tutto bloccherebbe anche IKE), e una regola che apre tutto dalla WAN apre solo il ping. Il central NAT è una scelta dell'utente: il NAT di origine va nella `central-snat-map`, e il lettore FortiOS legge local-in e central NAT, così la verifica segue anche questi. Da un FortiGate (refresh) si converte una VDOM alla volta: VIP, IP pool e NAT delle policy si portano come sono, i link tra VDOM no; profili di sicurezza, HA, FortiSwitch e FortiAP gestiti, le altre VDOM e le sezioni che il generatore non scrive sono elencati come non portati. Gli script per FortiManager sono la stessa config divisa in due: oggetti, policy e central NAT per «Policy Package o ADOM Database», il resto per «Device Database». Un template CLI di FortiManager si riconosce dalle variabili `$(nome)` e si legge come una config FortiOS parziale, con le righe delle variabili segnate. La verifica prova i flussi dei tunnel dentro i tunnel; con l'SD-WAN segue sul FortiGate il membro da cui esce la sorgente. La versione proposta nel lookup tra le sedi diventa una issue a parte ([#72](https://github.com/TehMaat/Network-Config-Viewer/issues/72)) |
| Versione proposta nel lookup tra le sedi ([#72](https://github.com/TehMaat/Network-Config-Viewer/issues/72)) | Solo nel lookup, apparato per apparato: il pannello elenca gli apparati con una versione proposta e per ognuno si sceglie la versione attuale o una proposta. La correlazione si rifà con la proposta al posto dell'attuale solo per il lookup; la mappa, i problemi e le altre viste restano sulla versione attuale, quindi niente «mappa con le proposte». La proposta non ha show (non è ancora applicata). Il lettore FortiOS riconosce solo il segnaposto `CHANGE-ME` della chiave, mai una chiave vera: un passaggio da un tunnel con il segnaposto è «da verificare», con una nota, perché il tunnel non sale finché non si scrive la chiave vera |
| Lettore Cisco NX-OS ([#77](https://github.com/TehMaat/Network-Config-Viewer/issues/77)) | Il lettore estende quello di Cisco IOS: VLAN, route-map, prefix-list e ACL si leggono con lo stesso codice, il resto (interfacce, VRF, BGP, OSPF, gruppi, vPC, FEX) ha le sue regole. Livello e accensione di una porta senza niente scritto dipendono dal modello e da `system default switchport`: si deducono dalle altre porte del file, perché NX-OS scrive solo ciò che è diverso dal default, e quando non si può dire il valore è «da verificare». La coppia vPC è nel modello neutro (`pair`, con `kind`), così che VSX e le altre coppie usino le stesse viste e gli stessi controlli; l'altro switch si trova dal keepalive, dal peer-link cablato e dal dominio, e se le stesse reti di gestione ci sono in due siti conta il dominio. Il peer-link è un LAG con origine `vpc`, dedotto finché LLDP o CDP non lo verificano. Il conto dei cavi di un LAG verso una coppia somma le porte dei due switch. I gateway virtuali HSRP e VRRP sono indirizzi dell'apparato: un next hop che li usa porta allo switch con la priorità più alta. Il modello viene dagli show (`show inventory`, poi `show version`), e con quello si disegna il frontale. Le porte dei FEX hanno il loro pannello nella vista delle porte, ma non sono nei rack: un FEX è un altro apparato, da aggiungere a mano. Esempi inventati e formati degli show da verificare su apparati reali |
| Lettore Aruba AOS-CX ([#79](https://github.com/TehMaat/Network-Config-Viewer/issues/79)) | Il lettore estende quello di Cisco IOS, come quello dei Nexus: route-map, prefix-list, OSPF e BGP si leggono con lo stesso codice, il resto ha le sue regole. Livello e accensione di una porta senza niente scritto dipendono dalla serie, che si riconosce dalle due lettere della versione (LL, GL, TL… nascono spente e di livello 3; FL, ML, PL… accese e di livello 2); con una serie sconosciuta il valore è «da verificare». I membri di un LAG prendono VLAN e modalità LACP dal LAG, perché AOS-CX le scrive solo lì. La coppia VSX usa il modello, le viste e i controlli della coppia vPC (`pair` con `kind: vsx`), con le parole di VSX nei testi; in più si controlla il ruolo, e il gateway virtuale si confronta con il suo MAC. Il prompt è uguale a quello di Cisco: per i comandi che esistono su tutti e due (`show version`, `show vlan`, `show arp`, tabella MAC) decide l'intestazione dell'output, e le righe si leggono dalle parole, non dalla posizione delle colonne. Un 6400 ha i moduli come uno chassis Nexus, senza frontale nella libreria. Il codice HPE ha una lettera di revisione: se la libreria non ha JL727B si disegna JL727A. Esempi inventati; i formati di `show vsx`, `show vsf`, `show lacp interfaces`, `show interface brief` e `show power-over-ethernet brief` sono da verificare su apparati reali |
| Lettore ArubaOS-Switch ([#81](https://github.com/TehMaat/Network-Config-Viewer/issues/81)) | Le VLAN elencano le porte, quindi il lettore le rigira: ogni porta ha le sue VLAN, con il riferimento alle righe che la nominano, anche se non ha un blocco suo. Solo untagged è accesso; una sola VLAN con tag segnata `voice` è accesso con VLAN voce; il resto è trunk, senza VLAN nativa se ci sono solo VLAN con tag: in quel caso il controllo della nativa tra i due lati non si fa. Un elenco che mescola prefissi diversi (`1/1-2/4`) non si indovina: resta tra le righe non interpretate. `trunk … trkN` è un LAG e i membri prendono le VLAN del trunk. 802.1X si mostra su una porta solo se è acceso su tutto lo switch. Le porte dei collegamenti VSF non hanno VLAN. Intestazione `hpStack_…`: il modello è quello del primo membro. Il prompt è quello di Cisco, quindi per gli show decide l'intestazione dell'output. La devicetype-library non segna le porte PoE di tutti i modelli: vale anche il nome (`PoE+`). Esempi inventati; i formati di `show stacking`, `show vsf`, `show lacp`, `show power-over-ethernet brief` e di `show version` con `Image stamp` sono da verificare su apparati reali |
| Lettore HPE Comware ([#83](https://github.com/TehMaat/Network-Config-Viewer/issues/83)) | I valori non scritti contano: un trunk permette solo la VLAN 1, e la VLAN nativa si mostra solo se è permessa. Una porta hybrid con una sola VLAN senza tag, uguale al pvid, e al più la VLAN voce con tag è accesso; le altre restano hybrid, con i due elenchi. Il numero del gruppo di un LAG è lo stesso per `Bridge-` e `Route-Aggregation`: decide se la porta è di livello 3. Le porte dei collegamenti IRF non hanno VLAN. 802.1X, autenticazione MAC e port security si mostrano su una porta solo se accese su tutto lo switch. Alla fine di un `packet-filter` il traffico passa, al contrario di Cisco: l'ACL ha un esito implicito suo, che cambia con `packet-filter default deny`. Il modello non è nella config: viene da `display version` (nome) o `display device manuinfo` (codice), membro per membro; il nome si confronta con la devicetype-library senza marca, serie e watt. Senza output `display`, uno stack ha i membri ma non i frontali del modello. Esempi inventati; i formati di `display irf`, `display device manuinfo` e `display poe interface` sono da verificare su apparati reali |
| Lettore Aruba Instant ([#85](https://github.com/TehMaat/Network-Config-Viewer/issues/85)) | La config è una per tutto il cluster: l'apparato è il virtual controller, con un tipo suo sulla mappa («WiFi»), senza frontale e fuori dai rack, perché è uno degli access point. Gli access point sono un gruppo sotto di lui, come i FortiAP, ma ognuno ha il cavo dalla porta del suo switch: LLDP vince sulla descrizione della porta. Nella config hanno solo il MAC, a meno di `per-ap-settings`: si uniscono a quelli di `show aps` per nome, indirizzo o MAC nella tabella ARP. Il ruolo di un SSID è la `wlan access-rule` con lo stesso nome del profilo: si legge come ACL con la sorgente «qualsiasi» e le applicazioni come protocolli sconosciuti. VLAN `guest` (3333) o con un ambito DHCP del cluster: il traffico non esce sugli switch, quindi il controllo delle VLAN la salta. Il controllo guarda anche le zone: un access point trasmette gli SSID senza zona e quelli della sua. Un `wlan virtual-ap` dice che la config è di un mobility controller, che non è letto. Formati dalla guida dei comandi di Instant 6.4; le colonne della 8.x e il vicino LLDP visto dall'access point sono da verificare su apparati reali |
| Lettore TP-Link JetStream ([#89](https://github.com/TehMaat/Network-Config-Viewer/issues/89)) | La config somiglia a quella Cisco, quindi il lettore estende quello di IOS e cambia ciò che differisce. Il riconoscimento usa la prima riga `!T2600G-28TS`, o i comandi che scrive solo JetStream quando manca. Ogni porta nasce senza tag nella VLAN 1: se qualcuno aggiunge un'altra VLAN senza tag e non toglie la 1, la porta resta in due VLAN e si mostra come `general`, senza correggerla. Una sola VLAN senza tag, uguale al PVID, è una porta di accesso, anche con la VLAN voce con tag; con altre VLAN con tag è un trunk. I membri di un LAG prendono le VLAN del LAG, e un LAG senza VLAN prende quelle dei membri. LLDP nasce spento e CDP non c'è. Le maschere delle porte nelle ACL diventano porte o intervalli; quelle con i buchi restano scritte com'è la riga. Il formato della config intera non è nelle guide TP-Link: è ricostruito dai comandi ed è da verificare su apparati reali |
| Lettore Ubiquiti EdgeSwitch ([#91](https://github.com/TehMaat/Network-Config-Viewer/issues/91)) | Il sistema è FASTPATH, usato anche da altre marche: si riconosce solo da `!System Description "EdgeSwitch …"`, o da `poe opmode`, che scrive solo Ubiquiti. La config non ha rientri: il blocco finisce al suo `exit`. **Le porte con i soli valori predefiniti non sono scritte**: con il modello noto si prendono dal catalogo dei frontali e si segnano come predefinite, senza righe di origine. La modalità di una porta si ricava da `vlan participation`, `vlan tagging` e `vlan pvid` con le stesse regole di JetStream, in un modulo comune ai due lettori; i membri di un LAG prendono le VLAN del LAG, statico finché non c'è `no port-channel static`. `3/N` diventa `lagN`, `4/N` la VLAN di `vlan routing`; negli show `4/N` resta com'è, perché solo la config dice di quale VLAN è. `network parms` diventa un'interfaccia `network` nella VLAN di `network mgmt_vlan`. L'802.1X globale vale su ogni porta non `force-authorized`. LLDP è spento finché non è scritto sulla porta, come dice la guida: da verificare. Il prompt `(nome) #` separa i suoi show da quelli di EdgeOS. Gli switch UniFi hanno una CLI simile ma la loro config vera è nel backup del controller: restano fuori |
| Import delle prese ([#94](https://github.com/TehMaat/Network-Config-Viewer/issues/94)) | Il core (`src/rack/import.ts`) riceve tabelle, che la web legge da CSV o da Excel (ExcelJS), e ne fa un piano riga per riga: niente cambia prima della conferma. Riempie i patch panel dei rack e non ne crea, perché il file non dice in quale unità stanno. Una cella vuota non cancella. Se non torna solo la porta, nome e nota si importano lo stesso; se la stessa porta finirebbe su due prese non si collega a nessuna delle due nuove, e si ricontrolla finché il risultato non è coerente, così lo scambio di due porte funziona. Nel modello le colonne sono di testo, perché Excel trasforma `1/1/2` in una data. NetBox: i formati vengono dal codice delle sue tabelle (3.4, 3.7, 4.2 e attuale); vince il cavo della front port, dove va la bretella, e quello della rear port conta solo se arriva a un apparato del cliente; l'etichetta della rear port vale solo se ha una front port sola (non per le dorsali); le prese senza cavo non diventano libere, perché potrebbero essere solo non documentate. I nomi dei patch panel e degli apparati devono essere gli stessi: una tabella di corrispondenza non c'è |
| Conversione degli switch ([#96](https://github.com/TehMaat/Network-Config-Viewer/issues/96)) | Come per i firewall si parte dal modello neutro (`src/convert-switch`): le scelte sono un piano (sistema, modelli dei membri, altri switch, porte cambiate a mano), salvato in `migration.json` nella voce `switches`, senza cambiare la versione del formato. Il piano è dello switch da cui si parte, che porta con sé gli altri. La configurazione passa da una forma neutra (`NewSwitchConfig`) e solo alla fine è scritta con le parole di IOS-XE o di AOS-CX, così la verifica confronta ciò che si voleva con ciò che si rilegge. Porte proposte: stesso numero, frontale su frontale, uplink su uplink, il secondo switch dopo il primo; le porte non usate cedono il posto. Una porta spostata su una occupata scambia le due. I moduli di rete dei Catalyst sono in una tabella dell'app, perché la libreria non ne ha le porte. Quando due metà di una coppia vanno su uno stack, l'indirizzo virtuale diventa quello dell'interfaccia e il peer-link sparisce; su un CX che fa VSX il gateway usa active-gateway con un MAC locale, altrimenti VRRP; su IOS-XE resta HSRP o VRRP. Le righe di ACL che l'altra marca non sa dire restano come commento e sono segnalate. Ciò che non è della porta o del livello 3 (AAA, SNMP, NTP, QoS, spanning tree globale) non si scrive: è nella lista. Nessuna password o chiave è copiata. La verifica gira da sola a ogni cambio, perché costa pochi millesimi di secondo |
| Cablaggio sul rack ([#98](https://github.com/TehMaat/Network-Config-Viewer/issues/98)) | È una sezione della conversione dello switch, non una vista a sé: cambia solo la proposta delle porte, quindi configurazione e verifica seguono da sole. Posto e criterio stanno nel piano (`members[].rack`, `members[].unit`, `cabling`), in `migration.json`; senza scelte il nuovo switch prende le unità dei vecchi, nell'ordine. Il criterio di partenza resta *stesso numero*, che non tocca i cavi. *Cavi dritti* assegna prese e porte con l'algoritmo ungherese: conta la distanza tra le colonne, poi le unità, e solo dopo la fila; uplink, PoE e tipo di porta pesano più di ogni distanza. *Per VLAN* riempie le porte VLAN per VLAN, nell'ordine delle prese. Le scelte a mano vincono sempre. Due cavi si incrociano quando le due prese e le due porte sono in ordine opposto, da sinistra a destra: la fila sopra o sotto non conta. Le lunghezze sono quelle in commercio (0,5, 1, 1,5, 2, 3 e 5 m), stimate da unità e colonne e dichiarate come stime; tra rack diversi non si stimano. Le colonne sono quelle dei frontali a due file, con uno spazio ogni 12 porte: bastano per ordinare i cavi, non per misurare un modello. I rack del cliente non cambiano finché il lavoro non è fatto ([#100](https://github.com/TehMaat/Network-Config-Viewer/issues/100)) |
| Patch list e verifica dopo il cambio ([#100](https://github.com/TehMaat/Network-Config-Viewer/issues/100)) | Due sezioni della conversione dello switch, sugli stessi dati. La lista nasce dai cavi delle prese (#98) e dalle porte in uso che non ne hanno; di un cavo tra due vecchi switch si scrive un capo solo. **PDF**: scritto dall'app (`export/pdf.ts`), con l'Helvetica che ogni lettore ha già e le sue larghezze; niente librerie per una tabella. Un carattere fuori da WinAnsi diventa un punto interrogativo. **Pagina per il telefono**: un file HTML con lo script dentro e niente da fuori; le spunte stanno in `localStorage`, con l'identità del cavo e della porta di arrivo, così una lista rifatta tiene quelle dei cavi che non sono cambiati. Se il browser non può salvare, la pagina lo dice. **Verifica**: prima gli `show` dei vecchi switch, dopo quelli del nuovo. Un vicino LLDP o CDP vale più di un MAC, che si cerca con la sua VLAN, perché due porte dello stesso firewall possono avere lo stesso; i MAC di un aggregato valgono per le sue porte accese. Quando il nuovo switch ha il nome del vecchio li distinguono i nomi delle porte; se sono uguali anche quelli non si sceglie niente e decide l'utente. **Rack aggiornati**: dopo, le prese stanno sulle porte nuove e non si possono più leggere come vecchie (su due Catalyst i nomi sono gli stessi); perciò il piano segna la data (`done` in `migration.json`), fissa porte e posti e non propone più niente. Un apparato senza configurazione è segnalato una volta sul suo posto nel rack, non da ogni sua presa |
| Una release per ogni versione, anche con la CI lenta ([#93](https://github.com/TehMaat/Network-Config-Viewer/issues/93)) | Su `main` ogni commit ha la sua esecuzione: in un gruppo solo GitHub ne tiene una in attesa e annulla le altre, con le loro release. Ogni job ha un limite di tempo (10 minuti i controlli, 40 Docker e browser, 5 la release). Il «blocco» del 23/12 era il mirror Azure di Ubuntu, a 24 kB/s: dopo 4 minuti i pacchetti di sistema dei browser si riprendono da un altro mirror. Se due esecuzioni finiscono in ordine inverso, «Latest» resta la versione più alta |
| Modalità server ([#104](https://github.com/TehMaat/Network-Config-Viewer/issues/104)) | Si accende con `NCV_SERVER_NAME`: senza, l'app resta quella del PC, senza utenti e solo su `localhost`. Il server parte solo con un certificato o con `NCV_PROXY=1` dietro un reverse proxy che fa HTTPS, e risponde solo al suo nome. Utenti dell'app, in `users.json` nel volume dei dati, con password (scrypt di Node, nessuna libreria) e codice TOTP (RFC 6238, scritto nel progetto) obbligatorio; il QR si disegna nel browser con uqr 0.1.3 (MIT, senza dipendenze). Il primo amministratore si crea dalla riga di comando del container, così nessuno può prendersi un server appena acceso. Ogni rotta dichiara chi la può chiamare, e un test fallisce se una non lo fa. Un cliente riservato risponde come se non esistesse. Sessioni in memoria: 2 ore senza uso, 12 al massimo; se scadono, l'accesso si chiede sopra la pagina e la chiamata si ripete. Chi è in sola lettura prova le viste senza salvare, invece di trovarle bloccate. Per la libreria SSH delle parti dopo si parte da `ssh2` in TypeScript, da verificare |
| Lavoro condiviso ([#106](https://github.com/TehMaat/Network-Config-Viewer/issues/106)) | Mappa, rack e conversioni hanno una versione (ETag, lo sha256 del file): chi salva dice da quale parte, e se nel frattempo è cambiata il server rifiuta. Sul server del team la versione è obbligatoria. **Unione** a tre vie nel core (`merge.ts`), elemento per elemento: cose diverse si uniscono da sole, la stessa cosa si chiede a chi salva per secondo, una scelta sola per tutto l'elenco. Un posto nel rack occupato da due elementi conta come la stessa cosa. **Aggiornamento**: la pagina chiede ogni 15 secondi invece di tenere aperto un canale (WebSocket), perché passa da ogni reverse proxy e basta per pochi colleghi; la domanda non tiene viva una sessione abbandonata. I file nuovi si segnalano e si leggono quando l'utente vuole. **Cronologia** in `history.jsonl` per cliente, solo sul server del team: dice chi e che cosa, senza versioni di prima, e resta fuori dallo zip perché contiene i nomi delle persone. **Copia** dell'archivio in `.tar.gz` scritto e letto a flusso, con poche righe nostre al posto di una libreria: il formato si apre con ogni `tar`. Il ripristino riporta solo i clienti che mancano, controllati con lo sha256, così non può rovinare un lavoro in corso. Gli utenti sono solo nella copia fatta da riga di comando: chi la usa legge già tutto il disco |
| Lettura via SSH ([#108](https://github.com/TehMaat/Network-Config-Viewer/issues/108)) | La fa il server dell'app, sul PC o in azienda, con `ssh2` 1.17.0 fissata (MIT); la 2.0.0, uscita da pochi giorni, si valuta più avanti. Le sue parti native facoltative non si installano. **Comandi** in un elenco fisso (`live/commands.ts`), senza testo libero dall'API; un test controlla che siano solo di lettura e che l'app li sappia leggere tutti. **Risultato**: un log di sessione come quelli copiati dal terminale (#66), senza i segni delle pagine, i codici di controllo e i comandi rifiutati; senza la config non si salva niente. **Impronta** della chiave SSH confermata dall'utente e salvata in `devices.json` con indirizzo e porta; prima della conferma non parte nessuna password. **Password** provata una volta sola: il primo apparato si legge da solo, gli altri quattro alla volta, e al primo rifiuto ci si ferma, per non bloccare un account comune a tutti. Salvarle richiede una chiave in un file fuori dal volume (`NCV_CREDENTIALS_KEY`): AES-256-GCM, legate a cliente, apparato, indirizzo, porta e impronta, così chi cambia l'indirizzo non se le fa mandare. Stanno in `credentials.json`, fuori da zip e copie. Il server non si collega mai a se stesso né a indirizzi link-local o multicast. **Più letture** dello stesso apparato: la data è quella della lettura, e lo stato viene solo dall'ultima, altrimenti i MAC di ieri si mischierebbero a quelli di oggi. Sui prompt e sulle pagine degli apparati veri resta la prova sul campo |
| Lettura via SSH delle altre marche ([#110](https://github.com/TehMaat/Network-Config-Viewer/issues/110)) | Ogni sistema è una **ricetta** in `live/commands.ts`: forma del prompt, che cosa rispondere prima di averlo, come togliere le pagine, comandi. **Pagine**: si spengono solo con comandi che valgono per la sessione; su FortiOS e Aruba Instant, dove servirebbe cambiare la config o il comando non c'è, l'app le gira e toglie i segni. **VDOM**: la config intera dal livello più alto, poi `config global` e `sudo <vdom> …` per lo stato. Mai `config vdom` ed `edit`, che con un nome sbagliato creerebbero una VDOM; i nomi vengono dalla config letta e passano solo se fatti di lettere, cifre, `-` e `_`. Il core legge `sudo <vdom> comando` come dato in quella VDOM. **Check Point**: solo la config di Gaia, che si riconosce anche in un log di clish; la policy resta quella del management. **Gateway UniFi**: solo lo stato; un vecchio USG non si propone, perché risponde come un EdgeRouter. I contatori delle policy del FortiGate vogliono gli ID nel comando: arrivano con l'API (parte 5). Prompt, pagine e modi di entrare seguono la documentazione, Netmiko e Oxidized: **restano da provare su apparati veri**. I test leggono ogni marca da un apparato finto e controllano che il modello sia quello della config di esempio |
| API di FortiGate e FortiManager ([#112](https://github.com/TehMaat/Network-Config-Viewer/issues/112)) | Le chiamate sono un elenco fisso in `live/fortinet.ts`, tutte di lettura: `GET` e backup sul FortiGate (dalla 7.6 il backup è una `POST`), `get` sul FortiManager più login, logout e `checkout/revision`; nessun ADOM viene bloccato. **Certificato**: quasi sempre autofirmato, quindi si conferma la sua impronta come per la chiave SSH, a ogni connessione e prima di inviare qualsiasi cosa; i redirect non si seguono. **Token**: uno per apparato, solo nella pagina o cifrato, mai nell'elenco degli apparati; per il FortiGate SSH resta la prima scelta, perché il backup via API può volere il profilo `super_admin`. Se il backup è rifiutato si salva solo lo stato. **File**: un log con un prompt e la risposta come arriva, così ogni dato riporta ai suoi caratteri. **FortiManager**: ogni pacchetto è un contesto, come una VDOM, con gli oggetti dell'ADOM; il JSON si riscrive come config FortiOS e lo legge il lettore di FortiOS, poi ogni elemento torna al suo posto nel JSON. Gli oggetti con valori per apparato si leggono con quello comune, con un avviso. **Non è un firewall**: fuori dalla mappa e dai rack, senza lookup, perché non ha rotte; i flussi si provano sulle config dei FortiGate, che arrivano come ultima revisione. Un oggetto è inutilizzato solo se non lo usa nessun pacchetto. Formati dalla documentazione e dalle collection Ansible di Fortinet: **restano da provare su apparati veri** |
| API di UniFi ([#114](https://github.com/TehMaat/Network-Config-Viewer/issues/114)) | Si usano le chiamate che fa l'interfaccia della Network application, non l'API ufficiale, che dice troppo poco di porte, regole e VPN: elenco fisso in `live/unifi.ts`, tutte `GET` più login e logout. **Tre strade** con le stesse chiamate: console con UniFi OS (`/proxy/network`), applicazione su un server, cloud (`api.ui.com`, il connettore verso la console). **Accesso**: dal controller conviene un amministratore locale in sola lettura; la chiave API è a scelta, perché non è certo che ogni versione la accetti per queste chiamate; niente account con secondo fattore. Il cloud ha un indirizzo solo, scritto nel codice, con il certificato controllato dalle CA pubbliche invece che dall'impronta. **Siti**: un controller può ospitare più clienti, quindi l'elenco di siti e console non finisce mai nel file, si può leggere un sito solo, e una password salvata vale solo per quella console e quel sito. Le impostazioni generali dell'applicazione non si chiedono: hanno solo segreti in più. **File**: le risposte come arrivano; l'app le mostra nella forma del backup, con `collections` per la configurazione e `state` per lo stato, così il lettore è uno solo. Tunnel e rotte in uso restano alla lettura via SSH del gateway. Nomi dei campi presi dalle librerie pubbliche (aiounifi, go-unifi): **restano da provare su controller veri** |
| API di Omada ([#116](https://github.com/TehMaat/Network-Config-Viewer/issues/116)) | Si usa la **Open API ufficiale** di TP-Link, documentata campo per campo e presente dalla versione 5.12: a differenza di UniFi dice tutto quello che serve. Elenco fisso in `live/omada.ts`, tutte `GET` più la `POST` che chiede il permesso di due ore. **Accesso**: Client ID e Client secret di un'applicazione in sola lettura, propri di ogni controller, quindi mai l'utente e la password comuni della finestra. **Cloud**: tre indirizzi fissi, uno per regione, con il certificato controllato dalle CA pubbliche; si legge solo ciò che TP-Link ospita (piano Standard), perché la API di un controller locale risponde solo al suo indirizzo. Restano fuori i gateway con il controller dentro e le versioni prima della 5.12: servirebbe l'accesso dell'interfaccia web, non documentato. **Lettore**: le risposte come arrivano, mostrate con `collections` e `state` come per UniFi; la lettura del JSON è in comune (`drivers/json-reader.ts`). **Regole**: i tre elenchi (EAP, Switch e Gateway ACL) sono livelli ordinati, come i layer di Check Point, e ciò che non corrisponde passa; una regola legata a porte, VLAN o SSID (`appliedTo`) resta «da verificare» perché il punto di ingresso non si conosce. Nella conversione verso FortiGate vanno solo quelle del gateway. **Senza gateway** non se ne inventa uno. I dettagli dei Wi-Fi non si chiedono, perché ne hanno le password. L'ordine dei tre elenchi, le regole predefinite e i numeri dei protocolli **restano da provare su reti vere** |

## 3. Architettura

```mermaid
flowchart LR
    subgraph IN["Input"]
        F["File di configurazione<br/>txt · conf · zip · json · xml"]
        S["Output di show<br/>porte · tunnel · BGP · LLDP/CDP"]
        L["Lettura live SSH/API<br/>(fase server)"]
    end
    F --> R["Riconoscimento<br/>marca · OS · modello"]
    S --> R
    L -.-> R
    R --> P["Parser per marca<br/>(plugin)"]
    P --> M[("Modello neutro<br/>per apparato")]
    M --> C["Correlazione<br/>tra apparati"]
    C --> I[("Grafo<br/>dell'infrastruttura")]
    I --> V["Viste grafiche<br/>mappa · apparati"]
    I --> A["Analisi<br/>lookup · pulizia · coerenza · confronto"]
    I --> X["Migrazione<br/>mappature e trasformazioni"]
    X --> G["Generatori per marca<br/>FortiOS · FortiManager · AOS-CX · IOS-XE · Meraki"]
    G --> O["Config nuova<br/>report · patch list"]
    O -.->|verifica con rilettura e confronto| P
```

### Principi

1. **Modello neutro al centro.** Ogni parser traduce la config della sua marca in una struttura comune (interfacce, VLAN, LAG, routing, VPN, SD-WAN, ACL, policy, oggetti…). Viste, analisi e migrazioni lavorano solo su quella: aggiungere una marca non richiede di toccare l'interfaccia.
2. **L'infrastruttura è più della somma degli apparati.** Dopo la lettura dei singoli apparati, un passaggio di *correlazione* li collega tra loro:
   - un tunnel IPsec si abbina al peer il cui IP di interfaccia corrisponde al `remote-gw`;
   - una sessione BGP si abbina all'apparato che possiede l'IP del neighbor, anche dentro un range dinamico dell'hub;
   - due interfacce nella stessa subnet diventano un collegamento L3;
   - i vicini LLDP/CDP diventano cavi, e più cavi verso lo stesso vicino diventano un LAG.

   Ogni collegamento riporta la sua fonte: verificato (LLDP/CDP), dedotto (descrizioni, subnet, IP del peer) o inserito a mano. Si può confermare o correggere, e si possono aggiungere collegamenti che nessuna fonte vede, per esempio verso apparati non gestiti. Quando le fonti non sono d'accordo, la differenza viene segnalata: per esempio la descrizione della porta dice un nome e LLDP ne vede un altro.
3. **Lettori e generatori separati.** Per ogni marca possono esistere un *lettore* (parser) e un *generatore* (che scrive la config). Di lettori ne servono tanti, di generatori pochi: solo per le destinazioni delle migrazioni (FortiGate/FortiManager, Aruba, Cisco, Meraki).
4. **Tracciabilità riga per riga.** Ogni oggetto del modello ricorda da quali righe del file proviene, così dalla grafica si salta sempre alla config originale. Ogni riga del file è classificata come *compresa*, *ignorata di proposito* (commenti, banner) o *sconosciuta*, e la percentuale di copertura è sempre visibile. In migrazione è ciò che garantisce di sapere cosa **non** è stato portato.
5. **I default contano.** La running-config non mostra i valori di default: per esempio su un Catalyst una porta senza `switchport mode` non è "access", ma negozia la modalità con DTP. Il parser deve conoscere i default per marca e versione, altrimenti la migrazione perde informazioni senza che nessuno se ne accorga.
6. **Verifica automatica.** Una config generata viene riletta con il parser della marca di destinazione e confrontata con la sorgente: stesse VLAN sulle stesse porte, stesso esito sugli stessi flussi di traffico.

### Parsing in due stadi

1. **Albero sintattico generico**, uno per *famiglia di sintassi* (non per marca), con il numero di riga di ogni nodo:

   | Famiglia di sintassi | Marche |
   |---|---|
   | Indentazione | Cisco IOS/IOS-XE/NX-OS/ASA, Cisco Small Business (con i blocchi chiusi da `exit`), Aruba AOS-CX, ArubaOS-Switch, Aruba Instant/controller, TP-Link JetStream, Ubiquiti EdgeSwitch (senza rientri: blocchi chiusi da `exit`) |
   | Blocchi `config / edit / set / next / end` | FortiOS (FortiGate), FortiSwitchOS, script e template CLI di FortiManager |
   | Blocchi separati da `#` + indentazione | HPE Comware |
   | Graffe o comandi `set` | Juniper Junos, Ubiquiti EdgeRouter (EdgeOS), VyOS |
   | JSON | Check Point (ShowPolicyPackage), Meraki, UniFi, Omada, API FortiManager |
   | XML | Sophos Firewall, pfSense, OPNsense |

2. **Driver di marca**: legge l'albero e popola il modello neutro, conoscendo default, nomi delle interfacce e particolarità di ogni versione.

Così il lavoro sulla sintassi si fa una volta per famiglia, e ogni nuova marca costa solo il suo driver.

Nella fase 0 ci sono i parser generici delle due famiglie dell'MVP: indentazione e blocchi `config / edit / set / next / end`. Gestiscono anche i casi che rompono le regole: valori FortiOS tra virgolette su più righe (certificati, chiavi, messaggi), righe FortiOS tagliate alla larghezza del terminale in una config copiata da una sessione ([#50](https://github.com/TehMaat/Network-Config-Viewer/issues/50)), VDOM con i blocchi a colonna 0, banner Cisco con delimitatore (`^C` o il carattere ETX), catene di certificati chiuse da `quit`, intestazione e blocchi `exit` dei Cisco Small Business. Un file da 20 MB si legge in meno di un secondo, fuori dal thread dell'interfaccia.

Nella fase 1 ci sono i driver di marca dell'MVP, in `packages/core/src/drivers`:

- **Cisco IOS, IOS-XE e Small Business**: interfacce e modalità delle porte (con i default di DTP e dei trunk), liste `allowed vlan` con `add`, `remove` ed `except`, modalità `general` dei Small Business, VLAN anche quando le tiene il VTP, port-channel, stack e posizione delle porte, SVI, PoE, 802.1X/MAB, port security, VLAN voce, ACL e object-group con i punti in cui sono applicati, rotte statiche, policy route, OSPF, BGP, route-map e prefix-list.
- **FortiOS 7.0–8.0**: VDOM come contesti separati, interfacce e zone, indirizzi e gruppi (con le esclusioni), servizi, VIP, IP pool, policy nell'ordine reale, rotte statiche anche verso le zone SD-WAN, policy route, BGP con gruppi e range dinamici, OSPF, route-map, prefix-list, IPsec con fase 1, fase 2 e ruolo ADVPN, SD-WAN. Gli oggetti predefiniti (`all`, `ALL`, `HTTP`, `HTTPS`, `DNS`…) si aggiungono quando le policy li usano senza definirli.

Ogni driver classifica le righe (copertura), collega i nomi alla loro definizione e segna i valori di default. Il modello si costruisce nel Web Worker: un FortiGate con 10.000 policy si legge in meno di mezzo secondo.

Nella fase 2 c'è la correlazione, in `packages/core/src/correlate` (principio 2):

- **cavi e LAG**: dai vicini LLDP e CDP degli show, e dalle descrizioni delle porte che contengono l'hostname di un altro apparato, con la sua porta se c'è; i cavi tra i membri di due port-channel o aggregati diventano un solo LAG;
- **subnet condivise**: due apparati nella stessa subnet sono un collegamento L3, più apparati un segmento (per esempio la rete di gestione);
- **uscite Internet**: interfacce WAN, membri underlay SD-WAN e rotte di default verso un next hop pubblico fuori dal cliente;
- **tunnel IPsec**: il `remote-gw` (o il nome DDNS) porta all'interfaccia di un altro apparato, dove si cerca il tunnel statico che punta indietro o quello dial-up; il peer fuori dal cliente lascia il tunnel con un solo lato;
- **sessioni BGP**: l'IP del neighbor è di un altro apparato, dove c'è il neighbor opposto o un `neighbor-range` che lo contiene; una sessione sugli IP dei tunnel ricorda il tunnel che la porta;
- **adiacenze OSPF** tra interfacce di due apparati nella stessa subnet, e **scorciatoie ADVPN** dagli show delle filiali.

Gli indici per IP, hostname e interfaccia evitano di confrontare ogni apparato con tutti gli altri: un cliente di 150 apparati si mette insieme in pochi millisecondi.

### Come ottenere l'input per ogni marca

| Marca | Come esportare la configurazione | Formato |
|---|---|---|
| FortiGate | Backup dalla GUI, oppure `show full-configuration` | testo `config/edit/set` |
| FortiSwitch e FortiAP gestiti dal FortiGate | Niente da esportare: la loro configurazione è dentro quella del FortiGate | testo `config/edit/set` |
| FortiSwitch autonomo | Backup della configurazione | testo `config/edit/set` |
| FortiAP e FortiSwitch gestiti dal cloud Fortinet | API (fase server) | JSON |
| FortiManager | Template CLI (testo); policy package e oggetti via API JSON-RPC | testo / JSON |
| Cisco IOS/IOS-XE/NX-OS, ASA | `show running-config` | testo indentato |
| Cisco Small Business (Sx300–Sx550X, CBS, Catalyst 1200/1300) | `show running-config` o backup della configurazione dalla GUI | testo con intestazione `config-file-header` |
| Aruba AOS-CX | `show running-config` | testo indentato |
| ArubaOS-Switch (ex ProCurve) | `show running-config` | testo |
| HPE Comware | `display current-configuration` | testo |
| Juniper (SRX, EX) | `show configuration \| display set` | comandi `set` |
| Check Point | ShowPolicyPackage sul Management Server (tar.gz con JSON), più `show configuration` di Gaia per interfacce e rotte dei gateway | JSON + testo |
| Sophos Firewall | Backup & firmware → Import export → configurazione completa | .tar con `Entities.xml` |
| pfSense (Netgate) | Diagnostics → Backup & Restore → scarica la configurazione | `config.xml` |
| OPNsense | System → Configuration → Backups → scarica la configurazione | `config.xml` |
| Ubiquiti EdgeRouter, VyOS | `show configuration commands` | comandi `set` |
| Ubiquiti EdgeSwitch, TP-Link JetStream | `show running-config` | testo (JetStream: prima riga `!` con il modello, blocchi separati da `#`; EdgeSwitch: niente rientri, blocchi chiusi da `exit`) |
| Meraki | Dashboard API (fase server) | JSON |
| Ubiquiti UniFi | il backup `.unf` della Network application (Impostazioni › Sistema › Backup, anche gli automatici); lo stato del gateway con SSH: `cat /data/udapi-config/ubios-udapi-server/ubios-udapi-server.state`; le API del controller o del cloud, dal server (#114) | backup cifrato con il database in BSON; JSON |
| TP-Link Omada | la Open API del controller, locale (dalla 5.12) o nel cloud di TP-Link, dal server (#116); il backup del controller ha un formato non documentato e non si legge | JSON |
| Aruba AP | Instant: `show running-config`; controller AOS 8: config del controller; Central: API | testo / JSON |

**FortiSwitch e FortiAP gestiti dal FortiGate.** Con FortiLink e il wireless controller del FortiGate, la configurazione di switch e access point è scritta in quella del FortiGate: porte, VLAN, PoE e MCLAG dei FortiSwitch; SSID, profili radio e access point dei FortiAP. Si leggono quindi insieme al FortiGate, senza file in più. Si può caricare anche la config presa sullo switch (`show full-configuration`), che si unisce allo switch del FortiGate ([#41](https://github.com/TehMaat/Network-Config-Viewer/issues/41)).

**Apparati gestiti da controller o dal cloud** (Meraki, UniFi, Omada, Aruba Central, cloud Fortinet). La configurazione non sta nei singoli apparati ma nel controller, che si interroga via API: per questo arrivano con il server (fase 6). Per UniFi e Omada servono sia i controller locali (Cloud Key, UDM, OC200, software su un server) sia quelli in cloud, perché i clienti li hanno entrambi. In cambio il controller conosce già la topologia (a cosa è collegato ogni apparato) e lo stato delle porte, quindi la mappa si costruisce anche senza LLDP. Per UniFi il backup del controller anticipa la lettura ([#61](https://github.com/TehMaat/Network-Config-Viewer/issues/61)): gateway, switch e access point si leggono dal file `.unf`, con gli uplink che conosce il controller; le API restano alla fase 6.

### Comandi show utili

Senza show la mappa mostra la configurazione, cioè cosa *dovrebbe* succedere. Con gli show si sovrappone lo stato reale: cosa succede davvero.

| Comando Cisco | Cosa aggiunge |
|---|---|
| `show version`, `show inventory` | Modello esatto, numeri di serie, membri dello stack |
| `show interfaces status` | Porte up/down, velocità, tipo (rame/SFP) |
| `show vlan brief` | Nomi delle VLAN. **Indispensabile con VTP in modalità server/client**, perché in quel caso le VLAN non sono nella running-config |
| `show etherchannel summary` | Stato dei port-channel |
| `show cdp neighbors detail`, `show lldp neighbors detail` | Collegamenti con altri apparati, quindi la topologia |
| `show mac address-table` | **Necessario**: i MAC dei dispositivi collegati a ogni porta, con VLAN e tipo (dinamico, statico, sticky). Vale anche per Cisco Small Business, con un formato diverso (vedi sotto) |
| `show ip arp` | L'IP che corrisponde a ogni MAC, letto sul router o sullo switch L3 |
| `show power inline` | Consumo PoE per porta |
| `show ip access-lists` | I match di ogni voce delle ACL, per la pulizia ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44)) |

Per i FortiSwitch gestiti dal FortiGate stato e MAC si leggono dal FortiGate (fase 2, parte 4):

| Comando FortiGate | Cosa aggiunge |
|---|---|
| `execute switch-controller get-conn-status` | Stato di ogni switch gestito (per esempio `Authorized/Up`), versione e indirizzo |
| `diagnose switch-controller switch-info mac-table` | I MAC sulle porte di ogni switch gestito, con la VLAN: è la tabella MAC dello switch |
| `diagnose switch-controller switch-info lldp neighbors-summary` | I vicini LLDP delle porte di ogni switch gestito ([#41](https://github.com/TehMaat/Network-Config-Viewer/issues/41)) |
| `diagnose switch-controller switch-info poe summary` | Il PoE delle porte di ogni switch gestito ([#41](https://github.com/TehMaat/Network-Config-Viewer/issues/41)) |

Gli stessi dati si leggono anche sullo switch, autonomo o gestito ([#41](https://github.com/TehMaat/Network-Config-Viewer/issues/41)); gli show presi su uno switch gestito vanno con lui, per hostname o numero di serie:

| Comando FortiSwitch | Cosa aggiunge |
|---|---|
| `get system status` | Modello, numero di serie, versione |
| `diagnose switch physical-ports summary` | Stato, VLAN e velocità delle porte |
| `diagnose switch mac-address list` | La tabella MAC dello switch; un MAC appreso su un trunk va al trunk |
| `get switch lldp neighbors-summary`, `get switch lldp neighbors-detail` | I vicini LLDP, con nome, porta e indirizzo nel dettaglio |
| `get switch poe inline-status` | Il PoE di ogni porta |

Questi lettori sono scritti su output sintetici: i formati **sono da verificare** con un output reale. Accettano piccole differenze (la colonna dei flag, il tipo del MAC), e quando un output reale non viene letto si correggono con le righe che servono, con i valori cambiati a mano.

**La tabella MAC sulle porte.** Ogni porta configurata riporta i MAC dei dispositivi collegati. Senza `show mac address-table` le porte indicano "tabella MAC non caricata". Alcuni casi da gestire:

- **Formati diversi**: Cisco IOS/IOS-XE scrive `aaaa.bbbb.cccc`, Cisco Small Business `aa:bb:cc:dd:ee:ff` e con colonne diverse. Servono due lettori; nel modello neutro si usa un unico formato.
- **Port-channel**: Cisco riporta i MAC sul `Po`, non sulle porte fisiche membre. Si attribuiscono al port-channel.
- **Trunk e uplink**: si apprendono decine o centinaia di MAC. Si mostra il numero e l'elenco si apre a richiesta. Sulle porte access di solito c'è un MAC, oppure due con telefono e PC in VLAN voce.
- **Statici e sticky**: i MAC fissati con port-security stanno anche nella config e si distinguono da quelli appresi.
- **Porte L3**: non compaiono nella tabella MAC; per loro serve `show ip arp`.
- **È una fotografia**: i MAC scadono dopo un po' (aging, 300 s di default), quindi un dispositivo spento o silenzioso può non comparire.

| Comando FortiGate | Cosa aggiunge |
|---|---|
| `get system status` | Modello, numero di serie, versione, modalità HA |
| `get system interface physical` | Stato e velocità delle porte |
| `get vpn ipsec tunnel summary`, `diagnose vpn ike gateway list` | Tunnel su o giù, peer collegati (anche dial-up) |
| `get router info routing-table all` | Tabella di routing reale |
| `get router info bgp summary` | Sessioni BGP stabilite e prefissi ricevuti |
| `diagnose sys sdwan health-check`, `diagnose sys sdwan service` | Stato degli SLA e membro scelto da ogni regola SD-WAN (i nomi dei comandi cambiano leggermente tra le versioni: da FortiOS 7.4 le regole IPv4 sono in `diagnose sys sdwan service4`) |
| `diagnose firewall iprope show 100004 <id>…` | I contatori di utilizzo delle policy: hit, primo e ultimo hit, pacchetti e byte, hit degli ultimi 8 giorni ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44)) |

**Nella fase 1** l'app legge tutti i comandi delle due tabelle: per Cisco IOS e IOS-XE, per Cisco Small Business con i suoi formati (`show interfaces status`, `show vlan`, `show lldp neighbors`, `show mac address-table`, `show power inline`) e per FortiOS. I comandi si riconoscono anche abbreviati, come `sh int status`. Un file può contenere un solo output o un'intera sessione con più comandi; senza prompt, l'app riconosce il comando dalla forma dell'output e lo dice. Per ogni file di show si vedono l'apparato a cui va, con il motivo, e i comandi letti, che aprono il file alla riga del loro output.

## 4. Modello dati neutro

```
Cliente (nell'archivio dell'app, sul PC)
├── Siti (sede, filiali, datacenter…)
├── Rack: elementi per posizione (U): apparati, patch panel, passacavi, UPS…; prese e cavi presa ↔ porta
├── Apparati: hostname, marca, OS e versione, modello, ruolo, sito, file sorgenti
│   ├── Contesti logici: VDOM FortiGate, contesti ASA, virtual system Check Point, logical system Juniper
│   ├── Interfacce: fisiche, LAG, SVI, loopback, tunnel, sotto-interfacce
│   │     L2 (access/trunk, VLAN, nativa, voce) · L3 (IP, VRF, DHCP relay)
│   │     LAG/MLAG (LACP, vPC, VSX, stack) · PoE · STP · 802.1X/MAB
│   │     posizione hardware (membro, slot, porta, tipo rame/SFP)
│   ├── VLAN · VRF
│   ├── Routing: rotte statiche, policy route, BGP (AS, router-id, neighbor, gruppi,
│   │     range dinamici, reti annunciate, redistribuzione, route-map, prefix-list,
│   │     community), OSPF (aree, interfacce)
│   ├── VPN: IPsec fase 1 e fase 2 (peer, proposte, DH, PFS, selettori), GRE,
│   │     ruolo ADVPN (sender/receiver) e scorciatoie attive
│   ├── SD-WAN: zone, membri (underlay/overlay), health check e SLA, regole
│   ├── Zone · oggetti indirizzo e gruppi · servizi e gruppi · schedule · utenti
│   ├── Policy firewall: ordine, interfacce/zone, sorgente, destinazione, servizio,
│   │     azione, NAT, profili di sicurezza, log, commento
│   ├── NAT: VIP, IP pool, regole NAT
│   ├── ACL: voci e punti in cui sono applicate
│   ├── Servizi di gestione: NTP, DNS, SNMP, syslog, AAA/RADIUS/TACACS, utenti locali
│   ├── Apparati gestiti: FortiSwitch e FortiAP collegati al FortiGate
│   ├── Wireless: SSID, sicurezza, VLAN, ruoli, access point e radio
│   ├── Stato da show (facoltativo): porte, tunnel, sessioni BGP, SLA, vicini LLDP/CDP,
│   │     tabella MAC per porta (MAC, VLAN, tipo dinamico/statico/sticky)
│   └── Diagnostica: righe non comprese, avvisi del parser
└── Collegamenti tra apparati: tipo (cavo, LAG, subnet, IPsec, overlay SD-WAN, scorciatoia ADVPN,
      BGP, OSPF, FortiLink, FortiAP), estremi, fonte (LLDP/CDP, descrizione, inserito a mano),
      affidabilità
```

- Ogni elemento porta con sé i riferimenti alle righe sorgente.
- I contesti logici vanno previsti da subito: policy e oggetti appartengono a un contesto (per esempio una VDOM), non direttamente all'apparato.

**Cosa c'è già (fase 1).** La prima versione del modello, in `packages/core/src/model/types.ts`, copre un apparato alla volta:

- l'apparato, con hostname, marca, sistema e versione, modello, membri dello stack, IP di gestione e funzioni in uso;
- le interfacce, con modalità L2, VLAN, port-channel, posizione sul frontale, PoE, 802.1X/MAB, port security, indirizzi IP, VRF, ACL applicate, OSPF, e per FortiOS alias, ruolo, accesso amministrativo e VDOM;
- le VLAN, anche quelle implicite (VLAN 1, VLAN usate dalle porte ma non scritte per via del VTP);
- i contesti logici (le VDOM, oppure un solo contesto per gli switch), con zone, indirizzi, gruppi, servizi, policy, VIP, IP pool, ACL, object-group, routing (statiche, policy route, BGP, OSPF, route-map, prefix-list), IPsec e SD-WAN;
- i riferimenti dai nomi alle definizioni, la copertura riga per riga e gli avvisi (per esempio VLAN fuori dalla config per via del VTP, policy disattivate, senza log, che permettono tutto o che aprono servizi di gestione a tutti);
- i clienti dell'archivio, con i file raggruppati per apparato in versione attuale, versioni precedenti e show (`packages/web/src/state/groups.ts`), e la data di ogni config, scritta dentro o nel nome del file (`packages/core/src/detect/date.ts`);
- lo stato dagli show, in `packages/core/src/show/`, tenuto separato dal modello della config: porte, VLAN, port-channel, vicini CDP e LLDP, tabella MAC, ARP, PoE, membri dello stack e numeri di serie, tunnel IPsec, rotte, sessioni BGP, health check e regole SD-WAN, ognuno con il file e la riga da cui viene. Più file di show dello stesso apparato si sommano.

Ogni elemento ha le righe da cui proviene e l'elenco dei campi che vengono da un default, con quelli ancora da verificare.

**Cosa c'è già (fase 2, parte 1).** Il grafo dell'infrastruttura del cliente, in `packages/core/src/correlate/types.ts`:

- gli apparati con sito, tipo, modello, HA e VDOM; nel modello dell'apparato anche la location SNMP e, per FortiOS, i nomi DDNS;
- i siti, con la fonte che li ha proposti (location SNMP, hostname, cavi);
- i nodi fuori dal cliente: Internet, i provider dei peer BGP esterni, i peer IPsec, i vicini LLDP/CDP non caricati, i segmenti delle subnet condivise;
- i collegamenti, con tipo (cavo, LAG, subnet, uscita Internet, tunnel IPsec, sessione BGP, adiacenza OSPF, scorciatoia ADVPN), i due estremi (apparato, VDOM, interfaccia, tunnel, neighbor, IP), le fonti con le righe di config e show, e lo stato reale dei due lati.

**Cosa c'è già (fase 2, parte 2).** Nello stesso grafo:

- i problemi trovati dai controlli di coerenza, con codice, gravità, "da verificare" quando un valore è un default non confermato, apparati, collegamento, valori e righe dei due lati;
- per i tunnel IPsec, quanti parametri sono stati confrontati e quanti non tornano;
- ADVPN: gli hub (con le loro VDOM e i tunnel sender), le filiali con il loro hub e i tunnel receiver, e ogni coppia di filiali dello stesso hub con lo stato della scorciatoia e i problemi che la bloccano.

**Cosa c'è già (fase 2, parte 3).** Le modifiche a mano della mappa, in `packages/core/src/correlate/edits.ts` (`MapEdits`, lo stesso contenuto di `map.json`): siti rinominati o scelti per un apparato, nodi e collegamenti aggiunti a mano (cavo, LAG, WAN privata), decisioni sui collegamenti dedotti, posizioni. La correlazione le applica prima dei controlli: i siti prima delle subnet, i collegamenti prima dei controlli, così un cavo aggiunto a mano si controlla come gli altri. Nel grafo i collegamenti a mano e quelli confermati sono segnati, i nodi aggiunti a mano e gli apparati che non ci sono più sono nodi esterni, e i collegamenti scartati restano in un elenco a parte.

I driver leggono in più LLDP e CDP accesi o spenti, in generale e su ogni porta (Cisco IOS e Small Business, FortiOS), e per i tunnel IPsec la modalità IKEv1, l'autenticazione, local-id e peer-id, network-id, NAT traversal e durata della chiave di fase 1. Il gateway di una VLAN su un altro apparato si cerca lungo cavi e LAG (`packages/core/src/correlate/gateways.ts`).

**Cosa c'è già (fase 2, parte 4).** Gli apparati gestiti dal FortiGate, nel modello del FortiGate (`packages/core/src/model/types.ts`):

- gli switch gestiti (`ManagedSwitch`): numero di serie, nome, modello, interfaccia FortiLink e porte come interfacce, con VLAN, PoE, porte spente e trunk; il ruolo di un trunk dice se è l'ICL della coppia MCLAG, la FortiLink verso il FortiGate o un trunk MCLAG verso il basso;
- il wireless controller: SSID (sicurezza, server RADIUS, VLAN, traffico sulla LAN dell'access point o nel tunnel verso il FortiGate), profili degli access point con le radio e i loro SSID, access point con profilo e modello;
- dagli show del FortiGate, lo stato degli switch e i MAC sulle loro porte.

Uno switch gestito diventa un apparato con il suo modello e il suo stato (`packages/core/src/model/managed.ts`). Nella correlazione (`packages/core/src/correlate/managed.ts`) gli switch sono apparati del cliente nel sito del loro FortiGate, con i collegamenti FortiLink e l'ICL, e i FortiAP sono un nodo di gruppo sotto il FortiGate, collegato con CAPWAP.

Rack, servizi di gestione e il wireless degli altri produttori arrivano nelle fasi successive.

## 5. Le viste grafiche

Il [mockup](mockup/index.html) contiene le viste 5.1–5.7, 5.9 e 5.11, con un cliente di esempio: una sede con FortiGate hub e tre Catalyst, tre filiali con FortiGate in SD-WAN e ADVPN.

### 5.1 Mappa dell'infrastruttura (vista principale)

- Apparati raggruppati per sito, con il ruolo in evidenza. Internet e i provider sono collegati alle interfacce WAN.
- **Livelli attivabili**: cavi e LAG, subnet condivise, VPN e overlay SD-WAN, scorciatoie ADVPN, sessioni BGP/OSPF.
- **Clic su un collegamento**: i due estremi affiancati. Per esempio:
  - per un tunnel IPsec, fase 1 e fase 2 confrontate parametro per parametro, con le differenze in rosso e il suggerimento per sistemarle;
  - per una sessione BGP, AS, IP, route-map e prefissi;
  - per un trunk, VLAN permesse e nativa dei due lati.
- **Clic su un apparato**: riepilogo e accesso alle sue viste di dettaglio.
- **Collegamenti a mano**: si disegnano trascinando da una porta a un'altra, anche verso apparati che non fanno parte del progetto (un router del provider, un NAS). Restano salvati nell'archivio del cliente.
- **Verifica dei cavi con LLDP/CDP**: con gli output dei vicini caricati, ogni cavo risulta verificato, solo dedotto oppure in contrasto con la descrizione della porta. Vengono segnalate anche le porte senza LLDP attivo, dove la verifica non è possibile.
- **Problemi in evidenza**: i collegamenti incoerenti (vedi capitolo 6) sono segnati sulla mappa ed elencati sotto.
- **Stato reale**, se sono stati caricati gli show: tunnel su o giù, BGP stabilito o no, SLA rispettati.
- Siti proposti in automatico (per esempio dal prefisso dell'hostname) e modificabili. Disposizione automatica, con posizioni modificabili e salvate nel progetto.
- **Esportazione in draw.io e immagine**, per la documentazione da consegnare al cliente.

**Nella fase 2, parte 1** ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)), la mappa si apre dall'elenco a sinistra, sopra gli apparati raggruppati per sito:

- siti come riquadri, apparati come schede (tipo, hostname, modello, HA, VDOM), Internet, provider, peer e vicini non caricati;
- livelli: cavi e LAG, VPN e overlay SD-WAN, scorciatoie ADVPN, sessioni BGP e OSPF, subnet condivise;
- il clic su un collegamento mostra i due lati affiancati, parametro per parametro, con la fonte (verificato o dedotto) e i pulsanti che aprono la config o lo show alla riga; il clic su un apparato ne mostra il riepilogo e apre le sue viste;
- con gli show, lo stato reale dei due lati: porte, tunnel (anche le istanze dial-up dell'hub, abbinate allo spoke dall'IP pubblico), sessioni BGP, health check SD-WAN; in rosso i collegamenti giù;
- sotto la mappa, l'elenco dei collegamenti in una tabella con filtro ed export Excel;
- nelle viste dell'apparato, l'altro estremo di una porta, di un tunnel o di una sessione BGP apre l'altro apparato.

**Nella fase 3, parte 4** la mappa ha anche "Prova un flusso tra le sedi": il modulo e le strade stanno nel pannello accanto al disegno, e la strada scelta si accende (vedi il [capitolo 6](#6-analisi)).

**Nella fase 2, parte 2** i problemi trovati dai controlli (vedi [capitolo 6](#6-analisi)) sono sulla mappa:

- sugli apparati e sui collegamenti, un segno con il numero dei problemi nel colore del più grave: rosso gli errori, arancione gli avvisi, blu le informazioni;
- sotto la mappa, l'elenco dei problemi, dal più grave, con filtro ed export Excel (con il perché e come sistemare); il clic porta al collegamento o all'apparato;
- nel dettaglio di un collegamento le righe dei valori che non tornano sono colorate, e sotto ci sono i suoi problemi: cosa, perché, come sistemare, con i pulsanti che aprono le righe dei due lati;
- nell'elenco a sinistra un pallino segna gli apparati con problemi, e il numero dei problemi è accanto alla mappa.

**Nella fase 2, parte 3** la mappa si corregge a mano, e le modifiche restano nel cliente:

- **apparati e nodi si trascinano**; la posizione resta, e "Disposizione automatica" la toglie a tutti;
- **"Aggiungi nodo"**: un apparato senza config, per esempio un router del provider, un NAS o uno switch non gestito, con il suo sito;
- **"Aggiungi collegamento"**: un cavo, un LAG o una WAN privata da porta a porta, anche verso i nodi aggiunti, con una nota. Il collegamento a mano si controlla come gli altri;
- nel dettaglio di un collegamento dedotto, **Conferma**, **Scarta** e **Correggi**: la correzione è un collegamento a mano che prende il posto di quello dedotto. I collegamenti scartati sono elencati sotto la mappa e si ripristinano;
- **"Siti"**: si rinominano, e si uniscono dando lo stesso nome; nel dettaglio di un apparato, lo si sposta in un altro sito;
- un collegamento a mano verso un apparato che non è più tra quelli caricati resta, con un nodo che lo dice e un problema nell'elenco;
- **"Esporta"**: la mappa in draw.io, da ritoccare, e come immagine PNG o SVG;
- senza un cliente aperto le modifiche restano nella scheda, e un avviso lo dice; quando i file si salvano in un cliente, le modifiche vanno con loro.

**Nella fase 2, parte 4** sulla mappa ci sono anche gli apparati gestiti dal FortiGate:

- ogni FortiSwitch gestito è un apparato, nel sito del suo FortiGate, collegato con la **FortiLink**; il collegamento è verificato quando gli show del FortiGate dicono che lo switch è su;
- i due switch di una coppia MCLAG stanno affiancati, uniti dall'**ICL**, un LAG con i suoi cavi;
- i **FortiAP** sono un gruppo sotto il FortiGate, con il numero e i nomi degli access point;
- il clic su uno switch apre la sua pagina, con porte e VLAN.

**Con [#56](https://github.com/TehMaat/Network-Config-Viewer/issues/56)** (versione 0.17.0) un cliente con più sedi si guarda sito per sito:

- il pulsante **Siti** dice quanti siti si vedono e quanti sono chiusi; per ogni sito, la spunta lo mostra o lo nasconde, e un pulsante lo chiude o lo riapre. Ci sono anche "Mostra tutti", "Chiudi tutti" e "Apri tutti";
- un sito nascosto sparisce con i suoi collegamenti, e sotto la mappa un avviso dice quanti collegamenti restano fuori;
- un sito chiuso è un riquadro con il nome, il numero di apparati e di nodi e il segno dei problemi; i collegamenti verso gli altri siti partono dal riquadro, e il clic sul collegamento mostra i due lati veri. Il clic sul riquadro apre un pannello con gli apparati del sito, "Apri" e "Pagina del sito"; il doppio clic lo riapre. Un sito aperto si chiude anche dal pulsante sul suo riquadro;
- quando un collegamento, un problema, un apparato cercato o un percorso passa da un sito nascosto o chiuso, il sito si riapre da solo;
- la scelta resta nel browser, per ogni cliente;
- **la pagina del sito** si apre dal nome del sito nell'elenco a sinistra (con il segno dei suoi problemi), dal riquadro o dal pulsante Siti, con quattro schede: **Mappa** (il sito da solo, con le stesse posizioni della mappa del cliente, e gli altri siti con cui parla chiusi), **Rack** (i rack del sito), **Hardware** (vedi sotto) e **Problemi** (solo quelli del sito);
- **l'hardware del sito** elenca apparati, nodi aggiunti a mano ed elementi generici dei rack con tipo, modello, sistema, chi lo gestisce, rack, nota e problemi. Gli apparati si spuntano e si spostano insieme in un altro sito; "Aggiungi hardware" aggiunge un nodo senza config già nel sito. Gli apparati senza un sito sono in cima, da assegnare uno per uno o tutti insieme. Un apparato spostato che è ancora in un rack del vecchio sito è segnalato, qui e nei rack, con i pulsanti per toglierlo dal rack o riportarlo nel suo sito.

![La pagina della filiale 1 del cliente di esempio: la mappa del sito, con la sede e la filiale 2 come riquadri chiusi](img/screenshot/it/site-map-light.png)

![La mappa del cliente di esempio con i nodi e i collegamenti aggiunti a mano: il cavo verso lo switch del vecchio magazzino, che non è più nel cliente, resta ed è segnalato](img/screenshot/it/map-manual-light.png)

![La mappa del cliente di esempio: sede, filiali, campus e datacenter con i problemi segnati, e il dettaglio del LAG tra SW-HQ-ACC3 e il centro stella, dove i protocolli dei due lati non si accordano](img/screenshot/it/map-light.png)

### 5.2 VPN

**Nella fase 1**, per ogni FortiGate e per ogni VDOM: elenco dei tunnel con tipo, interfaccia, gateway remoto, versione IKE, proposte, ruolo ADVPN e fasi 2 (selettori, proposte, PFS, gruppi DH, negoziazione automatica, durata della chiave), con i valori di default indicati come tali. Con gli show, lo stato di ogni tunnel: quante istanze sono su e quante giù (i dial-up ne hanno una per peer), con i selettori attivi e lo stato di IKE. Dalla fase 2 (parte 1) i due estremi di ogni tunnel sono abbinati sulla mappa, con lo stato di entrambi i lati, e il dettaglio del tunnel porta all'apparato dall'altra parte; con la parte 2 c'è la vista VPN di tutto il cliente, descritta sotto.

Elenco dei tunnel di tutto il progetto con i due estremi abbinati, e per ciascuno:

- tipo (statico o dial-up), interfacce e IP;
- IKE, proposte, gruppi DH, PFS, durate;
- selettori di fase 2, ADVPN, IP del tunnel.

Oltre a IPsec, anche WireGuard (i due lati si abbinano con le chiavi pubbliche) e OpenVPN, usati da pfSense, OPNsense e UniFi.

Le topologie hub & spoke sono riconosciute. I tunnel verso peer che non fanno parte del progetto (partner, cloud) sono segnalati come "un solo lato".

**ADVPN**, per le reti hub & spoke in cui le filiali aprono tunnel diretti tra loro:

- ruolo di ogni tunnel: sender sull'hub, receiver sulle filiali;
- controlli: policy che permettono il traffico tra filiali sull'hub e sulle filiali, BGP che non cambia il next hop delle rotte riflesse (serve a far partire le scorciatoie);
- per ogni coppia di filiali: scorciatoia attiva (dagli show), possibile o non possibile, e perché;
- sulla mappa, le scorciatoie attive collegano direttamente le filiali.

![ADVPN nel mockup: controlli sulla configurazione, stato delle scorciatoie per ogni coppia di filiali e dettaglio della scorciatoia attiva](img/mockup-advpn.png)

**Nella fase 2, parte 2** la vista VPN del cliente si apre dall'elenco a sinistra, sotto la mappa:

- tutti i tunnel IPsec tra gli apparati e le scorciatoie ADVPN viste negli show, con tipo (statico, dial-up, DDNS, scorciatoia), i due estremi, lo stato dei due lati, l'esito del confronto ("9 parametri coerenti", "2 incoerenze", "un solo lato") e i problemi, in una tabella con filtro ed export Excel;
- il clic su un tunnel mostra lo stesso dettaglio della mappa, con le righe dei valori che non tornano colorate; i parametri confrontati sono versione IKE, modalità, autenticazione, proposte e gruppi DH di fase 1, selettori, proposte, PFS e gruppi DH di fase 2, ruoli ADVPN; nel dettaglio ci sono anche local-id e peer-id, network-id, NAT traversal e durata della chiave, con i default indicati;
- per ADVPN i ruoli (hub sender, filiali receiver), i controlli (policy dell'hub tra gli overlay e delle filiali verso le altre filiali, next hop e route reflector del BGP dell'hub) e, per ogni coppia di filiali, la scorciatoia attiva, possibile o non possibile, con i problemi che la bloccano.
- nella fase 3, parte 4, anche "Prova un flusso tra le sedi": la strada di un flusso tra le filiali, passo per passo, e il pulsante che apre la mappa con la strada accesa (vedi il [capitolo 6](#6-analisi)).

![La vista VPN del cliente di esempio: i tunnel con l'esito del confronto, e il dettaglio del tunnel WAN2 della filiale 2, senza proposte e gruppi DH in comune con l'hub](img/screenshot/it/vpn-light.png)

### 5.3 SD-WAN

![Regole SD-WAN di una filiale nel mockup: membri, health check con SLA e ordine di preferenza dei membri](img/mockup-sdwan.png)

Per ogni FortiGate:

- zone e membri (underlay e overlay), con costi e priorità;
- health check, con i target di SLA (latenza, jitter, perdita) e i membri controllati;
- **regole SD-WAN** nell'ordine di valutazione:
  - cosa intercettano: indirizzi, applicazioni, Internet Service;
  - strategia: manuale, migliore qualità, costo minore entro SLA, massima banda;
  - ordine di preferenza dei membri, con quello in uso evidenziato se c'è lo show.

  In fondo c'è la regola implicita.

Sulla mappa, gli overlay SD-WAN collegano filiali e hub. Le stesse viste valgono per il multi-WAN degli altri vendor, per esempio i gateway group di pfSense e OPNsense.

**Nella fase 1** ci sono zone, membri, health check con SLA e regole in ordine con la regola implicita. Con gli show si vedono lo stato di ogni membro negli health check (attivo o no, latenza, jitter, perdita, SLA rispettato o no) e il membro in uso da ogni regola.

### 5.4 Routing e BGP

- **Per apparato**: rotte statiche, policy route, BGP (neighbor, gruppi, range dinamici dell'hub, reti annunciate, redistribuzioni, route-map e prefix-list espanse), OSPF.
- **Sulla mappa**: sessioni BGP abbinate tra apparati, con AS, iBGP o eBGP e route reflector.
- **Tabella di routing reale**, se caricata da show, con evidenziate le rotte attese che mancano (per esempio la LAN di una filiale la cui sessione BGP non è su). Senza show, la tabella mostra le rotte che derivano dalla config: connesse, statiche, reti annunciate.

**Nella fase 1**, per ogni apparato e per ogni VDOM: rotte ricavate dalla config (connesse e statiche, anche verso le zone SD-WAN) con la ricerca della rotta per un IP, policy route, OSPF con le interfacce, l'area e quelle passive, BGP con neighbor, gruppi, range dinamici, reti annunciate e redistribuzioni, route-map e prefix-list. Con gli show: la tabella di routing reale, con le rotte apprese con OSPF e BGP e la ricerca della rotta per un IP, e le sessioni BGP con lo stato e i prefissi ricevuti, anche accanto ai neighbor della config.

### 5.5 Pannello porte dello switch

![Pannello porte di uno stack Catalyst nel mockup: colori per VLAN, trunk a strisce, porte configurate senza MAC appreso, port-channel e dettaglio della porta con i MAC collegati e la config originale](img/mockup-porte.png)

Disegno del frontale, con un riquadro per ogni membro dello stack:

- **Colore** = VLAN access. La stessa VLAN ha lo stesso colore su tutti gli apparati del progetto, così si confrontano a colpo d'occhio switch vecchio e nuovo.
- **Trunk a strisce**, una striscia per ogni VLAN permessa. Ci sono segni anche per porta L3, porta spenta, membro di port-channel, vPC/VSX, PoE, 802.1X/MAB e VLAN voce.
- **Stato reale** (attiva, non collegata, err-disabled), se è stato caricato `show interfaces status`.
- **Filtro VLAN**: scelta una VLAN, si evidenziano tutte le porte che la trasportano (access, trunk, nativa).
- **Clic su una porta**: tutta la configurazione, il vicino CDP/LLDP, i dispositivi collegati e le righe originali.
- **Indirizzi MAC** di ogni porta configurata, dalla tabella MAC dello switch (vedi [Comandi show utili](#comandi-show-utili)):
  - ogni MAC con la sua VLAN e il tipo (dinamico, statico, sticky); sui trunk il numero, con l'elenco a richiesta; sui membri di un port-channel il rimando al `Po`;
  - un segno sul frontale per le porte configurate e non spente senza nessun MAC appreso: forse sono inutilizzate, e nelle migrazioni sono da verificare prima di riportarle sul nuovo switch. Le porte in `shutdown` si vedono già come spente e non hanno il segno;
  - "tabella MAC non caricata" se manca lo show.
- **Vista logica di LAG e MLAG**: i due switch della coppia vPC/VSX, il peer-link, il keepalive e i port-channel verso il basso.
- **Disposizione delle porte**:
  - in prima battuta generica, ricavata dai nomi delle interfacce: porte dispari sopra e pari sotto, uplink a parte, un blocco per membro;
  - poi frontali realistici per tutti i modelli, ricavati dalla [NetBox devicetype-library](https://github.com/netbox-community/devicetype-library): migliaia di modelli con elenco e tipo di porte, con licenza CC0 e quindi riutilizzabile liberamente; per i modelli che mancano resta il frontale generico;
  - il modello si ricava dalla config stessa (per esempio `switch 1 provision c9300-48p` su Cisco, l'intestazione `#config-version=FGT60F-…` su FortiGate) oppure da `show inventory`.
- Lo stesso pannello serve per le **interfacce del FortiGate** (port1…, wan, x1/x2 SFP+) e per i **FortiSwitch** gestiti dal FortiGate, comprese le coppie MCLAG.

**Nella fase 1** il pannello degli switch è quello generico: un riquadro per ogni membro dello stack, porte dispari sopra e pari sotto, uplink a parte, colore per VLAN access (lo stesso su un apparato), trunk a strisce, porte spente e L3, segni per PoE, 802.1X/MAB, VLAN voce e port-channel, filtro per VLAN e dettaglio della porta con i valori di default indicati come tali. Sotto il pannello c'è la tabella di tutte le interfacce. Per il FortiGate le interfacce sono in una tabella, con tipo, VDOM, zona, interfaccia padre o membri e accesso amministrativo.

Con gli show, sempre nella fase 1:

- una barra sulla porta per lo stato reale (attiva, non collegata, in errore) e le colonne dello stato e dei MAC nella tabella; per il FortiGate lo stato e la velocità da `get system interface physical`;
- nel dettaglio della porta: stato, velocità e duplex, flag del port-channel, vicini CDP e LLDP, PoE e MAC con VLAN e tipo (quelli della port security sono segnati sticky) e con l'IP, se lo stesso switch ha la tabella ARP; l'abbinamento tra MAC e IP di apparati diversi resta fuori dalla fase 1. Sui trunk con più di 4 MAC si vede il numero e l'elenco si apre a richiesta; sui membri di un port-channel c'è il rimando al `Po`;
- il segno per le porte configurate senza MAC vale per tutte le porte configurate e non spente, collegate o no. Riguarda solo porte fisiche e port-channel: SVI, loopback e porte L3 non imparano MAC e non hanno il segno;
- senza `show mac address-table` ogni porta configurata dice "tabella MAC non caricata", e il riepilogo ha un solo avviso per tutto lo switch.

![Lo stack Catalyst 9300 degli esempi con gli show caricati: barra dello stato reale sulle porte, segno sulle porte configurate senza MAC e dettaglio di una porta con telefono e PC](img/screenshot/it/status-light.png)

**Nella fase 2, parte 4** il pannello vale anche per i FortiSwitch gestiti dal FortiGate, nella pagina di ogni switch (vedi [5.12](#512-fortiswitch-e-fortiap-gestiti-dal-fortigate)):

- le porte vengono dalla config del FortiGate, e ogni porta apre le sue righe lì; uplink a parte, secondo il modello ricavato dal numero di serie;
- i colori sono quelli delle VLAN del FortiGate, perché lo switch ha tutte le VLAN del suo FortiGate: la stessa VLAN ha lo stesso colore sul FortiGate e su ogni suo switch;
- una porta con VLAN con tag oltre alla nativa è a strisce, come un trunk: in FortiSwitch `vlan` è la VLAN nativa e `allowed-vlans` quelle con tag, anche sulle porte dei telefoni. Una porta che permette solo la sua VLAN nativa è di accesso;
- i trunk del FortiSwitch sono port-channel, con le porte membro: l'ICL della coppia MCLAG, la FortiLink verso il FortiGate e i trunk MCLAG verso il basso;
- con gli show del FortiGate, i MAC di ogni porta e il segno sulle porte configurate senza MAC, come sugli altri switch.

### 5.6 VLAN

Per ogni VLAN: nome, **gateway** (anche se si trova su un altro apparato del progetto, per esempio la sotto-interfaccia del FortiGate), numero di porte access, voce e trunk, e una striscia con tutte le porte nell'ordine del frontale. È il riferimento principale nelle migrazioni switch.

**Nella fase 1**: nome, gateway se sta sullo stesso apparato, porte access, voce, untagged e tagged (i membri dei port-channel contano nel `Po`); per il FortiGate, le interfacce VLAN con ID, interfaccia padre, indirizzo e VDOM. Con `show vlan brief`, o `show vlan` dei Small Business, compaiono i nomi delle VLAN tenute dal VTP, segnati come presi dallo show.

**Nella fase 2, parte 2** il gateway si trova anche su un altro apparato del cliente: la VLAN si segue lungo i cavi e i LAG che la portano fino all'apparato con un'interfaccia con indirizzo in quella VLAN, una SVI o una sotto-interfaccia del FortiGate. Nel dettaglio della VLAN c'è il percorso (per esempio SW-HQ-ACC1 → SW-HQ-CORE → FGT-HQ) e il pulsante che apre l'apparato del gateway.

**Nella fase 2, parte 4** le VLAN del FortiGate hanno i colori delle porte dei suoi switch, e un FortiSwitch gestito trova il gateway delle sue VLAN sul FortiGate, attraverso la FortiLink (per esempio FSW-CAMPUS-01 → FGT-CAMPUS).

### 5.7 Policy firewall

![Policy di un FortiGate nel mockup: regole raggruppate per coppia di interfacce, oggetti espandibili, avvisi e config originale della regola](img/mockup-policy.png)

Tabella in stile GUI FortiGate:

- **Ordine reale di valutazione**: conta la sequenza nel file, non l'ID. Si può vedere per coppia di interfacce o come lista unica.
- **Oggetti come etichette**: al passaggio del mouse i gruppi si espandono fino agli IP; con un clic si apre l'oggetto con l'elenco dei punti **dove è usato**.
- **Ricerca** testuale e **per IP**: trova le regole che coinvolgono 10.30.0.15, anche tramite subnet, gruppi e "all".
- **Avvisi**: regole oscurate, disabilitate, senza log, any-any, con sorgente "all" su servizi di gestione.
- **Viste collegate**: VIP/NAT, IP pool, interfacce e zone, rotte statiche.
- **Altri vendor**: la vista segue il modello di ognuno. Per esempio pfSense e OPNsense hanno regole per interfaccia d'ingresso, con le regole floating valutate per prime.

**Nella fase 1**: ordine reale, lista unica o per coppia di interfacce, VDOM, ricerca testuale e per IP (tramite indirizzi, subnet, gruppi con le esclusioni, VIP e `all`; le regole che contengono l'IP solo tramite `all` restano in secondo piano), dettaglio della regola con gli oggetti espansi fino agli IP e i servizi fino alle porte, avvisi (disabilitate, senza log, any-any, sorgente `all` su servizi di gestione). Gli oggetti hanno una vista propria con "dove è usato". Le regole oscurate arrivano con la pulizia policy (fase 3).

**Nella fase 3, parte 2** le policy oscurate, ridondanti o coperte in parte hanno il loro segno nella colonna degli avvisi ("oscurata dalla 4 · Filiali-verso-Sede"), e il dettaglio della policy dice perché. "Solo con avvisi" tiene anche queste.

**Nella fase 3, parte 1** sopra la tabella c'è **Prova un flusso**: IP sorgente e destinazione, protocollo, porta e, se si conoscono, porta sorgente e interfacce d'ingresso e d'uscita. Il risultato dice se il flusso passa, quale policy lo decide (o la zona con intrazone allow, o la policy implicita) e da dove vengono ingresso, VIP e uscita, con le righe della config o degli show; per ogni policy prima di quella che decide c'è il motivo per cui non corrisponde ("entra da wan1, non da VL10-DATA"). Le policy che potrebbero corrispondere ma dipendono da quello che offline non si conosce sono "forse", e la risposta è "da verificare". Nella tabella la policy che decide è evidenziata e quelle dopo restano in secondo piano. Il flusso segue la VDOM scelta.

![Un flusso provato sulle policy del FortiGate di sede: la posta da Internet passa dal VIP VIP-MAIL-SMTP al server interno e la decide la policy 6; per le policy prima, il motivo per cui non corrispondono](img/screenshot/it/flow-lookup-light.png)

### 5.8 ACL degli switch

Elenco delle ACL con le voci, gli object-group espansi e i **punti in cui sono applicate** (interfaccia e direzione, VTY, SNMP, NAT, route-map…). Usa lo stesso motore di ricerca e di lookup delle policy firewall.

**Nella fase 1**: voci, punti di applicazione (interfacce, VTY, SNMP, route-map, accesso di gestione dei Small Business), object-group espansi e ricerca per IP tramite host, subnet, gruppi e `any`. Il lookup di un flusso arriva nella fase 3.

**Nella fase 3, parte 1** la vista ha **Prova un flusso**, come quella delle policy: il flusso entra dall'interfaccia indicata, o da quella della rete della sorgente, ed esce da quella della rotta o del policy routing (route-map con `match ip address` e `set ip next-hop`); il risultato elenca le ACL incontrate in ingresso e in uscita, con la voce che decide. Le voci si valutano con object-group, porte per nome (`www`, `domain`…), tipi ICMP e opzioni: `established` non vale per una connessione nuova, `time-range` è "forse". Un'ACL applicata ma non definita non filtra niente, come su IOS, ed è segnalata. Uno switch che non fa routing incontra il flusso solo sulle porte: lì l'ingresso va indicato. Scegliendo un'ACL, lo stesso flusso si prova anche solo su di lei, comprese quelle di VTY, SNMP e accesso di gestione dei Small Business.

**Nella fase 3, parte 2** le voci oscurate o coperte in parte hanno il loro segno nella tabella delle voci.

### 5.9 Config originale collegata

Testo originale con evidenziazione della sintassi, blocchi piegabili e numeri di riga. I nomi degli oggetti sono cliccabili (portano alla definizione) e le righe non comprese dal parser sono evidenziate. Ogni dettaglio (porta, policy, tunnel) indica le righe da cui proviene.

Nella fase 0 ci sono evidenziazione, blocchi piegabili, numeri di riga, ricerca e una struttura navigabile (blocchi `config`, VDOM, interfacce, banner…). Il testo resta identico al file: si copia o si scarica byte per byte, anche con i fine riga di Windows.

Nella fase 1, per gli apparati letti da un driver, la config è l'ultima scheda delle viste: i nomi sono cliccabili verso la definizione, con "Torna indietro"; le righe non interpretate sono evidenziate (si possono nascondere); ogni elemento delle viste apre la config sulle sue righe.

![La config collegata di uno stack Catalyst: righe non interpretate evidenziate e nomi cliccabili verso la loro definizione](img/screenshot/it/config-light.png)

### 5.10 Riepilogo dell'apparato

Hostname, modello, versione, IP di gestione, conteggi (interfacce, VLAN, policy, oggetti), funzioni in uso (stack, vPC, VSX, 802.1X, OSPF, SD-WAN…), show caricati e percentuale di copertura del parser.

**Nella fase 1** il riepilogo è la prima scheda di ogni apparato letto da un driver: riconoscimento (correggibile a mano), IP di gestione, stack o VDOM, conteggi, funzioni in uso, avvisi raggruppati per tipo con il salto alle righe, copertura con l'elenco delle sezioni non interpretate, show caricati con il motivo dell'abbinamento e i comandi letti, che aprono il file alla riga. Sugli switch c'è un solo avviso per la tabella MAC non caricata e uno per le porte configurate senza MAC, con il numero di porte e il promemoria che la tabella MAC è una fotografia.

**Nella fase 2, parte 2** il riepilogo mostra anche i problemi dell'apparato con gli altri del cliente, con le righe dei due lati e il pulsante che li apre sulla mappa.

### 5.11 Rack e patch panel

![Il rack del CED nel mockup: firewall, stack di switch, patch panel, mensola e UPS nelle loro unità, con l'elenco degli elementi e il modulo per aggiungerne altri](img/mockup-rack-r1.png)

- **Composizione del rack**: si sceglie cosa mettere e in quali unità. Si possono inserire gli apparati del progetto (firewall, switch, controller…) ed elementi generici: patch panel da 24 o 48 porte, passacavi, mensole, UPS, PDU, pannelli ciechi. Gli elementi si spostano trascinandoli e un sito può avere più rack.
- Le porte degli apparati mostrano i colori delle VLAN presi dalla config, con i frontali realistici di ogni modello. Cliccando un elemento si apre l'apparato corrispondente.
- **Realizzato nella 0.10.0** ([#31](https://github.com/TehMaat/Network-Config-Viewer/issues/31)): la vista Rack, sotto la mappa, con i rack di ogni sito in `rack.json`. Gli elementi si aggiungono in un'unità libera, si spostano trascinandoli o con le frecce, mai fuori dal rack né sopra un altro. I frontali li disegna l'app dalle porte che conosce: le porte di ogni membro dello stack con i colori delle VLAN, i trunk a righe, le porte spente e il PoE, come nel pannello porte; le porte fisiche del FortiGate, colorate dalle VLAN e dagli indirizzi che portano; le prese dei patch panel. Cliccando una porta si apre l'apparato su quella porta. Ogni rack si esporta in PNG e SVG. I frontali realistici restano un'issue separata.
- **Realizzato nella 0.13.0** ([#43](https://github.com/TehMaat/Network-Config-Viewer/issues/43)): i frontali dei modelli della NetBox devicetype-library. Un apparato il cui modello è nella libreria ha tutte le porte del modello, anche quelle che la config non usa (vuote, con il bordo tratteggiato), le gabbie SFP e QSFP, la porta di gestione e la console a parte, e l'altezza del modello; il pannello a lato dice quale modello della libreria è stato usato. Le porte della config che il modello non ha sono un problema del rack. Per i modelli che mancano, come le famiglie dei Small Business quando la config non dice il modello esatto, resta il frontale dalle porte della config.
- **Realizzato nella 0.11.0** ([#32](https://github.com/TehMaat/Network-Config-Viewer/issues/32)): il rilievo delle prese dal PC. Un clic su una presa la apre: nome, porta collegata (qualsiasi porta del cliente, con la ricerca), "libera" o "da rilevare", nota, e quello che gli show vedono sulla porta (VLAN, stato, MAC con il loro IP, vicini LLDP/CDP, PoE), con il pulsante che apre l'apparato su quella porta. Le proposte dalle descrizioni delle porte e dall'ordine nel rack hanno il motivo e si confermano una per una; dal dettaglio del patch panel si confermano tutte insieme, si danno i nomi in sequenza (PDL-201, PDL-202…) e si vede l'elenco delle prese con lo stato del rilievo. Nel disegno le prese collegate hanno il colore della VLAN della porta, quelle libere la croce, quelle con proposte il bordo tratteggiato, quelle con un problema il bordo rosso; il titolo di una porta nel frontale dice a quale presa va. Il rilievo resta nel cliente, in `rack.json`. La pagina da telefono e la lettura live restano per la fase 6.
- **Realizzato nella 0.17.0** ([#56](https://github.com/TehMaat/Network-Config-Viewer/issues/56)): i rack stanno anche nella pagina di ogni sito, con i soli rack del sito. Un apparato che sta in un rack di un sito ma è stato spostato in un altro è un problema del rack, con il nome del sito giusto; l'app non lo toglie mai da sola.

![Rack di piano nel mockup prima della migrazione: le prese dei patch panel sono collegate a porte sparse e i cavi si incrociano](img/mockup-rack-oggi.png)

- Ogni presa collegata alla sua porta, con il colore della VLAN che serve. Cliccando una presa si vede cosa c'è dall'altra parte: utenza, porta, VLAN, telefono o PC (dalla tabella MAC).
- **Da dove arrivano i dati**: le porte dalle config e dagli show. Prese e patch panel oggi non sono documentati, quindi si parte da un **rilievo in sede** guidato dallo strumento:
  - una pagina elenca le prese di ogni patch panel; per ciascuna il tecnico indica la porta dello switch, oppure "libera". Nella fase 3 la pagina è nell'app, sul PC; la versione da telefono arriva nella fase 6, con il server per il team;
  - lo strumento propone le corrispondenze probabili e mostra cosa c'è su ogni porta (telefono, PC, AP, dalla tabella MAC e da LLDP), così il tecnico conferma invece di scrivere;
  - con la lettura live (fase 6) basterà staccare e riattaccare un cavo alla volta: lo strumento riconosce da solo la porta che cambia stato;
  - il rilievo resta nell'archivio del cliente come documentazione per le volte successive.
- Quando esistono, si importano anche i file dell'installatore (CSV o Excel) o l'esportazione di NetBox: **realizzato nella 0.34.0** ([#94](https://github.com/TehMaat/Network-Config-Viewer/issues/94)).
- È la base per le migrazioni switch pianificate da remoto (vedi 7.3).

### 5.12 FortiSwitch e FortiAP gestiti dal FortiGate

Con FortiLink e il wireless controller, la configurazione di switch e access point sta in quella del FortiGate (vedi [Come ottenere l'input](#come-ottenere-linput-per-ogni-marca)). **Nella fase 2, parte 4**:

- nel FortiGate, la scheda **FortiSwitch** elenca gli switch gestiti: nome, numero di serie, modello, interfaccia FortiLink, porte, porte PoE e, con gli show, lo stato. La **coppia MCLAG** ha il suo riquadro: i due switch, l'ICL che li unisce e i trunk che usano porte di tutti e due, con le porte di ogni switch;
- ogni switch è anche nell'elenco a sinistra, sotto il suo FortiGate, e ha la sua pagina: riepilogo (numero di serie, modello, FortiLink, versione e indirizzo dagli show, porte, trunk), porte e VLAN; un pulsante apre il FortiGate;
- la scheda **Wi-Fi** elenca gli SSID, con sicurezza, server RADIUS, VLAN e traffico (sulla LAN dell'access point o nel tunnel verso il FortiGate), gli access point, con modello, profilo e SSID, e i profili, con le radio. La chiave degli SSID non è in nessuna vista: resta nella config originale;
- ogni elemento apre le sue righe nella config del FortiGate.

Con [#41](https://github.com/TehMaat/Network-Config-Viewer/issues/41) la pagina di uno switch gestito dice anche se è caricata la config presa sullo switch, con un pulsante che la apre: versione, indirizzo di gestione e interfacce di sistema vengono da lì, le porte restano quelle del FortiGate, e le porte impostate in modo diverso sono tra i problemi dello switch. Un FortiSwitch autonomo ha le viste di uno switch: riepilogo, porte, VLAN, routing e config.

![La pagina di FSW-CAMPUS-01, uno switch gestito dal FortiGate del campus degli esempi: porte con i colori delle VLAN del FortiGate, trunk a strisce, PoE, porte configurate senza MAC e il dettaglio di una porta con il MAC preso dagli show del FortiGate](img/screenshot/it/fortiswitch-light.png)

## 6. Analisi

| Funzione | Cosa fa |
|---|---|
| **Controlli di coerenza** | Confronta gli estremi di ogni collegamento e trova: tunnel IPsec con proposte, gruppi DH o selettori incompatibili; sessioni BGP con AS sbagliato o senza il neighbor dall'altro lato; rotte attese che mancano; trunk con VLAN nativa o permesse diverse; LACP configurato da un solo lato; MTU diverse; IP duplicati e subnet sovrapposte tra siti (un problema classico con VPN e SD-WAN); scorciatoie ADVPN che non possono partire; descrizioni delle porte in contrasto con LLDP/CDP. Sugli switch segnala anche lo show della tabella MAC mancante (un avviso per apparato) e le porte configurate e non spente senza MAC appreso: avvisi e non errori, perché la tabella MAC è una fotografia. |
| **Policy lookup** | Dato un flusso (IP sorgente, IP destinazione, protocollo e porta, interfaccia d'ingresso), indica quale regola lo gestisce e perché. Vale sia per le policy firewall sia per le ACL. Nella fase 3, parte 1, sul singolo apparato (vedi [5.7](#57-policy-firewall) e [5.8](#58-acl-degli-switch)); nella parte 4 prosegue **tra le sedi**, da un apparato all'altro, all'andata e al ritorno: vedi sotto. |
| **Pulizia policy** | Trova regole oscurate da regole precedenti (shadowed) o ridondanti, oggetti inutilizzati, oggetti duplicati (stesso valore, nome diverso), gruppi vuoti, any-any, regole disabilitate o senza log. Serve soprattutto **prima** di una migrazione, per non portarsi dietro regole e oggetti inutili. |
| **Confronto versioni** | Mostra le differenze tra due backup dello stesso apparato: non solo nel testo, ma anche nel significato (policy, oggetti, porte, VLAN, tunnel, rotte aggiunti, rimossi o modificati). Nella fase 3, parte 3 [#29](https://github.com/TehMaat/Network-Config-Viewer/issues/29): vedi sotto. |
| **Topologia** | Disegna lo schema degli apparati collegati (la mappa del capitolo 5.1), ricavato da LLDP/CDP, subnet condivise, VPN, BGP e descrizioni delle porte. |

**Nella fase 2, parte 2** i controlli di coerenza sono questi. Ognuno ha un test con un caso sintetico, e gli esempi ne hanno almeno un caso voluto, con la causa nella config.

| Controllo | Cosa confronta | Gravità |
|---|---|---|
| Tunnel IPsec | Un tunnel che dall'altro lato non ha un tunnel che lo accetti; versione IKE, modalità IKEv1, autenticazione, proposte e gruppi DH di fase 1 (ne serve almeno uno in comune); selettori di fase 2 speculari, con proposte, PFS e gruppi DH; ruoli ADVPN | errore, avviso i ruoli ADVPN |
| Sessione BGP | Il `remote-as` di un lato contro l'AS dell'altro, il neighbor (o un `neighbor-range`) dall'altro lato, la sessione stabilita negli show, con il tunnel che la porta e i suoi problemi | errore |
| Trunk | Modalità dei due lati (access contro trunk, tutti e due in `dynamic auto`), VLAN nativa, VLAN permesse, anche le VLAN del FortiGate che lo switch non porta | errore la modalità, avviso nativa e permesse |
| LAG | Aggregato da un lato solo, protocolli incompatibili (`on` contro LACP, LACP passivo da tutti e due i lati), numero di porte diverso | errore, avviso il numero di porte |
| MTU | Diversa ai due lati di un cavo o di un LAG; senza MTU nella config vale il default | avviso |
| OSPF | Area diversa, interfaccia passiva da un lato | errore l'area, avviso la passiva |
| Indirizzi | Lo stesso IP su due apparati; la stessa subnet in siti diversi, salvo le reti punto-punto | errore i duplicati, avviso le sovrapposte |
| Rotte attese | Una rete annunciata in BGP, o riflessa dall'hub, che manca nella tabella di routing di un apparato che dovrebbe riceverla (negli show) | avviso |
| Descrizioni | La descrizione della porta nomina un apparato, LLDP o CDP ne vedono un altro sulla stessa porta | avviso |
| LLDP e CDP | Cavi solo dedotti dove l'apparato ha LLDP e CDP spenti sulla porta: lì la verifica non è possibile | informazione |
| ADVPN | Policy dell'hub tra gli overlay e delle filiali verso le altre filiali, next-hop-self e route reflector nel BGP dell'hub | avviso |

**Limite da tenere presente**: lavorando offline i contatori di utilizzo delle regole (hit count) ci sono solo se si caricano i loro show ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44)), e non c'è la risoluzione di FQDN, geolocalizzazione e Internet Service. Le regole che dipendono da questi elementi vengono segnalate come "non valutabili": nel policy lookup sono "forse" e non decidono mai il risultato, che diventa "da verificare".

**Nella fase 3, parte 1** il policy lookup segue questi passi; i flussi di prova sugli esempi, con le risposte attese, sono in `samples/expected-analysis.json`.

| Passo | FortiGate | Switch Cisco |
|---|---|---|
| Ingresso | Indicato, oppure dalla rotta verso la sorgente; più interfacce possibili valgono tutte | Indicato, oppure l'interfaccia della rete della sorgente; su uno switch che non fa routing va indicato |
| Destinazione dell'apparato | Local-in policy e accesso di gestione: fuori dal lookup | Contano l'ACL d'ingresso e quelle di VTY, SNMP e gestione, da provare una per una |
| Traduzione | VIP: nuova destinazione e nuova porta, prima del routing | — |
| Uscita | Indicata, oppure policy route in ordine (una con azione deny torna alla tabella), regola SD-WAN tra i membri della rotta, rotta più specifica; blackhole e destinazioni senza rotta scartano il flusso | Indicata, oppure policy routing dell'interfaccia d'ingresso, rotta più specifica; Null0 scarta il flusso |
| Rotte | Tabella degli show della VDOM, se c'è; altrimenti connesse e statiche della config, con l'avviso quando la VDOM ha BGP o OSPF | Come il FortiGate (oggi gli switch hanno solo le rotte della config) |
| Regole | Policy nell'ordine reale: stato, interfacce o zone, indirizzi con gruppi, esclusioni e negazioni, servizi con porte, porte sorgente e ICMP; poi intrazone allow, poi la policy implicita | ACL in ingresso, poi in uscita: voci in ordine fino al deny implicito |
| Non valutabili | FQDN, paesi, indirizzi dinamici, oggetti non definiti, utenti e gruppi, Internet Service, orari diversi da `always`, porta mancante | Time-range, opzioni QoS, nomi sconosciuti, porta mancante |

**Nella fase 3, parte 2** ogni FortiGate, e ogni switch con ACL od object-group, ha la scheda **Pulizia**: l'elenco di quello che si può sistemare, con la gravità, la VDOM, l'elemento e quello che riguarda, filtri per gravità e per problema ed export Excel con il perché e cosa fare. Il dettaglio di ogni voce ha le righe di tutti gli elementi e apre la policy o l'ACL nella sua vista. I controlli:

| Controllo | Cosa trova | Gravità |
|---|---|---|
| Policy oscurata | Una policy che le precedenti, da sole o insieme, contengono del tutto: non viene mai usata | errore se l'azione è diversa, avviso se è la stessa |
| Policy ridondante | Una policy contenuta da una successiva con lo stesso effetto, senza conflitti in mezzo: si può togliere | avviso |
| Policy coperta in parte | Una policy che si incrocia con una precedente con un'azione diversa | informazione |
| Oggetti non definiti | Nomi usati da una policy che la VDOM non definisce | avviso |
| Disattivata, senza log, tutto permesso, gestione aperta a tutti | Gli avvisi delle policy della fase 1, nel report | informazione la disattivata, avviso le altre |
| Voce ACL oscurata, coperta in parte | Come per le policy, voce per voce, anche nelle ACL di gestione dei Small Business | come per le policy |
| ACL non usata | Un'ACL non applicata, il cui nome non compare nel resto della config | avviso |
| Oggetto non usato | Indirizzi, gruppi, servizi, VIP, IP pool e object-group che niente usa | informazione |
| Oggetto duplicato | Lo stesso valore con nomi diversi | informazione |
| Gruppo vuoto, membri non definiti | Gruppi senza membri, o con membri che non esistono | avviso |
| Regola senza traffico ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44)) | Con i contatori degli show: una policy senza hit o con l'ultimo hit di 90 giorni fa o più, una voce di un'ACL applicata senza match; con meno di 90 giorni di contatori è solo un indizio | informazione |
| Oscurata ma con traffico ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44)) | Una policy o una voce che la config dice oscurata, ma che i contatori dicono usata: la config non è quella in uso, o il traffico prende una strada che l'analisi non segue | avviso |
| ACL con i contatori a zero ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44)) | Un'ACL applicata con tutte le voci a zero: i contatori potrebbero non funzionare dove è applicata | informazione |

![Il report di pulizia del FortiGate del datacenter degli esempi: una policy di deny oscurata da quella prima, una policy ridondante, oggetti duplicati e non usati, e il dettaglio della policy oscurata](img/screenshot/it/cleanup-light.png)

**Nella fase 3, parte 3** un apparato con due versioni o più nel cliente (o tra i file della scheda) ha la scheda **Confronto**. Si sceglie l'altra versione (di default, per l'attuale la precedente più recente e per una precedente l'attuale); le due si mettono in ordine di data, la più vecchia a sinistra.

- **Nel significato**: l'elenco degli elementi aggiunti, tolti e cambiati (apparato, interfacce, VLAN, zone, policy, oggetti, VIP, IP pool, rotte, policy route, BGP e neighbor, OSPF, tunnel IPsec, SD-WAN, ACL voce per voce, object-group, FortiSwitch, SSID e FortiAP), con per ognuno i campi che cambiano, il valore prima e dopo e i pulsanti che aprono l'una o l'altra versione alle sue righe. Una policy spostata nell'ordine dice da quale posizione a quale. Si esporta in Excel.
- **Nel testo**: le due config affiancate, solo le parti che cambiano con tre righe di contesto, le righe tolte di fronte a quelle che le sostituiscono e i pulsanti per andare alla differenza precedente o successiva.

Le config non cambiano: il confronto le legge e basta. I confronti attesi tra le versioni degli esempi sono in `samples/expected-analysis.json`.

**Nella fase 3, parte 4** ([#30](https://github.com/TehMaat/Network-Config-Viewer/issues/30)) il flusso si segue tra le sedi, dalla mappa (il modulo sta nel pannello accanto al disegno) o dalla vista VPN del cliente. La strada scelta si accende sulla mappa, apparati e collegamenti, all'andata e al ritorno.

| Passo | Come |
|---|---|
| Partenza | Gli apparati che fanno routing con la sorgente nella rete più specifica; se sono più d'uno (una rete sovrapposta) si segue da tutti, con l'avviso. Altrimenti, per una destinazione pubblica, chi ha l'indirizzo o il VIP, entrando dall'uscita Internet. Si può scegliere l'apparato, e la VDOM, a mano |
| Su ogni apparato | Il lookup della parte 1 (FortiGate: ingresso, VIP, policy route, SD-WAN, policy; switch: ACL e policy routing), con l'ingresso dato dal collegamento da cui arriva. Sul FortiGate anche il controllo del percorso inverso: senza una rotta verso la sorgente dall'ingresso il flusso è scartato; se l'apparato impara rotte con BGP o OSPF è da verificare |
| Prossimo apparato | La destinazione nella rete dell'uscita: arrivato. Il gateway della rotta: l'apparato che ha quell'indirizzo. Un tunnel: l'altro capo, scorciatoie ADVPN comprese (con più tunnel sull'interfaccia, quello con la destinazione nelle sue reti). Un VDOM link: l'altra VDOM. Un'uscita Internet: chi ha l'indirizzo pubblico, altrimenti esce dal cliente |
| Più strade | Più membri SD-WAN, rotte equivalenti, più tunnel: ogni uscita apre una strada, fino a 24; al massimo 16 passi |
| Traduzioni | Il NAT della sorgente (indirizzo dell'interfaccia o IP pool) e il VIP cambiano il flusso per gli apparati dopo; al ritorno si annullano |
| Ritorno | La risposta (sorgente e destinazione, e porte, scambiate) parte dall'apparato che ha la destinazione. Un FortiGate dell'andata la lascia passare con la sessione, se arriva dall'interfaccia da cui l'andata era uscita, e la rimanda all'ingresso dell'andata; un FortiGate fuori dall'andata la scarta (nessuna sessione); su un'interfaccia diversa è asimmetrica. Gli switch rifanno le ACL, dove `established` corrisponde solo alle risposte TCP |
| Esito | Passa e torna, passa ma non torna, bloccato, esce dal cliente, non si segue fino in fondo; "da verificare" quando un passo è "forse". Le strade si raggruppano per esito e certezza |
| Arresti | Internet o un apparato fuori dal cliente; più apparati possibili oltre un'uscita; un apparato con BGP o OSPF di cui si conosce solo la rotta di default della config (senza la tabella degli show); un giro; troppi passi |

I flussi tra le sedi degli esempi, con le risposte attese, sono nella sezione `paths` di `samples/expected-analysis.json` e nel [README degli esempi](../samples/README.md).

![Un flusso tra le sedi sulla mappa del cliente di esempio: dalla filiale 1 al server di posta della sede, sui due tunnel dell'overlay, andata e ritorno](img/screenshot/it/path-light.png)

![Il confronto tra la versione di giugno e quella attuale del centro stella degli esempi: porte di riserva diventate prese, il nuovo LAG verso SW-HQ-ACC3 e il cambio di rack, con il dettaglio di una porta](img/screenshot/it/compare-light.png)

## 7. Migrazioni

### 7.1 Flusso generale

1. Si carica la config sorgente, e se possibile gli output dei comandi show.
2. Si sceglie la destinazione: marca, modello, versione.
3. **Mappatura**: interfacce e zone (firewall) o porte (switch), con una tabella e con il trascinamento sui frontali. È previsto anche il consolidamento (più apparati vecchi su uno nuovo).
4. **Trasformazioni**: rinomina di oggetti e interfacce, rinumerazione delle VLAN, sostituzione con gli oggetti predefiniti della destinazione (per esempio i servizi HTTP/HTTPS del FortiGate).
5. **Compatibilità**: ogni funzione della sorgente viene tradotta, segnalata come da rivedere o segnalata come non supportata, mai scartata in silenzio.
6. **Output**:
   - la config di destinazione;
   - un report (HTML/Excel) con mappature, avvisi e righe non migrate;
   - per gli switch, la **patch list** per i tecnici in campo ("cavo dalla porta 1/0/12 vecchia alla porta 2/0/5 nuova").
7. **Verifica**: la config generata viene riletta e confrontata con la sorgente.

### 7.2 Firewall verso FortiGate

**Sorgenti**: tutte. Ordine: ASA (testo, la più diffusa), Check Point, Sophos, Juniper, poi pfSense e OPNsense, e i gateway UniFi.

**Perché non basta FortiConverter.** Fortinet ha un tool ufficiale per questa migrazione, [FortiConverter](https://docs.fortinet.com/document/forticonverter/7.0.3/online-help/220359), ma l'esperienza sul campo è che la qualità del risultato non basta e che non copre gli switch. La conversione quindi la facciamo noi, con queste caratteristiche:

- **pulizia prima della migrazione** (oggetti inutilizzati, regole oscurate), per non portarsi dietro regole e oggetti inutili;
- **revisione visiva** di sorgente e destinazione affiancate, sulla mappa e nelle viste di dettaglio;
- **verifica di equivalenza integrata**: per ogni regola della sorgente si generano flussi di prova e si controlla che il FortiGate dia lo stesso esito. La verifica funziona anche su config prodotte da altri strumenti o scritte a mano.

**Cosa si converte**: interfacce e zone, oggetti, servizi, policy, NAT, **e anche VPN, routing e SD-WAN**. Per esempio: crypto map ASA verso VPN IPsec del FortiGate basate su interfaccia, community VPN di Check Point, tunnel `st0` e sessioni BGP di Juniper.

**Output**:

- config FortiOS da applicare al FortiGate;
- **script CLI per FortiManager** da eseguire sulla destinazione "Policy Package o ADOM Database" (oggetti e policy), oppure template CLI per il provisioning;
- report di migrazione e report di equivalenza.

**Punti difficili:**

- **ASA**: le ACL sono applicate all'interfaccia d'ingresso, mentre il FortiGate vuole sia l'interfaccia di ingresso **sia** quella di uscita. Quella di uscita va ricavata dalla tabella di routing, e una regola può dover essere divisa in più policy. Il NAT (object NAT e twice NAT) va tradotto in VIP, IP pool o central NAT. Le VPN basate su crypto map diventano VPN basate su interfaccia.
- **Check Point**: layer e inline layer, regole implicite, oggetti dinamici. Inoltre la policy sta sul Management Server, mentre le interfacce stanno sui gateway.
- **Sophos**: tipi di regola diversi (rete, utente, WAF) e oggetti propri.
- **pfSense e OPNsense**: come per ASA, le regole sono per interfaccia d'ingresso e quella di uscita va ricavata dal routing. Gli alias diventano oggetti, i port forward diventano VIP, i gateway group diventano SD-WAN. I tunnel WireGuard e OpenVPN vanno ripensati come IPsec.
- **Gateway UniFi**: le policy tra zone vanno quasi una a una nelle policy del FortiGate (zone come zone, gruppi come oggetti), i port forward diventano VIP, il NAT di uscita diventa NAT sulle WAN. Le policy predefinite vanno scritte, perché il FortiGate non le ha. Le VPN Site Magic e WireGuard vanno ripensate come IPsec.
- **In generale**: limiti di lunghezza e di caratteri nei nomi, mappatura dei servizi predefiniti, schedule, utenti e gruppi.

Una volta pronti lettore e generatore FortiOS, anche il **refresh FortiGate → FortiGate** (modello nuovo, interfacce rimappate) arriva quasi gratis.

**Stato** ([#69](https://github.com/TehMaat/Network-Config-Viewer/issues/69), versione 0.23.0; [#71](https://github.com/TehMaat/Network-Config-Viewer/issues/71), versione 0.24.0): la parte 8 converte interfacce, zone, oggetti, regole, NAT (VIP e IP pool) e rotte statiche da tutti i lettori di firewall, con la verifica integrata e il report; la parte 9 aggiunge VPN IPsec su interfaccia, BGP, OSPF, policy route, SD-WAN dai gateway group, accessi di gestione e local-in, central NAT come scelta, il refresh FortiGate → FortiGate VDOM per VDOM, gli script per FortiManager e la lettura dei template CLI di FortiManager. Con [#72](https://github.com/TehMaat/Network-Config-Viewer/issues/72) (versione 0.25.0) la versione proposta si prova nel lookup tra le sedi prima del cambio. Restano da ripensare a mano le VPN WireGuard, OpenVPN e Site Magic, le route-map e i profili di sicurezza.

### 7.3 Migrazioni switch

Arrivano dopo la parte di visualizzazione, su cui si appoggiano (lettori, modello neutro, mappa, rack).

- Refresh Cisco (per esempio Catalyst 2960/3750/3850 → 9200/9300) e Cisco → Aruba AOS-CX, compresa la traduzione vPC → VSX, port-security e 802.1X.
- **Pianificazione sul rack**, pensata per chi gestisce i cablaggi da remoto:
  1. se prese e patch panel non sono documentati, si parte dal rilievo in sede (vedi 5.11);
  2. si posiziona il nuovo switch nel rack;
  3. lo strumento propone il cablaggio migliore: ogni presa sulla porta della stessa colonna, con cavi corti e senza incroci (oppure raggruppati per VLAN, se si preferisce);
  4. la configurazione segue la presa: ogni porta nuova riceve VLAN, voce, 802.1X e descrizione della porta vecchia che sostituisce;
  5. escono la config del nuovo switch e la **patch list** per i tecnici in sede, divisa per rack ("presa A05: dalla Gi1/0/30 del vecchio switch alla Gi1/0/9 del nuovo, cavo da 0,5 m"), in tre forme: PDF da stampare, Excel e pagina da telefono dove il tecnico spunta ogni spostamento;
  6. dopo il cambio si caricano LLDP, tabella MAC e stato porte del nuovo switch: lo strumento verifica che ogni presa sia finita sulla porta prevista e segnala le differenze.
- Consolidamento di più switch su uno stack, con la stessa logica.

**Stato** ([#96](https://github.com/TehMaat/Network-Config-Viewer/issues/96), versione 0.35.0): la conversione c'è, dal modello neutro e quindi da ogni lettore di switch, anche con più switch sullo stesso stack e con la coppia vPC che diventa VSX o uno stack solo. Le porte si spostano a mano o restano dove le propone l'app (stesso numero, o dal rack). Anche il cablaggio c'è ([#98](https://github.com/TehMaat/Network-Config-Viewer/issues/98), versione 0.36.0): il nuovo switch nel rack, le prese per colonna o per VLAN, gli incroci e le lunghezze prima e dopo; e la patch list con la verifica dopo il cambio ([#100](https://github.com/TehMaat/Network-Config-Viewer/issues/100), versione 0.37.0), che chiude i sei passi qui sopra. Le configurazioni generate sono controllate solo con la rilettura dell'app: vanno provate su switch veri.

![Lo stesso rack dopo la migrazione pianificata: nuovo switch, cavi dritti e patch list per i tecnici](img/mockup-rack-dopo.png)

### 7.4 Meraki e cloud

Meraki non ha una config testuale: lettura e scrittura passano dalla Dashboard API, che richiede il server (fase 6).

## 8. Scelte tecniche

**Linguaggio: TypeScript per tutto.** Motivi:

- i parser girano direttamente nel browser: il server dell'app conserva i file ma non li legge;
- un solo linguaggio e un solo modello dati, condiviso tra parser e interfaccia;
- lo stesso codice girerà anche sul server per il team, senza riscriverlo;
- l'alternativa (backend Python + interfaccia web) richiederebbe due linguaggi e un server che riceve i file.

Il punto forte di Python (librerie SSH come Netmiko) serve solo per la lettura live. Anche lì si è scelto TypeScript, con `ssh2` ([#108](https://github.com/TehMaat/Network-Config-Viewer/issues/108)): un secondo linguaggio nel container costa più delle poche centinaia di righe che servono per prompt e pagine. Il raccoglitore resta un componente separato (`packages/server/src/live/`), che produce gli stessi file di testo dei backup.

| Area | Scelta |
|---|---|
| Interfaccia | React + Vite, con Mantine come libreria di componenti (tema chiaro, scuro o come il sistema, a scelta) |
| Traduzioni | i18next, un file JSON per lingua; un test verifica che italiano e inglese abbiano le stesse chiavi, e il lint segnala i testi scritti direttamente nel codice |
| Gestore pacchetti | npm workspaces: nessuno strumento in più da installare |
| Tabelle grandi (migliaia di policy) | TanStack Table e TanStack Virtual (MIT): ordinamento, filtro e righe virtualizzate. Un test verifica che la tabella di 10.000 policy resti fluida |
| Pannelli porte | SVG disegnato da codice |
| Mappa e schemi LAG/vPC | React Flow (`@xyflow/react` 12.12.1, MIT) con la disposizione automatica di dagre (`@dagrejs/dagre`, MIT), caricati solo quando si apre la mappa; le loro dipendenze hanno licenze MIT, ISC e BSD-3-Clause. Scartato elkjs (EPL-2.0 o GPL). Esportazione in draw.io scritta nel progetto; PNG e SVG con html-to-image 1.11.13 (MIT, senza dipendenze), caricato solo all'export |
| Config originale | CodeMirror 6 (evidenziazione, piegatura, salto alla riga) |
| Elaborazione | Web Worker, così l'interfaccia non si blocca sui file grandi |
| Archivi zip, tar, tar.gz e gz | fflate per zip e gzip, lettore tar scritto nel progetto; archivi annidati, con limiti di profondità e dimensione |
| Clienti e archivio | Archivio locale su disco, in un volume Docker, gestito dal server dell'app in `packages/server`: Node.js con Fastify e @fastify/static (MIT), zip con fflate. La lettura delle config resta nel browser |
| Export | Excel con ExcelJS (MIT), caricato solo al primo export; più avanti il report HTML stampabile in PDF |
| Test | Vitest (parser, logica e server), Playwright (interfaccia, su Chromium, Firefox e WebKit) |
| Struttura del codice | Monorepo: `core` (modello, parser, driver di marca, funzioni di ricerca sul modello, poi correlazione, generatori e analisi, senza dipendenze dal browser), `web` (interfaccia), `server` (serve l'app e conserva l'archivio dei clienti) |
| Avvio | Docker: build in tre passaggi (build dell'app e del server, poi le sole dipendenze del server, poi il server Node.js senza privilegi) e `compose.yaml` con la porta aperta solo su `127.0.0.1`, il volume dei dati e il filesystem in sola lettura |

La licenza di ogni libreria va verificata prima di adottarla: deve essere compatibile con la licenza AGPL-3.0 del progetto.

**Distribuzione.** L'app si usa **in locale**, sul PC, oppure su un **server della rete aziendale** per il team: nessuna pubblicazione online.
- Si avvia sul PC con Docker (`docker compose up -d`) e si apre nel browser su `http://localhost:8080`.
- L'immagine si costruisce sul PC dal codice e non viene pubblicata su nessun registro.
- Il container contiene il server dell'app, che serve l'interfaccia e conserva l'archivio dei clienti nel volume dei dati, e risponde solo al PC stesso.
- Internet serve solo la prima volta, per costruire l'immagine; dopo, l'app funziona anche senza rete.
- La stessa immagine, con `compose.server.yaml`, è il server per il team ([#104](https://github.com/TehMaat/Network-Config-Viewer/issues/104)): HTTPS, utenti con password e codice dal telefono, ruoli. La guida è in [Server per il team](it/server.md).

Docker Desktop è gratuito per uso personale e per le aziende con meno di 250 dipendenti e meno di 10 milioni di fatturato; in alternativa funzionano Podman Desktop e Rancher Desktop, gratuiti.

**Lingua.** Interfaccia in italiano e in inglese fin dalla prima versione, con la lingua scelta da chi la usa; codice e nomi tecnici in inglese. I termini di rete d'uso comune (VLAN, trunk, policy) restano invariati in entrambe le lingue.

## 9. Sicurezza e riservatezza

- **Le config dei clienti non lasciano il PC**: vengono elaborate nel browser e conservate dal server dell'app nel volume Docker sul PC, senza telemetria e senza chiamate esterne. Il server manda al browser una regola di sicurezza (Content Security Policy) che blocca qualsiasi collegamento ad altri siti, anche in caso di errore nel codice; i test automatici lo verificano.
- **Config 1:1**: lo strumento non modifica mai i file caricati. Ciò che si vede, si copia o si scarica è identico all'originale, compresi spazi, fine riga e segreti. Per questo non c'è un anonimizzatore: le config restano sul PC e non serve.
- **La repo è pubblica, quindi niente config reali nella repo.** Config di esempio, test, documentazione e screenshot usano solo dati sintetici.
- **Config reali per lo sviluppo**: nessuna repo con config dei clienti, nemmeno privata. Si sviluppa su config sintetiche; quando un parser sbaglia su una config reale, servono solo le righe che danno problemi, passate in chat con i valori sensibili cambiati a mano.
- **Il server dell'archivio** risponde solo a `localhost`, `127.0.0.1` e `[::1]`, accetta modifiche solo dall'app e non dà permessi ad altri siti; sceglie lui i nomi dei file sul disco e gira senza root, con il filesystem in sola lettura tranne il volume dei dati. Ogni protezione ha il suo test automatico.
- **Il server per il team** sta nella rete aziendale o dietro la VPN, mai su Internet. Solo HTTPS, solo il nome configurato, password e codice TOTP, limite ai tentativi, cookie di sessione `__Host-` non leggibile dagli script; il ruolo e chi può vedere il cliente si controllano sul server a ogni richiesta. File dei clienti e chiavi dei codici non sono cifrati sul disco: serve un disco cifrato, e la guida lo dice.
- **La mappa modificata a mano** (`map.json`) passa dalle stesse protezioni: intestazione dell'app, nomi del server, limite di 2 MB, controllo di ogni campo (chiavi conosciute, testi senza caratteri di controllo e di lunghezza limitata, numeri finiti, quantità massime) e scrittura atomica. Le modifiche della mappa non toccano mai le config.
- **Segreti mascherati** nell'interfaccia, visibili con un clic (fase successiva): cambia solo la visualizzazione, utile quando si condivide lo schermo, e non tocca la config.
- **File dei clienti** salvati in locale, nell'archivio dell'app; la cifratura opzionale con una password resta da fare.
- **Licenza AGPL-3.0**: chiunque può usare, modificare e ridistribuire il codice, anche commercialmente, ma chi lo distribuisce modificato, o lo offre come servizio in rete, deve rendere disponibile il codice con la stessa licenza (vedi [LICENSE](../LICENSE)); le versioni fino alla 0.6.0 restano MIT.

## 10. Qualità e test

- **Raccolta di config di esempio** per ogni marca e versione, solo sintetiche, in [`samples/`](../samples/README.md), con il risultato atteso salvato accanto: il riconoscimento in `expected.json` e il riassunto del modello di ogni config in `expected-models.json`. Ogni modifica ai parser e ai driver viene verificata su tutta la raccolta.
- **Progetti di esempio multi-apparato** (sede e filiali con VPN, SD-WAN e BGP) per verificare la correlazione e i controlli di coerenza: gli esempi in `samples/` sono una rete sola, e i collegamenti attesi sono in `expected-links.json`, verificato dai test.
- **Copertura** misurata per ogni file: percentuale di righe comprese, verificata dai riassunti attesi.
- **Prestazioni**: una config da 20 MB si apre senza bloccare l'interfaccia e la tabella di 10.000 policy resta fluida durante lo scorrimento (test nel browser).
- **Server e archivio**: test unitari delle protezioni (nomi accettati, intestazione dell'app, origine, nomi dei file, limiti), dell'archivio e dell'esportazione e importazione byte per byte; nel browser, clienti, versioni, correzioni ed esportazione. In CI un test verifica che l'archivio resti dopo il riavvio e l'aggiornamento del container.
- **Andata e ritorno** per i generatori: modello → config → rilettura → stesso modello.
- **Test differenziali** per le migrazioni: stessi flussi di prova, stesso esito su sorgente e destinazione.
- **Test automatici dell'interfaccia** con screenshot.
- **CI su GitHub Actions**: a ogni pull request lint, controllo dei tipi, formattazione, test unitari, build, costruzione dell'immagine Docker, controllo delle protezioni del container e test nel browser sull'app servita dal container, su Chromium, Firefox e WebKit. Su `main`, con tutto verde, crea il tag e la release della versione con le note del registro; non pubblica pacchetti, immagini o pagine.

## 11. Roadmap

Ogni fase si chiude con qualcosa che puoi aprire e provare. L'ordine delle fasi 4–6 si può rivedere strada facendo.

### Fase 0: fondamenta (realizzata)
Issue [#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4).
- Struttura del progetto, test automatici su GitHub Actions, avvio in locale con Docker.
- Caricamento di più file, anche dentro archivi zip, tar, tar.gz e gz annidati, e riconoscimento automatico di marca, OS, versione, modello, hostname, stack e VDOM, con la riga da cui viene ogni dato e la correzione a mano. Riconosciuti FortiOS, FortiSwitchOS, Cisco IOS, IOS-XE e Small Business, gli output dei comandi show e i backup FortiGate cifrati; NX-OS e ASA riconosciuti ma non ancora letti (letti in seguito: ASA dalla 0.14.0, NX-OS dalla 0.27.0). Dalla versione 0.21.0 ([#64](https://github.com/TehMaat/Network-Config-Viewer/issues/64), [#66](https://github.com/TehMaat/Network-Config-Viewer/issues/66)) si riconoscono anche AOS-CX (letto dalla 0.28.0), ArubaOS-Switch (letto dalla 0.29.0) e Comware (letto dalla 0.30.0), che entrano nella mappa prima dei loro lettori, e i log di sessione con la config intera.
- Parser generici e vista della config originale, identica al file.
- Interfaccia in italiano e inglese fin dall'inizio.
- Config di esempio sintetiche: FortiOS 7.0–8.0 (anche con VDOM multiple), Catalyst 2960, 3850, 9200 e 9300 (anche in stack), Cisco Small Business SG350, CBS350 e Catalyst 1300.
- **Risultato**: avvii l'app con Docker, trascini un backup FortiGate o Cisco e l'app lo riconosce e mostra la config navigabile, identica all'originale.

### Fase 1: lettura dei singoli apparati FortiGate, Cisco IOS/IOS-XE e Cisco Small Business (MVP, realizzata)
Issue [#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10).
- **Realizzato** ([#11](https://github.com/TehMaat/Network-Config-Viewer/pull/11)):
  - modello neutro, con le righe d'origine di ogni elemento, i default indicati e la copertura riga per riga;
  - FortiGate: interfacce e zone, oggetti, policy (con VDOM), VIP e IP pool, routing (statiche, policy route, BGP, OSPF), VPN IPsec, SD-WAN;
  - Cisco IOS/IOS-XE e Cisco Small Business: interfacce, VLAN, trunk, port-channel, stack, SVI, PoE, 802.1X/MAB, ACL, routing;
  - viste per apparato (5.2–5.10, per il singolo apparato) e config collegata.
- **Realizzato** ([#12](https://github.com/TehMaat/Network-Config-Viewer/pull/12)):
  - output dei comandi show di Cisco IOS/IOS-XE, Cisco Small Business e FortiOS, da file singoli e da log di sessione, ognuno con il suo apparato e la correzione a mano;
  - stato reale nelle viste: porte, vicini, PoE, tunnel, routing, BGP, SD-WAN, nomi delle VLAN del VTP; MAC su ogni porta configurata con i loro avvisi ([#6](https://github.com/TehMaat/Network-Config-Viewer/issues/6));
  - clienti nell'archivio locale su disco, con il server dell'app nel container al posto di nginx: file conservati per cliente e raggruppati per apparato con versioni precedenti e show, correzioni salvate, esportazione e importazione in zip, cliente di esempio;
  - test nel browser anche su Firefox e WebKit, e dell'archivio dopo il riavvio del container;
  - export Excel nel browser: per ogni apparato un foglio per vista, e ogni tabella così come è filtrata e ordinata.
- **Risultato**: ogni FortiGate e ogni Catalyst leggibile in forma grafica, con i file di ogni cliente conservati sul PC.

### Fase 2: mappa dell'infrastruttura (realizzata)
Issue [#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15), realizzata in quattro parti con una pull request e una versione ciascuna.
- Progetto con più apparati e siti; correlazione (cavi, LAG, subnet, IPsec, overlay SD-WAN, BGP).
- Mappa a livelli, vista VPN con ADVPN, dettaglio dei collegamenti, controlli di coerenza, stato reale dagli show.
- Verifica dei cavi con LLDP/CDP e collegamenti inseriti a mano.
- FortiSwitch e FortiAP gestiti dal FortiGate: pannello porte con la tabella MAC, MCLAG, SSID e access point.
- Esportazione in draw.io e immagine.
- Le parti:
  1. **Mappa e collegamenti** (realizzata, versione 0.2.0): correlazione nel core, siti, mappa a livelli con il dettaglio dei due lati di ogni collegamento, stato reale dagli show, elenco dei collegamenti con export Excel, altro estremo nelle viste dell'apparato;
  2. **Controlli e VPN** (realizzata, versione 0.3.0): controlli di coerenza con i problemi sulla mappa, in un elenco con export Excel e nel riepilogo degli apparati; vista VPN del cliente con ADVPN; gateway delle VLAN su altri apparati; rotte attese che mancano; un problema voluto per ogni controllo negli esempi;
  3. **Modifiche a mano ed export** (realizzata, versione 0.4.0): siti, posizioni, nodi e collegamenti a mano e decisioni sui collegamenti dedotti, salvati nel cliente in `map.json` e compresi nel suo export; collegamenti orfani segnalati; export della mappa in draw.io, PNG e SVG; nel cliente di esempio, qualche collegamento a mano;
  4. **FortiSwitch e FortiAP gestiti** (realizzata, versione 0.5.0): nel driver FortiOS i FortiSwitch gestiti (porte, VLAN, PoE, trunk, MCLAG) e i FortiAP (access point, profili, radio, SSID); ogni switch è un apparato con la sua pagina, porte e VLAN con i colori del FortiGate; viste della coppia MCLAG, dei FortiAP e degli SSID; stato e MAC degli switch dagli show del FortiGate, con formati da verificare; sulla mappa FortiLink, ICL e il gruppo dei FortiAP; nel cliente di esempio lo show del campus.
  Dopo la fase, [#41](https://github.com/TehMaat/Network-Config-Viewer/issues/41) (versione 0.12.0): config e show dei FortiSwitch presi sullo switch, da FortiSwitchOS 7.6; switch autonomi con le viste di uno switch; la config di uno switch gestito unita allo switch del FortiGate, con le porte diverse segnalate; LLDP e PoE degli switch gestiti dagli show del FortiGate; nel cliente di esempio FSW-DC-01 autonomo nel datacenter e la config di FSW-CAMPUS-01.
  Poi [#56](https://github.com/TehMaat/Network-Config-Viewer/issues/56) (versione 0.17.0): siti da mostrare, nascondere o chiudere sulla mappa del cliente, con la scelta salvata per cliente; pagina del sito con mappa, rack, hardware e problemi; assegnazione dell'hardware ai siti a mano; apparati rimasti nel rack del vecchio sito segnalati.
- **Risultato**: carichi le config di sede e filiali e vedi la rete del cliente, con i problemi evidenziati.

### Fase 3: analisi e rack (realizzata)
Issue [#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20), in sei parti con una pull request e una versione ciascuna.
- Policy lookup (poi anche tra le sedi), pulizia policy, confronto tra versioni.
- Rack: composizione (apparati, patch panel, passacavi, UPS… nelle loro unità), frontali disegnati dalle porte, rilievo delle prese in sede dal PC.
- Le parti, in ordine:
  1. **Policy lookup sul singolo apparato** (realizzata, versione 0.6.0): "Prova un flusso" sulle policy del FortiGate e sulle ACL degli switch, con ingresso, VIP, uscita e il motivo di ogni regola; quello che offline non si conosce non decide mai; flussi di prova sugli esempi;
  2. **Pulizia delle policy e delle ACL** (realizzata, versione 0.7.0): scheda Pulizia per apparato con regole oscurate (anche da più regole insieme), ridondanti o coperte in parte, oggetti non usati o duplicati, gruppi vuoti o con membri non definiti, ACL non usate, ed export Excel; i segni sulle policy e sulle voci ACL; un caso voluto per ogni controllo negli esempi;
  3. **Confronto tra versioni** ([#29](https://github.com/TehMaat/Network-Config-Viewer/issues/29), realizzata, versione 0.8.0): scheda Confronto con le differenze nel significato, campo per campo, ed export Excel, e nel testo, affiancate con la navigazione; versioni precedenti degli esempi con differenze di ogni tipo;
  4. **Policy lookup tra le sedi** ([#30](https://github.com/TehMaat/Network-Config-Viewer/issues/30), realizzata, versione 0.9.0): il flusso da un apparato all'altro, all'andata e al ritorno, con stato dei FortiGate, ACL senza stato degli switch, controllo del percorso inverso, NAT e VIP; tutte le strade raggruppate per esito, gli arresti con il motivo e la strada accesa sulla mappa; flussi tra le sedi sugli esempi;
  5. **Rack** ([#31](https://github.com/TehMaat/Network-Config-Viewer/issues/31), realizzata, versione 0.10.0): composizione per sito in `rack.json` con apparati (anche i FortiSwitch gestiti, un elemento per membro dello stack) ed elementi generici, spostati trascinandoli, frontali disegnati dalle porte con i colori delle VLAN, clic sulla porta che apre l'apparato, export PNG e SVG; tre rack nel cliente di esempio;
  6. **Patch panel e rilievo delle prese** ([#32](https://github.com/TehMaat/Network-Config-Viewer/issues/32), realizzata, versione 0.11.0): ogni presa collegata a una porta o libera, in `rack.json`; proposte dalle descrizioni delle porte e dall'ordine nel rack, confermate a mano, e qualsiasi porta scelta a mano; per ogni porta quello che vedono gli show (tabella MAC, ARP, LLDP/CDP, PoE); nomi in sequenza e problemi segnalati; nel cliente di esempio due patch panel rilevati in parte.
- Fuori dalla fase: i frontali realistici dalla NetBox devicetype-library ([#43](https://github.com/TehMaat/Network-Config-Viewer/issues/43), realizzata, versione 0.13.0) e i contatori di utilizzo delle regole ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44), realizzata, versione 0.26.0) diventano issue separate; la pagina da telefono per il rilievo va nella fase 6.
- **Risultato**: risposte del tipo "questo traffico passa?", report di pulizia e rack del cliente documentati.

### Fase 4: altri firewall e conversione verso FortiGate (realizzata)
- Issue madre [#45](https://github.com/TehMaat/Network-Config-Viewer/issues/45), realizzata in nove parti: una issue, un branch e una versione minor per ogni parte, nell'ordine.
  1. **Modello generico e lettore Cisco ASA** ([#47](https://github.com/TehMaat/Network-Config-Viewer/issues/47), versione 0.14.0): nameif e security level, access list come regole, NAT a parte, oggetti inline, crypto map e VTI come tunnel, show dell'ASA; lookup, policy lookup tra le sedi, pulizia e confronto generici; una filiale con un ASA negli esempi, collegata alla sede con un tunnel statico;
  2. **Lettore Check Point** ([#49](https://github.com/TehMaat/Network-Config-Viewer/issues/49), versione 0.15.0): config di Gaia e policy in JSON (ShowPolicyPackage, `mgmt_cli`) unite al gateway da sole o a mano, con il rimando ai caratteri esatti del JSON; layer ordinati e in linea, sezioni, NAT automatico e manuale, colonna VPN e community come tunnel; lookup, pulizia layer per layer e confronto per UID; una filiale con un gateway Check Point negli esempi, collegata alla sede con una community a stella;
  3. **Lettore Sophos Firewall** ([#54](https://github.com/TehMaat/Network-Config-Viewer/issues/54), versione 0.16.0): `Entities.xml` dell'esportazione, da solo o nel .tar, con il rimando ai caratteri esatti; zone, porte, VLAN, LAG, alias e rotte; regole di rete e utente nell'ordine di Sophos, con i gruppi come sezioni; NAT con nome, interfacce e regole legate; DNAT prima delle regole sulla destinazione originale, una sola regola NAT per flusso; VPN IPsec nella zona VPN; lookup, pulizia e confronto; una filiale con un Sophos negli esempi, collegata alla sede con un tunnel statico;
  4. **Lettore Juniper SRX** ([#57](https://github.com/TehMaat/Network-Config-Viewer/issues/57), versione 0.18.0): config in comandi `set` (`display set`), con una nuova famiglia di sintassi; zone, interfacce e unità, aggregati, rotte statiche, address book, applicazioni; policy per coppia di zone, globali e `default-policy`; static, destination e source NAT con i rule-set nell'ordine di Junos e la porta tradotta; VPN su `st0` come tunnel; show di Junos; lookup, pulizia e confronto per nome; una filiale con un SRX negli esempi, collegata alla sede con un tunnel su `st0`;
  5. **Lettore pfSense e OPNsense** ([#60](https://github.com/TehMaat/Network-Config-Viewer/issues/60), versione 0.19.0): `config.xml` del backup, con il rimando ai caratteri esatti e i backup cifrati riconosciuti; porte col nome del sistema e interfacce col nome delle regole, VLAN, LAGG, bridge, IP virtuali, gruppi, gateway e rotte; regole nell'ordine di pf (automatiche, Automazione di OPNsense, floating con e senza quick, gruppi, interfaccia), nessuna regola in uscita; NAT 1:1, port forward e NAT in uscita automatico, ibrido e manuale; alias, IPsec legacy e swanctl, VTI; show della shell (FreeBSD e strongSwan); lookup, pulizia e confronto per tracker o uuid; due filiali negli esempi, collegate alla sede con un tunnel ciascuna;
  6. **Lettore Ubiquiti EdgeRouter** ([#63](https://github.com/TehMaat/Network-Config-Viewer/issues/63), versione 0.20.0): `show configuration commands` e `config.boot`, con il rimando alle righe esatte; porte, `switch0`, VLAN, bond, PPPoE, VTI, gruppi, rotte statiche e delle policy route, BGP e OSPF; ruleset `in`, `out` e `local` con l'azione di default come ultima regola e lo stato della connessione; port forward con le regole automatiche, NAT di destinazione, di sorgente e masquerade; IPsec su VTI e policy-based con l'esclusione dal NAT; le risposte rifanno i ruleset nel percorso tra le sedi; show di EdgeOS; lookup, pulizia e confronto per ruleset e numero; una filiale negli esempi, collegata alla sede con un tunnel su VTI;
  7. **Lettore dei gateway UniFi** ([#61](https://github.com/TehMaat/Network-Config-Viewer/issues/61), versione 0.22.0): backup `.unf` della Network application decifrato nel browser e mostrato in JSON, con il rimando alle righe; gateway con porte, reti e VLAN, rotte, gruppi, policy tra zone (Network 9) e regole dei ruleset (versioni precedenti), port forward, NAT di uscita e VPN IPsec; switch e access point dello stesso backup come apparati gestiti, con porte, profili, aggregati, PoE e SSID, sulla mappa con gli uplink del controller; stato del gateway da `ubios-udapi-server` via SSH, con le differenze tra i problemi; il vecchio USG con il lettore di EdgeOS; due filiali negli esempi, una collegata alla sede con un tunnel IPsec;
  8. **Conversione verso FortiGate** ([#69](https://github.com/TehMaat/Network-Config-Viewer/issues/69), versione 0.23.0): dal modello neutro, quindi da ASA, Check Point, Sophos, Juniper, pfSense, OPNsense e gateway UniFi; modello (dalla NetBox devicetype-library o porte a mano), versione di FortiOS e nome; proposta e mappatura delle interfacce; interfacce, VLAN, aggregati, loopback, zone, oggetti con i predefiniti del FortiGate, regole con le interfacce dedotte dalle rotte, NAT come VIP e IP pool sulle policy, rotte statiche; ogni elemento tradotto, da rivedere o non supportato con il motivo; regole e oggetti della pulizia da non portare; verifica con la rilettura e gli stessi flussi sulla sorgente e sul FortiGate; report Excel e HTML; scelte in `migration.json` e config salvata nel cliente come versione proposta; i risultati attesi degli esempi in `samples/expected-conversion.json`;
  9. **Conversione completa verso FortiGate** ([#71](https://github.com/TehMaat/Network-Config-Viewer/issues/71), versione 0.24.0): VPN IPsec su interfaccia da tutte le sorgenti (phase1, phase2, rotte e regole sul tunnel, chiave mai copiata), BGP e OSPF, policy route, SD-WAN dai gateway group di pfSense e OPNsense, accessi di gestione e local-in policy, central NAT come scelta; refresh FortiGate → FortiGate VDOM per VDOM, con l'elenco di ciò che non si porta; script CLI per FortiManager (Policy Package e Device Database) e lettura dei template CLI di FortiManager; verifica dentro i tunnel; nuovi risultati attesi degli esempi.
  10. **Versione proposta nel lookup tra le sedi** ([#72](https://github.com/TehMaat/Network-Config-Viewer/issues/72), versione 0.25.0): nel lookup tra le sedi un apparato con una versione proposta si prova al posto di quella attuale, con i passaggi segnati e i tunnel con la chiave segnaposto da verificare.
- Lettori ASA, Check Point, Sophos e Juniper, poi pfSense, OPNsense, Ubiquiti EdgeRouter e gateway UniFi, con le stesse viste e presenti nella mappa.
- Conversione verso FortiGate (FortiOS e FortiManager) con verifica integrata; lettura dei template CLI FortiManager.
- **Risultato**: config FortiGate generata, verificata e accompagnata dal report.

### Fase 5: altri switch e migrazioni switch
- Issue madre [#76](https://github.com/TehMaat/Network-Config-Viewer/issues/76), realizzata in undici parti, una issue e una PR per parte, nell'ordine:
  1. **Lettore Cisco NX-OS** ([#77](https://github.com/TehMaat/Network-Config-Viewer/issues/77), versione 0.27.0): config dei Nexus con le stesse viste degli altri switch, coppia vPC nel riepilogo e sulla mappa, VRF, HSRP e VRRP, BGP con i template, moduli e FEX; show dei Nexus con lo stato del vPC; controlli tra i due switch della coppia; frontali dei Nexus nei rack; due Nexus in vPC negli esempi;
  2. **Lettore Aruba AOS-CX** ([#79](https://github.com/TehMaat/Network-Config-Viewer/issues/79), versione 0.28.0): config degli Aruba CX con le stesse viste degli altri switch, stack VSF, coppia VSX nel riepilogo e sulla mappa, active gateway, ACL con gruppi, 802.1X con i ruoli; show con lo stato di porte, PoE, stack e VSX; controlli tra i due switch della coppia; frontali degli Aruba CX nei rack; uno stabilimento con due 8360 in VSX e un 6300M negli esempi;
  3. **Lettore ArubaOS-Switch** ([#81](https://github.com/TehMaat/Network-Config-Viewer/issues/81), versione 0.29.0): config degli switch Aruba e HP ProCurve con le VLAN rigirate sulle porte, trunk, stack `stacking` e VSF, moduli del 5400R, livello 3 nelle VLAN, ACL, 802.1X, ruoli e port security; show con lo stato di porte, LAG, stack, PoE, MAC e vicini; frontali degli Aruba da 2530 a 3810M e dei ProCurve nei rack; uno stack di 2930F e un 2540 nella filiale 4 degli esempi;
  4. **Lettore HPE Comware** ([#83](https://github.com/TehMaat/Network-Config-Viewer/issues/83), versione 0.30.0): config 5.20 e 7.1 degli switch HPE FlexNetwork e FlexFabric, con porte access, trunk e hybrid, LAG, stack IRF, livello 3, ACL, 802.1X e port security; output `display` con lo stato di porte, LAG, stack, PoE, MAC, vicini e rotte; frontali dei modelli nei rack, anche in stack; uno stack di 5130 e un 5120 nella filiale 5 degli esempi;
  5. **Lettore Aruba Instant** ([#85](https://github.com/TehMaat/Network-Config-Viewer/issues/85), versione 0.31.0): config del cluster (6.4 e successive) con SSID, VLAN, zone, regole di accesso, profili delle porte e ambiti DHCP; `show` con gli access point accesi e i client; sulla mappa il virtual controller con i suoi access point in gruppo e i cavi dagli switch; controllo delle VLAN degli SSID sulla porta dello switch; un cluster di tre access point nella filiale 5 degli esempi;
  6. **Lettore TP-Link JetStream** ([#89](https://github.com/TehMaat/Network-Config-Viewer/issues/89), versione 0.32.0): config degli switch T1500–T3700 e TL-SG/SL/SX, con VLAN con tag e senza tag, voce, LAG, 802.1X, port security, PoE, ACL, rotte, OSPF e VRRP; i loro `show`; 31 frontali; due switch nella filiale 7 degli esempi;
  7. **Lettore Ubiquiti EdgeSwitch** ([#91](https://github.com/TehMaat/Network-Config-Viewer/issues/91), versione 0.33.0): config degli switch ES-8, ES-12F, ES-16, ES-24, ES-48 ed ES-16-XG, con le porte non scritte aggiunte dal modello, VLAN, voce, LAG, 802.1X, port security, PoE, ACL e rotte statiche; i loro `show`; 10 frontali; due switch nella filiale 10 degli esempi;
  8. **Import delle prese** ([#94](https://github.com/TehMaat/Network-Config-Viewer/issues/94), versione 0.34.0): da CSV ed Excel, con il modello da scaricare, e dall'esportazione CSV di NetBox (front port, rear port e cavi), senza API; anteprima con le prese nuove, quelle che cambiano e le righe che non tornano;
  9. **Conversione degli switch** ([#96](https://github.com/TehMaat/Network-Config-Viewer/issues/96), versione 0.35.0): da tutti i lettori di switch verso Catalyst 9200/9300 (IOS-XE) e Aruba CX (AOS-CX), con mappatura delle porte in tabella e trascinandole sui frontali, più switch su uno stack, vPC → VSX o su uno stack solo, elementi con stato e motivo, verifica con rilettura porta per porta, report e versione proposta;
  10. **Pianificazione del cablaggio sul rack** ([#98](https://github.com/TehMaat/Network-Config-Viewer/issues/98), versione 0.36.0): posto del nuovo switch nel rack, proposto e modificabile; porte con lo stesso numero, per colonna (cavi dritti) o per VLAN; rack di oggi e dopo con i cavi, incroci e lunghezze stimate; prese spostate trascinandole o dal loro pannello, con la configurazione che le segue;
  11. **Patch list e verifica dopo il cambio** ([#100](https://github.com/TehMaat/Network-Config-Viewer/issues/100), versione 0.37.0): cavi delle prese, cavi diretti e cavi da togliere, rack per rack, in PDF, Excel e pagina HTML per il telefono con le spunte nel suo browser; gli `show` del nuovo switch confrontati con quelli dei vecchi, cavo per cavo e con la prova; rack del cliente aggiornati con un pulsante a lavoro finito.
- I FortiSwitch autonomi sono arrivati prima, con #41. FortiSwitch come destinazione di una migrazione non è in questa fase.
- Patch list per rack in PDF, Excel e pagina da telefono con spunta; verifica dopo il cambio con LLDP, tabella MAC e stato porte.
- **Risultato**: config del nuovo switch, patch list per i tecnici e controllo del lavoro fatto in sede.

### Fase 6: server per il team e lettura live (in corso)
- Issue madre [#103](https://github.com/TehMaat/Network-Config-Viewer/issues/103), in dodici parti, una issue e una PR per parte, nell'ordine:
  1. **Modalità server** ([#104](https://github.com/TehMaat/Network-Config-Viewer/issues/104), versione 0.38.0): HTTPS, utenti con password e codice, ruoli, chi vede ogni cliente;
  2. **Lavoro condiviso** ([#106](https://github.com/TehMaat/Network-Config-Viewer/issues/106), versione 0.39.0): niente sovrascritto in silenzio, chi ha cambiato cosa, copia e ripristino dell'archivio;
  3. **Lettura via SSH, base e Cisco** ([#108](https://github.com/TehMaat/Network-Config-Viewer/issues/108), versione 0.40.0): elenco degli apparati di ogni cliente, impronta confermata, comandi fissi di sola lettura per IOS e IOS-XE, NX-OS, Small Business e ASA, uno o tutti insieme, password salvate cifrate a scelta; anche sul PC;
  4. **Lettura via SSH, altre marche** ([#110](https://github.com/TehMaat/Network-Config-Viewer/issues/110), versione 0.41.0): FortiGate, anche con più VDOM, e FortiSwitch, Aruba CX, ArubaOS-Switch, HPE Comware, Aruba Instant, TP-Link JetStream, Ubiquiti EdgeSwitch ed EdgeRouter, Juniper, Check Point Gaia, pfSense, OPNsense e lo stato dei gateway UniFi;
  5. **API di FortiGate e FortiManager** ([#112](https://github.com/TehMaat/Network-Config-Viewer/issues/112), versione 0.42.0): config, stato e contatori delle policy di un FortiGate con il token; dal FortiManager un ADOM con pacchetti di policy, oggetti, template e apparati gestiti, e l'ultima configurazione di ogni FortiGate;
  6. **API di UniFi** ([#114](https://github.com/TehMaat/Network-Config-Viewer/issues/114), versione 0.43.0): controller su gateway, console o server, con un amministratore locale o una chiave, e console dal cloud; le stesse viste del backup `.unf`, un sito o tutti, con lo stato di porte, PoE, MAC, vicini, access point e client;
  7. **API di Omada** ([#116](https://github.com/TehMaat/Network-Config-Viewer/issues/116), versione 0.44.0): controller locali e in cloud, con un'applicazione in sola lettura; gateway con le regole dei tre elenchi, NAT, rotte e VPN, switch anche in stack, access point, un sito o tutti, con lo stato di porte, PoE, MAC, vicini, WAN e client;
  8. Meraki;
  9. Aruba Central e cloud Fortinet;
  10. Meraki come destinazione delle migrazioni;
  11. rilievo delle prese da telefono, assistito dalla lettura live;
  12. API di NetBox.
- L'app non scrive mai sugli apparati; le credenziali si digitano ogni volta o, a scelta, si salvano cifrate per cliente con una chiave fuori dal volume dei dati; nessuna lettura programmata in questa fase.
- La stessa immagine Docker usata in locale, su un server, con progetti condivisi e utenti: si parte dal server dell'archivio della fase 1.
- Lettura via SSH/API: FortiGate, FortiManager (policy package), Meraki, UniFi e Omada (controller locali e in cloud), Aruba Central, cloud Fortinet per FortiAP e FortiSwitch, Cisco.
- Apparati gestiti da controller o dal cloud (Meraki, UniFi, Omada, Aruba Central) e wireless nella mappa e nelle viste; Meraki anche come destinazione delle migrazioni.
- Rilievo delle prese da telefono, sul server per il team, e assistito dalla lettura live: si stacca un cavo e lo strumento riconosce la porta.
- **Risultato**: lo strumento usato dal team, con import diretto dagli apparati.

## 12. Domande aperte

Nessuna domanda aperta. Durante la fase 1, quando un parser sbaglia su una config reale, serviranno le righe che danno problemi, passate in chat con i valori sensibili cambiati a mano.

Per i FortiSwitch gestiti (fase 2, parte 4) i formati di `execute switch-controller get-conn-status` e `diagnose switch-controller switch-info mac-table` sono da verificare: appena capita, servono poche righe reali di ciascuno, con numeri di serie, MAC e indirizzi cambiati a mano. Lo stesso vale per i comandi dei FortiSwitch di [#41](https://github.com/TehMaat/Network-Config-Viewer/issues/41) (`diagnose switch-controller switch-info lldp` e `poe` sul FortiGate; `diagnose switch physical-ports summary`, `diagnose switch mac-address list`, `get switch lldp neighbors-summary` e `neighbors-detail`, `get switch poe inline-status` sullo switch) e per la config di FortiSwitchOS 7.6: il maintainer passerà config di produzione anonimizzate.

Deciso nella fase 1 ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)): l'archivio dei clienti sta su disco, in un volume Docker gestito da un programma lato server nel container, e si vede da qualsiasi browser.

## Riferimenti

- [NetBox devicetype-library](https://github.com/netbox-community/devicetype-library): definizioni dei modelli hardware (licenza CC0).
- [Check Point ShowPolicyPackage](https://github.com/CheckPointSW/ShowPolicyPackage): export di policy e oggetti in HTML e JSON via Management API.
- [FortiManager: script](https://docs.fortinet.com/document/FortiManager/7.6.6/administration-guide/990788/scripts) e [creare oggetti con uno script CLI](https://community.fortinet.com/t5/FortiManager/Technical-Tip-How-to-create-Policy-Objects-in-FortiManager-using/ta-p/285268).
- [FortiConverter: versioni e conversioni supportate](https://docs.fortinet.com/document/forticonverter/7.0.3/online-help/220359).
- [Sophos Firewall: import/export della configurazione](https://www.avanet.com/en/kb/sophos-firewall-configuration-import-export/) (guida di terze parti).
- [Batfish](https://github.com/batfish/batfish): strumento open source di analisi delle configurazioni multi-vendor, utile come riferimento per policy lookup e controlli di coerenza.
