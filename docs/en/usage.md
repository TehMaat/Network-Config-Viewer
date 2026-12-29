# Usage

[Italiano](../it/usage.md)

What Network Config Viewer does, view by view. The pictures show the example customer of [`samples/`](../../samples/README.md): made-up data.

- [Project status](#project-status)
- [Features](#features)
- [Screenshots](#screenshots)

## Project status

Phases 0 and 1 of the roadmap are done: you drop in a FortiGate or Cisco backup and the app reads it and shows it graphically, device by device, always linked to the original config, identical to the file. If you add the outputs of the show commands, the views also show the real state. Each customer's files stay in the app's archive, on your PC, grouped by device, and every device exports to Excel.

Phase 2 is done too: a customer's devices are seen together in the **infrastructure map**, with the **problems** found by comparing them, and in the customer's **VPN view**, with ADVPN. The map can be **corrected by hand** and **exported** to draw.io, PNG and SVG. The **FortiSwitches and FortiAPs managed by the FortiGate** are devices of the customer, with their views and on the map. Phase 3, analysis and racks ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)), is done too: with the first part you **try a flow** on a FortiGate's policies and on a switch's ACLs, with the second every device has its **cleanup report**, with the third you **compare two versions** of the same device, with the fourth you **follow a flow across the sites**, from one device to the next, there and back, with the fifth every site has its **racks**, with the fronts drawn from the ports (from the model of the NetBox devicetype-library, when it is there), with the sixth every **socket of the patch panels** is linked to its port, surveyed from the PC. The later phases are described in the [study](../STUDIO.md). The [mockup](../mockup/index.html) shows with example data how future views could look: download it and open it in the browser.

## Features

- **Loads several files together**, also inside zip, tar, tar.gz and gz archives, even one inside another. You can also drop a whole folder.
- **Keeps each customer's files** in the app's archive, on your PC: you create a customer and load configs, shows and previous versions into it, even in several goes. The app always finds them, from any browser, even after clearing it or updating the app, and keeps them identical to the original.
  - It groups the files by device: the current config, the previous versions and the shows. The current one is the most recent, by the date written in the config, in the file name or of the file itself; if needed, you choose it by hand.
  - Manual corrections stay saved with the customer.
  - A customer exports to a zip file, as a backup or to hand it to a colleague, and imports again. To try the app there is an example customer to import: [`samples/cliente-esempio.zip`](../../samples/cliente-esempio.zip).
  - On a [server for a team](server.md) the archive belongs to everyone: each person logs in with their own user and role, and a customer can be reserved to some people.
  - Without an open customer the files stay only in the browser tab: fine for a quick look.
- **Recognizes** brand, operating system, version, model, hostname, stack and VDOMs, and for each piece of data shows the line it comes from. If it's wrong, you correct it by hand.
  - FortiGate (FortiOS) and FortiSwitch, Cisco IOS and IOS-XE, Cisco NX-OS (Nexus), Aruba AOS-CX, ArubaOS-Switch (the former HP ProCurve), HPE Comware, Aruba Instant, TP-Link JetStream, Ubiquiti EdgeSwitch, Cisco Small Business, Cisco ASA, Check Point (the Gaia config and the JSON files of the policy), Sophos Firewall (the `Entities.xml` of the export), Juniper SRX (Junos, `show configuration | display set`), pfSense and OPNsense (the `config.xml` of the backup; a backup encrypted with a password is recognised, but not read), Ubiquiti EdgeRouter (EdgeOS, `show configuration commands` or `config.boot`; the old UniFi Security Gateway too), Ubiquiti UniFi (the `.unf` backup of the Network application, which the app decrypts: the config view shows its database as JSON, and the download is the backup as it is), TP-Link Omada (the answers of the controller API, [read by the app](devices.md#omada-with-the-api)), Cisco Meraki (the answers of the Dashboard API, [read by the app](devices.md#meraki-with-the-api)). FortiSwitches (FortiSwitchOS 7.6 and later) are read both from their own config and, when managed, from the FortiGate's config.
  - Outputs of show commands, with or without the prompt.
- **Reads the configs** of FortiGate (FortiOS 7.0–8.0, also with multiple VDOMs), FortiSwitch (FortiSwitchOS 7.6 and later), Cisco IOS and IOS-XE, Cisco Nexus (NX-OS 7 and later), Aruba CX (AOS-CX 10), Aruba and HP ProCurve switches with ArubaOS-Switch (16.x), HPE switches with Comware (5.20 and 7.1), Aruba Instant access points (6.4 and later), TP-Link JetStream switches (also under the Omada name), Ubiquiti EdgeSwitch, Cisco Small Business, Cisco ASA (9.x), Check Point (Gaia R81 and later, with the policy exported to JSON) Sophos Firewall (SFOS 18 and later), Juniper SRX (Junos, in the `display set` format), pfSense (2.5 and later), OPNsense (23.1 and later), Ubiquiti EdgeRouter (EdgeOS 1.10 and 2.0), UniFi gateways (Network application 8 and 9, from the backup), Cisco Meraki networks (from the Dashboard API) and TP-Link Omada networks (controller 5.12 and later, from the API), and for each device shows its views:
  - **summary**: management IP, stack or VDOMs, counts, features in use, warnings and reading coverage, with the sections not interpreted;
  - **switch**, a standalone FortiSwitch too: port panel of each stack member (colors by VLAN, striped trunks, ports off, L3, PoE, 802.1X/MAB, voice VLAN, port-channel), VLANs with ports and gateway, ACLs with IP search, routing;
  - **Cisco Nexus**, with the same views as the switches: in the summary the **vPC pair** (domain, the other switch, role, peer-link, keepalive and the table of the vPCs with the ports of the two switches side by side), the VRFs with their routes, the **HSRP** and **VRRP** virtual gateways next to the addresses of the VLANs, BGP with templates, the modules of a chassis and the **FEX**, each with its own panel. When the config does not write whether a port is layer 2 or 3, or whether it is on, it is worked out from the other ports, and the value is marked as a default; the model comes from the shows, since the config of a Nexus does not say it;
  - **Aruba CX**, with the same views as the switches: in the summary the **VSX pair** (system MAC, the other switch, role, ISL, keepalive and the table of the multi-chassis LAGs with the ports of the two switches side by side), the **active gateway** addresses with their MAC next to the addresses of the VLANs, the members of a **VSF stack** each with its own panel, the line cards of a 6400, ACLs with address and port groups, 802.1X and MAC authentication with their roles, port security and PoE. A port with nothing written is off and layer 3 on the 8000, 9300 and 10000 series, on and layer 2 on the 4100i and 6000 series, and the value is marked as a default; the config of a switch without VSF does not say the model, which comes from the shows;
  - **ArubaOS-Switch** (Aruba 2530 to 5400R, HP ProCurve), with the same views as the switches. Here the configuration lists the ports under every VLAN (`untagged 1-24,Trk1`): the app shows for every port its own VLANs, and the port leads to its block and to the lines of the VLANs that name it. A `trunk` is a LAG, with its members; a port with one tagged VLAN marked `voice` is an access port with its voice VLAN. The members of a stack (`stacking` or `vsf`) have a panel each, the line cards of a 5400R are modules; the addresses, helpers, VRRP and OSPF written in the VLANs are on the VLAN interfaces; ACLs on VLANs and ports, 802.1X (only if `aaa port-access authenticator active` is written), MAC authentication, user roles, port security and PoE;
  - **HPE Comware** (FlexNetwork 1910 to 5510, FlexFabric 5700 to 5980, 5.20 and 7.1), with the same views as the switches. A trunk carries only the VLANs that `port trunk permit vlan` lists, with VLAN 1 until it is taken away; a `hybrid` port has its tagged and its untagged VLANs, and in front of a phone it is an access port with its voice VLAN. `Bridge-Aggregation` and `Route-Aggregation` are LAGs, with their members and their mode; the members of an IRF stack have a panel each, and the ports that join them are in no VLAN. Addresses, VRRP, helpers and VPN instances of the VLAN interfaces, static routes, OSPF, BGP, route policies, ACLs by number and by name, 802.1X and MAC authentication (only if they are on for the whole switch), port security and PoE. What no rule of a `packet-filter` matches passes, unless `packet-filter default deny` is written: the lookup of a flow says so;
  - **Aruba Instant** (6.4 and later): the configuration is one for the whole cluster, and the app shows it as its virtual controller. The **Wi-Fi** view has the SSIDs with security, RADIUS servers, VLAN (also those a rule gives, and the networks that stay behind the NAT of the cluster), band, zone and captive portal, and the access points with the SSIDs of their zone; the access rules are in the ACL view, with the SSIDs and the ports that use them, and the cleanup finds those nobody uses. The ports `eth0`, `eth1`… take their VLANs from the profile assigned to them; `eth0` is the cable to the switch. The configuration has only the MAC address of the access points, unless `per-ap-settings` names them: names, addresses and models come from `show aps`. Radio tuning (`arm`), `ids`, AirGroup and the `uplink` block are among the lines not read;
  - **access points with AOS 10 of Aruba Central**, [from the API](devices.md#aruba-central-with-the-api), a file for each site: in the **Wi-Fi** view the SSIDs with security, VLAN and band, on the LAN or tunnelled to a gateway, and for each access point the networks it sends, the switch and the port it is on, and the clients of now. The switches and the Instant clusters read from Central are like those read over SSH;
  - **TP-Link JetStream** (T1500 to T3700 and the TL-SG, TL-SL and TL-SX models of the Omada line, with their own configuration), with the same views as the switches. A port is untagged in VLAN 1 until `no switchport general allowed vlan 1` takes it away: with another untagged VLAN beside it the app shows it as `general`, with both, because the traffic of VLAN 1 goes out of it too. A port with the voice VLAN tagged is an access port with its phone; the modes of the older firmware (`switchport mode access`, `trunk`) are read too. The access lists are shown with the masks of the ports turned into ports and ranges, and with the ports and the VLANs they are bound to. RIP, the IPv6 routes and `access-list action` are among the lines not read. TP-Link's guides do not show a whole configuration: it is to be checked against a real one;
  - **Ubiquiti EdgeSwitch** (ES-8 to ES-48, ES-12F and ES-16-XG, from `show running-config`), with the same views as the switches. The switch does not write the ports that have nothing of their own: when the model is known, the app adds them, untagged in VLAN 1 and with their values marked as defaults. A port is in the VLANs of `vlan participation include`, with a tag in those of `vlan tagging`, and it stays in VLAN 1 until `vlan participation exclude 1`: with another untagged VLAN beside it the app shows it as `general`. The `switchport mode` of the newer firmware is read too. `lag 1` is the interface `3/1` of the ports and of the shows, `network` is the address of the switch itself (`network parms`). With 802.1X on, every port asks for it unless it says `force-authorized`. The EdgeSwitch X (ES-10X) and XP have another system and are not read. The Ubiquiti guide does not show a whole configuration: it is to be checked against a real one;
  - **FortiGate**: interfaces and zones, VLANs, policies in their real order (single list or by interface pair) with IP search also through subnets, groups, VIPs and "all", objects with "where used", routing, IPsec VPN, SD-WAN;
  - **Cisco ASA**, with the same views as a FortiGate: interfaces with nameif and security level, the access lists applied with `access-group` as rules in the order the ASA evaluates them (inbound ones, then the global one, then outbound), each with its access list and its line, objects and groups (the addresses written in the rules are not listed as objects), a **NAT** tab with the twice NAT and object NAT rules in their real order (manual, automatic, after-auto), routing, IPsec VPN from crypto maps and VTIs;
  - **Check Point**: from the Gaia config (`show configuration`) interfaces, VLANs, bonds, aliases, static routes, BGP and OSPF; from the policy exported to JSON with ShowPolicyPackage or `mgmt_cli` (load all the files of the package together) the access rules in their layers, ordered and inline, numbered as in SmartConsole (6.1, 6.2) and with their sections, the **NAT** tab with the automatic rules of the objects and the manual ones in their real order, the objects, and the VPN communities as tunnels. Each rule applies only to the gateways of its "Install On". The policy files go by themselves with the gateway they name, and the summary of the gateway lists them; a file that does not find its gateway says so, and is matched by hand by writing the hostname of the gateway. The button of a rule opens the JSON file and selects exactly its text, also when the file is a single line;
  - **Sophos Firewall**: from the `Entities.xml` of the export (Backup & firmware → Import export), on its own or in the .tar the export gives, zones, ports, VLANs, LAGs, aliases and static routes, the network and user firewall rules in the order of Sophos with the rule groups as sections, the **NAT** tab with the name, the interfaces and the rules linked to a firewall rule, the objects and the site-to-site IPsec VPNs. WAF rules and SD-WAN routes stay among the sections not interpreted. The button of a rule selects exactly its element in the XML file;
  - **Juniper SRX**: from the configuration exported with `show configuration | display set` (one `set` line per command; the format with braces is recognised but not read, and the summary says so), interfaces with their units (`ge-0/0/2.20`), VLANs, `ae` LAGs, security zones, static routes, routing instances, BGP and OSPF; the policies of each pair of zones and then the global ones, in the order the SRX evaluates them, with those disabled by `deactivate`; the **NAT** tab with static, destination (also with the port of the pool) and source NAT, in the order of Junos; address books, applications (also the predefined `junos-*` ones in use) and IPsec VPNs by the name of the VPN and the `st0` interface it is bound to. The configuration opens in blocks: the lines that begin with the same words fold together;
  - **pfSense and OPNsense**: from the `config.xml` of the backup (Diagnostics › Backup & Restore), the ports by the name the system gives them (`igb1`, `igb1.20`, `lagg0`) and the interfaces by the name the rules use (LAN, OSPITI), VLANs, LAGGs, bridges, virtual IPs, interface groups, gateways and static routes; the rules in the order of pf, each on its interface: the automatic ones (anti-lockout, block of private networks and bogons), on OPNsense those of the Automation page, the floating ones with quick, those of the groups and those of the interface, then the floating ones without quick; the **NAT** tab with 1:1 NAT, port forwards and outbound NAT (automatic, hybrid, manual) with the automatic rules pfSense makes; aliases (hosts, networks, ports; those from URLs or GeoIP are dynamic), site-to-site IPsec VPNs (also those of OPNsense in swanctl) and VTIs. The button of a rule selects exactly its element in the XML file;
  - **Ubiquiti EdgeRouter**: from the config exported with `show configuration commands` or from the `config.boot` of the backup (with braces; the EdgeOS version is on its last line), the `eth` ports, the internal switch `switch0` with its ports, VLANs (`switch0.20`, `eth1.10`), bonds, PPPoE and VTIs; address, network and port groups; the **rulesets** of each interface as rules in order of number, with the default-action last, split into in, out and **local** (to the router), with the connection state (`state established`); the **NAT** tab with the port forwards of the wizard (and their automatic rules), destination and source NAT and masquerade; static routes (also in the tables of policy routes), BGP, OSPF, the policy routes of `modify` rulesets and site-to-site IPsec VPNs, bound to a VTI or to networks, with the automatic exclusions from NAT;
  - **UniFi gateways** (Cloud Gateway, Dream Machine, UXG): from the `.unf` backup of the Network application (Settings › System › Backups, the automatic ones too), or [from its API](devices.md#unifi-with-the-api), the ports of the gateway with the WAN, the networks with their VLAN, static routes (blackhole too), address and port groups; from version 9 the **zones** (Internal, External, Gateway, VPN, Hotspot, DMZ and custom ones) with the **policies between zones** in the order the gateway evaluates them and the predefined ones last; in earlier versions the **rules** of LAN_IN, GUEST_IN, WAN_IN and the other rulesets, with the automatic ones; the **port forwards** with their automatic rule, the outbound NAT on each WAN and site-to-site IPsec VPNs. Site Magic and WireGuard VPNs and what the Network application does not write in the backup are not interpreted, and the summary says so. The field names and the predefined policies are to be checked against real backups;
  - **UniFi switches and access points** of the same backup or reading: for each switch its ports with their profile (native and tagged VLANs), aggregates, PoE and disabled ports, and the uplink seen by the controller; for access points the model, the address, the uplink and the SSIDs with security, RADIUS server and VLAN. Each switch has its page under the gateway in the list on the left. With the API there is also the state: ports up and down with their speed, PoE delivered, MACs and LLDP neighbours of each port, connected switches and access points, Wi-Fi channels and clients;
  - **Cisco Meraki firewalls, switches and access points**, [from the Dashboard API](devices.md#meraki-with-the-api), a file for each network: the ports of the MX with the WANs, also of a pair with a shared address, the VLANs, the routes, the objects, the **port forwards** and the 1:1 and 1:many NATs, **AutoVPN** with the networks it announces and the VPNs with others; the **rules** of the firewall in a single order, group policies of the VLANs included, those of the SSIDs and the ACLs of the switches; for each switch, also in a stack, the ports with VLANs, voice, LAGs, PoE and authentication, and the VLAN interfaces of those that route, with OSPF and spare pairs; the SSIDs with security and VLAN. There is also the state: ports, PoE, MACs, LLDP and CDP neighbours, WANs, VPNs, channels and clients. A network without a firewall shows only switches and access points. Blocked applications and sites are shown, but do not decide a flow. The order between layer 7 rules, group policies and layer 3 rules is to be checked against real networks;
  - **TP-Link Omada gateways, switches and access points**, [from the API of the controller](devices.md#omada-with-the-api): the ports of the gateway with the WANs, the networks with their VLAN, the routes, the groups, the **port forwards** and the 1:1 NAT, the site-to-site VPNs; the **ACLs** of the three lists, of the access points, of the switches and of the gateway, with those the gateway adds by itself last; for each switch, also in a stack, the ports with profile, VLANs, LAGs and PoE, and the VLAN interfaces of those that route; the SSIDs with security and VLAN. There is also the state: ports, PoE, MACs, LLDP neighbours, WANs, channels and clients. A site without a gateway shows only switches and access points. The predefined rules of the gateway and the order of the three lists are to be checked against real networks;
  - **FortiSwitches managed by the FortiGate**: the list of switches with the MCLAG pair (the ICL and the trunks on both switches), and for each switch its page, under the FortiGate in the list on the left: summary, port panel and VLANs, with the colors of the FortiGate's VLANs and the lines of the FortiGate's config. If the config taken on the switch is loaded too, it joins the switch of the FortiGate: the FortiGate stays the main source, the switch adds version, management address and its own interfaces, and the ports set differently on the two sides are reported among the problems. The `quarantine` VLAN, that the FortiGate puts on every port, does not count among the VLANs of the port: an access port stays one, and the quarantine is written in its details;
  - **FortiAPs managed by the FortiGate**: SSIDs with security, RADIUS servers, VLAN and traffic, access points with model, profile and SSIDs, profiles with the radios.
- **Tries a flow** (source and destination IP, protocol, port and, if you know them, the interfaces) and tells which rule handles it, and why the ones before don't:
  - **FortiGate**, in the policy view: incoming interface from the route to the source, VIP that changes the destination (and the port), outgoing interface from policy routes, SD-WAN rules and routes (the real ones from the shows, if there are any), then the policies in their real order up to the one that decides, the zone with intrazone allow or the implicit policy;
  - **Cisco ASA**, in the policy view: the un-NAT of the destination, the access lists of the incoming interface and the global one, the security levels when the interface has no access list (with `same-security-traffic` for equal levels), the outbound access list and the NAT of the source (PAT on the interface, static NAT, identity NAT);
  - **Check Point**, in the policy view: the NAT of the destination, then the ordered layers one after the other (the flow passes only if all of them accept it), the inline layer opened by a rule with its cleanup rule, the VPN column checked against the communities of the tunnels, and the NAT of the source (hide behind the gateway or an address, static);
  - **Sophos Firewall**, in the policy view: first the DNAT (the first NAT rule that matches), then the firewall rules, which look at the original destination and at the zone the traffic leaves by after the DNAT, down to the implicit drop; then the NAT of the source (MASQ on the address of the interface, an address, no NAT), with one NAT rule per flow and the linked rules applying only to the traffic of their rule. The traffic of the IPsec VPNs is in the VPN zone;
  - **Juniper SRX**, in the policy view: first static and destination NAT (which can change the port too), then the routing, the policies of the pair of zones, the global ones and the default-policy (deny-all, or permit-all when it is written); the policies see the translated destination and port. Then static NAT on the way back or source NAT (on the interface, a pool, `off`);
  - **pfSense and OPNsense**, in the policy view: first 1:1 NAT and port forwards (which can change the port too), then the rules of the ingress interface in the order of pf, where the first rule with quick decides and, among the floating ones without quick, the last one that matches; what matches none is blocked. There are no rules on the way out: what comes in goes out. Then outbound NAT (on the address of the interface, an address, no NAT). The traffic of IPsec tunnels comes in from the IPsec interface;
  - **Ubiquiti EdgeRouter**, in the policy view: first the port forward and the destination NAT (which can change the port too), then the `in` rulesets of the ingress interface, in order of number down to the default-action, and the `out` ones of the egress interface; an interface without rulesets lets everything through. A flow to the router itself goes through the `local` ruleset. The rules see the **answers** too: a flow can be tried as an answer, and only rules with `state established` let it through. The automatic rules of the port forward apply only to the connections it translated;
  - **UniFi gateways**, in the policy view: first the port forward (which can change the port too), then the policies between the ingress and the egress zone down to the predefined ones, or in earlier versions the rules of the ingress ruleset down to its default action;
  - **Meraki networks**, in the policy view: the traffic must pass the rules of its SSID, the ACLs of the switches and the rules of the MX. From the Internet only what a port forward or a NAT lets in comes in, and towards another site of AutoVPN only the rules of the VPN decide;
  - **Omada networks**, in the policy view: the traffic must pass the rules of the access points, then those of the switches, then those of the gateway; what matches no rule passes. A rule that applies only to some ports, to a VLAN or to an SSID stays "to check";
  - **Cisco switch**, in the ACL view: the ACLs the flow meets inbound and outbound, after policy routing, entry by entry down to the implicit deny; the same flow can also be tried on a single ACL, like those of VTY, SNMP and management access;
  - what can't be known offline (FQDNs, users, Internet Services, schedules, dynamic routing without the table from the shows) never decides: the rule is "maybe" and the answer is "to check", with the reason.
- **Follows a flow across the sites**, from the map or from the customer's VPN view: from the gateway of the source (or from the device you choose) the flow goes from one device to the next along the links of the map, up to the one that has the destination, and then the answer comes back:
  - on every device, its own lookup (policies of the FortiGate, ACLs and policy routing of the switch), the way out, the link taken and the device on the other side, with the detail that opens the rules at their lines;
  - the answer: FortiGates let it back through the session of the way there, but only if it comes in where the way there went out (otherwise it is asymmetric); switches check their ACLs again, where `established` matches only answers, and EdgeRouters check their rulesets again, where only what a rule with `state established` accepts passes. The reverse path check of FortiOS, the NAT of the source, the VIPs and the NAT rules of the ASA, of Check Point, of Sophos and of Junos are followed too, and so are the crypto maps of the ASA, the communities of Check Point, the VPNs of Sophos, the VPNs of Junos bound to `st0`, the IPsec tunnels of pfSense and OPNsense and those of EdgeOS as tunnels;
  - with more than one possible way (SD-WAN members, equal routes, ADVPN shortcut or through the hub) all are shown, grouped by outcome: passes and comes back, passes but doesn't come back, blocked, leaves the customer, can't be followed to the end;
  - the lookup stops and says why when the flow goes to Internet or to a device outside the customer, when the next device is not known offline (dynamic routing without the routing table of the shows), or when the way goes round in circles;
  - the chosen way is lit on the map, devices and links, there and back;
  - a device with a **proposed version** from the migration can be tried in place of the current one, only in the lookup: you see before the swap whether the flows across the sites still pass. The steps on the proposal are marked "proposed", and a tunnel with the placeholder key `CHANGE-ME` makes the way to verify, because it does not come up until the real key is written. The map and the other checks stay on the current version.
- **Prepares the cleanup** of every FortiGate, every ASA, every Check Point gateway (layer by layer), every Sophos Firewall, every Juniper SRX, every pfSense and OPNsense, every EdgeRouter (ruleset by ruleset, with the local rules apart), every UniFi gateway, every Omada and Meraki network and every switch with ACLs, in the Cleanup tab: policies and ACL entries **shadowed** (fully covered by the rules before, even several together), **redundant** (made useless by a later rule with the same effect) or **partly covered** by a rule with a different action; **unused** or **duplicate objects**, empty groups or groups with members that don't exist, unused ACLs; disabled policies, without logging or too open. Each entry says why and what to do, opens the rule in its view and exports to Excel; shadowed rules are also marked in the policies and ACLs. Rules that use FQDNs, users, Internet Services or schedules are never declared able to cover another rule.
  - **Hit counters** ([#44](https://github.com/TehMaat/Network-Config-Viewer/issues/44)): with the counters of the shows the report also says which rules **see no traffic**. On a FortiGate a policy without hits, or whose last hit is more than 90 days old, is a policy without traffic; on a Cisco switch an entry of an applied ACL without matches. A shadowed rule that does see traffic is a warning: the config loaded is not the one in use, or the traffic takes a way the analysis does not follow. The report says how many days the counters cover: those of a FortiGate survive a reboot and run since the oldest first hit, those of Cisco start again at every reboot (the uptime of `show version`). With fewer than 90 days a rule without traffic is only a hint. An applied ACL with all its entries at zero is "to be checked": some switches do not count the ACLs handled in hardware. Without counters, the report shows the commands to paste in the CLI to read them; on a FortiGate there is one line for every 50 policies, VDOM by VDOM.
- **Converts a firewall to FortiGate**, in the Migration tab of every ASA, Check Point gateway, Sophos Firewall, Juniper SRX, pfSense, OPNsense, UniFi and Omada gateway and Meraki firewall, and redoes a FortiGate on a new FortiGate (refresh), one VDOM at a time:
  - you choose the FortiGate among the models of the NetBox devicetype-library (or write its ports), the FortiOS version (7.0 to 8.0) and the name; the app proposes where every interface goes (the WAN on the `wan` ports, management on `mgmt`, the others on the numbered ports, the VLANs on the port of their trunk) and every choice can be changed in the table of the interfaces, also to leave one out;
  - it translates physical interfaces, VLANs, aggregates and loopbacks with addresses, DHCP and PPPoE; zones (expanded into their interfaces when a rule names the interface); addresses, groups, services and service groups, with the built-in objects of the FortiGate when they are the same and the values written in the rules as named objects; rules in order, with the outgoing (or incoming) interface derived from the routes when the source does not say it; NAT as VIPs and IP pools (outbound NAT on the policy, split when it applies to only part of it), static NAT as a VIP and a pool, identity NAT as a policy without NAT; static and blackhole routes;
  - **IPsec VPNs** become route-based tunnels (phase1 and phase2, with the routes and the rules on the tunnel): the crypto maps of the ASA and the communities of Check Point get routes to the networks of the other end; the pre-shared key is never copied from the backup, the file has `CHANGE-ME`; weak algorithms are replaced and flagged;
  - **BGP** and **OSPF** (neighbors, groups, networks, areas, passive interfaces, redistribution, prefix lists), **policy routes** and **SD-WAN**: the gateway groups of pfSense and OPNsense become SD-WAN members and rules in the order of their tiers;
  - the rules for the firewall itself become **admin access** (`allowaccess`) or **local-in policies**; from the WAN only ping is opened, the rest is a choice;
  - with the **central NAT** option the source NAT goes in the `central-snat-map` instead of the policies;
  - of a **Meraki** network the rules of the MX, the NATs, the routes and the VPNs with others are converted; **AutoVPN** is not, because it works only between Meraki devices: an IPsec VPN has to be designed in its place. The rules of the SSIDs and of the switches stay in the list of what is not carried over;
  - of an **Omada** network the rules of the gateway are converted; those of the switches and of the access points stay in the list of what is not carried over, because the FortiGate does not see the traffic they filter;
  - from a FortiGate, VIPs, IP pools and the NAT of the policies are carried as they are; security profiles, HA, managed FortiSwitches and FortiAPs, the other VDOMs and the sections not written are in the list of what is not carried;
  - every element of the source is **translated**, **to review** (written, with a choice to check: users, schedules, partial NAT, outbound rules…) or **not supported** with the reason, never silently left out; VPNs are always to review, for the key and the other end;
  - the rules and objects that the cleanup says are useless can be left out in one click, or one by one;
  - the **verification** reads the generated config again as a FortiOS backup (every line understood, no name missing) and tries the same flows, taken from every rule, on the source firewall and on the FortiGate: same decision, destination and source NAT, or different for a reason already in the list; the flows of the VPNs are followed inside the tunnels;
  - the config can be copied, downloaded or saved in the client as a **proposed version** of the device, which never becomes the current one by itself; the choices are saved in the client (`migration.json`, in the export too); the report goes to Excel and to an HTML page;
  - for **FortiManager** the same config comes out as two CLI scripts: one for "Policy Package or ADOM Database" (objects, services, VIPs, pools, policies, central NAT) and one for "Device Database" (interfaces, zones, SD-WAN, VPN, routes, routing, local-in).
- **Converts a switch to a Catalyst 9200/9300 (IOS-XE), to an Aruba CX (AOS-CX), to a Meraki MS or to a FortiSwitch, on its own or managed by a FortiGate**, in the Migration tab of every switch, whatever its vendor, FortiSwitches included, and UniFi, Omada and Meraki switches, which are in the file of their gateway:
  - you choose the system, its version (IOS-XE 17.9 to 17.15, AOS-CX 10.10 to 10.16, FortiSwitchOS 7.6, FortiOS 7.4 and 7.6 for the FortiGate that manages it), the name and the **members of the stack**, each with its model from the NetBox devicetype-library and, for a Catalyst or an MS390, its network module;
  - **several switches go on the same new one**: you add them from the client, and their ports go after those of the first. The cables between them, known from the map, are not carried, because they are not needed any more. VLANs, access lists and routes that are the same are merged; a second address on the same VLAN is reported and not carried;
  - the app **proposes where every port goes**: the same number, uplinks on uplinks, the unused ones last. A port is moved by **dragging it on the fronts**, by clicking it and then its new place, or from the table; if the new place is taken, the two ports are swapped. A port can also be left out;
  - in the **Cabling** section, also from the *Plan the replacement* button of a switch in its rack, the new switch **takes the place of the old one in the rack** and the cables of the sockets surveyed on the patch panels are drawn, today and after the migration. The ports can keep their number, follow the **column of the socket** so that the cables are straight, or be grouped **by VLAN**; the configuration follows the socket in every case. You see the crossings before and after and how many cables of each length are needed. The rack and the unit of every new switch can be changed, and a socket is moved by dragging it onto another port or from its panel, which shows the configuration of the new port. The lengths are **estimates** from the units and the columns, without the way through the cable managers; a cable to another rack has none. The one "after" is a preview: the racks of the client change only when you say so, when the work is done;
  - the **Patch list** section is the list for who moves the cables on site: one row for every cable, rack by rack, with the socket and its label, the port of today, the new one, the estimated length, the VLAN and the description. It also has the **direct cables**, without a socket (firewalls, servers, access points), with the neighbour seen by the `show` output, and the **cables to take away**, like those between two old switches. It comes as a **PDF** to print, with a box for every row, in **Excel**, and as a **page for the phone**: a single HTML file to send to who is on site, where every cable is ticked. The ticks stay in the browser of that phone and are still there if the page is closed; the file has to be opened in the browser, because the preview of some apps (Files on iPhone, for example) does not save them, and then the page says so;
  - the **After the change** section checks the work. Load in the client the `show` output of the old switches **before they are turned off**, and that of the new one when the work is done: state of the ports, MAC table and LLDP or CDP neighbours. The app recognises the file of the new switch by its name, even when it is the same as the old one if the names of the ports differ; otherwise you choose it. For every cable it says whether it **arrived** on the planned port, is **on another port** and which one, is **connected, to check** when the port is up but nobody known is on it, was **not seen** when it was up and now is down, or was **down before too**, with the proof: the neighbour or the MAC address. A MAC address is a hint: a computer moved to another office shows on another port even if the cable is right. It also lists the ports that are up and that the plan leaves free, and goes to Excel;
  - when the work is done **Update the racks of the client** puts the new switch in the racks in the place of the old ones, with the sockets on the new ports. From then on the ports and the places of the plan are fixed, and there is no way back from there; load the configuration of the new switch too, and the rack shows its ports;
  - it translates VLANs, access and trunk ports, voice VLAN, native VLAN, LAGs, PoE, STP edge and BPDU guard, 802.1X and MAC authentication, port security, speed, MTU, VLAN interfaces, DHCP relay, HSRP, VRRP and active gateway, loopbacks, the management port, VRFs, static routes, OSPF, access lists and address groups;
  - a **vPC or VSX pair** can become a VSX pair, one switch at a time on an Aruba CX that supports it, with the role and the addresses taken from the other half; or the two go **on a single stack**, where the aggregates are whole again and the virtual gateway becomes the address of the stack;
  - every element is **translated**, **to review**, **not supported** or **left out**, always with the reason. Users, passwords, RADIUS keys, SNMP, NTP, QoS, global spanning tree, BGP and route-maps are not written: they are in the list, to redo by hand;
  - the **verification** reads the generated config again as a backup and compares every port with the original one, field by field; what differs for a reason already in the list is marked as explained;
  - the config can be copied, downloaded or saved in the client as a **proposed version**, the choices stay in the client, and the report goes to Excel and to an HTML page, as for the firewalls. The config has been checked only by reading it again with the app, not on real switches: try it on the new one before the change;
  - to a **Meraki** there is no config, but the **calls of the Dashboard API**, in order, and a Python script that runs them: see [To a Meraki](#to-a-meraki);
  - to a **FortiSwitch** the config is that of a switch **on its own**. It is never in a stack. Access lists, OSPF and ports with an address are to redo by hand. The models of the 100 series route with their processor only and have no VRRP; VRFs and VRRP need the Advanced Features licence: the app says so. HTTPS and SSH are open only on the interface the switch was managed from;
  - to a **FortiSwitch managed by a FortiGate** there are the **commands for the FortiGate**: ports and VLANs and, if you want, the gateways too, with proposed policies that are off. See [To a FortiSwitch managed by a FortiGate](#to-a-fortiswitch-managed-by-a-fortigate).
- **Reads the CLI templates of FortiManager**: an exported template is recognised by its `$(name)` variables, read as a partial FortiOS config, and the lines with variables are marked in the summary.
- **Reads a FortiManager** ([with the API](devices.md#fortigate-and-fortimanager-with-the-api)), one ADOM at a time:
  - the *FortiManager* tab shows the managed devices, with their connection and whether their configuration is in sync, the policy packages and where they are installed, the CLI templates with their commands, the system and SD-WAN ones, the normalized interfaces and the values that change per device;
  - each package is chosen at the top, like a VDOM: policies, central NAT and objects are in their usual tabs, and the cleanup reports an unused object only when no package uses it;
  - when an object has another value on some devices, policies and cleanup use the common one, and the summary says so;
  - it is not a firewall: it is not on the map and has no flow lookup, because it does not know the routes. For that use the configs of the FortiGates, which arrive with the same reading;
  - VIP groups, security profiles and global policy blocks are not read yet: they stay in the original text or are not asked for.

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/fortimanager-dark.png">
    <img src="../img/screenshot/en/fortimanager-light.png" width="720" alt="The FortiManager tab: three managed devices, one out of sync, two policy packages and the commands of the CLI template SYSLOG">
  </picture>
- **Compares two versions** of the same device, in the Compare tab: by meaning, with the elements added, removed and changed field by field (policies also moved in the order, objects, ports, VLANs, routes, tunnels, ACLs entry by entry…), the lines of the two versions and Excel export; and by text, with the two configs side by side and buttons to move from one difference to the next. The rules of Check Point are paired by UID, also when their number changes; those of Sophos and Junos by name, those of pfSense and OPNsense by their identifier (tracker or uuid), those of EdgeOS by ruleset and number, also between `config.boot` and `show configuration commands`.
- **Reads the outputs of show commands** of Cisco IOS and IOS-XE, Cisco Nexus, Aruba CX, ArubaOS-Switch, HPE Comware, Aruba Instant, TP-Link JetStream, Ubiquiti EdgeSwitch, Cisco Small Business, Cisco ASA, Juniper SRX, pfSense, OPNsense, Ubiquiti EdgeRouter, UniFi gateways, FortiGate and FortiSwitch, from single files or session logs, and matches them to their device by itself: by hostname, serial number or file name, with manual correction. The views show the real state next to the config, and every piece of data leads to its line in the show:
  - **switch**: port state, CDP and LLDP neighbors, PoE, names of the VLANs kept by VTP and the **MACs of the devices connected** to every configured port (with the IP, if the switch has the ARP table), with a mark on configured ports without MACs: maybe they're not used;
  - **FortiGate**: state of the interfaces and IPsec tunnels (dial-up too), real routing table, BGP sessions, SD-WAN health checks and the member used by each rule; the **hit counters** of the policies (`diagnose firewall iprope show 100004` followed by the IDs of the policies), in a Hits column of the policies and in the detail of each policy: hits, first and last hit, traffic and the hits of the last 8 days. A date written before the clock of the FortiGate was set (year 2000) is unknown;
  - **Cisco IOS and IOS-XE**: the matches of every ACL entry (`show ip access-lists`), in a Matches column of the entries; the ACLs IOS-XE makes by itself (`implicit_deny`, `preauth_v4`…) are left out;
  - **Cisco Nexus**: `show version`, `show inventory` (the exact model), `show vpc`, `show interface status`, `show port-channel summary`, `show mac address-table`, `show ip arp vrf all`, `show cdp neighbors detail` and `show lldp neighbors detail`, for the state of the ports and of the vPC pair and the MACs on the ports. The formats are to be checked against a real output;
  - **Aruba CX**: `show version`, `show system` (the exact model), `show vsf`, `show vsx brief` and `show vsx status`, `show interface brief`, `show lacp interfaces`, `show vlan`, `show mac-address-table`, `show arp` (also `all-vrfs`), `show lldp neighbor-info` (also `detail`) and `show power-over-ethernet brief`, for the state of the ports, of the stack and of the VSX pair, PoE and the MACs on the ports. The formats are to be checked against a real output;
  - **ArubaOS-Switch**: `show version`, `show system`, `show stacking`, `show vsf`, `show interfaces brief`, `show interfaces status`, `show trunks`, `show lacp`, `show vlans`, `show mac-address`, `show arp`, `show ip route`, `show lldp info remote-device` (also `detail`), `show cdp neighbors detail` and `show power-over-ethernet brief`, for the state of the ports, of the LAGs and of the stack, PoE, the MACs on the ports and the neighbours. The formats of `show stacking`, `show vsf`, `show lacp` and `show power-over-ethernet brief` are to be checked against a real output;
  - **HPE Comware**: `display version`, `display device manuinfo`, `display irf`, `display interface brief`, `display link-aggregation verbose`, `display vlan brief`, `display vlan all`, `display mac-address`, `display arp`, `display lldp neighbor-information` (`list` and `verbose`), `display poe interface`, `display ip routing-table` and `display bgp peer`, for the state of the ports, of the LAGs and of the stack, the model of every member, PoE, the MACs on the ports, the neighbours and the routes. The formats of `display irf`, `display device manuinfo` and `display poe interface` are to be checked against a real output;
  - **Aruba Instant**: `show version`, `show aps`, `show clients`, `show port status`, `show arp` and `show ip route`, taken on any access point of the cluster: they go with the cluster by the name of the access point in the prompt. They give the access points that are up, with model, serial number, zone, channels and clients, and the list of the Wi-Fi clients. The formats come from the official command guide and are to be checked against a real output, above all the columns of 8.x;
  - **TP-Link JetStream**: `show system-info`, `show interface status`, `show vlan`, `show mac address-table`, `show arp`, `show lldp neighbor-information interface`, `show etherchannel summary`, `show ip route` and `show power inline information interface`. The formats come from the official guides and are to be checked against a real output;
  - **Ubiquiti EdgeSwitch**, with the prompt `(name) #`: `show version`, `show sysinfo`, `show interfaces status all`, `show interfaces description`, `show vlan`, `show mac-addr-table`, `show arp`, `show arp switch`, `show lldp remote-device all` and `detail`, `show port-channel 3/1`, `show ip route` and `show poe status all`. The interfaces of the VLANs keep the number the switch gives them, like `4/1`. The formats come from the official guide and are to be checked against a real output;
  - **Cisco ASA**: `show version`, `show interface ip brief`, `show route` and `show crypto ipsec sa`, for the state of the interfaces, the real routing table and the tunnels;
  - **Juniper SRX**, with the prompt `user@host>`: `show version`, `show chassis hardware`, `show interfaces terse`, `show route` (the `inet.0` table), `show security ipsec security-associations detail` (`detail` gives the name of the VPN of each tunnel), `show bgp summary`, `show lldp neighbors` and `show arp no-resolve`. A `show configuration` in a session is the config of the SRX, not a show;
  - **pfSense and OPNsense**, from the shell (option 8 of the console, or SSH) with the prompt `[2.7.2-RELEASE][admin@host]/root:` of pfSense or `root@host:~ #` of OPNsense: `cat /etc/version` or `opnsense-version`, `ifconfig`, `netstat -rn`, `swanctl --list-sas` (the tunnel is also recognised by the name strongSwan gives it: `con1` on pfSense, the uuid of the connection on OPNsense) and `arp -an`. The formats are to be checked against real output;
  - **Ubiquiti EdgeRouter**, with the prompt `user@host:~$`: `show version` (version, model and serial number), `show interfaces`, `show ip route`, `show vpn ipsec sa` (the tunnel is recognised by the name EdgeOS gives it, like `peer-203.0.113.2-tunnel-vti`) and `show arp`. The formats are to be checked against a real output;
  - **UniFi gateways**, with SSH: the state file of `ubios-udapi-server` (`cat /data/udapi-config/ubios-udapi-server/ubios-udapi-server.state`), that is the configuration the gateway actually runs, saved to a file. Alone it gives the ports, addresses and routes of the gateway; loaded with the backup it joins its gateway by hostname, and the networks and routes the two do not have alike become problems of the gateway (the push of the configuration failed, or a change was made by hand on the gateway). The field names are to be checked against a real file;
  - **FortiSwitch**: from the switch itself, port state, MAC table, LLDP neighbors and PoE (`diagnose switch physical-ports summary`, `diagnose switch mac-address list`, `get switch lldp neighbors-summary` or `neighbors-detail`, `get switch poe inline-status`);
  - **managed FortiSwitches**: from the FortiGate's show, the state of each switch, the MACs on its ports, LLDP neighbors and PoE of each switch (`execute switch-controller get-conn-status`, `diagnose switch-controller switch-info mac-table`, `lldp` and `poe`), with the same mark on configured ports without MACs; the shows taken on a managed switch go with it, by hostname or serial number. The formats of the FortiSwitch commands still have to be checked against a real output.
- **Puts a customer's devices together in the infrastructure map**, which opens from the list on the left, above the devices grouped by site:
  - sites come from the SNMP location, from the code in the hostname (FGT-BR1, SW-BR1-ACC) or from the cables;
  - the links: cables and LAGs from LLDP and CDP neighbors or from port descriptions, shared subnets, Internet exits, IPsec tunnels (also towards dial-up hubs), BGP sessions (also in the hub's `neighbor-range`), OSPF adjacencies and ADVPN shortcuts seen in the shows; each says whether it's **verified** by a show or **inferred** from the config;
  - managed FortiSwitches, linked to their FortiGate by FortiLink, the two switches of an MCLAG pair joined by the ICL, the two Nexus of a vPC pair joined by the peer-link, the two Aruba CX of a VSX pair joined by the ISL, and the FortiAPs as a group under the FortiGate; UniFi and Omada switches and access points, linked by the uplink the controller sees, even without LLDP; Meraki ones, linked by the neighbours each device sees; the Meraki networks joined by AutoVPN, with the state of the tunnel; the AOS 10 access points of a site of Aruba Central, with a cable for each one to the switch port that Central sees; the access points of an Aruba Instant cluster, as a group under their virtual controller, with a cable for each one from the port of its switch, by LLDP or by the description of the port;
  - layers that turn on and off; a click on a link shows the two sides side by side, parameter by parameter, with buttons that open the config or the show at the line, and a click on a device opens its views;
  - with the shows, the real state of both sides: ports, tunnels, BGP sessions, SD-WAN health checks;
  - under the map, the list of links with filter and Excel export; in each device's views, the other end of ports, tunnels and BGP sessions leads to the other device;
  - the **Sites** button chooses which sites to see: a hidden site disappears with its links (a notice under the map says how many are left out), a closed site becomes a single box with the number of devices and problems, and the links towards the other sites start from it. A site is also closed from its box on the map and opened again with a double click; the choice is saved for each customer. When a link, a problem or a path goes through a hidden or closed site, the site opens by itself.
- **Checks a customer's devices against each other** and reports what doesn't add up, with the severity (error, warning, information), the reason, how to fix it and the lines of both sides:
  - IPsec tunnels (IKE version, authentication, proposals and DH groups, selectors, PFS, ADVPN roles), BGP sessions (AS, neighbor, session down), trunks (mode, native and allowed VLANs), LAGs, vPC pairs (domain, keepalive, peer-link, a vPC on one switch only, mode, VLANs and virtual gateways that differ between the two, state of `show vpc`) and VSX pairs (the same checks, with the system MAC, the role and the MAC of the active gateway), MTU, the VLANs of the Wi-Fi networks of an Aruba Instant cluster missing on the switch port of an access point, OSPF, duplicate IPs and overlapping subnets between sites, announced routes missing from the routing table, descriptions conflicting with LLDP and CDP, ports with LLDP and CDP off, ADVPN, ports of a managed FortiSwitch set differently by the FortiGate and in the switch's own config (VLANs, port on or off), networks and static routes of a UniFi gateway that its backup and its state file do not have alike;
  - a value that comes from a default not confirmed yet never gives an error, only a "to check" warning;
  - problems are marked on the map, on devices and links, listed under the map (with Excel export), in the detail of each link with the values that don't match colored, and in each device's summary.
- **Shows the customer's VPN**: all the tunnels with both ends, the type, the state and the result of the comparison ("9 consistent parameters", "2 do not agree", "one side only"); for ADVPN roles, checks and, for each pair of branches, whether the shortcut is active, possible or not, and why.
- **Finds the gateway of a VLAN** even on another device, following the trunks: in the VLAN view of an access switch appears the FortiGate or the core switch acting as gateway, with the path.
- **Can be corrected by hand**, and the changes stay in the customer, in `map.json`, without ever touching the configs:
  - devices and nodes move by dragging them; sites are renamed and merged, and a device moves to another site;
  - you add nodes without a config (a provider's router, a NAS) and port-to-port links: cables, LAGs, private WANs;
  - inferred links are confirmed, discarded (and restored) or corrected;
  - a manual link to a device that isn't there any more stays, and is reported;
  - without an open customer the changes stay in the tab, and go into the customer with the files.
- **Has a page for every site**, which opens from the name of the site in the list on the left, from its box on the map or from the Sites button. It has four tabs:
  - **Map**: the site on its own, with the same positions as on the customer's map; the other sites it talks to are closed boxes, and from there their page opens;
  - **Racks**: the racks of the site;
  - **Hardware**: the list of what is in the site (devices, nodes added by hand, generic rack items) with type, model, system, rack and problems. Devices are ticked and moved together to another site, and a node without a config is added already in the site. Devices without a site are at the top, to assign one by one or all together. A moved device that is still in a rack of its old site is reported, both here and in the racks, with the buttons to take it out of the rack or bring it back to its site;
  - **Problems**: only those of the site, which open the map on the spot.
- **Exports the map** to draw.io, to retouch, and as a PNG or SVG image, with the layers turned on.
- **Composes the customer's racks**, in the Racks view under the map in the list on the left: every site has one rack or more, and the changes stay in the customer, in `rack.json`, without ever touching the configs:
  - in its units go the devices of the customer, also the FortiSwitches managed by the FortiGate and every member of a stack, and generic items: patch panels with 24 or 48 sockets, cable managers, shelves, UPS, PDU, blank panels. An item goes only where there is room: never out of the rack nor on top of another one;
  - the fronts are drawn from the ports of the configuration, with the colors of the VLANs as on the port panel, striped trunks, ports off and PoE; a click on a port opens the device on that port;
  - when the model is in the [NetBox devicetype-library](https://github.com/netbox-community/devicetype-library) (FortiGate, FortiWiFi, FortiSwitch, Catalyst 2960X, 3850, 9200 and 9300, Small Business 250, 350, 550X, 1200 and 1300, ASA 5500 and 5500-X, Firepower 1000 to 4200, Nexus, Aruba CX, Aruba 2530 to 3810M and ProCurve, HPE FlexNetwork and FlexFabric), the front has every port of the model, also those the configuration does not use (empty, with a dashed border), the SFP and QSFP cages, the management port and the console apart; the side panel says which model of the library was used. The ports of the configuration that the model does not have are reported, because it usually means a wrong model; those of the network modules (for example the uplinks of a Catalyst 9300) are not. The library does not say where each port is: the layout is the usual one, odd on top and even below. The data of the library is in the app: nothing is downloaded;
  - you add an item by clicking a free unit, or from the list of the devices of the site not yet in a rack; the units of the models of the library and of the typical models are known, the others you enter by hand;
  - items move by dragging them or with the arrow keys; label, notes, height and member of the stack change in the side panel;
  - a device that is no longer among the configs keeps its place, and is reported;
  - every **socket of a patch panel** is linked to a port of a switch, or marked free, and has a name and a note; a click on a socket opens it. The app proposes the port, from the descriptions of the ports (the name of the socket, the panel and its number, the same number at the end) or from the order with the nearest switch in the rack: they are only guesses, never taken without a confirmation, one by one or all together, and any port of the customer can be chosen by hand. For the port linked or proposed you see what the shows see: VLAN, state, MAC addresses with their IP, LLDP/CDP neighbours and PoE. The sockets are named in sequence (PDL-201, PDL-202…); two sockets on the same port, or a port that is not there, are reported;
  - the **survey can also be done in front of the rack**, on a phone, with *Survey on site* in the Racks view or *Socket survey* in the sidebar, below the racks. The page shows one patch panel and one socket at a time, with large buttons: confirm the proposed port, choose another one or mark the socket free, and it moves by itself to the next one to survey. The sockets are the same as in the Racks view:
    - **on the [server for a team](server.md)** *Survey on site* shows a QR code: scan it with the phone and log in with your user. **On a PC** the app answers only the PC itself, so the page opens there: fine with a laptop in front of the rack;
    - whoever can change the customer can also **find the ports by unplugging cables**: choose the switches to follow, unplug a cable and the port that goes down appears on the page after a few seconds. How it works and with which devices is in [Reading from devices](devices.md#finding-the-ports-by-unplugging-cables);
  - the **sockets already documented are imported** from a file, with *Import › Sockets from a file* (*Import sockets*, without an open customer). The file fills the patch panels that are in the racks, it does not create them, and it does not leave the PC:
    - **Excel or CSV**: the Excel template to download has a row for every socket of the racks, with what is already known. The sheet of an installer works too: the columns site, rack, patch panel, socket, name, device, port, free and note are found by their name, in English or in Italian, in any order and also under a title. Only patch panel and socket are needed. The short names of the ports are fine (`Gi1/0/5`), and an empty cell clears nothing;
    - **NetBox**: the CSV of *Export → All Data* of the front ports, the rear ports and the cables, one file or all of them together, with the headers in English or in Italian. The patch panel is the device with the same name as its label in the rack, and the socket is the number in the name of the port. The port of the switch is at the other end of the cable of the front port, the name of the socket is the label of the front port or of its rear port. A socket without a cable is not marked free. The formats come from the code of NetBox (3.4, 3.7, 4.2 and the current one) and are to be checked against a real export;
    - **before confirming** you see the new sockets, those that change, with what they had, and the rows that do not add up, with the line and the reason: a rack, a patch panel, a socket, a device or a port that is not there, the same socket or the same port twice, a port Excel turned into a date. When only the port does not add up, the name and the note are imported all the same. With a switch the sockets already filled in stay as they are;
  - **racks and sockets are read from NetBox** with its API, with *Import › Racks and sockets from NetBox*: the app creates the racks and the patch panels that are missing, puts everything in its unit and links the sockets. Before confirming you see what changes, and what is only in the app stays. How to do it is in [Reading from NetBox](netbox.md);
  - every rack exports as a PNG or SVG image;
  - without an open customer the racks stay in the tab, and go into the customer with the files.
- **Exports to Excel**, with the file created in the browser:
  - every device, with a sheet for each view: ports, VLANs, ACLs, routing and MACs of the switches; interfaces and VLANs of the FortiGate, and policies, objects, routing, VPN and SD-WAN of each VDOM. With the shows there's also the real state;
  - every table, as it is filtered and sorted, with the button next to the filter.
- **Makes the report of the customer**, from the menu of the customer: a single HTML page to hand over, or to print as a PDF from the browser (A4 landscape), which can be read without the app:
  - you choose the sites and the sections: map of the whole network and of every site, hardware, links and VPN, racks and sockets, views of every device, rules. The state read from the devices and the problems are added only if you ask for them;
  - the tables are those of the Excel file of every device; passwords, keys and communities are not in it. It still describes the network of the customer: treat it like its configs;
  - with many devices and all the rules it is long: for the example customer, with 19 sites, it is almost 200 pages.
- **Shows the default values**: what the config doesn't write but the device uses is in italics, and defaults still to be confirmed on real devices are marked "to check".
- **Shows the original config** with highlighting, foldable blocks, line numbers, search and a navigable structure: `config` blocks, VDOMs, interfaces, banners… For the devices that are read, names lead to their definition, lines not interpreted are highlighted and from every element of the views you jump to its lines.
- **Covers the secrets on the screen**, for when you share it: passwords, keys and SNMP communities, also when encrypted, are dots in the config and in the comparison of the text. A click uncovers one, *Show secrets* uncovers them all until you reload the page. Only what you see changes: copying from the config, or downloading it, always gives the original. A format the app does not know can slip through: have a look before you share the screen.
- **Never changes the configs**: the text is copied or downloaded identical to the file, byte by byte, even with Windows line endings.
- **Reads the config inside a session log**: when an SSH session holds the whole config (`show running-config`, `display current-configuration` on Comware, `show configuration` on Junos and EdgeOS, `show` on FortiOS) and other commands, the file is the config of the device, read on its lines only, and the other commands are its shows. The detection panel says on which lines the config is; with more than one config in the same log, the last one counts. A part of the config (`show running-config interface 1/1/1`) stays among the shows. The `host#` prompt alone does not tell the vendor: the content does, for example `!Version AOS-CX` or the `AOS-CX` header of `show version`.
- **Reads the devices over SSH or with their API**: the devices of the customer (Cisco, Fortinet, HPE Aruba, Juniper, Check Point, pfSense, OPNsense, Ubiquiti and TP-Link) are read from the app, one or all together, only reading; the log arrives in the customer as a new version. See [Reading from devices](devices.md).
- **Also reads configs copied from a terminal**: if an SSH session cut the long lines of a FortiGate at the width of the window, the app recognises the cut and reads each line together with its continuation. The text stays the one of the file; the config view points out the first place it put back together.
- **Reports the files that can't be read**: binaries, empty files, damaged or password-protected archives, encrypted FortiGate backups.
- Interface in **Italian and English**, as you choose.
- **Light, dark or system** theme, as you choose. The choice stays saved in the browser.

## To a Meraki

A Meraki switch has no configuration file: everything is in the Dashboard. When you choose *Meraki MS* as the new switch, the *Configuration* section shows the **calls of the Dashboard API**, in the order they are needed: names, stack, ports, aggregates, interfaces, routes, access list, management address. **The app does not run them**: *Download the script* gives a Python 3 file, with nothing else to install, that you run on your computer.

1. In the Dashboard put the new switch in its network. If ports have 802.1X, make the **access policies** too, with their RADIUS servers: the script needs their numbers, and does not start without them, so that a protected port is not left open.
2. Run the script without options: it only **shows** the calls, and talks to nobody.
3. Run it with `--apply`. The API key needs permission to write; it is typed when the script asks for it, or read from `MERAKI_DASHBOARD_API_KEY`. It is never in the script, in what it prints or in the files it saves.

```bash
python3 SW-EXAMPLE.py --apply --network L_1234 --serial Q2XX-XXXX-XXXX
```

| Option | What it is for |
|---|---|
| `--serial` | The serial number of the switch; in a stack once for each member, in order |
| `--set NAME=VALUE` | The other names in braces, for example `--set policyDot1x=1` or `--set dns=192.0.2.53` |
| `--region` | `canada`, `china`, `india` or `us-gov`; without it, the worldwide Dashboard |
| `--replace` | Replaces the access list and the OSPF settings that the network already has. Without it the script stops, because they hold for all the switches of the network |
| `--start N` | Goes on from a call, after an error |
| `--yes` | Does not ask before writing |

Before it writes, the script checks that models and ports are the right ones, and saves how things were in a `before-….json` file. It stops at the first error and says how to go on.

## To a FortiSwitch managed by a FortiGate

A FortiSwitch connected with FortiLink takes everything from the FortiGate. When you choose *FortiSwitch managed by FortiGate* as the new system, the *Commands* section shows **the commands to paste on the FortiGate**, not on the switch. **The app does not run them** and does not connect to the FortiGate.

There are three choices:

| Choice | What it changes |
|---|---|
| **FortiGate that manages it** | A FortiGate of the customer, with its config loaded. The app uses its FortiLink interface, and the VLANs, the objects and the names it already has, and warns when something clashes. Without one, the usual names are used |
| **Serial number** | Optional. Without it the commands have `CHANGE-ME-SERIAL`, to replace before you paste |
| **Move the gateways to the FortiGate** | Off by default: only **ports and VLANs** are carried, and the gateway stays on the old switch. When it is on, the addresses of the VLANs, the DHCP relay and the static routes move to the FortiGate too |

With the gateways on the FortiGate, the traffic between the VLANs passes only if a policy allows it. The app **proposes the policies from the access lists** of the switch, one for every line and in the same order, **all off**: nothing opens by itself. The lines that were only for the replies do not become policies, because the FortiGate lets those through by itself. For the VLANs without an inbound access list the app proposes nothing and says so: on the old switch they went everywhere.

1. Make a **backup of the FortiGate**.
2. Read the warnings and the *Elements* list, then fill in the `CHANGE-ME` placeholders: the serial number and, with 802.1X, the user group with the RADIUS servers.
3. Paste the commands in the CLI, or upload them as a script. With several VDOMs, first enter the one written at the top.
4. If the switch has been used before, reset it to its factory defaults. Then connect it to the FortiLink port.
5. If you move the gateways, turn them off on the old switch at the same time: two devices with the same address do not work.
6. Check the policies and turn them on yourself. The FortiGate puts them at the end of its list: make sure there is no wider one before them.

Good to know:

- the port of the cable to the FortiGate, known from the map, is not written: FortiLink sets it up by itself;
- the default route is not carried, because the FortiGate has its own. OSPF, BGP and policy routing are to redo by hand, and an address the FortiGate already has is not changed;
- access lists on the ports, the MTU and the 802.1X roles have no simple equal: they are in the list, to redo;
- where a port has a list of tagged VLANs, the list replaces the default one, which has the `quarantine` VLAN: add it if you use the quarantine;
- the **verification** reads the commands again as part of the config of a FortiGate and compares ports, VLANs, addresses, routes and policies. The commands have not been tried on real devices: try them first on a test FortiGate, or out of hours.

What a Meraki does not have is in the *Elements* section with the reason: names of the VLANs, VRFs, loopbacks, ports with an address, distances of the routes, routes that discard, outgoing ACLs and ACLs on a port, fixed speeds. Some things work in another way:

- **ACLs**: there is one for the whole network, for the traffic that comes in, and it is **stateless**. The incoming lists of the VLANs become its rows, each with its VLAN; check the replies and DHCP before you load it. MS390 and Catalyst managed by Meraki do not look at the VLAN of a row;
- **addresses**: a switch that routes gets its VLAN interfaces, starting from the one of the default gateway; one that is only managed gets its management address, in the last call. That call is skipped without `--set dns=…`, and then the address there stays;
- **aggregates**: LACP only, from 2 to 8 ports. If the old one was static, change the other side too;
- **small models**: the documentation does not say whether MS120, MS125 and MS130 route. The app warns you, check before you choose one.

For the check **after the change** load the reading of the Meraki network ([with the API](devices.md#meraki-with-the-api)): the new switch is among the files to choose.

The calls have been checked by applying them to an empty network and reading it again with the app, and the script against a pretend server, not on a real Dashboard: try them on a test network first.

## Screenshots

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/flow-lookup-dark.png">
    <img src="../img/screenshot/en/flow-lookup-light.png" width="720" alt="A flow tried on the policies of the headquarters FortiGate: mail from the Internet goes through the VIP to the internal server, and for every policy before the one that decides there is the reason it doesn't match">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/asa-nat-dark.png">
    <img src="../img/screenshot/en/asa-nat-light.png" width="720" alt="The NAT rules of the ASA of branch 4 in their real order: the identity twice NAT towards the headquarters, the static NAT of the web server of the DMZ and the PAT on the outside interface">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/checkpoint-dark.png">
    <img src="../img/screenshot/en/checkpoint-light.png" width="720" alt="The rules of the Check Point gateway of branch 5 in their layers: rule 6 opens the inline layer Ospiti, with rules 6.1 and 6.2, and the detail of the rule">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/sophos-dark.png">
    <img src="../img/screenshot/en/sophos-light.png" width="720" alt="The NAT rules of the Sophos of branch 6: the NAT of the guests linked to their firewall rule, the no-NAT to the head office, the DNAT of the web server and the MASQ on Port2">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/juniper-dark.png">
    <img src="../img/screenshot/en/juniper-light.png" width="720" alt="A flow from the Internet to the web server of the SRX of branch 7: destination NAT takes the address to 10.27.30.10 and the port from 443 to 8443, then the policy Web-da-Internet of the pair of zones untrust and dmz decides">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/pfsense-dark.png">
    <img src="../img/screenshot/en/pfsense-light.png" width="720" alt="A flow from the guests of branch 8 to the mail of the Internet on the pfSense: the automatic rules do not match, the floating rule Niente posta diretta da ospiti e DMZ decides">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/edgeos-dark.png">
    <img src="../img/screenshot/en/edgeos-light.png" width="720" alt="A flow from the guests of branch 10 to the SSH of the EdgeRouter: the DNS and DHCP rules of the local ruleset GUEST_LOCAL do not match, its default-action decides">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/unifi-dark.png">
    <img src="../img/screenshot/en/unifi-light.png" width="720" alt="A flow from the offices of branch 11 to the web server on the UniFi gateway: the policy between the Internal and Server zones decides, before the predefined ones">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/omada-dark.png">
    <img src="../img/screenshot/en/omada-light.png" width="720" alt="An SSH flow from the offices of branch 13 to a server on an Omada network: a rule of the switches blocks it, before it gets to the gateway">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/meraki-dark.png">
    <img src="../img/screenshot/en/meraki-light.png" width="720" alt="A flow from the offices of branch 14 to the file shares of branch 15, two Meraki networks joined by AutoVPN: a rule of the VPN blocks it">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/nexus-dark.png">
    <img src="../img/screenshot/en/nexus-light.png" width="720" alt="The vPC pair of two Nexus in the datacenter: domain, peer-link and keepalive with their state, the vPCs with the ports of the two switches side by side and the problems found between the two">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/vsx-dark.png">
    <img src="../img/screenshot/en/vsx-light.png" width="720" alt="The VSX pair of two Aruba CX in the plant: system MAC, ISL and keepalive with their state, the multi-chassis LAGs with the ports of the two switches side by side and the problems found between the two">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/arubaos-dark.png">
    <img src="../img/screenshot/en/arubaos-light.png" width="720" alt="The ports of a stack of two Aruba 2930F in branch 4: the fronts of the two members with the VLANs taken from the lists of the configuration, and the detail of a port with 802.1X, voice VLAN and the phone found by LLDP">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/comware-dark.png">
    <img src="../img/screenshot/en/comware-light.png" width="720" alt="The ports of an IRF stack of two HPE 5130 in branch 5: the fronts of the two members with their VLANs, and the detail of the port of the reception with its phone, its voice VLAN and its PoE">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/instant-dark.png">
    <img src="../img/screenshot/en/instant-light.png" width="720" alt="The Wi-Fi view of the Aruba Instant cluster of branch 5: the SSIDs with security, VLAN, band and zone, the access points with the SSIDs of their zone and their state, and the connected clients">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/central-dark.png">
    <img src="../img/screenshot/en/central-light.png" width="720" alt="The Wi-Fi view of an Aruba Central site: the SSIDs with security, VLAN and band, the one of the guests tunnelled to a gateway, and the AOS 10 access points with the networks of each one and the switch port they are on">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/jetstream-dark.png">
    <img src="../img/screenshot/en/jetstream-light.png" width="720" alt="The ports of a TP-Link T2600G-52TS in branch 7: the front with the VLAN of every port, and the detail of the port of the reception with its voice VLAN, 802.1X and its real state">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/edgeswitch-dark.png">
    <img src="../img/screenshot/en/edgeswitch-light.png" width="720" alt="The ports of a Ubiquiti EdgeSwitch 24 in branch 10: the front with the VLAN of every port, those missing from the configuration too, and the detail of a port with a phone, 802.1X and its real state">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/migration-dark.png">
    <img src="../img/screenshot/en/migration-light.png" width="720" alt="The conversion of the ASA of branch 4 to a FortiGate 100F: the elements with their status and why, and the suggestion to leave out those the cleanup says are useless">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/switch-migration-dark.png">
    <img src="../img/screenshot/en/switch-migration-light.png" width="720" alt="Two switches of branch 7 on a stack of two Aruba 6300M: the fronts of the old switches and of the new one, with the colour of the VLAN of every port, and the table of where every port goes">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/switch-cabling-dark.png">
    <img src="../img/screenshot/en/switch-cabling-light.png" width="720" alt="The rack of branch 7 after the migration: straight cables from the two patch panels to the two Aruba 6300M, coloured by VLAN, with the crossings before and after, the lengths of the cables and the panel of a socket with the configuration of its new port">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/switch-patch-phone-dark.png">
    <img src="../img/screenshot/en/switch-patch-phone-light.png" width="300" alt="The patch list on the phone: two cables of 41 already done, then every socket with its label, the port of today, the new one, the length and the VLAN">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/switch-meraki-dark.png">
    <img src="../img/screenshot/en/switch-meraki-light.png" width="720" alt="The conversion of a Catalyst to a Meraki MS: what the script does and the calls of the Dashboard API, port by port">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/switch-fortilink-dark.png">
    <img src="../img/screenshot/en/switch-fortilink-light.png" width="720" alt="The conversion of an Aruba CX to a FortiSwitch managed by the campus FortiGate: the choice of the FortiGate, the serial number, the gateways to move, the warnings and the commands to paste">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/switch-arrival-dark.png">
    <img src="../img/screenshot/en/switch-arrival-light.png" width="720" alt="The check after the change: eleven cables arrived, one on another port, one not seen, four to check, with the planned port, the one where it was seen and the proof">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/path-dark.png">
    <img src="../img/screenshot/en/path-light.png" width="720" alt="A flow across the sites on the map of the example customer: from branch 1 to the mail server of the headquarters, on the two tunnels of the overlay, there and back, with the way lit on the map">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/path-proposal-dark.png">
    <img src="../img/screenshot/en/path-proposal-light.png" width="720" alt="A flow across the sites with the proposed version of branch 4: the FortiGate converted from the ASA in place of the current one, with the steps marked as proposed and the tunnel to the headquarters to verify because of the placeholder key">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/cleanup-dark.png">
    <img src="../img/screenshot/en/cleanup-light.png" width="720" alt="The cleanup report of the datacenter FortiGate: a deny policy shadowed by the one before, a redundant policy, duplicate and unused objects, and the commands that read the hit counters">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/compare-dark.png">
    <img src="../img/screenshot/en/compare-light.png" width="720" alt="The comparison of two versions of the core switch: spare ports turned into sockets, a new LAG and the rack change, with the detail of a port">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/map-dark.png">
    <img src="../img/screenshot/en/map-light.png" width="720" alt="The map of the example customer with the problems marked, and the detail of the LAG between SW-HQ-ACC3 and the core switch, where the protocols of the two sides don't agree">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/map-manual-dark.png">
    <img src="../img/screenshot/en/map-manual-light.png" width="720" alt="The map of the example customer with links added by hand: the one towards the switch of the old warehouse, which isn't there any more, is reported">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/map-sites-collapsed-dark.png">
    <img src="../img/screenshot/en/map-sites-collapsed-light.png" width="720" alt="The map of the example customer with the branches closed: each branch is a box with the number of devices and problems, and the tunnels towards the head office start from there">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/site-map-dark.png">
    <img src="../img/screenshot/en/site-map-light.png" width="720" alt="The page of branch 1 of the example customer: the map of the site, with the head office and branch 2 as closed boxes">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/site-hardware-dark.png">
    <img src="../img/screenshot/en/site-hardware-light.png" width="720" alt="The hardware of the head office of the example customer: devices, nodes and rack items with model, rack and problems, and a switch ticked to move to another site">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/vpn-dark.png">
    <img src="../img/screenshot/en/vpn-light.png" width="720" alt="The VPN view of the example customer: the tunnels with the result of the comparison, and the detail of the WAN2 tunnel of branch 2, with no proposals and DH groups in common with the hub">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/rack-dark.png">
    <img src="../img/screenshot/en/rack-light.png" width="720" alt="The server room rack of the example headquarters: patch panel, cable managers, the three members of the core stack and the FortiGate with their ports colored by VLAN, shelf and blank panel, with the detail of the FortiGate">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/sockets-dark.png">
    <img src="../img/screenshot/en/sockets-light.png" width="720" alt="The rack of branch 1: the first socket of the patch panel linked to a port of the switch, with the VLAN, the MAC addresses and the PoE phone the shows see on it; the sockets still to survey are dashed">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/survey-dark.png">
    <img src="../img/screenshot/en/survey-light.png" width="300" alt="The survey on a phone: the sockets of the patch panel of branch 1, the switch being followed and the port that went down when the cable of socket 5 was unplugged, with the button to confirm it">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/sockets-import-dark.png">
    <img src="../img/screenshot/en/sockets-import-light.png" width="720" alt="The import of the sockets of branch 1 from the sheet of the installer: the rows that do not add up, with the reason, and the sockets that change, with the port they had">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/netbox-dark.png">
    <img src="../img/screenshot/en/netbox-light.png" width="720" alt="The import from NetBox: the site of the app for every site of NetBox, what does not fit in the racks, the new racks and devices with their units, and the sockets with the port at the other end of the cable">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/cisco-dark.png">
    <img src="../img/screenshot/en/cisco-light.png" width="720" alt="The port panel of a Catalyst 9300 stack, with the detail of an uplink in a port-channel">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/status-dark.png">
    <img src="../img/screenshot/en/status-light.png" width="720" alt="The same stack with the shows loaded: real state on the ports, a mark on configured ports without MACs and the detail of a port with a phone and a PC">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/fortiswitch-dark.png">
    <img src="../img/screenshot/en/fortiswitch-light.png" width="720" alt="A FortiSwitch managed by the campus FortiGate: ports with the colors of the FortiGate's VLANs and the detail of a port with the MAC taken from the FortiGate's shows">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/fortiswitch-own-dark.png">
    <img src="../img/screenshot/en/fortiswitch-own-light.png" width="720" alt="The same FortiSwitch with the configuration taken on the switch loaded too: the file beside the switch of the FortiGate, and the ports the two set differently among its problems, with the lines of both files">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/report-dark.png">
    <img src="../img/screenshot/en/report-light.png" width="720" alt="The window of the customer report: the sections to put in the page, with the state read from the devices and the problems not ticked, and the sites">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/config-dark.png">
    <img src="../img/screenshot/en/config-light.png" width="720" alt="The original config with highlighting, navigable structure and lines not interpreted">
  </picture>
</p>
