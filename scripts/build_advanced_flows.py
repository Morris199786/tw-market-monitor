"""Build synchronized, read-only feeds for the institutional flows page."""
import argparse
from collections import Counter
from datetime import date, datetime
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
from zoneinfo import ZoneInfo

DATA = Path(__file__).resolve().parents[1] / "data"
TAIPEI = ZoneInfo("Asia/Taipei")
MARKETS = ("twse", "tpex")
KINDS = ("foreign", "trust", "dealer", "total")


class IncompleteMarket(ValueError):
    """Keep serving the last complete trading window while either market is late."""


def _daily_records(stock):
    by_date = {}
    for day in stock.get("institutional") or []:
        key = day.get("date")
        # A duplicate is ambiguous even if one of its rows looks valid.
        by_date[key] = None if key in by_date else day
    return by_date


def _valid_day(row, kinds=("trust", "foreign")):
    return (row is not None and row.get("available") is True
            and all(type(row.get(k + "_lots")) in (float, int) and math.isfinite(row[k + "_lots"])
                    for k in kinds))


def _totals(days, key):
    # Source values are lots with three decimal places. Sum integer shares,
    # including odd lots, before rounding anything for display.
    shares = [round(day[key] * 1000) for day in days]
    return [sum(shares), sum(shares[-5:])]


def _sector_returns_5d(detail, dates):
    """The final point is already the cumulative percentage for the five sessions."""
    aligned = detail["dates_by_period"].get("5") == dates[-5:]
    returns = {}
    for name, sector in detail["sectors"].items():
        series = (sector.get("returns_by_period") or {}).get("5")
        value = series[-1] if aligned and isinstance(series, list) and len(series) == 5 else None
        returns[name] = value if type(value) in (int, float) and math.isfinite(value) else None
    return returns


def build_snapshot(detail, master):
    dates = detail["dates_by_period"]["20"]
    if (len(dates) != 20 or dates != sorted(set(dates)) or dates[-1] != detail["as_of_date"]
            or any(date.fromisoformat(d).isoformat() != d for d in dates)):
        raise ValueError("Expected 20 unique trading dates ending on as_of_date")
    if not master["stocks"] or not detail["stocks"]:
        raise ValueError("Missing stock detail or issued shares")

    rows, excluded = [], []
    tracked = Counter()
    coverage = Counter()
    for ticker, stock in detail["stocks"].items():
        record = master["stocks"].get(ticker, {})
        market = stock.get("market") or record.get("market")
        tracked[market] += 1
        by_date = _daily_records(stock)

        missing = []
        for d in dates:
            if _valid_day(by_date.get(d)):
                coverage[market, d] += 1
            else:
                missing.append(d[5:])

        row = {"ticker": ticker, "name": stock.get("name") or ticker,
               "sectors": stock.get("sectors") or []}
        issued = record.get("shares_issued")
        reasons = []
        if type(issued) not in (int, float) or not 0 < issued < 2**53 or int(issued) != issued:
            reasons.append("缺有效發行股數")
        if missing:
            reasons.append("法人資料缺漏或重複 " + "、".join(missing))
        if reasons:
            excluded.append(dict(row, reason="，".join(reasons)))
            continue

        days = [by_date[d] for d in dates]
        rows.append(dict(row, issued=int(issued), trust=_totals(days, "trust_lots"),
                         foreign=_totals(days, "foreign_lots")))

    # Individual suspensions and new listings belong in excluded. A missing
    # majority of either exchange indicates that a market feed is still partial.
    for market in MARKETS:
        for d in dates:
            valid = coverage[market, d]
            if valid * 2 <= tracked[market]:
                raise IncompleteMarket(f"{market} {d}: {valid}/{tracked[market]} valid stocks")
    if not rows:
        raise IncompleteMarket("No complete 20-day records")

    return {"schema": 1, "as_of_date": dates[-1], "updated_at": detail.get("updated_at"),
            "master_updated_at": master.get("updated_at"), "dates": dates,
            "sectorNames": list(detail["sectors"]), "sectorReturns5d": _sector_returns_5d(detail, dates),
            "rows": rows, "excluded": excluded}


