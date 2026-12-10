import { useEffect, useMemo, useState } from 'react';
import { Bot, Wand2, Target, CalendarRange, Layers, SlidersHorizontal } from 'lucide-react';
import { Link } from 'react-router';
import { useDays } from '@/lib/hooks';
import { useStore } from '@/lib/store';
import { buildPool, beamSearch, makeTicket, logitBlend, HONEST_MODEL_WEIGHT, type Candidate } from '@/lib/robot';
import { isLostTicket } from '@/lib/board';
import { addDays, todayRo } from '@/lib/format';
import { TicketCard } from './TicketCard';
import type { Match, Prediction, Ticket } from '@/lib/types';
import { getJSON } from '@/lib/fetcher';

/** Opțiunile generatorului, pe secțiuni. `robot`: predicțiile Robotului principal; `keys`: selecțiile Stil (oferta Superbet). */
type Opt = { id: string; label: string; robot?: (p: Prediction) => boolean; keys?: string[] };
const ou = (sel: 'OVER' | 'UNDER', line: number) => (p: Prediction) => p.market === 'over_under' && p.selection === sel && Number(p.line) === line;
const SECTIONS: Array<{ title: string; opts: Opt[] }> = [
  { title: '⭐ Analiza Robotului', opts: [
    { id: 'rec', label: 'Recomandate (din analiză, șanse corectate)' },
  ] },
  { title: 'Gol + cornere', opts: [
    { id: 'g05c65', label: 'Peste 0,5 goluri + Peste 6,5 cornere', keys: ['BB_G05_C65'] },
    { id: 'g05c75', label: 'Peste 0,5 goluri + Peste 7,5 cornere', keys: ['BB_G05_C75'] },
    { id: 'g05c85', label: 'Peste 0,5 goluri + Peste 8,5 cornere', keys: ['BB_G05_C85'] },
    { id: 'g15c65', label: 'Peste 1,5 goluri + Peste 6,5 cornere', keys: ['BB_G15_C65'] },
    { id: 'g15c75', label: 'Peste 1,5 goluri + Peste 7,5 cornere', keys: ['BB_G15_C75'] },
    { id: 'g15c85', label: 'Peste 1,5 goluri + Peste 8,5 cornere', keys: ['BB_G15_C85'] },
  ] },
  { title: 'Rezultat', opts: [
    { id: 'h1', label: 'Victorie gazde (1)', robot: (p) => p.market === '1x2' && p.selection === 'HOME', keys: ['M1'] },
    { id: 'a2', label: 'Victorie oaspeți (2)', robot: (p) => p.market === '1x2' && p.selection === 'AWAY', keys: ['M2'] },
    { id: 'dc1x', label: 'Șansă dublă 1X', robot: (p) => p.market === 'double_chance' && p.selection === '1X', keys: ['DC1X'] },
    { id: 'dc12', label: 'Șansă dublă 12', robot: (p) => p.market === 'double_chance' && p.selection === '12', keys: ['DC12'] },
    { id: 'dcx2', label: 'Șansă dublă X2', robot: (p) => p.market === 'double_chance' && p.selection === 'X2', keys: ['DCX2'] },
    { id: 'dnbh', label: 'Egal = returnat · gazde', robot: (p) => p.market === 'draw_no_bet' && p.selection === 'HOME' },
    { id: 'dnba', label: 'Egal = returnat · oaspeți', robot: (p) => p.market === 'draw_no_bet' && p.selection === 'AWAY' },
  ] },
  { title: 'Goluri în meci · Peste', opts: [
    { id: 'o05', label: 'Peste 0.5', keys: ['O05'] },
    { id: 'o15', label: 'Peste 1.5', robot: ou('OVER', 1.5), keys: ['O15'] },
    { id: 'o25', label: 'Peste 2.5', robot: ou('OVER', 2.5), keys: ['O25'] },
    { id: 'o35', label: 'Peste 3.5', robot: ou('OVER', 3.5), keys: ['O35'] },
  ] },
  { title: 'Goluri în meci · Sub', opts: [
    { id: 'u15', label: 'Sub 1.5', robot: ou('UNDER', 1.5), keys: ['U15'] },
    { id: 'u25', label: 'Sub 2.5', robot: ou('UNDER', 2.5), keys: ['U25'] },
    { id: 'u35', label: 'Sub 3.5', robot: ou('UNDER', 3.5), keys: ['U35'] },
    { id: 'u45', label: 'Sub 4.5', robot: ou('UNDER', 4.5), keys: ['U45'] },
    { id: 'u55', label: 'Sub 5.5', keys: ['U55'] },
  ] },
  { title: 'Ambele marchează', opts: [
    { id: 'gg', label: 'GG (Da)', robot: (p) => p.market === 'btts' && p.selection === 'YES', keys: ['GG'] },
    { id: 'ng', label: 'GG (Nu)', robot: (p) => p.market === 'btts' && p.selection === 'NO', keys: ['GGN'] },
    { id: 'ggo25', label: 'GG sau Peste 2.5', keys: ['GGO25'] },
    { id: 'dcx2o15', label: 'X2 & Peste 1.5', keys: ['DCX2_O15'] },
    { id: 'dc1xo15', label: '1X & Peste 1.5', keys: ['DC1X_O15'] },
    { id: 'dc12o15', label: '12 & Peste 1.5', keys: ['DC12_O15'] },
    { id: 'dcu35', label: 'Șansă dublă & Sub 3.5', keys: ['DC1X_U35', 'DCX2_U35', 'DC12_U35'] },
    { id: 'dcu45', label: 'Șansă dublă & Sub 4.5', keys: ['DC1X_U45', 'DCX2_U45', 'DC12_U45'] },
  ] },
  { title: 'Rezultat & goluri', opts: [
    { id: 'qdco25', label: 'Șansă dublă & Peste 2.5', keys: ['Q:1X&O25', 'Q:X2&O25', 'Q:12&O25'] },
    { id: 'qdco35', label: 'Șansă dublă & Peste 3.5', keys: ['Q:1X&O35', 'Q:X2&O35', 'Q:12&O35'] },
    { id: 'qdcu25', label: 'Șansă dublă & Sub 2.5', keys: ['Q:1X&U25', 'Q:X2&U25', 'Q:12&U25'] },
    { id: 'qwo15', label: '1 sau 2 & Peste 1.5', keys: ['Q:1&O15', 'Q:2&O15'] },
    { id: 'qwo25', label: '1 sau 2 & Peste 2.5', keys: ['Q:1&O25', 'Q:2&O25'] },
    { id: 'qwo35', label: '1 sau 2 & Peste 3.5', keys: ['Q:1&O35', 'Q:2&O35'] },
    { id: 'qwu35', label: '1 sau 2 & Sub 3.5', keys: ['Q:1&U35', 'Q:2&U35'] },
    { id: 'qwu45', label: '1 sau 2 & Sub 4.5', keys: ['Q:1&U45', 'Q:2&U45'] },
  ] },
  { title: 'Combinații cu GG', opts: [
    { id: 'qdcgg', label: 'Șansă dublă & GG', keys: ['Q:1X&GG', 'Q:X2&GG', 'Q:12&GG'] },
    { id: 'qdcng', label: 'Șansă dublă & GG Nu', keys: ['Q:1X&NG', 'Q:X2&NG', 'Q:12&NG'] },
    { id: 'qwgg', label: '1 sau 2 & GG', keys: ['Q:1&GG', 'Q:2&GG'] },
    { id: 'qwng', label: '1 sau 2 & GG Nu', keys: ['Q:1&NG', 'Q:2&NG'] },
    { id: 'qggo25', label: 'GG & Peste 2.5', keys: ['Q:GG&O25', 'Q:O25&GG'] },
    { id: 'qggo35', label: 'GG & Peste 3.5', keys: ['Q:GG&O35', 'Q:O35&GG'] },
    { id: 'qggu45', label: 'GG & Sub 4.5', keys: ['Q:U45&GG'] },
    { id: 'qngu25', label: 'GG Nu & Sub 2.5', keys: ['Q:NG&U25', 'Q:U25&NG'] },
    { id: 'qngu35', label: 'GG Nu & Sub 3.5', keys: ['Q:NG&U35', 'Q:U35&NG'] },
    { id: 'qngu45', label: 'GG Nu & Sub 4.5', keys: ['Q:U45&NG'] },
    { id: 'qggo35or', label: 'GG sau Peste 3.5', keys: ['Q:GG|O35'] },
    { id: 'qggx', label: 'GG sau Egal', keys: ['Q:GG|X'] },
    { id: 'qne2', label: 'Nu marchează amândouă 2+', keys: ['Q:NE2'] },
  ] },
  { title: 'Rezultat sau goluri (acoperire)', opts: [
    { id: 'qwor15', label: '1/X/2 sau Peste 1.5', keys: ['Q:1|O15', 'Q:X|O15', 'Q:2|O15'] },
    { id: 'qwor25', label: '1/X/2 sau Peste 2.5', keys: ['Q:1|O25', 'Q:X|O25', 'Q:2|O25'] },
    { id: 'qwor35', label: '1/X/2 sau Peste 3.5', keys: ['Q:1|O35', 'Q:X|O35', 'Q:2|O35'] },
    { id: 'qwur25', label: '1/X/2 sau Sub 2.5', keys: ['Q:1|U25', 'Q:X|U25', 'Q:2|U25'] },
    { id: 'qwur35', label: '1/X/2 sau Sub 3.5', keys: ['Q:1|U35', 'Q:X|U35', 'Q:2|U35'] },
    { id: 'qwur45', label: '1/X/2 sau Sub 4.5', keys: ['Q:1|U45', 'Q:X|U45', 'Q:2|U45'] },
    { id: 'qxu', label: 'Egal sau Sub 2.5 / 3.5 / 4.5', keys: ['Q:U25|X', 'Q:U35|X', 'Q:U45|X'] },
    { id: 'qxo', label: 'Egal sau Peste 1.5 / 2.5', keys: ['Q:O15|X', 'Q:O25|X'] },
  ] },
  { title: 'Intervale goluri', opts: [
    { id: 'g12', label: '1–2 goluri', keys: ['G12'] },
    { id: 'g13', label: '1–3 goluri', keys: ['G13'] },
    { id: 'g14', label: '1–4 goluri', keys: ['G14'] },
    { id: 'g15', label: '1–5 goluri', keys: ['G15'] },
    { id: 'g23', label: '2–3 goluri', keys: ['G23'] },
    { id: 'g24', label: '2–4 goluri', keys: ['G24'] },
    { id: 'g25', label: '2–5 goluri', keys: ['G25'] },
    { id: 'g26', label: '2–6 goluri', keys: ['G26'] },
    { id: 'g34', label: '3–4 goluri', keys: ['G34'] },
    { id: 'g35', label: '3–5 goluri', keys: ['G35'] },
    { id: 'g36', label: '3–6 goluri', keys: ['G36'] },
    { id: 'g45', label: '4–5 goluri', keys: ['G45'] },
    { id: 'g46', label: '4–6 goluri', keys: ['G46'] },
  ] },
  { title: 'Goluri pe echipă', opts: [
    { id: 'o05t', label: 'Echipa marchează (Peste 0.5)', keys: ['HO05', 'AO05'] },
    { id: 'o15t', label: 'Echipa Peste 1.5', keys: ['HO15', 'AO15'] },
    { id: 'g13t', label: 'Echipa 1–3 goluri', keys: ['HG13', 'AG13'] },
  ] },
  { title: 'Bet Builder', opts: [
    { id: 'bb14', label: 'Echipa 1–4 & R1 Sub 4.5', keys: ['BB_HG14_U45', 'BB_AG14_U45'] },
    { id: 'bb13', label: 'Echipa 1–3 & R1 Sub 3.5', keys: ['BB_HG13_U35', 'BB_AG13_U35'] },
    { id: 'bbh13', label: '1–3 în fiecare repriză & Peste 1.5', keys: ['BB_H13x2_O15'] },
    { id: 'bbc', label: 'Cornere Peste 6.5 & Sub 14.5', keys: ['BB_C65_U145'] },
    { id: 'bbh1c', label: 'R1 cornere 3–6', keys: ['BB_H1C25_U65'] },
  ] },
  { title: 'Reprize', opts: [
    { id: 'r1r2', label: 'Gol în ambele reprize', keys: ['R1R2'] },
    { id: 'h13x2', label: '1–3 goluri în fiecare repriză', keys: ['H13x2'] },
    { id: 'h1o05', label: 'R1 Peste 0.5', keys: ['H1O05'] },
    { id: 'h1o15', label: 'R1 Peste 1.5', keys: ['H1O15'] },
    { id: 'h1o25', label: 'R1 Peste 2.5', keys: ['H1O25'] },
    { id: 'h1u15', label: 'R1 Sub 1.5', keys: ['H1U15'] },
    { id: 'h1u25', label: 'R1 Sub 2.5', keys: ['H1U25'] },
    { id: 'h2g13', label: 'R2 1–3 goluri', keys: ['H2G13'] },
    { id: 'h2g12', label: 'R2 1–2 goluri', keys: ['H2G12'] },
    { id: 'h2g23', label: 'R2 2–3 goluri', keys: ['H2G23'] },
    { id: 'h2o05', label: 'R2 Peste 0.5', keys: ['H2O05'] },
    { id: 'h2o15', label: 'R2 Peste 1.5', keys: ['H2O15'] },
    { id: 'h2u15', label: 'R2 Sub 1.5', keys: ['H2U15'] },
    { id: 'h2u25', label: 'R2 Sub 2.5', keys: ['H2U25'] },
    { id: 'r1o15', label: 'R1 Peste 0.5 & meci Peste 1.5', keys: ['R1O15'] },
    { id: 'r1o25', label: 'R1 Peste 0.5 & meci Peste 2.5', keys: ['R1O25'] },
  ] },
  { title: 'Cornere', opts: [
    { id: 'c65', label: 'Peste 6.5', keys: ['C65'] },
    { id: 'c75', label: 'Peste 7.5', keys: ['C75'] },
    { id: 'c85', label: 'Peste 8.5', keys: ['C85'] },
    { id: 'c95', label: 'Peste 9.5', keys: ['C95'] },
    { id: 'c105', label: 'Peste 10.5', keys: ['C105'] },
    { id: 'c115', label: 'Peste 11.5', keys: ['C115'] },
    { id: 'c125', label: 'Peste 12.5', keys: ['C125'] },
    { id: 'cu75', label: 'Sub 7.5', keys: ['CU75'] },
    { id: 'cu85', label: 'Sub 8.5', keys: ['CU85'] },
    { id: 'cu95', label: 'Sub 9.5', keys: ['CU95'] },
    { id: 'cu105', label: 'Sub 10.5', keys: ['CU105'] },
    { id: 'cu115', label: 'Sub 11.5', keys: ['CU115'] },
    { id: 'cu125', label: 'Sub 12.5', keys: ['CU125'] },
    { id: 'cu145', label: 'Sub 14.5', keys: ['CU145'] },
    { id: 'ec15', label: 'Fiecare echipă peste 1.5', keys: ['EC15'] },
    { id: 'ec25', label: 'Fiecare echipă peste 2.5', keys: ['EC25'] },
    { id: 'ec35', label: 'Fiecare echipă peste 3.5', keys: ['EC35'] },
    { id: 'ec45', label: 'Fiecare echipă peste 4.5', keys: ['EC45'] },
  ] },
  { title: 'Cornere prima repriză', opts: [
    { id: 'h1c25', label: 'R1 Peste 2.5', keys: ['H1C25'] },
    { id: 'h1c35', label: 'R1 Peste 3.5', keys: ['H1C35'] },
    { id: 'h1u65', label: 'R1 Sub 6.5', keys: ['H1U65'] },
    { id: 'h1cint', label: 'R1 interval (<5, 5–6, 7+)', keys: ['H1CLT5', 'H1C56', 'H1C7P'] },
  ] },
  { title: 'Cartonașe', opts: [
    { id: 'yc35', label: 'Peste 3.5', keys: ['YC35'] },
    { id: 'yc45', label: 'Peste 4.5', keys: ['YC45'] },
    { id: 'ycu45', label: 'Sub 4.5', keys: ['YCU45'] },
    { id: 'ycu55', label: 'Sub 5.5', keys: ['YCU55'] },
    { id: 'both15', label: 'Ambele echipe 2+', keys: ['BOTH15'] },
    { id: 'yteam', label: 'Pe echipă (Peste 1.5 / 2.5)', keys: ['HY15', 'AY15', 'HY25', 'AY25'] },
  ] },
];
const OPTS = SECTIONS.flatMap((x) => x.opts);
type Pick = { market: string; outcome: string; ref?: string };
type GenRow = { m: number; k: string; g: string; p: number; o: number; e?: 1; pk?: Pick; bp?: Pick[]; bs?: string[] };
type GenDoc = { labels: Record<string, string>; rows: GenRow[]; measured?: { key: string; n: number; hit: number; note: string } };
const MEASURED_KEY = 'BB_G05_C75';
const MEASURED_HIT = 0.746;
/** Piețele Superbet discutate, puse în față. Restul rămân în catalog. Doar combinația de sus e măsurată. */
const HOT = ['g05c65', 'g05c75', 'g05c85', 'g15c65', 'g15c75', 'g15c85', 'o15', 'h1o05', 'g13', 'ec15', 'ec25', 'ec35', 'ec45', 'c65', 'c75', 'c85', 'dc1x', 'dc12', 'dcx2', 'dc1xo15', 'dc12o15', 'gg', 'h2g13', 'r1r2', 'ycu55'];

