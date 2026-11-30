# README e docs

<!-- File comune di TehMaat/unified-docs: non modificare qui. -->

## Parte alta del README

`README.md` (inglese) e `README.it.md` (italiano) iniziano allo stesso modo:

1. il link all'altra lingua, a destra: `<p align="right"><b>English</b> · <a href="README.it.md">Italiano</a></p>`;
2. il **banner** `docs/img/banner.en.jpg` (in `README.it.md`, `banner.it.jpg`), largo quanto la pagina, con nome e descrizione nel testo alternativo;
3. i **badge**, sempre in quest'ordine: Version · CI · Docker (se c'è un'immagine) · License · Full Vibe Coded;
4. l'**avviso** Full Vibe Coded, l'unico avviso in cima:
   ```markdown
   > [!NOTE]
   > **Full Vibe Coded.** <Nome> is written entirely with an AI coding assistant, directed and reviewed by its maintainer. [How it's made](docs/en/how-its-made.md).
   ```
5. lo **screenshot principale**, chiaro e scuro con `<picture>`, e sotto la riga «Screenshots with made-up data».

Gli altri avvisi (stato del progetto, cambi che rompono qualcosa) vanno nella sezione a cui si riferiscono.

## Sezioni del README

Sempre in quest'ordine; «Screenshots» solo se servono altre immagini:

What it does · Screenshots · Quick start · Documentation · How it's made · License

- **Quick start**: al massimo tre passi, fino all'app che gira.
- **Documentation**: una tabella con le pagine di `docs/<lingua>/` e il link al CHANGELOG.
- **How it's made**: due righe sul Full Vibe Coded e il link a `docs/<lingua>/how-its-made.md`.

## Docs

- `docs/en/` e `docs/it/` hanno gli stessi file, con nomi in inglese. L'indice è `docs/<lingua>/README.md`.
- Pagine fisse, dove servono: `installation.md`, `configuration.md`, `usage.md`, `upgrade-and-backup.md`, `troubleshooting.md`, `architecture.md`, `development.md`, `how-its-made.md`. Quelle del progetto si aggiungono.
- In cima a ogni pagina, il link alla stessa pagina nell'altra lingua.
- `python3 .github/standard/lingue.py` controlla che README e docs ci siano in tutte e due le lingue; il workflow «Standard» lo esegue su ogni PR.

## Immagini

Tutte in `docs/img/`, in comune tra le due lingue:

| Cosa | Percorso |
|---|---|
| Logo | `logo.svg`: quadrato arrotondato, fondo scuro sfumato, un simbolo chiaro che brilla, come gli altri progetti |
| Banner | `banner.en.jpg`, `banner.it.jpg` |
| Anteprima del link | `social-preview.jpg` |
| Screenshot | `screenshot/en/<nome>-<tema>.png` e `screenshot/it/<nome>-<tema>.png` (o `.webp`), con gli stessi nomi; `<tema>` è `light` o `dark` |
| Diagrammi | sorgenti Mermaid in `docs/diagrams/<nome>.<lingua>.mmd`, immagini in `diagrams/<nome>.<lingua>-light.svg` e `-dark.svg`; mai schemi ASCII |

- Screenshot e diagrammi mostrano solo dati inventati (`dati.md`) e si rifanno nella stessa PR quando cambia quello che mostrano.
- Nei README e nelle docs si mostrano con `<picture>`: la versione scura per `prefers-color-scheme: dark`, quella chiara come `<img>`.

## Banner e anteprima

Si generano dallo stesso modello per tutti i progetti, con i dati di `.github/progetto.json` (locale):

```json
{
  "nome": "Galactic Feed",
  "repo": "TehMaat/galactic-feed",
  "logo": "docs/img/logo.svg",
  "colori": ["#0f766e", "#042f2e", "#5eead4"],
  "descrizione": { "en": "A self-hosted news reader…", "it": "Un lettore di notizie self-hosted…" }
}
```

`colori` sono l'inizio e la fine della sfumatura e il colore chiaro dei dettagli. Il comando:

```bash
node .github/standard/immagini.mjs
```

scrive `banner.en.jpg`, `banner.it.jpg` e `social-preview.jpg` in `docs/img/` (JPEG, per restare leggeri: l'anteprima deve stare sotto 1 MB). Serve Playwright con Chromium, che nelle sessioni di Claude Code c'è già. Si rifanno quando cambiano nome, logo, colori o descrizione.

L'anteprima non si carica dall'API: il maintainer la mette a mano in **Settings → General → Social preview**. La PR che la cambia lo ricorda nella descrizione.
