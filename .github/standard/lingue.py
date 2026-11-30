#!/usr/bin/env python3
# File comune di TehMaat/unified-docs: non modificare qui.
"""Controlla che README e docs ci siano in inglese e in italiano.

    python3 .github/standard/lingue.py

Si lancia dalla radice del repository. Un repo con una lingua sola (né README.it.md,
né docs/en, né docs/it) viene saltato: la traduzione è un lavoro a sé, con la sua issue.
"""

from __future__ import annotations

import sys
from pathlib import Path


def pages(folder: Path) -> set[str]:
    return {p.relative_to(folder).as_posix() for p in folder.rglob("*.md")} if folder.is_dir() else set()


def check(root: Path) -> list[str] | None:
    en, it = root / "docs/en", root / "docs/it"
    if not ((root / "README.it.md").is_file() or en.is_dir() or it.is_dir()):
        return None
    errors = []
    for name, other in (("README.md", "README.it.md"), ("README.it.md", "README.md")):
        path = root / name
        if not path.is_file():
            errors.append(f"manca {name}")
        elif other not in path.read_text(encoding="utf-8"):
            errors.append(f"{name} non ha il link a {other}")
    if (root / "docs").is_dir():
        a, b = pages(en), pages(it)
        if not a and not b:
            errors.append("in docs/ mancano docs/en/ e docs/it/")
        for page in sorted(a - b):
            errors.append(f"docs/en/{page} non ha la versione in docs/it/")
        for page in sorted(b - a):
            errors.append(f"docs/it/{page} non ha la versione in docs/en/")
    return errors


def main() -> int:
    errors = check(Path.cwd())
    if errors is None:
        print("Una lingua sola: controllo delle lingue saltato.")
        return 0
    for error in errors:
        print(error, file=sys.stderr)
    if not errors:
        print("README e docs ci sono in inglese e in italiano.")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