/** Selecțiile Stil ca selecții de generator (șansa realistă publicată de Robot, cota Superbet). */
function stilPool(doc: GenDoc, matches: Map<number, Match>, keys: Set<string>, minOdds: number): Candidate[] {
  const now = Date.now();
  const out: Candidate[] = [];
  for (const r of doc.rows) {
    if (!keys.has(r.k) || r.o < minOdds) continue;
    const m = matches.get(r.m);
    if (!m || m.status !== 'notstarted' || Date.parse(m.kickoff_utc) < now + 5 * 60 * 1000) continue;
    const p = { id: `ss-${r.m}-${r.k}`, match_id: r.m, market: 'ss', line: null, selection: r.k, label: doc.labels[r.k] ?? r.k, p: r.p,
      odds: r.o, p_market: null, grade: null, market_healthy: true, reasons: ['Stil Supersocial: șansa realistă, după rezultatele reale pe piață'],
      sb_pick: r.pk ?? null, bb_picks: r.bp ?? null, bb_steps: r.bs ?? null } as unknown as Prediction;
    out.push({ m, p, odds: r.o, pAdj: r.p, lo: Math.log(r.o), lp: Math.log(r.p), estimated: !!r.e });
  }
  return out;
}

type RecRow = { match_id: number; kickoff_utc: string; label: string; odds: number; p: number; kind: string; why: string;
  market?: string; sel?: string; line?: number | null; intl?: boolean; night?: boolean };
/** Selecțiile recomandate (Predicții › Top): aceleași ca pe biletele Robotului, cu șansa corectată pe cotele de închidere.
 *  Doar piețele care se decontează în aplicație (Stil, 1X2, Peste/Sub, GG); fără internaționale și meciuri de noapte. */
function recPool(rows: RecRow[], matches: Map<number, Match>): Candidate[] {
  const now = Date.now();
  const out: Candidate[] = [];
  for (const r of rows) {
    if (!r.market || !r.sel || !['ss', '1x2', 'over_under', 'btts', 'double_chance'].includes(r.market) || r.intl || r.night) continue;
    const m = matches.get(r.match_id);
    if (!m || m.status !== 'notstarted' || Date.parse(m.kickoff_utc) < now + 5 * 60 * 1000) continue;
    const p = { id: `rec-${r.match_id}-${r.market}-${r.sel}`, match_id: r.match_id, market: r.market, line: r.line ?? (r.market === 'over_under' ? 1.5 : null),
      selection: r.sel, label: r.label, p: r.p, odds: r.odds, p_market: 1 / r.odds, grade: null, market_healthy: true, odds_source: 'superbet',
      reasons: [r.why || 'Piață recomandată de Robot'] } as unknown as Prediction;
    out.push({ m, p, odds: r.odds, pAdj: r.p, lo: Math.log(r.odds), lp: Math.log(r.p), estimated: false });
  }
  return out;
}

/** Două meciuri din combinația măsurată, ligi diferite, fiecare 1,40–1,70, produs 1,85–2,20. Altfel un singur meci deja în bandă. */
function cornerPair(pool: Candidate[], ban: Set<number>): Candidate[] | null {
  const free = pool.filter((c) => !ban.has(c.m.id) && c.p.selection === MEASURED_KEY);
  const band = free.filter((c) => c.odds >= 1.4 && c.odds <= 1.7).sort((a, b) => b.pAdj - a.pAdj).slice(0, 20);
  let best: { legs: Candidate[]; p: number; dist: number } | null = null;
  for (let i = 0; i < band.length; i++) {
    for (let j = i + 1; j < band.length; j++) {
      const a = band[i], b = band[j];
      if (a.m.league.name && a.m.league.name === b.m.league.name) continue;
      const odds = a.odds * b.odds;
      if (odds < 1.85 || odds > 2.2) continue;
      const p = a.pAdj * b.pAdj;
      const dist = Math.abs(odds - 2);
      if (!best || p > best.p + 1e-9 || (Math.abs(p - best.p) < 1e-9 && dist < best.dist)) best = { legs: [a, b], p, dist };
    }
  }
  if (best) return best.legs;
  const single = free.filter((c) => c.odds >= 1.85 && c.odds <= 2.2).sort((a, b) => b.pAdj - a.pAdj || Math.abs(a.odds - 2) - Math.abs(b.odds - 2))[0];
  return single ? [single] : null;
}

type RecDay = { date: string; markets?: Array<{ key: string; won: number; lost: number; pending: number }> };
function windowRec(days: RecDay[] | null, from: string) {
  if (!days) return null;
  let won = 0, lost = 0, pending = 0;
  for (const d of days) {
    if (d.date < from) continue;
    const m = d.markets?.find((x) => x.key === 'BB_G05_C75');
    if (!m) continue;
    won += m.won || 0;
    lost += m.lost || 0;
    pending += m.pending || 0;
  }
  const settled = won + lost;
  return { won, lost, pending, settled, hit: settled ? won / settled : null };
}

