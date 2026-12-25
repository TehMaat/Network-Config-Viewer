# Reading from devices

[Italiano](../it/devices.md)

Instead of collecting configs and `show` outputs by hand, the app can log in to the devices over SSH, or with their API for FortiGate, FortiManager, UniFi, TP-Link Omada, Cisco Meraki and Aruba Central, read them and save the result in the customer. It works on a PC and on the [server for a team](server.md): the connection starts from the container, so that computer must reach the devices, for example with the VPN of the customer on.

> [!IMPORTANT]
> The app uses **only commands and calls that read**, from a fixed list written in the code: it changes nothing on the devices, and nobody can make it run anything else. The other lines it types are only to get in (`enable`, entry 8 of the pfSense and OPNsense menu, `cli` or `clish` from the shell), to have the answer without pages, only for that session (`terminal length 0`, `no page` and the like), to move between the VDOMs of a FortiGate (`config global`, `end`) and to leave (`exit`). The same rules hold with the API: which calls it makes to [FortiGate and FortiManager](#fortigate-and-fortimanager-with-the-api), to [UniFi](#unifi-with-the-api), to [Omada](#omada-with-the-api) and to [Meraki](#meraki-with-the-api).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/devices-dark.png">
    <img src="../img/screenshot/en/devices-light.png" width="720" alt="The list of devices to read: a core already read, a switch with its fingerprint to confirm, a firewall with a saved password, a FortiManager with a saved token, an Omada controller, a UniFi console, the Meraki Dashboard and Aruba Central, read from the cloud">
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
| UniFi gateway (SSH) | `cat …/ubios-udapi-server.state`: only the state, with the routes the gateway actually uses. The configuration comes [with the API](#unifi-with-the-api) or with the `.unf` backup, to load separately |
| TP-Link JetStream | `show running-config`, `system-info`, `interface status`, `vlan`, `etherchannel summary`, `mac address-table`, `arp`, `lldp neighbor-information interface`, `power inline information interface`, `ip route` |

A Sophos Firewall cannot be read this way, because it does not give its configuration in a terminal: export it instead. A command that the device does not have, or that the user may not run, is skipped and reported; without the configuration, instead, nothing is saved.

On a **FortiGate with more VDOMs** the config arrives whole, and the state is asked to each VDOM with `sudo <vdom> …`. It needs an administrator who sees them all: one of a single VDOM only reads that one.

## FortiGate and FortiManager with the API

A FortiGate is read over SSH **or** with the API: choose *FortiGate* or *FortiGate (API)*. Start with SSH and a read-only user; the API is for when SSH is closed, and it adds the hit counters of the policies. A FortiManager is read with the API only.

| System | What it asks for |
|---|---|
| FortiGate (API) | The backup of the configuration (`monitor/system/config/backup`) and, with `GET /api/v2/monitor/…`: `system/status`, `system/interface`, `network/lldp/neighbors`; for each VDOM `firewall/policy` (the counters), `router/ipv4`, `router/bgp/neighbors`, `vpn/ipsec`, `virtual-wan/health-check`, `network/arp` and the managed FortiSwitches (`switch-controller`). If the backup is refused, the names of the VDOMs (`cmdb/system/vdom`) |
| FortiManager | With `get`: status, ADOM, managed devices, policy packages with their rules, central NAT and local-in, objects, normalized interfaces, CLI, system and SD-WAN templates. Then the last revision of the configuration of each managed FortiGate |

They all only read. The ones that are not a `GET` or a `get` are the login and logout of the FortiManager, the request for a revision it already has (`checkout/revision`) and the backup from FortiOS 7.6, which Fortinet turned into a `POST`. The app never locks an ADOM and installs nothing.

**FortiGate: the token.** Create a *REST API* administrator with a read-only profile and, among the trusted hosts, the address of who reads. Type the token in the form of the device: it stays in the page while the customer is open. To download the configuration some versions ask for more than reading: from 7.6.5 the `super_admin` profile is needed. If the token is not enough, the app reads **only the state** and says so: get the config over SSH or upload it by hand, and the two files join by themselves.

**FortiManager: the user.** It needs an administrator with **JSON API** access for reading (*JSON API Access: Read*), with a password or with a token. If you use ADOMs, type the one to read: each ADOM is an entry of the list. If you do not need the configs of the managed FortiGates, clear the box. The ones that arrive are the last revision the FortiManager has: if someone changed a device by hand, they can be older.

**Certificate.** Instead of the SSH key you confirm the SHA-256 fingerprint of the HTTPS certificate, the same one the browser shows. If the device changes its certificate, it must be confirmed again.

Reading a FortiManager gives a file for the ADOM (`<name>_<date>_<time>.txt`), with the answers as they arrived, and a `.conf` for each FortiGate. What you see is in [Using the app](usage.md).

## UniFi with the API

The Network application has the configuration of everything: gateway, switches, access points and Wi-Fi networks. The app reads it with the same data as the `.unf` backup, and also takes the **current state**. There are two ways:

| System | When |
|---|---|
| UniFi (controller API) | The controller can be reached on the network or with the VPN: a Cloud Gateway, a Dream Machine, a Cloud Key, or the application installed on a server (usually port 8443; 443 for a console) |
| UniFi (from the cloud) | The controller cannot be reached, but the console is connected to `unifi.ui.com`. It needs UniFi OS 5.0.3 or later |

It reads, site by site: the adopted devices, the networks, the port profiles, the SSIDs, the RADIUS servers, the static routes, the groups, the rules or the policies between zones, the port forwards and the connected clients. They are all `GET`: `stat/sysinfo`, `stat/device`, `stat/sta`, `rest/networkconf`, `portconf`, `wlanconf`, `radiusprofile`, `routing`, `firewallgroup`, `firewallrule`, `portforward`, `firewall/zone` and `firewall-policies`. Besides these there are only the login and logout, the list of the sites and, from the cloud, the one of the consoles.

**From the controller: the user.** Create a **local** administrator (*Restrict to local access only*) with the view-only role on the Network application, and type its user and password. A `ui.com` account, or one with a second factor, will not do: the app cannot ask for the code. Instead of the user you can write an **API key** of the controller in the form of the device; but not every version accepts it for these calls, and a key can write as much as who created it.

**From the cloud: the key.** Create it on `unifi.ui.com`, in the *API* page, with the account that sees the console. The address is always `api.ui.com`, so you do not type it and there is no fingerprint to confirm: the certificate is checked as the browser does. The container must be able to reach `api.ui.com` over HTTPS. If the key sees more than one console, type which one to read; if you get it wrong, the app says which ones there are.

**Sites.** Without a site the app reads them all: the first one is the main one and the others become contexts, like the VDOMs of a FortiGate. If the controller also hosts **other customers**, type the site of this one: the others are not read.

The result is a single file, with the answers as they arrived. In the app you see it in order, in the form of the backup. Like the backup, it **contains the secrets** of the network, for example the Wi-Fi passwords, unless the controller hides them from who reads. The open tunnels and the routes in use are not there: for those there is the reading of the gateway over SSH, which joins this one.

## Omada with the API

The TP-Link Omada controller has the configuration of gateways, switches and access points. The app reads it with its **Open API**, the official one, together with the **current state**. There are two ways:

| System | When |
|---|---|
| TP-Link Omada (controller API) | The controller can be reached on the network or with the VPN: the software on a server or a hardware controller (OC200, OC300, OC400). It needs version **5.12** or later; the port is usually 8043, 443 for hardware controllers |
| TP-Link Omada (from the cloud) | The controller is hosted by TP-Link (Omada Central, Standard plan). The free plan, Essentials, has no Open API |

A local controller cannot be read from the cloud, even if it is connected to your account: its API answers only at its own address. Gateways that are their own controller cannot be read either, nor can versions before 5.12.

**The application.** Instead of a user and a password you use an application of the controller. In the global view open *Settings › Platform Integration › Open API* and create one in **Client** mode, with the **read-only** role and the sites to read. Type the **Client ID** and the **Client secret** in the form of the device: they are only for that controller.

**From the cloud** also choose the region and type the **Omada ID**, which is in the same page as the Client ID. The app knows the address, and there is no fingerprint to confirm. The container must be able to reach the address of the region over HTTPS: `euw1-omada-northbound.tplinkcloud.com` (Europe), `use1-…` (America) or `aps1-…` (Asia Pacific).

**Sites.** As with UniFi: without a site the app reads them all, and if the controller hosts **other customers** type the one of this customer.

It reads, site by site: the devices, the networks and the port profiles, the ports of the switches and the stacks, the three lists of ACLs, the groups, the SSIDs, the WANs, routes, NAT and VPNs of the gateway, the LLDP neighbours, the Wi-Fi channels and the clients. They are all `GET`; the only `POST` asks for the temporary permission, which lasts two hours. A call that your version does not have is skipped and reported.

The result is a single file, with the answers as they arrived. The Wi-Fi passwords are not there, because the app does not ask for them; the **keys of the VPNs** and the passwords of PPPoE connections can be, so treat it as a backup.

## Meraki with the API

The configuration of a Cisco Meraki network is only in the Dashboard, in the cloud. The app reads it with the **Dashboard API**, the official one, together with the **current state**: MX and Z firewalls, MS switches, MR and CW access points.

**The key.** In the Dashboard open your profile and generate a key in *API access*. It has the same permissions as your user: the best choice is a **read-only** administrator of the organization. With an administrator of one network only the reading works, but the objects and the rules of the VPN, which belong to the organization, are missing. Type the key in the form of the device, with the system *Cisco Meraki (Dashboard API)*.

**Region.** For nearly everybody it is *Worldwide (meraki.com)*; organizations in Canada, India and China and those of the United States government have an address of their own. The app knows the address, and there is no fingerprint to confirm. The container must be able to reach `api.meraki.com` over HTTPS, and the other names of `meraki.com`, because the Dashboard can send it to the server that hosts the organization.

**Organization and network.** If the key sees more than one organization, type which one. Without a network the app reads them all; if the organization has networks of **other customers** type the one of this customer. Two organizations with the same name are told apart by their ID, which the app shows.

It reads, network by network: the devices, the VLANs and the ports of the firewall, the layer 3 and layer 7 rules, those from the Internet and those of the VPN, the group policies, the port forwards and the NATs, the routes, AutoVPN and the VPNs with others, the ports, stacks, LAGs and ACLs of the switches, the interfaces of those that route with their **DHCP relay**, the SSIDs with their rules, the neighbours and the clients of the last day. They are all `GET`. The Dashboard accepts a few requests per second from the whole organization: the app stays below the limit, so with many networks it takes some minutes. The DHCP relay is one more call for every VLAN interface of the switches. A call that the network does not have is skipped.

The result is **a file for each network**, with the answers as they arrived. The **keys of the Wi-Fi and of the VPNs** can be there, so treat it as a backup. Cameras, sensors and phones are not read.

## Aruba Central with the API

When the HPE Aruba devices of a customer are in **Aruba Central**, the app reads them from there, without having to reach each one: AOS-CX and ArubaOS-Switch switches, Aruba Instant clusters and access points with AOS 10. It uses the official API of the **new Central**, the one opened from HPE GreenLake; not the one of classic Central.

**The client.** In HPE GreenLake open *Manage Workspace › Personal API clients* and create a client for the Aruba Central service. Type **Client ID** and **Client secret** in the form of the device, with the system *Aruba Central (HPE GreenLake)*. The client has the same permissions as your user: a user who sees the sites to read and can run `show` commands is enough.

**Region.** It is the one of the Central account, for example *EU-1*. The app knows the address, and there is no fingerprint to confirm. The container must be able to reach over HTTPS `sso.common.cloud.hpe.com`, which gets the Client secret, and the address of the region, such as `de1.api.central.arubanetworks.com`.

**Site.** Without a site the app reads them all; if the account has **other customers**, type the one of this customer.

| Device | What it reads | File |
|---|---|---|
| AOS-CX and ArubaOS-Switch switches | Central has them run the same `show` commands as the [reading over SSH](#which-devices) | one for each switch; a stack is one switch |
| Aruba Instant | the same `show` commands, asked to the virtual controller | one for each cluster |
| AOS 10 access points | the list, the SSIDs of each one, the switch port it is on, the clients | one for each site |

The calls are all `GET`, except for two `POST`: the request of the temporary permission, which lasts two hours, and the one that runs the commands, which takes **only `show`** and only from the list written in the code. Central accepts few requests per second and each device takes a while to answer: many devices need several minutes.

- Of an AOS-CX, Central runs only the commands of a list of its own: the app asks for it first, and those that are missing are under "Not available". If `show running-config` is missing, read that switch over SSH.
- Access points with AOS 10 have no configuration of their own. SSIDs tunnelled to a gateway are shown, the gateways are not: the app has no reader for them. Permissions and RADIUS servers are missing.
- A device that is off is not read: it stays under "Not available", with its name.

The files of the switches and of the clusters have the configuration, so treat them as a backup.

> [!NOTE]
> The app is tested with a server that answers as the documentation of HPE says, not yet with a real account. If something looks wrong, open an issue with the lines of the message, without data of the customer.

### A company network that inspects HTTPS

If the company firewall opens HTTPS traffic to the Internet, the reading from the cloud stops with "The certificate of the cloud is not valid". The best way is to leave `api.ui.com`, the address of the Omada region, `*.meraki.com`, or `sso.common.cloud.hpe.com` and the address of the Aruba Central region out of the inspection. Otherwise put the certificate of the company CA in the `certs` folder, which the container sees as [the key of the passwords](#saving-them-encrypted), and add the variable `NODE_EXTRA_CA_CERTS: /certs/company-ca.pem` under `environment`.

> [!NOTE]
> The commands and the calls follow the documentation of the brands and the outputs the app already reads, but not all of them have been tried on real devices. If a reading fails, open an issue with the message, without any data of the customer.

## How to do it

1. Open the customer and choose *Read from devices…* from its menu.
2. Add the devices. The ones already loaded can be added all together, with the address written in their config: check it.
3. Type the user and the password, and the one of `enable` if your user does not already log in with every permission. The token, the key or the application of an API goes instead in the form of its device. They stay in the page while the customer is open.
4. Read a single device, or all of them.
5. The first time, the app shows the **fingerprint** of the SSH key, or of the certificate, of each device. Compare it with the real one and confirm: only then is the password or the token sent. For the UniFi, Omada, Meraki and Aruba clouds there is nothing to confirm.

Every reading is a new file of the customer, `<device>_<date>_<time>.txt`: a normal session log, with the config and the `show` outputs. It becomes the current version of the device; the previous ones stay, to compare them. The state shown in the views is the one of the last reading.

## Passwords

- A refused password is **not tried again**: neither on the same device nor on the others of the same reading, so that the account is not locked. This is why the first device is read alone and the others four at a time.
- If the fingerprint of a device changes, the app stops before sending the password. If you really replaced it, edit it and choose *Forget the confirmed fingerprint*.
- Tokens, keys and Omada applications follow the same rules, but each one belongs to a single device: if one is refused, the others are read all the same.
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

- is encrypted (AES-256-GCM) and is good only for that device, at that address and with that fingerprint (and for that ADOM, console or site): if someone changes them, it is not sent;
- cannot be seen again: the app only shows that it is there, and for which user;
- never goes in the zip of the customer or in the copy of the archive. After a restore it is typed again.

On the server, anyone who can edit that customer can use it, without seeing it. If you lose the key, the saved passwords cannot be read any more: type them again.

## Finding the ports by unplugging cables

During the [socket survey](usage.md), on a phone or on a PC, the app can follow the state of the ports of some devices: unplug a cable from the patch panel, and the port that goes down is proposed for that socket.

> [!WARNING]
> Unplugging a cable cuts off whoever is using it. Choose a suitable time and tell the people at work.

1. Open the survey, choose the patch panel and press *Find the ports by unplugging cables*.
2. Choose the devices to follow and fill in how to get in, as for a reading. The list, the fingerprints and the saved passwords are the same.
3. Unplug the cable of the socket shown. When the port appears confirm it with *This is it*: the app moves to the next socket. Then plug the cable back in.

- **More than one port changed**: plug the cable back in, wait for the port to come up and unplug it again. The right port changes once more and goes to the top.
- **Nothing happens**: the cable does not go to a followed device, or the port was already down.
- **The device no longer answers**: you may have unplugged the cable that leads to the device. Plug it back in: the app tries again by itself, but never after a refused password.

It works with the devices read over SSH, except Check Point, Aruba Instant and UniFi gateways, and with the API of FortiGate, UniFi and Omada. Meraki and Aruba Central are left out, because they report the state late, and so is FortiManager. The app uses only one of the reading commands listed above, the one for the state of the ports, every two or three seconds and always in the same session. The session closes when you press *Stop* or, by itself, 30 seconds after the page is closed or the phone is locked. With the API of UniFi and Omada it is the controller that knows when a port went down: it can take longer.

## If it does not work

| Message | What to check |
|---|---|
| No answer | Address and port, the VPN, and whether the device accepts SSH from the address of who reads (`access-class`, management ACL) |
| It only uses old algorithms | The device only knows outdated encryption. Upgrade it; if you cannot, *Allow old algorithms* is in the editing of the device |
| Password refused | User and password, and that the account is not locked |
| The enable password is needed | The user logs in without privileges: type it in its field |
| The user cannot see the configuration | A higher privilege level is needed: usually 15 on Cisco, an administrator on the other brands. On pfSense and OPNsense the user must be allowed to use the shell |
| It logged in, but the device does not show the prompt | Check that the right system is chosen in the editing of the device |
| It answers, but not as the API of this system | Port and chosen system, and that HTTPS is allowed on the interface |
| User, password or token refused (API) | Token or password, the trusted hosts of the administrator, and *JSON API Access* on the FortiManager |
| It does not give the state of the ports | During the survey: that the user is allowed to run the command for the state of the ports, and the chosen system |
| Only the state was read | The token cannot download the configuration: see [the token](#fortigate-and-fortimanager-with-the-api) |
| This user needs a one-time code (UniFi) | A local administrator is needed, without a second factor |
| The API key was refused (UniFi) | That the key is right and has not expired. On the controller, try a local read-only administrator |
| This controller has no Open API (Omada) | The version of the controller: 5.12 or later is needed |
| Client ID or Client secret refused (Omada) | That the application is in *Client* mode and of this controller; from the cloud, also the region and the Omada ID |
| Client ID or Client secret refused (Aruba Central) | That the client is one of *Personal API clients*, for the Aruba Central service, and not revoked |
| This key sees more than one organization (Meraki) | The names are under the message: type which one to read |
| There is no site, console, network or organization with this name | Under the message there are the names the app found |
| The console does not answer the cloud | That it is on and connected to `unifi.ui.com`, and the version of UniFi OS |
| The certificate of the cloud is not valid | [The network inspects HTTPS](#a-company-network-that-inspects-https) |
| This ADOM does not exist | The name of the ADOM, capital letters too, and that the administrator can see it |

With Docker Desktop, if the PC reaches a device through the VPN and the app does not, try restarting Docker Desktop with the VPN already on.
