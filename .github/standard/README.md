# Standard comune

<!-- File comune di TehMaat/unified-docs: non modificare qui. -->

Questa cartella arriva da [`TehMaat/unified-docs`](https://github.com/TehMaat/unified-docs) e si aggiorna da sola: il workflow «Standard» apre una PR quando esce una versione nuova. Le regole in breve sono nel blocco «Standard comune» di `CLAUDE.md`; qui ci sono i dettagli.

| Pagina | Quando aprirla |
|---|---|
| [processo.md](processo.md) | issue, branch, PR, commit, okay del maintainer |
| [versioni.md](versioni.md) | versione, CHANGELOG, rilascio, immagini Docker, Dependabot, revisione trimestrale |
| [lingue.md](lingue.md) | README, docs e interfaccia in due lingue |
| [dati.md](dati.md) | dati inventati in esempi, test, docs e screenshot |
| [readme.md](readme.md) | README, docs, logo, banner, screenshot, diagrammi |

Altri file:

- `VERSION`: la versione dello standard che questo repo segue.
- `file.txt`: l'elenco dei file comuni. Si cambiano solo in `unified-docs`.
- `bump.py`: alza la versione e controlla che `VERSION`, `package.json` e CHANGELOG siano allineati.
- `etichette.json`: le etichette comuni, sincronizzate dal workflow «Standard».
- `lingue.py`: controlla che README e docs ci siano in inglese e in italiano.
- `immagini.mjs`: genera banner e anteprima del link da `.github/progetto.json`.

## Impostazioni del repo

Non stanno nei file e dalle sessioni di Claude non si possono cambiare: le attiva il maintainer a mano, una volta, quando il repo adotta lo standard. La PR di adozione le elenca come cose da fare.

- **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**: serve al workflow «aggiorna».
- **Settings → Security → Private vulnerability reporting**: è il canale di `SECURITY.md`.
- **Settings → Security → Dependabot alerts** e **Dependabot security updates**: senza, gli aggiornamenti di sicurezza non arrivano (quelli mensili di `.github/dependabot.yml` sì).
- **Settings → General → Social preview**: l'immagine `docs/img/social-preview.jpg`.
- **Settings → Rules**: una regola su `main` che chiede una PR e la CI verde.

## Il workflow «Standard»

`.github/workflows/standard.yml` richiama i workflow di `unified-docs`:

- **controllo**, su ogni PR e su `main`: fallisce se il blocco di `CLAUDE.md` o un file comune è diverso dalla versione dello standard indicata in `VERSION`, o se README e docs non ci sono in tutte e due le lingue;
- **aggiorna**, ogni lunedì o a mano: se c'è una versione nuova apre la PR `standard/vX.Y.Z`. La CI non parte da sola sulle PR aperte da un workflow: per avviarla, chiudi e riapri la PR;
- **etichette**, a ogni push su `main`: crea e aggiorna le etichette comuni senza toccare le altre;
- **pulizia dei branch**: al merge di una PR e ogni lunedì. Lanciato a mano parte in prova e scrive solo cosa cancellerebbe.
- **revisione delle dipendenze**, il primo giorno di ogni trimestre o a mano: apre la issue con le major in attesa, i runtime vicini alla fine del supporto e le PR di Dependabot da guardare ([versioni.md](versioni.md#revisione-trimestrale)).

Le regole della pulizia: il branch di una PR mergiata si cancella subito; quello di una PR chiusa senza merge dopo 14 giorni; un branch da lavoro (`claude/`, `feature/`, `fix/`, `docs/`, `chore/`, `standard/`) senza PR e senza commit da 30 giorni si cancella. Non si toccano mai il ramo principale, i branch protetti, quelli `keep/…`, quelli con una PR aperta e quelli con un commit negli ultimi 7 giorni.
