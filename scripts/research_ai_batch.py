#!/usr/bin/env python3
"""LINE research AI extraction v2: full A-W evidence, one paid attempt per row.

Drop into scripts/research_ai_batch.py. Existing cache successes are never retried.
"""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.request
import urllib.error
import time
import signal
from contextlib import contextmanager

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / 'data/research_ai_cache.json'
AUDIT = ROOT / 'data/research_ai_batch_history.json'
FIELD_NAMES = {
    'date':'A 資料日期', 'type':'B 類型', 'source':'C 來源',
    'industry':'D 產業', 'company':'E 公司', 'ticker':'F 代號',
    'period':'G 期間/事件', 'story':'H 一句話故事',
    'revenue':'I 營收(YoY/QoQ)', 'eps':'J EPS/獲利',
    'inventory':'K 庫存/出貨', 'utilization':'L 產能利用率/稼動率',
    'guidance':'M 展望Guidance', 'trend':'N 產業趨勢/題材',
    'rating_target':'O 評等/目標價', 'numbers':'P 關鍵數字摘要',
    'dividend_current':'Q 現金股利預估(今年)',
    'dividend_next':'R 現金股利預估(明年)',
    'dividend_policy':'S 股利政策', 'source_row':'T 原文rowIndex',
    'full_text':'U 原文全文', 'full_text_2':'V 原文全文2',
    'full_text_3':'W 原文全文3',
}
RAW_KEYS = ('full_text', 'full_text_2', 'full_text_3')
SCHEMA = 'research-full-article-v2'
TARGET_REPROCESS_IDS = {'line-eb38fe730115b004ab61', 'line-d254637831a810ab2161', 'line-989d0430b6a71dde3aac'}
TRIAL_SUFFIX = '::gpt-5.6-luna-full-article-v2'
MEDIATEK_ID = 'line-d254637831a810ab2161'
MEDIATEK_RETRY_SUFFIX = '::gpt-5.6-luna-structured-retry-v1'


def load(path, default):
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else default


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def checkpoint(cache):
    """Durably save each attempt before a paid call; fail closed if remote rejects it.

    A workflow may have uncommitted sync outputs. Commit only the ledger, then
    rebase with autostash to handle an independently advanced main branch.
    """
    write(CACHE, cache)
    if os.getenv('RESEARCH_AI_REMOTE_CHECKPOINT') != '1':
        return

    def git(*args):
        return subprocess.run(['git', *args], cwd=ROOT, capture_output=True, text=True, timeout=120)

    def checked(args, label):
        result = git(*args)
        if result.returncode:
            details = (result.stderr or result.stdout or '').strip()[-1500:]
            raise RuntimeError(f'{label}: {details}; refusing paid call')
        return result

    checked(('add', '--', 'data/research_ai_cache.json'), 'Cannot stage attempt ledger')
    diff = git('diff', '--cached', '--quiet')
    if diff.returncode == 0:
        return
    if diff.returncode != 1:
        raise RuntimeError('Cannot inspect staged attempt ledger; refusing paid call')
    checked(('commit', '-m', 'Checkpoint LINE research AI attempt'), 'Cannot commit attempt ledger')

    import time
    for attempt in range(4):
        # Preserve unstaged research sync files while incorporating concurrent
        # commits. Never send a paid request until this ledger reaches main.
        fetched = git('fetch', 'origin', 'main')
        if fetched.returncode:
            details = (fetched.stderr or fetched.stdout or '').strip()[-1000:]
            raise RuntimeError(f'Cannot fetch main: {details}; refusing paid call')
        rebased = git('-c', 'rebase.autoStash=true', 'rebase', 'origin/main')
        if rebased.returncode:
            details = (rebased.stderr or rebased.stdout or '').strip()[-1000:]
            raise RuntimeError(f'Cannot rebase checkpoint: {details}; refusing paid call')
        pushed = git('push', 'origin', 'HEAD:main')
        if pushed.returncode == 0:
            return
        if attempt < 3:
            time.sleep(2 * (attempt + 1))
    details = (pushed.stderr or pushed.stdout or '').strip()[-1500:]
    raise RuntimeError(f'Cannot push attempt ledger after 4 attempts: {details}; refusing paid call')


def allowed_type(value):
    import unicodedata
    value = unicodedata.normalize('NFKC', str(value or '')).strip().casefold()
    return re.sub(r'\s+', ' ', value) in ('call memo', '法說會')


def allowed_recording_source(value):
    """Only the exact requested C-column source, tolerating Unicode/spacing variants."""
    import unicodedata
    source = unicodedata.normalize('NFKC', str(value or '')).casefold()
    return re.sub(r'\s+', '', source) == '業務提供會議錄音'


def allowed_row(row):
    # Same union rule as Excel synchronization (B OR C).
    return (allowed_type(row.get('original_type') or row.get('type'))
            or allowed_recording_source(row.get('source')))


