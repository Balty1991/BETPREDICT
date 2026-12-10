from betpredict.experimental import supersocial as S


def test_q_markets_settle_and_price_consistently():
    assert S.q_won("Q:1X&U35", 2, 1) and not S.q_won("Q:1X&U35", 2, 2)
    assert S.q_won("Q:X|O25", 0, 0) and S.q_won("Q:1|O25", 0, 3) and not S.q_won("Q:2|U25", 2, 1)
    assert S.q_won("Q:NE2", 2, 1) and not S.q_won("Q:NE2", 2, 2)
    assert S.MARKETS[("1X2 sau Total goluri (2.5)", "1 sau Peste 2.5")] == "Q:1|O25"
    assert S.label("Q:1|O25") == "1X2 sau Total goluri (2.5): 1 sau Peste 2.5"
    p = S.main_p(1.4, 1.1)
    assert abs(p["Q:1X&O25"] + p["Q:2&O25"] - p["O25"]) < 1e-6
    assert p["Q:1|O25"] >= max(p["M1"], p["O25"])
    assert S.won("Q:12&GG", {"fthg": 2, "ftag": 1}) and not S.won("Q:12&GG", {"fthg": 1, "ftag": 1})
