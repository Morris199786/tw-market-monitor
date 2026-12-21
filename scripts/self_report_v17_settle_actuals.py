#!/usr/bin/env python3
"""Refresh website actuals independently from the next forecast date."""
import argparse
import datetime as dt
import re
from zoneinfo import ZoneInfo
from self_report_forecast_export import load, save
from self_report_calendar import windows

TZ = ZoneInfo('Asia/Taipei')

def confirmed_actual(item):
    # The collector classifies variant titles using the detail as well as
    # the subject. Do not re-filter the title or count diagnostic copies.
    return (item.get("match_reason") == "attention_trading"
            and item.get("source") != "news_backup"
            and item.get("monthly_eps") is not None
            and bool(re.fullmatch(r"20\d\d-(?:0[1-9]|1[0-2])", item.get("monthly_period") or "")))


def settle(history, master, ledger, existing, now):
    stamp = dt.datetime.fromisoformat(history['updated_at'])
    if stamp.tzinfo is None:
        raise ValueError('History timestamp needs timezone')
    stamp = stamp.astimezone(TZ)
    days = existing.setdefault('days', {})
    grouped = windows(ledger.get('forecasts', {}))
    first = {}
    unresolved = []
    coverage = history.get('scan_coverage') or {}
    unresolved.extend(coverage.get('retry_dates', []))
    if coverage and coverage.get('provisional') != stamp.date().isoformat():
        unresolved.append(stamp.date().isoformat())
    for item in history.get('items', []):
        if not confirmed_actual(item):
            if item.get('match_reason') == 'attention_trading' and item.get('source') != 'news_backup':
                unresolved.append(item.get('publish_date', ''))
            continue
        key = (item['ticker'], item['monthly_period'])
        if key not in first or item['publish_date'] < first[key]['publish_date']:
            first[key] = item
    for target, forecast in sorted(grouped.items()):
        if target < '2026-10-21' or target > now.date().isoformat():
            continue
        day = dt.date.fromisoformat(target)
        if stamp.date() < day or (stamp.date() == day and stamp.hour < 20):
            continue
        if target < str(history.get('monitor_start_date', '')):
            continue
        codes = {'twse': set(), 'tpex': set()}
        incomplete = any(forecast['asof'] < date <= target for date in unresolved)
        for item in first.values():
            if not forecast['asof'] < item.get('publish_date', '') <= target:
                continue
            ticker = str(item.get('ticker') or '').strip()
            if not re.fullmatch(r'[1-9]\d{3}', ticker):
                continue
            # Classify at filing time if possible (some companies later switch exchanges).
            head = (item.get('detail') or '')[:90]
            market = ('tpex' if '上櫃公司' in head else 'twse' if '上市公司' in head
                      else item.get('market') or master['stocks'].get(ticker, {}).get('market'))
            if market not in codes:
                raise ValueError('Unknown market: '+ticker)
            codes[market].add(ticker)
        # Preserve manually confirmed additions across automated reruns.
        # Manual additions are explicitly recorded in the verified actuals JSON.
        old = days.get(target)
        if old:
            for market in ('twse', 'tpex'):
                codes[market].update(str(x) for x in old.get('manual_verified_' + market, []))
        rec = dict(complete=not incomplete, provisional=stamp.date() == day,
                   source='site_history_signal_window_v2', window_start=forecast['asof'], original_dates=forecast['original_dates'],
                   verified_at=stamp.isoformat(), **{k: sorted(v) for k,v in codes.items()})
        if old:
            for market in ('twse', 'tpex'):
                if old.get('manual_verified_' + market):
                    rec['manual_verified_' + market] = old['manual_verified_' + market]
            if old.get('manual_verification_note'):
                rec['manual_verification_note'] = old['manual_verification_note']
        if old and all(old.get(key) == value for key, value in rec.items() if key != 'verified_at'):
            continue
        if old and old != rec:
            existing.setdefault('revisions', {}).setdefault(target, []).append(old)
        days[target] = rec
    existing['schema'] = 2
    return existing

def main():
    p = argparse.ArgumentParser()
    p.add_argument('--history', default='data/self_reports_history.json')
    p.add_argument('--master', default='data/master.json')
    p.add_argument('--ledger', default='data/self_report_v17_forecast_ledger.json')
    p.add_argument('--output', default='data/self_report_v17_actuals_verified.json')
    a = p.parse_args()
    save(a.output, settle(load(a.history), load(a.master), load(a.ledger),
                         load(a.output, {'days': {}}), dt.datetime.now(TZ)))

if __name__ == '__main__':
    main()