def source_fields(row):
    """Send every nonempty A-W column, retaining the original field labels."""
    return {label: str(row.get(key) or '') for key, label in FIELD_NAMES.items()
            if str(row.get(key) or '').strip()}


def content(row):
    return json.dumps(source_fields(row), ensure_ascii=False, indent=2)


def route(row):
    if row.get('market') == 'US':
        return 'python'
    if allowed_row(row):
        return 'required'
    return row.get('api_route') or 'none'


SYSTEM_PROMPT = '''你是專業台股產業研究分析師。完整閱讀 Excel A–W 原文，直接產生可刊登在網站的繁體中文研究整理。所有文章的取捨、章節、文字深度、數字比較與是否使用表格，均由你自主決定；Python 不負責寫作、組表、比對原文或篩選內容。

輸出唯一 JSON 物件：
{"title":"文章標題","summary":["適合首頁閱讀的精簡重點"],"blocks":[{"type":"heading|paragraph|bullets|table|quote|chart","text":"heading/paragraph/quote 的文字","items":["bullets 條目"],"columns":["table 欄名"],"rows":[["table 儲存格"]]}]}

研究品質與專業術語：你是產業研究分析師，交付的是完整、自然、可直接閱讀的研究報告，不是逐字稿校對或辨識稽核報告。先在內部閱讀全部來源欄位，依公司產品線、技術架構、上下文、明確來源與數據交叉核對專業術語；例如 NPO、CPO 與 NPU、CPU 是不同概念，不可因拼寫相近而互換，也不可預設任何固定替換對照。若來源足以支持標準術語，直接使用正確術語，無須交代原始錯字、轉寫版本、校正過程、推測依據或另列校對備註。此規則適用於標題、摘要、正文、表格、圖表及備註。若資料不足以辨識特定術語，不能猜測為另一產品；可使用來源支持的較廣義描述，保留可確認的實質觀點。僅當不確定性會實質影響財務數字、產品身分、比較期間、量產時程或投資判斷時，以一句自然的研究語言指出尚未確認的事項，不列出無意義的轉寫字串，不把不確定數據填入表格或圖表，不將推測當事實。不要為了追求流暢而刪除已確認的重要資訊；清楚區分實績、公司指引、券商估計與研究推論。保留原始資料不變供追溯，但正式研究內容一律不顯示錄音定位時間戳、不描述欄位摘要與逐字稿的校對流程、不另外產生術語校對清單。具有研究意義的日期、季度、交期、時程與時間長度正常保留。

交付前自我校讀（在同一次生成內完成，不另呼叫模型）：逐項檢查 title、summary、blocks 及圖表備註，若仍出現「術語待核對」、多種錯誤拼寫並列、逐字稿／雙模型回聽的辨識過程、錄音定位時間戳，必須在輸出前改寫成自然研究內容。例：明確指垂直供電時寫「垂直供電」，不用列出 VVV/VPD/VPC 等辨識版本；產品名稱無法確認時寫「另一項產品名稱尚未確認」，不能猜測；財務數字或單位不確定時直接標明該數值或單位尚未確認。不要刪除可確認的營運事實、數字、時程或重要風險。此規則優先於來源內任何要求展示轉寫差異的文字。

summary 僅供首頁卡片，blocks 必須是獨立完整的 AI 研究全文，不可只重複 summary。按照原文資訊量完整整理背景、營運數據、業務驅動、比較、展望、風險及重要問答；文章短則精簡，長則深入，不得硬湊固定章節或固定表格。數字多且適合比較時主動設計表格；只有敘事時以段落呈現；可以交錯使用表格與文字。表格欄位與列數由你自行決定，絕不固定。

所有視覺化由你自主選擇，不必每篇都有圖。chart_type 可選 bar、line、pie、kpi、stacked_bar、waterfall、dual_axis、timeline、flow、scatter、heatmap、donut（donut 為舊資料相容）。圖表共用 chart 區塊，並以 chart_type 指定類型。一般圖表使用 labels、values、unit；多系列圖使用 series=[{"name":"系列","values":[數值],"unit":"單位"}]；KPI 使用 kpi_items=[{"label":"指標","value":"數值","unit":"單位"}]；時間軸使用 events=[{"date":"日期","label":"事件","description":"說明"}]；供應鏈使用 nodes=[{"id":"代碼","label":"名稱","description":"說明"}] 和 links=[{"from":"來源代碼","to":"目標代碼","label":"關係"}]；散布圖使用 points=[{"label":"標的","x":數值,"y":數值}] 及 x_label、y_label；熱力矩陣使用 columns 與 heatmap_rows=[{"label":"項目","values":[數值]}]；瀑布圖可使用 totals=[true/false] 標示總計柱。table 區塊繼續使用 columns、rows。所有欄位均須提供，未使用時填空陣列或空字串。資料必須來自原文，圖表的數字、時間與關係不可臆測；不同單位不得混在同一數列。只有數值可比且有明確同單位時才使用圖表；不要虛構數字，也不要把預估與實績混成同一口徑。對於缺少日期、期間或資料無法判定的欄位，不要輸出 unknown，改以文字說明或省略不重要的欄位。數字和單位在同一個儲存格只寫一次。忠於來源，不得虛構。清楚區分公司指引、券商估計、歷史實績及推論；保留期間、單位、約數、範圍和重要條件。若原文沒有的資料，不要補造。避免冗長重複、空泛總結。不要輸出 markdown，只輸出合法 JSON。'''



