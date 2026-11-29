#!/usr/bin/env python3
"""Refresh Remi's trend numbers from the viral radar Base.

For every format in the `const TPL=[...]` array inside remi/index.html, look up
the row with the same name in the viral radar's "Viral Formats" table and
rewrite only `heat` and `trending` in place. Every other field and all
formatting stay as they are. `bench` / `benchN` are deliberately NOT synced:
they are the small-account benchmark Remi shows a side-poster, while the Base's
"Top Views" is the view count of the biggest source video. Different number.

Mapping (Base column -> TPL field):
  Heat           -> heat      (rounded to an integer)
  New in 7 Days  -> trending  (true when at least one new example in 7 days)

Rows are matched by slug: the Base's "Format" name lowercased with every run of
non-alphanumerics turned into "-" must equal the TPL id. No fuzzy matching; an
id with zero or several matches is reported and the script exits 1.

Reads the Base through `lark-cli base +record-list --as user` (Python stdlib
only). Pass --from <file.ndjson> to use an already exported file instead.
No tokens are stored here: lark-cli keeps its own login.
"""
import argparse
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_HTML = os.path.join(HERE, "..", "index.html")
# Viral radar Base (document id, not a secret) and its English "Viral Formats" table.
DEFAULT_BASE = "ZA2VbCqY9aihGAs53esuSyMUspg"
DEFAULT_TABLE = "tblVb79nICpM6coY"
FIELDS = ["Format", "Heat", "New in 7 Days"]

DATA_START = "/* ============ DATA ============ */"
DATA_END = "/* ============ HELPERS ============ */"


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", (name or "").lower()).strip("-")




def fetch_rows(base, table, path):
    cleanup = None
    if path is None:
        # lark-cli only writes under the current directory, /tmp or ~/files.
        path = cleanup = os.path.join(os.getcwd(), f".radar-{os.getpid()}.ndjson")
        cmd = ["lark-cli", "base", "+record-list", "--base-token", base, "--table-id", table,
               "--as", "user", "--format", "ndjson", "--output", path, "--overwrite"]
        for f in FIELDS:
            cmd += ["--field-id", f]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode != 0:
            sys.exit(f"lark-cli failed ({res.returncode}):\n{res.stderr or res.stdout}")
        try:
            meta = json.loads(res.stdout)
            if meta.get("has_more"):
                sys.exit("Base returned more rows than one page; raise the limit before syncing.")
        except json.JSONDecodeError:
            pass
    with open(path, encoding="utf-8") as fh:
        rows = [json.loads(line) for line in fh if line.strip()]
    if cleanup:
        for f in (cleanup, cleanup.replace(".ndjson", ".manifest.json")):
            try:
                os.remove(f)
            except OSError:
                pass
    by_slug = {}
    for r in rows:
        by_slug.setdefault(slug(r.get("Format")), []).append(r)
    return by_slug


def parse_entries(block):
    """Return (id, line_index) for every entry line of the TPL array only."""
    out, inside = [], False
    for i, line in enumerate(block):
        if line.startswith("const TPL=["):
            inside = True
            continue
        if inside and line.startswith("];"):
            break
        if inside:
            m = re.match(r"\s*\{id:'([^']+)'", line)
            if m:
                out.append((m.group(1), i))
    if not out:
        sys.exit("could not find the TPL array in the DATA block")
    return out


def read_current(line):
    heat = re.search(r"\bheat:(\d+(?:\.\d+)?)", line)
    return {
        "heat": float(heat.group(1)) if heat else None,
        "trending": bool(re.search(r"\btrending:true\b", line)),
    }


def rewrite(line, new):
    line, n1 = re.subn(r"\bheat:\d+(?:\.\d+)?", f"heat:{new['heat']}", line, count=1)
    if not n1:
        raise ValueError("entry is missing heat")
    has = bool(re.search(r"\btrending:true,", line))
    if new["trending"] and not has:
        line, n = re.subn(r"(\beasy:\d+,)", r"\1trending:true,", line, count=1)
        if not n:
            raise ValueError("could not place trending flag (no easy: field)")
    elif has and not new["trending"]:
        line = line.replace("trending:true,", "", 1)
    return line


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--html", default=DEFAULT_HTML, help="path to index.html (default: remi/index.html)")
    ap.add_argument("--base-token", default=DEFAULT_BASE)
    ap.add_argument("--table-id", default=DEFAULT_TABLE)
    ap.add_argument("--from", dest="from_file", help="NDJSON export to read instead of calling lark-cli")
    ap.add_argument("--dry-run", action="store_true", help="print the table, do not write")
    args = ap.parse_args()

    with open(args.html, encoding="utf-8") as fh:
        text = fh.read()
    s = text.index(DATA_START)
    e = text.index(DATA_END, s)
    head, block, tail = text[:s], text[s:e], text[e:]
    lines = block.split("\n")

    by_slug = fetch_rows(args.base_token, args.table_id, args.from_file)

    rows_out, errors = [], []
    for tid, idx in parse_entries(lines):
        old = read_current(lines[idx])
        hits = by_slug.get(tid, [])
        if len(hits) != 1:
            errors.append(f"{tid}: {'no match' if not hits else f'{len(hits)} rows match'} in Base")
            rows_out.append((tid, old, None))
            continue
        r = hits[0]
        if r.get("Heat") is None:
            errors.append(f"{tid}: Base row '{r.get('Format')}' has no Heat")
            rows_out.append((tid, old, None))
            continue
        new = {
            "heat": int(round(float(r["Heat"]))),
            "trending": (r.get("New in 7 Days") or 0) > 0,
        }
        rows_out.append((tid, old, new))
        lines[idx] = rewrite(lines[idx], new)

    w = max(len(t) for t, _, _ in rows_out)
    print(f"{'id':<{w}}  {'heat':>9}  trending")
    for tid, old, new in rows_out:
        if new is None:
            print(f"{tid:<{w}}  {'UNMATCHED':>9}")
            continue
        ch = lambda a, b: f"{a}→{b}" if a != b else f"{b}"
        print(f"{tid:<{w}}  {ch(int(old['heat']) if old['heat'] is not None else '?', new['heat']):>9}  "
              f"{ch(str(old['trending']).lower(), str(new['trending']).lower())}")

    if errors:
        print("\n" + "\n".join(errors), file=sys.stderr)
        print("Nothing written: every id must match exactly one Base row.", file=sys.stderr)
        return 1
    if args.dry_run:
        print("\n(dry run, nothing written)")
        return 0
    with open(args.html, "w", encoding="utf-8") as fh:
        fh.write(head + "\n".join(lines) + tail)
    print(f"\nWrote {len(rows_out)} entries to {os.path.relpath(args.html)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
