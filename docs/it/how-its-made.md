# Come è fatto

[English](../en/how-its-made.md)

[![Full Vibe Coded](https://img.shields.io/badge/Full-Vibe%20Coded-8a2be2)](#full-vibe-coded)

## Full Vibe Coded

Network Config Viewer è **Full Vibe Coded**: codice, test, workflow, documentazione e screenshot li scrive un assistente AI (Claude Code). Una persona decide cosa fare, prova l'app, legge le pull request e fa il merge.

## Come si lavora

- Ogni proposta viene analizzata e diventa un'issue; il lavoro parte solo dopo l'okay. Le regole sono in [CLAUDE.md](../../CLAUDE.md): in cima quelle comuni a tutti i progetti, dallo [standard comune](https://github.com/TehMaat/unified-docs), sotto quelle di Network Config Viewer.
- Tutte le modifiche sono annotate nel [registro delle modifiche](../../CHANGELOG.md), con le versioni secondo il Semantic Versioning. Ogni pull request che cambia l'app è una versione: al merge la CI crea da sola il tag e la [release](https://github.com/TehMaat/Network-Config-Viewer/releases) con le note del registro.
- Dependabot apre una pull request al mese per aggiornare le dipendenze; i branch delle pull request unite si cancellano da soli.
- A ogni pull request GitHub Actions esegue lint, controllo dei tipi, test, build, immagine Docker e test nel browser sul container, con Chromium, Firefox e WebKit, compreso l'archivio che resta dopo il riavvio e l'aggiornamento del container. Non si pubblica niente.

## Avvertenze

È un progetto personale. Funziona, è testato e si aggiorna spesso, ma nessuno garantisce assistenza o tempi. Usalo sapendo come è fatto, e tieni una copia dei clienti esportandoli dall'app.
