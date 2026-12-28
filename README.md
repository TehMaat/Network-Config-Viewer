<p align="right"><b>English</b> · <a href="README.it.md">Italiano</a></p>

<p align="center"><img src="docs/img/banner.en.jpg" alt="Network Config Viewer: a customer's network infrastructure from the configuration backups of its devices: views, map, VPN and analysis, all on your PC"></p>

<p align="center">
  <a href="https://github.com/TehMaat/Network-Config-Viewer/releases"><img src="https://img.shields.io/github/v/release/TehMaat/Network-Config-Viewer?label=version&color=b45309" alt="Version"></a>
  <a href="https://github.com/TehMaat/Network-Config-Viewer/actions/workflows/ci.yml"><img src="https://github.com/TehMaat/Network-Config-Viewer/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License AGPL-3.0"></a>
  <a href="docs/en/how-its-made.md"><img src="https://img.shields.io/badge/Full-Vibe%20Coded-8a2be2" alt="Full Vibe Coded"></a>
</p>

> [!NOTE]
> **Full Vibe Coded.** Network Config Viewer is written entirely with an AI coding assistant, directed and reviewed by its maintainer. [How it's made](docs/en/how-its-made.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/screenshot/en/fortigate-dark.png">
    <img src="docs/img/screenshot/en/fortigate-light.png" width="760" alt="The policies of a FortiGate with multiple VDOMs: searching an IP finds the rules through subnets, groups and VIPs, with the hits of each policy">
  </picture>
</p>

<sub>Screenshots with made-up data: customers, devices and addresses don't exist.</sub>

## What it does

It shows a customer's network infrastructure from the configuration backups of its devices. Everything runs on your PC: the configs are read in the browser, kept in the app's archive on your PC and never sent anywhere else.

- **Reads** configs and show outputs of FortiGate (FortiOS 7.0–8.0, VDOMs too), FortiSwitch (FortiSwitchOS 7.6+, standalone or managed), managed FortiAPs and FortiManager (policy packages, objects and templates), Cisco IOS and IOS-XE, Cisco Nexus (NX-OS, with vPC pairs), Aruba CX (AOS-CX, with VSX pairs), Aruba and ProCurve switches with ArubaOS-Switch, HPE FlexNetwork and FlexFabric switches with Comware, Aruba Instant access points and AOS 10 ones of Aruba Central, TP-Link JetStream and Ubiquiti EdgeSwitch switches, Cisco Small Business, Cisco ASA, Check Point (Gaia and policy in JSON), Sophos Firewall (Entities.xml), Juniper SRX (Junos `display set`), pfSense and OPNsense (config.xml), Ubiquiti EdgeRouter (EdgeOS, `set` commands or config.boot), UniFi gateways, switches and access points (the `.unf` backup of the Network application) and TP-Link Omada ones (from the controller), Cisco Meraki firewalls, switches and access points (from the Dashboard API), also from zip and tar archives and from SSH session logs.
- **Views for each device**: ports, VLANs, ACLs, policies in their real order with IP search, NAT rules, objects, routing, IPsec VPN, SD-WAN, always linked to the line of the original config.
- **Analysis**: try a flow on the policies and ACLs, and across the sites from one device to the next, there and back; cleanup report, comparison of two versions of the same device.
- **The whole customer**: infrastructure map with the problems found by comparing the devices, VPN view with ADVPN, manual corrections, export to draw.io, PNG, SVG and Excel; a report in one HTML page to hand over or to print as a PDF; sites to show, hide or close on the map, and a page for every site with its map, racks, hardware and problems; the racks of every site, with the fronts of the models of the NetBox devicetype-library or drawn from the ports, and the sockets of the patch panels linked to their ports, by hand, from a CSV or an Excel file, or read from NetBox with the racks.
- **Socket survey on a phone**: in front of the rack, one socket at a time; unplug a cable and the app finds the port that goes down.
- **Conversion to FortiGate**: an ASA, Check Point, Sophos, Juniper, pfSense, OPNsense, UniFi, Omada or Meraki firewall, or a FortiGate to refresh, rewritten for the chosen FortiGate, with interfaces, zones, objects, rules, NAT, routes, IPsec VPNs, BGP, OSPF, SD-WAN and admin access, also as FortiManager scripts; every element translated, to review or not supported with the reason, the verification that reads the config again and tries the same flows, the report in Excel and HTML.
- **Switch conversion**: a switch of any supported vendor, or several of them on one stack, rewritten for a Catalyst 9200/9300, an Aruba CX, a Meraki MS or a FortiSwitch, on its own or managed by a FortiGate, with the ports moved by dragging them on the fronts, vPC to VSX, and the new configuration read again and compared port by port.
- **Cabling plan**: the new switch in the place of the old one in the rack, with every socket of the patch panels on the port in front of it, or grouped by VLAN; crossings and cable lengths before and after, and sockets moved by dragging them.
- **Patch list and check after the change**: the list of the cables to move, rack by rack, as a PDF, in Excel and as a page for the phone with its ticks; then the `show` output of the new switch says, cable by cable, whether it is on the planned port.
- **For a team**, if you need it: the same app on a server in the company network, over HTTPS, with users, a code from the phone, roles and reserved customers; two people work on the same customer without overwriting each other, with the history of who changed what.
- **Reading from devices**: Cisco, Fortinet, HPE Aruba, Juniper, Check Point, pfSense, OPNsense, Ubiquiti and TP-Link devices can also be read over SSH, FortiGate and FortiManager, UniFi and TP-Link Omada (from the controller or the cloud), Cisco Meraki and Aruba Central with their API, from the PC or from the server, one or all together: config and show outputs arrive in the customer as a new version. It only reads, from a fixed list.
- **Never changes the configs**: they are copied or downloaded exactly as the file; a conversion is a new file. Passwords and keys are covered on the screen until you ask to see them.
- Interface in English and Italian, light or dark theme.

Every feature, view by view, is in [Usage](docs/en/usage.md).

## Quick start

You need Docker (Docker Desktop on Windows and macOS).

1. Get the code: `git clone https://github.com/TehMaat/Network-Config-Viewer.git`.
2. In the folder run `docker compose up -d`.
3. Open http://localhost:8080 and, to try it, import the example customer [`samples/cliente-esempio.zip`](samples/cliente-esempio.zip).

Updating, the port and the customer archive are in [Installation](docs/en/installation.md); to use it with colleagues, [Server for a team](docs/en/server.md).

## Documentation

| Looking for | Page |
|---|---|
| Docker, start, update, customer archive | [Installation](docs/en/installation.md) |
| The app on a company server, with users and roles | [Server for a team](docs/en/server.md) |
| A password on the customer archive and its copies | [Encryption of the archive](docs/en/encryption.md) |
| Reading the devices over SSH or with the API | [Reading from devices](docs/en/devices.md) |
| Taking racks and sockets from NetBox | [Reading from NetBox](docs/en/netbox.md) |
| Every feature, with screenshots | [Usage](docs/en/usage.md) |
| Where the configs go | [Privacy](docs/en/privacy.md) |
| Commands, code structure, tests | [Development](docs/en/development.md) |
| Requirements, architecture, roadmap | [Study](docs/STUDIO.md) (in Italian) |
| What's new in each version | [CHANGELOG.md](CHANGELOG.md) |

The full index is in [docs/en/README.md](docs/en/README.md).

## How it's made

Network Config Viewer is **Full Vibe Coded**: code, tests and documentation are written by an AI coding assistant (Claude Code), while a person decides what to do, tries it and approves it. Every change starts from an issue and arrives as a pull request, with automated tests, a version number and changelog notes; the rules for the AI are in [`CLAUDE.md`](CLAUDE.md). The details are in [How it's made](docs/en/how-its-made.md).

## License

[AGPL-3.0](LICENSE): you can use, study, change and share Network Config Viewer; if you distribute a changed version, or offer it as a service over a network, you share its source code under the same license. Versions up to 0.6.0 remain under the MIT license.
