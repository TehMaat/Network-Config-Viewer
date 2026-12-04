# Network Config Viewer

<!-- standard:inizio · TehMaat/unified-docs v1.3.0 · non modificare qui: si cambia in TehMaat/unified-docs -->
## Standard comune

Queste regole valgono in tutti i repo di TehMaat e arrivano da `TehMaat/unified-docs`. Non si cambiano qui: per cambiarne una si apre una issue su `TehMaat/unified-docs`. Se in questo repo una regola non va bene, l'eccezione si scrive, con il motivo, nella parte locale di questo file (sezione «Eccezioni allo standard»). I file comuni sono elencati in `.github/standard/file.txt` e non si modificano qui; la CI lo controlla. I dettagli stanno in `.github/standard/`: aprili solo quando servono.

- **Lingua**: con il maintainer, nelle issue, nelle PR e nei commit si scrive in italiano. README e docs in due lingue: `README.md` e `docs/en/` in inglese, `README.it.md` e `docs/it/` in italiano. L'interfaccia è in italiano e in inglese, con i testi nei file di traduzione e mai scritti nel codice. Il CHANGELOG è solo in inglese. Dettagli in `lingue.md`.
- **Proposte → issue**: ogni proposta del maintainer (funzione, modifica, problema, idea) diventa una issue con le sezioni dei moduli in `.github/ISSUE_TEMPLATE/` e l'etichetta `da-approvare`. Prima si cerca una issue aperta sullo stesso tema. Dai il link e **fermati**: si scrive codice solo dopo l'okay (etichetta `approvata` o un commento), oppure subito se la proposta dice esplicitamente «vai». Le idee nate durante il lavoro diventano issue nuove. Dettagli in `processo.md`.
- **PR**: un branch per issue. La PR segue `.github/pull_request_template.md`, scrive `Closes #N` e la versione. Codice, test, docs nelle due lingue, screenshot e CHANGELOG cambiano nella stessa PR.
- **Versione**: sta in `VERSION`. Ogni PR che cambia l'app la alza con `python3 .github/standard/bump.py patch|minor` (patch per sole correzioni, minor per novità o cambi di comportamento, major solo se lo chiede il maintainer). Le PR di sole docs, test, CI o Dependabot non la cambiano. Al merge la CI crea tag e release. Dettagli in `versioni.md`.
- **CHANGELOG**: `CHANGELOG.md` nella radice, in inglese, per chi usa l'app. Le voci vanno in `## [Unreleased]`, sotto `### New`, `### Fixed` e `### Upgrade notes`, con il numero della issue o della PR.
- **Commit**: una riga breve in italiano; il corpo solo se serve spiegare un perché.
- **Dati inventati**: negli esempi, nei test, nelle docs e negli screenshot mai nomi, indirizzi, email, host, chiavi o titoli veri. Domini `example.org`, IP `192.0.2.x`, `198.51.100.x`, `203.0.113.x`. Dettagli in `dati.md`.
- **README e docs**: in cima al README ci sono il banner, i badge (con Full Vibe Coded) e l'avviso Full Vibe Coded, seguiti da sezioni fisse; le pagine sono uguali in `docs/en/` e `docs/it/`; le immagini stanno in `docs/img/`. Dettagli in `readme.md`.
- **Branch**: si cancellano da soli dopo il merge e, se abbandonati, dopo 30 giorni. Mai quelli con una PR aperta o un commit negli ultimi 7 giorni; mai quelli `keep/…`.
- **Altri repo**: le loro issue si citano come `TehMaat/<repo>#N`.
<!-- standard:fine -->

## Questo progetto

Network Config Viewer mostra l'infrastruttura di rete di un cliente partendo dai backup di configurazione degli apparati. È un monorepo TypeScript: `packages/core` (driver e correlazione), `packages/server`, `packages/web`; gira in un container sul PC dell'utente.

- **Lo studio prima di tutto**: [`docs/STUDIO.md`](docs/STUDIO.md), con requisiti, architettura e roadmap, va letto prima di iniziare qualsiasi lavoro. Le decisioni vanno nella tabella «Decisioni prese», i cambi di piano nella roadmap, nella stessa PR.
- **Codice**: nomi e commenti tecnici in inglese.
- **Comandi**: `npm run check` (lint, tipi, formattazione, test, build); test nel browser sul container con `docker compose up -d --build --wait` e `npm run test:e2e`; screenshot con `NCV_SCREENSHOTS=1 npm run test:e2e -- screenshots` (in `docs/img/screenshot/it/` e `en/`, `<nome>-light|dark.png`), solo con il cliente di esempio di `samples/`.
- **Rilascio**: al merge su `main` la CI crea il tag `vX.Y.Z` e la release con le note del CHANGELOG (`scripts/release-notes.mjs`), una volta per versione. Nessuna immagine pubblicata.

## Riservatezza dei dati

- La repo è pubblica: mai configurazioni reali dei clienti, nemmeno nei test o negli esempi. Solo dati sintetici, come le config di esempio in `samples/`.
- Nessuna repo con config dei clienti, nemmeno privata. Quando un parser sbaglia su una config reale, l'utente passa in chat solo le righe che danno problemi, con i valori sensibili cambiati a mano.
- Lo strumento non modifica mai le config caricate: ciò che si vede, si copia o si scarica è identico all'originale.

## Eccezioni allo standard

- **Lo studio resta in italiano**: `docs/STUDIO.md` è il documento di lavoro (requisiti, decisioni, roadmap) e si legge prima di ogni lavoro; tradurlo e tenerlo allineato in due lingue costerebbe più di quanto serve. Le docs per chi usa l'app sono in `docs/en/` e `docs/it/`.
- **CHANGELOG**: le voci fino alla 0.6.0 restano in italiano; dalla versione successiva si scrivono in inglese.
- **Formattazione e lint**: i file comuni dello standard sono esclusi da Prettier (`.prettierignore`) ed ESLint (`eslint.config.js`), perché arrivano da `unified-docs` così come sono.