function recBit(label: string, w: ReturnType<typeof windowRec>) {
  if (!w) return `${label}: se încarcă`;
  if (!w.settled && !w.pending) return `${label}: niciuna decontată`;
  const hit = w.hit == null ? '' : `, ${Math.round(w.hit * 100)}%`;
  const pend = w.pending ? `, ${w.pending} în joc` : '';
  return `${label}: ${w.won} câștigate, ${w.lost} pierdute${hit}${pend}`;
}

function RecentMeasured({ recent }: { recent: { w7: ReturnType<typeof windowRec>; w30: ReturnType<typeof windowRec> } }) {
  return (
    <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
      {recBit('Ultimele 7 zile', recent.w7)}. {recBit('Ultimele 30', recent.w30)}. Arhiva veche, 354 de meciuri la 75%, nu e săptămâna asta.
    </p>
  );
}

/** Generatorul. Mecanismul de bilete e același; metodele și piețele sunt deasupra. */
export function ManualGenerator({ date }: { date: string }) {
  return (
    <section className="gstudio" aria-label="Generator">
      <header className="tk-hero fade-up mb-4">
        <div className="tk-hero-glow" aria-hidden />
        <div className="relative flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="eyebrow">Superbet · bilet la comandă</div>
            <h1 className="font-display text-[34px] font-black leading-none tracking-tight">Generator</h1>
          </div>
          <span className="sec-icon" style={{ '--acc': 'var(--glow-1)' } as React.CSSProperties}><Wand2 className="h-5 w-5" /></span>
        </div>
        <p className="relative mt-2 text-[12.5px] leading-snug text-muted-foreground">Alegi cota, meciurile și piețele; Robotul caută cea mai mare șansă la ținta ta.</p>
        <div className="relative mt-3 flex flex-wrap gap-1.5">
          {['1–3 variante', 'meciuri fără repetare', 'SuperBonus calculat', 'peste 100 de piețe'].map((x) => (
            <span key={x} className="rounded-full bg-background/40 px-2.5 py-1 text-[10.5px] font-bold text-muted-foreground shadow-[inset_0_0_0_1px_hsl(var(--glass-border))]">{x}</span>
          ))}
        </div>
      </header>
      <GeneratorBody date={date} />
    </section>
  );
}

/** Câmp numeric ușor de scris pe telefon: la atingere se selectează tot, scrii liber (cu virgulă sau punct), valoarea
 *  se verifică și se încadrează în limite doar la ieșirea din câmp sau la „Enter”. */
function NumField({ label, value, min, max, decimals, onCommit }: { label: string; value: number; min: number; max: number; decimals: boolean; onCommit: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    const v = Number(text.replace(',', '.').trim());
    if (text.trim() !== '' && Number.isFinite(v)) onCommit(Math.min(max, Math.max(min, decimals ? Math.round(v * 100) / 100 : Math.round(v))));
    setText(null);
  };
  return (
    <label className="text-xs text-muted-foreground">{label}
      <input type="text" inputMode={decimals ? 'decimal' : 'numeric'} enterKeyHint="done" className="input mt-1"
        value={text ?? String(value)} onFocus={(e) => { setText(String(value)); e.currentTarget.select(); }}
        onChange={(e) => setText(e.target.value.replace(/[^\d.,]/g, ''))} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }} />
    </label>
  );
}

/** Ligile mari (pentru filtrul „doar ligile mari”), după numele din date. */
const TOP = /premier league|laliga|la liga|serie a|bundesliga|ligue 1|eredivisie|primeira|liga portugal|superliga|liga i\b|champions league|europa league|conference league|championship|s[üu]per lig|pro league|scottish premiership/i;
type Rules = { target: number; nMin: number; nMax: number; span: number; minP: number; groups: string[]; oddsLo: number; oddsHi: number;
  valueOnly: boolean; noMine: boolean; leagues: 'all' | 'top'; exclude: string; pick?: string[]; tag?: string;
  posOnly?: boolean; realOnly?: boolean; segOnly?: boolean; hFrom?: number; hTo?: number; variants?: number;
  bandLo?: number; bandHi?: number; rank?: 'p' | 'ev'; share?: number; anaOnly?: boolean };
const DEFAULT_RULES: Rules = { target: 10, nMin: 6, nMax: 9, span: 1, minP: 0.55, groups: ['rec'], oddsLo: 1.25, oddsHi: 1.65,
  valueOnly: false, noMine: false, leagues: 'all', exclude: '', anaOnly: true };
const LAST = 'bp_gen_last_v2', PRESETS = 'bp_gen_presets';
const NO_OFF: ReadonlySet<string> = new Set();
// generatorul are propria „cotă pe selecție”: cota minimă din Setări nu mai scoate pe ascuns selecții de aici
const GEN_MIN_ODDS = 1.05;
// filtrele care pot scoate meciuri, cu numele din pagină (pentru „Ce te blochează”)
const FILTERS: ReadonlyArray<readonly [string, string]> = [
  ['ana', 'Doar meciuri cu analiza Robotului'], ['hours', 'Intervalul de ore'], ['real', 'Doar cotă Superbet reală'],
  ['pos', 'Doar piețe cu ROI pozitiv'], ['seg', 'Doar meciuri potrivite'], ['minP', 'Șansa minimă'], ['odds', 'Cota pe selecție'],
  ['value', 'Doar cu valoare (EV > 0)'], ['mine', 'Fără meciurile mele în joc'], ['leagues', 'Ligile alese / excluse'],
];
/** Regulile vechi (înainte de împărțirea pe variante): „dc”, „1x2”, „dnb” → toate variantele lor. */
const ALIAS: Record<string, string[]> = { dc: ['dc1x', 'dc12', 'dcx2'], '1x2': ['h1', 'x', 'a2'], dnb: ['dnbh', 'dnba'] };
const normGroups = (g: string[]) => [...new Set(g.flatMap((x) => ALIAS[x] ?? [x]))];
/** Reguli gata făcute: predicțiile ≥ 80% pe piețele care au ieșit pe plus (sau pe zero) la cota Superbet (vezi Audit › Tiparul 80%+).
 *  „cu Stil” adaugă selecțiile Stil de 80%+ care au ținut pasul pe istoric (echipa marchează, cornere Peste 6.5 / Sub 14.5,
 *  cartonașe Sub 5.5); cotele lor sunt mici, deci biletul are mai multe selecții. */
const PATTERN80: Rules = { target: 20, nMin: 12, nMax: 26, span: 3, minP: 0.8, groups: ['o15', 'o25', 'dc1x', 'dc12', 'h1', 'dnba'],
  oddsLo: 1.15, oddsHi: 1.6, valueOnly: false, noMine: false, leagues: 'all', exclude: '', tag: 'p80' };
const PATTERN80S: Rules = { ...PATTERN80, nMin: 14, nMax: 30, oddsLo: 1.08, groups: [...PATTERN80.groups, 'o05t', 'c65', 'cu145', 'ycu55'], tag: 'p80s' };
/** Doar meciurile potrivite: selecțiile care cad într-un profil de meci pe plus (Predicții › Meciuri potrivite), din toate piețele. */
const SEGMENTS: Rules = { target: 20, nMin: 3, nMax: 15, span: 3, minP: 0.4, groups: OPTS.map((o) => o.id), oddsLo: 1.1, oddsHi: 3, valueOnly: false,
  noMine: false, leagues: 'all', exclude: '', segOnly: true, tag: 'seg' };
const ODDS100: Rules = { target: 100, nMin: 12, nMax: 16, span: 3, minP: 0.55,
  groups: ['h1', 'a2', 'h2o05', 'h2u25', 'ec25', 'g26', 'h1u25', 'o15', 'c75'],
  oddsLo: 1.15, oddsHi: 1.8, valueOnly: false, noMine: false, leagues: 'all', exclude: '', tag: 'o100' };
/** Cote mari cu marja cea mai mică: aceleași reguli ca Robotul 1000+ (doar cote Superbet reale, fără NG, Sub 1.5/2.5, X2 și victoria
 *  oaspeților — în arhiva BSD 2025–2026 au ieșit sub cotă în ambele jumătăți). Selecțiile cu cea mai mare șansă pentru cota lor. */
const ROBOT1000: Rules = { target: 1000, nMin: 8, nMax: 18, span: 2, minP: 0.45, groups: ['h1', 'dc1x', 'dc12', 'dnbh', 'o15', 'o25', 'o35', 'gg', 'u35',
  // Stil: piețele care au ieșit pe plus la cotele Superbet (R2 1-3, gol în ambele reprize, cartonașe Sub) + combinațiile 1X/12 & Peste 1.5
  'h2g13', 'r1r2', 'ycu45', 'ycu55', 'dc1xo15', 'dc12o15'],
  oddsLo: 1.35, oddsHi: 2.3, valueOnly: false, noMine: false, leagues: 'all', exclude: '', realOnly: true, variants: 10, tag: 'r1000' };
/** Cotă ~2 din combinația măsurată: întâi două picioare 1,40–1,70, apoi un singur meci deja în bandă. */
const CORNER2: Rules = { target: 2, nMin: 1, nMax: 2, span: 2, minP: 0.45, groups: ['g05c75'], oddsLo: 1.35, oddsHi: 2.2,
  valueOnly: false, noMine: false, leagues: 'all', exclude: '', realOnly: true, variants: 3, tag: 'c2', bandLo: 1.85, bandHi: 2.2, rank: 'p', share: 0 };
const CORNER4: Rules = { target: 5, nMin: 4, nMax: 4, span: 3, minP: 0.45, groups: ['g05c75'], oddsLo: 1.28, oddsHi: 1.9,
  valueOnly: false, noMine: false, leagues: 'all', exclude: '', realOnly: true, variants: 3, tag: 'c4', bandLo: 3.2, bandHi: 16, rank: 'p', share: 1 };
const CORNER6: Rules = { target: 12, nMin: 6, nMax: 6, span: 3, minP: 0.45, groups: ['g05c75'], oddsLo: 1.28, oddsHi: 1.9,
  valueOnly: false, noMine: false, leagues: 'all', exclude: '', realOnly: true, variants: 3, tag: 'c6', bandLo: 6, bandHi: 45, rank: 'p', share: 1 };
/** SuperBonus Superbet (din profit) după câte selecții au cota ≥ 1.35: 3–10 după tabel, apoi +5%/selecție, max. 100%. */
const BONUS: Record<number, number> = { 3: 0.03, 4: 0.04, 5: 0.06, 6: 0.08, 7: 0.10, 8: 0.15, 9: 0.20, 10: 0.25 };
function superBonus(legs: Candidate[]): number {
  const n = legs.filter((c) => c.odds >= 1.35).length;
  return n < 3 ? 0 : n <= 10 ? BONUS[n] : Math.min(1, 0.25 + 0.05 * (n - 10));
}
/** EV cu SuperBonus: p × (cotă + (cotă − 1) × bonus) − 1. */
const evBonus = (p: number, total: number, b: number) => p * (total + (total - 1) * b) - 1;
/** Din analiza Robotului: aceleași selecții ca biletele lui (piețele recomandate, șanse corectate pe cotele de închidere),
 *  doar meciuri care au pagina de analiză. ~10: 6–9 selecții 1,25–1,65 azi. 1.000: 20–25 selecții 1,35–1,65 (SuperBonus). */
