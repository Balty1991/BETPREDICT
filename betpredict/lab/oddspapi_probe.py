"""Test OddsPapi: rămâne Superbet în urma Pinnacle? (rulat manual în GitHub Actions, cheia în secretul ODDSPAPI_KEY)

Pe meciurile terminate din ultimele zile, istoricul cotelor (gratuit, nu consumă din cele 250 de cereri pe lună) dă
fiecare schimbare de preț la Superbet și la Pinnacle. Reperul este cota de închidere Pinnacle fără marjă: dacă o cotă
Superbet de dinainte de start plătește peste șansa aceea, pariul a fost bun (CLV pozitiv), indiferent de rezultat.

Cereri numărate: /v4/markets (1) + /v4/fixtures (1 la fiecare fereastră de 47 h). /v4/account și /v4/historical-odds nu se numără.
Cheia nu se scrie nicăieri: răspunsul de la /v4/account conține cheia, de aceea păstrăm doar câmpurile de abonament.
"""

from __future__ import annotations

import gzip
import json
import os
import sys
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import requests

BASE = "https://api.oddspapi.io/v4"
OFFSETS_MIN = (24 * 60, 6 * 60, 120, 30, 5)
EV_STEPS = (0.0, 0.03, 0.05, 0.10)


def _key() -> str:
    k = os.environ.get("ODDSPAPI_KEY", "").strip()
    if not k:
        sys.exit("Lipsește secretul ODDSPAPI_KEY")
    return k


_last: Dict[str, float] = {}
WAIT = {"historical-odds": 5.5, "fixtures": 2.5, "account": 1.2, "markets": 1.2}


def get(path: str, **params) -> Any:
    gap = WAIT.get(path, 2.5) - (time.monotonic() - _last.get(path, 0.0))
    if gap > 0:
        time.sleep(gap)
    for attempt in range(4):
        r = requests.get(f"{BASE}/{path}", params={**params, "apiKey": _key()}, timeout=60)
        _last[path] = time.monotonic()
        if r.status_code == 429:
            try:
                err = r.json().get("error", {})
            except ValueError:
                err = {}
            if err.get("code") == "REQUEST_LIMIT_EXCEEDED":
                raise RuntimeError("cota lunară OddsPapi s-a terminat")
            time.sleep(max(1.0, float(err.get("retryMs", 6000)) / 1000) + 0.5)
            continue
        if r.status_code == 404 and path == "fixtures":
            return []  # FIXTURE_NOT_FOUND: fereastra nu are meciuri cu filtrele cerute
        if r.status_code >= 400:
            # mesajul de eroare nu conține cheia; adresa da, deci n-o afișăm
            raise RuntimeError(f"/{path}: HTTP {r.status_code} {r.text[:300]}")
        return r.json()
    raise RuntimeError(f"/{path}: prea multe 429")


def ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def price_at(series: List[Dict[str, Any]], t: datetime) -> Optional[float]:
    """Ultimul preț activ publicat înainte de momentul t (None dacă la t nu era oferit)."""
    best = None
    for e in series:
        if ts(e["createdAt"]) <= t:
            best = e
        else:
            break
    if best is None or not best.get("active", True) or not best.get("price"):
        return None
    return float(best["price"])


def outcome_series(book: Dict[str, Any]) -> Dict[Tuple[str, str], List[Dict[str, Any]]]:
    out = {}
    for mid, m in (book.get("markets") or {}).items():
        for oid, o in (m.get("outcomes") or {}).items():
            s = (o.get("players") or {}).get("0")
            if isinstance(s, list) and s:
                out[(mid, oid)] = sorted(s, key=lambda e: e["createdAt"])
    return out


