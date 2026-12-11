from betpredict.robot.engine import ev_prob
from betpredict.softwarn import drain, soft


def test_ev_prob_pulls_toward_market():
    # modelul zice 60%, piața fără marjă 45%: EV-ul folosește mult mai aproape de piață
    q = ev_prob(0.60, 0.45, 2.10)
    assert 0.45 < q < 0.50
    assert q * 2.10 - 1 < 0.60 * 2.10 - 1
    # fără piață: cota Superbet fără marja obișnuită (1/(2.0·1.06) ≈ 0.472)
    assert 0.47 < ev_prob(0.60, None, 2.0) < 0.52
    # fără nimic: probabilitatea rămâne
    assert ev_prob(0.6, None, None) == 0.6


def test_soft_warnings_are_collected_once():
    drain()
    soft("pas", ValueError("x"))
    w = drain()
    assert w == [{"step": "pas", "error": "ValueError: x"}]
    assert drain() == []
