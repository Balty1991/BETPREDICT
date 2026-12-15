"""Corecția de calibrare la cote mari (15.12.2026, valul Cerința 1): factorii măsurați pe fereastra
curată 24.11–14.12 (n=14.233) — ×0,938 la cote 1,80–2,20, ×0,845 la ≥2,20, nimic sub 1,80."""
from betpredict.robot.engine import _longshot_fix


def test_below_180_untouched():
    assert _longshot_fix(0.60, 1.50) == 0.60
    assert _longshot_fix(0.60, 1.79) == 0.60


def test_mid_band_factor():
    assert abs(_longshot_fix(0.50, 1.80) - 0.50 * 0.938) < 1e-9
    assert abs(_longshot_fix(0.50, 2.19) - 0.50 * 0.938) < 1e-9


def test_high_band_factor():
    assert abs(_longshot_fix(0.40, 2.20) - 0.40 * 0.845) < 1e-9
    assert abs(_longshot_fix(0.40, 5.00) - 0.40 * 0.845) < 1e-9


def test_no_odds_and_cap():
    assert _longshot_fix(0.50, None) == 0.50
    assert _longshot_fix(0.999, 3.00) <= 0.99