def analyse(raw: List[Dict[str, Any]], sb: str, pin: str, names: Dict[str, str]) -> Dict[str, Any]:
    stats: Dict[Tuple[str, int], Dict[str, Any]] = defaultdict(lambda: {"n": 0, "ev_sum": 0.0, **{f"ev>{int(x*100)}%": 0 for x in EV_STEPS}})
    updates = []
    best_examples = []
    for fx in raw:
        start = ts(fx["startTime"])
        books = fx["history"].get("bookmakers") or {}
        if sb not in books or pin not in books:
            continue
        s_ser, p_ser = outcome_series(books[sb]), outcome_series(books[pin])
        updates.append(sum(len(v) for v in s_ser.values()) / max(1, len(s_ser)))
        by_market: Dict[str, List[str]] = defaultdict(list)
        for (mid, oid) in p_ser:
            by_market[mid].append(oid)
        for mid, oids in by_market.items():
            close = {o: price_at(p_ser[(mid, o)], start) for o in oids}
            if len(oids) < 2 or any(v is None or v <= 1.0 for v in close.values()):
                continue
            inv = {o: 1.0 / v for o, v in close.items()}
            tot = sum(inv.values())
            if not 1.0 < tot < 1.15:
                continue
            for o in oids:
                if (mid, o) not in s_ser:
                    continue
                fair = inv[o] / tot
                for off in OFFSETS_MIN:
                    p = price_at(s_ser[(mid, o)], start - timedelta(minutes=off))
                    if not p or not 1.05 <= p <= 6.0:
                        continue
                    ev = p * fair - 1.0
                    k = (names.get(mid, f"market {mid}"), off)
                    st = stats[k]
                    st["n"] += 1
                    st["ev_sum"] += ev
                    for x in EV_STEPS:
                        if ev > x:
                            st[f"ev>{int(x*100)}%"] += 1
                    k_all = ("TOATE", off)
                    sa = stats[k_all]
                    sa["n"] += 1
                    sa["ev_sum"] += ev
                    for x in EV_STEPS:
                        if ev > x:
                            sa[f"ev>{int(x*100)}%"] += 1
                    if off == 30 and ev > 0.05:
                        best_examples.append({"fixture": fx["name"], "start": fx["startTime"], "market": names.get(mid, mid),
                                              "outcome": o, "superbet": p, "pinnacle_close_fair": round(1 / fair, 3), "ev": round(ev, 3)})
    rows = []
    for (mk, off), st in stats.items():
        n = st["n"]
        rows.append({"market": mk, "minutes_before": off, "n": n, "avg_ev": round(st["ev_sum"] / n, 4),
                     **{k: round(v / n, 4) for k, v in st.items() if k.startswith("ev>")}})
    rows.sort(key=lambda r: (r["market"] != "TOATE", -r["n"], -r["minutes_before"]))
    best_examples.sort(key=lambda e: -e["ev"])
    return {"fixtures_with_both": len(updates), "avg_superbet_updates_per_outcome": round(sum(updates) / max(1, len(updates)), 1),
            "rows": rows, "examples_ev_over_5pct_30min": best_examples[:40]}


