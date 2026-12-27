"""Repair legacy 600+ aggregates from local, unrounded TDCC share counts.

Usage: python scripts/backfill_holder_tiers.py /path/to/archive
Use YYYY-MM-DD.csv (date,stock_id,level,shares) or YYYY.parquet (requires
DuckDB for this one-off operation only). Never estimate a missing level.
"""
import argparse
import csv
import json
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def source_rows(archive, day):
    csv_path = archive / f"{day}.csv"
    if csv_path.exists():
        with csv_path.open(encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                if row["date"] != day:
                    raise ValueError(f"Unexpected date in {csv_path}")
                yield row["stock_id"], int(row["level"]), int(row["shares"])
    else:
        import duckdb

        year_file = archive / f"{day[:4]}.parquet"
        yield from duckdb.execute(
            "SELECT stock_id, level, shares FROM read_parquet(?) WHERE date = ?",
            [str(year_file), day],
        ).fetchall()


def repair(snapshot, rows):
    if snapshot.get("tier_version") == 2:
        return
    date = snapshot["date"]
    levels = {code: {} for code in snapshot["stocks"]}
    for code, level, shares in rows:
        if code not in levels or level not in (12, 13, 14, 15, 17):
            continue
        if level in levels[code] or shares is None or shares < 0:
            raise ValueError(f"{date} {code}: duplicate or invalid level {level}")
        levels[code][level] = shares
    for code, stock in snapshot["stocks"].items():
        counts = levels[code]
        if len(counts) != 5:
            raise ValueError(f"{date} {code}: insufficient data to correct 400+")
        old = counts[13] + counts[14] + counts[15]
        corrected = old + counts[12]
        if (stock["date"] != date or counts[17] != stock["total"] or
                counts[15] != stock["1000"] or old != stock["400"] or
                not counts[17] or corrected > counts[17]):
            raise ValueError(f"{date} {code}: snapshot and archive disagree")
        stock["400"] = corrected
        stock["400_ratio"] = corrected / counts[17] * 100
    snapshot["tier_version"] = 2


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    archive = parser.parse_args().archive
    pending = {}
    for path in sorted((ROOT / "data/history/holders").glob("????????.json")):
        snapshot = json.loads(path.read_text(encoding="utf-8"))
        if snapshot.get("tier_version") == 2:
            continue
        if snapshot["date"] != path.stem:
            raise ValueError(f"Incorrect file date in {path}")
        day = datetime.strptime(path.stem, "%Y%m%d").date().isoformat()
        repair(snapshot, source_rows(archive, day))
        pending[path] = snapshot
    # Check every week before replacing any file.
    for path, snapshot in pending.items():
        path.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Updated {len(pending)} snapshots")


if __name__ == "__main__":
    main()
