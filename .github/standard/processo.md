# Processo

<!-- File comune di TehMaat/unified-docs: non modificare qui. -->

## Proposte e issue

1. **Si cerca** una issue aperta sullo stesso tema: se c'è, si aggiunge lì con un commento.
2. **Si analizza** la proposta sul codice e sulle docs: cosa tocca, come si potrebbe fare, alternative, rischi, domande aperte.
3. **Si apre la issue**, in italiano, con le sezioni del modulo giusto (`.github/ISSUE_TEMPLATE/`). Quando la issue si apre dall'API il modulo non compare: si scrivono le stesse sezioni a mano e si mettono le stesse etichette.
   - **Proposta** (`novità` o `correzione`, più `da-approvare`): Cosa si chiede · Perché · Analisi · Alternative e rischi · Criteri di accettazione · Domande aperte · Decisioni prese.
   - **Problema** (`correzione`, `da-approvare`): Cosa succede · Cosa ci si aspetta · Come riprodurlo · Versione e ambiente · Log · Analisi.
   - **Idea per dopo** (`idea`): Idea · Perché · Note. Niente analisi finché non diventa una proposta.
4. **Si dà il link al maintainer e ci si ferma.** Si lavora solo dopo l'okay: l'etichetta `approvata` o un commento, nella issue o in chat. Fa eccezione la proposta che dice esplicitamente «vai».
5. Una proposta con più cose indipendenti diventa più issue. Una troppo grande per una PR diventa una issue madre con sotto-issue.
6. Le idee nate durante il lavoro, anche quelle di Claude, diventano issue nuove e non si realizzano di propria iniziativa. Fanno parte del lavoro solo le correzioni necessarie a chiudere la issue (test che falliscono, osservazioni della revisione).

Le domande e le spiegazioni che non cambiano niente nel repo non hanno bisogno di una issue.

## Etichette

| Etichetta | Uso |
|---|---|
| `novità` | una funzione nuova o un comportamento diverso |
| `correzione` | qualcosa che non funziona come dovrebbe |
| `docs` | solo documentazione |
| `manutenzione` | dipendenze, CI, pulizia del codice |
| `idea` | da valutare più avanti |
| `da-approvare` | aspetta l'okay del maintainer |
| `approvata` | okay dato: si può lavorare |
| `in-corso` | c'è un branch al lavoro |
| `in-revisione` | c'è una PR da rivedere |

Quando si comincia il lavoro: `approvata` → `in-corso`. Quando si apre la PR: `in-corso` → `in-revisione`.

## Branch, PR e commit

- Un branch per issue, nominato `claude/…`, `feature/…`, `fix/…`, `docs/…` o `chore/…`. Un branch da tenere per sempre si chiama `keep/…`.
- La PR segue `.github/pull_request_template.md`, contiene `Closes #N` (si chiude la issue al merge) e la versione nel titolo o nella descrizione.
- Nella stessa PR cambiano codice, test, docs nelle due lingue, screenshot, diagrammi e CHANGELOG.
- Commit: una riga breve in italiano, senza prefissi. Il corpo solo quando serve spiegare un perché.
