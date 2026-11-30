#!/usr/bin/env python3
# File comune di TehMaat/unified-docs: non modificare qui.
"""Versione del progetto: VERSION, package.json e CHANGELOG.md allineati.

    python3 .github/standard/bump.py patch|minor|major   alza la versione
    python3 .github/standard/bump.py controlla           verifica che tutto sia allineato
    python3 .github/standard/bump.py note X.Y.Z          stampa le note di una versione

Si lancia dalla radice del repository.
"""

from __future__ import annotations

import datetime
import json
import re
import subprocess
import sys
from pathlib import Path

SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
UNRELEASED = "## [Unreleased]"
HEADING = re.compile(r"^## \[([^\]]+)\]", re.M)


def read_version(root: Path) -> str:
    version = (root / "VERSION").read_text(encoding="utf-8").strip()
    if not SEMVER.match(version):
        raise SystemExit(f"VERSION non è una versione valida: {version!r}")
    return version


def next_version(current: str, part: str) -> str:
    major, minor, patch = (int(n) for n in SEMVER.match(current).groups())
    if part == "major":
        return f"{major + 1}.0.0"
    if part == "minor":
        return f"{major}.{minor + 1}.0"
    if part == "patch":
        return f"{major}.{minor}.{patch + 1}"
    raise SystemExit(f"Parte sconosciuta: {part} (patch, minor o major)")


def package_files(root: Path) -> list[Path]:
    """I package.json e package-lock.json del repository che hanno una versione."""
    try:
        out = subprocess.run(
            ["git", "ls-files", "-z", "--", "package.json", "**/package.json", "package-lock.json", "**/package-lock.json"],
            cwd=root, capture_output=True, text=True, check=True,
        ).stdout
        names = [n for n in out.split("\0") if n]
    except (OSError, subprocess.CalledProcessError):
        names = [str(p.relative_to(root)) for p in root.rglob("package*.json")]
    files = []
    for name in sorted(set(names)):
        if "node_modules" in Path(name).parts or Path(name).name not in ("package.json", "package-lock.json"):
            continue
        path = root / name
        if path.is_file() and "version" in json.loads(path.read_text(encoding="utf-8")):
            files.append(path)
    return files


def package_versions(path: Path) -> list[str]:
    data = json.loads(path.read_text(encoding="utf-8"))
    versions = [data["version"]]
    if path.name == "package-lock.json" and "version" in data.get("packages", {}).get("", {}):
        versions.append(data["packages"][""]["version"])
    return versions


def set_package_version(path: Path, version: str) -> None:
    """Cambia solo la versione del pacchetto, senza riformattare il file."""
    text = path.read_text(encoding="utf-8")
    count = len(package_versions(path))
    # In package-lock.json le prime due "version" sono quella del pacchetto e quella di packages[""].
    pattern = re.compile(r'("version"\s*:\s*")[^"]*(")')
    text = pattern.sub(lambda m: m.group(1) + version + m.group(2), text, count=count)
    path.write_text(text, encoding="utf-8")
    if set(package_versions(path)) != {version}:
        raise SystemExit(f"{path}: non sono riuscito a cambiare la versione")


def notes(changelog: str, version: str) -> str | None:
    matches = list(HEADING.finditer(changelog))
    for i, m in enumerate(matches):
        if m.group(1) == version:
            end = matches[i + 1].start() if i + 1 < len(matches) else len(changelog)
            body = changelog[m.end():end].split("\n", 1)
            return body[1].strip() if len(body) > 1 else ""
    return None


def check(root: Path) -> list[str]:
    errors = []
    version = read_version(root)
    for path in package_files(root):
        for found in package_versions(path):
            if found != version:
                errors.append(f"{path.relative_to(root)}: versione {found}, in VERSION c'è {version}")
    changelog_path = root / "CHANGELOG.md"
    if not changelog_path.is_file():
        errors.append("Manca CHANGELOG.md")
    else:
        changelog = changelog_path.read_text(encoding="utf-8")
        if UNRELEASED not in changelog:
            errors.append(f"In CHANGELOG.md manca la sezione {UNRELEASED}")
        if version != "0.0.0" and notes(changelog, version) is None:
            errors.append(f"In CHANGELOG.md manca la sezione ## [{version}]")
    return errors


def bump(root: Path, part: str, today: datetime.date | None = None) -> str:
    old = read_version(root)
    new = next_version(old, part)
    changelog_path = root / "CHANGELOG.md"
    changelog = changelog_path.read_text(encoding="utf-8")
    if UNRELEASED not in changelog:
        raise SystemExit(f"In CHANGELOG.md manca la sezione {UNRELEASED}")
    if not notes(changelog, "Unreleased"):
        raise SystemExit(f"La sezione {UNRELEASED} è vuota: scrivi prima le voci della versione")
    date = (today or datetime.date.today()).isoformat()
    changelog = changelog.replace(UNRELEASED, f"{UNRELEASED}\n\n## [{new}] - {date}", 1)
    changelog_path.write_text(changelog, encoding="utf-8")
    (root / "VERSION").write_text(new + "\n", encoding="utf-8")
    for path in package_files(root):
        set_package_version(path, new)
    return new


def main(argv: list[str]) -> int:
    root = Path.cwd()
    if len(argv) == 2 and argv[1] in ("patch", "minor", "major"):
        print(f"{read_version(root)} → {bump(root, argv[1])}")
        return 0
    if len(argv) == 2 and argv[1] == "controlla":
        errors = check(root)
        for error in errors:
            print(error, file=sys.stderr)
        if not errors:
            print(f"Versione {read_version(root)}: tutto allineato.")
        return 1 if errors else 0
    if len(argv) == 3 and argv[1] == "note":
        text = notes((root / "CHANGELOG.md").read_text(encoding="utf-8"), argv[2].removeprefix("v"))
        if text is None:
            print(f"In CHANGELOG.md non c'è la sezione {argv[2]}", file=sys.stderr)
            return 1
        print(text)
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
