# Privacy

[Italiano](../it/privacy.md)

Customer configs are sensitive data: the app is made so that they never leave your PC or, if you use it with colleagues, the server of your company.

- The files are read and processed in the browser. When you save them in a customer they go to the container, on your PC, which keeps them in its volume exactly as they are: they reach no other server.
- The app answers only your PC (`127.0.0.1`): the other computers on the network can't reach it.
- The archive server accepts only requests addressed to `localhost`, `127.0.0.1` or `[::1]` and changes that come from the app: a page of another site open in the browser can neither read nor change the archive. It runs without administrator privileges, with a read-only filesystem except the data volume, and chooses the file names on disk itself.
- The browser receives a security rule (Content Security Policy) that blocks any connection to other sites. The automated tests check it.
- When [reading from devices](devices.md) and [from NetBox](netbox.md) the container connects only over SSH or HTTPS, only to the addresses you type (or to `api.ui.com`, to the `…-omada-northbound.tplinkcloud.com` addresses to those of `meraki.com`, or to `sso.common.cloud.hpe.com` and the `….api.central.arubanetworks.com` address of your region, if you choose to read UniFi, Omada, Meraki or Aruba Central from the cloud), and only when you ask. Passwords and tokens go to the device after its fingerprint is confirmed, or to the cloud after its certificate is checked; they never end in logs, exports or copies, and are saved, encrypted, only if you decide so.
- The passwords, keys and communities of the configs are covered on the screen until you ask to see them. The stored file stays as it is, secrets included.
- If you choose to, the archive and its copies are [encrypted with a password](encryption.md): whoever copies the disk or a copy cannot read anything.
- No telemetry, no fonts or scripts downloaded from outside.
- The repository, the tests, the documentation and the screenshots contain only made-up data: see [`samples/`](../../samples/README.md).

## On the server for a team

With the [server for a team](server.md) the files live in the volume of the server instead of on the PC, with these further protections:

- access is only over HTTPS, with a password and the code of the phone; without it the server gives no customer data;
- the server answers only to the configured name, and after too many wrong tries it blocks the access for 15 minutes;
- every request goes through the check of the role and of who can see that customer, on the server and not only in the interface;
- passwords are kept only as hashes (scrypt); sessions live in memory and close at a restart;
- by default the customer files are not encrypted on the disk: whoever administers the server, or has a copy of it, can read them. Turn on the [encryption of the archive](encryption.md), which does not cover the users and the keys of the phone codes, or use an encrypted disk. Protect the copies of the archive, which hold every config;
- the history of the customers keeps the names of the users and what they did; it stays on the server and is not in the exported zip;
- keep it in the company network or behind the VPN, never open to the Internet.