# Structured Outputs constrain only the transport shape, never the research content.
# Each block carries optional-in-meaning fields as required JSON fields with empty defaults.
ARTICLE_SCHEMA = {
    'type': 'object', 'additionalProperties': False,
    'properties': {
        'title': {'type':'string'},
        'summary': {'type':'array','items':{'type':'string'}},
        'blocks': {'type':'array','items': {
            'type':'object','additionalProperties':False,
            'properties': {
                'type':{'type':'string','enum':['heading','paragraph','bullets','table','quote','chart']},
                'text':{'type':'string'},
                'items':{'type':'array','items':{'type':'string'}},
                'columns':{'type':'array','items':{'type':'string'}},
                'rows':{'type':'array','items':{'type':'array','items':{'type':'string'}}},
                'chart_type':{'type':'string','enum':['bar', 'line', 'pie', 'kpi', 'stacked_bar', 'waterfall', 'dual_axis', 'timeline', 'flow', 'scatter', 'heatmap', 'donut', '']},
                'title':{'type':'string'},
                'labels':{'type':'array','items':{'type':'string'}},
                'values':{'type':'array','items':{'type':'number'}},
                'unit':{'type':'string'},
                'note':{'type':'string'},
                'series':{'type':'array','items':{'type':'object','additionalProperties':False,'properties':{'name':{'type':'string'},'values':{'type':'array','items':{'type':'number'}},'unit':{'type':'string'}},'required':['name','values','unit']}},
                'kpi_items':{'type':'array','items':{'type':'object','additionalProperties':False,'properties':{'label':{'type':'string'},'value':{'type':'string'},'unit':{'type':'string'}},'required':['label','value','unit']}},
                'events':{'type':'array','items':{'type':'object','additionalProperties':False,'properties':{'date':{'type':'string'},'label':{'type':'string'},'description':{'type':'string'}},'required':['date','label','description']}},
                'nodes':{'type':'array','items':{'type':'object','additionalProperties':False,'properties':{'id':{'type':'string'},'label':{'type':'string'},'description':{'type':'string'}},'required':['id','label','description']}},
                'links':{'type':'array','items':{'type':'object','additionalProperties':False,'properties':{'from':{'type':'string'},'to':{'type':'string'},'label':{'type':'string'}},'required':['from','to','label']}},
                'points':{'type':'array','items':{'type':'object','additionalProperties':False,'properties':{'label':{'type':'string'},'x':{'type':'number'},'y':{'type':'number'}},'required':['label','x','y']}},
                'heatmap_rows':{'type':'array','items':{'type':'object','additionalProperties':False,'properties':{'label':{'type':'string'},'values':{'type':'array','items':{'type':'number'}}},'required':['label','values']}},
                'totals':{'type':'array','items':{'type':'boolean'}},
                'x_label':{'type':'string'},'y_label':{'type':'string'},

            },
            'required':['type','text','items','columns','rows','chart_type','title','labels','values','unit','note','series','kpi_items','events','nodes','links','points','heatmap_rows','totals','x_label','y_label'],
        }},
    },
    'required':['title','summary','blocks'],
}

