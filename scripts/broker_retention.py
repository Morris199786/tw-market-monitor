"""Remove Drive broker records by upload month, keeping independent LINE data."""
import hashlib
import json
import os
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

TZ = ZoneInfo('Asia/Taipei')
FOLDER = '1HCAfe0ohQIucD0ob3ziLI_JgePh0Uy9L'
DATA = Path('data')


def cutoff(now):
    # On days 1-14 use the previous mid-month boundary.
    year, month = divmod(now.year * 12 + now.month - 1 - 2 - (now.day < 15), 12)
    return datetime(year, month + 1, 1, tzinfo=TZ)


def expired_files(boundary):
    params = {
        'q': f"'{FOLDER}' in parents and trashed = false",
        'fields': 'nextPageToken,incompleteSearch,files(id,createdTime,mimeType)',
        'pageSize': 1000, 'supportsAllDrives': 'true', 'includeItemsFromAllDrives': 'true',
    }
    ids = set()
    seen = 0
    while True:
        req = Request('https://www.googleapis.com/drive/v3/files?' + urlencode(params),
                      headers={'Authorization': 'Bearer ' + os.environ['ACCESS_TOKEN']})
        with urlopen(req, timeout=60) as response:
            page = json.load(response)
        if page.get('incompleteSearch'):
            raise RuntimeError('Incomplete Drive listing')
        for item in page['files']:
            seen += 1
            if datetime.fromisoformat(item['createdTime'].replace('Z', '+00:00')) < boundary:
                ids.add(item['id'])
        if not page.get('nextPageToken'):
            break
        params['pageToken'] = page['nextPageToken']
    if not seen:
        raise RuntimeError('Empty Drive listing, verify folder access')
    return ids


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode()


def save(path, obj, pretty=False):
    raw = json.dumps(obj, ensure_ascii=False, indent=2).encode() if pretty else compact(obj)
    path.write_bytes(raw)


def prune(ids, boundary):
    inbox = read(DATA / 'report_inbox.json')
    if inbox['folder_id'] != FOLDER:
        raise ValueError('Wrong Drive folder')
    reports = read(DATA / 'reports.json')
    manifest = read(DATA / 'research_manifest.json')
    meta = read(DATA / 'research_meta.json')
    if manifest['count'] != len(meta) or manifest['version'] != 2:
        raise ValueError('Unexpected research index')
    removed = {}
    for name, obj, key in [('report_inbox', inbox, 'drive_file_id'),
                           ('reports', reports, 'source_file_id')]:
        before = len(obj['items'])
        obj['items'] = [r for r in obj['items'] if (r.get(key) or r.get('id')) not in ids]
        removed[name] = before - len(obj['items'])
        if removed[name]:
            save(DATA / (name + '.json'), obj, pretty=True)

    folder = DATA / 'research_shards'
    new_meta, shards, mapped, obsolete = [], [], {}, []
    pos = 0
    for shard in manifest['shards']:
        filename = shard['file']
        if Path(filename).name != filename:
            raise ValueError('Invalid path')
        path = folder / filename
        block = read(path)
        kept, rows = [], []
        if len(block['items']) != shard['count']:
            raise ValueError('Inconsistent shard count')
        for record in block['items']:
            row = meta[pos]
            if row['id'] != record['id'] or row['file'] != filename:
                raise ValueError('Index not aligned')
            if record.get('source_kind') == 'broker' and (record.get('source_file_id') or record['id']) in ids:
                mapped[pos] = None
            else:
                mapped[pos] = len(new_meta) + len(rows)
                kept.append(record)
                rows.append(row)
            pos += 1
        if len(kept) != shard['count']:
            obsolete.append(path)
            if not kept:
                continue
            block['items'] = kept
            raw = compact(block)
            name = filename.rsplit('-', 1)[0] + '-' + hashlib.sha256(raw).hexdigest()[:12] + '.json'
            (folder / name).write_bytes(raw)
            shard.update(file=name, count=len(kept), bytes=len(raw))
            for row in rows:
                row['file'] = name
        new_meta.extend(rows)
        shards.append(shard)
    if pos != len(meta):
        raise ValueError('Incomplete shard scan')
    removed['broker_index'] = len(meta) - len(new_meta)
    if obsolete:
        for bucket in range(manifest['search_buckets']):
            path = DATA / 'research_search' / f'{bucket:02d}.json'
            index = read(path)
            for gram, refs in list(index.items()):
                refs = [mapped[i] for i in refs if mapped[i] is not None]
                if refs:
                    index[gram] = refs
                else:
                    del index[gram]
            save(path, index)
        manifest.update(count=len(new_meta), shards=shards,
                        broker_count=manifest['broker_count'] - removed['broker_index'])
        if manifest['broker_count'] != sum(r['source_kind'] == 'broker' for r in new_meta):
            raise ValueError('Broker count mismatch')
        save(DATA / 'research_meta.json', new_meta)
        save(DATA / 'research_manifest.json', manifest)
        for path in obsolete:
            path.unlink()
    # Keep processed IDs so retries cannot ingest expired files again.
    receipt = {'keep_from': boundary.date().isoformat(), 'drive_candidates': len(ids),
               'removed': removed}
    save(DATA / 'broker_retention.json', receipt)
    print(receipt)


if __name__ == '__main__':
    start = cutoff(datetime.now(TZ))
    prune(expired_files(start), start)