def build_history(detail):
    """On-demand per-stock history. Each day is [foreign, trust, dealer, total] in lots."""
    dates = detail["dates_by_period"]["20"]
    stocks = {}
    for ticker, stock in detail["stocks"].items():
        records = _daily_records(stock)
        history = []
        for d in dates:
            row = records.get(d)
            history.append([row[k + "_lots"] for k in KINDS] if _valid_day(row, KINDS) else None)
        stocks[ticker] = {"name": stock.get("name") or ticker, "market": stock.get("market") or "",
                          "sectors": stock.get("sectors") or [], "history": history}
    return {"as_of_date": dates[-1], "dates": dates, "stocks": stocks}


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def build_market_feeds(folder, detail, master, updated_at):
    """Use the exchange listings, not the smaller heatmap and leaderboard universe."""
    stocks = {}
    for ticker, listing in master["stocks"].items():
        # The listing master includes depositary receipts (91xx). ETFs start with 0.
        if (len(ticker) != 4 or not ticker.isascii() or not ticker.isdigit()
                or ticker.startswith(("0", "91")) or listing.get("market") not in MARKETS):
            continue
        tracked = detail["stocks"].get(ticker, {})
        stocks[ticker] = {"name": tracked.get("name") or listing.get("name") or ticker,
                          "market": listing["market"], "sectors": tracked.get("sectors") or [],
                          "institutional": []}
    if not stocks:
        raise IncompleteMarket("No listed common stocks")

    dates = detail["dates_by_period"]["20"]
    for day in dates:
        path = folder / "history" / "institutional" / f"{day}.json"
        if not path.is_file():
            raise IncompleteMarket(f"Missing institutional history for {day}")
        source = _read(path)
        if (source.get("date") != day
                or source.get("verified_sources", {}).get("tpex") != "dated-v2"
                or any(not source.get(m) or source.get("source_status", {}).get(m) != "available"
                       for m in MARKETS)):
            raise IncompleteMarket(f"Invalid or missing exchange report for {day}")
        for ticker, stock in stocks.items():
            # A company may have switched exchanges during the window. Never
            # resolve ambiguous duplicates or absent rows by inserting a zero.
            matches = [source[m][ticker] for m in MARKETS if ticker in source[m]]
            if len(matches) != 1:
                continue
            row = matches[0]
            if row.get("ticker") != ticker or any(type(row.get(k)) is not int for k in KINDS):
                continue
            stock["institutional"].append({"date": day, "available": True,
                                            **{k + "_lots": row[k] / 1000 for k in KINDS}})

    # Only sector membership and the exact close calendar come from stock_detail.
    market_detail = dict(detail, stocks=stocks, updated_at=updated_at)
    snapshot = build_snapshot(market_detail, master)
    snapshot["scope"] = "twse_tpex"
    for entry in snapshot["rows"] + snapshot["excluded"]:
        stock = stocks[entry["ticker"]]
        entry["market"] = stock["market"]
        if "reason" in entry:
            del entry["reason"]
            entry["availableDays"] = len(stock["institutional"])

    # Fetch one small history file on stock open, never all twenty market reports.
    shards = [{"as_of_date": dates[-1], "dates": dates, "stocks": {}} for _ in range(10)]
    for ticker, stock in build_history(market_detail)["stocks"].items():
        stock["has_kline"] = (folder / "daily_k" / f"{ticker}.json").is_file()
        shards[int(ticker[-1])]["stocks"][ticker] = stock
    return {"market_flows.json": snapshot,
            **{f"market_flow_history_{i}.json": shard for i, shard in enumerate(shards)}}


def _report_shares(source, ticker):
    """[trust, foreign] whole shares of one stock, or None when absent or ambiguous."""
    matches = [source[m][ticker] for m in MARKETS if ticker in (source.get(m) or {})]
    if len(matches) != 1 or any(type(matches[0].get(k)) is not int for k in ("trust", "foreign")):
        return None
    return [matches[0]["trust"], matches[0]["foreign"]]


def attach_previous(snapshot, folder):
    """Add each stock's 20-day totals as of the prior session, to flag new entries.

    prev = [trust, foreign]. It is optional: without a verified report for the
    session before the window, publish the feed unchanged and flag nothing.
    """
    dates = snapshot["dates"]
    reports = folder / "history" / "institutional"
    closes = folder / "history" / "market"

    def before(path):
        return max((p.stem for p in path.glob("*.json") if p.stem < dates[0]), default=None)

    day = before(reports)
    # The close archive has every session. A mismatch means a report is missing.
    if day is None or before(closes) != day:
        return snapshot
    sources = []
    for d in (day, dates[-1]):
        path = reports / f"{d}.json"
        source = _read(path) if path.is_file() else {}
        if (source.get("date") != d or source.get("verified_sources", {}).get("tpex") != "dated-v2"
                or any(not source.get(m) or source.get("source_status", {}).get(m) != "available"
                       for m in MARKETS)):
            return snapshot
        sources.append(source)
    for row in snapshot["rows"]:
        first, last = (_report_shares(source, row["ticker"]) for source in sources)
        if first and last:
            row["prev"] = [row["trust"][0] - last[0] + first[0], row["foreign"][0] - last[1] + first[1]]
    snapshot["previous_date"] = dates[-2]
    return snapshot


