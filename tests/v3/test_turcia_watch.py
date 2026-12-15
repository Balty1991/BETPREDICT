"""Logare prospectivă Süper Lig (favorite în deplasare): filtrul de favorit, no-vig, potrivirea ligii,
colectarea idempotentă și decontarea — regula înghețată din cercetarea val-200 (ext-turcia).
Doar măsurare: niciun bilet nu e atins."""

import json
from datetime import datetime, timezone

from betpredict.builder.turcia_watch import (collect, doc, is_away_favorite, is_big3, is_super_lig,
                                             no_vig_away, settle)
from betpredict.store import connect, init_db

T0 = datetime(2026, 12, 19, 12, 0, tzinfo=timezone.utc)   # înainte de meciuri
T1 = datetime(2026, 12, 21, 12, 0, tzinfo=timezone.utc)   # după meciuri
KO = "2026-12-20T17:00:00Z"


def _db(tmp_path):
    conn = connect(tmp_path / "t.db")
    init_db(conn)
    return conn


def _league(conn, lid, name):
    conn.execute("INSERT OR IGNORE INTO league(id, name) VALUES (?,?)", (lid, name))


def _match(conn, mid, league_id, ko=KO, home="Gaziantep FK", away="Beşiktaş JK", status="notstarted"):
    conn.execute(
        "INSERT INTO match(id, league_id, kickoff_utc, home_name, away_name, status) VALUES (?,?,?,?,?,?)",
        (mid, league_id, ko, home, away, status))


def _offer(conn, mid, oh, od, oa):
    for outcome, price in (("1", oh), ("X", od), ("2", oa)):
        conn.execute(
            "INSERT INTO sb_offer(match_id, market_name, outcome, price, observed_at) VALUES (?, 'Final', ?, ?, ?)",
            (mid, outcome, price, "2026-12-19T10:00:00Z"))


def test_filtru_favorit_in_deplasare():
    assert is_away_favorite(5.2, 1.53)          # Gaziantep – Beşiktaş, oferta reală din 14.12
    assert not is_away_favorite(5.2, 2.10)      # banda e [1,00, 2,10): 2,10 e exclus
    assert is_away_favorite(5.2, 2.09)
    assert not is_away_favorite(1.90, 2.05)     # sub 2,10, dar gazda e favorită
    assert not is_away_favorite(1.50, 1.50)     # egalitate: oaspetele nu e favorit
    assert not is_away_favorite(None, 1.50)
    assert not is_away_favorite(5.2, None)
    assert not is_away_favorite(5.2, 1.0)       # cotă invalidă


def test_no_vig_away():
    p = no_vig_away(5.2, 4.4, 1.53)
    assert p is not None and abs(p - 0.6090) < 0.001
    assert no_vig_away(5.2, None, 1.53) is None
    assert no_vig_away(5.2, 4.4, 1.0) is None


def test_potrivire_liga_robusta():
    assert is_super_lig("Trendyol Super Lig")        # numele real din baza de producție
    assert is_super_lig("Süper Lig")
    assert is_super_lig("Turkish Super Lig")
    assert not is_super_lig("Stoiximan Super League")  # Grecia
    assert not is_super_lig("Chinese Super League")
    assert not is_super_lig("Women's Super League")
    assert not is_super_lig("Superliga")               # Danemarca / România
    assert not is_super_lig("Ziraat Turkiye Kupasi")   # cupa Turciei, nu liga
    assert not is_super_lig(None)


def test_big3():
    assert is_big3("Beşiktaş JK")
    assert is_big3("Fenerbahçe")
    assert is_big3("Galatasaray")
    assert not is_big3("Trabzonspor")
    assert not is_big3(None)


def test_colectare_selectiva_si_idempotenta(tmp_path):
    conn = _db(tmp_path)
    _league(conn, 11, "Trendyol Super Lig")
    _league(conn, 24, "Stoiximan Super League")
    _match(conn, 1, 11)                                        # favorit în deplasare, big-3 → DA
    _offer(conn, 1, 5.2, 4.4, 1.53)
    _match(conn, 2, 11, home="Fenerbahçe", away="Konyaspor")   # gazda favorită → NU
    _offer(conn, 2, 1.45, 4.6, 6.5)
    _match(conn, 3, 24, home="Volos NPS", away="Panathinaikos")  # Grecia, oaspete favorit → NU (altă ligă)
    _offer(conn, 3, 5.0, 3.6, 1.65)
    _match(conn, 4, 11, home="Samsunspor", away="Galatasaray")  # cotă oaspete ≥ 2,10 → NU
    _offer(conn, 4, 3.4, 3.3, 2.15)
    conn.execute(
        "INSERT INTO prediction(match_id, market, line, period, selection, odds_shown, odds_source, "
        "reasons_json, model_version, created_at) VALUES (1, '1x2', 0, 'FT', 'AWAY', 1.53, 'superbet', ?, "
        "'robot-v2', '2026-12-19T10:00:00Z')",
        (json.dumps({"odds_alt": {"superbet": 1.53, "pinnacle": 1.59}}),))
    conn.commit()

    assert collect(conn, T0) == {"colectate": 1}
    row = conn.execute("SELECT * FROM turcia_watch").fetchone()
    assert row["match_id"] == 1 and row["status"] == "pending"
    assert row["odds_away"] == 1.53 and row["odds_home"] == 5.2 and row["odds_draw"] == 4.4
    assert abs(row["p_novig_away"] - 0.6090) < 0.001
    assert row["odds_pinnacle_away"] == 1.59
    assert row["big3_away"] == 1
    # idempotent: a doua colectare nu dublează și nu rescrie cota
    assert collect(conn, T0) == {"colectate": 0}
    assert conn.execute("SELECT COUNT(*) FROM turcia_watch").fetchone()[0] == 1