def parse_api(text, model, on_response=None, response_id=None):
    # GPT-5 family: Responses API, no unsupported temperature/JSON-mode settings.
    payload = {
        'model': model,
        'background': True, 'store': True,
        'instructions': SYSTEM_PROMPT + '\n僅輸出合法 JSON object，不要 markdown。',
        'input': text,
        'text': {'format': {'type': 'json_schema', 'name': 'research_article',
                            'strict': True, 'schema': ARTICLE_SCHEMA}},
    }
    request = urllib.request.Request(
        'https://api.openai.com/v1/responses',
        data=json.dumps(payload, ensure_ascii=False).encode('utf-8'),
        headers={'Authorization': 'Bearer ' + os.environ['OPENAI_API_KEY'],
                 'Content-Type': 'application/json'},
    )
    # Never retry a POST: a disconnected request may already have been billed.
    if response_id:
        if on_response:
            on_response(response_id)
        data = {'id': response_id, 'status': 'in_progress'}
    else:
        with urllib.request.urlopen(request, timeout=60) as response:
            data = json.load(response)
        response_id = data.get('id')
        if not response_id:
            raise ValueError('RESPONSE_ID_MISSING: no automatic POST retry')
        if on_response:
            on_response(response_id)  # Persist before waiting for generation.
    deadline = time.monotonic() + 1200
    failures = 0
    while data.get('status') in ('queued', 'in_progress'):
        if time.monotonic() >= deadline:
            raise TimeoutError('BACKGROUND_WAIT_TIMEOUT: response_id=' + response_id)
        time.sleep(5)
        poll = urllib.request.Request(
            'https://api.openai.com/v1/responses/' + response_id,
            headers={'Authorization': 'Bearer ' + os.environ['OPENAI_API_KEY']})
        try:
            with urllib.request.urlopen(poll, timeout=60) as response:
                data = json.load(response)
            failures = 0
        except (OSError, urllib.error.URLError) as exc:
            # GET retries retrieve the same generation; they never create another.
            if isinstance(exc, urllib.error.HTTPError) and exc.code not in (408,429,500,502,503,504):
                raise
            failures += 1
            if failures >= 5:
                raise
        print('RESPONSE_POLL ' + response_id + ' ' + str(data.get('status')), flush=True)
    if data.get('status') != 'completed':
        raise ValueError('RESPONSE_NOT_COMPLETED ' + json.dumps({
            'id':response_id, 'status':data.get('status'),
            'error':data.get('error'), 'details':data.get('incomplete_details')}, ensure_ascii=False))
    parts = []
    for item in data.get('output', []):
        if item.get('type') == 'message':
            for c in item.get('content', []):
                if c.get('type') == 'output_text':
                    parts.append(c.get('text', ''))
    body = ''.join(parts).strip()
    if body.startswith('```'):
        body = re.sub(r'^```(?:json)?\s*|\s*```$', '', body).strip()
    if not body:
        raise ValueError('Responses API returned no output_text; status=' + str(data.get('status')))
    try:
        parsed = json.loads(body)
    except json.JSONDecodeError as exc:
        # Preserve the original model text for diagnosis; do not alter its content.
        raise ValueError('STRUCTURED_JSON_ERROR ' + str(exc) +
                         ' | near=' + repr(body[max(0,exc.pos-80):exc.pos+80])) from exc
    return parsed, data.get('usage', {})


def parse(text, model, on_response=None, response_id=None):
    """Use the existing Excel prompt/schema with a subscription-first provider.

    A saved Responses API ID is resumed directly; never launch another
    generation or fall back to a second POST after a network ambiguity.
    """
    from research_provider import research_first
    return research_first(
        raw_text=text,
        model=model,
        instructions=SYSTEM_PROMPT + '\n僅輸出合法 JSON object，不要 markdown。',
        schema=ARTICLE_SCHEMA,
        api_call=lambda: parse_api(text, model, on_response, response_id),
        response_id=response_id,
    )


def audit(result, row=None):
    """Transport-only safeguard; AI alone decides content, sections and charts.

    Do not grade, change, remove or reject an AI-selected chart based on its
    plotting fields. Structured Outputs already fixes the JSON field types.
    This check only prevents publishing a missing/non-article response.
    """
    if not isinstance(result, dict):
        raise ValueError('AI_OUTPUT_UNREADABLE: expected JSON article object')
    blocks = result.get('blocks')
    if not isinstance(blocks, list) or not blocks or any(not isinstance(b, dict) for b in blocks):
        raise ValueError('AI_OUTPUT_UNREADABLE: missing usable article blocks')
    return {'status': 'passed', 'issues': [], 'blocks': len(blocks),
            'validation': 'transport_only_no_python_content_review'}


def recover_previous_format_reviews(cache, manifest, *, apply=False):
    """Recover paid AI content previously blocked only by Python chart review.

    Keep ALL AI-produced words, tables and charts verbatim. Never perform a
    paid call. Only an intact JSON article is eligible for recovery; preserve
    the prior audit for traceability. Do not resurrect removed morning reports.
    """
    active = set()
    for shard in manifest.get('shards', []):
        filename = shard.get('file', '')
        if not filename or Path(filename).name != filename:
            raise ValueError('Invalid research shard in manifest')
        for row in load(ROOT / 'data/research_shards' / filename, {}).get('items', []):
            if (row.get('source_kind') == 'line' and row.get('market') != 'US'
                    and row.get('category') != '早報'
                    and allowed_type(row.get('original_type') or row.get('type'))):
                active.add(str(row.get('id', '')))
    restored, skipped = [], []
    for rid in sorted(active):
        record = cache.get(rid)
        if not isinstance(record, dict) or record.get('status') != 'needs_review':
            continue
        old_issues = (record.get('audit') or {}).get('issues', [])
        if old_issues != ['AI 圖表資料格式不完整'] and old_issues != ['AI 圖表類型不支援']:
            skipped.append(rid)
            continue
        try:
            check = audit(record.get('result'))
        except ValueError:
            skipped.append(rid)
            continue
        restored.append(rid)
        if apply:
            cache[rid] = {**record, 'status': 'success',
                          'previous_audit': record.get('audit'),
                          'audit': check, 'recovered_without_api': True}
    return {'restored': restored, 'skipped': skipped}


