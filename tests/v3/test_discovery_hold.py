"""Santinelă HOLD (restaurată la 15.12.2026): cheile de cartonașe și handicapuri deblocate la colectare
pe 14.12.2026 NU au voie să ajungă active și nu intră în bilete până la citirea din ianuarie 2027
(decizia lui Alin). Blocul original din c9fa2e13 fusese șters accidental în 83941f61; testul ăsta
păzește să nu se mai întâmple."""

import sqlite3

from betpredict.builder import discovery
from betpredict.builder.discovery import _held


def test_held_recunoaste_cheile_de_cartonase_si_handicap():
    for key in ("YC35", "YC45", "YCU45", "YCU55", "BOTH15", "HY15", "AY15", "HY25", "AY25"):
        assert _held(key), key
    assert _held("SB:Handicap asiatic|Gazde -1.5")
    assert _held("SB:Total cartonașe|Peste 4.5")
    assert _held("SB:Total cartonase|Sub 5.5")


def test_held_lasa_restul_in_pace():
    assert not _held("SB:Total goluri asiatice|Sub 3.75")
    assert not _held("SB:Total goluri|Sub 2.5")
    assert not _held("O25")
    assert not _held("H1U15")


def _conn_cu_active(*keys):
    conn = sqlite3.connect(":memory:")
    discovery._ensure(conn)
    for key in keys:
        conn.execute(
            "INSERT INTO rec_discovery (key, band_lo, band_hi, status, since) VALUES (?,?,?,?,?)",
            (key, 1.25, 1.45, "activ", "2026-12-14T00:00:00Z"))
    return conn


def test_active_sb_exclude_cheile_hold():
    conn = _conn_cu_active("SB:Total cartonașe|Peste 4.5", "SB:Handicap|Gazde -1", "SB:Total goluri|Sub 2.5")
    act = discovery.active_sb(conn)
    assert "SB:Total goluri|Sub 2.5" in act
    assert "SB:Total cartonașe|Peste 4.5" not in act
    assert "SB:Handicap|Gazde -1" not in act


def test_active_specs_exclude_cheile_hold():
    from betpredict.experimental import supersocial as SS

    libere = [k for k in SS.MARKETS.values() if not _held(k) and k not in discovery.MANUAL_OFF]
    assert libere, "MARKETS nu are nicio cheie liberă pentru test"
    conn = _conn_cu_active("YC45", libere[0])
    specs = discovery.active_specs(conn)
    chei_spec = {v[1] for v in specs.values()}
    assert "YC45" not in chei_spec
    assert libere[0] in chei_spec
