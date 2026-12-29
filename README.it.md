<p align="right"><a href="README.md">English</a> · <b>Italiano</b></p>

<p align="center"><img src="docs/img/banner.it.jpg" alt="Network Config Viewer: l'infrastruttura di rete di un cliente partendo dai backup di configurazione degli apparati: viste, mappa, VPN e analisi, tutto sul tuo PC"></p>

<p align="center">
  <a href="https://github.com/TehMaat/Network-Config-Viewer/releases"><img src="https://img.shields.io/github/v/release/TehMaat/Network-Config-Viewer?label=versione&color=b45309" alt="Versione"></a>
  <a href="https://github.com/TehMaat/Network-Config-Viewer/actions/workflows/ci.yml"><img src="https://github.com/TehMaat/Network-Config-Viewer/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licenza-AGPL--3.0-blue" alt="Licenza AGPL-3.0"></a>
  <a href="docs/it/how-its-made.md"><img src="https://img.shields.io/badge/Full-Vibe%20Coded-8a2be2" alt="Full Vibe Coded"></a>
</p>

> [!NOTE]
> **Full Vibe Coded.** Network Config Viewer è scritto interamente con un assistente AI, guidato e controllato dal maintainer. [Come è fatto](docs/it/how-its-made.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/screenshot/it/fortigate-dark.png">
    <img src="docs/img/screenshot/it/fortigate-light.png" width="760" alt="Le policy di un FortiGate con VDOM multiple: ricerca di un IP, che trova le regole tramite subnet, gruppi e VIP, con gli hit di ogni policy">
  </picture>
</p>

<sub>Screenshot con dati inventati: clienti, apparati e indirizzi non esistono.</sub>

## Cosa fa

Mostra l'infrastruttura di rete di un cliente partendo dai backup di configurazione degli apparati. Gira tutto sul tuo PC: le config vengono lette nel browser, conservate nell'archivio dell'app sul PC e non vengono mai inviate altrove.

- **Legge** config e show di FortiGate (FortiOS 7.0–8.0, anche con VDOM), FortiSwitch (FortiSwitchOS 7.6+, autonomi o gestiti), FortiAP gestiti e FortiManager (policy package, oggetti e template), Cisco IOS e IOS-XE, Cisco Nexus (NX-OS, con le coppie vPC), Aruba CX (AOS-CX, con le coppie VSX), switch Aruba e ProCurve con ArubaOS-Switch, switch HPE FlexNetwork e FlexFabric con Comware, access point Aruba Instant e AOS 10 di Aruba Central, switch TP-Link JetStream e Ubiquiti EdgeSwitch, Cisco Small Business, Cisco ASA, Check Point (Gaia e policy in JSON), Sophos Firewall (Entities.xml), Juniper SRX (Junos `display set`), pfSense e OPNsense (config.xml), Ubiquiti EdgeRouter (EdgeOS, comandi `set` o config.boot), gateway, switch e access point UniFi (il backup `.unf` della Network application) e TP-Link Omada (dal controller), firewall, switch e access point Cisco Meraki (dalla Dashboard API), anche da archivi zip e tar e da log di sessione SSH.
- **Viste per apparato**: porte, VLAN, ACL, policy nell'ordine reale con la ricerca per IP, regole NAT, oggetti, routing, VPN IPsec, SD-WAN, sempre collegate alla riga della config originale.
- **Analisi**: prova un flusso sulle policy e sulle ACL, e tra le sedi da un apparato all'altro, andata e ritorno; report di pulizia, confronto tra due versioni dello stesso apparato.
- **Il cliente intero**: mappa dell'infrastruttura con i problemi trovati confrontando gli apparati, vista VPN con ADVPN, correzioni a mano, export in draw.io, PNG, SVG ed Excel; un report in una pagina HTML da consegnare o da stampare in PDF; i siti da mostrare, nascondere o chiudere sulla mappa, e una pagina per ogni sito con mappa, rack, hardware e problemi; i rack di ogni sito, con i frontali dei modelli della NetBox devicetype-library o disegnati dalle porte, e le prese dei patch panel collegate alle loro porte, a mano, da un CSV o da un Excel, o lette da NetBox con i rack.
- **Rilievo delle prese dal telefono**: davanti al rack, una presa alla volta; staccando un cavo l'app riconosce la porta che si spegne.
- **Conversione verso FortiGate**: un firewall ASA, Check Point, Sophos, Juniper, pfSense, OPNsense, UniFi, Omada o Meraki, o un FortiGate da rinnovare, riscritto per il FortiGate scelto, con interfacce, zone, oggetti, regole, NAT, rotte, VPN IPsec, BGP, OSPF, SD-WAN e accessi di gestione, anche come script per FortiManager; ogni elemento tradotto, da rivedere o non supportato con il motivo, la verifica che rilegge la config e prova gli stessi flussi, il report in Excel e HTML.
- **Conversione degli switch**: uno switch di qualsiasi marca supportata, o più switch su uno stack solo, riscritto per un Catalyst 9200/9300, un Aruba CX, un Meraki MS o un FortiSwitch, da solo o gestito da un FortiGate, con le porte spostate trascinandole sui frontali, da vPC a VSX, e la nuova configurazione riletta e confrontata porta per porta.
- **Piano del cablaggio**: il nuovo switch al posto del vecchio nel rack, con ogni presa dei patch panel sulla porta che le sta davanti, o raggruppate per VLAN; incroci e lunghezze dei cavi prima e dopo, e prese spostate trascinandole.
- **Patch list e verifica dopo il cambio**: la lista dei cavi da spostare, rack per rack, in PDF, in Excel e in una pagina per il telefono con le spunte; poi gli `show` del nuovo switch dicono, cavo per cavo, se è arrivato sulla porta prevista.
- **Per il team**, se serve: la stessa app su un server della rete aziendale, in HTTPS, con utenti, codice dal telefono, ruoli e clienti riservati; due persone lavorano sullo stesso cliente senza sovrascriversi, con la cronologia di chi ha cambiato cosa.
- **Lettura dagli apparati**: Cisco, Fortinet, HPE Aruba, Juniper, Check Point, pfSense, OPNsense, Ubiquiti e TP-Link si leggono anche via SSH, FortiGate e FortiManager, UniFi e TP-Link Omada (dal controller o dal cloud), Cisco Meraki e Aruba Central con la loro API, dal PC o dal server, uno o tutti insieme: config e show arrivano nel cliente come nuova versione. Solo letture, da un elenco fisso.
- **Non modifica mai le config**: si copiano o si scaricano identiche al file; una conversione è un file nuovo. Password e chiavi sono coperte a schermo finché non chiedi di vederle.
- Interfaccia in italiano e in inglese, tema chiaro o scuro.

Tutte le funzioni, vista per vista, sono in [Uso](docs/it/usage.md).

## Avvio rapido

Serve Docker (Docker Desktop su Windows e macOS).

1. Scarica il codice: `git clone https://github.com/TehMaat/Network-Config-Viewer.git`.
2. Nella cartella lancia `docker compose up -d`.
3. Apri http://localhost:8080 e, per provare, importa il cliente di esempio [`samples/cliente-esempio.zip`](samples/cliente-esempio.zip).

Aggiornamento, porta e archivio dei clienti sono in [Installazione](docs/it/installation.md); per usarla in più persone, [Server per il team](docs/it/server.md).

## Documentazione

| Cerchi | Pagina |
|---|---|
| Docker, avvio, aggiornamento, archivio dei clienti | [Installazione](docs/it/installation.md) |
| L'app su un server aziendale, con utenti e ruoli | [Server per il team](docs/it/server.md) |
| Una password sull'archivio dei clienti e sulle sue copie | [Cifratura dell'archivio](docs/it/encryption.md) |
| Leggere gli apparati via SSH o con l'API | [Leggere dagli apparati](docs/it/devices.md) |
| Prendere rack e prese da NetBox | [Leggere da NetBox](docs/it/netbox.md) |
| Tutte le funzioni, con le schermate | [Uso](docs/it/usage.md) |
| Dove finiscono le config | [Riservatezza](docs/it/privacy.md) |
| Comandi, struttura del codice, test | [Sviluppo](docs/it/development.md) |
| Requisiti, architettura, roadmap | [Studio](docs/STUDIO.md) (in italiano) |
| Le novità di ogni versione | [CHANGELOG.md](CHANGELOG.md) |

L'indice completo è in [docs/it/README.md](docs/it/README.md).

## Come è fatto

Network Config Viewer è **Full Vibe Coded**: codice, test e documentazione li scrive un assistente AI (Claude Code), mentre una persona decide cosa fare, prova e approva. Ogni modifica parte da una issue e arriva come pull request, con test automatici, versione e note nel CHANGELOG; le regole per l'AI sono in [`CLAUDE.md`](CLAUDE.md). I dettagli sono in [Come è fatto](docs/it/how-its-made.md).

## Licenza

[AGPL-3.0](LICENSE): puoi usare, studiare, modificare e condividere Network Config Viewer; se distribuisci una versione modificata, o la offri come servizio in rete, ne condividi il codice con la stessa licenza. Le versioni fino alla 0.6.0 restano sotto licenza MIT.
