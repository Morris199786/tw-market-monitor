"""Build the 2015-07-01..2018-04-30 panel from the GitHub Actions backfill package (build_p2018.py output) with prep.py's logic.
Usage: python research/newmodel/prep_1518.py <package_dir p1518> <out.npz>
No hand-entered reduction terms exist for this period: reductions use prep.py's value-preserving fallback."""
import json, sys, pathlib, tempfile, os
sys.path.insert(0, os.path.dirname(__file__)); import prep
pkg, out = sys.argv[1], sys.argv[2]
root = pathlib.Path(tempfile.mkdtemp()); (root / "p1518").symlink_to(pathlib.Path(pkg).resolve())
for p in ("p2019_2020", "p2021_2022", "p2023_2024", "p2025_2026"):
    (root / p).mkdir(); (root / p / "manual.json").write_text("[]")
extra = root / "extra.json"; extra.write_text("[]")
prep.DEV_END = "2018-04-30"; prep.PERIODS = [("p1518", "2015-07-01", "2018-04-30")]
prep.main(str(root), out, str(extra))
