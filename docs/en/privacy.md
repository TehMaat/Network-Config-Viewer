# Privacy

[Italiano](../it/privacy.md)

Customer configs are sensitive data: the app is made so that they never leave your PC.

- The files are read and processed in the browser. When you save them in a customer they go to the container, on your PC, which keeps them in its volume exactly as they are: they reach no other server.
- The app answers only your PC (`127.0.0.1`): the other computers on the network can't reach it.
- The archive server accepts only requests addressed to `localhost`, `127.0.0.1` or `[::1]` and changes that come from the app: a page of another site open in the browser can neither read nor change the archive. It runs without administrator privileges, with a read-only filesystem except the data volume, and chooses the file names on disk itself.
- The browser receives a security rule (Content Security Policy) that blocks any connection to other sites. The automated tests check it.
- No telemetry, no fonts or scripts downloaded from outside.
- The repository, the tests, the documentation and the screenshots contain only made-up data: see [`samples/`](../../samples/README.md).
