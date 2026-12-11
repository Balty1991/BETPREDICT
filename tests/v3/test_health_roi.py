from betpredict.builder.health_report import roi_block


def test_roi_block_basic():
    rows = [("s10", "2026-12-01", 10.0, 1, 0.1)] + [("s10", "2026-12-02", 10.0, 0, 0.1)] * 9
    b = roi_block("x", rows)
    assert b["n"] == 10 and b["won"] == 1
    assert abs(b["roi"]) < 1e-9          # 1 câștig la cota 10 din 10 = pe zero
    assert b["ci95"] is None             # sub 5 câștiguri: fără interval
    assert b["drawdown_u"] == 9.0 and b["expected"] == 1.0


def test_roi_block_interval():
    rows = [("s10", "d", 2.0, i % 2, 0.5) for i in range(40)]
    b = roi_block("x", rows)
    assert b["ci95"][0] < b["roi"] < b["ci95"][1]
