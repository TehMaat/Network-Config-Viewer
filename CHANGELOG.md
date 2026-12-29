# Changelog

Every notable change of Network Config Viewer, newest first. Versions follow [semver](https://semver.org); entries up to 0.6.0 are in Italian.

## [Unreleased]

## [0.55.1] - 2026-12-29

### Fixed

- **Access ports of the FortiSwitches managed by a FortiGate no longer look like trunks** (#143): the `quarantine` VLAN, which the FortiGate puts on every port, does not count among the VLANs of the port any more. It is in the details of the port, and the map, the checks and the conversion of the switch leave it out. The same goes for the configuration taken on the switch itself.
- The VLANs in `untagged-vlans` of a FortiSwitch port are shown as untagged, and no longer among the tagged ones too (#143).

## [0.55.0] - 2026-12-28

### New

- **Conversion of a switch to a FortiSwitch managed by a FortiGate** (#137): instead of a configuration of the switch, the commands to paste on the FortiGate, for FortiOS 7.4 and 7.6. By default they carry ports and VLANs; if you choose so, the gateways move too, with the DHCP relay and the static routes, and the access lists become proposed policies, all off. The app takes from the FortiGate of the client the FortiLink interface, the VLANs and the names that are already there, and warns about what clashes. The serial number is optional: without it the commands have a placeholder. The app does not run the commands: see [To a FortiSwitch managed by a FortiGate](docs/en/usage.md#to-a-fortiswitch-managed-by-a-fortigate).
- **More from the managed FortiSwitches of a FortiGate** (#137): STP edge ports and BPDU guard, 802.1X, port security, the voice VLAN and fixed speeds of their ports, and the DHCP relay of the interfaces, are now read.

### Fixed

- A managed FortiSwitch with a name of its own (FortiOS 7.4 and later) now shows its real serial number and its model, instead of the name in their place (#137).

## [0.54.0] - 2026-12-25

### New

- **Encryption of the archive with a password** (#139): off by default, from the menu of the client or the start page. The files of the clients, their names, maps, racks, conversions and history are encrypted on the disk (AES-256-GCM), and so are the copies of the archive. After every start the app asks for the password; a recovery key, shown only once, opens the archive in its place. An archive already there is encrypted in place, one file at a time, and goes on from where it was if it stops. See [Encryption of the archive](docs/en/encryption.md): **if both the password and the recovery key are lost, the data is lost**.
- On a server for a team, `NCV_ARCHIVE_PASSWORD_FILE` opens the encrypted archive at the start with the password in a file, for who accepts that it is less protected (#139).

### Fixed

- A map, racks or conversions that cannot be read on the disk are no longer shown as empty, and nothing is written over them (#139).

### Upgrade notes

- Nothing changes until the encryption is turned on. With an encrypted archive, do not go back to a version before this one: it would not see any client. Remove the encryption first (#139).

## [0.53.0] - 2026-12-25

### New

- **Conversion of a switch to a FortiSwitch** (#136): next to Catalyst, Aruba CX and Meraki, a FortiSwitch on its own with FortiSwitchOS 7.6. It writes VLANs, ports, trunks, the voice VLAN with LLDP-MED, 802.1X, port security, addresses, DHCP relay, VRRP, VRFs and static routes, and reads the result again to compare it. It says what the chosen model cannot do or needs a licence for; access lists and OSPF are to redo by hand.
- **More from the backups of a FortiSwitch** (#136): STP edge ports and BPDU guard, 802.1X, port security, the voice VLAN, DHCP relay, secondary addresses, VRRP, VRFs and loopbacks are now read.

### Fixed

- The MTU of the ports of a FortiSwitch was shown with the header of the frame in it, 18 bytes too large (#136).

## [0.52.0] - 2026-12-25

### New

- **Client report** (#135): from the menu of the client, one HTML page with its network, to hand over or to print as a PDF from the browser. It has the map of the whole network and of every site, the hardware, the links and the VPNs, the racks with their sockets, and the tables of every device; the sites and the sections are chosen before making it. It is made in the browser, stands on its own and has no passwords or keys in it.

### Fixed

- In the hardware of a site, the switches managed by a UniFi gateway, an Omada controller or a Meraki network are no longer described as managed by a FortiGate (#135).

## [0.51.0] - 2026-12-25

### New

- **Secrets covered on the screen** (#134): passwords, keys and SNMP communities, also when encrypted, are dots in the configuration and in the comparison of the text, for every supported vendor. A click uncovers one, a switch uncovers them all until the page is reloaded. The file is never changed: copy and download still give the original.

## [0.50.0] - 2026-12-25

### New

- **DHCP relay of Meraki switches** (#125): the reading of a network now asks where each VLAN interface of a switch, or of a stack, sends the DHCP requests. The relay is shown with the interface, and the conversion of a Meraki switch to a Catalyst or to an Aruba CX keeps it.

### Upgrade notes

- Read the Meraki networks again to see the DHCP relay: the readings saved before do not have it.

## [0.49.0] - 2026-12-25

### New

- **Racks and sockets from NetBox** (#129): the app reads the racks of a tenant or of a site with the API of NetBox, from 3.7 on, and shows what would change before anything does. It creates the racks and the patch panels that are missing, puts every device in its unit, also when NetBox numbers them from the top, and links the sockets to the port at the other end of the cable. It only reads, never removes anything from the racks, and the token can be saved encrypted.
- **One Import button in the Racks view** (#129): with an open client it offers the sockets from a file and the racks from NetBox.

## [0.48.0] - 2026-12-25

### New

- **Socket survey on a phone** (#127): a page for the narrow screen, one patch panel and one socket at a time, that fills the same sockets as the Racks view. On the server for a team a QR code opens it on the phone.
- **Find the ports by unplugging cables** (#127): during the survey the app follows the state of the ports of the chosen devices, over SSH or with the API of FortiGate, UniFi and Omada, and proposes the port that goes down. It only reads, with one session for each device, closed when the page is; a refused password is never tried again.

## [0.47.0] - 2026-12-24

### New

- **Switch conversion to a Meraki MS** (#124): the switches of any supported vendor, alone or in a stack, can now go to a Meraki. It has no configuration file, so the app prepares the calls of its Dashboard API, in order, and a Python script that runs them. Without options the script only shows them; the API key is never in it, and the app itself never writes to a device.
- **What a Meraki does not have is in the list, with the reason** (#124): names of the VLANs, VRFs, loopbacks, ports with an address, distances of the routes, outgoing ACLs and ACLs on a port, fixed speeds. The incoming ACLs of the VLANs become rows of the only ACL of the network.
- **Cabling, patch list, reports and the check after the change also work towards a Meraki** (#124): the state of the new switch comes from the reading of its network.

## [0.46.1] - 2026-12-24

### Fixed

- **The map is always shown whole** (#121): after closing the sites and opening one again, part of the drawing could stay out of the map, on the left. It now fits every time.

## [0.46.0] - 2026-12-24

### New

- **Aruba Central with its API** (#120): the app reads the HPE Aruba devices of an account of the new Central with a personal API client, all the sites or only one. AOS-CX and ArubaOS-Switch switches and Aruba Instant clusters run the same fixed list of `show` commands as over SSH, and each one is a file of its own.
- **Access points with AOS 10** (#120): each site is a file with its access points, the SSIDs that each one sends, those tunnelled to a gateway, the switch port it is on and its clients. They are in the Wi-Fi view and on the map, and the check of the Wi-Fi VLANs on the switch ports works for them too.

## [0.45.0] - 2026-12-24

### New

- **Cisco Meraki with the Dashboard API** (#118): the app reads the networks of an organization with a read-only API key: MX and Z firewalls, MS switches (stacks too), MR and CW access points. Each network is a file of its own; you can read them all or only one.
- **Views of a Meraki network** (#118): VLANs, ports, warm spare pairs, routes, objects, port forwards and NATs, AutoVPN and VPNs with others, SSIDs, with the state of ports, PoE, MAC addresses, neighbours, WANs, VPNs and clients. Two networks of the same AutoVPN are joined on the map, and MX and MS models have their front in the racks.
- **The rules of Meraki** (#118): the flow lookup passes the rules of the SSID, the ACLs of the switches and the rules of the firewall, with the group policy of the VLAN and the rules of the VPN in their place. The rules of the firewall can be converted to FortiGate; AutoVPN cannot, because it works only between Meraki devices.

### Fixed

- **Ports of Omada switches** (#118): the port said that the MAC address table was not loaded, instead of showing the clients on it.

## [0.44.0] - 2026-12-24

### New

- **TP-Link Omada with its API** (#116): the app reads a software or hardware controller, from version 5.12, with a read-only application of its Open API: gateway, switches (stacks too) and access points, for every site or only for one.
- **Omada from the cloud** (#116): a controller hosted by TP-Link (Standard plan) is read at the address of its region, with its Omada ID.
- **Views of an Omada network** (#116): networks and VLANs, ports with profiles, LAGs and PoE, routes, port forwards and 1:1 NAT, site-to-site VPNs, SSIDs, with the state of ports, MAC addresses, LLDP neighbours, WANs, access points and clients; switches and access points are on the map, and the switches can be migrated.
- **The three lists of ACLs of Omada** (#116): the flow lookup passes the rules of the access points, of the switches and of the gateway, one list after the other. A rule that applies only to some ports, a VLAN or an SSID is marked as to check. The rules of the gateway can be converted to FortiGate.

### Fixed

- **Conversion to FortiGate** (#116): a port forward for both TCP and UDP was not converted, and its automatic rule became one that let in everything from the Internet; UniFi gateways were affected too. It now becomes two VIPs, and the rule of a port forward that cannot be converted is not written.

### Upgrade notes

- If you converted a UniFi gateway that has a port forward for both TCP and UDP, convert it again, and check that the FortiGate has no policy from the WAN to `all` (#116).

## [0.43.0] - 2026-12-24

### New

- **UniFi with its API** (#114): the app reads a UniFi Network application on a gateway, on a console or on a server of its own, with a local read-only administrator or an API key. It gives the same views as the `.unf` backup, in one step and for every site or only for one.
- **UniFi from the cloud** (#114): a console that cannot be reached is read through `api.ui.com`, with an API key of the account.
- **State of UniFi switches and access points** (#114): ports up and down, speed, PoE, MAC addresses and LLDP neighbours of each port, connected switches and access points, Wi-Fi channels and clients.

### Upgrade notes

- The saved password or token of a FortiManager with an ADOM must be typed once more: saved passwords are now also bound to the ADOM, the console or the site they were saved for (#114).

## [0.42.0] - 2026-12-24

### New

- **FortiGate with its API** (#112): a FortiGate can also be read over HTTPS with the token of a REST API administrator: config, state of each VDOM and the hit counters of the policies. If the token cannot download the config, the app reads the state and says so.
- **FortiManager** (#112): the app reads an ADOM with the JSON-RPC API, with a user or a token. A new tab shows managed devices, policy packages, templates, normalized interfaces and the values that change per device; policies, central NAT, objects and cleanup work package by package. The last config of each managed FortiGate arrives with it.
- **Certificates and tokens** (#112): nothing is sent before the fingerprint of the HTTPS certificate is confirmed. Tokens stay in the page or, with a key outside the archive, are saved encrypted.

## [0.41.0] - 2026-12-24

### New

- **Reading from devices, the other brands** (#110): FortiGate and FortiSwitch, Aruba CX, ArubaOS-Switch, HPE Comware, Aruba Instant, TP-Link JetStream, Ubiquiti EdgeSwitch and EdgeRouter, Juniper, Check Point (Gaia), pfSense and OPNsense are read over SSH as the Cisco devices are. Of a UniFi gateway the app reads the state, to load next to its backup.
- **FortiGate with more VDOMs** (#110): the config is read whole, with the state of each VDOM. Session logs with `sudo <vdom> …` are understood too.

### Fixed

- **Session logs** (#110): the configuration of a FortiGate or of a Check Point gateway is recognised also when other commands come before it, and the last empty prompt no longer counts as a line of the output on Comware, Junos, EdgeRouter, pfSense and OPNsense.

## [0.40.0] - 2026-12-24

### New

- **Reading from devices** (#108): the app logs in to Cisco devices (IOS and IOS XE, Nexus, Small Business, ASA) over SSH and saves their config and show outputs in the client, one device or all together. It works on a PC and on the server for a team, and only types commands that show things, from a fixed list.
- **Fingerprints and passwords** (#108): no password leaves before the fingerprint of the device is confirmed, and a refused one is never tried again, not even on the other devices. Passwords are typed every time; with a key outside the archive they can be saved, encrypted.
- **State of the last reading** (#108): when a device is read more than once, the views show only what the last reading says.

## [0.39.0] - 2026-12-24

### New

- **Two people on the same client** (#106): on the server for a team nothing is overwritten in silence. Changes to different things of the map, the racks and the conversions are put together; for the same thing, whoever saves second chooses which version stays.
- **Changes of the others, live** (#106): with a client open, what colleagues change appears by itself, new files are told with a button to read them, and you see who else has the client open.
- **History** (#106): who changed what and when, client by client, from the menu of the client.
- **Copy of the archive** (#106): one file with every client, from the app or from the command line for automatic backups. A restore brings back only the clients that are missing and never touches the others. It works on a PC too.

### Fixed

- **Two tabs on a PC** (#106): the same client changed in two tabs no longer loses the changes of the first one.

## [0.38.0] - 2026-12-24

### New

- **Server for a team** (#104): the same app can run on a server in the company network, over HTTPS, with its own certificate or behind a reverse proxy. Everyone logs in with a password and a code from the phone. On a PC nothing changes: no users, and only this computer can open it.
- **Roles** (#104): administrators manage the users, editors work on the clients, viewers see everything and change nothing. What a viewer tries on the map or in a conversion stays in their page, and the app says so.
- **Reserved clients** (#104): an administrator chooses who sees a client; for the others it does not exist.
- **Session that ends while you work** (#104): the app asks for the access over the page and goes on from there, with nothing lost.

## [0.37.0] - 2026-12-23

### New

- **Patch list** (#100): the conversion of a switch lists the cables to move, rack by rack: the sockets with their label, the direct cables and those to take away, with the old port, the new one, the length and the VLAN. As a PDF to print, in Excel, or as a page for the phone where every cable is ticked; the ticks stay in the browser of the phone.
- **Check after the change** (#100): load the `show` output of the new switch, and every cable is arrived, on another port, connected but to check, or not seen, with the neighbour or the MAC address that says so. It goes to Excel.
- **Racks brought up to date** (#100): when the work is done, one button puts the new switch in the racks of the client, with the sockets on its ports. The ports of the plan are fixed from then on.

### Fixed

- **Rack** (#100): a device in a rack without its configuration is told once, not again by every socket on its ports.

## [0.36.0] - 2026-12-23

### New

- **Cabling plan** (#98): the conversion of a switch has a new section, *Cabling*, with the new switch in the place of the old one in the rack and the cables from the sockets of the patch panels, today and after the migration. It opens from the rack too, with *Plan the replacement*.
- **Ports from the rack** (#98): besides the same number, the ports can follow the column of the socket, with straight cables, or be grouped by VLAN. The configuration follows the socket. A socket is moved by dragging it onto another port.
- **Crossings and cable lengths** (#98): counted before and after, with an estimated length for every cable and the totals of each length, in the reports too. The racks of the client do not change.

## [0.35.0] - 2026-12-23

### New

- **Switch conversion** (#96): the Migration tab of every switch rewrites its configuration for a Catalyst 9200/9300 (IOS-XE) or an Aruba CX (AOS-CX), alone or in a stack, from any supported vendor. Every element is translated, to review, not supported or left out, with the reason. Passwords and keys are never copied.
- **Port map** (#96): the app proposes where every port goes; you change it by dragging the ports on the fronts, or in a table.
- **Several switches on one stack** (#96): other switches of the client can go on the same new one; the cables between them are left out.
- **vPC to VSX** (#96): a vPC pair becomes a VSX pair, or goes on a single stack with whole aggregates and one gateway.
- **Verification of a converted switch** (#96): the new configuration is read again and compared with the original port by port. The report goes to Excel and HTML, and the configuration can be saved in the client as a proposed version.

### Fixed

- **Cisco IOS and IOS-XE** (#96): HSRP and VRRP groups, `vrf definition`, `aaa new-model` and `dot1x system-auth-control` are now read, so a virtual gateway shows on its interface and as the gateway of its VLAN.
- **Aruba AOS-CX** (#96): with `vlan trunk native … tag` the native VLAN is now shown as tagged; `port-access port-security` is understood.

## [0.34.0] - 2026-12-23

### New

- **Sockets from a file** (#94): *Import sockets*, in the racks, fills the sockets of the patch panels from an Excel or CSV file. The Excel template to download already has every socket of the racks; the sheet of an installer works too, with its columns in any order, in English or in Italian.
- **Sockets from NetBox** (#94): the CSV export of front ports, rear ports and cables, one file or all together. No connection to NetBox is needed.
- **Preview of the import** (#94): the new sockets, those that change with what they had, and the rows that do not add up, with the line and the reason. Nothing changes before you confirm, and the sockets already filled in can be left alone.

## [0.33.0] - 2026-12-23

### New

- **Ubiquiti EdgeSwitch** (#91): the configurations of the ES-8, ES-12F, ES-16, ES-24, ES-48 and ES-16-XG are read: tagged and untagged VLANs, voice VLAN, LAGs, 802.1X, port security, PoE, access lists on ports and VLANs, static routes and the management address. The ports the switch does not write, because they have only default values, are added from the model. They have the same views, map, racks, checks and Excel export as the other switches.
- **Shows of an EdgeSwitch** (#91): `show version`, `show sysinfo`, `show interfaces status all`, `show interfaces description`, `show vlan`, `show mac-addr-table`, `show arp`, `show lldp remote-device`, `show port-channel`, `show ip route` and `show poe status all`.
- **EdgeSwitch fronts** (#91): 10 models in the device library, with the ports in their place.

## [0.32.0] - 2026-12-23

### New

- **TP-Link JetStream** (#89): the configurations of the JetStream and Omada managed switches (T1500 to T3700, TL-SG, TL-SL and TL-SX) are read: ports with tagged and untagged VLANs, voice VLAN, LAGs, 802.1X, port security, PoE, access lists with the ports and the VLANs they are bound to, static routes, OSPF and VRRP. They have the same views, map, racks, checks and Excel export as the other switches.
- **Shows of a JetStream switch** (#89): `show system-info`, `show interface status`, `show vlan`, `show mac address-table`, `show arp`, `show lldp neighbor-information interface`, `show etherchannel summary`, `show ip route` and `show power inline information interface`.
- **TP-Link fronts** (#89): 31 models in the device library, with the ports in their place.

## [0.31.1] - 2026-12-23

### Fixed

- **Commands of the hit counters** (#87): the cleanup of a switch suggests `show ip access-lists` only on Cisco IOS and IOS-XE, whose counters are read. On the switches of other vendors it says that there are no counters.

## [0.31.0] - 2026-12-23

### New

- **Aruba Instant** (#85): the configuration of a cluster of Aruba access points is read and shown as its virtual controller. The Wi-Fi view has the SSIDs with security, RADIUS servers, VLANs, band, zone and captive portal, and the access points with the SSIDs of their zone; the access rules are in the ACL view and in the cleanup, the wired ports take their VLANs from their profile, and the Excel file has a sheet for the SSIDs, the access points and the clients.
- **Shows of an Aruba Instant cluster** (#85): `show version`, `show aps`, `show clients`, `show port status`, `show arp` and `show ip route` give the access points that are up, with model, channels and clients. The session of any access point goes with its cluster by the name in the prompt.
- **Access points on the map** (#85): the access points of a cluster are a group under their virtual controller, each with the cable from the port of its switch, found with LLDP or with the description of the port. A new check reports the VLANs of their SSIDs that the switch port does not carry.

## [0.30.0] - 2026-12-23

### New

- **HPE Comware** (#83): the configurations of the HPE FlexNetwork and FlexFabric switches, Comware 5.20 and 7.1, are read, with the same views as the other switches: access, trunk and hybrid ports with their VLANs, LAGs with their members, IRF stacks, addresses, helpers, VRRP and VPN instances, static routes, OSPF, BGP, route policies, ACLs by number and by name, 802.1X and MAC authentication, port security, voice VLAN and PoE. Until now these switches were on the map with their name only. The lookup of a flow knows that what no rule of a `packet-filter` matches passes.
- **Outputs of a Comware switch** (#83): `display version`, `display device manuinfo`, `display irf`, `display interface brief`, `display link-aggregation verbose`, `display vlan brief`, `display vlan all`, `display mac-address`, `display arp`, `display lldp neighbor-information`, `display poe interface`, `display ip routing-table` and `display bgp peer` fill the real state of the ports, of the LAGs and of the stack. The FlexNetwork, FlexFabric and HP models of the NetBox devicetype-library have their front panel in the racks, also for every member of a stack.

## [0.29.0] - 2026-12-23

### New

- **ArubaOS-Switch** (#81): the configurations of the Aruba switches from 2530 to 5400R and of the HP ProCurve before them are read, with the same views as the other switches. The VLANs list their ports there: the app shows for every port its own VLANs, and the port leads to the lines that name it. Trunks with their members, `stacking` and VSF stacks, the line cards of a 5400R, addresses, helpers, VRRP and OSPF of the VLANs, ACLs, 802.1X and MAC authentication with their roles, port security, voice VLAN and PoE. Until now these switches were on the map with their name only.
- **Shows of an ArubaOS-Switch** (#81): `show system`, `show stacking`, `show vsf`, `show interfaces brief`, `show interfaces status`, `show trunks`, `show lacp`, `show vlans`, `show mac-address`, `show arp`, `show ip route`, `show lldp info remote-device`, `show cdp neighbors detail` and `show power-over-ethernet brief` fill the real state of the ports, of the LAGs and of the stack. Aruba 2530 to 3810M and many ProCurve have their front panel in the racks, from the NetBox devicetype-library.

### Fixed

- **Native VLAN of a trunk** (#81): a trunk whose configuration has no native VLAN is not compared as if it were VLAN 1 on the other side.

## [0.28.0] - 2026-12-23

### New

- **Aruba CX** (#79): AOS-CX configurations are read, with the same views as the other switches: ports with VLANs and LAGs, the members of a VSF stack, the line cards of a 6400, VRFs with their routes, ACLs with address and port groups, 802.1X and MAC authentication with their roles, port security, PoE, OSPF and BGP. Until now an Aruba CX was on the map with its name only.
- **VSX pairs** (#79): the summary of an Aruba CX shows its pair, with the other switch, the ISL, the keepalive and every multi-chassis LAG with the ports of the two switches side by side; the map joins the two with the ISL. The checks compare the two switches as for a vPC pair: system MAC, role, keepalive, missing ISL, LAGs on one switch only, different mode, native VLAN, MTU, allowed VLANs or active gateways, VLANs missing on the ISL, and the state in the shows.
- **Shows of an Aruba CX** (#79): `show system`, `show vsf`, `show vsx brief`, `show vsx status`, `show interface brief`, `show lacp interfaces`, `show vlan`, `show mac-address-table`, `show arp`, `show lldp neighbor-info` and `show power-over-ethernet brief` fill the real state of the ports, of the stack and of the pair. Aruba CX 6000 to 10000 have their front panel in the racks, from the NetBox devicetype-library.

### Fixed

- **LAGs with a space in descriptions** (#79): a description such as "SW-CORE port-channel 10" leads to that port-channel.

## [0.27.0] - 2026-12-23

### New

- **Cisco Nexus** (#77): NX-OS configurations are read, with the same views as the other switches: ports with VLANs, trunks and port-channels, VRFs with their routes, HSRP and VRRP virtual gateways, ACLs with address and port groups, OSPF, BGP with peer templates, the modules of a chassis and the fabric extenders. Until now a Nexus was on the map with its name only.
- **vPC pairs** (#77): the summary of a Nexus shows its pair, with the other switch, the peer-link, the keepalive and every vPC with the ports of the two switches side by side; the map joins the two with the peer-link. The checks compare the two switches: domain, keepalive, missing peer-link, vPCs on one switch only, different mode, native VLAN, MTU, allowed VLANs or virtual gateways, VLANs missing on the peer-link, and the state in `show vpc`.
- **Shows of a Nexus** (#77): `show version`, `show inventory`, `show vpc`, `show interface status`, `show port-channel summary`, `show mac address-table`, `show ip arp vrf all` and the CDP and LLDP neighbours fill the real state of the ports. The model comes from the shows, and gives the Nexus its front panel in the racks (Nexus 2000 to 9000 from the NetBox devicetype-library).

### Fixed

- **LAGs towards a vPC pair** (#77): the cables of a port-channel towards two switches in a pair are counted on both, without a false difference.
- **Number of problems in the list** (#77): with ten problems or more, the number next to the map was cut.

## [0.26.0] - 2026-12-22

### New

- **Hit counters of the rules** (#44): the counters of the FortiGate policies (`diagnose firewall iprope show 100004` with the IDs of the policies, also several in one command) and of the entries of the Cisco IOS and IOS-XE ACLs (`show ip access-lists`) are read from the shows. The policies have a Hits column and, in their detail, hits, first and last hit, traffic and the hits of the last 8 days; the ACL entries have a Matches column. Both go to Excel too.
- **Rules without traffic in the cleanup** (#44): with the counters, the cleanup report lists the policies without hits or without hits for 90 days, and the entries of applied ACLs without matches, saying how many days the counters cover; a shadowed rule that sees traffic is a warning, and an applied ACL with all entries at zero is to be checked. Without counters, the report gives the commands to paste in the CLI to read them.

## [0.25.0] - 2026-12-22

### New

- **Proposed versions in the lookup across the sites** (#72): a device with a version proposed by the migration can be tried in place of the current one, only in the lookup, to see before the swap whether the flows across the sites still pass. The steps on the proposal are marked, and a tunnel that still has the placeholder key `CHANGE-ME` makes the way to verify. The map and the other checks stay on the current version.

## [0.24.0] - 2026-12-22

### New

- **IPsec VPNs in the conversion to FortiGate** (#71): every tunnel of an ASA, Check Point, Sophos, Juniper, pfSense, OPNsense or UniFi firewall becomes a route-based tunnel, with phase1, phase2, the routes to the networks of the other end and the rules on the tunnel. The pre-shared key is never copied from the backup: the file has `CHANGE-ME`, and every tunnel is to review. Weak algorithms are replaced and flagged.
- **Routing, SD-WAN, admin access and central NAT in the conversion** (#71): BGP and OSPF with neighbors, groups, networks, areas, passive interfaces, redistribution and prefix lists; policy routes; the gateway groups of pfSense and OPNsense as SD-WAN members and rules; the rules for the firewall itself as admin access on the interfaces or local-in policies; central NAT as an option, with the source NAT in the `central-snat-map`.
- **FortiGate to FortiGate** (#71): a FortiGate can be converted to a new model, one VDOM at a time, with VIPs, IP pools and the NAT of the policies as they are; security profiles, HA, managed switches and access points, the other VDOMs and the sections not written are listed as not carried.
- **FortiManager** (#71): the converted configuration also comes out as two CLI scripts, for "Policy Package or ADOM Database" and for "Device Database". A FortiManager CLI template is recognised by its `$(name)` variables and read as a partial FortiOS configuration, with the lines of the variables marked in the summary.
- **Verification inside the tunnels** (#71): the flows of the VPNs are followed through the tunnels of the FortiGate, and with SD-WAN through the member the source uses; local-in policies and central NAT are read again too.

## [0.23.0] - 2026-12-22

### New

- **Conversion to FortiGate** (#69): every firewall the app reads (Cisco ASA, Check Point, Sophos Firewall, Juniper SRX, pfSense, OPNsense, UniFi gateways) can be rewritten for a FortiGate, in the new Migration tab: the model from the NetBox devicetype-library or ports written by hand, FortiOS 7.0 to 8.0 and the name; a proposal of where every interface goes, to change in a table; interfaces, VLANs, aggregates, loopbacks, zones, addresses, services and their groups (with the built-in objects of the FortiGate), rules with the interfaces derived from the routes when the source does not name them, NAT as VIPs and IP pools on the policies, static routes. Every element is translated, to review or not supported, with the reason; VPNs, dynamic routing, policy routes and management access come later and are marked as not converted yet.
- **Verification of a conversion** (#69): the generated configuration is read again as a FortiOS backup (every line understood, no name missing), and the same flows, taken from every rule, are tried on the source and on the FortiGate: decision, destination NAT and source NAT, with the differences that the list of elements already explains apart.
- **Report and proposed version** (#69): the conversion goes to Excel and to an HTML page; the configuration can be copied, downloaded or saved in the client as a proposed version of the device, which never becomes the current one by itself. The rules and objects the cleanup finds useless can be left out in one click.
- **Choices kept in the client** (#69): the choices of every conversion are saved in `migration.json`, checked field by field, and go with the exported client; the example client has one for the ASA of branch 4.

## [0.22.0] - 2026-12-22

### New
- **UniFi gateways** (#61): the `.unf` backup of the UniFi Network application (Cloud Gateway, Dream Machine, UXG) is decrypted in the browser and read with the ports of the gateway and its WAN, networks and VLANs, static routes (blackhole too), address and port groups, the zones and the policies between zones of Network 9 with the predefined ones last, the rules of the rulesets of earlier versions with the automatic ones and the default action, port forwards with their automatic rule, outbound NAT on the WANs and site-to-site IPsec VPNs. The config view shows the database of the backup as JSON, and the download is the original backup. Site Magic, WireGuard and OpenVPN are counted as not interpreted; field names and predefined policies are to be checked against real backups.
- **UniFi switches and access points** (#61): the switches of the same backup are managed devices of the gateway, with ports and their profiles, aggregates, PoE and disabled ports; the access points with their SSIDs, security, RADIUS server and VLAN. On the map they hang from the uplink the controller knows, even without LLDP.
- **Flow lookup, path, cleanup and comparison on UniFi gateways** (#61): the lookup applies the port forward first, then the policies between the zones (or the rules of the ingress ruleset); the gateways are in the cleanup, in the comparison and in the path between sites, with their IPsec tunnels on the map.
- **State of a UniFi gateway** (#61): the state file of `ubios-udapi-server`, taken with SSH, goes with its gateway by hostname and adds the state of the ports and the routes; the networks and static routes that the backup and the gateway do not have alike are new problems.
- **UniFi Security Gateway** (#61): the old USG, exported with `show configuration commands`, is read with the EdgeRouter reader and recognised by its model.
- **Examples** (#61): branch 11 with a UniFi Cloud Gateway, two switches and two access points, linked to the head office by an IPsec tunnel, with the state of the gateway; branch 12 with a Dream Machine Pro and the rules of the earlier versions.

## [0.21.0] - 2026-12-22

### New
- **HPE Aruba switches recognised** (#64): AOS-CX, ArubaOS-Switch and Comware configurations are recognised with model, hostname and stack (VSF, stack members, IRF), and so are the AOS-CX `show version` and `show system` outputs and the Comware `display` commands. These systems are not read yet: the switch is on the map with its name, in the site of its SNMP location or of the code in its hostname, its shows go with it, and it can be moved to another site.
- **Session logs with the configuration** (#66): an SSH session log with `show running-config` (or `display current-configuration`, `show configuration`, the `show` of FortiOS) and other commands is read as the configuration of the device, on the lines of that command, and the other commands are its shows. The detection panel says on which lines the configuration is; with more than one, the last counts. The file is listed once and stays as it is.
- **Examples** (#64, #66): the session log of an Aruba CX 6200F stack in the datacenter.

### Fixed
- **HPE Aruba switches** (#64) are no longer taken for Cisco because of their `host#` prompt or their indented configuration.
- **Session logs** (#66): the configuration printed by `show running-config` in a log with other commands is no longer lost among the shows.

## [0.20.0] - 2026-12-18

### New
- **Ubiquiti EdgeRouter** (#63): the configuration exported with `show configuration commands` or the `config.boot` of the backup is read with the ports, the internal switch and its ports, VLANs, bonds, PPPoE and VTIs, address, network and port groups, static routes (also in the tables of policy routes), BGP, OSPF, the rulesets of each interface (in, out and local) as rules in order of number with the default action last, the connection state of each rule, port forwards with their automatic rules, destination and source NAT and masquerade, and site-to-site IPsec VPNs bound to a VTI or to networks, with the automatic exclusions from NAT. The button of a rule shows its lines in both formats.
- **Flow lookup, path, cleanup and comparison on EdgeRouter** (#63): the lookup applies the port forward and the destination NAT first, then the `in` ruleset of the ingress interface and the `out` ruleset of the egress interface, each down to its default action, then the source NAT; an interface without rulesets lets everything through, and a flow to the router goes through its `local` ruleset. Rules see the connection state: a new flow is `new`, and answers go through the rulesets again, so the path between the sites marks an answer that a ruleset blocks. The automatic rules of a port forward apply only to the connections it translated. The cleanup judges each ruleset and the local rules apart, and two versions are compared rule by rule by ruleset and number.
- **EdgeOS show commands** (#63): `show version`, `show interfaces`, `show ip route`, `show vpn ipsec sa` and `show arp`, after the EdgeOS prompt, go with their EdgeRouter and add the version, the model, the state of the ports and tunnels, the routing table and the ARP table.
- **Examples** (#63): branch 10 with an EdgeRouter, linked to the head office by an IPsec tunnel on a VTI.

## [0.19.0] - 2026-12-18

### New
- **pfSense and OPNsense** (#60): the `config.xml` of the backup is read with ports by their system name and interfaces by the name the rules use, VLANs, LAGGs, bridges, virtual IPs, interface groups, gateways and static routes, aliases (hosts, networks, ports; URL and GeoIP aliases are dynamic), the rules in the order pf evaluates them (automatic rules, OPNsense automation rules, floating rules with and without quick, interface groups, interfaces), 1:1 NAT, port forwards and outbound NAT (automatic, hybrid, manual), and site-to-site IPsec VPNs, legacy or in swanctl, also with VTIs. The button of a rule selects exactly its element in the XML. A backup encrypted with a password is recognized, and the app asks to download it again without encryption.
- **Flow lookup, cleanup and comparison on pfSense and OPNsense** (#60): the lookup applies 1:1 NAT and port forwards first, then the rules of the ingress interface, where the first quick rule decides and the last matching floating rule without quick decides after the others, then the outbound NAT; nothing is checked on the way out. The traffic of policy-based tunnels enters and leaves through the IPsec interface, also in the path between the sites. Two versions are compared rule by rule by their tracker or uuid, so a removed rule does not change the others.
- **pfSense and OPNsense shell commands** (#60): `cat /etc/version`, `opnsense-version`, `ifconfig`, `netstat -rn`, `swanctl --list-sas` and `arp -an`, after the prompt of the pfSense or OPNsense shell, go with their firewall and add the version, the state of the ports and tunnels, the routing table and the ARP table. Tunnels are matched also by the name strongSwan gives them.
- **Examples** (#60): branch 8 with a pfSense and branch 9 with an OPNsense, each linked to the head office by an IPsec tunnel.

## [0.18.0] - 2026-12-18

### New
- **Juniper SRX** (#57): the configuration exported with `show configuration | display set` is read with interfaces and units, VLANs, aggregated Ethernet, static routes (also discard and reject), the global and zone address books, applications, security zones, the policies of each zone pair, the global policies and the default policy, static, destination and source NAT, and route-based IPsec VPNs on `st0`. Deactivated lines are shown as disabled. A configuration in the brace format is recognized and the app asks to export it again with `display set`.
- **Flow lookup, cleanup and comparison on Juniper SRX** (#57): the lookup follows Junos: static and destination NAT first, then the policies of the zone pair, the global policies and the default policy, on the translated destination and port, then the source NAT (interface, pool or off), with the rule-sets in the order Junos chooses them. Static NAT also works for the traffic leaving the server. Across the sites, the traffic of a VPN enters and leaves through the zone of its `st0` interface. Two versions are compared policy by policy by name.
- **Junos show commands** (#57): `show version`, `show chassis hardware`, `show interfaces terse`, `show route`, `show security ipsec security-associations detail`, `show bgp summary`, `show lldp neighbors` and `show arp` go with their SRX and add the model, the state of the ports and tunnels, the routing table and the neighbors.
- **Flow lookup**: when a destination NAT also changes the port, the result shows the new port and matches the services of the rules against it.
- **Examples** (#57): branch 7 with a Juniper SRX, linked to the head office by a tunnel on `st0`.

## [0.17.0] - 2026-12-18

### New
- **Sites on the customer's map** (#56): the Sites button chooses which sites to see. A hidden site disappears with its links, and a notice under the map says how many links are left out; a closed site becomes a single box with the number of devices and problems, and the links towards the other sites start from it, with their details and problems as before. A site is also closed from its box on the map and opened again with a double click. The choice is saved in the browser for each customer, and a site opens by itself when a link, a problem or a path goes through it.
- **A page for every site** (#56), opened from the name of the site in the list on the left, from its box on the map or from the Sites button, with four tabs: the map of the site on its own, with the same positions as on the customer's map and the other sites it talks to as closed boxes; the racks of the site; the hardware; and the problems of the site.
- **Hardware of a site** (#56): devices, nodes added by hand and generic rack items with type, model, system, rack, note and problems. Devices are ticked and moved together to another site, a node without a config is added already in the site, and devices without a site are listed at the top to assign them. A device moved to another site that is still in a rack of its old site is reported, in the hardware and in the racks, with buttons to take it out of the rack or bring it back.

### Fixed
- On the map, a node no longer flickers after a click, and the nodes placed around a site no longer overlap (#56).

## [0.16.0] - 2026-12-08

### New
- **Sophos Firewall** (#54): the `Entities.xml` of the export (Backup & firmware → Import export), on its own or in the .tar of the export, is read with zones, ports, VLANs, LAGs, aliases, static routes and the gateway of the WAN, the network and user firewall rules in the order Sophos evaluates them with the rule groups as sections, the NAT rules with their name, interfaces and linked firewall rule, objects, services and site-to-site IPsec VPNs. The button of a rule selects exactly its element in the XML. WAF rules and SD-WAN routes are shown as not interpreted.
- **Flow lookup, cleanup and comparison on Sophos Firewall** (#54): the lookup applies the DNAT first, then the firewall rules on the original destination and on the zone after the DNAT, down to the implicit drop, then the source NAT (MASQ, an address, no NAT), with one NAT rule per flow and linked NAT rules applying only to the traffic of their rule. The traffic of the IPsec VPNs is in the VPN zone, also in the path between the sites. Shadowed rules and unused objects are found as on the other firewalls; two versions are compared rule by rule.
- **NAT tab**: the rules show their name, when they have one, and every inbound and outbound interface; the Excel export follows.
- **Examples** (#54): branch 6 with a Sophos Firewall, linked to the head office by a static tunnel.

## [0.15.1] - 2026-12-07

### Fixed
- **FortiGate configurations copied from a terminal** (#50): when an SSH session cut the long lines at the width of the window, a cut right after a `\` in a replacement message made the app lose whole blocks that followed: IPsec tunnels, SD-WAN, policies or address objects, so that on the map the BGP sessions between hub and branches were there but their tunnels and ADVPN were not. The cut lines are now read together with the lines that continue them, also the `set member` lists, keys and comments cut in two, and the config view points out the first place where this happened. The file itself is never changed.
## [0.15.0] - 2026-12-07

### New
- **Check Point** (#49): the configuration of a Gaia gateway (`show configuration`) is read with interfaces, VLANs, bonds, aliases, static routes, BGP and OSPF; the policy exported to JSON by ShowPolicyPackage or `mgmt_cli` (loose files or the tar.gz) is a new kind of file, **policy**, that goes with the gateway it names by itself, or with the hostname written by hand. The gateway gets the access rules of its "Install On" in their ordered and inline layers, numbered as in SmartConsole (6.1, 6.2) and with their sections, the NAT tab with the automatic NAT of the objects between the manual rules, the objects, and the VPN communities as tunnels. The source button of a rule opens the JSON file and selects exactly the rule, also in a file that is a single line.
- **Flow lookup, cleanup and comparison on Check Point** (#49): the lookup goes through the ordered layers one after the other, opens the inline layers with their cleanup rule, checks the VPN column against the communities and follows the static and hide NAT; across the sites, the communities are tunnels like the others. The cleanup works layer by layer and shows the numbers of the rules; two versions of the policy are compared rule by rule by UID.
- **Examples** (#49): branch 5 with a Check Point gateway, its Gaia configuration and its policy package, linked to the head office by a star community.

### Fixed
- The detection panel no longer says that the Cisco ASA is recognized but not read yet (#49).

## [0.14.0] - 2026-12-07

### New
- **Cisco ASA** (#47): the configuration of an ASA (9.x) is read with the views of a FortiGate: interfaces with nameif and security level, the access lists applied with `access-group` as rules in the order the ASA evaluates them (inbound, global, outbound), each with its access list and its line, objects and groups (the addresses written in the rules are not listed as objects), routing, and IPsec VPN from crypto maps and VTIs. A new **NAT** tab lists the twice NAT and object NAT rules in their real order (manual, automatic, after-auto), with the source and destination before and after; the Excel export has them too.
- **Flow lookup on the ASA** (#47): the un-NAT of the destination, the inbound and global access lists, the security levels when the ingress interface has no access list (with `same-security-traffic` for equal levels), the outbound access list and the source NAT (PAT on the interface, static and identity NAT). Across the sites, the flow goes through the crypto maps of the ASA as tunnels.
- **Cleanup and comparison of the ASA** (#47): shadowed, redundant and partly covered rules, unused and duplicate objects, as on a FortiGate; two versions of an ASA are compared rule by rule and NAT rule by NAT rule.
- **Shows of the ASA** (#47): `show version`, `show interface ip brief`, `show route` and `show crypto ipsec sa`. On the map, the tunnel between an ASA and a FortiGate is verified like the others, proposal by proposal.
- **Fronts of the ASA and the Firepower** (#47): the ASA 5500 and 5500-X and the Firepower 1000 to 4200 of the NetBox devicetype-library are in the racks.
- **Examples** (#47): branch 4 with an ASA 5508-X and its session log, linked to the head office by a static tunnel.

## [0.13.0] - 2026-12-05

### New
- **Fronts of the models** (#43): in the racks, a device whose model is in the [NetBox devicetype-library](https://github.com/netbox-community/devicetype-library) (FortiGate, FortiWiFi, FortiSwitch, Catalyst 2960X, 3850, 9200 and 9300, Cisco Small Business 250, 350, 550X, 1200 and 1300) has every port of its model, also those its configuration does not use, with the SFP and QSFP cages, the management port and the console apart; the side panel names the model used. Its height comes from the library too. The ports of the configuration that the model does not have are reported, because they usually mean a wrong model; those of the network modules are not. The data of the library (CC0) is in the app: nothing is downloaded. Models not in the library keep the front drawn from the configuration.

## [0.12.0] - 2026-12-04

### New
- **FortiSwitch read on the switch itself** (#41): the configuration of a FortiSwitch (FortiSwitchOS 7.6 and later) is read like the other switches: ports with their VLANs, PoE and state, trunks (also MCLAG and FortiLink), VLANs, system interfaces and static routes. A standalone FortiSwitch has the views of a switch and its place on the map, with its cables from the port descriptions and LLDP. The factory address of the management port (192.168.1.99), the same on every FortiSwitch, is never a duplicate address.
- **Shows of the FortiSwitch** (#41): from the switch, port state, MAC table, LLDP neighbours and PoE (`diagnose switch physical-ports summary`, `diagnose switch mac-address list`, `get switch lldp neighbors-summary` and `neighbors-detail`, `get switch poe inline-status`); from the FortiGate, LLDP neighbours and PoE of every managed switch (`diagnose switch-controller switch-info lldp` and `poe`). The shows taken on a managed switch go with it, by hostname or serial number. Their formats still have to be checked against real outputs.
- **The same FortiSwitch from two sources** (#41): the configuration taken on a managed switch joins the switch of the FortiGate, which stays the main source: the switch adds its version, management address and system interfaces, and its page opens the file. The ports the FortiGate and the switch set differently (VLANs, port up or down) are new problems of the consistency checks, with the lines of both files.
- **Examples** (#41): FSW-DC-01, a standalone FortiSwitch in the datacenter with its shows, the configuration of FSW-CAMPUS-01 with two differences from its FortiGate, and a session on FSW-CAMPUS-02.

### Upgrade notes
- In the example client, the node added by hand in the datacenter is now the out-of-band management switch on the `mgmt` port of FGT-DC, because the datacenter switch on `x1` is a device of the client (#41).

## [0.11.0] - 2026-12-04

### New
- **Sockets of the patch panels** (#32): every socket of a patch panel in a rack is linked to a port of a switch, or marked free, with a name and a note; a click on a socket opens it, and the sockets are drawn linked (with the colour of the VLAN of the port), free or still to survey. The app proposes the port from the descriptions of the ports (the name of the socket, the panel and its number, the same number at the end) or from the order with the nearest switch in the rack, never without a confirmation, one by one or all together; any port of the client can be chosen by hand. For the port you see what the shows see: VLAN, state, MAC addresses with their IP, LLDP/CDP neighbours and PoE. The sockets are named in sequence, and two sockets on the same port or a port that is not there are reported; the title of a port in the rack names its socket. Everything is kept in `rack.json`, in the client. This closes phase 3 (#20).
- **Examples** (#32): two patch panels of the example client, on the first floor of the head office and in branch 1, are partly surveyed.

## [0.10.0] - 2026-12-04

### New
- **Racks of the client** (#31): a new Racks view, in the list on the left, shows for every site one rack or more, with the devices of the client (also the FortiSwitches managed by the FortiGate, one item per member of a stack) and generic items: patch panels with 24 or 48 sockets, cable managers, shelves, UPS, PDU and blank panels, each in its units and never on top of another one. The fronts are drawn from the ports of the configuration, with the colours of the VLANs as on the port panel, PoE, ports off and trunks; a click on a port opens the device on that port. Items are added in a free unit, moved by dragging them or with the arrow keys, and changed or removed in the side panel; the units of the typical models come from a table, the others are entered by hand. A device that is no longer among the configurations keeps its place and is reported. Every rack exports as a PNG or SVG picture.
- **Racks in the archive** (#31): the racks are kept in `rack.json`, next to the map of the client, checked field by field by the server and written safely; they go in the exported client with their sha256 and come back with it, and clients exported before still import. Without a client open they stay in the tab and go into the client with the files.
- **Examples** (#31): the example client has three racks, in the head office and in branch 1, with a device that is no longer there on purpose.

## [0.9.0] - 2026-12-04

### New
- **Documentation in English**: README and docs in English and Italian, with a banner, a new logo and the screenshots in both languages (#23).
- **Flow across the sites** (#30): "Try a flow across the sites", on the map and in the VPN view of the client, follows a flow from one device to the next along the links of the map, up to the device that has the destination, and then its answer back. Every step shows the lookup of the device (policies of the FortiGate, ACLs and policy routing of the switch), the way out, the link taken and the device on the other side, with the detail that opens the rules at their lines. FortiGates let the answer through with the session of the way there, only on the interface the way there went out of; switches check their ACLs again, where `established` matches only answers. The reverse path check of FortiOS, source NAT and VIPs are followed. With more than one way (SD-WAN members, equal routes, ADVPN shortcut or through the hub) all are shown, grouped by outcome: passes and comes back, passes but does not come back, blocked, leaves the client, cannot be followed to the end. The lookup stops and says why at Internet, outside the client, when the next device cannot be known offline, or on a loop. The chosen way is lit on the map.
- **Examples** (#30): flows across the sites with their expected answers; the sample head office and datacenter have the policies and the route of the static tunnel between them, and the example client was rebuilt.

### Fixed
- **FortiGate routing table** (#30): a static route to an interface, shown as `[10/0] is directly connected`, is now read from the shows.

## [0.8.0] - 2026-12-01

### New
- **Version comparison** (#29): a device with two versions or more has a Compare tab. In meaning, it lists the elements added, removed and changed (policies, also moved in the order, objects, ports, VLANs, routes, tunnels, ACLs entry by entry…), field by field with the value before and after, the lines of both versions and Excel export; in text, the two configurations side by side, with only the parts that change and buttons to go from one difference to the next. The configurations are only read, never changed.

## [0.7.0] - 2026-11-30

### New
- **License**: Network Config Viewer is released under the [AGPL-3.0](LICENSE); versions up to 0.6.0 stay under MIT (#22).
- **Cleanup tab** (#20): every FortiGate, and every switch with ACLs or object groups, has a Cleanup tab listing what can be tidied up, with severity, the reason, what to do and the lines of the config, filters by severity and problem, and Excel export. Each item opens the policy or ACL in its own view.
- **Shadowed, redundant and partly covered rules** (#20): policies and ACL entries that earlier rules cover completely, also several rules together (an error when the action differs); policies that a later rule with the same effect makes useless; rules crossed by an earlier rule with another action. A rule with FQDNs, users, Internet Services, schedules or options such as `established` is never said to cover another one, and the report says how many rules it could not judge.
- **Unused and duplicated objects** (#20): objects nothing uses (searched in the whole config, also in sections the app does not read), objects with the same value under different names, empty groups or groups with undefined members, unused ACLs, undefined names used by policies.
- **Marks on the rules** (#20): shadowed, redundant and partly covered policies and ACL entries are marked in their views, with the rule that covers them; "Only with warnings" keeps these policies too.
- **Examples** (#20): the sample datacenter and core switch have a case for each cleanup check, and the example client was rebuilt.

## [0.6.0] - 2026-11-30

### Aggiunto

- Policy lookup sul singolo apparato, prima parte della fase 3 ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)):
  - "Prova un flusso" nella vista delle policy dei FortiGate e in quella delle ACL degli switch: IP sorgente e destinazione, protocollo, porta e, se si conoscono, porta sorgente e interfacce;
  - FortiGate: interfaccia d'ingresso dalla rotta verso la sorgente, VIP con la nuova destinazione e la nuova porta, interfaccia d'uscita da policy route, regole SD-WAN e rotte (dalla tabella degli show, se c'è, altrimenti dalla config), policy nell'ordine reale fino a quella che decide, con il motivo per ogni policy prima; anche zone con intrazone allow, policy implicita, indirizzi del FortiGate, blackhole e destinazioni senza rotta;
  - switch Cisco IOS/IOS-XE e Small Business: le ACL in ingresso e in uscita sul percorso, dopo il policy routing, voce per voce con object-group, porte per nome, ICMP ed `established`, fino al deny implicito; lo stesso flusso su una sola ACL, anche di VTY, SNMP e accesso di gestione;
  - quello che offline non si conosce (FQDN, indirizzi per paese, utenti, Internet Service, orari, rotte dinamiche senza la tabella degli show) non decide mai: la regola è "forse" e la risposta "da verificare", con le note che spiegano perché;
  - nella tabella delle policy e delle voci il flusso segna la regola che decide e lascia in secondo piano quelle dopo.
- Il driver FortiOS legge `central-nat` delle VDOM e `match-vip` delle policy ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)).
- Flussi di prova sugli esempi con le risposte attese in `samples/expected-analysis.json`, tra cui gli ospiti della sede verso Internet, bloccati perché la policy route li manda su wan2 e la policy permette solo wan1 ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)).
- Test del lookup nel core e nel browser; screenshot del lookup in chiaro e scuro ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)).

### Modificato

- Studio e README con la fase 3 divisa in sei parti, le decisioni prese e il policy lookup; screenshot delle policy rifatto ([#20](https://github.com/TehMaat/Network-Config-Viewer/issues/20)).

## [0.5.0] - 2026-11-22

### Aggiunto

- FortiSwitch e FortiAP gestiti dal FortiGate, quarta e ultima parte della fase 2 ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)):
  - il driver FortiOS legge gli switch gestiti (porte, VLAN, PoE, porte spente, trunk, ICL, FortiLink e trunk MCLAG) e il wireless controller (SSID con sicurezza, server RADIUS, VLAN e traffico; profili degli access point con le radio; access point), con le righe d'origine e la copertura;
  - nel FortiGate, la scheda FortiSwitch con gli switch gestiti, il loro stato e la coppia MCLAG, e la scheda Wi-Fi con SSID, access point e profili. La chiave degli SSID non è in nessuna vista;
  - ogni FortiSwitch gestito è un apparato con la sua pagina, sotto il suo FortiGate nell'elenco: riepilogo, porte e VLAN, con il gateway delle VLAN sul FortiGate attraverso la FortiLink. Ogni elemento apre le sue righe nella config del FortiGate;
  - dagli show del FortiGate, lo stato degli switch (`execute switch-controller get-conn-status`) e i MAC sulle loro porte (`diagnose switch-controller switch-info mac-table`), con il segno sulle porte configurate senza MAC. I formati sono sintetici, da verificare con un output reale;
  - sulla mappa, gli switch collegati al FortiGate con la FortiLink, verificata quando lo switch è su negli show; la coppia MCLAG affiancata, con l'ICL; i FortiAP come un gruppo sotto il FortiGate. Legenda, dettagli ed export in draw.io comprendono i nuovi collegamenti.
- Le VLAN del FortiGate hanno un colore, lo stesso delle porte dei FortiSwitch che gestisce ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Nel campus degli esempi, la coppia MCLAG con ICL, FortiLink e trunk verso le aule, e lo show del FortiGate con lo stato e i MAC degli switch, anche nel cliente di esempio ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Test del driver, della correlazione e nel browser per FortiSwitch, FortiAP, coppia MCLAG e mappa, anche nel test di riservatezza; screenshot di un FortiSwitch gestito in chiaro e scuro ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).

### Modificato

- Sulla mappa due apparati alla stessa altezza collegati tra loro restano affiancati, i testi troppo lunghi dei riquadri finiscono con i puntini invece di uscire, e i nodi fuori dal cliente sono un po' più larghi, così le loro etichette stanno dentro ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Lo script del cliente di esempio aggiunge in coda gli esempi nuovi ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Cliente di esempio e screenshot rifatti; studio e README con i FortiSwitch e i FortiAP gestiti e la fase 2 completa ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).

## [0.4.0] - 2026-11-22

### Aggiunto

- Modifiche a mano della mappa, terza parte della fase 2 ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)):
  - apparati e nodi si trascinano, e la posizione resta; "Disposizione automatica" torna alla disposizione proposta;
  - nodi aggiunti a mano, fuori dal cliente (un router del provider, un NAS), e collegamenti a mano da porta a porta: cavi, LAG e WAN private, anche verso quei nodi, con una nota; i collegamenti a mano si controllano come gli altri;
  - collegamenti dedotti confermati, scartati e ripristinati, o corretti con un collegamento a mano che ne prende il posto;
  - siti rinominati e uniti, e apparati spostati in un altro sito, prima dei controlli;
  - un collegamento a mano verso un apparato che non è più nel cliente resta, con un nodo e un problema che lo dicono;
  - le modifiche restano nel cliente, in `map.json` accanto a `client.json`, leggibile a mano; senza un cliente aperto restano nella scheda, con un avviso, e vanno nel cliente con i file.
- Due richieste del server per leggere e scrivere la mappa del cliente, con le protezioni delle altre: intestazione dell'app, nomi del server, limite di 2 MB, controllo di ogni campo, scrittura atomica. L'export del cliente comprende la mappa, con lo sha256; i clienti esportati prima si importano ancora ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Export della mappa in draw.io, scritto nel progetto, e come immagine PNG e SVG con html-to-image 1.11.13 (MIT), caricato solo all'export ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Mappa del cliente di esempio con due nodi e tre collegamenti a mano, uno verso uno switch che non c'è più, e un LAG confermato: `samples/mappa-esempio.json`, anche nel cliente di esempio ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Script `scripts/example-client.mjs` che rifà il cliente di esempio dagli esempi e dalla sua mappa, e un test che controlla che lo zip resti uguale agli esempi ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Test delle modifiche a mano nel core, del server per la mappa e nel browser (anche dopo il riavvio del container e nel test di riservatezza, con gli export); screenshot della mappa con i collegamenti a mano in chiaro e scuro ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).

### Modificato

- I cavi confermati o aggiunti a mano non danno più l'informazione "LLDP e CDP spenti": li ha visti qualcuno ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Cliente di esempio e screenshot rifatti; studio e README con le modifiche a mano e l'export ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).

### Corretto

- Il test nel browser del cliente con 150 apparati aspetta fino a 60 secondi il caricamento dei file, che non è quello che misura: su Firefox, nella CI, ne servono circa 20 e a volte falliva. Per questo la v0.2.0 non è stata rilasciata ([#18](https://github.com/TehMaat/Network-Config-Viewer/pull/18)).

## [0.3.0] - 2026-11-22

### Aggiunto

- Controlli di coerenza tra gli apparati di un cliente, seconda parte della fase 2 ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)):
  - in `packages/core`, dopo la correlazione: tunnel IPsec (tunnel che dall'altro lato non c'è, versione IKE, modalità, autenticazione, proposte e gruppi DH di fase 1 e 2, selettori speculari, PFS, ruoli ADVPN), sessioni BGP (AS, neighbor dall'altro lato, sessione giù con il tunnel che la porta), trunk (modalità, VLAN nativa e permesse, anche le VLAN del FortiGate), LAG (da un lato solo, protocolli incompatibili, numero di porte), MTU, OSPF (area, interfaccia passiva), IP duplicati e subnet sovrapposte tra siti, rotte annunciate in BGP che mancano negli show, descrizioni in contrasto con LLDP e CDP, porte con LLDP e CDP spenti, ADVPN (policy dell'hub e delle filiali, next hop e route reflector);
  - tre gravità, errore, avviso e informazione; un valore che viene da un default non confermato dà un avviso "da verificare", mai un errore;
  - ogni problema con il perché, come sistemarlo e le righe di config e show dei due lati, in italiano e in inglese;
  - sulla mappa un segno con il numero dei problemi sugli apparati e sui collegamenti, nel colore del più grave; sotto la mappa l'elenco dei problemi con filtro ed export Excel, che porta al collegamento o all'apparato; nel dettaglio dei collegamenti i valori che non tornano colorati e l'elenco dei problemi;
  - nel riepilogo di ogni apparato i suoi problemi, con il pulsante che li apre sulla mappa; nell'elenco a sinistra un pallino sugli apparati con problemi.
- Vista VPN del cliente: tutti i tunnel IPsec e le scorciatoie ADVPN, con i due estremi, il tipo, lo stato e l'esito del confronto; per ADVPN ruoli, controlli e, per ogni coppia di filiali, scorciatoia attiva, possibile o non possibile, e perché ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Gateway delle VLAN su un altro apparato: la vista VLAN di uno switch segue la VLAN lungo cavi e LAG fino alla SVI o alla sotto-interfaccia del FortiGate che fa da gateway, con il percorso e il pulsante che apre l'apparato ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Lettura di LLDP e CDP accesi o spenti, in generale e su ogni porta (Cisco IOS e Small Business, FortiOS), e dei parametri di fase 1 dei tunnel FortiOS che servono al confronto: modalità, autenticazione, local-id e peer-id, network-id, NAT traversal e durata della chiave ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Un problema voluto per ogni controllo negli esempi, descritto in `samples/README.md`; problemi e coppie ADVPN attesi in `samples/expected-links.json`, verificati dai test ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Test di ogni controllo su casi sintetici, test nel browser dei problemi, della vista VPN e del gateway delle VLAN, anche nel test di riservatezza; screenshot della vista VPN in chiaro e scuro ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).

### Modificato

- Il dettaglio di un tunnel IPsec mostra anche modalità, autenticazione, local-id e peer-id, network-id, NAT traversal e durata della chiave, con i default indicati; quello di un cavo mostra l'MTU di default quando l'altro lato ne ha una diversa ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- La colonna del gateway nella vista VLAN degli switch si chiama "Gateway", perché ora può stare anche su un altro apparato ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Cliente di esempio, risultati attesi e screenshot rifatti con gli esempi aggiornati; studio e README con i controlli, la vista VPN e il gateway delle VLAN ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).

## [0.2.0] - 2026-11-21

### Aggiunto

- Mappa dell'infrastruttura del cliente, prima parte della fase 2 ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)):
  - correlazione degli apparati in `packages/core`, senza dipendenze dal browser: cavi e LAG dai vicini LLDP e CDP e dalle descrizioni delle porte, subnet condivise e segmenti, uscite Internet, tunnel IPsec (statici, verso hub dial-up e per nome DDNS), overlay SD-WAN, sessioni BGP (anche nei `neighbor-range` dell'hub) con il tunnel che le porta, adiacenze OSPF e scorciatoie ADVPN dagli show; ogni collegamento dice se è verificato da uno show o dedotto dalla config, con le righe dei due lati;
  - nodi fuori dal cliente: Internet, i provider dei peer BGP esterni, i peer IPsec e i vicini LLDP o CDP non caricati;
  - siti proposti dalla location SNMP, dal codice nell'hostname e dai cavi;
  - mappa con siti, livelli che si accendono e si spengono, disposizione automatica e zoom, fatta con React Flow e dagre (MIT), caricati solo quando si apre la mappa;
  - dettaglio di ogni collegamento con i due lati affiancati, parametro per parametro, la fonte e i pulsanti che aprono la config o lo show alla riga; dettaglio di ogni apparato con l'accesso alle sue viste;
  - stato reale dagli show sui due lati: porte, tunnel (anche le istanze dial-up dell'hub), sessioni BGP con i prefissi, health check SD-WAN; in rosso i collegamenti giù;
  - elenco dei collegamenti con filtro ed export Excel;
  - nell'elenco a sinistra la mappa e gli apparati raggruppati per sito; nelle viste dell'apparato, l'altro estremo di porte, tunnel e sessioni BGP apre l'altro apparato;
  - lettura della location SNMP (Cisco e FortiOS) e dei nomi DDNS dei FortiGate.
- Esempi coerenti tra loro per la mappa: tunnel statico tra sede e datacenter, BGP del campus sull'overlay, uplink di SW-HQ-ACC3 verso il centro stella, vicino LLDP in filiale 1, scorciatoia ADVPN tra filiale 1 e filiale 2; collegamenti attesi in `samples/expected-links.json`, verificati dai test ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Test della correlazione sugli esempi e su casi sintetici, con un cliente di 150 apparati; test della mappa nel browser e nel test di riservatezza ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).

### Modificato

- Cliente di esempio, riassunti attesi dei modelli e screenshot rifatti con gli esempi aggiornati; nuovo screenshot della mappa in chiaro e scuro ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).
- Studio e README: correlazione, siti, mappa e decisioni sul resto della fase 2; roadmap della fase 2 in quattro parti ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).

### Corretto

- Il server accetta anche `[::1]`: ora lo dicono lo studio, il README e il messaggio d'errore del server ([#15](https://github.com/TehMaat/Network-Config-Viewer/issues/15)).

## [0.1.0] - 2026-11-21

### Aggiunto

- Rilascio automatico: quando una pull request è unita su `main` e i test sono verdi, la CI crea il tag `vX.Y.Z` e la release su GitHub con le note della versione, prese dal registro con `scripts/release-notes.mjs` ([#13](https://github.com/TehMaat/Network-Config-Viewer/issues/13)).
- Regole di lavoro in `CLAUDE.md`: analisi e issue prima di ogni modifica, lavoro solo dopo l'okay, registro delle modifiche, documentazione sempre aggiornata, versioning e riservatezza dei dati ([#2](https://github.com/TehMaat/Network-Config-Viewer/issues/2)).
- Questo registro delle modifiche ([#2](https://github.com/TehMaat/Network-Config-Viewer/issues/2)).
- Prima versione dell'app, fase 0 della roadmap ([#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4)):
  - caricamento di più file, anche in archivi zip, tar, tar.gz e gz annidati, con i file illeggibili segnalati (binari, vuoti, archivi danneggiati o protetti da password, backup FortiGate cifrati);
  - riconoscimento di marca, sistema operativo, versione, modello, hostname, stack e VDOM, con la riga da cui viene ogni dato e la correzione a mano. Riconosciuti FortiOS, FortiSwitchOS, Cisco IOS, IOS-XE e Small Business e gli output dei comandi show; Cisco NX-OS e ASA riconosciuti ma non ancora letti;
  - parser generici per le sintassi a indentazione e `config / edit / set / next / end`;
  - vista della config originale con evidenziazione, blocchi piegabili, ricerca e struttura navigabile; copia e download identici al file;
  - interfaccia in italiano e inglese.
- Avvio in locale con Docker (`docker compose up -d`): solo nginx senza privilegi con i file statici, porta aperta solo verso il PC, Content Security Policy che blocca i collegamenti ad altri siti ([#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4)).
- Config di esempio sintetiche: FortiOS 7.0, 7.2, 7.4, 7.6 e 8.0, Catalyst 2960, 3850, 9200 e 9300, Cisco SG350, CBS350 e Catalyst 1300, output di comandi show ([#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4)).
- Test automatici su GitHub Actions a ogni pull request: lint, tipi, formattazione, test unitari, build, immagine Docker e test nel browser sul container ([#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4)).
- Scelta del tema nell'intestazione: chiaro, scuro o come il sistema, con la scelta salvata nel browser e applicata già all'avvio, senza lampi del tema sbagliato ([#7](https://github.com/TehMaat/Network-Config-Viewer/issues/7)).
- Fase 1, lettura degli switch Cisco ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)):
  - modello neutro degli apparati, in cui ogni elemento ricorda le righe della config da cui viene;
  - driver per Cisco IOS, IOS-XE e Small Business: interfacce, VLAN, trunk, modalità `general`, port-channel, stack e posizione delle porte, SVI, PoE, 802.1X e MAB, port security, VLAN voce, ACL e object-group con i punti in cui sono applicate (interfacce, VTY, SNMP, route-map, accesso di gestione), rotte statiche, policy route, OSPF, BGP, route-map e prefix-list;
  - valori di default per marca indicati come tali, con quelli ancora incerti dei Small Business segnati "da verificare"; avviso quando le VLAN non sono nella config per via del VTP;
  - ogni riga classificata come compresa, ignorata di proposito o sconosciuta, con la copertura e l'elenco delle sezioni non interpretate;
  - nomi nella config collegati alla loro definizione (VLAN, ACL, object-group, interfacce, route-map, prefix-list, peer-group).
  - viste di ogni switch: riepilogo con la copertura e le sezioni non interpretate; pannello delle porte di ogni membro dello stack, con colori per VLAN, trunk a strisce, porte spente, L3, PoE, 802.1X/MAB, VLAN voce e port-channel, filtro per VLAN e dettaglio della porta; VLAN con porte e gateway; ACL con la ricerca per IP anche tramite subnet, object-group e any; routing con le rotte ricavate dalla config, OSPF, BGP, policy route, route-map e prefix-list;
  - config collegata: righe non interpretate evidenziate, nomi cliccabili verso la definizione con "Torna indietro", e da ogni elemento delle viste si salta alle sue righe;
  - tabelle con ordinamento, filtro e righe virtualizzate, con TanStack Table e TanStack Virtual (licenza MIT).
- Fase 1, lettura dei FortiGate ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)):
  - driver FortiOS 7.0–8.0, con le VDOM come contesti separati: interfacce (fisiche, aggregate, VLAN, tunnel, VDOM link, switch hardware), zone, indirizzi, gruppi con esclusioni, servizi, VIP, IP pool, policy nell'ordine reale di valutazione, rotte statiche anche verso le zone SD-WAN, policy route, BGP con gruppi e range dinamici, OSPF, route-map, prefix-list, VPN IPsec con fase 1 e fase 2 e ruolo ADVPN, SD-WAN con zone, membri, health check, SLA e regole;
  - valori di default di FortiOS indicati come tali; quelli incerti (versione IKE, proposte, gruppi DH) segnati "da verificare";
  - oggetti predefiniti (all, ALL, HTTP, HTTPS, DNS…) aggiunti quando le policy li usano;
  - avvisi sulle policy disattivate, senza log, che permettono tutto o che aprono servizi di gestione a qualsiasi sorgente;
  - certificati e messaggi sostitutivi ignorati di proposito nella copertura;
  - viste di ogni FortiGate, con la scelta della VDOM: riepilogo, interfacce e zone, VLAN, policy (lista unica o per coppia di interfacce, ricerca per IP tramite indirizzi, subnet, gruppi, VIP e all, oggetti espansi fino agli IP, avvisi), oggetti con "dove è usato", routing, VPN IPsec, SD-WAN con la regola implicita;
  - test con una config da 10.000 policy: la tabella resta fluida durante lo scorrimento.
- Fase 1, comandi show e stato reale ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)):
  - lettura degli output da file singoli e da log di sessione, divisi per prompt (anche dentro le VDOM del FortiGate) o, senza prompt, dalla forma dell'output; comandi riconosciuti anche abbreviati, come `sh int status`;
  - lettori per Cisco IOS e IOS-XE (`show version`, `show inventory`, `show interfaces status`, `show vlan brief`, `show etherchannel summary`, `show cdp neighbors detail`, `show lldp neighbors detail`, `show mac address-table`, `show ip arp`, `show power inline`), per i formati dei Cisco Small Business (`show interfaces status`, `show vlan`, `show lldp neighbors`, `show mac address-table`, `show power inline`) e per FortiOS (`get system status`, `get system interface physical`, `get vpn ipsec tunnel summary`, `diagnose vpn ike gateway list`, `get router info routing-table all`, `get router info bgp summary`, `diagnose sys sdwan health-check` e `service`);
  - ogni file di show va con il suo apparato: per hostname, poi per numero di serie, poi per nome del file; l'hostname corretto a mano sposta il file su un altro apparato;
  - stato reale nelle viste, con ogni dato che rimanda alla sua riga dello show: stato, velocità, vicini CDP e LLDP e PoE delle porte; IP di ogni MAC dalla tabella ARP dello stesso apparato; tunnel IPsec con le istanze dei dial-up; tabella di routing reale con la ricerca per IP; sessioni BGP; health check SD-WAN e membro in uso per ogni regola; nomi delle VLAN tenute dal VTP;
  - MAC su ogni porta configurata, secondo la [#6](https://github.com/TehMaat/Network-Config-Viewer/issues/6): indirizzi con VLAN e tipo (dinamico, statico, sticky dalla port security), MAC dei port-channel attribuiti al port-channel e non ai membri, elenco a richiesta sui trunk con molti MAC, segno sul frontale e un solo avviso per apparato per le porte configurate senza MAC e per la tabella MAC non caricata;
  - log di sessione di esempio, sintetici e coerenti con le config: SW-HQ-CORE, SW-BR1-ACC (con fine riga Windows), SW-BR3-ACC (Small Business), FGT-HQ (con le VDOM) e FGT-BR1.
- Fase 1, archivio dei clienti ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)):
  - clienti gestiti dall'app: si creano, si aprono, si rinominano, si chiudono e si eliminano; i file caricati con un cliente aperto, anche dentro archivi, si salvano nel suo archivio così come sono, una sola volta anche se caricati di nuovo;
  - archivio su disco nel volume Docker `ncv-data`, conservato dal nuovo server dell'app (`packages/server`, Node.js con Fastify): resta dopo il riavvio e l'aggiornamento del container e si vede da qualsiasi browser, anche dopo averlo pulito;
  - file raggruppati per apparato: config attuale, versioni precedenti e show. L'attuale è la più recente per la data scritta nella config, nel nome del file o del file stesso, oppure quella scelta a mano;
  - correzioni a mano e versione scelta salvate con il cliente;
  - esportazione di un cliente in un file zip, con i file originali e un indice leggibile, e importazione con il controllo byte per byte di ogni file;
  - file caricati senza cliente salvabili in un cliente nuovo o in uno esistente; riaperto da solo l'ultimo cliente usato nel browser;
  - esempi: versioni precedenti del 9300 di sede e del FortiGate della filiale 1, e il cliente di esempio `samples/cliente-esempio.zip` da importare;
  - test del server, dell'archivio nel browser e, in CI, dell'archivio dopo il riavvio del container.
- Fase 1, export Excel ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)):
  - per ogni apparato un file Excel con un foglio per vista e le stesse colonne delle tabelle dell'app: porte, VLAN, ACL, routing e MAC degli switch; interfacce e VLAN del FortiGate, e policy, oggetti, routing, VPN e SD-WAN di ogni VDOM; con gli show anche lo stato reale, il routing reale e il membro SD-WAN in uso;
  - su ogni tabella un pulsante che la esporta così come è filtrata e ordinata;
  - file creato nel browser con ExcelJS (MIT), caricato solo al primo export; i valori restano valori, senza formule.

### Modificato

- Versioning: ogni pull request è una versione, scelta da Claude secondo il Semantic Versioning, e unirla su `main` è l'okay al rilascio; con "non rilasciare" le voci restano in "Non rilasciato". Regole in `CLAUDE.md`, studio e README aggiornati ([#13](https://github.com/TehMaat/Network-Config-Viewer/issues/13)).
- La CI non annulla più un'esecuzione su `main` quando ne parte un'altra, così ogni versione unita viene rilasciata ([#13](https://github.com/TehMaat/Network-Config-Viewer/issues/13)).
- Screenshot della documentazione senza il numero di versione, che cambia a ogni rilascio ([#13](https://github.com/TehMaat/Network-Config-Viewer/issues/13)).
- Docker: il container contiene il server dell'app, senza privilegi di amministratore, al posto di nginx, con il volume dei dati in `compose.yaml`; le intestazioni di sicurezza vengono da un'unica fonte, usata anche dai test ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)).
- Test nel browser: girano sul server dell'app invece che su `vite preview`, e in CI anche su Firefox e WebKit; il test della copia verifica il testo anche nei browser che non lasciano leggere gli appunti ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)).
- Pagina iniziale con l'elenco dei clienti; testi sulla riservatezza della pagina iniziale e del README aggiornati con l'archivio sul PC ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)).
- Studio, README e screenshot aggiornati con l'archivio dei clienti; gli screenshot si fanno dal cliente di esempio ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)).
- Studio, README e screenshot aggiornati con i driver e le viste della fase 1 già unite: decisioni sull'archivio dei clienti, i browser, la copertura e i default; modello neutro realizzato; viste per apparato; roadmap della fase 1 con le parti fatte e quelle che mancano ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)).
- Config di esempio FortiGate arricchite con servizi personalizzati e gruppi di servizi, OSPF verso il centro stella, policy route, prefix-list e route-map per BGP, la VPN del campus e policy che fanno scattare gli avvisi ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)).
- Config di esempio Cisco arricchite con OSPF, policy route, ACL applicate a interfacce, VTY e SNMP, object-group, 802.1X e MAB, PoE, port security con MAC sticky, VTP in modalità server con le VLAN solo nello show e modalità `general` dei Small Business; per ogni config c'è il riassunto atteso del modello in `samples/expected-models.json`, verificato dai test ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)).
- Screenshot della documentazione rifatti con il nuovo selettore del tema, in tema chiaro e in tema scuro; il README mostra entrambi ([#7](https://github.com/TehMaat/Network-Config-Viewer/issues/7)).
- Intestazione più compatta sugli schermi stretti: il nome dell'app compare da 768 px e sotto i 576 px il pulsante "Aggiungi file" diventa un'icona ([#7](https://github.com/TehMaat/Network-Config-Viewer/issues/7)).
- README e studio rimandano alle regole di lavoro e al registro delle modifiche ([#2](https://github.com/TehMaat/Network-Config-Viewer/issues/2)).
- Studio: avvio solo in locale con Docker; Cisco Small Business tra le marche e nella fase 1; nuove decisioni su config 1:1, dati sintetici, config reali per lo sviluppo, strumenti e test automatici ([#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4)).
- README: cosa fa l'app, come avviarla con Docker, riservatezza e sviluppo ([#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4)).
- Regole di riservatezza in `CLAUDE.md`: nessuna repo con config dei clienti, documentazione e screenshot solo con dati sintetici, config mai modificate ([#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4)).
- Studio: ogni porta configurata degli switch riporta i MAC dei dispositivi collegati, letti da `show mac address-table`; lo strumento segnala le porte senza MAC e lo show mancante. Aggiornati decisioni, comandi show, modello dati, pannello porte, controlli di coerenza e roadmap ([#6](https://github.com/TehMaat/Network-Config-Viewer/issues/6)).
- Mockup: dettaglio della porta con gli indirizzi MAC (sintetici, intervallo di documentazione dell'RFC 7042), segno per le porte configurate senza MAC e nuovi avvisi; screenshot del mockup rifatti ([#6](https://github.com/TehMaat/Network-Config-Viewer/issues/6)).

### Rimosso

- Configurazione di nginx nella cartella `docker/`: la sostituisce il server dell'app ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)).
- Anonimizzatore dalla roadmap: le config restano sul PC e devono restare identiche all'originale ([#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4)).
- Pubblicazione su GitHub Pages e pacchetto offline: l'app si usa solo in locale, con Docker ([#4](https://github.com/TehMaat/Network-Config-Viewer/issues/4)).

### Sicurezza

- Protezioni del server dell'archivio: risponde solo a `localhost`, `127.0.0.1` e `[::1]`, contro il DNS rebinding; accetta modifiche solo con l'intestazione dell'app e mai da altri siti, senza permessi CORS; sceglie lui i nomi dei file sul disco; limiti di dimensione; container senza root e con il filesystem in sola lettura tranne il volume dei dati. Ogni protezione è verificata dai test e, in CI, sul container ([#10](https://github.com/TehMaat/Network-Config-Viewer/issues/10)).

## [0.0.1] - 2026-11-18

### Aggiunto

- Studio preliminare in `docs/STUDIO.md`: requisiti, architettura, viste, analisi, migrazioni, scelte tecniche e roadmap ([#1](https://github.com/TehMaat/Network-Config-Viewer/pull/1)).
- Mockup con dati di esempio in `docs/mockup/index.html` e screenshot in `docs/img/` ([#1](https://github.com/TehMaat/Network-Config-Viewer/pull/1)).
- Licenza MIT ([#1](https://github.com/TehMaat/Network-Config-Viewer/pull/1)).
