#!/usr/bin/env python3
"""Prepare Cloudflare Pages assets without changing the tracked source data."""
import gzip
import json
import shutil
import subprocess
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.pages-output'
LIMIT = 25 * 1024 * 1024
CHUNK = 8 * 1024 * 1024
# The broker inbox is a processing ledger, not a website data source.
BACKEND_ONLY = {'data/report_inbox.json', 'data/shared_financial_archive.json'}
TOP = {'assets', 'data', 'config', 'research'}

def write(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(',', ':'), allow_nan=False), encoding='utf-8')

def build_insider_note_pool(folder):
    """Add an optional wire format to the Pages copy only. Keep both existing fallbacks."""
    manifest_path = folder / 'ui_manifest.json'
    source = folder / 'ui_latest.json.gz'
    if not manifest_path.is_file() or not source.is_file():
        return
    try:
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
        with gzip.open(source, 'rb') as stream:
            # Bound the optional optimization's memory cost as history grows.
            max_bytes = 192 * 1024 * 1024
            raw = stream.read(max_bytes + 1)
            if len(raw) > max_bytes:
                return
            snapshot = json.loads(raw)
            del raw
        if (not manifest.get('version') or snapshot.get('ui_version') != manifest['version']
                or 'ui_row_shards' in snapshot or 'note_pool_v1' in snapshot
                or 'note_pool_v1' in manifest or not snapshot.get('prices')):
            return
        # Replacing the strings in place keeps row order, repeated notes and all other fields.
        indices = {}
        counts = {}
        for name in ('transactions', 'sales'):
            rows = snapshot[name]
            if not isinstance(rows, list):
                return
            counts[name] = len(rows)
            for row in rows:
                for field in ('filing_footnotes', 'footnotes'):
                    notes = row[field]
                    if not isinstance(notes, list) or not all(isinstance(note, str) for note in notes):
                        return
                    row[field] = [indices.setdefault(note, len(indices)) for note in notes]
        if not indices:
            return
        snapshot['note_pool_v1'] = list(indices)
        raw = json.dumps(snapshot, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
        packed = gzip.compress(raw.encode('utf-8'), compresslevel=6, mtime=0)
    except (ValueError, TypeError, KeyError, AttributeError, OSError, EOFError, zlib.error) as error:
        print(f'Optional insider note pool skipped ({type(error).__name__})')
        return
    if len(packed) >= min(source.stat().st_size, LIMIT):
        return
    (folder / 'notes_pooled_v1.json.gz').write_bytes(packed)
    manifest['note_pool_v1'] = {**counts, 'size': len(indices)}
    write(manifest_path, manifest)
    print(f'Insider note pool: {len(indices):,} unique notes, {len(packed):,} bytes')

def build_site_data():
    """Add small browser indexes, hashed from the published copies of the data.

    The page uses the full files without them, so a failure must not block a release.
    """
    try:
        subprocess.run(['node', str(ROOT / 'scripts/build_site_data.mjs'), str(OUT)], check=True, timeout=120)
    except (OSError, subprocess.SubprocessError) as error:
        shutil.rmtree(OUT / 'data/site', ignore_errors=True)
        print(f'Optional browser indexes skipped ({type(error).__name__})')

def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()
    for src in ROOT.iterdir():
        if src.is_dir() and src.name in TOP:
            shutil.copytree(src, OUT / src.name, ignore=shutil.ignore_patterns('__pycache__', '.git', 'node_modules'))
        elif src.is_file() and (src.suffix in {'.html','.js','.css','.json','.csv','.svg','.png','.ico','.webmanifest','.txt'} or src.name in {'_headers','_redirects','_routes.json'}):
            shutil.copy2(src, OUT / src.name)
    for name in BACKEND_ONLY:
        (OUT / name).unlink(missing_ok=True)
    from report_coverage import index_public
    index_public(ROOT / 'data', OUT / 'data', write)
    build_insider_note_pool(OUT / 'data/us_insider')
    build_site_data()
    # Byte splitting preserves the complete ledger (all fields, all history),
    # including future schema changes, without splitting UTF-8 incorrectly.
    source = OUT / 'data/ai_portfolio.json'
    if source.exists():
        raw = source.read_bytes()
        json.loads(raw)
        if len(raw) > CHUNK:
            folder = source.parent / 'ai_portfolio_parts'
            if folder.exists():
                shutil.rmtree(folder)
            folder.mkdir()
            parts = []
            for i, offset in enumerate(range(0, len(raw), CHUNK)):
                part = folder / f'{i:05d}.bin'
                part.write_bytes(raw[offset:offset+CHUNK])
                parts.append('ai_portfolio_parts/' + part.name)
            write(source, {'format':'portfolio-byte-parts-v1','parts':parts,'bytes':len(raw)})
            assert b''.join((source.parent / p).read_bytes() for p in parts) == raw
            print(f'Portfolio: {len(raw):,} bytes split into {len(parts)} lossless parts')
    oversized = [(p.relative_to(OUT),p.stat().st_size) for p in OUT.rglob('*') if p.is_file() and p.stat().st_size > LIMIT]
    if oversized:
        raise SystemExit('Pages asset size limit exceeded: ' + ', '.join(f'{p}: {n:,}' for p,n in oversized))
    print('Pages asset validation passed')

if __name__ == '__main__':
    main()
