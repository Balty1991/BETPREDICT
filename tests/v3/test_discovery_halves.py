"""Jumătățile asiatice în discovery (reparația din 15.12.2026, valul Cerința 1): half_won/half_lost/void
intră fracționar în statistici, nu mai sunt aruncate. Cazul concret: cheia „Sub 3,75” părea +1,6% pentru că
15,4% din meciuri (exact 4 goluri = jumătate pierdută) dispăreau din calcul; la decontare reală e −6,6%."""
from betpredict.builder import discovery as D


def test_agg_counts_half_won_fractionally():
    rows = [("2026-12-01T20:00:00Z", 1.40, (0.5, 0.5))]  # exact 4 goluri la Sub 3,75: jumătate câștigată, jumătate rambursată
    a = D._agg(rows)
    assert a["n"] == 1 and abs(a["hits"] - 0.5) < 1e-9
    assert abs(a["roi"] - 0.2) < 1e-9  # profit = 0,5 × (1,40 − 1)


def test_agg_half_lost_and_void():
    rows = [("2026-12-01T20:00:00Z", 1.40, (0.0, 0.5)), ("2026-12-01T21:00:00Z", 1.40, (0.0, 1.0))]
    a = D._agg(rows)
    assert abs(a["roi"] - (-0.25)) < 1e-9  # (−0,5 + 0) / 2


def test_agg_full_results_unchanged():
    rows = [("2026-12-01T20:00:00Z", 1.50, (1.0, 0.0)), ("2026-12-01T21:00:00Z", 1.50, (0.0, 0.0))]
    a = D._agg(rows)
    assert a["hits"] == 1 and abs(a["roi"] - (-0.25)) < 1e-9


def test_agg_accepts_legacy_bool_rows():
    rows = [("2026-12-01T20:00:00Z", 1.50, True), ("2026-12-01T21:00:00Z", 1.50, False)]
    a = D._agg(rows)
    assert a["hits"] == 1 and abs(a["roi"] - (-0.25)) < 1e-9


def test_sub375_is_manually_off():
    assert "SB:Total goluri asiatice|Sub 3.75" in D.MANUAL_OFF


def test_shares_mapping():
    assert D._SHARES["half_won"] == (0.5, 0.5)
    assert D._SHARES["half_lost"] == (0.0, 0.5)
    assert D._SHARES["void"] == (0.0, 1.0)
