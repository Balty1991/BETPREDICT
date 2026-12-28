"""Același pariu, cotă mai mare: grupurile chiar sunt același pariu, iar SuperAvantaj și citirile vechi sunt respectate."""
from betpredict.builder import market_settle as MS
from betpredict.builder import same_bet as B

SCORES = [dict(fh=a + c, fa=b + d, hh=a, ha=b, ch=5, ca=4, chh=2, cha=2, kh=None, ka=None)
          for a in range(4) for b in range(4) for c in range(4) for d in range(4)]


def test_every_group_is_the_same_bet_on_all_scores():
    assert len(B.GROUPS) > 30
    for g in B.GROUPS:
        res = {sel: tuple(MS.result(*sel, m) for m in SCORES) for sel in g}
        assert len(set(res.values())) == 1 and None not in res[g[0]], g


def test_best_name_only_moves_up_and_keeps_superavantaj():
    dc, hc = ("Șansă dublă", "X2"), ("Handicap", "{A} (0.5)")
    assert B.best_name({dc: 1.40, hc: 1.43}, dc) == (hc, 1.43)
    assert B.best_name({dc: 1.43, hc: 1.43}, dc) == (dc, 1.43)
    f, h = ("Final", "2"), ("Handicap", "{A} (-0.5)")
    assert B.best_name({f: 1.73, h: 1.67}, h) == (f, 1.73)
    assert B.best_name({f: 1.73, h: 1.80}, f, sa=True) == (f, 1.73)
    assert B.best_name({f: 1.73, h: 1.80}, f) == (h, 1.80)


def test_teams_do_not_swap_on_even_odds():
    p = {("Final", "1"): 2.72, ("Final", "2"): 2.70, (MS.DNB, "Sassuolo"): 1.87, (MS.DNB, "Genoa"): 1.88}
    assert MS.teams(p, "US Sassuolo") == ("Sassuolo", "Genoa")
    assert MS.teams(p) is None
    p[("Final", "1")] = 1.5
    assert MS.teams(p) == ("Sassuolo", "Genoa")