const REC10: Rules = { ...DEFAULT_RULES, bandLo: 9, bandHi: 14, tag: 'rec10' };
const REC1000: Rules = { target: 1000, nMin: 20, nMax: 25, span: 3, minP: 0.55, groups: ['rec'], oddsLo: 1.35, oddsHi: 1.65, valueOnly: false,
  noMine: false, leagues: 'all', exclude: '', anaOnly: true, variants: 2, bandLo: 1000, bandHi: 4000, tag: 'rec1000' };
const PATTERNS: Array<{ r: Rules; label: string; hint: string }> = [
  { r: REC10, label: '⭐ Din analiză ~10', hint: 'Ca biletul zilnic al Robotului: 6–9 selecții recomandate de azi, 1,25–1,65, doar meciuri cu analiză.' },
  { r: REC1000, label: '⭐ Din analiză 1.000+', hint: '20–25 selecții recomandate de cel puțin 1,35 (SuperBonus până la 100%), meciuri cu analiză.' },
  { r: CORNER2, label: 'Cotă ~2', hint: 'Două meciuri, fiecare 1,40–1,70, produs 1,85–2,20. Dacă nu există pereche, un meci deja în bandă.' },
  { r: CORNER4, label: '4 selecții', hint: 'Patru meciuri din combinația măsurată. Șansa scade cu fiecare meci.' },
  { r: CORNER6, label: '6 selecții', hint: 'Șase meciuri din aceeași combinație. Bilet scurt, nu loterie.' },
  { r: ROBOT1000, label: 'Cotă 1.000+', hint: 'Rar. Selecții cu șansă mare pentru cota lor, doar cote Superbet. Nu e combinația măsurată.' },
  { r: ODDS100, label: 'Cotă ~100', hint: '12–16 selecții scurte. Formă, nu un avantaj măsurat.' },
  { r: SEGMENTS, label: 'Meciuri potrivite', hint: 'Doar profilurile care au ieșit pe plus, din toate piețele.' },
  { r: PATTERN80, label: '80%+ clasice', hint: 'Peste 1.5, 1X, 12, victorie gazde.' },
  { r: PATTERN80S, label: '80%+ și Stil', hint: 'Plus echipa marchează, cornere, cartonașe Sub 5.5.' },
];
type SegDoc = { matches?: Array<{ match_id: number; market: string; line: number; selection: string }>; today?: Array<{ match_id: number; market: string; line: number; selection: string }> };
const segKey = (mid: number, market: string, line: number | null | undefined, sel: string) => (market === 'ss' ? `${mid}|ss|${sel}` : `${mid}|${market}|${Number(line ?? 0)}|${sel}`);
function readLS<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? { ...d, ...JSON.parse(v) } as T : d; } catch { return d; } }
function readPresets(): Record<string, Rules> { try { return JSON.parse(localStorage.getItem(PRESETS) || '{}'); } catch { return {}; } }
function writeLS(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* fără stocare: regulile rămân doar acum */ } }

/** Cheia unei selecții: meci + piață + linie + selecție (id-ul predicției lipsește la unele, deci nu e de încredere). */
const cid = (c: Candidate) => `${c.m.id}|${c.p.market}|${c.p.line ?? ''}|${c.p.selection}`;