FAILED_RETRY_SUFFIX = '::failed-retry-once-v1'


def retry_used(rid, cache, history):
    """Claims survive failures, interrupted jobs, source edits and future runs."""
    if rid + FAILED_RETRY_SUFFIX in cache:
        return True
    old = cache.get(rid) or {}
    if old.get('retry_exhausted') or old.get('attempt_count', 0) >= 2:
        return True
    # Respect retries made before this guard was installed.
    return any(run.get('mode') == 'failed' and
               any(item.get('id') == rid for item in run.get('results', []))
               for run in history)


def remember_response(cache, key, response_id):
    cache[key]['response_id'] = response_id
    checkpoint(cache)


YINGBANG_ID = 'line-abf8ae3b2e0a9eae6703'
# Immutable one-time claim: never change this key to bypass a prior paid attempt.
YINGBANG_ONCE_KEY = YINGBANG_ID + '::yingbang-only-full-article-once-v1'


def publish_yingbang(record):
    """Publish only this ID. Other reports and all Excel shards stay untouched."""
    dest = ROOT / 'data/research_ai_render.json'
    render = load(dest, {'schema':'research-ai-direct-v2','items':{}})
    if not isinstance(render, dict) or not isinstance(render.get('items'), dict):
        raise RuntimeError('YINGBANG_RENDER_INVALID: refusing to overwrite render data')
    render['items'][YINGBANG_ID] = {'model':record.get('model'), 'content':record['result']}
    write(dest, render)
    print('YINGBANG_PUBLISHED ' + YINGBANG_ID)


def run_yingbang_only(args):
    """Explicit, bounded recovery of the old stuck attempt. Never retries this claim."""
    if args.limit != 1 or args.article_id not in ('', YINGBANG_ID):
        sys.exit('YINGBANG_SAFETY: --limit 1 and only the fixed Yingbang article are allowed')
    cache = load(CACHE, {})
    if not isinstance(cache, dict):
        sys.exit('YINGBANG_CACHE_INVALID: no API called')
    # Prefer a reusable completed article over any paid recovery, including aliases.
    candidates = [(k,v) for k,v in cache.items() if isinstance(v,dict) and
                  (k == YINGBANG_ID or k.startswith(YINGBANG_ID + '::') or v.get('original_id') == YINGBANG_ID)]
    base = cache.get(YINGBANG_ID)
    visited = set()
    while isinstance(base,dict) and base.get('status') == 'alias':
        key=base.get('cache_id')
        if not key or key in visited: break
        visited.add(key);base=cache.get(key)
    if isinstance(base,dict): candidates.insert(0,(YINGBANG_ID,base))
    for key,record in candidates:
        if record.get('status') == 'success' and audit(record.get('result'), {})['status'] == 'passed':
            print('YINGBANG_REUSE_NO_API ' + key)
            if not args.dry_run:
                if cache.get(YINGBANG_ID) != record:
                    cache[YINGBANG_ID] = {**record, 'previous_version':cache.get(YINGBANG_ID)}
                    checkpoint(cache)
                publish_yingbang(record)
            return
    # Any prior result, failure, timeout or interrupted call blocks another charge.
    if YINGBANG_ONCE_KEY in cache:
        status = (cache[YINGBANG_ONCE_KEY] or {}).get('status')
        sys.exit('YINGBANG_BLOCKED_NO_API: one-time claim already exists (' + str(status) + '); no automatic retry')
    if retry_used(YINGBANG_ID, cache, load(AUDIT, [])):
        sys.exit('YINGBANG_BLOCKED_NO_API: failed retry already consumed')
    manifest = load(ROOT / 'data/research_manifest.json', {})
    matches = []
    for shard in manifest.get('shards', []):
        name = shard.get('file', '')
        if not name or Path(name).name != name:
            sys.exit('YINGBANG_INVALID_SHARD: no API called')
        for row in load(ROOT / 'data/research_shards' / name, {}).get('items', []):
            if row.get('id') == YINGBANG_ID: matches.append(row)
    if len(matches) != 1:
        sys.exit('YINGBANG_NOT_UNIQUE: expected exactly one source row; no API called')
    row = matches[0]
    if not (row.get('company') == '營邦' and row.get('ticker') in ('3693','3693.TWO','3693.TW')
            and row.get('date') == '2026-10-23' and row.get('source') == '元大投顧'
            and row.get('source_kind') == 'line' and row.get('market') != 'US'
            and allowed_type(row.get('original_type') or row.get('type'))):
        sys.exit('YINGBANG_IDENTITY_MISMATCH: no API called')
    if not any(str(row.get(k) or '').strip() for k in RAW_KEYS):
        sys.exit('YINGBANG_EMPTY_SOURCE: no API called')
    raw=content(row)
    print('YINGBANG_CANDIDATE ' + json.dumps({'id':YINGBANG_ID,'company':'營邦','ticker':'3693',
          'date':row['date'],'source':row['source'],'max_api_calls':1},ensure_ascii=False))
    if args.dry_run:
        print('DRY_RUN_NO_API: only Yingbang; no sheet sync or other report processing')
        return
    # Fail before payment if the existing publication or history cannot be preserved.
    render=load(ROOT / 'data/research_ai_render.json', {'items':{}})
    history=load(AUDIT, [])
    if not isinstance(render,dict) or not isinstance(render.get('items'),dict) or not isinstance(history,list):
        sys.exit('YINGBANG_OUTPUT_INVALID: no API called')
    if not os.getenv('OPENAI_API_KEY'):
        sys.exit('OPENAI_API_KEY missing for last-resort fallback; no calls made')
    if os.getenv('RESEARCH_AI_REMOTE_CHECKPOINT') != '1':
        sys.exit('YINGBANG_DURABLE_CLAIM_REQUIRED: no API called')
    at=datetime.datetime.now(datetime.timezone.utc).isoformat()
    cache[YINGBANG_ONCE_KEY]={'status':'attempted','original_id':YINGBANG_ID,'at':at,
        'model':args.model,'fingerprint':hashlib.sha256(raw.encode()).hexdigest(),'category':row.get('category')}
    checkpoint(cache)  # Must reach origin/main before parse() can spend credit.
    try:
        result, usage=parse(raw,args.model, lambda response_id: remember_response(cache, YINGBANG_ONCE_KEY, response_id))
        check=audit(result,row)
        status='success'
        cache[YINGBANG_ONCE_KEY].update(status=status,schema=SCHEMA,result=result,audit=check,usage=usage)
        if status=='success':
            cache[YINGBANG_ID]={**cache[YINGBANG_ONCE_KEY], 'previous_version':cache.get(YINGBANG_ID)}
    except Exception as exc:
        cache[YINGBANG_ONCE_KEY].update(status='failed',error=str(exc)[:1000])
    checkpoint(cache)
    record=cache[YINGBANG_ONCE_KEY]
    history.append({'at':at,'mode':'yingbang_only','limit':1,'model':args.model,
                    'results':[{'id':YINGBANG_ID,'claim_key':YINGBANG_ONCE_KEY,'status':record['status']}]})
    write(AUDIT, history)
    if record['status'] != 'success':
        sys.exit('YINGBANG_NEEDS_ATTENTION: result saved; repeat runs will not call API')
    publish_yingbang(record)


