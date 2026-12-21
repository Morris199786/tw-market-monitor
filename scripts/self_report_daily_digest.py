#!/usr/bin/env python3
"""Company-deduplicated daily digest; --send explicitly enables Telegram."""
import argparse
import datetime as dt
import hashlib
import json
import os
from report_digest import send_digest
from pathlib import Path
from zoneinfo import ZoneInfo
from self_report_forecast_export import load, save

def render(site, forecast, day, include_forecast=True):
    # Use exactly the website's display feed, never diagnostics or raw candidates.
    companies = {}
    for row in sorted(site.get('items', []), key=lambda r: r.get('publish_time') or ''):
        ticker = str(row.get('ticker') or '')
        if row.get('publish_date') == day and ticker and row.get('monthly_eps') is not None:
            companies[ticker] = row
    blocks = [f'今日盤後自結整理｜{day}']
    for ticker, row in sorted(companies.items()):
        monthly = str(row["monthly_eps"])
        prev = (f"前月 EPS：{row['previous_month_eps']} 元（{row['previous_month_period']}）\n"
                if row.get('previous_month_eps') is not None else '')
        quarter = '未揭露' if row.get('quarter_eps') is None else f'{row["quarter_eps"]} 元'
        mp = row.get('monthly_period') or ''
        qp = row.get('quarter_period') or ''
        blocks.append(f'📌 {row.get("name", "")} {ticker}\n'
                      f'單月 EPS：{monthly} 元（{mp}）\n'
                      f'{prev}單季 EPS：{quarter}'+(f'（{qp}）' if qp else ''))
    if not companies:
        blocks.append('網站目前尚無本日單月自結資訊。')
    lines = [f'下一交易日盤後可能公布自結｜{forecast["prediction_date"]}']
    for i, row in enumerate(forecast['picks'], 1):
        lines.append(f'{i}. {row.get("name", "")} {row["ticker"]}')
    if not forecast['picks']:
        lines.append('無符合條件公司')
    if include_forecast:
        blocks.append('\n'.join(lines))
    else:
        blocks.append('自結預測名單未變，沿用前次通知。')
    return '\n\n'.join(blocks)


def chunks(text, size=1800):
    # Conservative length also accommodates UTF-16 surrogate pairs.
    return [text[i:i+size] for i in range(0, len(text), size)]

def send(text, state_path):
    token = os.environ.get('TELEGRAM_BOT_TOKEN', '').strip()
    chat = os.environ.get('TELEGRAM_CHAT_ID', '').strip()
    if not token or not chat:
        raise SystemExit('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID')
    state = load(state_path, {'sent': {}})
    # Ignore refresh timestamp for duplicate detection.
    stable = '\n'.join(s for s in text.splitlines() if not s.startswith('彙整今日公告；'))
    digest = hashlib.sha256((chat+'\n'+stable).encode()).hexdigest()
    key = f'{digest}:single'
    legacy_keys = [f'{digest}:{i}' for i, _ in enumerate(chunks(text))]
    if key in state['sent'] or (legacy_keys and all(k in state['sent'] for k in legacy_keys)):
        return
    # An interrupted legacy split resumes only its unsent remainder, as one message.
    if any(k in state['sent'] for k in legacy_keys):
        pending = [part for i, part in enumerate(chunks(text)) if f'{digest}:{i}' not in state['sent']]
        text = ''.join(pending)
    if not send_digest(token, chat, '📌 盤後自結與預測彙整', [text],
                       'https://morris199786.github.io/tw-market-monitor/?page=selfReports'):
        raise SystemExit('Telegram delivery unconfirmed; inspect chat before retrying')
    state['sent'][key] = True
    save(state_path, state)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--date', default=dt.datetime.now(ZoneInfo('Asia/Taipei')).date().isoformat())
    p.add_argument('--send', action='store_true')
    a = p.parse_args()
    forecast = load('data/self_report_forecast.json')
    signal = json.dumps({'asof':forecast['asof'], 'target':forecast['prediction_date'],
                         'picks':sorted((p['market'],p['ticker']) for p in forecast['picks'])}, sort_keys=True)
    key = 'forecast:' + hashlib.sha256((os.getenv('TELEGRAM_CHAT_ID','') + signal).encode()).hexdigest()
    state_path = 'data/self_report_digest_sent.json'
    state = load(state_path, {'sent':{}})
    text = render(load('data/self_reports.json'), forecast, a.date, key not in state['sent'])
    Path('self_report_live').mkdir(exist_ok=True)
    Path('self_report_live/telegram_digest.txt').write_text(text, encoding='utf-8')
    if a.send:
        send(text, state_path)
        state = load(state_path, {'sent':{}})
        state['sent'][key] = a.date
        save(state_path, state)
    else:
        print(text)

if __name__ == '__main__':
    main()