type Gen = { legs: Candidate[]; ticket: Ticket };
type PosDoc = { stil: string[]; main: Array<{ market: string; band: string }> };
const roHour = (iso: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Bucharest' }).format(new Date(iso)));
const bandOf = (o: number) => (o < 1.4 ? 'lo' : o <= 2 ? 'mid' : 'hi');
const mkKey = (p: Prediction) => (p.market === 'over_under' ? `over_under_${Number(p.line)}` : p.market);
/** Piață cu ROI pozitiv pe rezultatele reale: Stil după cheie, Robotul principal după piață × banda de cotă. */
function isPositive(c: Candidate, d: PosDoc | null): boolean {
  if (!d) return false;
  if (c.p.market === 'ss') return d.stil.includes(c.p.selection);
  return d.main.some((x) => x.market === mkKey(c.p) && x.band === bandOf(c.odds));
}

function GeneratorBody({ date }: { date: string }) {
  const [r, setR] = useState<Rules>(() => {
    // prima deschidere: tiparul „Din analiză ~10”; altfel regulile salvate (fără ferestre de cotă moștenite din implicite)
    let saved = false;
    try { saved = !!localStorage.getItem(LAST); } catch { /* fără stocare */ }
    const x = saved ? readLS(LAST, DEFAULT_RULES) : REC10;
    // reguli salvate înainte de etichetă: dacă sunt exact tiparul, le recunoaștem ca tipar
    const same = !x.tag && PATTERNS.find((pt) => pt.r.minP === x.minP && [...pt.r.groups].sort().join() === [...x.groups].sort().join());
    return { ...x, groups: normGroups(x.groups), variants: x.variants === 2 || x.variants === 3 ? x.variants : 1, tag: x.tag ?? (same ? same.r.tag : undefined) };
  });
  // orice schimbare manuală scoate eticheta tiparului (regulile rămân, dar nu mai sunt „tiparul”)
  const set = (patch: Partial<Rules>, replace = false) => setR((x) => {
    const n: Rules = replace ? { ...DEFAULT_RULES, ...patch } : { ...x, tag: undefined, ...patch };
    // altă cotă țintă: fereastra fixă a tiparului (ex. 9–14 la ~10) nu mai are sens, se recalculează din țintă
    if ('target' in patch && !('bandLo' in patch) && patch.target !== x.target) { n.bandLo = undefined; n.bandHi = undefined; }
    writeLS(LAST, n);
    return n;
  });
  const [presets, setPresets] = useState<Record<string, Rules>>(() => readPresets());
  const [presetName, setPresetName] = useState('');
  const days = useDays(useMemo(() => Array.from({ length: r.span }, (_, i) => addDays(date, i)), [date, r.span]));
  const settings = useStore((s) => s.settings);
  const myTickets = useStore((s) => s.myTickets);
  // șansa „onestă” (10% model, 90% piața fără marjă, ca pe server): cu 50% model, unde modelul se depărtează de piață, biletul
  // arăta EV de +200% și alegea tocmai selecțiile unde modelul greșește
  const pool: Candidate[] = useMemo(() => (days.data ? buildPool(days.data.filter(Boolean) as never, { minOdds: GEN_MIN_ODDS, allowEstimated: settings.allowEstimatedOdds, includeUnhealthy: true })
    .map((c) => { const pAdj = logitBlend(c.p.p, c.odds, c.p.p_market, HONEST_MODEL_WEIGHT); return { ...c, pAdj, lp: Math.log(pAdj) }; }) : []), [days.data, settings.allowEstimatedOdds]);
  const groups = useMemo(() => new Set(r.groups), [r.groups]);
  const chosen = OPTS.filter((o) => groups.has(o.id));
  const stilKeys = new Set(chosen.flatMap((o) => o.keys ?? []));
  const wantStil = stilKeys.size > 0;
  const [gen, setGen] = useState<GenDoc | null>(null);
  useEffect(() => {
    let alive = true;
    getJSON<GenDoc>('api/supersocial/generator.json').then((d) => { if (alive) setGen(d); }, () => { if (alive) setGen({ labels: {}, rows: [] }); });
    return () => { alive = false; };
  }, []);
  const [recRows, setRecRows] = useState<RecRow[] | null>(null);
  const [anaIds, setAnaIds] = useState<Set<number> | null>(null);
  useEffect(() => {
    let alive = true;
    getJSON<{ rows?: RecRow[] }>('api/recommended.json').then((d) => { if (alive) setRecRows(d?.rows ?? []); }, () => { if (alive) setRecRows([]); });
    getJSON<{ matches?: Array<{ id?: number; match_id?: number }> | Record<string, unknown> }>('api/match/index.json').then((d) => {
      if (!alive) return;
      const ms = d?.matches;
      const ids = Array.isArray(ms) ? ms.map((x) => Number(x.id ?? x.match_id)) : Object.keys(ms ?? {}).map(Number);
      setAnaIds(new Set(ids.filter((x) => Number.isFinite(x))));
    }, () => { if (alive) setAnaIds(new Set()); });
    return () => { alive = false; };
  }, []);
  const [recDays, setRecDays] = useState<RecDay[] | null>(null);
  useEffect(() => {
    let alive = true;
    getJSON<{ days?: RecDay[] }>('api/supersocial/history.json').then(
      (d) => { if (alive) setRecDays(d?.days ?? []); },
      () => { if (alive) setRecDays([]); },
    );
    return () => { alive = false; };
  }, []);
  const today = todayRo();
  const recent = useMemo(() => ({
    w7: windowRec(recDays, addDays(today, -6)),
    w30: windowRec(recDays, addDays(today, -29)),
  }), [recDays, today]);
  const toggle = (id: string) => set({ groups: groups.has(id) ? r.groups.filter((g) => g !== id) : [...r.groups, id] });
  const [posDoc, setPosDoc] = useState<PosDoc | null>(null);
  useEffect(() => {
    if (!r.posOnly || posDoc) return;
    getJSON<PosDoc>('api/stats/positive_markets.json').then(setPosDoc, () => setPosDoc({ stil: [], main: [] }));
  }, [r.posOnly, posDoc]);
  const [segSet, setSegSet] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!r.segOnly || segSet) return;
    getJSON<SegDoc>('api/stats/segments.json').then((d) => setSegSet(new Set((d?.matches ?? d?.today ?? []).map((x) => segKey(x.match_id, x.market, x.line, x.selection)))), () => setSegSet(new Set()));
  }, [r.segOnly, segSet]);
  const [res, setRes] = useState<Gen[]>([]);
  const [locked, setLocked] = useState<Set<string>>(new Set());
  const [err, setErr] = useState('');
  const [cap, setCap] = useState<number | null>(null);
  const [why, setWhy] = useState<string[]>([]);
  /** Ce filtru scoate meciurile: câte meciuri ar fi dacă l-ai opri doar pe el. */
  const diagnose = (): string[] => {
    const n = (off: ReadonlySet<string>) => new Set(eligible(off).map((c) => c.m.id)).size;
    const base = n(NO_OFF);
    return FILTERS.map(([k, label]) => [label, n(new Set([k])) - base] as const).filter(([, d]) => d > 0)
      .sort((a, b) => b[1] - a[1]).map(([label, d]) => `${label}: +${d} ${d === 1 ? 'meci' : 'meciuri'} dacă îl oprești`);
  };
  const [mq, setMq] = useState('');

  /** Toate selecțiile care respectă regulile (piețe, șansă, cotă pe selecție, valoare, ligi, meciurile mele). */
  const eligible = (off: ReadonlySet<string> = NO_OFF): Candidate[] => {
    const robotOk = chosen.filter((o) => o.robot).map((o) => o.robot!);
    const matches = new Map<number, Match>();
    for (const d of days.data ?? []) for (const m of d?.matches ?? []) matches.set(m.id, m);
    const stil = wantStil && gen ? stilPool(gen, matches, stilKeys, GEN_MIN_ODDS) : [];
    const rec = groups.has('rec') && recRows ? recPool(recRows, matches) : [];
    const mine = new Set(r.noMine ? myTickets.filter((t) => t.status === 'pending').flatMap((t) => t.legs.map((l) => l.match_id)) : []);
    const ex = r.exclude.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    // „doar meciuri cu analiză”: fiecare selecție are pagina de analiză a meciului (Predicții › meci › Analiză)
    const hasAna = (c: Candidate) => !r.anaOnly || !anaIds || anaIds.size === 0 || anaIds.has(c.m.id);
    const on = (k: string) => !off.has(k);
    return [...rec, ...pool.filter((c) => robotOk.some((ok) => ok(c.p))), ...stil].filter((c) => {
      if (on('ana') && !hasAna(c)) return false;
      const lg = `${c.m.league.name} ${c.m.league.country ?? ''}`.toLowerCase();
      const h = roHour(c.m.kickoff_utc);
      if (on('hours') && (h < (r.hFrom ?? 0) || h > (r.hTo ?? 23))) return false;
      if (on('real') && r.realOnly && (c.estimated || (c.p.market !== 'ss' && (c.p as { odds_source?: string }).odds_source !== 'superbet'))) return false;
      if (on('pos') && r.posOnly && !isPositive(c, posDoc)) return false;
      if (on('seg') && r.segOnly && !segSet?.has(segKey(c.m.id, c.p.market, c.p.line as number | null, c.p.selection))) return false;
      if (on('minP') && c.p.p < r.minP) return false;
      if (on('odds') && (c.odds < r.oddsLo || c.odds > r.oddsHi)) return false;
      if (on('value') && r.valueOnly && c.pAdj * c.odds <= 1) return false;
      if (on('mine') && mine.has(c.m.id)) return false;
      if (on('leagues') && ((r.leagues !== 'all' && !TOP.test(c.m.league.name)) || (!!r.pick?.length && !r.pick.includes(lgKey(c.m))) || ex.some((x) => lg.includes(x)))) return false;
      return true;
    });
  };
  // cât „costă” selecția: la metodele de cornere vrem șansa cea mai mare, nu EV-ul modelului (el e sub rezultatul real)
  const cost = (c: Candidate) => (r.rank === 'p'
    ? -c.lp
    : (-c.lp / c.lo) * (c.p.market_healthy === false ? 1.1 : 1) - 0.5 * Math.max(0, c.pAdj * c.odds - 1));
  const winLo = () => r.bandLo ?? r.target * (r.target >= 100 ? 0.6 : 0.85);
  const winHi = () => r.bandHi ?? r.target * (r.target >= 100 ? 2 : 1.25);
  /** Un bilet: selecțiile fixate + restul căutat, fără meciurile interzise. */
  const build = (f: Candidate[], fixed: Candidate[], banMatches: Set<number>): Candidate[] | null => {
    const product = fixed.reduce((a, c) => a * c.odds, 1);
    const used = new Set([...fixed.map((c) => c.m.id), ...banMatches]);
    const nMin = Math.max(0, r.nMin - fixed.length), nMax = r.nMax - fixed.length;
    const lo = winLo(), hi = winHi();
    if (product >= lo && product <= hi && nMin === 0) return fixed;
    if (nMax < 1 || product <= 0) return null;
    const rest = beamSearch(f.filter((c) => !used.has(c.m.id)), { min: lo / product, max: hi / product, nMin: Math.max(1, nMin), nMax }, cost, new Set(), 80, r.nMax >= 12 ? 4 : 2);
    return rest ? [...fixed, ...rest] : null;
  };
  /** Când fasciculul ratează fereastra (prea multe meciuri dintr-o ligă, sau doar cotele mici),
   *  ia o selecție pe meci și o așază până intră cota. Întâi cu limită de ligă, apoi fără. */
  const fitWindow = (pool: Candidate[], lo: number, hi: number, nMin: number, nMax: number, leagueCap: number): Candidate[] | null => {
    const groups = new Map<number, Candidate[]>();
    for (const c of pool) groups.set(c.m.id, [...(groups.get(c.m.id) ?? []), c]);
    const one = (mode: 'cost' | 'hi' | 'lo') => [...groups.values()].map((xs) => {
      if (mode === 'hi') return xs.reduce((a, b) => (b.odds > a.odds ? b : a));
      if (mode === 'lo') return xs.reduce((a, b) => (b.odds < a.odds ? b : a));
      return xs.reduce((a, b) => (cost(b) < cost(a) ? b : a));
    });
    let best: Candidate[] | null = null;
    let bestCost = Infinity;
    for (const seed of [one('cost'), one('hi'), one('lo')]) {
      const rotations = [seed, [...seed].sort((a, b) => a.odds - b.odds), [...seed].sort((a, b) => b.odds - a.odds)];
      for (const order0 of rotations) {
        const step = Math.max(1, Math.floor(order0.length / 5));
        for (let shift = 0; shift < order0.length; shift += step) {
          const order = shift ? [...order0.slice(shift), ...order0.slice(0, shift)] : order0;
          const legs: Candidate[] = [];
          const leagues = new Map<string, number>();
          let total = 1;
          for (const c of order) {
            if (legs.length >= nMax) break;
            if ((leagues.get(c.m.league.name) ?? 0) >= leagueCap) continue;
            if (total * c.odds > hi) continue;
            legs.push(c);
            leagues.set(c.m.league.name, (leagues.get(c.m.league.name) ?? 0) + 1);
            total *= c.odds;
            if (total >= lo && legs.length >= nMin) {
              const k = legs.reduce((a, x) => a + cost(x), 0);
              if (k < bestCost) { bestCost = k; best = legs; }
              break;
            }
          }
        }
      }
    }
    return best;
  };
  const fitLoose = (poolAll: Candidate[], fixed: Candidate[], banMatches: Set<number>): Candidate[] | null => {
    const used = new Set([...fixed.map((c) => c.m.id), ...banMatches]);
    const product = fixed.reduce((a, c) => a * c.odds, 1) || 1;
    const free = poolAll.filter((c) => !used.has(c.m.id));
    const nMin = Math.max(1, r.nMin - fixed.length);
    const nMax = r.nMax - fixed.length;
    if (nMax < 1 || !free.length) return null;
    const lo = winLo() / product, hi = winHi() / product;
    const hit = fitWindow(free, lo, hi, nMin, nMax, Math.min(6, nMax)) ?? fitWindow(free, lo, hi, nMin, nMax, nMax);
    return hit ? [...fixed, ...hit] : null;
  };
  /** Variantele următoare: cea mai bună selecție pe meci, luate pe rând dintr-un alt punct al listei (ca Robotul 1000+),
   *  până intră cota în fereastră; căutarea în fascicul vede doar primele ~90 de selecții și rămâne fără variante. */
  const greedy = (f: Candidate[], fixed: Candidate[], banMatches: Set<number>, offset: number): Candidate[] | null => {
    const used = new Set([...fixed.map((c) => c.m.id), ...banMatches]);
    const best = new Map<number, Candidate>();
    for (const c of f) if (!used.has(c.m.id) && (!best.has(c.m.id) || cost(c) < cost(best.get(c.m.id)!))) best.set(c.m.id, c);
    const order = [...best.values()].sort((a, b) => cost(a) - cost(b));
    const start = order.length ? (offset * 3) % order.length : 0;
    const legs = [...fixed];
    const leagues = new Map<string, number>();
    let total = legs.reduce((a, c) => a * c.odds, 1);
    for (const c of [...order.slice(start), ...order.slice(0, start)]) {
      if (legs.length >= r.nMax) break;
      if ((leagues.get(c.m.league.name) ?? 0) >= 3 || total * c.odds > winHi()) continue;
      legs.push(c); leagues.set(c.m.league.name, (leagues.get(c.m.league.name) ?? 0) + 1); total *= c.odds;
      if (total >= winLo() && legs.length >= r.nMin) return legs;
    }
    return null;
  };
  /** Diversificare: cel mult MAX_SAME selecții din aceeași piață pe bilet (dacă o piață are o zi proastă, nu cade tot biletul).
   *  Ia pe rând cea mai bună selecție pe meci, sărind peste piețele deja pline, până intră cota în fereastră. */
  const MAX_SAME = 3;
  const sameMax = (legs: Candidate[]) => Math.max(0, ...[...legs.reduce((m, c) => m.set(c.p.label, (m.get(c.p.label) ?? 0) + 1), new Map<string, number>()).values()]);
  const diverse = (f: Candidate[], fixed: Candidate[], banMatches: Set<number>, offset = 0): Candidate[] | null => {
    const used = new Set([...fixed.map((c) => c.m.id), ...banMatches]);
    const order = f.filter((c) => !used.has(c.m.id)).sort((a, b) => cost(a) - cost(b));
    for (let rot = 0; rot < 6; rot++) {
      const start = order.length ? ((offset + rot) * 7) % order.length : 0;
      const legs = [...fixed];
      const lab = new Map<string, number>(), lg = new Map<string, number>();
      for (const c of legs) lab.set(c.p.label, (lab.get(c.p.label) ?? 0) + 1);
      let total = legs.reduce((a, c) => a * c.odds, 1);
      for (const c of [...order.slice(start), ...order.slice(0, start)]) {
        if (legs.length >= r.nMax) break;
        if (legs.some((x) => x.m.id === c.m.id) || (lab.get(c.p.label) ?? 0) >= MAX_SAME || (lg.get(c.m.league.name) ?? 0) >= 3 || total * c.odds > winHi()) continue;
        legs.push(c); lab.set(c.p.label, (lab.get(c.p.label) ?? 0) + 1); lg.set(c.m.league.name, (lg.get(c.m.league.name) ?? 0) + 1); total *= c.odds;
        if (total >= winLo() && legs.length >= r.nMin) return legs;
      }
    }
    return null;
  };
  const wantN = () => (r.variants === 2 || r.variants === 3 ? r.variants : 1);
  const ticketOf = (legs: Candidate[], i: number, target = r.target): Ticket => {
    const measured = legs.length > 0 && legs.every((c) => c.p.selection === MEASURED_KEY);
    const name = r.tag ? PATTERNS.find((x) => x.r.tag === r.tag)?.label ?? 'Personalizat' : 'Personalizat';
    const why = measured
      ? [`Combinația măsurată: peste 0,5 goluri și peste 7,5 cornere. Pe arhivă, cam 75% din ${354} de selecții. Șansa biletului nu e 75%.`]
      : [`Reguli: ${r.nMin}–${r.nMax} meciuri, șansă ≥ ${Math.round(r.minP * 100)}%, cotă pe selecție ${r.oddsLo}–${r.oddsHi}${r.valueOnly ? ', doar cu valoare' : ''}${r.leagues === 'top' ? ', ligile mari' : ''}: ${chosen.map((o) => o.label).join(', ')}`];
    const want = wantN();
    const shown = target >= 100 ? Math.round(target) : Math.round(target * 100) / 100;
    return makeTicket(legs, { kind: 'manual_robot', variant: `personalizat${i}`, variant_label: `${name} ~${shown}${want > 1 ? ` · varianta ${i + 1}` : ''}`, target: shown, date, created_by: 'robot', reasons: why });
  };
  /** Cea mai mare cotă posibilă: pe fiecare meci selecția cu prețul cel mai mare, până la nMax. */
  const ceiling = (f: Candidate[], hold: Candidate[]): Candidate[] => {
    const used = new Set(hold.map((c) => c.m.id));
    const best = new Map<number, Candidate>();
    for (const c of f) {
      if (used.has(c.m.id)) continue;
      const cur = best.get(c.m.id);
      if (!cur || c.odds > cur.odds) best.set(c.m.id, c);
    }
    const rest = [...best.values()].sort((a, b) => b.odds - a.odds);
    return [...hold, ...rest.slice(0, Math.max(0, r.nMax - hold.length))];
  };
  const oddTxt = (v: number) => (v >= 100 ? Math.round(v).toLocaleString('ro-RO') : v.toFixed(2).replace('.', ','));
  const run = () => {
    const f = eligible();
    const fixed = res.flatMap((g) => g.legs).filter((c, i, a) => locked.has(cid(c)) && a.findIndex((x) => cid(x) === cid(c)) === i);
    const want = wantN();
    const out: Gen[] = [];
    const ban = new Set<number>();
    const skip = new Set<number>();
    for (let tries = 0; out.length < want && tries < 12; tries++) {
      const i = out.length;
      const hold = (res[i]?.legs ?? []).filter((c) => locked.has(cid(c)));
      const reserved = new Set([...ban, ...fixed.filter((c) => !hold.some((h) => h.m.id === c.m.id)).map((c) => c.m.id)]);
      const pool = f.filter((c) => !skip.has(c.m.id) && !reserved.has(c.m.id));
      let legs = r.tag === 'c2'
        ? cornerPair(pool, reserved)
        : build(pool, hold, reserved) ?? fitLoose(pool, hold, reserved) ?? greedy(pool, hold, reserved, tries);
      // prea multe selecții din aceeași piață: încearcă o variantă diversificată (dacă iese în fereastră)
      if (legs && r.tag !== 'c2' && legs.length > MAX_SAME && sameMax(legs) > MAX_SAME) legs = diverse(pool, hold, reserved, tries) ?? legs;
      if (!legs?.length) break;
      const ids = new Set(legs.map((c) => c.m.id));
      const overlaps = legs.some((c) => reserved.has(c.m.id) && !hold.some((h) => h.m.id === c.m.id)) || out.some((g) => g.legs.some((c) => ids.has(c.m.id)));
      if (overlaps || out.some((g) => g.legs.map(cid).sort().join() === legs.map(cid).sort().join())) {
        const shared = legs.find((c) => ban.has(c.m.id) || out.some((g) => g.legs.some((x) => x.m.id === c.m.id))) ?? legs.find((c) => !locked.has(cid(c)));
        if (!shared) break;
        skip.add(shared.m.id);
        continue;
      }
      for (const c of legs) ban.add(c.m.id);
      out.push({ legs, ticket: ticketOf(legs, i) });
    }
    if (!out.length) {
      const nm = new Set(f.map((c) => c.m.id)).size;
      const top = ceiling(f, fixed);
      const maxProd = top.reduce((a, c) => a * c.odds, 1);
      const short = nm >= r.nMin && maxProd < winLo();
      setCap(short ? maxProd : null);
      setRes([]);
      setErr(nm < r.nMin
        ? `Doar ${nm} meciuri neîncepute trec regulile (piețe, șansă ≥ ${Math.round(r.minP * 100)}%, cotă ${r.oddsLo}–${r.oddsHi}${r.valueOnly ? ', cu valoare' : ''}) în ${r.span === 1 ? 'ziua aleasă' : `următoarele ${r.span} zile`}; ai cerut cel puțin ${r.nMin}.${r.segOnly ? ` Meciuri potrivite acum: ${segSet?.size ?? 0} selecții; scade numărul de meciuri sau cota țintă.` : r.tag === 'p80' ? ' Încearcă „Tiparul 80%+ · clasice + Stil”: are mult mai multe selecții.' : ' Bifează mai multe piețe, ia mai multe zile sau scade șansa minimă.'}`
        : short
          ? `Sunt ${nm} meciuri, dar și luate toate cota rămâne ~${oddTxt(maxProd)}, sub ${r.target}.`
          : `Sunt ${nm} meciuri potrivite, dar nu ies ${r.nMin}–${r.nMax} selecții la cota ~${r.target}. Schimbă cota țintă, numărul de meciuri sau cota pe selecție.`);
      setWhy(diagnose());
      return;
    }
    setCap(null);
    setWhy([]);
    setErr(out.length < want
      ? `Am scos ${out.length} din ${want}. Nu mai rămân meciuri nefolosite pentru încă o variantă la cota asta, fără să repetăm un eveniment.`
      : '');
    setRes(out);
  };
  /** Biletul de la cota maximă, când ținta cerută nu încape în meciurile de azi. */
  const atCap = () => {
    const legs = ceiling(eligible(), []);
    if (legs.length < r.nMin) return;
    const prod = Math.round(legs.reduce((a, c) => a * c.odds, 1) * 100) / 100;
    set({ target: prod >= 100 ? Math.round(prod) : prod });
    setCap(null);
    setErr('');
    setRes([{ legs, ticket: ticketOf(legs, 0, prod) }]);
  };
  /** Înlocuiește o selecție: aceleași selecții (fără ea), meciul ei nu mai intră, și niciun meci de pe altă variantă. */
  const swap = (gi: number, c: Candidate) => {
    const g = res[gi];
    const keep = g.legs.filter((x) => cid(x) !== cid(c));
    const f = eligible();
    const taken = new Set(res.flatMap((x, i) => (i === gi ? [] : x.legs.map((l) => l.m.id))));
    const lo = keep.reduce((a, x) => a * x.odds, 1);
    const others = new Set([...keep.map((x) => x.m.id), c.m.id, ...taken]);
    const alt = f.filter((x) => !others.has(x.m.id)).sort((a, b) => Math.abs(Math.log(lo * a.odds / r.target)) - Math.abs(Math.log(lo * b.odds / r.target)) || cost(a) - cost(b))[0];
    const legs = alt ? [...keep, alt] : build(f, keep.filter((x) => locked.has(cid(x))), others);
    if (!legs || legs.some((x) => taken.has(x.m.id))) { setErr('Nu am găsit alt meci care să păstreze cota și să nu fie deja pe altă variantă.'); return; }
    setErr('');
    setRes(res.map((x, i) => (i === gi ? { legs, ticket: ticketOf(legs, gi) } : x)));
  };
  const toggleLock = (c: Candidate) => setLocked((l) => { const n = new Set(l); const id = cid(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return;
    const n = { ...presets, [name]: r };
    setPresets(n); writeLS(PRESETS, n); setPresetName('');
  };
  const delPreset = (name: string) => { const n = { ...presets }; delete n[name]; setPresets(n); writeLS(PRESETS, n); };
  // generare rapidă: regulile „marjă mică” la ținta aleasă, apoi generează imediat (după ce regulile noi sunt aplicate)
  const [quick, setQuick] = useState(false);
  const spot = (target: number) => {
    const cap = Math.max(1.15, r.oddsHi);
    const need = Math.min(30, Math.max(1, Math.ceil(Math.log(target) / Math.log(cap))));
    set({ target, variants: wantN(), nMax: Math.max(r.nMax, need), nMin: Math.min(r.nMin, Math.max(r.nMax, need)) });
    setQuick(true);
  };
  const hotOpts = HOT.map((id) => OPTS.find((o) => o.id === id)).filter((o): o is Opt => !!o);
  const offerReady = !days.loading && !!days.data && (!wantStil || gen !== null) && (!groups.has('rec') || recRows !== null);
  const offer = offerReady ? eligible() : null;
  const nMatches = offer ? new Set(offer.map((c) => c.m.id)).size : null;
  const liveWhy = nMatches === 0 ? diagnose() : null;
  const lastPriced = (days.data ?? []).reduce((acc, d) => {
    if (!d?.matches?.some((m) => m.status === 'notstarted' && m.predictions?.some((p) => p.odds != null))) return acc;
    return d.date > acc ? d.date : acc;
  }, '');
  const spanEnd = addDays(date, Math.max(0, r.span - 1));
  useEffect(() => {
    if (!quick || days.loading) return;
    setQuick(false);
    run();
  }, [quick, days.loading, r]); // eslint-disable-line react-hooks/exhaustive-deps -- run() citește regulile tocmai aplicate
  return (
    <div className="gen space-y-3">
      <div className="mk-quick">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-extrabold uppercase tracking-wider">⚡ Generare rapidă</span>
          <span className="text-[10px] text-muted-foreground">cu piețele alese</span>
        </div>
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Generează la cota asta">
          {[100, 1000, 5000, 10000].map((v) => (
            <button key={v} type="button" className="mk-quick-btn press" disabled={days.loading || !groups.size} onClick={() => spot(v)}>
              <span className="num text-[17px] font-black leading-none">{v >= 1000 ? `${v / 1000}k` : v}</span><span className="text-[9px] font-bold opacity-75">cotă</span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 px-0.5">
        <span className="mr-auto text-[11px] font-bold text-muted-foreground">💾 Regulile mele: salvezi setările și le reiei cu un tap</span>
        {Object.keys(presets).length > 0 && (
          <select aria-label="Regulile mele" className="input h-9 min-h-0 w-auto py-0 text-xs" value="" onChange={(e) => { const n = e.target.value; if (!n) return; const pv = presets[n].variants; set({ ...presets[n], groups: normGroups(presets[n].groups), variants: pv === 2 || pv === 3 ? pv : 1, minP: r.minP }); }}>
            <option value="">Regulile mele…</option>{Object.keys(presets).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        )}
        <details className="relative">
          <summary className="btn btn-outline h-9 min-h-0 list-none px-3 text-xs">Salvează</summary>
          <div className="absolute right-0 z-30 mt-1 w-60 space-y-2 rounded-2xl border bg-popover p-3 shadow-lg">
            <input className="input h-9 min-h-0" placeholder="Nume reguli" value={presetName} onChange={(e) => setPresetName(e.target.value)} />
            <button type="button" className="btn btn-primary h-9 min-h-0 w-full" disabled={!presetName.trim()} onClick={savePreset}>Salvează regulile</button>
            {Object.keys(presets).map((n) => <div key={n} className="flex items-center justify-between text-xs"><span>{n}</span><button type="button" className="text-loss" aria-label={`Șterge regulile ${n}`} onClick={() => delPreset(n)}>Șterge</button></div>)}
          </div>
        </details>
      </div>

      <GenCard n={1} tone="glow-1" icon={<Target className="h-5 w-5" />} title="Obiectiv" summary={`cotă ${r.target >= 1000 ? `${Math.round(r.target / 1000)}k` : r.target} · ${wantN() === 1 ? 'o variantă' : `${wantN()} variante`}`} open>
        <div className="grid grid-cols-5 gap-1 rounded-2xl bg-muted/60 p-1" role="group" aria-label="Cotă țintă">
          {[20, 100, 1000, 5000, 10000].map((v) => (
            <button key={v} type="button" aria-pressed={r.target === v} onClick={() => spot(v)}
              className={`press min-h-11 rounded-xl text-sm font-extrabold ${r.target === v ? 'gen-seg-on' : 'text-muted-foreground'}`}>{v >= 1000 ? `${v / 1000}k` : v}</button>
          ))}
        </div>
        <div className="mt-3">
          <NumField label="Altă cotă" value={r.target} min={1.5} max={100000} decimals={true} onCommit={(v) => spot(v)} />
        </div>
        <div className="mt-3">
          <div className="mb-1 text-xs text-muted-foreground">Variante</div>
          <div className="grid grid-cols-3 gap-1" role="group" aria-label="Câte variante">
            {([1, 2, 3] as const).map((v) => (
              <button key={v} type="button" aria-pressed={wantN() === v} onClick={() => set({ variants: v })}
                className={`press min-h-11 rounded-xl border text-sm font-extrabold ${wantN() === v ? 'gen-seg-on border-transparent' : 'text-muted-foreground'}`}>{v}</button>
            ))}
          </div>
          {wantN() > 1 && <p className="mt-1 text-[11px] text-muted-foreground">Variantele 2 și 3 sunt din meciuri diferite. Un rezultat nu le pierde pe toate.</p>}
        </div>
      </GenCard>

      <GenCard n={2} tone="glow-2" icon={<CalendarRange className="h-5 w-5" />} title="Meciuri" summary={`${r.nMin}–${r.nMax} meciuri · cotă ${r.oddsLo}–${r.oddsHi} · șansă ≥ ${Math.round(r.minP * 100)}%`}>
        <DualRange label="Meciuri pe bilet" min={1} max={30} step={1} lo={r.nMin} hi={r.nMax} fmt={(v) => String(v)} onChange={(lo, hi) => set({ nMin: lo, nMax: hi })} />
        <DualRange label="Cotă pe selecție" min={1.05} max={8} step={0.05} lo={Math.max(1.05, r.oddsLo)} hi={Math.min(8, r.oddsHi)} fmt={(v) => v.toFixed(2)} onChange={(lo, hi) => set({ oddsLo: Math.round(lo * 100) / 100, oddsHi: Math.round(hi * 100) / 100 })} />
        <label className="block text-xs text-muted-foreground">Șansă minimă pe selecție <b className="num float-right text-foreground">{Math.round(r.minP * 100)}%</b>
          <input type="range" min={0.4} max={0.9} step={0.05} className="gen-range mt-2 w-full" value={r.minP} onChange={(e) => set({ minP: Number(e.target.value) })} />
          <span className="mt-1 block text-[11px]">Se schimbă doar de aici, nu când alegi cota sau zilele.</span>
        </label>
        <div>
          <div className="mb-1 flex items-baseline justify-between gap-2 text-xs text-muted-foreground"><span>Zile</span>{nMatches != null && <b className="num text-foreground">{nMatches} meciuri · {offer!.length} selecții</b>}</div>
          {nMatches === 0 && liveWhy && (
            <div className="mb-2 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-[11px] text-foreground">
              {liveWhy.length ? <><b>Ce te blochează:</b><ul className="mt-1 list-disc pl-4">{liveWhy.map((w) => <li key={w}>{w}</li>)}</ul></>
                : <>Piețele alese n-au selecții în zilele alese. Alege alte piețe sau mai multe zile.</>}
              <button type="button" className="mt-1.5 font-bold text-primary" onClick={() => { set({ ...REC10 }, true); setErr(''); setWhy([]); setRes([]); }}>Resetează regulile</button>
            </div>
          )}
          <div className="grid grid-cols-4 gap-1">{([[1, 'Azi'], [2, '+ mâine'], [3, '3 zile'], [7, '7 zile']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={r.span === v} onClick={() => set({ span: v })} className={`press min-h-10 rounded-xl border text-xs font-bold ${r.span === v ? 'gen-seg-on border-transparent' : ''}`}>{l}</button>)}</div>
          {lastPriced && spanEnd > lastPriced && <p className="mt-1 text-[11px] text-muted-foreground">Cotele sunt publicate până pe {lastPriced.slice(8)}.{lastPriced.slice(5, 7)}. Zilele de după au meciuri, dar încă fără cotă, deci nu intră pe bilet.</p>}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs text-muted-foreground">Start de la<select className="input mt-1" value={r.hFrom ?? 0} onChange={(e) => set({ hFrom: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select></label>
          <label className="text-xs text-muted-foreground">până la<select className="input mt-1" value={r.hTo ?? 23} onChange={(e) => set({ hTo: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:59</option>)}</select></label>
        </div>
      </GenCard>

      <GenCard n={3} tone="glow-3" icon={<Layers className="h-5 w-5" />} title="Piețe" summary={`${chosen.length} piețe${r.tag ? ' · ' + (PATTERNS.find((x) => x.r.tag === r.tag)?.label ?? '') : ''}`}>
        <MarketPicker groups={groups} toggle={toggle} clear={() => set({ groups: [] })} setMany={(ids, on) => set({ groups: on ? [...new Set([...r.groups, ...ids])] : r.groups.filter((g) => !ids.includes(g)) })}
          hot={hotOpts} mq={mq} setMq={setMq} />
        {groups.has('g05c75') && <RecentMeasured recent={recent} />}
        {wantStil && !gen && <p className="text-[11px] text-muted-foreground">Se încarcă oferta Superbet…</p>}
      </GenCard>

      <GenCard n={4} tone="win" icon={<SlidersHorizontal className="h-5 w-5" />} title="Ligi și filtre" summary={[(r.pick?.length ? `${r.pick.length} ligi` : r.leagues === 'top' ? 'ligi mari' : 'toate ligile'), r.segOnly && 'potrivite', r.posOnly && 'ROI+', r.realOnly && 'cotă reală', r.valueOnly && 'valoare', r.noMine && 'fără ale mele'].filter(Boolean).join(' · ')}>
        <div className="grid grid-cols-2 gap-1 rounded-2xl bg-muted/60 p-1">{([['all', 'Toate ligile'], ['top', 'Ligile mari']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={r.leagues === v} onClick={() => set({ leagues: v })} className={`press min-h-10 rounded-xl text-xs font-bold ${r.leagues === v ? 'gen-seg-on' : 'text-muted-foreground'}`}>{l}</button>)}</div>
        <LeaguePicker matches={(days.data ?? []).flatMap((d) => d?.matches ?? [])} value={r.pick ?? []} onChange={(v) => set({ pick: v })} />
        <label className="block text-xs text-muted-foreground">Fără ligile<input className="input mt-1" placeholder="ex: brazil, mexic" value={r.exclude} onChange={(e) => set({ exclude: e.target.value })} /></label>
        <ul className="divide-y rounded-xl border">
          {([['anaOnly', 'Doar meciuri cu analiza Robotului'], ['segOnly', 'Doar meciuri potrivite (profil pe plus)'], ['posOnly', 'Doar piețe cu ROI pozitiv'], ['realOnly', 'Doar cotă Superbet reală'], ['valueOnly', 'Doar cu valoare (EV > 0)'], ['noMine', 'Fără meciurile mele în joc']] as const).map(([k, lab]) => (
            <li key={k}><button type="button" role="switch" aria-checked={!!r[k]} onClick={() => set({ [k]: !r[k] } as Partial<Rules>)} className="flex min-h-12 w-full items-center gap-3 px-3 text-left text-sm">
              <span className="flex-1">{lab}</span><span className={`gen-switch ${r[k] ? 'on' : ''}`} aria-hidden><span /></span></button></li>
          ))}
        </ul>
      </GenCard>

      <div className="gen-bar sticky bottom-2 z-20 flex items-center gap-2 rounded-2xl p-2 pl-3.5">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground"><b className="text-foreground">țintă {r.target >= 1000 ? r.target.toLocaleString('ro-RO') : r.target}</b> · {wantN() === 1 ? '1 variantă' : `${wantN()} variante`} · {r.nMin}–{r.nMax} meciuri · {chosen.length} {chosen.length === 1 ? 'piață' : 'piețe'}{nMatches != null ? ` · ${offer!.length} selecții` : ''}</span>
        {locked.size > 0 && <button type="button" className="text-[11px] font-semibold text-primary" onClick={() => setLocked(new Set())}>Deblochează</button>}
        <button className="btn btn-primary h-11 shrink-0 px-5" disabled={days.loading || !groups.size || (wantStil && !gen) || (!!r.posOnly && !posDoc) || (!!r.segOnly && !segSet)} onClick={run}><Bot className="h-4 w-4" />{days.loading ? 'Se încarcă…' : locked.size ? `Generează (${locked.size})` : 'Generează'}</button>
      </div>
      {err && <p className="mt-2 text-sm text-warn">{err}</p>}
      {err && why.length > 0 && (
        <div className="mt-1 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-xs">
          <b>Ce te blochează:</b>
          <ul className="mt-1 list-disc pl-4">{why.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
      {err && (
        <button type="button" className="btn btn-outline mt-2 h-10 w-full" onClick={() => { set({ ...REC10 }, true); setErr(''); setWhy([]); setRes([]); }}>
          Resetează regulile (cotă 10 din analiza Robotului)
        </button>
      )}
      {cap != null && (
        <button type="button" className="btn btn-primary h-11 w-full" onClick={atCap}>
          Generează la cota ~{oddTxt(cap)}
        </button>
      )}
      {res.length > 1 && <p className="text-[11px] text-muted-foreground">Niciun meci nu e pe două variante.</p>}
      {res.map((g, gi) => {
        if (isLostTicket(g.ticket)) return null;
        const p = g.ticket.p_ticket ?? 0;
        const bonus = superBonus(g.legs);
        const ev = evBonus(p, g.ticket.total_odds, bonus);
        const measured = g.legs.length > 0 && g.legs.every((c) => c.p.selection === MEASURED_KEY);
        const recentHit = recent.w30 && recent.w30.settled >= 20 ? recent.w30.hit : null;
        const selHit = recentHit ?? MEASURED_HIT;
        const hist = measured && selHit != null ? selHit ** g.legs.length : null;
        const maxOdd = Math.max(...g.legs.map((c) => c.odds), 1.01);
        const pct = (x: number) => `${Math.max(2, Math.min(100, x * 100))}%`;
        return (
          <div key={g.ticket.id} className="gresult">
            <div className="gvis">
              <div className="gvis-odd">
                <b>{g.ticket.total_odds.toFixed(g.ticket.total_odds < 100 ? 2 : 0)}</b>
                <span>{res.length > 1 ? `varianta ${gi + 1}` : 'biletul'}</span>
              </div>
              <div className="gvis-meters">
                <div className="gvis-row"><span>Șansă model</span><b>{(p * 100).toFixed(p < 0.01 ? 2 : 1)}%</b></div>
                <div className="gvis-track" role="img" aria-label={`Șansă model ${(p * 100).toFixed(1)} la sută`}><i style={{ width: pct(p) }} /></div>
                {hist != null && <>
                  <div className="gvis-row"><span>Dacă fiecare ține ca în istoric</span><b>{(hist * 100).toFixed(hist < 0.01 ? 2 : 1)}%</b></div>
                  <div className="gvis-track hist" role="img" aria-label={`Șansă istorică independentă ${(hist * 100).toFixed(1)} la sută`}><i style={{ width: pct(hist) }} /></div>
                </>}
                {!measured && <p className="gvis-ev">EV model {(ev * 100).toFixed(0)}%{bonus ? ` · SuperBonus +${Math.round(bonus * 100)}%` : ''}</p>}
              </div>
            </div>
            {measured && <p className="gstudio-note">{recentHit != null
              ? `Ultimele 30 de zile, pe selecție: ${Math.round(recentHit * 100)}% din ${recent.w30!.settled}. ${g.legs.length} selecții independente ar fi în jur de ${Math.round((recentHit ** g.legs.length) * 100)}%. Arhiva veche, 354, stă la 75% și nu e săptămâna asta.`
              : `Modelul dă o șansă mai mică decât arhiva veche. ${g.legs.length === 2 ? 'Două selecții independente, la 75%, ar fi în jur de 56%.' : `${g.legs.length} selecții independente nu păstrează 75%.`} Nu e o garanție.`}
            </p>}
            {bonus > 0 && !measured && <p className="px-1 text-[11px] text-muted-foreground">SuperBonus <b className="text-win">+{Math.round(bonus * 100)}%</b> din profit ({g.legs.filter((c) => c.odds >= 1.35).length} selecții de la 1.35). La 2 lei: <b className="text-foreground">{Math.round(2 * (g.ticket.total_odds + (g.ticket.total_odds - 1) * bonus)).toLocaleString('ro-RO')} lei</b>.</p>}
            <ul className="glegs">
              {g.legs.map((c) => (
                <li key={cid(c)}>
                  <div className="gleg-top">
                    <Link to={`/meci/${c.m.id}`} className="underline decoration-dotted underline-offset-2" title="Deschide analiza meciului">{c.m.home.name} – {c.m.away.name}</Link>
                    <b>{c.odds.toFixed(2)}</b>
                  </div>
                  <div className="gleg-sub">{c.p.label} · {String(c.p.id).startsWith('rec-') ? 'șansă onestă' : 'model'} {(c.pAdj * 100).toFixed(0)}%{anaIds?.has(c.m.id) ? ' · 🔎 analiză' : ''}</div>
                  <div className="gvis-track thin" aria-hidden><i style={{ width: `${(c.odds / maxOdd) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
            <TicketCard t={g.ticket} />
            <details className="rounded-xl border px-3 py-2 text-xs">
              <summary className="cursor-pointer font-semibold">Schimbă sau fixează selecții</summary>
              <ul className="mt-1.5 divide-y">
                {g.legs.map((c) => (
                  <li key={cid(c)} className="flex items-center gap-2 py-1.5">
                    <span className="min-w-0 flex-1"><b>{c.p.label}</b> · {c.m.home.name} – {c.m.away.name} · {c.odds.toFixed(2)}</span>
                    <button type="button" className={`press rounded-full border px-2.5 py-1 font-semibold ${locked.has(cid(c)) ? 'border-primary bg-primary/15 text-primary' : ''}`} onClick={() => toggleLock(c)}>{locked.has(cid(c)) ? 'Fixată' : 'Fixează'}</button>
                    <button type="button" className="press rounded-full border px-2.5 py-1 font-semibold" onClick={() => swap(gi, c)}>Schimbă</button>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-muted-foreground">„Fixează” păstrează selecția la următoarea generare. „Schimbă” pune alt meci, cu o cotă apropiată.</p>
            </details>
          </div>
        );
      })}
    </div>
  );
}

const lgKey = (m: Match) => `${m.league.country ?? ''}|${m.league.name}`;

/** Lista de ligi: bifezi ce vrei (nimic bifat = toate), cu căutare, grupate pe țară. */
function LeaguePicker({ matches, value, onChange }: { matches: Match[]; value: string[]; onChange: (v: string[]) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => {
    const cnt = new Map<string, number>();
    for (const m of matches) cnt.set(lgKey(m), (cnt.get(lgKey(m)) ?? 0) + 1);
    const by = new Map<string, Array<[string, string, number]>>();
    for (const [k, n] of cnt) { const [c, l] = k.split('|'); const ql = q.trim().toLowerCase();
      if (ql && !`${c} ${l}`.toLowerCase().includes(ql)) continue;
      const g = c || 'Altele'; by.set(g, [...(by.get(g) ?? []), [k, l, n]]); }
    return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ro')).map(([c, ls]) => [c, ls.sort((a, b) => a[1].localeCompare(b[1], 'ro'))] as const);
  }, [matches, q]);
  const sel = new Set(value);
  const tog = (k: string) => { const n = new Set(sel); if (n.has(k)) n.delete(k); else n.add(k); onChange([...n]); };
  return (
    <div className="col-span-full text-xs">
      <button type="button" className="press w-full rounded-xl border px-3 py-2 text-left font-semibold" aria-expanded={open} onClick={() => setOpen(!open)}>
        Alege ligile: {value.length ? `${value.length} bifate` : 'toate'} {open ? '▴' : '▾'}</button>
      {open && <div className="mt-1.5 rounded-xl border p-2">
        <div className="flex gap-2"><input className="input h-9 flex-1" placeholder="Caută țară sau ligă" value={q} onChange={(e) => setQ(e.target.value)} />
          {value.length > 0 && <button type="button" className="font-semibold text-primary" onClick={() => onChange([])}>Toate</button>}</div>
        <div className="mt-2 max-h-72 space-y-2 overflow-y-auto">
          {groups.map(([c, ls]) => { const all = ls.every(([k]) => sel.has(k)); return (
            <div key={c}>
              <label className="flex min-h-9 items-center gap-2 font-bold"><input type="checkbox" checked={all} onChange={() => { const n = new Set(sel); ls.forEach(([k]) => (all ? n.delete(k) : n.add(k))); onChange([...n]); }} />{c}</label>
              {ls.map(([k, l, n]) => <label key={k} className="ml-5 flex min-h-9 items-center gap-2"><input type="checkbox" checked={sel.has(k)} onChange={() => tog(k)} /><span className="flex-1">{l}</span><span className="text-muted-foreground">{n}</span></label>)}
            </div>); })}
          {!groups.length && <p className="text-muted-foreground">Nicio ligă găsită.</p>}
        </div>
      </div>}
    </div>
  );
}

/** Card de pas: titlu numerotat, rezumat când e închis. */
function GenCard({ n, title, summary, open, tone = 'primary', icon, children }: { n: number; title: string; summary: string; open?: boolean; tone?: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <details className="gen-card gen-tone group" open={open} style={{ '--acc': `var(--${tone})` } as React.CSSProperties}>
      <summary className="relative flex min-h-[68px] cursor-pointer list-none items-center gap-3 px-3.5">
        <span className="sec-icon relative" aria-hidden>{icon ?? n}<span className="gen-step-n">{n}</span></span>
        <span className="min-w-0 flex-1"><span className="font-display block text-[16px] font-black">{title}</span><span className="block truncate text-[11px] text-muted-foreground">{summary}</span></span>
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[hsl(var(--acc)/0.14)] text-xs text-[hsl(var(--acc))] transition-transform group-open:rotate-180" aria-hidden>▾</span>
      </summary>
      <div className="space-y-4 px-4 pb-4">{children}</div>
    </details>
  );
}

/** Slider dublu (min–max) din două range-uri suprapuse. */
function DualRange({ label, min, max, step, lo, hi, fmt, onChange }: { label: string; min: number; max: number; step: number; lo: number; hi: number; fmt: (v: number) => string; onChange: (lo: number, hi: number) => void }) {
  const pc = (v: number) => ((v - min) / (max - min)) * 100;
  return (
    <div className="text-xs text-muted-foreground">
      <div className="flex justify-between"><span>{label}</span><b className="num text-foreground">{fmt(lo)} – {fmt(hi)}</b></div>
      <div className="dual mt-2" style={{ ['--a' as string]: `${pc(lo)}%`, ['--b' as string]: `${pc(hi)}%` }}>
        <input type="range" aria-label={`${label}: minim`} min={min} max={max} step={step} value={lo} onChange={(e) => onChange(Math.min(Number(e.target.value), hi), hi)} />
        <input type="range" aria-label={`${label}: maxim`} min={min} max={max} step={step} value={hi} onChange={(e) => onChange(lo, Math.max(Number(e.target.value), lo))} />
      </div>
    </div>
  );
}

/** Pasul „Piețe”: cele alese sus (se scot cu ×), căutare, categoriile pe file orizontale și piețele categoriei pe plăci. */
function MarketPicker({ groups, toggle, clear, setMany, hot, mq, setMq }: { groups: Set<string>; toggle: (id: string) => void; clear: () => void;
  setMany: (ids: string[], on: boolean) => void; hot: Opt[]; mq: string; setMq: (v: string) => void }) {
  const cats = useMemo(() => [{ title: '🔥 Populare', opts: hot }, ...SECTIONS], [hot]);
  const [cat, setCat] = useState(cats[0].title);
  const q = mq.trim().toLowerCase();
  const chosen = OPTS.filter((o) => groups.has(o.id));
  const shown = q
    ? cats.slice(1).map((c) => ({ title: c.title, opts: c.opts.filter((o) => o.label.toLowerCase().includes(q)) })).filter((c) => c.opts.length)
    : cats.filter((c) => c.title === cat);
  const Tile = ({ o }: { o: Opt }) => {
    const on = groups.has(o.id);
    return (
      <button type="button" aria-pressed={on} onClick={() => toggle(o.id)} className={`mk-tile press ${on ? 'mk-tile-on' : ''}`}>
        <span className="min-w-0 flex-1 text-left leading-snug">{o.id === 'g05c75' && <span className="mk-tag">măsurat</span>}{o.label}</span>
        <span className={`mk-check ${on ? 'on' : ''}`} aria-hidden>{on ? '✓' : '+'}</span>
      </button>
    );
  };
  return (
    <div className="space-y-3">
      <div className="mk-tray">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Alese · <b className="num text-[hsl(var(--acc))]">{chosen.length}</b></span>
          {chosen.length > 0 && <button type="button" className="text-[11px] font-bold text-muted-foreground" onClick={clear}>Golește</button>}
        </div>
        {chosen.length ? (
          <div className="flex flex-wrap gap-1.5">
            {chosen.map((o) => (
              <button key={o.id} type="button" onClick={() => toggle(o.id)} className="mk-chosen press" aria-label={`Scoate ${o.label}`}>{o.label}<span aria-hidden className="opacity-80">×</span></button>
            ))}
          </div>
        ) : <p className="text-[11px] text-muted-foreground">Nicio piață aleasă. Atinge plăcile de mai jos.</p>}
      </div>
      <div className="relative">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden>⌕</span>
        <input className="input h-11 min-h-0 rounded-2xl pl-9 text-sm" placeholder="Caută piață (ex: sub 3.5, GG, cornere)…" value={mq} onChange={(e) => setMq(e.target.value)} />
      </div>
      {!q && (
        <div className="mk-rail" role="tablist" aria-label="Categorii de piețe">
          {cats.map((c) => {
            const n = c.opts.filter((o) => groups.has(o.id)).length;
            return (
              <button key={c.title} type="button" role="tab" aria-selected={cat === c.title} onClick={() => setCat(c.title)} className={`mk-cat press ${cat === c.title ? 'mk-cat-on' : ''}`}>
                {c.title}{n > 0 && <span className="mk-cat-n num">{n}</span>}
              </button>
            );
          })}
        </div>
      )}
      {shown.map((c) => {
        const all = c.opts.length > 0 && c.opts.every((o) => groups.has(o.id));
        return (
          <div key={c.title} className="space-y-2">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[12px] font-extrabold">{c.title} <span className="num font-semibold text-muted-foreground">· {c.opts.length}</span></span>
              <button type="button" className="text-[11px] font-bold text-[hsl(var(--acc))]" onClick={() => setMany(c.opts.map((o) => o.id), !all)}>{all ? 'Niciuna' : 'Toate'}</button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">{c.opts.map((o) => <Tile key={o.id} o={o} />)}</div>
          </div>
        );
      })}
      {q && !shown.length && <p className="text-[12px] text-muted-foreground">Nicio piață cu „{mq}”.</p>}
    </div>
  );
}
