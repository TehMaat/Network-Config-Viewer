# Versioni, CHANGELOG e rilascio

<!-- File comune di TehMaat/unified-docs: non modificare qui. -->

## Versione

- Il numero sta nel file `VERSION` alla radice, senza `v` (per esempio `1.4.2`). Segue il [Semantic Versioning](https://semver.org/lang/it/).
- Ogni PR che cambia quello che gli utenti usano (codice dell'app, interfaccia, Dockerfile, dipendenze, configurazione) alza la versione nello stesso branch:
  - `python3 .github/standard/bump.py patch` se ci sono solo correzioni;
  - `python3 .github/standard/bump.py minor` se c'è almeno una novità o un cambio di comportamento. Finché si è su 0.x, anche i cambi che chiedono un intervento a chi aggiorna sono minor: si spiegano in `### Upgrade notes`;
  - `major` solo se lo chiede il maintainer.
- Le PR di sole docs, test, CI o Dependabot non cambiano la versione.
- Prima del bump si aggiorna il branch con `main`. Se nel frattempo su `main` è uscita un'altra versione, si aggiorna il branch e si rifà il bump con il numero successivo.
- `bump.py` cambia `VERSION`, tutti i `package.json` e `package-lock.json` che hanno una versione, e trasforma `## [Unreleased]` nella sezione della nuova versione. `python3 .github/standard/bump.py controlla` verifica che siano allineati; `python3 .github/standard/bump.py note X.Y.Z` stampa le note di una versione.

## CHANGELOG

`CHANGELOG.md` sta nella radice, è in inglese e si scrive per chi usa l'app, non per chi legge il codice.

```markdown
## [Unreleased]

### New
- **Short title** (#12): what changes for the user.

### Fixed
- What was wrong and how it works now (#15).

### Upgrade notes
- What to do when upgrading: migrations, changes to docker-compose.yml.
```

- Si usano solo le sezioni che servono. Ogni voce cita la issue o la PR.
- Le voci già scritte prima dello standard restano nella loro lingua.
- Gli aggiornamenti di Dependabot si raccolgono in una voce della versione successiva («Updated dependencies»).

## Rilascio

Unire la PR su `main` è l'okay al rilascio: la CI crea il tag `vX.Y.Z` e la release su GitHub con le note del CHANGELOG. I tag non si creano mai a mano.

Le immagini Docker si pubblicano con tre tag: `X.Y.Z`, `X.Y` e `latest`. Negli esempi di `docker-compose.yml` si consiglia `X.Y`, che riceve le correzioni da solo.

## Dependabot

Dependabot è il bot di GitHub che apre PR per aggiornare le dipendenze. In ogni repo `.github/dependabot.yml` (locale, perché ogni progetto ha i suoi pacchetti) segue queste regole:

- un controllo al mese (`interval: monthly`) per ogni ecosistema del progetto (npm, gomod, pip…), più `github-actions` e `docker`;
- gli aggiornamenti raggruppati in una PR per ecosistema (`groups`), con `labels: [manutenzione]`;
- nei gruppi solo `minor` e `patch` (`update-types: [minor, patch]` in ogni gruppo): una major arriva in una PR a sé, da provare e migrare da sola, perché più major insieme possono rompere la build (TehMaat/wayfinderr#127);
- gli aggiornamenti di sicurezza arrivano subito, come PR a sé, se nelle impostazioni del repo sono attivi «Dependabot alerts» e «Dependabot security updates» (`README.md` di questa cartella).

Il controllo della versione nella CI salta le PR di `dependabot[bot]`.

## Revisione trimestrale

Il primo giorno di ogni trimestre (gennaio, aprile, luglio, ottobre) il workflow «Standard» apre nel repo la issue «Revisione delle dipendenze · AAAA Tn», con le etichette `manutenzione` e `da-approvare`, e tre liste:

- i **runtime vicini alla fine del supporto** (entro 6 mesi, o già finiti): Node, Python, Go, Alpine, Debian e Ubuntu nei Dockerfile, nei workflow e nei file di versione, confrontati con [endoflife.date](https://endoflife.date);
- le **major in attesa**: le dipendenze di `package.json`, `go.mod`, `requirements*.txt` e `pyproject.toml` la cui ultima versione stabile ha una major più alta;
- le **PR di Dependabot da guardare**: con una major, con la CI rossa o aperte da più di 30 giorni.

Se non c'è niente da segnalare non si apre niente; se la issue del trimestre c'è già, si aggiorna. Approvata la issue, ogni voce che si decide di fare diventa una issue sua, migrata in una PR a sé, una alla volta, partendo dai runtime. Si lancia anche a mano: **Actions → Standard → Run workflow**, con «Revisione delle dipendenze adesso».

