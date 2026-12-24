# Sviluppo

[English](../en/development.md)

Prima di cominciare qualsiasi lavoro si legge lo [studio](../STUDIO.md), con requisiti, architettura e roadmap (in italiano: è il documento di lavoro).

Serve Node.js 22.12 o successivo (i test automatici usano la versione 24).

| Comando | Cosa fa |
|---|---|
| `npm install` | Installa le dipendenze |
| `npm run dev` | Avvia l'app in sviluppo su http://localhost:5173, senza l'archivio dei clienti |
| `npm start` | Avvia il server dell'app sulla build, su http://localhost:8080, con l'archivio in `packages/server/data` |
| `npm test` | Test unitari (Vitest) |
| `npm run lint`, `npm run typecheck`, `npm run format:check` | Controlli del codice |
| `npm run build` | Costruisce l'app in `packages/web/dist` e il server in `packages/server/dist` |
| `npm run test:e2e` | Test nel browser (Playwright) sul server dell'app, con un archivio vuoto in una cartella temporanea (prima `npm run build`). Con `NCV_BASE_URL=http://127.0.0.1:8080` li esegue sul container; con `NCV_ALL_BROWSERS=1` anche su Firefox e WebKit |

I test del server per il team (`e2e/team.spec.ts`) vogliono un server loro, appena avviato in HTTPS e con il solo amministratore `anna`, come nella CI: `NCV_TEAM_URL=https://localhost:8443 NCV_TEAM_PASSWORD=<password provvisoria di anna> npm run test:e2e -- team`. Con `NCV_SCREENSHOTS=1` rifanno anche le schermate di [Server per il team](server.md).

La prima volta, per i test nel browser: `npx playwright install chromium`, e con `NCV_ALL_BROWSERS=1` anche `firefox webkit`.

Struttura del codice:
- `packages/core`: lettura dei file e degli archivi, riconoscimento, parser, driver di marca, modello neutro, funzioni di ricerca sul modello, analisi delle regole come il policy lookup (`src/analysis`) e correlazione degli apparati di un cliente (`src/correlate`). TypeScript senza dipendenze dal browser, così potrà girare anche sul server.
- `packages/web`: interfaccia React con Mantine, CodeMirror, TanStack Table e i18next. Le viste degli apparati sono in `packages/web/src/views`, la mappa in `packages/web/src/map` (React Flow e dagre), i rack in `packages/web/src/rack`, i clienti e l'archivio in `packages/web/src/archive`, le traduzioni in `packages/web/src/i18n`.
- `packages/server`: il server dell'app, con Fastify: serve l'app e conserva l'archivio dei clienti. Le regole di sicurezza inviate al browser sono in `packages/server/src/security-headers.json`, unica fonte anche per i test. La lettura degli apparati è in `packages/server/src/live/` (i comandi SSH permessi in `commands.ts`, le chiamate alle API in `fortinet.ts`, `unifi.ts`, `omada.ts`, `meraki.ts` e `central.ts`); i test la provano con apparati finti, `packages/server/test/fake-device.ts` e `fake-api.ts`.
- `samples`: config di esempio sintetiche, con il riconoscimento atteso in `expected.json`, il riassunto atteso del modello in `expected-models.json`, i collegamenti attesi tra gli apparati in `expected-links.json`, i flussi di prova, i report di pulizia e i confronti tra versioni attesi in `expected-analysis.json` e il cliente di esempio `cliente-esempio.zip`.
- `Dockerfile`, `compose.yaml` (sul PC) e `compose.server.yaml` (server per il team) sono nella radice.

## Modelli della NetBox devicetype-library

I frontali dei rack vengono dalla [NetBox devicetype-library](https://github.com/netbox-community/devicetype-library) (CC0-1.0), estratta nel repo in `packages/core/src/rack/devicetypes.json`, perché l'app non fa chiamate esterne. Per aggiornarla, o per aggiungere una serie a `SERIES` nello script, con Python 3 e PyYAML:

```bash
git clone --depth 1 https://github.com/netbox-community/devicetype-library /tmp/devicetype-library
python3 scripts/devicetypes.py /tmp/devicetype-library
```

Lo script tiene solo le serie che l'app legge e scrive in testa al file il commit della libreria; i test del core controllano che i modelli degli esempi ci siano.

## Screenshot

Gli screenshot in `docs/img/screenshot/it/` e `docs/img/screenshot/en/`, in tema chiaro (`-light`) e scuro (`-dark`), si rigenerano con `NCV_SCREENSHOTS=1 npm run test:e2e -- screenshots`, da soli: svuotano l'archivio del server di prova, importano il cliente di esempio e fotografano ogni schermata in italiano e in inglese.
