# Reading from NetBox

[Italiano](../it/netbox.md)

If the racks of the customer are already in **NetBox**, the app reads them from there with its API: racks, devices, patch panels and sockets, with the port of the switch at the other end of every cable. It works on a PC and on the [server for a team](server.md), with an open customer and a user who can change it.

> [!IMPORTANT]
> The app only makes `GET` requests, from a fixed list written in the code: it writes nothing to NetBox. Nothing changes in the app either until you confirm.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../img/screenshot/en/netbox-dark.png">
    <img src="../img/screenshot/en/netbox-light.png" width="720" alt="The import from NetBox: the site of the app for every site of NetBox, what does not fit in the racks, the new racks and devices with their units, and the sockets with the port at the other end of the cable">
  </picture>
</p>

## What you need

- **NetBox 3.7 or later**, reachable over HTTPS from the computer where the app runs.
- A read-only **token**: you create it in NetBox from your profile, under *API Tokens*, without *Write enabled*. Both the older ones and the new ones, which start with `nbt_`, are fine.
- Its user must be able to see sites, racks, devices, device types, front ports and rear ports. Without the ports the racks are imported, but not the sockets.

NetBox must answer at the root of its address, not in a subfolder such as `https://example.org/netbox/`.

## How to do it

1. Open the customer, go to *Racks* and choose *Import › Racks and sockets from NetBox*.
2. Type the address and the token. If NetBox has the racks of **other customers**, type the **tenant** of this one: the others do not enter the app. You can also read a single site.
3. Press *Read*. If the certificate of NetBox is not one a browser accepts, the app shows its **fingerprint**: compare it with the real one and confirm. The token is sent only after that.
4. For every site of NetBox choose the site of the app, or *Do not import*. The app proposes the one with the same name, or the one where the devices of those racks are.
5. Check what changes and confirm.

You can read again whenever you like: if nothing has changed in NetBox, the app proposes nothing.

## What is imported

| In NetBox | In the app |
|---|---|
| Rack | A rack with the same name in the chosen site, with its units. If NetBox numbers them from the top, the app still puts everything in its place |
| Device with the same name as a device of the customer | The device, with its front. Every member of a stack goes into its unit |
| Device with front ports | A patch panel of 24 or 48 sockets |
| Cable managers, shelves, PDUs, UPSs, blank panels | The element of the app, recognised from its role or its name |
| The other devices | A device with its name. A switch leaves them out |
| Front port | The socket, with its number, label and description |
| Cable of a front port | The port linked to the socket |

- **What is already there stays**: the app never removes anything from the racks. If something is in another place, or a socket has another port, NetBox wins; with the switch *Also change what is already there* off, only what is missing is added.
- A socket without a cable is **not marked free**: in NetBox the cable may simply be missing.
- A device mounted at the rear gets in only if its unit is free at the front: the racks of the app have one side only.
- A panel with more than 48 sockets gets in with the first 48.

What does not get in is in a list, with the reason: a device without a unit, a place already taken, a port the switch does not have.

## Data and token

- The address, the tenant and the site stay in the customer for the next time. The token is typed every time, or saved encrypted like the [passwords of the devices](devices.md#saving-them-encrypted): it is good only for that address, that tenant and that site, so if you change them you type it again.
- The answers of NetBox do not become a file of the customer: they stay in memory for a few minutes, and only what you confirm goes into the racks.

## If it does not work

| Message | What to check |
|---|---|
| User, password or token refused | That the token has not expired, and that it accepts the address of whoever reads (*Allowed IPs*) |
| It answers, but not like the API of this system | Address and port, and that NetBox is not in a subfolder |
| Logged in, but cannot read anything | That the user of the token can see sites, racks and devices |
| The token cannot see everything | The permissions for the calls shown are missing: usually front ports and rear ports |
| This tenant has no racks, or there is no site with this name | Under the message there are the names the app found |

> [!NOTE]
> The calls come from the code of NetBox (3.7, 4.0, 4.4 and 4.7), and the app is tested with a server that answers in the same way, not yet with a real NetBox. If something does not add up, open an issue with the message, without data of the customer.
