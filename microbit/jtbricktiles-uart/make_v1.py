#!/usr/bin/env python3
"""Make main-v1.ts for the micro:bit V1 from main.ts.

The lines between "// V2 BEGIN" and "// V2 END" are removed, and the
"//V1 " marks are taken off, so the V1 program answers "?V2 only" to the
commands of the micro:bit V2 only and fits in the smaller flash of the V1.
"""

import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
HEADER = "// Generated from main.ts by make_v1.py for the micro:bit V1; do not edit.\n"


def make_v1(source):
    """Return the V1 program made from the text of main.ts."""
    lines = []
    skipping = False
    for line in source.splitlines(keepends=True):
        mark = line.strip()
        if mark == "// V2 BEGIN":
            if skipping:
                raise ValueError("nested // V2 BEGIN")
            skipping = True
        elif mark == "// V2 END":
            if not skipping:
                raise ValueError("// V2 END without // V2 BEGIN")
            skipping = False
        elif skipping:
            continue
        elif line.startswith("//V1 "):
            lines.append(line[len("//V1 "):])
        else:
            lines.append(line)
    if skipping:
        raise ValueError("// V2 BEGIN without // V2 END")
    return HEADER + "".join(lines)


def main():
    source = (HERE / "main.ts").read_text(encoding="utf-8")
    try:
        result = make_v1(source)
    except ValueError as error:
        print(f"make_v1.py: {error}", file=sys.stderr)
        return 1
    (HERE / "main-v1.ts").write_text(result, encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
