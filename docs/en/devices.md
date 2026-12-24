# Reading from devices

[Italiano](../it/devices.md)

Instead of collecting configs and `show` outputs by hand, the app can log in to the devices over SSH, read them and save the result in the customer. It works on a PC and on the [server for a team](server.md): the connection starts from the container, so that computer must reach the devices, for example with the VPN of the customer on.

> [!IMPORTANT]
> The app uses **only commands that show things**, from a fixed list written in the code: it changes nothing on the devices, and nobody can make it run anything else. The other lines it types are only to get in (`enable`, entry 8 of the pfSense and OPNsense menu, `cli` or `clish` from the shell), to have the answer without pages, only for that session (`terminal length 0`, `no page` and the like), to move between the VDOMs of a FortiGate (`config global`, `end`) and to leave (`exit`).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/devices-dark.png">
    <img src="../img/screenshot/en/devices-light.png" width="720" alt="The list of devices to read: a core already read, a switch with its fingerprint to confirm and a firewall with a saved password">
  </picture>
</p>

## Which devices

| System | What it reads |
|---|---|
| Cisco IOS and IOS XE | `show running-config`, `version`, `inventory`, `interfaces status`, `vlan brief`, `etherchannel summary`, `cdp neighbors detail`, `lldp neighbors detail`, `mac address-table`, `ip arp`, `power inline`, `ip access-lists` |
| Cisco Nexus (NX-OS) | `show running-config`, `version`, `inventory`, `vpc`, `interface status`, `vlan brief`, `port-channel summary`, `cdp neighbors detail`, `lldp neighbors detail`, `mac address-table`, `ip arp vrf all` |
| Cisco Small Business | `show running-config`, `version`, `inventory`, `interfaces status`, `vlan`, `lldp neighbors`, `mac address-table`, `power inline` |
| Cisco ASA | `show running-config`, `version`, `interface ip brief`, `route`, `crypto ipsec sa`, `arp` |
| FortiGate | `show`, `get system status`, `system interface physical`, `vpn ipsec tunnel summary`, `router info routing-table all`, `router info bgp summary`, `diagnose vpn ike gateway list`, `sys sdwan health-check`, `sys sdwan service4`, and the state of the managed FortiSwitches (`switch-controller`) |
| FortiSwitch | `show`, `get system status`, `switch lldp neighbors-detail`, `switch poe inline-status`, `diagnose switch physical-ports summary`, `switch mac-address list` |
| Aruba CX | `show running-config`, `version`, `system`, `vsf`, `vsx brief`, `vsx status`, `interface brief`, `lacp interfaces`, `mac-address-table`, `arp all-vrfs`, `power-over-ethernet brief`, `lldp neighbor-info` |
| ArubaOS-Switch | `show running-config`, `version`, `system`, `vsf`, `stacking`, `interfaces brief`, `trunks`, `lacp`, `vlans`, `mac-address`, `arp`, `lldp info remote-device`, `power-over-ethernet brief`, `ip route` |
| Aruba Instant | `show running-config`, `version`, `aps`, `clients`, `clients wired`, `port status`, `arp`, `ip route` |
| HPE Comware | `display current-configuration`, `version`, `device manuinfo`, `irf`, `interface brief`, `link-aggregation verbose`, `vlan brief`, `mac-address`, `arp`, `lldp neighbor-information`, `poe interface`, `ip routing-table`, `bgp peer` |
| Juniper (Junos) | `show configuration \| display set`, `version`, `chassis hardware`, `interfaces terse`, `route`, `security ipsec security-associations detail`, `bgp summary`, `lldp neighbors`, `arp no-resolve` |
| Check Point (Gaia) | `show configuration`: only the gateway. The rules are on the management server: load them separately |
| pfSense, OPNsense | `cat /conf/config.xml`, `/etc/version` or `opnsense-version`, `ifconfig`, `netstat -rn -f inet`, `swanctl --list-sas`, `arp -an` |
| Ubiquiti EdgeRouter | `show configuration commands`, `version`, `interfaces`, `ip route`, `vpn ipsec sa`, `arp` |
| Ubiquiti EdgeSwitch | `show running-config`, `version`, `sysinfo`, `interfaces status all`, `vlan`, `mac-addr-table`, `arp`, `lldp remote-device all`, `port-channel all`, `poe status all`, `ip route` |
| UniFi gateway | `cat …/ubios-udapi-server.state`: only the state. The configuration is in the `.unf` backup, to load separately |
| TP-Link JetStream | `show running-config`, `system-info`, `interface status`, `vlan`, `etherchannel summary`, `mac address-table`, `arp`, `lldp neighbor-information interface`, `power inline information interface`, `ip route` |