def _local(value):
    return value.astimezone(TAIPEI) if value.tzinfo else value.replace(tzinfo=TAIPEI)


def _ready(data, now):
    """Only publish today's flows from a successful same-day post-18:00 run."""
    try:
        day = date.fromisoformat(data["date"])
        if day != now.date():
            return day < now.date()
        if now.hour < 18:
            return False
        updated = _local(datetime.fromisoformat(data["updated_at"]))
        return updated.date() == day and updated.hour >= 18 and updated <= now
    except (KeyError, ValueError, TypeError):
        return False


def _publish_feeds(folder, daily, advanced, history, market_feeds):
    feeds = [(folder / "institutional_compact.json", daily, "date"),
             (folder / "advanced_flows.json", advanced, "as_of_date"),
             (folder / "flow_history.json", history, "as_of_date")]
    feeds.extend((folder / filename, data, "as_of_date") for filename, data in market_feeds.items())
    for path, _, field in feeds:
        if path.exists() and _read(path)[field] > daily["date"]:
            print(f"Retained all feeds: incoming {daily['date']} is older than {path.name}")
            return False

    # Stage all output before replacing files. If a rename fails, restore the
    # previous set so a subsequent git add cannot publish a mixed window.
    with TemporaryDirectory(dir=folder) as tmp:
        stage = Path(tmp)
        for path, data, _ in feeds:
            (stage / path.name).write_text(
                json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
                encoding="utf-8")
            if path.exists():
                (stage / (path.name + ".old")).write_bytes(path.read_bytes())
        replaced = []
        try:
            for path, _, _ in feeds:
                (stage / path.name).replace(path)
                replaced.append(path)
        except OSError:
            for path in reversed(replaced):
                backup = stage / (path.name + ".old")
                if backup.exists():
                    backup.replace(path)
                else:
                    path.unlink()
            raise
    print(f"Published institutional feeds for {daily['date']}")
    return True


def publish_daily(data_dir=DATA, now=None):
    """Publish all feeds. Return the five dates, or None when deferred."""
    now = _local(now) if now is not None else datetime.now(TAIPEI)
    source = data_dir / "institutional.json"
    if not all((data_dir / f).is_file() for f in ("institutional.json", "stock_detail.json", "master.json")):
        print("Missing flows input, deferring publication")
        return None
    data = _read(source)
    if not _ready(data, now):
        print("Waiting for a dated institutional update after 18:00 Taipei")
        return None
    periods = data.get("periods", {})
    dates = periods.get("5d", {}).get("twse", {}).get("total", {}).get("dates_used") or []
    if len(dates) != 5 or dates != sorted(set(dates)) or dates[-1] != data.get("date"):
        print("Invalid daily ranking dates, deferring flows publication")
        return None

    for days in (1, 3, 5):
        for market in MARKETS:
            for kind in KINDS:
                group = periods.get(f"{days}d", {}).get(market, {}).get(kind, {})
                if (group.get("complete") is not True or group.get("days_used") != days
                        or group.get("dates_used") != dates[-days:]):
                    print(f"Incomplete ranking {days}d {market} {kind}, deferring flows publication")
                    return None
                for ranking in (group, group.get("market_cap_ranking", {})):
                    if not (ranking.get("buy") or ranking.get("sell")):
                        print(f"Empty ranking {days}d {market} {kind}, deferring flows publication")
                        return None
                    # Preserve ranking order, sample counts, status and dates.
                    for side in ("buy", "sell"):
                        for row in ranking.get(side, []):
                            for field in ("price", "amount", "market_cap"):
                                row.pop(field, None)

    detail = _read(data_dir / "stock_detail.json")
    if detail["dates_by_period"]["20"][-5:] != dates:
        print("Retained all feeds: stock detail and institutional dates differ")
        return None
    try:
        master = _read(data_dir / "master.json")
        advanced = build_snapshot(detail, master)
        market_feeds = build_market_feeds(data_dir, detail, master, data.get("updated_at"))
    except IncompleteMarket as exc:
        print(f"Retained all feeds: {exc}")
        return None
    advanced["updated_at"] = data.get("updated_at")
    attach_previous(advanced, data_dir)
    attach_previous(market_feeds["market_flows.json"], data_dir)
    return dates if _publish_feeds(data_dir, data, advanced, build_history(detail), market_feeds) else None


def publish(data_dir=DATA, now=None):
    return bool(publish_daily(data_dir, now))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=DATA)
    publish(parser.parse_args().data_dir)