def _db_cu_selectie(tmp_path):
    conn = _db(tmp_path)
    _league(conn, 11, "Trendyol Super Lig")
    _match(conn, 1, 11)
    _offer(conn, 1, 5.2, 4.4, 1.53)
    conn.commit()
    assert collect(conn, T0) == {"colectate": 1}
    return conn


def test_decontare_castig_si_pierdere(tmp_path):
    conn = _db_cu_selectie(tmp_path)
    conn.execute("UPDATE match SET status='finished', ft_home=0, ft_away=2 WHERE id=1")
    conn.commit()
    assert settle(conn, T1) == {"decontate": 1}
    row = conn.execute("SELECT status, profit_1u FROM turcia_watch WHERE match_id=1").fetchone()
    assert row["status"] == "won" and abs(row["profit_1u"] - 0.53) < 1e-9

    conn2 = connect(tmp_path / "b.db")
    init_db(conn2)
    _league(conn2, 11, "Trendyol Super Lig")
    _match(conn2, 1, 11)
    _offer(conn2, 1, 5.2, 4.4, 1.53)
    conn2.commit()
    assert collect(conn2, T0) == {"colectate": 1}
    conn2.execute("UPDATE match SET status='finished', ft_home=1, ft_away=0 WHERE id=1")
    conn2.commit()
    assert settle(conn2, T1) == {"decontate": 1}
    row = conn2.execute("SELECT status, profit_1u FROM turcia_watch WHERE match_id=1").fetchone()
    assert row["status"] == "lost" and row["profit_1u"] == -1.0


def test_decontare_void_anulat_si_amanat(tmp_path):
    conn = _db(tmp_path)
    _league(conn, 11, "Trendyol Super Lig")
    _match(conn, 1, 11)                                        # anulat → void imediat
    _offer(conn, 1, 5.2, 4.4, 1.53)
    _match(conn, 2, 11, home="Trabzonspor", away="Galatasaray")  # amânat
    _offer(conn, 2, 4.8, 4.2, 1.60)
    conn.commit()
    assert collect(conn, T0) == {"colectate": 2}
    conn.execute("UPDATE match SET status='canceled' WHERE id=1")
    conn.execute("UPDATE match SET status='postponed' WHERE id=2")
    conn.commit()
    # la 24 h de la start: anulatul e void, amânatul rămâne în așteptare (regula de 48 h)
    settle(conn, datetime(2026, 12, 21, 17, 0, tzinfo=timezone.utc))
    st = dict(conn.execute("SELECT match_id, status FROM turcia_watch").fetchall())
    assert st[1] == "void" and st[2] == "pending"
    # după 48 h: și amânatul devine void
    settle(conn, datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc))
    st = dict(conn.execute("SELECT match_id, status FROM turcia_watch").fetchall())
    assert st[2] == "void"
    assert conn.execute("SELECT profit_1u FROM turcia_watch WHERE match_id=1").fetchone()[0] == 0.0


def test_doc_statistici(tmp_path):
    conn = _db_cu_selectie(tmp_path)
    conn.execute("UPDATE match SET status='finished', ft_home=0, ft_away=2 WHERE id=1")
    conn.commit()
    settle(conn, T1)
    d = doc(conn, T1)
    assert d["total"]["n"] == 1 and d["total"]["castigate"] == 1 and d["total"]["pierdute"] == 0
    assert abs(d["total"]["roi"] - 0.53) < 1e-9
    assert d["total"]["asteptate_no_vig"] == 0.61
    assert d["big3_oaspete"]["n"] == 1
    assert d["in_joc"] == [] and len(d["decontate_recent"]) == 1
    assert d["citire"]["gata"] is False and d["citire"]["promovare"] is None
    assert d["citire"]["n_necesar"] == 200
