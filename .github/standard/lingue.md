# Lingue

<!-- File comune di TehMaat/unified-docs: non modificare qui. -->

| Cosa | Lingua |
|---|---|
| Chat con il maintainer, issue, PR, commenti, commit | italiano |
| `CLAUDE.md` e pagine dello standard | italiano |
| `README.md`, `docs/en/` | inglese |
| `README.it.md`, `docs/it/` | italiano |
| Interfaccia dell'app | italiano e inglese |
| `CHANGELOG.md` | inglese |
| Codice, nomi, commenti nel codice | inglese |

## README e docs

- Le due versioni dicono le stesse cose: chi cambia una pagina cambia anche l'altra, nella stessa PR.
- In cima a ogni pagina c'è il link all'altra lingua.
- Le pagine hanno lo stesso nome nelle due cartelle (`docs/en/installation.md` e `docs/it/installation.md`), così i link si traducono cambiando solo la cartella.

La struttura comune di README e docs (banner, badge, avvisi, sezioni, immagini) è in [readme.md](readme.md). `python3 .github/standard/lingue.py` controlla che ci siano tutte e due le lingue.

## Interfaccia

- Ogni testo che l'utente vede sta nei file di traduzione, in italiano e in inglese. Mai scritto direttamente nel codice.
- Un testo nuovo si aggiunge in entrambe le lingue nella stessa PR.
- La lingua si sceglie dal browser o dalle impostazioni. Se manca una traduzione si mostra l'inglese.
- Un'app che oggi ha una lingua sola si traduce con una issue a sé.
