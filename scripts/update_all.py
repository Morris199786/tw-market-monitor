"""Daily pipeline: preserve independent updates even when AI coverage is insufficient."""
from __future__ import annotations
import subprocess
import os
import tempfile
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TASKS = [
    'update_master.py',
    'update_close.py',
    'update_institutional.py',
    'update_stock_detail.py',
    'build_advanced_flows.py',
    'repair_ai_candles.py',
    'update_heatmap.py',
    'update_sector_turnover.py',
    'collect_ai_universe.py',
    'update_ai_portfolio.py',
]


def main() -> int:
    with tempfile.TemporaryDirectory(prefix='daily-market-') as temp:
        env = {**os.environ, 'MIS_RUN_CACHE': str(Path(temp) / 'mis.json')}
        return run_tasks(env)


def run_tasks(env):
    failures = []
    for name in TASKS:
        if name == 'build_advanced_flows.py' and any(t in (
                'update_master.py', 'update_close.py', 'update_institutional.py', 'update_stock_detail.py'
        ) for t, _ in failures):
            print('Retaining published flows after source failure', flush=True)
            continue
        if name in ('collect_ai_universe.py','update_ai_portfolio.py') and any(t in ('update_master.py','update_close.py','repair_ai_candles.py') for t,_ in failures):
            print('SKIP dependent AI task after source failure:',name,flush=True)
            continue
        print(f'\n== {name} ==', flush=True)
        result = subprocess.run([sys.executable, str(ROOT / 'scripts' / name)], cwd=ROOT, env=env)
        if result.returncode:
            failures.append((name, result.returncode))
            print(f'::error title=Daily update failed::{name} exited {result.returncode}', flush=True)
        else:
            print(f'OK {name}', flush=True)
    if failures:
        print('FAILED TASKS: ' + ', '.join(f'{name} ({code})' for name, code in failures), flush=True)
        return 1
    print('Daily update completed successfully', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())


