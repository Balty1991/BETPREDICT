#!/usr/bin/env python3
"""Caută chei / tokenuri în fișierele care ajung publice (data/, api/ publicat). Afișează doar fișierul, linia și TIPUL
găsit — niciodată valoarea. Ieșire 1 dacă găsește ceva (11.12)."""
import re
import sys
from pathlib import Path

PATTERNS = {
    "cheie API în URL/JSON": re.compile(r"""(?i)\b(api[_-]?key|apikey|access[_-]?token|auth[_-]?token|secret)\b["']?\s*[:=]\s*["']?[A-Za-z0-9_\-]{16,}"""),
    "Bearer token": re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._\-]{20,}"),
    "token GitHub": re.compile(r"\b(ghp|gho|ghs|ghu)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}"),
    "cheie AWS": re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    "cheie privată": re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    "token în query": re.compile(r"(?i)[?&](token|key|api_key|apikey)=[A-Za-z0-9_\-]{16,}"),
}
# adrese publice cunoscute care au „?key=” fără să fie secret (imagini de pe CDN-ul Superbet)
ALLOW = re.compile(r"superbet-content\.freetls\.fastly\.net/assets/[0-9a-f\-]+[^\s\"']*")
EXT = {".json", ".js", ".txt", ".csv", ".html", ".md", ".yml", ".yaml", ".xml"}


def scan(root: Path):
    hits = []
    for f in sorted(root.rglob("*")):
        if not f.is_file() or f.suffix.lower() not in EXT or f.stat().st_size > 50_000_000:
            continue
        try:
            text = f.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for i, line in enumerate(text.splitlines(), 1):
            line = ALLOW.sub("", line)
            for name, rx in PATTERNS.items():
                if rx.search(line):
                    hits.append((f, i, name))
    return hits


def main(argv):
    roots = [Path(a) for a in argv[1:]] or [Path("data")]
    hits = [h for r in roots if r.exists() for h in scan(r)]
    for f, i, name in hits:
        print(f"::error file={f},line={i}::posibil secret ({name}) — verifică fișierul; valoarea nu e afișată")
    print(f"scanare secrete: {len(hits)} găsite în {', '.join(map(str, roots))}")
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
