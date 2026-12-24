# Config di esempio sintetiche

Questa cartella contiene **solo dati inventati**. Servono per i test automatici, come esempi da trascinare nell'app e per generare gli screenshot della documentazione.

Non ci sono e non devono mai esserci configurazioni reali di clienti: la repo è pubblica.

## Cosa c'è

Le config descrivono una rete immaginaria: una sede, dodici filiali, un campus, uno stabilimento e un datacenter, collegati da un overlay ADVPN con BGP e da tunnel statici tra la sede, il datacenter, la filiale 4, che ha un Cisco ASA e due switch Aruba con ArubaOS-Switch, la filiale 5, che ha un gateway Check Point e due switch HPE con Comware e un cluster di access point Aruba Instant, la filiale 6, che ha un Sophos Firewall, la filiale 7, che ha un Juniper SRX e due switch TP-Link JetStream, la filiale 8, che ha un pfSense, la filiale 9, che ha un OPNsense, la filiale 10, che ha un EdgeRouter e due EdgeSwitch di Ubiquiti, e la filiale 11, che ha un Cloud Gateway UniFi; la filiale 12, con un Dream Machine UniFi, esce solo su Internet; nel datacenter ci sono anche una coppia di Cisco Nexus in vPC e uno stack di switch Aruba CX, collegato ai due Nexus; lo stabilimento ha una coppia di Aruba CX in VSX e uno switch di accesso, collegati alla sede con la rete MPLS di un fornitore. Sono una rete sola: l'app li mette insieme nella mappa dell'infrastruttura (#15). Hanno anche un problema voluto per ogni controllo di coerenza, descritti [più sotto](#problemi-voluti).

| Cartella | File | Apparato | Sistema |
|---|---|---|---|
| `fortigate/` | `fgt-br1-60f-fortios-7.0.conf` | FortiGate 60F, filiale 1 | FortiOS 7.0 |
| | `fgt-hq-100f-fortios-7.2-vdom.conf` | FortiGate 100F, sede, hub ADVPN, **VDOM multiple**, HA, OSPF verso il centro stella, policy route, servizi personalizzati, policy da controllare (disattivata, senza log, gestione aperta a tutti), tunnel statico VPN-DC verso il datacenter, tunnel VPN-BR4, VPN-BR5, VPN-BR6, VPN-BR7, VPN-BR8, VPN-BR9, VPN-BR10 e VPN-BR11 verso le filiali con l'ASA, il Check Point, il Sophos, lo SRX, il pfSense, l'OPNsense, l'EdgeRouter e il gateway UniFi | FortiOS 7.2 |
| | `fgt-br2-60f-fortios-7.4.conf` | FortiGate 60F, filiale 2, con la porta dmz ancora all'indirizzo di fabbrica e il tunnel WAN2 senza proposte in comune con l'hub | FortiOS 7.4 |
| | `fgt-campus-200f-fortios-7.6.conf` | FortiGate 200F con **due FortiSwitch 248E-POE gestiti in coppia MCLAG** (ICL sulle porte 47 e 48, FortiLink sulla 49, trunk MCLAG verso gli switch delle aule sulla 45, porte 50–52 di riserva spente) e **quattro FortiAP 231F** con due SSID (aziendale con RADIUS e ospiti), certificato e messaggio su più righe, VPN verso la sede con la versione IKE di default e BGP sull'overlay | FortiOS 7.6 |
| | `fgt-dc-120g-fortios-8.0-vdom.conf` | FortiGate 120G, datacenter, **VDOM multiple**, eBGP verso due provider, tunnel statico VPN-HQ verso la sede, policy e oggetti da pulire | FortiOS 8.0 |
| `fortiswitch/` | `fsw-dc-01-124f-fortiswitchos-7.6.conf` | FortiSwitch 124F-FPOE **standalone** nel datacenter (#41): server nella VLAN 100, NAS nella 110, un hypervisor in trunk e un trunk LACP verso il secondo hypervisor, telecamera e AP in PoE, uplink in porta 28 verso la x1 di FGT-DC, SVI di gestione nella VLAN 100 | FortiSwitchOS 7.6 |
| | `fsw-campus-01-248e-fortiswitchos-7.6.conf` | la config presa **sullo switch** di FSW-CAMPUS-01, gestito da FGT-CAMPUS (#41): l'app la unisce allo switch del FortiGate. Due differenze volute con il FortiGate, descritte [più sotto](#problemi-voluti) | FortiSwitchOS 7.6 |
| `cisco-ios/` | `sw-br1-acc-c2960x-ios-15.2-stack.txt` | Catalyst 2960-X, **stack di 2**, fine riga Windows (CRLF), **VTP server**: le VLAN non sono nella config ma solo nello show | IOS 15.2 |
| | `sw-hq-acc1-c3850-iosxe-16.12-stack.txt` | Catalyst 3850, **stack di 2**, port security con MAC sticky, PoE statico sugli AP | IOS-XE 16.12 |
| | `sw-hq-acc2-c9200-iosxe-17.9.txt` | Catalyst 9200, singolo, **802.1X e MAB** | IOS-XE 17.9 |
| | `sw-hq-core-c9300-iosxe-17.12-stack.txt` | Catalyst 9300, **stack di 3**, centro stella: SVI, **OSPF**, **policy route**, rotte statiche, ACL su interfacce, VTY e SNMP, object-group, port-channel verso il FortiGate e i tre switch di accesso | IOS-XE 17.12 |
| `cisco-sb/` | `sw-br2-acc-sg350-28p-2.5.txt` | Cisco SG350-28P, singolo, porte AP in **modalità `general`**, LLDP e CDP spenti | Small Business 2.5 |
| | `sw-br3-acc-cbs350-48p-3.4-stack.txt` | Cisco CBS350-48P, **stack di 2** | Small Business 3.4 |
| | `sw-hq-acc3-c1300-48p-4.1-stack.txt` | Cisco Catalyst 1300-48P, **stack di 2**, uplink in port-channel statico verso SW-HQ-CORE scritto solo nelle descrizioni | Small Business 4.1 |
| `cisco-asa/` | `fw-br4-asa5508-9.16.txt` | Cisco ASA 5508-X, filiale 4 (#47): interfacce con **nameif e security level** (outside, inside e guest su sottointerfacce, dmz), access list applicate in ingresso e globale, object NAT statico e dinamico, twice NAT identity verso la sede, una regola after-auto, **crypto map** verso FGT-HQ, regole e oggetti da pulire | ASA 9.16 |
| `cisco-nxos/` | `sw-dc-nx1-n93180-nxos-10.3.txt`, `sw-dc-nx2-n93180-nxos-10.3.txt` | due Cisco Nexus 93180YC-FX del datacenter (#77), in **coppia vPC** (dominio 40): peer-link, keepalive su mgmt0, vPC verso due hypervisor, lo switch SW-DC-CX e un NAS, server dei backup in una **VRF**, SVI con gateway **HSRP**, OSPF tra i due, ACL con gruppi di indirizzi e di porte. Tre differenze volute tra i due, descritte [più sotto](#problemi-voluti) | NX-OS 10.3 |
| `aruba-cx/` | `sw-st-core1-8360-aoscx-10.13.txt`, `sw-st-core2-8360-aoscx-10.13.txt` | due Aruba CX 8360-32Y4C dello stabilimento (#79), in **coppia VSX**: ISL sul LAG 256, keepalive in una VRF dedicata, LAG **multi-chassis** verso lo switch di accesso e un hypervisor, SVI con **active gateway**, OSPF tra i due, ACL con gruppi di indirizzi e di porte. Tre differenze volute tra i due, descritte [più sotto](#problemi-voluti) | AOS-CX 10.13 |
| | `sw-st-acc1-6300m-aoscx-10.13.txt` | Aruba CX 6300M-48G PoE (JL661A), accesso dello stabilimento: **802.1X e autenticazione MAC** con i ruoli, **port security** sulle porte dei PLC, PoE, un LAG verso la coppia VSX | AOS-CX 10.13 |
| `aruba-switch/` | `sw-br4-acc-2930f-arubaos-16.11-vsf.txt` | due Aruba 2930F-48G PoE+ (JL256A) in **stack VSF**, accesso della filiale 4 (#81), collegati al FW-BR4: porte elencate sotto le VLAN, trunk LACP verso il magazzino, routing della VLAN del magazzino, ACL su VLAN, **802.1X e autenticazione MAC** con un ruolo di emergenza, port security, VLAN voce | ArubaOS-Switch 16.11 |
| | `sw-br4-mag-2540-arubaos-16.11.txt` | Aruba 2540-24G PoE+ (JL356A), magazzino della filiale 4: porte con il solo numero, VLAN di gestione, port security. Al suo trunk manca la VLAN voce: differenza voluta, descritta [più sotto](#problemi-voluti) | ArubaOS-Switch 16.11 |
| `hpe-comware/` | `sw-br5-core-5130-comware-7.1-irf.txt` | due HPE 5130 48G PoE+ 4SFP+ EI in **stack IRF**, centro della filiale 5 (#83), collegati al FW-BR5: porte access, trunk e **hybrid**, LAG LACP verso il firewall e il magazzino, routing della VLAN del magazzino, **packet-filter** su VLAN, 802.1X e autenticazione MAC, VLAN voce, PoE | Comware 7.1.070 |
| | `sw-br5-mag-5120-comware-5.20.txt` | HPE A5120-24G-PoE+ EI, magazzino della filiale 5: la sintassi della 5.20 (`voice vlan`, `acl number`, `user-interface`), port security con un MAC. Al suo trunk manca la VLAN degli ospiti: differenza voluta, descritta [più sotto](#problemi-voluti) | Comware 5.20 |
| `aruba-instant/` | `iap-br5-instant-8.10.txt` | virtual controller IAP-BR5 di un **cluster Aruba Instant** di tre access point nella filiale 5 (#85), due collegati al SW-BR5-CORE e uno spento: SSID per uffici, ospiti (captive portal), magazzino (solo nella zona di AP-BR5-02) e manutenzione (spento, dietro il NAT del cluster), regole di accesso, di cui una non usata, e profili delle porte | Instant 8.10 |
| `tplink/` | `sw-br7-acc-t2600g-52ts.txt` | TP-Link T2600G-52TS, accesso della filiale 7 (#89), collegato al FW-BR7: porte per telefono e PC con 802.1X, port security per la stampante, ACL su una VLAN e su una porta, una porta lasciata anche nella VLAN 1 | — |
| | `sw-br7-dmz-tl-sg3428xmp.txt` | TP-Link TL-SG3428XMP con PoE, DMZ della filiale 7: LAG LACP verso il FW-BR7, telecamere in PoE, un'ACL combinata sulle porte dei server. Al suo trunk manca la VLAN della DMZ: differenza voluta, descritta sotto | — |
| `checkpoint/` | `fw-br5-gaia-r81.20.txt` | gateway Check Point della filiale 5 (#49), config di Gaia (`show configuration`): interfacce con VLAN su eth2, **bond** di eth3 ed eth4, rotte statiche (anche blackhole), location SNMP e una riga che l'app non conosce | Gaia R81.20 |
| | `show_package-2026-11-30_09-15-02/` | la policy del gateway come la scrive **ShowPolicyPackage**, in cinque file JSON su una riga: il layer Network con le sezioni e la regola 6 che apre il **layer in linea** Ospiti (6.1 e 6.2), una regola con la colonna **VPN** sulla community verso FGT-HQ, NAT automatico statico e hide dagli oggetti, una regola NAT manuale prima di quelle automatiche (niente NAT verso la sede) e una dopo (gli ospiti dietro un indirizzo loro), la **community a stella** verso la sede, regole installate solo su un altro gateway (fw-lab) e regole e oggetti da pulire | R81.20 |
| `sophos/` | `fw-br6-sfos-20.0-Entities.xml` | Sophos Firewall della filiale 6 (#54), l'`Entities.xml` dell'esportazione scritto su più righe: zone LAN, WAN, DMZ, VPN e GUEST, una VLAN degli ospiti, un **LAG** verso la DMZ, un alias su Port2, una rotta statica e il gateway della WAN; regole di rete e una **regola utente** in due **gruppi di regole**, posizionate con After; una regola WAF e una rotta SD-WAN che l'app non interpreta; NAT con una regola **legata** alla regola degli ospiti, il no-NAT verso la sede, il **DNAT** del server web e il **MASQ** su Port2; una VPN IPsec da sede a sede verso FGT-HQ; regole e oggetti da pulire | SFOS 20.0 |
| `juniper/` | `fw-br7-srx340-junos-22.4.txt` | Juniper SRX340 della filiale 7 (#57), config in comandi `set` (`show configuration \| display set`): zone trust, guest, dmz, untrust e vpn, una VLAN degli ospiti, un **aggregato** ae0 verso la DMZ, rotte statiche (una `discard` disattivata), address book globale, applicazioni; policy per coppia di zone e una **policy globale**; **destination NAT** con la porta cambiata (443 → 8443), **static NAT** verso il server FTP, source NAT sull'interfaccia con un'eccezione verso la sede; VPN **VPN-SEDE** su `st0.0` verso FGT-HQ; un firewall filter che l'app non interpreta; policy e oggetti da pulire | Junos 22.4 |
| `pfsense/` | `fw-br8-pfsense-2.7-config.xml` | pfSense della filiale 8 (#60), il `config.xml` del backup: WAN, LAN, ospiti su una **VLAN**, DMZ su un **LAGG** LACP, gestione e un'interfaccia spenta; un IP virtuale, un gateway e una rotta disattivata; alias di host, reti e porte; **regole automatiche**, una regola **floating** con quick, regole sull'interfaccia IPsec; NAT **1:1** verso il server FTP, **port forward** con la porta cambiata (443 → 8443), NAT in uscita **ibrido** con una regola manuale per gli ospiti; IPsec **VPN-SEDE** verso FGT-HQ; regole e alias da pulire | pfSense 2.7 |
| `opnsense/` | `fw-br9-opnsense-25.1-config.xml` | OPNsense della filiale 9 (#60): alias, gateway e rotte nelle sezioni MVC, un **gruppo di interfacce** (INTERNE), una regola floating **senza quick**, una regola di **Automazione** con un alias **GeoIP**, port forward sull'indirizzo WAN, NAT in uscita automatico, una regola degli ospiti verso tutto tranne le reti private (`!RFC1918`); IPsec **VPN-SEDE** in **swanctl** verso FGT-HQ; regole e alias da pulire | OPNsense 25.1 |
| `ubiquiti/` | `er-br10-er4-edgeos-2.0.txt` | EdgeRouter 4 della filiale 10 (#63), config in comandi `set` (`show configuration commands`): **switch0** con due porte, gli ospiti su `switch0.20`, una DMZ su eth1, due indirizzi sulla WAN; gruppi di indirizzi, reti e porte; **ruleset** per interfaccia in ingresso e **local** verso il router, con le regole delle risposte (`state established`) e la default-action; **port forward** con la porta cambiata (8443 → 443) e le sue regole automatiche, un **NAT di destinazione** scritto a mano verso il relay di posta, masquerade; VPN **VPN-SEDE** legata a `vti0` verso FGT-HQ; regole e gruppi da pulire, e una regola della DMZ che ferma anche le **risposte** verso gli uffici | EdgeOS 2.0 |
| | `sw-br10-acc-es-24-250w.txt` | Ubiquiti EdgeSwitch 24 250W, accesso della filiale 10 (#91), collegato all'ER-BR10: porte per telefono e PC con 802.1X, port security e ACL MAC per la stampante, ACL sulla VLAN degli ospiti, una porta lasciata anche nella VLAN 1; le porte da 0/17 a 0/22 non sono scritte, come fa lo switch con i valori predefiniti | — |
| | `sw-br10-dmz-es-8-150w_sessione.txt` | Ubiquiti EdgeSwitch 8 150W, DMZ della filiale 10: log di sessione con la config intera (`show running-config`, con `switchport mode`) e `show sysinfo`, stato delle porte, tabella MAC, ARP e vicini LLDP; LAG LACP verso SW-BR10-ACC, indirizzo di gestione con `network parms` | — |
| | `ucg-br11-network-9.0_backup.unf` | **backup della Network application** di UniFi della filiale 11 (#61), cifrato come lo scrive l'applicazione: il Cloud Gateway Max UCG-BR11 con la WAN su Port 5, le reti Default, Ospiti (VLAN 20), Server (VLAN 30) e Gestione (VLAN 99); **zone** Internal, External, Hotspot, VPN e una zona fatta a mano, Server; **policy tra le zone** (una oscurata, una ridondante con quelle predefinite, una disattivata, una senza log); un **port forward** con la porta cambiata (443 → 8443); una rotta statica e una blackhole disattivata; VPN **VPN-SEDE** da sede a sede verso FGT-HQ; due **switch** (USW-BR11-CORE con porte con profilo, PoE, un aggregato verso il NAS, e USW-BR11-MAG sotto di lui), due **access point** e due SSID; gruppi da pulire | Network 9.0 |
| | `udm-br12-network-8.6_autobackup_2025-11-01.unf` | backup automatico della Network application della filiale 12: il Dream Machine Pro UDM-BR12 con le **regole delle versioni precedenti** (LAN_IN, GUEST_IN, WAN_LOCAL…), una oscurata e una disattivata, un port forward verso l'NVR (7443 → 443), uno switch e un access point; senza VPN verso la sede | Network 8.6 |
| `show/` | `sw-hq-core_show-version.txt` | `show version` del 9300, con prompt | IOS-XE |
| | `sw-hq-core_show-cdp-lldp-neighbors.txt` | due comandi nello stesso file | IOS-XE |
| | `fgt-hq_get-system-status.txt` | `get system status` del FortiGate di sede | FortiOS |
| | `sw-br1-acc_show-vlan-brief-senza-prompt.txt` | `show vlan brief` senza prompt: dà i nomi delle VLAN tenute dal VTP | IOS |
| | `sw-hq-core_sessione.txt` | log di sessione del 9300: inventario, stato delle porte, port-channel, tabella MAC (con porte configurate senza MAC), ARP, PoE, vicini LLDP e i match delle ACL (`show ip access-lists`: una voce applicata senza traffico, l'ACL del policy routing con tutti i contatori a zero, le ACL che IOS-XE crea da solo) | IOS-XE 17.12 |
| | `sw-br1-acc_sessione.txt` | log di sessione del 2960-X con fine riga Windows (CRLF): `show version` con lo stack, stato delle porte, tabella MAC, PoE e il vicino LLDP sull'uplink verso FGT-BR1 | IOS 15.2 |
| | `sw-br3-acc_sessione.txt` | log di sessione del CBS350 con i formati Small Business: versione, inventario, porte, VLAN, vicini LLDP, tabella MAC e PoE | Small Business 3.4 |
| | `fgt-hq_sessione.txt` | log di sessione del FortiGate di sede, con i prompt delle VDOM (`config vdom`, `edit OFFICE`): interfacce, tunnel con i peer dial-up e i tunnel verso il datacenter e le filiali 4, 5, 7, 8, 9 e 10, gateway IKE, routing, BGP e i contatori di utilizzo delle policy della VDOM OFFICE (`diagnose firewall iprope show 100004`: la policy 13 senza hit, le 18 e 19 ferme da maggio, la 8 oscurata che vede traffico, la 1 con il primo hit prima che l'orologio fosse impostato) | FortiOS 7.2 |
| | `fw-br4_sessione.txt` | log di sessione dell'ASA della filiale 4: `show version`, `show interface ip brief`, `show route` e `show crypto ipsec sa` | ASA 9.16 |
| | `fw-br7_sessione.txt` | log di sessione dello SRX della filiale 7: `show version`, `show chassis hardware`, `show interfaces terse`, `show route`, le SA IPsec (`detail`), vicini LLDP e ARP | Junos 22.4 |
| | `fw-br8_sessione.txt` | log di sessione della shell del pfSense della filiale 8: `cat /etc/version`, `ifconfig`, `netstat -rn`, `swanctl --list-sas` (il tunnel si chiama `con1`) e `arp -an` | pfSense 2.7 |
| | `fw-br9_sessione.txt` | log di sessione della shell dell'OPNsense della filiale 9: `opnsense-version`, `ifconfig`, `netstat -rn -f inet`, `swanctl --list-sas` (il tunnel ha l'uuid della connessione) e `arp -an` | OPNsense 25.1 |
| | `er-br10_sessione.txt` | log di sessione dell'EdgeRouter della filiale 10: `show version`, `show interfaces`, `show ip route`, `show vpn ipsec sa` (il tunnel della VTI è `peer-203.0.113.2-tunnel-vti`) e `show arp` | EdgeOS 2.0 |
| | `ucg-br11_ubios-udapi-server.state` | il **file di stato** di `ubios-udapi-server` preso con SSH su UCG-BR11 (#61): porte, indirizzi e rotte che il gateway usa davvero; l'app lo unisce al gateway del backup. Due differenze volute con il backup, descritte [più sotto](#problemi-voluti) | UniFi OS 4.1 |
| | `sw-dc-cx_sessione.txt` | log di sessione SSH di **SW-DC-CX**, uno switch **Aruba CX 6200F** (JL727B) in **stack VSF di 2** nel datacenter, come lo si prende in una sola sessione (#64, #66, #79): il banner, `show running-config` (VLAN dei server e dello storage, un LAG verso lo storage e uno verso la coppia di Nexus, la location SNMP del rack R2), `show system`, `show version`, `show vsf`, stato delle porte, LACP, tabella MAC, ARP e vicini LLDP. L'app legge la config sulle sue righe e abbina gli altri comandi allo switch | AOS-CX 10.16 |
| | `sw-dc-nx1_sessione.txt`, `sw-dc-nx2_sessione.txt` | log di sessione dei due Nexus: `show version`, `show inventory`, `show vpc`, stato delle porte, port-channel, tabella MAC, ARP di tutte le VRF, vicini CDP e LLDP | NX-OS 10.3 |
| | `sw-st-core1_sessione.txt`, `sw-st-core2_sessione.txt`, `sw-st-acc1_sessione.txt` | log di sessione degli Aruba CX dello stabilimento: `show version`, `show system`, stato della coppia VSX, stato delle porte, LACP, tabella MAC, ARP, PoE e vicini LLDP | AOS-CX 10.13 |
| | `sw-br4-acc_sessione.txt`, `sw-br4-mag_sessione.txt` | log di sessione dei due switch della filiale 4: `show version`, `show system`, stack VSF, stato delle porte, trunk e LACP, VLAN, tabella MAC, ARP, vicini LLDP (tabella e dettaglio), PoE e tabella di routing | ArubaOS-Switch 16.11 |
| | `sw-br5-core_sessione.txt`, `sw-br5-mag_sessione.txt` | log di sessione dei due switch della filiale 5: `display version`, `display device manuinfo`, stack IRF, stato delle porte, LAG, VLAN, tabella MAC, ARP, vicini LLDP (tabella e dettaglio), PoE e tabella di routing | Comware 7.1 e 5.20 |
| | `ap-br5-01_sessione.txt` | log di sessione dell'access point che fa da virtual controller nella filiale 5: `show version`, `show aps`, `show clients`, stato delle porte, ARP e rotte | Instant 8.10 |
| | `sw-br7-acc_sessione.txt`, `sw-br7-dmz_sessione.txt` | log di sessione dei due switch della filiale 7: `show system-info`, stato delle porte, VLAN, LAG, tabella MAC, ARP, vicini LLDP, rotte e PoE | JetStream 3.0.0 e 2.0.12 |
| | `sw-br10-acc_sessione.txt` | log di sessione dello switch di accesso della filiale 10: `show version`, stato delle porte, VLAN, tabella MAC, ARP, vicini LLDP, LAG, PoE e rotte | EdgeSwitch 1.9.3 |
| | `fgt-br1_sessione.txt` | log di sessione della filiale 1: stato, health check e regole SD-WAN, tunnel con la scorciatoia ADVPN aperta verso la filiale 2, routing e BGP | FortiOS 7.0 |
| | `fgt-campus_sessione.txt` | log di sessione del FortiGate del campus: stato, stato dei due FortiSwitch gestiti e MAC sulle loro porte, con porte configurate senza MAC, vicini LLDP e PoE di ogni switch (`diagnose switch-controller switch-info lldp` e `poe`) | FortiOS 7.6 |
| | `fsw-dc-01_sessione.txt` | log di sessione del FortiSwitch del datacenter: stato, porte, tabella MAC (con il trunk verso il secondo hypervisor), vicini LLDP e PoE | FortiSwitchOS 7.6 |
| | `fsw-campus-02_sessione.txt` | log di sessione preso sullo switch gestito FSW-CAMPUS-02, che non ha una config sua tra i file: l'app lo dà allo switch del FortiGate dal numero di serie e dall'hostname | FortiSwitchOS 7.6 |
| `versioni/` | `sw-hq-core-c9300-iosxe-17.12-stack_2025-06-30.txt` | versione precedente del 9300 di sede: data dell'ultima modifica scritta nella config, porte di riserva poi diventate prese, il LAG verso SW-HQ-ACC3 che ancora non c'era, altro rack | IOS-XE 17.12 |
| | `fgt-br1-60f-fortios-7.0_2025-05-12.conf` | versione precedente del FortiGate della filiale 1, senza i profili di sicurezza sulla policy verso Internet, con una policy di prova poi tolta, due policy in un altro ordine e l'indirizzo del syslog sbagliato: la data è nel nome del file, perché FortiOS non la scrive nella config | FortiOS 7.0 |
| | `er-br10-er4-edgeos-2.0_2025-09-15.boot` | versione precedente dell'EdgeRouter della filiale 10, come il `config.boot` del backup (con le graffe e la versione di EdgeOS nell'ultima riga): senza il relay di posta (indirizzo, NAT e regola), senza la regola HTTPS poi oscurata, con gli ospiti bloccati solo verso 10.0.0.0/8 e un'altra location SNMP | EdgeOS 2.0 |

I backup UniFi sono file cifrati: si fanno dalle loro sorgenti in [`unifi-sorgenti/`](unifi-sorgenti), il database di ogni backup in JSON, con `node scripts/unifi-backup.mjs`. Dopo una modifica a una sorgente si rifà il `.unf`; un test controlla che i due restino uguali.

[`mappa-esempio.json`](mappa-esempio.json) è la mappa del cliente di esempio modificata a mano (#15, parte 3), come l'app la salva in `map.json`: lo switch di gestione fuori banda del datacenter e i server della DMZ aggiunti come nodi, con i loro cavi; un cavo verso lo switch del vecchio magazzino, che non è più tra gli apparati, ed è segnalato; il LAG di SW-HQ-ACC3, dedotto dalle descrizioni, confermato a mano. I test del core e del server la leggono entrambi.

[`rack-esempio.json`](rack-esempio.json) sono i rack del cliente di esempio (#31), come l'app li salva in `rack.json`: il CED e il rack del primo piano della sede, con patch panel, passacavi, i membri degli stack, il FortiGate, mensola, pannello cieco, PDU e UPS, il rack della filiale 1 e quello della filiale 7. Le prese del patch panel PP-1C del piano e di PP-F1 della filiale sono in parte rilevate (#32): alcune collegate alle porte degli switch, una libera con la sua nota, le altre con il solo nome, per le proposte dalle descrizioni delle porte. Nel rack della filiale 7 le prese di PP-7A e PP-7B sono tutte collegate a porte sparse di SW-BR7-ACC e SW-BR7-DMZ, con i cavi che si incrociano, per il piano del cablaggio (#98). Nel rack del piano c'è apposta SW-HQ-MAG, lo switch del vecchio magazzino che non è più tra gli apparati: resta al suo posto ed è segnalato. Gli apparati con il modello nella NetBox devicetype-library hanno il frontale del modello (#43); la config di FGT-CAMPUS nomina `wan1` e `wan2`, che un 200F non ha: messo in un rack, l'app lo segnala, e i test del core lo controllano. Anche questi li leggono i test del core e del server.

[`prese/`](prese) ha i file per provare l'import delle prese (#94) sul cliente di esempio, dalla vista Rack:

- `prese-filiale-1.csv`: il foglio di un installatore per il patch panel PP-F1 della filiale 1, con un titolo sopra le colonne. Ha errori voluti: una porta che lo switch non ha (riga 12), una già su un'altra presa (14), uno switch che non c'è (16), la stessa porta su due prese (20 e 21), un patch panel e una presa che non esistono (25 e 26); la presa 4 cambia porta;
- `netbox_front ports.csv`, `netbox_rear ports.csv` e `netbox_cables.csv`: l'esportazione di NetBox 4.2 per il patch panel PP-1A del primo piano della sede, verso SW-HQ-ACC1. La presa 22 va a uno switch che non è nel cliente, la 13 e la 14 non hanno il cavo.

[`dopo/`](dopo) ha lo `show` del nuovo switch della filiale 7 dopo il cambio, `sw-br7-core_dopo.txt` (#100): non è nel cliente di esempio, si carica per provare la sezione *Dopo il cambio* della migrazione di SW-BR7-ACC. Ha due errori voluti: la presa PDL-719 (stampante) è sulla 1/1/38 invece che sulla 1/1/37, e la PDL-727 non è collegata.

[`migrazione-esempio.json`](migrazione-esempio.json) sono le scelte delle conversioni del cliente di esempio (#69, #96), come l'app le salva in `migration.json`: FW-BR4 verso un FortiGate 100F con FortiOS 7.4, il nome `FGT-BR4`, il trunk sulla `port1`, la DMZ sulla porta `dmz` e la VLAN degli ospiti con il nome `ospiti`; SW-BR7-ACC e SW-BR7-DMZ insieme su uno stack di due Aruba 6300M, `SW-BR7-CORE`, con la porta del centralino spostata sul secondo e le altre proposte per colonna, con i cavi dritti (#98); i due Nexus SW-DC-NX1 e SW-DC-NX2 su uno stack di due Catalyst 9300X, `SW-DC-CORE`. [`expected-conversion.json`](expected-conversion.json) è il risultato atteso della conversione di ogni firewall degli esempi verso un 100F: porte proposte, voci per stato, VIP, pool, rilettura e verifica delle risposte; lo rifà `NCV_UPDATE_EXPECTED=1 npx vitest run test/convert.test.ts` in `packages/core`. [`expected-switch-conversion.json`](expected-switch-conversion.json) è lo stesso per ogni switch, verso un Catalyst 9300 e verso un Aruba CX: voci per stato, motivi, aggregati e confronto delle porte; lo rifà `NCV_UPDATE_EXPECTED=1 npx vitest run test/convert-switch.test.ts`. Li leggono i test del core e del server.

[`cliente-esempio.zip`](cliente-esempio.zip) è un cliente esportato dall'app, "Esempio Rete Srl", con tutti questi file, la sua mappa, i suoi rack e le scelte delle conversioni: si importa dal menu dei clienti (*Importa da un file zip*) per provare l'app con un cliente completo, ed è anche la base degli screenshot della documentazione. Dopo una modifica agli esempi, a `mappa-esempio.json`, a `rack-esempio.json` o a `migrazione-esempio.json` si rifà con `node scripts/example-client.mjs`, che tiene nomi, date e correzioni, aggiunge in coda gli esempi nuovi e aggiorna i file, la mappa, i rack, le dimensioni e gli sha256; un test controlla che lo zip resti uguale agli esempi.

Il riconoscimento atteso per ogni file è in [`expected.json`](expected.json); il riassunto atteso del modello di ogni config (porte, VLAN, ACL, routing, copertura) è in [`expected-models.json`](expected-models.json). Entrambi vengono verificati dai test.

I collegamenti attesi tra gli apparati, con i siti, i nodi fuori dal cliente, i problemi trovati dai controlli di coerenza e le coppie di filiali ADVPN, sono in [`expected-links.json`](expected-links.json), verificato dai test della correlazione (#15).

## Problemi voluti

Per ogni controllo di coerenza (#15, parte 2) gli esempi hanno almeno un problema, con la causa nella config:

| Controllo | Dove | Causa |
|---|---|---|
| Tunnel IPsec | FGT-BR2 HUB-WAN2 ↔ FGT-HQ ADVPN-WAN2 | la filiale propone solo `aes128-sha1` con il gruppo DH 21, che l'hub non ha (sull'hub i gruppi DH sono il default di FortiOS, quindi l'avviso è "da verificare") |
| Sessione BGP | FGT-BR2 ↔ FGT-HQ su WAN2 | giù negli show della sede: il tunnel che la porta non si negozia |
| Trunk | SW-HQ-ACC2 Po1 ↔ SW-HQ-CORE Po11 | VLAN nativa 999 sullo switch di accesso, 1 sul centro stella |
| LAG | SW-HQ-ACC3 Po1 ↔ SW-HQ-CORE Po12 | statico (`channel-group 1 mode on`) da un lato, LACP active dall'altro: negli show il Po12 è giù e le porte sono sospese |
| MTU | FGT-HQ LAG-CORE ↔ SW-HQ-CORE Po1 | 9000 sul FortiGate, il default di 1500 sullo switch |
| OSPF | FGT-HQ VL99-MGMT ↔ SW-HQ-CORE Vlan99 | il FortiGate fa OSPF anche sulla rete di gestione, che sul centro stella è passiva (`passive-interface default`) |
| Indirizzi | FGT-BR2 dmz e FGT-HQ VL10-DATA | la porta dmz della filiale 2 ha ancora l'indirizzo di fabbrica 10.10.10.1/24, lo stesso del gateway della VLAN dati della sede |
| Rotte attese | FGT-BR1 | negli show manca 10.30.0.0/16, che il campus annuncia in BGP |
| Descrizioni | SW-HQ-CORE Gi3/0/48 | la descrizione nomina SW-HQ-ACC1, CDP vede SW-HQ-ACC2 |
| LLDP e CDP | SW-BR2-ACC Gi1/0/28 | LLDP e CDP spenti (`no lldp run`, `no cdp run`): il cavo verso FGT-BR2 resta dedotto dalla descrizione |
| FortiSwitch da due fonti | FSW-CAMPUS-01 port5 e port50 | nella config presa sullo switch la port5 ha la VLAN nativa 10 e la 20 con tag, mentre il FortiGate la mette solo nella 20; la port50 è accesa sullo switch e spenta sul FortiGate |
| Gateway UniFi da due fonti | UCG-BR11 | nel file di stato manca la rotta statica verso 10.32.50.0/24 del backup (l'invio della config non è riuscito) e c'è una rotta verso 10.32.60.0/24 aggiunta a mano sul gateway |
| Coppia vPC | SW-DC-NX1 e SW-DC-NX2 | il vPC 30 verso NAS-DC-03 c'è solo su SW-DC-NX1; nel vPC 11 la VLAN 220 è permessa solo su SW-DC-NX1; il gateway HSRP della VLAN 220 è 10.40.220.1 su uno e 10.40.220.254 sull'altro |
| Coppia VSX | SW-ST-CORE1 e SW-ST-CORE2 | nel LAG multi-chassis 11 l'MTU è 9198 su SW-ST-CORE1 e 1500 su SW-ST-CORE2; la VLAN 40 non passa sull'ISL di SW-ST-CORE2; il MAC dell'active gateway della VLAN 30 è diverso tra i due |
| Trunk, VLAN permesse | SW-BR4-ACC Trk1 ↔ SW-BR4-MAG Trk1 | la VLAN 50 dei telefoni c'è sulle porte di SW-BR4-MAG, ma non sul suo trunk: i telefoni del magazzino restano isolati |
| Trunk, VLAN permesse | SW-BR5-CORE BAGG2 ↔ SW-BR5-MAG BAGG1 | la VLAN 20 degli ospiti è permessa solo sul lato di SW-BR5-CORE: nel magazzino non arriva |
| Trunk, VLAN permesse | SW-BR7-ACC Gi1/0/46 ↔ SW-BR7-DMZ Gi1/0/24 | la VLAN 30 della DMZ è permessa solo sul lato di SW-BR7-ACC |
| VLAN degli SSID | SW-BR5-CORE GE2/0/2 ↔ AP-BR5-02 | la VLAN 40 di BR5-Magazzino, l'SSID della zona dell'access point, non è permessa sulla porta |
| ADVPN | FGT-CAMPUS | la policy verso l'overlay permette solo le reti della sede e del datacenter: le scorciatoie verso le filiali non possono partire |

## Da pulire

Per la pulizia delle regole (#20, parte 2) gli esempi hanno almeno un caso per ogni controllo; i report attesi di ogni config sono in [`expected-analysis.json`](expected-analysis.json).

| Controllo | Dove | Causa |
|---|---|---|
| Policy oscurata, azione diversa | FGT-DC, VDOM CORE, policy 3 | "Blocca-web-dei-server" nega HTTP ai server, ma la policy 2 prima lo permette già: la 3 non viene mai usata |
| Policy oscurata, stessa azione | FGT-HQ, VDOM OFFICE, policy 8 | "Stampa-dalle-filiali" è contenuta nella policy 4, che permette già tutto dalle filiali alla sede |
| Policy ridondante | FGT-DC, VDOM CORE, policy 4 | "Filiale1-verso-Server" fa la stessa cosa della policy 1 che viene dopo, per tutte le sedi |
| Policy coperta in parte | FGT-DC, VDOM CORE, policy 5 | "Backup-non-verso-sede" nega tutto dal server dei backup alla sede, ma per HTTP, HTTPS e DNS vale prima la policy 2 |
| Oggetto duplicato | FGT-DC, VDOM CORE | SRV-DNS-PRIMARIO ha lo stesso indirizzo di SRV-DNS01 |
| Oggetto non usato | quasi tutti i FortiGate, SW-HQ-CORE | per esempio SRV-SYSLOG: il syslog usa l'indirizzo, non l'oggetto |
| Voce ACL oscurata | MGMT-ACCESS di SW-HQ-CORE, SW-HQ-ACC1 e SW-HQ-ACC2; MGMT di SW-HQ-ACC3 | una voce ripetuta uguale |
| Voce ACL coperta in parte | ACL-OSPITI-IN di SW-HQ-CORE, voce 30 | il web degli ospiti verso le reti interne è già negato dalla voce 20 |
| ACL non usata | ACL-VECCHIA-DMZ di SW-HQ-CORE | non è applicata da nessuna parte |
| Gruppo vuoto | OG-VECCHI-SERVER di SW-HQ-CORE | object-group rimasto senza indirizzi |
| Regola ASA oscurata, azione diversa | FW-BR4, GUEST_IN, regola 16 | il web degli ospiti verso il server della DMZ è già negato dalla regola 13, che blocca le reti della filiale |
| Regola ASA oscurata, stessa azione | FW-BR4, INSIDE_IN, regola 9 | HTTPS dagli uffici al server della DMZ è già permesso dalla regola 6 |
| Oggetto duplicato e non usato | FW-BR4 | DMZ-WEB01-BIS ha lo stesso indirizzo di DMZ-WEB01; LAN-VECCHIA non è usato da nessuna regola |
| Regola Check Point oscurata | fw-br5, layer Network, regola 8 | "Uffici-verso-web" è già permessa dalla regola 7, che apre il server web a tutti |
| Oggetto duplicato e non usato | fw-br5 | SRV-WEB01-BR5-BIS ha lo stesso indirizzo di SRV-WEB01-BR5; RETE-VECCHIA non è usato da nessuna regola. TCP-ALTE è usato solo da una regola installata su fw-lab: per fw-br5 non c'è |
| Regole Sophos oscurate | FW-BR6, regole 3 e 9 | "Stampa-dalla-sede" è già permessa dalla regola 1, che apre tutta la LAN alla sede; "Uffici-verso-web" dalla regola 8, che apre tutta la DMZ agli uffici |
| Oggetti duplicati e non usati | FW-BR6 | SRV-WEB01-BR6-BIS ha lo stesso indirizzo di SRV-WEB01-BR6; RETE-VECCHIA-BR6, GRP-RETI-INTERNE-BR6 e TCP-ALTE-BR6 non sono usati da nessuna regola; la regola Prova-FTP è disattivata |
| Policy Junos oscurate | FW-BR7, policy 4 e 8 | "Stampa-dalla-sede" è già permessa dalla policy 3, che apre tutta la LAN alla sede; "Uffici-verso-web" dalla policy 7, che apre tutta la DMZ agli uffici |
| Oggetti duplicati e non usati | FW-BR7 | SRV-WEB01-BR7-BIS ha lo stesso indirizzo di SRV-WEB01-BR7; SRV-DNS-HQ, RETE-VECCHIA-BR7, SITO-PARTNER, GRP-RETI-INTERNE-BR7 e TCP-ALTE-BR7 non sono usati da nessuna policy; la policy FTP-da-Internet è disattivata (`deactivate`) e Uffici-verso-DMZ non ha il log |
| Regole pfSense oscurate | fw-br8, regole 8 e 16 | "Uffici verso il web" è già permessa dalla regola 7, che apre tutta la DMZ agli uffici; "Stampa dalla sede" dalla regola 15, che apre tutta la LAN alla sede |
| Alias duplicati e non usati | fw-br8 | SRV_WEB01_BR8_BIS ha lo stesso indirizzo di SRV_WEB01_BR8; RETI_INTERNE_BR8, RETE_VECCHIA_BR8 e PORTE_ALTE_BR8 non sono usati da nessuna regola; la regola FTP da Internet è disattivata |
| Regola OPNsense oscurata | fw-br9, regola 8 | "Uffici verso il web" è già permessa dalla regola 7, che apre HTTP e HTTPS degli uffici verso qualunque destinazione |
| Alias duplicati e non usati | fw-br9 | SRV_WEB01_BR9_BIS ha lo stesso indirizzo di SRV_WEB01_BR9; RETE_VECCHIA_BR9 non è usato da nessuna regola; la regola Prova FTP è disattivata |
| Policy UniFi oscurata e ridondante | UCG-BR11, policy 10001 e 10003 | "HTTPS verso il web dei server" è già permessa da "Uffici verso il web dei server"; "Sede verso i server" fa quello che la policy predefinita tra VPN e Server fa già |
| Gruppi UniFi duplicati e non usati | UCG-BR11 | SRV-WEB-BR11-BIS ha lo stesso indirizzo di SRV-WEB-BR11; VECCHI-SERVER non è usato; la policy Prova SSH da Internet è disattivata |
| Regola UniFi oscurata | UDM-BR12, LAN_IN 2001 | "Telecamere verso l'NVR" è già fermata dalla 2000, che blocca le telecamere verso tutte le reti private; il gruppo di porte PORTE-ALTE non è usato |

## Flussi di prova

Per il policy lookup (#20) i flussi di prova sugli esempi, con le risposte attese, sono in [`expected-analysis.json`](expected-analysis.json), verificato dai test. Tra questi:

| Flusso | Dove | Risposta |
|---|---|---|
| Ospiti della sede verso Internet, `10.10.50.20` → `198.51.100.80` TCP 443 | FGT-HQ, VDOM OFFICE | bloccato: la policy route "Ospiti su wan2" li manda su wan2, ma la policy 2 li fa uscire solo da wan1. È un problema voluto, che si vede solo seguendo il flusso |
| Posta da Internet, `198.51.100.200` → `203.0.113.3` TCP 25 | FGT-HQ, VDOM OFFICE | passa: il VIP VIP-MAIL-SMTP porta a `10.10.100.25`, la policy 6 decide |
| Stampa dalla filiale 1, `10.21.10.5` → `10.10.10.9` TCP 9100 | FGT-HQ, VDOM OFFICE | passa con la policy 4, che permette tutto: la policy 8, fatta apposta per la stampa, non viene mai raggiunta |
| Campus verso la filiale 1, `10.30.10.5` → `10.21.10.9` TCP 443 | FGT-CAMPUS | da verificare: senza la tabella di routing degli show l'uscita viene dalla rotta di default, ma la rotta verso la filiale arriva dal BGP |
| Da Internet al web della DMZ, `198.51.100.200` → `192.0.2.51` TCP 443 | FW-BR4 | passa: la regola NAT 2 (object NAT statico) riporta l'indirizzo a `10.24.30.10`, decide la regola 1 di OUTSIDE_IN |
| Uffici della filiale 4 verso Internet, `10.24.10.20` → `198.51.100.80` TCP 443 | FW-BR4 | passa con la regola 6; la regola NAT 3 fa il PAT sull'indirizzo di outside, `192.0.2.50` |
| Uffici della filiale 4 verso la sede, `10.24.10.20` → `10.10.10.5` TCP 445 | FW-BR4 | passa con la regola 5, senza NAT: il twice NAT identity viene prima del PAT |
| Da Internet al web della filiale 5, `198.51.100.200` → `192.0.2.68` TCP 443 | fw-br5 | passa: il NAT statico automatico di SRV-WEB01-BR5 riporta l'indirizzo a `10.25.30.10`, decide la regola 7 |
| Da Internet al web della filiale 6, `198.51.100.200` → `192.0.2.83` TCP 443 | FW-BR6 | passa: prima il DNAT-web porta l'indirizzo a `10.26.30.10`, poi decide la regola 7, scritta sull'indirizzo pubblico, verso la zona DMZ |
| Ospiti della filiale 6 verso Internet, `10.26.20.30` → `198.51.100.80` TCP 443 | FW-BR6 | passa con la regola 5 ed esce con `192.0.2.84`, l'indirizzo della regola NAT legata a lei |
| Uffici della filiale 5 verso la sede, `10.25.10.20` → `10.10.10.5` TCP 445 | fw-br5 | passa con la regola 3, nella community VPN-SEDE, senza NAT: la regola manuale viene prima dell'hide automatico |
| Ospiti della filiale 5 verso Internet, `10.25.20.30` → `198.51.100.80` TCP 443 e 22 | fw-br5 | la regola 6 apre il layer in linea Ospiti: HTTPS passa con la 6.2, dietro `192.0.2.67`; SSH non ha una regola e lo blocca la cleanup del layer |
| Da Internet al web della filiale 7, `198.51.100.200` → `192.0.2.99` TCP 443 | FW-BR7 | passa: il destination NAT DNAT-WEB porta l'indirizzo a `10.27.30.10` e la porta a 8443, poi decide la policy 5, scritta sulla porta nuova |
| Da Internet all'FTP della filiale 7, `198.51.100.200` → `192.0.2.100` TCP 21 | FW-BR7 | bloccato: lo static NAT porta l'indirizzo a `10.27.30.20`, ma la policy FTP-da-Internet è disattivata e decide la `default-policy` |
| Uffici della filiale 7 verso la sede, `10.27.10.20` → `10.10.10.5` TCP 445 | FW-BR7 | passa con la policy 2, dalla zona trust alla zona vpn di `st0.0`, senza NAT |
| Uffici della filiale 7 verso Internet, `10.27.10.20` → `198.51.100.80` TCP 443 | FW-BR7 | passa con la policy 1 ed esce con `192.0.2.98`, l'indirizzo dell'interfaccia |
| Server FTP della filiale 7 verso Internet, `10.27.30.20` → `198.51.100.80` TCP 443 | FW-BR7 | passa con la policy 9 ed esce con `192.0.2.100`: lo static NAT vale anche al contrario |
| Ospiti della filiale 7 verso gli uffici, `10.27.20.30` → `10.27.10.20` TCP 445 | FW-BR7 | bloccato dalla policy globale 11, dopo le policy della coppia di zone |
| Da Internet al web della filiale 8, `198.51.100.200` → `192.0.2.115` TCP 443 | fw-br8 | passa: il port forward porta l'indirizzo a `10.28.30.10` e la porta a 8443, poi decide la regola 4 sulla WAN, scritta sulla porta nuova |
| Da Internet all'FTP della filiale 8, `198.51.100.200` → `192.0.2.116` TCP 21 | fw-br8 | bloccato: il NAT 1:1 porta l'indirizzo a `10.28.30.20`, ma la regola FTP da Internet è disattivata |
| Uffici della filiale 8 verso la sede, `10.28.10.20` → `10.10.10.5` TCP 445 | fw-br8 | passa con la regola 6 ed esce nel tunnel VPN-SEDE, senza NAT |
| Uffici e ospiti della filiale 8 verso Internet, `10.28.10.20` e `10.28.20.30` → `198.51.100.80` TCP 443 | fw-br8 | passano con le regole 9 e 13: gli uffici escono con `192.0.2.114` (regola automatica), gli ospiti con `192.0.2.115` (regola manuale) |
| Ospiti della filiale 8 verso la posta di Internet, `10.28.20.30` → `198.51.100.80` TCP 25 | fw-br8 | bloccato dalla regola floating 3, che viene prima di quelle dell'interfaccia |
| Da Internet al web della filiale 9, `198.51.100.200` → `192.0.2.130` TCP 443 | fw-br9 | passa con la regola 5 dopo il port forward verso `10.29.30.10`, da verificare: il blocco dei paesi usa un alias GeoIP, che offline non si conosce |
| Ospiti della filiale 9 verso un DNS esterno, `10.29.20.30` → `198.51.100.53` UDP 53 | fw-br9 | bloccato dalla regola floating 13 senza quick, valutata dopo le regole dell'interfaccia |
| Ping dalla DMZ agli uffici della filiale 9, `10.29.30.10` → `10.29.10.20` ICMP echo | fw-br9 | passa con la regola 4 del gruppo di interfacce INTERNE |
| Ospiti del centro stella verso la sede, `10.10.70.20` → `10.10.10.5` TCP 443 | SW-HQ-CORE | bloccato dalla voce 20 di ACL-OSPITI-IN su Vlan70, dopo il policy routing verso il FortiGate |

Per il policy lookup tra le sedi (#30) ci sono anche i flussi seguiti da un apparato all'altro, andata e ritorno, nella sezione `paths` dello stesso file:

| Flusso | Parte da | Risposta |
|---|---|---|
| Filiale 1 verso il server di posta della sede, `10.21.10.5` → `10.10.100.25` TCP 443 | FGT-BR1 | passa e torna, su due strade: i tunnel HUB-WAN1 e HUB-WAN2 dell'overlay, la policy 4 della sede, il ritorno con la sessione |
| Sede verso la filiale 1, `10.10.10.5` → `10.21.10.9` TCP 445 | FGT-HQ e FGT-BR2 | la sorgente è anche nella rete della porta dmz della filiale 2 (l'indirizzo di fabbrica): da lì è bloccato, da verificare; dalla sede passa e torna |
| Sede verso il DNS del datacenter, `10.10.10.5` → `10.40.100.53` UDP 53 | FGT-HQ, VDOM OFFICE | passa e torna, da verificare: tunnel statico VPN-DC, VDOM EXTRANET (la rotta verso la sede arriva dal BGP), VDOM link verso CORE |
| Assistenza dalla sede al Wi-Fi ospiti, `10.10.10.5` → `10.10.70.20` TCP 443 | FGT-HQ, VDOM OFFICE | passa ma non torna: il centro stella non ha stato, e ACL-OSPITI-IN su Vlan70 blocca la risposta |
| Filiale 1 verso la filiale 2, `10.21.10.5` → `10.22.10.9` TCP 443 | FGT-BR1 | passa e torna, da verificare: con la scorciatoia ADVPN o dall'hub; la filiale 2 non ha nella config la rotta verso la filiale 1 (arriva dal BGP) |
| Ospiti del centro stella verso il DNS del datacenter, `10.10.70.20` → `10.40.100.53` UDP 53 | SW-HQ-CORE | bloccato: il centro stella lo manda al FortiGate, che non ha una policy da VL900-CORE |
| Campus verso il server della sede, `10.30.10.5` → `10.10.100.25` TCP 443 | FGT-CAMPUS | non si può seguire: senza la tabella di routing degli show l'uscita viene solo dalla rotta di default, e il campus impara le rotte dal BGP |
| Posta da Internet, `198.51.100.200` → `203.0.113.3` TCP 25 | FGT-HQ, VDOM OFFICE | passa e torna: dal VIP al server, la risposta torna all'indirizzo pubblico |
| Filiale 1 verso Internet, `10.21.10.5` → `198.51.100.80` TCP 443 | FGT-BR1 | esce dal cliente, da wan1 o da wan2 |
| Sede verso la filiale 4, `10.10.10.20` → `10.24.10.20` TCP 445 | FGT-HQ, VDOM OFFICE | passa e torna: tunnel VPN-BR4 della sede, crypto map OUTSIDE_MAP 10 dell'ASA, regola 3 di OUTSIDE_IN |
| Sede verso la filiale 5, `10.10.10.20` → `10.25.10.20` TCP 445 | FGT-HQ, VDOM OFFICE | passa e torna: tunnel VPN-BR5 della sede, community VPN-SEDE del gateway Check Point, regola 4 |
| Sede verso la filiale 6, `10.10.10.20` → `10.26.10.20` TCP 445 | FGT-HQ, VDOM OFFICE | passa e torna: tunnel VPN-BR6 della sede, VPN VPN-SEDE del Sophos, che entra dalla zona VPN, regola 1 |
| Sede verso la filiale 7, `10.10.10.20` → `10.27.10.20` TCP 445 | FGT-HQ, VDOM OFFICE | passa e torna: tunnel VPN-BR7 della sede, tunnel legato a `st0.0` dello SRX, policy 3 dalla zona vpn |
| Sede verso le filiali 8 e 9, `10.10.10.20` → `10.28.10.20` e `10.29.10.20` TCP 445 | FGT-HQ, VDOM OFFICE | passa e torna: tunnel VPN-BR8 e VPN-BR9 della sede, VPN-SEDE del pfSense e dell'OPNsense, regole sull'interfaccia IPsec |
| Da Internet al web della filiale 8, `198.51.100.200` → `192.0.2.115` TCP 443 | fw-br8 | passa e torna: la risposta riprende l'indirizzo e la porta pubblici |
| Da Internet al web della filiale 7, `198.51.100.200` → `192.0.2.99` TCP 443 | FW-BR7 | passa e torna: la risposta riprende l'indirizzo e la porta pubblici |

Dopo una modifica voluta a un driver, alla correlazione, al lookup, alla pulizia, al confronto o a un esempio, i risultati attesi si rigenerano con `NCV_UPDATE_EXPECTED=1 npx vitest run packages/core/test/samples-model.test.ts packages/core/test/correlate.test.ts packages/core/test/samples-analysis.test.ts` e le differenze si controllano a mano prima del commit.

## Come sono fatti i dati

- **Indirizzi IP pubblici** solo dai blocchi riservati alla documentazione (RFC 5737): `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`.
- **Indirizzi IP privati** inventati (`10.x`, `172.16.x`), **dominio** `esempio.example` (riservato, RFC 2606), **indirizzi MAC** dal blocco di documentazione `00:00:5e:00:53:xx` (RFC 7042).
- **Output dei comandi show** coerenti con le config: stessi hostname, numeri di serie, porte, VLAN, port-channel, tunnel e regole SD-WAN, così l'app li abbina al loro apparato.
- **Password, chiavi, PSK, certificati e numeri di serie** sono finti. Se si decodificano, i valori cifrati, le chiavi e i certificati contengono il testo "ESEMPIO SINTETICO - NON REALE". Non sono validi e non funzionano su nessun apparato.

## Quanto sono fedeli

La sintassi segue quella reale, ma non tutto è verificato su un apparato vero:

- le config **FortiOS 8.0** seguono la sintassi della 7.6 con l'intestazione della 8.0, perché i riferimenti pubblici sulla 8.0 sono pochi;
- le config **Cisco Small Business** riprendono la struttura delle versioni 2.x–4.x, ma alcuni comandi possono differire tra modelli e firmware;
- gli output dei comandi per i **FortiSwitch gestiti** (`execute switch-controller get-conn-status` e `diagnose switch-controller switch-info mac-table`, `lldp` e `poe`) sono scritti senza un output reale di riferimento: i loro formati sono da verificare;
- le config e gli output dei comandi dei **FortiSwitch** (FortiSwitchOS 7.6: `diagnose switch physical-ports summary`, `diagnose switch mac-address list`, `get switch lldp neighbors-summary` e `neighbors-detail`, `get switch poe inline-status`) seguono la documentazione pubblica, senza un output reale di riferimento: anche questi formati sono da verificare;
- le config e gli show degli **Aruba CX** seguono la sintassi di AOS-CX 10.13 senza un apparato di riferimento: i formati di `show vsx`, `show vsf`, `show lacp interfaces`, `show interface brief` e `show power-over-ethernet brief` sono da verificare;
- le config e gli show di **ArubaOS-Switch** seguono la sintassi della 16.11 senza un apparato di riferimento: i formati di `show stacking`, `show vsf`, `show lacp`, `show power-over-ethernet brief` e `show version` sono da verificare;
- le config e gli output `display` di **HPE Comware** seguono la sintassi della 7.1 e della 5.20 senza un apparato di riferimento: i formati di `display irf`, `display device manuinfo`, `display poe interface` e quelli della 5.20 sono da verificare;
- la config e gli show di **Aruba Instant** seguono la guida dei comandi della 6.4, con i comandi della 8.10 aggiunti senza un apparato di riferimento: le colonne di `show aps` e `show clients` della 8.x sono da verificare;
- le config e gli show di **TP-Link JetStream** seguono le guide ufficiali dei comandi, che non mostrano una config intera: l'ordine dei blocchi e i loro rientri sono da verificare con una config reale;
- le config e gli show di **Ubiquiti EdgeSwitch** seguono la guida ufficiale dei comandi, che mostra solo l'inizio di una config: l'ordine delle righe, `network parms` e il valore predefinito di LLDP sono da verificare con una config reale;
- la config e gli show dell'**ASA** seguono la sintassi della 9.16 senza un apparato di riferimento;
- la config di **Gaia** e i file JSON della policy di **Check Point** seguono la documentazione pubblica della R81.20 e dell'API di gestione, senza un export reale di riferimento: i file veri hanno molti più campi;
- l'**Entities.xml** di Sophos segue l'API XML di Sophos Firewall senza un export reale di riferimento: i nomi di alcuni elementi (porte, VLAN, LAG, rotte, NAT, VPN) sono da verificare;
- la config e gli show dello **SRX** seguono la documentazione pubblica di Junos 22.4 senza un apparato di riferimento: i formati degli show sono da verificare;
- i `config.xml` di **pfSense** e **OPNsense** seguono la struttura pubblica dei due sistemi senza un backup reale di riferimento: i file veri hanno molte più sezioni; gli output della shell (`ifconfig`, `netstat -rn`, `swanctl --list-sas`, `arp -an`) seguono FreeBSD e strongSwan e sono da verificare;
- le config sono più corte di quelle reali: mancano molte sezioni con i valori di default.

Quando un parser sbaglia su una config reale, le righe che danno problemi (con i valori sensibili cambiati a mano) servono a correggere sia il parser sia questi esempi.