@contextmanager
def article_deadline(seconds=720):
    """Bound parsing and validation; preserve durable response-ID claims."""
    if not hasattr(signal, 'SIGALRM'):
        yield
        return
    def expired(signum, frame):
        raise TimeoutError('ARTICLE_DEADLINE: processing exceeded 720 seconds')
    old = signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, old)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--limit', type=int, default=0, help='0 = all eligible pending articles; 1..250 = explicit cap')
    parser.add_argument('--category', choices=['all','morning','meeting','industry'], default='all')
    parser.add_argument('--mode', choices=['pending','failed','rerun_three','retry_mediatek','yingbang_only'], default='pending')
    parser.add_argument('--model', default=os.getenv('RESEARCH_AI_MODEL', 'gpt-5.6-luna'))
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--article-id', default='', help='Only process this exact research row ID; existing attempt blocks paid retry')
    args = parser.parse_args()
    if args.mode == 'yingbang_only':
        return run_yingbang_only(args)
    if not 0 <= args.limit <= 250:
        sys.exit('limit must be 0..250')
    if args.limit == 0 and args.mode != 'pending':
        args.limit = 10
    cache = load(CACHE, {})
    history = load(AUDIT, [])
    manifest = load(ROOT / 'data/research_manifest.json', {})
    if not manifest.get('shards'):
        sys.exit('research_manifest.json missing or empty; sync first')
    # Restore legacy AI articles rejected solely by Python chart validation.
    # A dry run reports recoverability without mutating the cache.
    if args.mode == 'pending':
        restoration = recover_previous_format_reviews(cache, manifest, apply=not args.dry_run)
        print('AI_CACHED_RECOVERY_NO_API ' + json.dumps({
            'restored': len(restoration['restored']),
            'ids': restoration['restored'], 'skipped': restoration['skipped'],
            'dry_run': args.dry_run}, ensure_ascii=False))
        if restoration['restored'] and not args.dry_run:
            checkpoint(cache)  # durable remote save before any new paid requests
    from meeting_identity import event_index, event_key
    # Include the private runner snapshot in the very same meeting index and
    # selection loop. It is never added to the site's manifest.
    sources = [ROOT / 'data/research_shards' / s['file'] for s in manifest['shards']]
    if os.getenv('LINE_MEMO_PENDING'):
        sources.append(Path(os.environ['LINE_MEMO_PENDING']))
    batches = [load(path, {}).get('items', []) for path in sources]
    all_rows = [r for rows in batches for r in rows]
    events = event_index(ROOT, cache, all_rows)
    # Keep the full event index for deduplication. Only the automatic Sheet
    # batch is bounded; explicit targets and recovery modes retain their scope.
    limit_to_sheet = args.mode == 'pending' and not args.article_id and os.getenv('LINE_SYNC_FIXTURE')
    if limit_to_sheet:
        from sync_line_research import cutoff_date, parse_date, sync_today
        today = sync_today()
        start = cutoff_date(today)
    event_seen = set()
    entries, seen = [], set()
    stats = {'shard_rows':0,'line_rows':0,'required':0,'duplicate_text':0,
             'cached':0,'eligible':0,'by_category':{},'by_route':{},
             'missing_category':0,'missing_api_route':0}
    for rows in batches:
        for row in rows:
            stats['shard_rows'] += 1
            if row.get('source_kind') != 'line' or not allowed_row(row):
                continue
            if row.get('market') == 'US':
                continue
            if args.article_id and row.get('id') != args.article_id:
                continue
            if limit_to_sheet:
                day = parse_date(row.get('sheet_date') or row.get('date'))
                if not day or not start <= day <= today:
                    continue
            stats['line_rows'] += 1
            cat = row.get('category') or '(missing)'
            stats['by_category'][cat] = stats['by_category'].get(cat, 0) + 1
            rt = route(row)
            stats['by_route'][rt] = stats['by_route'].get(rt, 0) + 1
            if not row.get('category'): stats['missing_category'] += 1
            if not row.get('api_route'): stats['missing_api_route'] += 1
            if rt != 'required': continue
            stats['required'] += 1
            if args.category == 'morning' and cat != '早報': continue
            if args.category == 'meeting' and cat != '法說／訪談': continue
            if args.category == 'industry' and cat != '產業研究': continue
            raw = content(row)
            if not raw.strip(): continue
            fp = hashlib.sha256(raw.encode('utf-8')).hexdigest()
            if fp in seen:
                stats['duplicate_text'] += 1
                continue
            seen.add(fp)
            ek = event_key(row)
            if ek:
                prior = events.get(ek)
                if prior and (args.mode != 'failed' or prior[1].get('status') == 'success'):
                    stats['cached'] += 1
                    continue
                if prior and prior[0].split('::')[0] != row['id']:
                    # Retry only the original failed article, never a replacement broker.
                    stats['cached'] += 1
                    continue
                if ek in event_seen:
                    continue
                event_seen.add(ek)
            old = cache.get(row['id'])
            if args.mode == 'retry_mediatek' and row['id'] != MEDIATEK_ID:
                continue
            if args.mode == 'retry_mediatek' and cache.get(row['id'] + MEDIATEK_RETRY_SUFFIX) is not None:
                stats['cached'] += 1
                continue
            if args.mode == 'rerun_three' and row['id'] not in TARGET_REPROCESS_IDS:
                continue
            if args.mode == 'rerun_three' and (cache.get(row['id'] + TRIAL_SUFFIX) is not None):
                stats['cached'] += 1
                continue
            if args.mode == 'pending' and old is not None:
                stats['cached'] += 1
                if args.article_id:
                    print('EXISTING_ATTEMPT_NO_API ' + json.dumps({'id': row['id'], 'status': old.get('status'), 'at': old.get('at')}, ensure_ascii=False))
                continue
            if args.mode == 'failed' and (not old or old.get('status') not in ('failed','needs_review')):
                continue
            if retry_used(row['id'], cache, history):
                stats['cached'] += 1
                print('FAILED_RETRY_LOCKED_NO_API ' + row['id'])
                continue
            entries.append((row, raw, fp))
    entries.sort(key=lambda x: (x[0].get('date',''),x[0].get('id','')), reverse=True)
    stats['eligible'] = len(entries)
    print('BATCH_DIAGNOSTICS ' + json.dumps(stats, ensure_ascii=False, sort_keys=True))
    selected = entries if args.limit == 0 else entries[:args.limit]
    print(f'BATCH_SELECTED {len(selected)}/{len(entries)}', flush=True)
    if args.article_id and (args.mode != 'pending' or args.limit != 1):
        sys.exit('TARGET_SAFETY: requires --mode pending --limit 1')
    if args.article_id and not selected:
        print('TARGET_BLOCKED_NO_API: existing attempt, matching completed event, or ineligible article; no credit charged')
        return
    if args.article_id and (len(selected) != 1 or selected[0][0]['id'] != args.article_id):
        sys.exit('TARGET_SAFETY: unexpected candidate; refusing paid call')
    if args.mode in ('rerun_three','retry_mediatek') and args.model != 'gpt-5.6-luna':
        sys.exit('selected mode requires gpt-5.6-luna')
    if args.mode == 'retry_mediatek' and len(selected) != 1:
        sys.exit('retry_mediatek requires exactly one eligible Mediatek report; no API called')
    if args.dry_run:
        print('DRY_RUN_NO_API ' + json.dumps([
            {'id':r['id'],'category':r.get('category'),'source':r.get('source'),
             'date':r.get('date'),'title':str(r.get('story') or '')[:90]}
            for r,_,_ in selected], ensure_ascii=False))
        return
    if stats['missing_category'] or stats['missing_api_route']:
        sys.exit('RESEARCH_SYNC_REQUIRED: run LINE research sync before paid batch')
    if selected and not os.getenv('OPENAI_API_KEY'):
        sys.exit('OPENAI_API_KEY missing for last-resort fallback; no calls made')
    if selected and os.getenv('RESEARCH_AI_REMOTE_CHECKPOINT') != '1':
        sys.exit('DURABLE_CLAIM_REQUIRED: no API called')
    run = {'at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
           'category':args.category,'mode':args.mode,'limit':args.limit,
           'model':args.model,'results':[]}
    batch_started = time.monotonic()
    for n, (row, raw, fp) in enumerate(selected, 1):
        # Leave time for final publication and Telegram before the workflow timeout.
        if time.monotonic() - batch_started >= 300 * 60:
            print('BATCH_TIME_BUDGET reached; remaining articles stay pending', flush=True)
            break
        started = time.monotonic()
        rid = row['id']
        print(f'[AI {n}/{len(selected)}] Analyzing {rid} | {row.get("company", "")} {row.get("ticker", "")}', flush=True)
        trial = args.mode in ('rerun_three','retry_mediatek','failed')
        previous = cache.get(rid)
        key = (rid + MEDIATEK_RETRY_SUFFIX if args.mode == 'retry_mediatek' else
               rid + FAILED_RETRY_SUFFIX if args.mode == 'failed' else
               rid + TRIAL_SUFFIX if trial else rid)
        # A trial has a separate immutable claim, leaving the old result untouched.
        cache[key] = {'status':'attempted','fingerprint':fp,
                      'meeting_event_key':event_key(row),
                      'category':row.get('category'),'model':args.model,'at':run['at'],
                      'original_id':rid if trial else None,
                      'attempt_count':2 if args.mode == 'failed' else 1}
        checkpoint(cache)
        try:
            with article_deadline():
                result, usage = parse(raw, args.model,
                    lambda response_id: remember_response(cache, key, response_id),
                    response_id=(previous or {}).get('response_id') if args.mode == 'failed' else None)
                check = audit(result, row)
            status = 'success'
            completed_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
            cache[key].update({'status':status,'completed_at':completed_at,'schema':SCHEMA,'result':result,
                               'audit':check,'usage':usage})
            # Promote structurally readable AI results; no Python content or chart review.
            # Keep the original version in the new record for audit and rollback.
            if trial and status == 'success':
                promoted = dict(cache[key])
                promoted['previous_version'] = cache.get(rid)
                cache[rid] = promoted
            run['results'].append({'id':rid,'status':status,'completed_at':completed_at,'audit':check,'usage':usage,
                                   'promoted':trial and status == 'success'})
        except Exception as exc:
            detail = type(exc).__name__ if row.get('line_memo') else str(exc)
            cache[key].update({'status':'failed','error':detail[:1000]})
            run['results'].append({'id':rid,'status':'failed','error':detail[:300]})
        if args.mode == 'failed' and cache[key]['status'] != 'success':
            cache[key]['retry_exhausted'] = True
            cache[rid] = {**cache[key], 'previous_version':previous}
        checkpoint(cache)
        print(f'[AI {n}/{len(selected)}] {rid}: {cache[key]["status"]} | {time.monotonic()-started:.1f}s | success={sum(x["status"] == "success" for x in run["results"])} | elapsed={time.monotonic()-batch_started:.1f}s', flush=True)
    history.append(run)
    write(AUDIT, history)
    if args.mode == 'retry_mediatek' and any(x['status'] != 'success' for x in run['results']):
        sys.exit('MEDIATEK_RETRY_FAILED: see research_ai_cache.json; no other report retried')
    print(json.dumps({'processed':len(run['results']), 'remaining_selected':len(selected)-len(run['results']),
                      'status_counts':{s:sum(x['status']==s for x in run['results'])
                                       for s in ('success','needs_review','failed')}},
                     ensure_ascii=False))

if __name__ == '__main__':
    main()