A Sophos Firewall cannot be read this way, because it does not give its configuration in a terminal: export it instead. A command that the device does not have, or that the user may not run, is skipped and reported; without the configuration, instead, nothing is saved.

On a **FortiGate with more VDOMs** the config arrives whole, and the state is asked to each VDOM with `sudo <vdom> …`. It needs an administrator who sees them all: one of a single VDOM only reads that one.

> [!NOTE]
> The commands follow the documentation of the brands and the outputs the app already reads, but not all of them have been tried on real devices. If a reading fails, open an issue with the message, without any data of the customer.

## How to do it

1. Open the customer and choose *Read from devices…* from its menu.
2. Add the devices. The ones already loaded can be added all together, with the address written in their config: check it.
3. Type the user and the password, and the one of `enable` if your user does not already log in with every permission. They stay in the page while the customer is open.
4. Read a single device, or all of them.
5. The first time, the app shows the **fingerprint** of the SSH key of each device. Compare it with the real one and confirm: only then is the password sent.

Every reading is a new file of the customer, `<device>_<date>_<time>.txt`: a normal session log, with the config and the `show` outputs. It becomes the current version of the device; the previous ones stay, to compare them. The state shown in the views is the one of the last reading.

## Passwords

- A refused password is **not tried again**: neither on the same device nor on the others of the same reading, so that the account is not locked. This is why the first device is read alone and the others four at a time.
- If the fingerprint of a device changes, the app stops before sending the password. If you really replaced it, edit it and choose *Forget the confirmed fingerprint*.
- Use a read-only user that can see the configuration, if your system allows it.

### Saving them encrypted

By default passwords are typed every time. To save them you need a **key**, in a file outside the archive:

```bash
mkdir -p certs && openssl rand -base64 32 > certs/credentials.key
sudo chown 1000 certs/credentials.key && sudo chmod 400 certs/credentials.key
```

- **On the server for a team** add the line `NCV_CREDENTIALS_KEY=/certs/credentials.key` to the `.env` file and restart with `docker compose -f compose.server.yaml up -d`.
- **On a PC** create a file named `compose.override.yaml` next to `compose.yaml`, then run `docker compose up -d`:

  ```yaml
  services:
    app:
      environment:
        NCV_CREDENTIALS_KEY: /certs/credentials.key
      volumes:
        - ./certs:/certs:ro
  ```

The window then has the box *Save the password*. Each saved password:

- is encrypted (AES-256-GCM) and is good only for that device, at that address and with that fingerprint: if someone changes the address, it is not sent;
- cannot be seen again: the app only shows that it is there, and for which user;
- never goes in the zip of the customer or in the copy of the archive. After a restore it is typed again.

On the server, anyone who can edit that customer can use it, without seeing it. If you lose the key, the saved passwords cannot be read any more: type them again.

## If it does not work

| Message | What to check |
|---|---|
| No answer | Address and port, the VPN, and whether the device accepts SSH from the address of who reads (`access-class`, management ACL) |
| It only uses old algorithms | The device only knows outdated encryption. Upgrade it; if you cannot, *Allow old algorithms* is in the editing of the device |
| Password refused | User and password, and that the account is not locked |
| The enable password is needed | The user logs in without privileges: type it in its field |
| The user cannot see the configuration | A higher privilege level is needed: usually 15 on Cisco, an administrator on the other brands. On pfSense and OPNsense the user must be allowed to use the shell |
| It logged in, but the device does not show the prompt | Check that the right system is chosen in the editing of the device |

With Docker Desktop, if the PC reaches a device through the VPN and the app does not, try restarting Docker Desktop with the VPN already on.
