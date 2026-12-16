"""Publish report PDFs on the site and push a LINE summary through the Worker.

  python scripts/report_line/run.py us-news      # 美股盤前／盤後新聞
  python scripts/report_line/run.py tw-limit-up  # 台股盤中漲停說明

PDFs live under assets/reports/ on main and are linked through jsDelivr:
https://cdn.jsdelivr.net/gh/Morris199786/tw-market-monitor@<commit>/assets/reports/... . The LINE push only
happens when LINE_PUSH=true; otherwise it is a dry run that prints the text.
The push secret is only ever sent in the Authorization header.
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))

# The Pages site sits behind Cloudflare Access, and raw.githubusercontent.com serves
# PDFs as application/octet-stream, which LINE's in-app browser shows as a blank page.
# jsDelivr serves the same GitHub file as application/pdf. Pinning the commit keeps
# the link immutable, so a corrected PDF never hides behind a cached older copy.
CDN = 'https://cdn.jsdelivr.net/gh/Morris199786/tw-market-monitor@{sha}/{path}'
WORKER = 'https://line-pdf-upload.morris860910.workers.dev/report/push'
US_DIR = 'assets/reports/us-news'
TW_DIR = 'assets/reports/tw-limit-up'
DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')


def log(*args):
    print(*args, flush=True)


def git_show(ref, path):
    if not ref or set(ref) == {'0'}:
        return None
    try:
        return subprocess.check_output(['git', 'show', f'{ref}:{path}'], cwd=ROOT, stderr=subprocess.DEVNULL)
    except subprocess.CalledProcessError:
        return None


def blob_sha(data):
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


def github(method, path, body=None):
    req = urllib.request.Request(
        'https://api.github.com/repos/' + os.environ['GITHUB_REPOSITORY'] + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'Authorization': 'Bearer ' + os.environ['GITHUB_TOKEN'], 'Accept': 'application/vnd.github+json',
                 'X-GitHub-Api-Version': '2022-11-28'})
    with urllib.request.urlopen(req, timeout=60) as response:
        return json.load(response)


def last_commit(path):
    commits = github('GET', f'/commits?sha=main&path={path}&per_page=1')
    if not commits:
        raise SystemExit(f'{path} is not on main')
    return commits[0]['sha']


def publish(path, data, message):
    """Commit one file to main through the contents API (no workflows fire for it)."""
    for attempt in range(4):
        try:
            current = github('GET', f'/contents/{path}?ref=main')
            sha = current.get('sha')
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
            sha = None
        if sha == blob_sha(data):
            log(f'{path} unchanged on main')
            return last_commit(path)
        body = {'message': message, 'branch': 'main', 'content': base64.b64encode(data).decode()}
        if sha:
            body['sha'] = sha
        try:
            result = github('PUT', f'/contents/{path}', body)
            log(f'Published {path} in commit {result["commit"]["sha"][:7]}')
            return result['commit']['sha']
        except urllib.error.HTTPError as error:
            if error.code not in (409, 422) or attempt == 3:
                raise
            time.sleep(5 * (attempt + 1))


def fetch(url):
    req = urllib.request.Request(url, headers={'Cache-Control': 'no-cache', 'User-Agent': 'tw-market-monitor-report'})
    with urllib.request.urlopen(req, timeout=60) as response:
        return response.status, response.headers.get('Content-Type', ''), response.read()


def wait_live(url, data, timeout=1200):
    """Wait until the site serves exactly these bytes, so LINE never links a missing or stale PDF."""
    want = hashlib.sha256(data).hexdigest()
    deadline = time.time() + timeout
    status, last = 'not checked', None
    while time.time() < deadline:
        try:
            code, ctype, body = fetch(url)
            got = hashlib.sha256(body).hexdigest()
            if got == want and not ctype.startswith('application/pdf'):
                raise SystemExit(f'PDF link serves {ctype}, not application/pdf: {url}')
            status = 'live' if got == want else f'other content: HTTP {code}, {ctype}, {len(body):,} bytes'
        except urllib.error.HTTPError as error:
            status = f'HTTP {error.code}'
        except (urllib.error.URLError, TimeoutError) as error:
            status = type(error).__name__
        if status == 'live':
            log(f'PDF opens without sign-in ({ctype}, {len(body):,} bytes): {url}')
            return
        if status != last:
            log(f'Waiting for the PDF link ({status})')
            last = status
        time.sleep(20)
    raise SystemExit(f'PDF not reachable after {timeout}s ({status}): {url}')


def line_push(text, key):
    # LINE drops a repeat of the same key for 24 hours; a manual resend gets its own key.
    if os.environ.get('RESEND', '').lower() == 'true':
        key = f'{key}:resend-{os.environ.get("GITHUB_RUN_ID", int(time.time()))}'
    if os.environ.get('LINE_PUSH', '').lower() != 'true':
        log('LINE push is off (dry run). Text that would be sent:\n' + text)
        return
    secret = os.environ.get('REPORT_PUSH_SECRET', '')
    if not secret:
        log('::warning::REPORT_PUSH_SECRET is not set; LINE push skipped.')
        return
    body = json.dumps({'text': text, 'key': key}).encode()
    req = urllib.request.Request(WORKER, data=body, method='POST', headers={
        'Authorization': 'Bearer ' + secret, 'Content-Type': 'application/json', 'User-Agent': 'tw-market-monitor-report'})
    try:
        with urllib.request.urlopen(req, timeout=60) as response:
            status, result = response.status, json.load(response)
    except urllib.error.HTTPError as error:
        status = error.code
        try:
            result = json.load(error)
        except ValueError:
            result = {'ok': False}
    log(f'LINE push key={key} HTTP {status}: {json.dumps(result, ensure_ascii=False)}')
    if not result.get('ok'):
        raise SystemExit('LINE push failed')


def us_news():
    import us_news_pdf
    path = 'data/us_daily_news.json'
    current = json.loads((ROOT / path).read_text(encoding='utf-8'))
    key_of = lambda r: (r['date'], r['session'])
    target = os.environ.get('NEWS_TARGET', '').strip()
    if target:
        new = [r for r in current['reports'] if '/'.join(key_of(r)) == target]
        if len(new) != 1:
            raise SystemExit(f'Target report not found: {target}')
    else:
        raw = git_show(os.environ.get('NEWS_BEFORE', ''), path)
        before = {key_of(r): r for r in (json.loads(raw)['reports'] if raw else [])}
        # A change to the companies list only (names, 受惠／受衝擊) is a label fix, not new news: no new PDF or LINE push.
        from us_companies import strip_presentation as plain
        new = [r for r in current['reports'] if key_of(r) not in before or plain(r['events']) != plain(before[key_of(r)]['events'])]
    if not new:
        log('No new US news report')
        return
    if len(new) != 1:
        raise SystemExit('Expected one new session per commit')
    report = new[0]
    if not DATE_RE.match(report['date']) or report['session'] not in ('pre', 'post'):
        raise SystemExit('Bad report date/session')
    rel = f'{US_DIR}/{report["date"]}-{report["session"]}.pdf'
    out = ROOT / rel
    out.parent.mkdir(parents=True, exist_ok=True)
    us_news_pdf.build_pdf(current, report, out)
    data = out.read_bytes()
    log(f'Built {rel} ({len(data):,} bytes)')
    label = us_news_pdf.SESSION_LABEL[report['session']]
    if os.environ.get('PUBLISH', 'true').lower() != 'true':
        log(us_news_pdf.line_text(current, report, '<PDF link>'))
        return
    sha = publish(rel, data, f'reports: US news PDF {report["date"]} {report["session"]}')
    url = CDN.format(sha=sha, path=rel)
    wait_live(url, data)
    line_push(us_news_pdf.line_text(current, report, url), f'us-news:{report["date"]}:{report["session"]}')
    log(f'Done: 美股{label}新聞 {report["date"]}')


def tw_text(meta, url):
    lines = [f'📈 台股盤中漲停說明｜{meta["date"]}',
             f'盤中鎖漲停 {meta["listed"] + meta["otc"]} 檔（上市 {meta["listed"]}、上櫃 {meta["otc"]}）',
             '13:00 前盤中快照，盤中曾漲停但已打開的不算']
    if meta.get('groups'):
        lines += ['', '族群：'] + [f'・{g["name"]} {g["count"]} 檔' for g in meta['groups']]
    if meta.get('highlights'):
        lines += ['', '盤中市場在紅什麼：', '\n\n'.join(f'・{h}' for h in meta['highlights'])]
    lines += ['', '📄 完整報告 PDF（含每檔原因與原文連結）', url]
    return '\n'.join(lines)


def validate_tw(meta, date):
    assert meta.get('date') == date, 'date in JSON must match the file name'
    for k in ('listed', 'otc'):
        assert isinstance(meta.get(k), int) and meta[k] >= 0, f'{k} must be a whole number'
    groups = meta.get('groups', [])
    assert isinstance(groups, list) and len(groups) <= 15, 'groups must be a list of at most 15'
    for g in groups:
        assert isinstance(g.get('name'), str) and 0 < len(g['name']) <= 30 and isinstance(g.get('count'), int)
    hl = meta.get('highlights', [])
    assert isinstance(hl, list) and len(hl) <= 6 and all(isinstance(h, str) and 0 < len(h) <= 120 for h in hl), \
        'highlights must be at most 6 lines of up to 120 characters'


def tw_limit_up():
    import tw_limit_up_pdf
    target = os.environ.get('TW_DATE', '').strip()
    if target:
        dates = [target]
    else:
        before, after = os.environ.get('NEWS_BEFORE', ''), os.environ.get('GITHUB_SHA', 'HEAD')
        if before and set(before) != {'0'}:
            changed = subprocess.check_output(['git', 'diff', '--name-only', '--diff-filter=AM', before, after, '--', TW_DIR], cwd=ROOT, text=True).split()
        else:
            changed = subprocess.check_output(['git', 'show', '--name-only', '--diff-filter=AM', '--format=', after, '--', TW_DIR], cwd=ROOT, text=True).split()
        dates = sorted({Path(p).stem for p in changed if DATE_RE.match(Path(p).stem)})
    if not dates:
        log('No new 台股盤中漲停說明 report')
        return
    for date in dates[-1:]:
        if not DATE_RE.match(date):
            raise SystemExit(f'Bad date: {date}')
        rel = f'{TW_DIR}/{date}.pdf'
        meta_path, pdf_path = ROOT / TW_DIR / f'{date}.json', ROOT / rel
        if not meta_path.exists():
            raise SystemExit(f'Need {TW_DIR}/{date}.json on main')
        meta = json.loads(meta_path.read_text(encoding='utf-8'))
        if tw_limit_up_pdf.has_stocks(meta):
            # Full JSON: render the PDF here in the shared phone layout and publish it.
            try:
                tw_limit_up_pdf.validate(meta, date)
            except AssertionError as error:
                raise SystemExit(f'Bad {TW_DIR}/{date}.json: {error}')
            tw_limit_up_pdf.build_pdf(meta, pdf_path)
            data = pdf_path.read_bytes()
            log(f'Built {rel} ({len(data):,} bytes)')
            if os.environ.get('PUBLISH', 'true').lower() != 'true':
                log(tw_text(meta, '<PDF link>'))
                return
            url = CDN.format(sha=publish(rel, data, f'reports: 台股盤中漲停說明 PDF {date}'), path=rel)
        else:
            # Summary-only JSON: use the PDF the routine committed next to it.
            validate_tw(meta, date)
            if not pdf_path.exists():
                raise SystemExit(f'Need {rel} on main when the JSON has no stocks')
            data = pdf_path.read_bytes()
            if not data.startswith(b'%PDF') or len(data) > 20 * 1024 * 1024:
                raise SystemExit('PDF missing header or larger than 20 MB')
            url = CDN.format(sha=last_commit(rel), path=rel)
        text = tw_text(meta, url)
        if len(text) > 4900:
            raise SystemExit('LINE text too long')
        wait_live(url, data)
        line_push(text, f'tw-limit-up:{date}')


if __name__ == '__main__':
    {'us-news': us_news, 'tw-limit-up': tw_limit_up}[sys.argv[1]]()
