"""Corecția de calibrare pe linii la cornere în ``_corners_prior`` (betbuilder).

Măsurătoare 14.12.2026 (fereastra curată ≥24.11, n=1.069): probabilitățile BSD P(OVER)
subestimează coada — realizat/prevăzut 1,034 la 8,5, 1,048 la 9,5, 1,082 la 10,5.
Corecția se aplică DOAR punctelor BSD (×1,03 la 8,5, ×1,05 la 9,5, ×1,08 la 10,5, plafon 0,97);
punctele no-vig din piața Superbet rămân necorectate.
"""
import sqlite3

import pytest

from betpredict.builder import betbuilder as BB
from betpredict.store import db as DB

MID = 42


def _db():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    return c


def _bsd(c, mid, line, p):
    c.execute(
        "INSERT INTO provider_prediction (match_id, source, market, line, selection, probability, model_version, fetched_at) "
        "VALUES (?, 'bsd', 'total_corners', ?, 'OVER', ?, 'dc-blend-v1', '2026-12-14T00:00:00Z')",
        (mid, line, p))


def _sb(c, mid, outcome, price):
    c.execute(
        "INSERT INTO sb_offer (match_id, market_id, market_name, outcome, line, price, observed_at) "
        "VALUES (?, 1, 'Total cornere', ?, NULL, ?, '2026-12-14T00:00:00Z')",
        (mid, outcome, price))


@pytest.fixture
def captured(monkeypatch):
    box = {}

    def fake_fit(pts):
        box["pts"] = list(pts)
        return (10.0, 9.0)

    monkeypatch.setattr(BB.SIM, "fit_corners", fake_fit)
    return box


def test_corner_line_fix_boundaries():
    assert BB._corner_line_fix(5.5) == 1.01
    assert BB._corner_line_fix(6.5) == 1.01
    assert BB._corner_line_fix(7.5) == 1.01
    assert BB._corner_line_fix(8.5) == 1.03
    assert BB._corner_line_fix(9.5) == 1.05
    assert BB._corner_line_fix(10.5) == 1.08
    assert BB._corner_line_fix(11.5) == 1.08
    assert BB._corner_line_fix(9.0) == 1.0  # linie în afara benzilor măsurate: fără corecție


def test_bsd_points_corrected_market_points_not(captured):
    c = _db()
    _bsd(c, MID, 8.5, 0.50)
    _bsd(c, MID, 9.5, 0.40)
    _bsd(c, MID, 10.5, 0.30)
    _sb(c, MID, "Peste 9.5", 2.20)
    _sb(c, MID, "Sub 9.5", 1.65)

    prior, src = BB._corners_prior(c, MID)

    assert prior == (10.0, 9.0)
    assert src == "bsd+superbet"
    pts = sorted(captured["pts"])
    # piața no-vig: (1/2.20) / (1/2.20 + 1/1.65) = 0,428571…, greutate dublă, NEcorectată
    po = (1 / 2.20) / (1 / 2.20 + 1 / 1.65)
    expected = sorted([
        (8.5, 0.50 * 1.03),
        (9.5, 0.40 * 1.05),
        (10.5, 0.30 * 1.08),
        (9.5, po),
        (9.5, po),
    ])
    assert len(pts) == len(expected)
    for (ln, p), (eln, ep) in zip(pts, expected):
        assert ln == eln
        assert p == pytest.approx(ep, abs=1e-9)


def test_bsd_only_source_and_clamp(captured):
    c = _db()
    _bsd(c, MID, 8.5, 0.95)  # 0,95 × 1,03 = 0,9785 → plafonat la 0,97

    prior, src = BB._corners_prior(c, MID)

    assert prior == (10.0, 9.0)
    assert src == "bsd"
    assert captured["pts"] == [(8.5, 0.97)]


def test_no_points_falls_back_to_default(captured):
    c = _db()
    prior, src = BB._corners_prior(c, MID)
    assert prior == BB.SIM.DEFAULT_CORNERS
    assert src == "implicit"
    assert "pts" not in captured  # fit_corners nu e apelat fără puncte