def main() -> None:
    days = int(os.environ.get("PROBE_DAYS", "20"))
    max_fix = int(os.environ.get("PROBE_MAX_FIXTURES", "350"))
    out_dir = os.environ.get("PROBE_OUT", "probe_out")
    os.makedirs(out_dir, exist_ok=True)

    acc = get("account")
    sub = next((s for s in acc.get("subscriptions") or [] if s.get("is_active")), None) or {}
    books = sorted((sub.get("bookmakers") or {}).keys())
    info = {"request_limit": sub.get("request_limit"), "request_count_before": sub.get("request_count"),
            "bookmakers_on_plan": len(books), "sports_on_plan": len(sub.get("sport_ids") or [])}
    # Superbet România are slug separat; Pinnacle: întâi fluxul fără întârziere, dacă planul îl dă (verificat la primul istoric)
    sb = "superbet.ro" if "superbet.ro" in books else next((b for b in books if b.startswith("superbet")), None)
    pin = "pinnacle" if "pinnacle" in books else ("pinnacle+30" if "pinnacle+30" in books else None)
    info.update({"superbet_slug": sb, "pinnacle_slug": pin, "superbet_like": [b for b in books if "superbet" in b],
                 "sharp_like": [b for b in books if any(x in b for x in ("pinnacle", "betfair", "sbobet", "singbet", "polymarket"))]})
    print(json.dumps(info, ensure_ascii=False, indent=1))
    if not sb or not pin:
        json.dump({"info": info, "error": "planul nu include Superbet sau Pinnacle"}, open(f"{out_dir}/report.json", "w"), indent=1)
        print("Planul nu include Superbet sau Pinnacle; mă opresc aici.")
        return

    markets = get("markets")
    names = {str(m["marketId"]): f'{m.get("marketName")} {m.get("handicap") or ""} ({m.get("period")})'.replace("  ", " ")
             for m in markets if m.get("sportId") == 10}

    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    fixtures: List[Dict[str, Any]] = []
    cache = os.environ.get("PROBE_FIXTURES_CACHE", "")
    t = now - timedelta(days=days)
    if cache and os.path.exists(cache):  # lista de meciuri din rularea trecută (o cerere la fiecare 47 h; n-o mai plătim)
        with gzip.open(cache, "rt", encoding="utf-8") as fh:
            fixtures = json.load(fh)
        last = max((f["startTime"] for f in fixtures), default=None)
        t = max(t, ts(last)) if last else t
        print(f"listă din cache: {len(fixtures)} meciuri, completez de la {t:%Y-%m-%d %H:%M}")
    while t < now - timedelta(hours=3):
        t2 = min(t + timedelta(hours=47), now)
        # fără hasOdds: după final, meciurile nu mai sunt marcate „cu cote”, dar istoricul rămâne
        part = get("fixtures", sportId=10, statusId=2,
                   **{"from": t.strftime("%Y-%m-%dT%H:%M:%SZ"), "to": t2.strftime("%Y-%m-%dT%H:%M:%SZ")})
        fixtures += part if isinstance(part, list) else []
        t = t2
    seen = set()
    fixtures = [f for f in fixtures if not (f["fixtureId"] in seen or seen.add(f["fixtureId"]))]
    print(f"meciuri terminate: {len(fixtures)}")
    with gzip.open(f"{out_dir}/fixtures.json.gz", "wt", encoding="utf-8") as fh:
        json.dump(fixtures, fh)
    youth = ("U17", "U18", "U19", "U20", "U21", "U23", "Women", "Reserve", "Youth", "Amateur", "Friendly")
    fixtures = [f for f in fixtures if not any(y.lower() in (f.get("tournamentName") or "").lower() for y in youth)]
    print(f"fără tineret/feminin/amicale: {len(fixtures)}")
    # întâi ligile mari și cele în care joacă robotul (Europa), restul după
    fixtures.sort(key=lambda f: (f.get("categorySlug") not in ("england", "spain", "italy", "germany", "france", "romania", "netherlands",
                                                              "portugal", "belgium", "turkey", "scotland", "denmark", "poland", "international-clubs"),
                                 f["startTime"]))
    raw = []
    t0 = time.monotonic()
    for i, f in enumerate(fixtures):
        if len(raw) >= max_fix or time.monotonic() - t0 > 70 * 60:  # jobul are 90 de minute
            break
        try:
            h = get("historical-odds", fixtureId=f["fixtureId"], bookmakers=f"{sb},{pin}")
        except RuntimeError as e:
            if "HTTP 403" in str(e) and pin == "pinnacle" and "pinnacle+30" in books:
                pin = "pinnacle+30"
                print("Pinnacle fără întârziere nu e pe plan; folosesc pinnacle+30")
                h = get("historical-odds", fixtureId=f["fixtureId"], bookmakers=f"{sb},{pin}")
            elif "HTTP 404" in str(e):
                continue  # meciul nu are istoric pentru casele cerute; istoricul e gratuit, trecem mai departe
            else:
                print("oprit:", e)
                break
        if i < 3:
            print("  case în istoric:", sorted((h.get("bookmakers") or {}).keys()))
        raw.append({"fixtureId": f["fixtureId"], "startTime": f["startTime"], "tournament": f.get("tournamentName"),
                    "category": f.get("categoryName"), "name": f'{f.get("participant1Name")} - {f.get("participant2Name")}', "history": h})
        if len(raw) % 25 == 0:
            print(f"  istoric: {len(raw)} meciuri cu cote din {i + 1} încercate")
    with gzip.open(f"{out_dir}/raw.json.gz", "wt", encoding="utf-8") as fh:
        json.dump({"superbet": sb, "pinnacle": pin, "markets": names, "fixtures": raw}, fh)
    rep = {"info": info, "fixtures_listed": len(fixtures), "fixtures_fetched": len(raw), **analyse(raw, sb, pin, names)}
    acc2 = get("account")
    sub2 = next((s for s in acc2.get("subscriptions") or [] if s.get("is_active")), None) or {}
    rep["info"]["request_count_after"] = sub2.get("request_count")
    json.dump(rep, open(f"{out_dir}/report.json", "w"), ensure_ascii=False, indent=1)
    lines = [f"# OddsPapi: Superbet față de închiderea Pinnacle", "",
             f"Meciuri: {rep['fixtures_with_both']} cu ambele case (din {len(raw)} citite). Cereri folosite: "
             f"{rep['info'].get('request_count_before')} → {rep['info'].get('request_count_after')} din {rep['info'].get('request_limit')}.", "",
             "| piață | minute înainte | n | EV mediu | EV>0 | EV>3% | EV>5% | EV>10% |", "|---|---|---|---|---|---|---|---|"]
    for r in rep["rows"][:60]:
        lines.append(f"| {r['market']} | {r['minutes_before']} | {r['n']} | {r['avg_ev']:+.1%} | {r['ev>0%']:.0%} | {r['ev>3%']:.0%} | {r['ev>5%']:.0%} | {r['ev>10%']:.0%} |")
    open(f"{out_dir}/report.md", "w").write("\n".join(lines) + "\n")
    print("\n".join(lines[:30]))


if __name__ == "__main__":
    main()
