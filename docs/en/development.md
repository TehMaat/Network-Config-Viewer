# Development

[Italiano](../it/development.md)

Before starting any work, read the [study](../STUDIO.md), with requirements, architecture and roadmap (in Italian: it is the working document).

You need Node.js 22.12 or later (the automated tests use version 24).

| Command | What it does |
|---|---|
| `npm install` | Installs the dependencies |
| `npm run dev` | Starts the app in development on http://localhost:5173, without the customer archive |
| `npm start` | Starts the app server on the build, on http://localhost:8080, with the archive in `packages/server/data` |
| `npm test` | Unit tests (Vitest) |
| `npm run lint`, `npm run typecheck`, `npm run format:check` | Code checks |
| `npm run build` | Builds the app in `packages/web/dist` and the server in `packages/server/dist` |
| `npm run test:e2e` | Browser tests (Playwright) on the app server, with an empty archive in a temporary folder (first `npm run build`). With `NCV_BASE_URL=http://127.0.0.1:8080` they run on the container; with `NCV_ALL_BROWSERS=1` on Firefox and WebKit too |

The tests of the server for a team (`e2e/team.spec.ts`) need a server of their own, just started over HTTPS and with only the administrator `anna`, as in the CI: `NCV_TEAM_URL=https://localhost:8443 NCV_TEAM_PASSWORD=<temporary password of anna> npm run test:e2e -- team`. With `NCV_SCREENSHOTS=1` they also take the screens of [Server for a team](server.md) again.

The first time, for the browser tests: `npx playwright install chromium`, and with `NCV_ALL_BROWSERS=1` also `firefox webkit`.

Code structure:
- `packages/core`: reading of files and archives, recognition, parsers, brand drivers, neutral model, search functions on the model, rule analysis like the policy lookup (`src/analysis`) and correlation of a customer's devices (`src/correlate`). TypeScript without browser dependencies, so it can also run on the server.
- `packages/web`: React interface with Mantine, CodeMirror, TanStack Table and i18next. The device views are in `packages/web/src/views`, the map in `packages/web/src/map` (React Flow and dagre), the racks in `packages/web/src/rack`, customers and archive in `packages/web/src/archive`, translations in `packages/web/src/i18n`.
- `packages/server`: the app server, with Fastify: it serves the app and keeps the customer archive. The security rules sent to the browser are in `packages/server/src/security-headers.json`, the only source for the tests too. The reading from devices is in `packages/server/src/live/` (the allowed SSH commands in `commands.ts`, the calls to the APIs in `fortinet.ts`, `unifi.ts`, `omada.ts`, `meraki.ts` and `central.ts`); the tests try it with fake devices, `packages/server/test/fake-device.ts` and `fake-api.ts`.
- `samples`: synthetic example configs, with the expected recognition in `expected.json`, the expected model summary in `expected-models.json`, the expected links between devices in `expected-links.json`, the test flows, cleanup reports and version comparisons expected in `expected-analysis.json` and the example customer `cliente-esempio.zip`.
- `Dockerfile`, `compose.yaml` (on a PC) and `compose.server.yaml` (server for a team) are in the root.

## Models of the NetBox devicetype-library

The fronts of the racks come from the [NetBox devicetype-library](https://github.com/netbox-community/devicetype-library) (CC0-1.0), extracted into the repository in `packages/core/src/rack/devicetypes.json`, because the app makes no request to other sites. To update it, or to add a series to `SERIES` in the script, with Python 3 and PyYAML:

```bash
git clone --depth 1 https://github.com/netbox-community/devicetype-library /tmp/devicetype-library
python3 scripts/devicetypes.py /tmp/devicetype-library
```

The script keeps only the series the app reads and writes the commit of the library at the top of the file; the tests of the core check that the models of the examples are there.

## Screenshots

The screenshots in `docs/img/screenshot/en/` and `docs/img/screenshot/it/`, in the light (`-light`) and dark (`-dark`) theme, are taken again with `NCV_SCREENSHOTS=1 npm run test:e2e -- screenshots`, on their own: they empty the archive of the test server, import the example customer and capture every screen in Italian and in English.
