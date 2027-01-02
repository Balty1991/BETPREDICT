/**
 * „Robotul” din browser: construiește bilete acumulator și propunerea de piramidă din
 * predicțiile deja publicate (fără niciun apel API). Pipeline-ul de pe server face același
 * lucru zilnic (api/tickets, api/pyramid); aici îl folosim pentru „Generează din nou”,
 * pentru variantele cu reguli proprii și când serverul n-a publicat încă biletele.
 */
import type { Day, Match, Prediction, Ticket, TicketLeg, LegResult, TicketStatus } from './types';
import { roTime } from './format';
import { marketKey, settleSelection, isFinished, VOID_STATUSES, qWon } from './markets';
import { correlatedChance } from './correlate';
import { bonusOn } from './value';

export interface Candidate { m: Match; p: Prediction; odds: number; pAdj: number; lo: number; lp: number; estimated: boolean }
export const evAdj = (c: Candidate) => c.pAdj * c.odds - 1;

export interface PoolOptions {
  minOdds: number;
  allowEstimated: boolean;
  onlyUpcoming?: boolean;
  now?: number;
  /** include și piețele sub pragul de EV (pentru „Bilet sigur”) */
  includeUnhealthy?: boolean;
}

/** Blend logit model/piață. 0.50 = implicitul din optimizer (fără corecția învățată). 0.10 = p_honest de pe server. */
export const SHRINK_MODEL_WEIGHT = 0.5;
export const HONEST_MODEL_WEIGHT = 0.1;
const LOCAL_ESTIMATE = 'Estimare locală: blend logit, fără corecțiile învățate și fără Monte Carlo. Biletele publicate de server sunt sursa de adevăr.';

function logit(p: number): number {
  const x = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return Math.log(x / (1 - x));
}
export function logitBlend(p: number, odds: number, pMarket: number | null | undefined, modelWeight: number): number {
  const mkt = pMarket != null && pMarket > 0 && pMarket < 1 ? pMarket : Math.min(0.97, (1 / odds) / 1.05);
  const z = modelWeight * logit(p) + (1 - modelWeight) * logit(mkt);
  return Math.min(0.995, Math.max(0.005, 1 / (1 + Math.exp(-z))));
}
/** Probabilitate prudentă la ponderea implicită 0.50. Nu include leg_bias și nu este p_honest. */
export function shrink(p: number, odds: number, pMarket?: number | null): number {
  return logitBlend(p, odds, pMarket, SHRINK_MODEL_WEIGHT);
}

/** Miză sugerată în unități (1u = 1% din bancă): ¼ Kelly, plafonat. 0 dacă EV ≤ 0. */
export function suggestedStake(p: number, odds: number, cap: number): number {
  const ev = p * odds - 1;
  if (odds <= 1 || ev <= 0) return 0;
  return Math.round(Math.max(0.05, Math.min(cap, 0.25 * (ev / (odds - 1)) * 100)) * 100) / 100;
}
export const STAKE_CAP: Record<number, number> = { 50: 0.5, 100: 0.3, 500: 0.15, 2: 2 };
/** Plafon pentru bilete manuale, după cota totală (aceeași scară ca biletele Robotului). */
export function manualStakeCap(total: number): number { return total <= 3 ? 2 : total <= 20 ? 0.5 : total <= 75 ? 0.3 : 0.15; }
/** Bilet manual: probabilitate prudentă (model tras 50% spre piață) și miza sugerată ¼ Kelly. */
export function manualTicketMetrics(legs: Array<{ match_id?: number; market?: string; selection?: string; line?: number | null; p?: number | null; odds: number; p_market?: number | null }>): { total: number; pAdj: number | null; evAdj: number | null; stakeUnits: number; correlated: boolean; unknown: boolean } {
  const total = legs.reduce((a, l) => a * l.odds, 1);
  const empty = { total, pAdj: null as number | null, evAdj: null as number | null, stakeUnits: 0, correlated: false, unknown: false };
  if (!legs.length || legs.some((l) => l.p == null)) return empty;
  const prepared = legs.map((l) => ({ match_id: l.match_id, market: l.market ?? '', selection: l.selection ?? '', line: l.line, p: shrink(l.p!, l.odds, l.p_market) }));
  const corr = correlatedChance(prepared);
  if (corr.unknown || corr.p == null) return { ...empty, correlated: corr.correlated, unknown: true };
  return { total, pAdj: corr.p, evAdj: corr.p * total - 1, stakeUnits: suggestedStake(corr.p, total, manualStakeCap(total)), correlated: corr.correlated, unknown: false };
}

export function buildPool(days: Day[], opts: PoolOptions): Candidate[] {
  const now = opts.now ?? Date.now();
  const out: Candidate[] = [];
  for (const d of days) for (const m of d.matches) {
    if (opts.onlyUpcoming !== false) {
      if (m.status !== 'notstarted') continue;
      if (Date.parse(m.kickoff_utc) < now + 5 * 60 * 1000) continue;
    }
    for (const p of m.predictions) {
      if (p.market_healthy === false && !opts.includeUnhealthy) continue;
      if (p.market === 'corners') continue;
      const odds = p.odds;
      if (odds == null) continue; // fără cotă reală → nu intră niciodată în bilete
      const estimated = false;
      if (odds < opts.minOdds || p.p <= 0.05) continue;
      const pAdj = shrink(p.p, odds, estimated ? null : p.p_market);
      out.push({ m, p, odds, pAdj, lo: Math.log(odds), lp: Math.log(pAdj), estimated });
    }
  }
  return out;
}

export function legFromCandidate(c: Candidate): TicketLeg {
  return {
    prediction_id: c.p.id, match_id: c.m.id, kickoff_utc: c.m.kickoff_utc, league: c.m.league.name,
    home: c.m.home.name, away: c.m.away.name, market: c.p.market, line: c.p.line, selection: c.p.selection,
    label: c.p.label, odds: c.odds, p: c.p.p, grade: c.p.grade ?? null, result: null,
    // pentru „Joacă pe Superbet”: meciul și selecția din oferta Superbet
    sb_event_id: c.m.superbet_event_id ?? (c.m.superbet_url ? /-(\d+)$/.exec(c.m.superbet_url)?.[1] ?? null : null),
    superbet_url: c.m.superbet_url ?? null, sb_pick: c.p.sb_pick ?? null, bb_picks: c.p.bb_picks ?? null, bb_steps: c.p.bb_steps ?? null,
    reasons: legReasons(c),
  };
}

export function legReasons(c: Candidate): string[] {
  const r: string[] = [];
  const implied = 1 / c.odds;
  r.push(`Robot ${(c.p.p * 100).toFixed(0)}% vs. cotă ${(implied * 100).toFixed(0)}% → ${c.p.p > implied ? 'peste piață' : 'șansă mare'}`);
  if (c.estimated) r.push('⚠ cotă estimată (lipsește cota reală în sursa gratuită)');
  for (const x of (c.p.reasons ?? []).slice(0, 3)) if (!r.includes(x) && !x.startsWith('Probabilitate Robot')) r.push(x);
  if (c.p.grade) r.push(`Grad ${c.p.grade}${c.p.confidence ? ` · încredere ${c.p.confidence}/100` : ''}`);
  r.push(`${c.m.league.name}, ${roTime(c.m.kickoff_utc)}`);
  return r.slice(0, 5);
}

export interface VariantSpec {
  id: string;
  label: string;
  describe: string;
  filter: (c: Candidate) => boolean;
  /** cost per selecție: mai mic = mai bun (bilet cu probabilitate maximă la cota-țintă) */
  cost: (c: Candidate) => number;
}

const efficiency = (c: Candidate) => -c.lp / c.lo; // ≈1 la cotă corectă; <1 = valoare

export const VARIANTS: VariantSpec[] = [
  { id: 'echilibrat', label: 'Echilibrat', describe: 'Probabilitate prudentă maximă la cota-țintă, cu bonus pentru valoare', filter: (c) => c.odds <= 2.6, cost: (c) => efficiency(c) - 0.5 * evAdj(c) - (c.p.p >= 0.6 && c.odds <= 2.2 ? 0.05 : 0) },
  { id: 'valoare', label: 'Valoare', describe: 'Cele mai mari valori EV (ajustate spre piață), mai puține selecții', filter: (c) => c.odds >= 1.3, cost: (c) => efficiency(c) - 1.5 * evAdj(c) },
  { id: 'ancora_surpriza', label: 'Ancoră + Surpriză', describe: 'Favoriți 1.15–1.70 (p prudent ≥ 62%) + 1–2 selecții de valoare la 2.30–3.60', filter: (c) => (c.odds <= 1.7 && c.pAdj >= 0.62) || (c.odds >= 2.3 && c.odds <= 3.6), cost: (c) => (c.odds >= 2.3 ? efficiency(c) - 0.3 : efficiency(c)) },
  { id: 'goluri', label: 'Goluri', describe: 'Doar piețe de goluri (Peste/Sub, GG/NG)', filter: (c) => c.p.market === 'over_under' || c.p.market === 'btts', cost: (c) => efficiency(c) - 0.5 * evAdj(c) },
];

/** Doar selecții A/B, cote reale, EV > 0 după ajustarea spre piață; p prudent minim pe selecție (plafon pe cele improbabile). */
export const TARGETS: Array<{ target: number; kind: string; min: number; max: number; nMin: number; nMax: number; realistic: string; minLegP: number }> = [
  { target: 50, kind: 'acca_50', min: 42, max: 63, nMin: 4, nMax: 9, realistic: '~1,5–3%', minLegP: 0.42 },
  { target: 100, kind: 'acca_100', min: 85, max: 125, nMin: 5, nMax: 11, realistic: '~0,7–1,5%', minLegP: 0.38 },
  { target: 500, kind: 'acca_500', min: 425, max: 900, nMin: 7, nMax: 14, realistic: '~0,1–0,3%', minLegP: 0.33 },
];

interface BeamState { idx: number[]; lo: number; lp: number; cost: number; leagues: Map<string, number>; matches: Set<number> }

function sameLeaguePairs(legs: Candidate[]): number {
  const c = new Map<string, number>();
  for (const l of legs) c.set(l.m.league.name, (c.get(l.m.league.name) ?? 0) + 1);
  let pairs = 0;
  for (const v of c.values()) pairs += (v * (v - 1)) / 2;
  return pairs;
}

export function ticketProbability(legs: Array<{ pAdj: number; m: Match }>): number {
  let p = 1;
  for (const l of legs) p *= l.pAdj;
  return p * Math.pow(0.985, sameLeaguePairs(legs as Candidate[]));
}

/**
 * Căutare în fascicul: adaugă selecții (max. 1 pe meci, max. 2 pe ligă, 4 la biletele lungi) până când cota totală
 * intră în intervalul țintei; păstrează combinațiile cu cel mai mic „cost” mediu pe unitate de cotă.
 */
export function beamSearch(pool: Candidate[], t: { min: number; max: number; nMin: number; nMax: number }, cost: (c: Candidate) => number, banned: Set<string>, width = 80, leagueCap = 2): Candidate[] | null {
  const long = t.nMax > 12;
  const cands = pool.filter((c) => !banned.has(String(c.p.id))).map((c) => ({ c, k: cost(c) })).sort((a, b) => a.k - b.k).slice(0, long ? 90 : 180);
  const beamW = long ? 28 : width;
  const lmin = Math.log(t.min), lmax = Math.log(t.max);
  let beam: BeamState[] = [{ idx: [], lo: 0, lp: 0, cost: 0, leagues: new Map(), matches: new Set() }];
  let best: { s: BeamState; score: number } | null = null;
  for (let depth = 0; depth < t.nMax; depth++) {
    const next: BeamState[] = [];
    for (const s of beam) {
      const start = s.idx.length ? s.idx[s.idx.length - 1] + 1 : 0;
      for (let i = start; i < cands.length; i++) {
        const { c, k } = cands[i];
        if (s.matches.has(c.m.id)) continue;
        if ((s.leagues.get(c.m.league.name) ?? 0) >= leagueCap) continue;
        const lo = s.lo + c.lo;
        if (lo > lmax) continue;
        const ns: BeamState = { idx: [...s.idx, i], lo, lp: s.lp + c.lp, cost: s.cost + k * c.lo, leagues: new Map(s.leagues).set(c.m.league.name, (s.leagues.get(c.m.league.name) ?? 0) + 1), matches: new Set(s.matches).add(c.m.id) };
        if (lo >= lmin && ns.idx.length >= t.nMin) {
          const score = ns.cost / ns.lo; // cost mediu pe unitate de log-cotă
          if (!best || score < best.score) best = { s: ns, score };
        } else {
          next.push(ns);
        }
      }
    }
    if (!next.length) break;
    // prioritate: cost mediu mic, cu un mic bonus pentru progres spre țintă
    next.sort((a, b) => (a.cost / a.lo - 0.02 * (a.lo / lmin)) - (b.cost / b.lo - 0.02 * (b.lo / lmin)));
    beam = next.slice(0, beamW);
  }
  return best ? best.s.idx.map((i) => cands[i].c) : null;
}

let seq = 0;
export function makeTicket(legs: Candidate[], meta: { kind: string; variant: string; variant_label: string; target?: number; date: string; created_by?: string; reasons?: string[] }): Ticket {
  const total = legs.reduce((a, c) => a * c.odds, 1);
  const pT = ticketProbability(legs);
  const leagues = new Set(legs.map((l) => l.m.league.name)).size;
  return {
    id: `local-${meta.date}-${meta.kind}-${meta.variant}-${Date.now().toString(36)}-${seq++}`,
    kind: meta.kind, variant: meta.variant, variant_label: meta.variant_label, created_by: meta.created_by ?? 'robot',
    date: meta.date, created_at: new Date().toISOString(), target_odds: meta.target ?? null,
    total_odds: Math.round(total * 100) / 100, p_ticket: pT, ev: pT * total - 1, status: 'pending',
    stake_units: suggestedStake(pT, total, STAKE_CAP[meta.target ?? 0] ?? 0.15),
    legs_count: legs.length, settled_legs: 0,
    legs: [...legs].sort((a, b) => a.m.kickoff_utc.localeCompare(b.m.kickoff_utc)).map(legFromCandidate),
    reasons: [...(meta.reasons ?? [`${legs.length} selecții din ${leagues} ligi`, `Cotă medie ${(Math.pow(total, 1 / legs.length)).toFixed(2)}`, legs.some((l) => l.estimated) ? 'Conține cote estimate' : 'Doar cote reale']), LOCAL_ESTIMATE],
  };
}

export function generateAccumulators(allPool: Candidate[], date: string, opts: { targets?: number[]; variants?: string[]; seedBan?: Set<string> } = {}): Ticket[] {
  const out: Ticket[] = [];
  // ROI pozitiv: doar selecții A/B cu cote reale și EV > 0 după ajustarea spre piață
  const positive = allPool.filter((c) => !c.estimated && evAdj(c) > 0 && (c.p.grade === 'A' || c.p.grade === 'B'));
  for (const t of TARGETS) {
    if (opts.targets && !opts.targets.includes(t.target)) continue;
    const pool = positive.filter((c) => c.pAdj >= t.minLegP);
    const usage = new Map<string, number>();
    const prevSets: Set<string>[] = [];
    for (const v of VARIANTS) {
      if (opts.variants && !opts.variants.includes(v.id)) continue;
      const banned = new Set<string>(opts.seedBan ?? []);
      for (const [id, n] of usage) if (n >= 2) banned.add(id);
      let legs: Candidate[] | null = null;
      for (let attempt = 0; attempt < 3 && !legs; attempt++) {
        const res = beamSearch(pool.filter(v.filter), t, v.cost, banned);
        if (!res) break;
        const ids = new Set(res.map((c) => String(c.p.id)));
        const tooSimilar = prevSets.some((s) => [...ids].filter((x) => s.has(x)).length / ids.size > 0.5);
        if (tooSimilar) {
          // excludem cea mai „folosită” selecție și reîncercăm
          const shared = res.filter((c) => prevSets.some((s) => s.has(String(c.p.id))));
          shared.slice(0, Math.ceil(shared.length / 2)).forEach((c) => banned.add(String(c.p.id)));
          continue;
        }
        legs = res;
      }
      if (!legs) continue;
      const pT = ticketProbability(legs);
      if (pT * legs.reduce((a, c) => a * c.odds, 1) - 1 <= 0) continue; // mai bine niciun bilet decât unul cu EV negativ
      legs.forEach((c) => usage.set(String(c.p.id), (usage.get(String(c.p.id)) ?? 0) + 1));
      prevSets.push(new Set(legs.map((c) => String(c.p.id))));
      out.push(makeTicket(legs, { kind: t.kind, variant: v.id, variant_label: v.label, target: t.target, date, reasons: [v.describe, `Șansă realistă pentru cota ~${t.target}: ${t.realistic}`] }));
    }
  }
  return out;
}

/* ───────────────────────────── Bilet sigur (~2 / ~3 / ~5) ───────────────────────────── */

/** Favoriți clari la cote mici; se publică mereu, chiar și cu EV ușor negativ (marcat clar). */
export const SAFE_TARGETS: Array<{ target: number; min: number; max: number; nMin: number; nMax: number }> = [
  { target: 2, min: 1.8, max: 2.3, nMin: 2, nMax: 5 },
  { target: 3, min: 2.7, max: 3.45, nMin: 3, nMax: 7 },
  { target: 5, min: 4.5, max: 5.75, nMin: 5, nMax: 10 },
];
const SAFE_LEVELS: Array<{ lo: number; hi: number; grades: string[]; minP: number; text: string }> = [
  { lo: 1.2, hi: 1.4, grades: ['A', 'B'], minP: 0, text: 'cote 1.20–1.40, încredere mare/bună (A/B)' },
  { lo: 1.15, hi: 1.4, grades: ['A', 'B'], minP: 0, text: 'cote 1.15–1.40, încredere mare/bună (A/B)' },
  { lo: 1.15, hi: 1.4, grades: ['A', 'B', 'C'], minP: 0.72, text: 'cote 1.15–1.40, încredere A/B/C cu șansă ≥ 72%' },
];
export const SAFE_STAKE_INFO = 0.1;

export function generateSafeTickets(allPool: Candidate[], date: string, banned: Set<string> = new Set()): Ticket[] {
  const out: Ticket[] = [];
  const used = new Map<string, number>();
  for (const t of SAFE_TARGETS) {
    let legs: Candidate[] | null = null;
    let text = '';
    for (const lv of SAFE_LEVELS) {
      const pool = allPool.filter((c) => !c.estimated && c.odds >= lv.lo && c.odds <= lv.hi && lv.grades.includes(c.p.grade ?? 'D') && c.p.p >= lv.minP);
      // cost mic = probabilitate calibrată mare pe unitate de cotă; penalizăm reutilizarea
      legs = beamSearch(pool, t, (c) => -Math.log(c.p.p) / c.lo + 0.15 * (used.get(String(c.p.id)) ?? 0), banned, 60);
      if (legs) { text = lv.text; break; }
    }
    if (!legs) continue;
    legs.forEach((c) => used.set(String(c.p.id), (used.get(String(c.p.id)) ?? 0) + 1));
    const tk = makeTicket(legs, { kind: 'acca_safe', variant: 'sigur', variant_label: 'Bilet sigur', target: t.target, date,
      reasons: [`Favoriți clari: ${text}`, 'Selecțiile cu cea mai mare probabilitate calibrată (o selecție pe meci, max. 2 pe ligă)'] });
    const ev = tk.ev ?? 0;
    tk.stake_units = ev > 0 ? suggestedStake(tk.p_ticket ?? 0, tk.total_odds, 1) : SAFE_STAKE_INFO;
    tk.safe = true;
    out.push(tk);
  }
  return out;
}

export const isSafeTicket = (t: Pick<Ticket, 'kind' | 'safe'>) => t.safe === true || t.kind === 'acca_safe';

/** Profil selectabil. Nu înlocuiește variantele implicite și nu coboară pragul de EV. */
export const PREFERINTE = {
  minOdds: 1.4,
  markets: ['over_under', 'double_chance'] as const,
  maxLegs: 4,
  pyramid: { band: [1.85, 2.2] as [number, number], maxLegs: 4, minP: 0.5, minEv: 0, maxSteps: 5, startBankUnits: 10 },
};

export function generatePreferinte(pool: Candidate[], date: string): { ticket: Ticket | null; reason: string } {
  const markets = new Set<string>(PREFERINTE.markets);
  const best = new Map<number, Candidate>();
  let other = 0, low = 0, neg = 0;
  for (const c of pool) {
    if (!markets.has(c.p.market)) { other++; continue; }
    if (c.odds < PREFERINTE.minOdds) { low++; continue; }
    const pH = logitBlend(c.p.p, c.odds, c.p.p_market, HONEST_MODEL_WEIGHT);
    if (pH * c.odds - 1 <= 0) { neg++; continue; }
    const prev = best.get(c.m.id);
    const prevH = prev ? logitBlend(prev.p.p, prev.odds, prev.p.p_market, HONEST_MODEL_WEIGHT) : -1;
    if (!prev || pH * c.odds - 1 > prevH * prev.odds - 1) best.set(c.m.id, c);
  }
  const ranked = [...best.values()].sort((a, b) => {
    const ah = logitBlend(a.p.p, a.odds, a.p.p_market, HONEST_MODEL_WEIGHT) * a.odds;
    const bh = logitBlend(b.p.p, b.odds, b.p.p_market, HONEST_MODEL_WEIGHT) * b.odds;
    return bh - ah;
  });
  const legs: Candidate[] = [];
  for (const c of ranked) {
    if (legs.length >= PREFERINTE.maxLegs) break;
    const trial = [...legs, { ...c, pAdj: logitBlend(c.p.p, c.odds, c.p.p_market, HONEST_MODEL_WEIGHT) }];
    const pT = trial.reduce((a, x) => a * x.pAdj, 1);
    const oT = trial.reduce((a, x) => a * x.odds, 1);
    if (pT * oT - 1 <= 0) continue;
    legs.push(trial[trial.length - 1]);
  }
  if (!legs.length) {
    return { ticket: null, reason: `Fără recomandare în profilul preferințe: ${other} în afara Peste/Sub și Șansă Dublă, ${low} sub 1.40, ${neg} cu EV onest ≤ 0. Pragurile nu se relaxează.` };
  }
  const tagged = legs.map((c) => ({ ...c, pAdj: logitBlend(c.p.p, c.odds, c.p.p_market, HONEST_MODEL_WEIGHT) }));
  const ticket = makeTicket(tagged, {
    kind: 'acca_value', variant: 'preferinte', variant_label: 'Profil preferințe', date,
    reasons: [
      'Doar fotbal, Peste/Sub și Șansă Dublă, cotă ≥ 1.40, maximum 4 meciuri, un eveniment pe meci.',
      `Piramidă din profil, dacă o folosești local: țintă ~2.00, max ${PREFERINTE.pyramid.maxSteps} pași, bancă ${PREFERINTE.pyramid.startBankUnits} unități de simulare (nu lei).`,
      'Șansă calculată ca pe server (10% model / 90% piață). Estimare locală, nu Monte Carlo.',
    ],
  });
  return { ticket, reason: ticket.reasons?.[0] ?? '' };
}

/* ───────────────────────────── Piramida ~2.00 ───────────────────────────── */

export interface PyramidPick { status: 'pick' | 'no_bet'; reason: string; main: Ticket | null; alternatives: Ticket[] }

export function pyramidSelect(pool: Candidate[], date: string, rules = { band: [1.85, 2.2] as [number, number], maxLegs: 4, minP: 0.5, minEv: 0 }): PyramidPick {
  const cands = pool
    .filter((c) => c.pAdj >= 0.55 && c.odds <= rules.band[1] && !c.estimated && (c.p.grade ? ['A', 'B'].includes(c.p.grade) : true))
    .sort((a, b) => b.pAdj - a.pAdj)
    .slice(0, 50);
  type Combo = { legs: Candidate[]; odds: number; p: number };
  const combos: Combo[] = [];
  const consider = (legs: Candidate[]) => {
    const ids = new Set(legs.map((l) => l.m.id));
    if (ids.size !== legs.length) return;
    const odds = legs.reduce((a, c) => a * c.odds, 1);
    if (odds < rules.band[0] || odds > rules.band[1]) return;
    combos.push({ legs, odds, p: ticketProbability(legs) });
  };
  const N = cands.length;
  for (let i = 0; i < N; i++) {
    consider([cands[i]]);
    for (let j = i + 1; j < N; j++) {
      if (cands[i].odds * cands[j].odds > rules.band[1]) continue;
      consider([cands[i], cands[j]]);
      if (rules.maxLegs < 3) continue;
      for (let k = j + 1; k < Math.min(N, 40); k++) {
        const o3 = cands[i].odds * cands[j].odds * cands[k].odds;
        if (o3 > rules.band[1]) continue;
        consider([cands[i], cands[j], cands[k]]);
        if (rules.maxLegs < 4) continue;
        for (let l = k + 1; l < Math.min(N, 30); l++) {
          if (o3 * cands[l].odds > rules.band[1]) continue;
          consider([cands[i], cands[j], cands[k], cands[l]]);
        }
      }
    }
  }
  combos.sort((a, b) => b.p - a.p);
  const chosen: Combo[] = [];
  for (const c of combos) {
    if (chosen.length >= 3) break;
    const ids = new Set(c.legs.map((l) => l.m.id));
    if (chosen.some((x) => x.legs.filter((l) => ids.has(l.m.id)).length >= Math.max(1, Math.ceil(ids.size / 2)))) continue;
    chosen.push(c);
  }
  const best = chosen[0];
  if (!best) return { status: 'no_bet', reason: 'Nicio combinație de 1–4 meciuri cu cota 1.85–2.20 și selecții de grad A/B azi.', main: null, alternatives: [] };
  const ev = best.p * best.odds - 1;
  if (best.p < rules.minP || ev < rules.minEv) {
    return { status: 'no_bet', reason: `Cea mai bună combinație are p=${(best.p * 100).toFixed(0)}% și EV ${(ev * 100).toFixed(1)}% — sub pragul p≥${rules.minP * 100}% și EV≥${rules.minEv * 100}%. AZI NU — pauză.`, main: null, alternatives: [] };
  }
  const mk = (c: Combo, i: number) => makeTicket(c.legs, { kind: 'pyramid', variant: i === 0 ? 'principal' : 'alternativa', variant_label: i === 0 ? 'Propunerea zilei' : `Alternativa ${i}`, target: 2, date, reasons: [`p estimat ${(c.p * 100).toFixed(0)}% · EV ${((c.p * c.odds - 1) * 100).toFixed(1)}%`, `${c.legs.length} ${c.legs.length === 1 ? 'meci' : 'meciuri'}, doar grad A/B`] });
  return { status: 'pick', reason: `Combinație p=${(best.p * 100).toFixed(0)}%, EV ${(ev * 100).toFixed(1)}%`, main: mk(best, 0), alternatives: chosen.slice(1).filter((c) => c.p >= rules.minP).map((c, i) => mk(c, i + 1)) };
}

/* ───────────────────────────── Decontare ───────────────────────────── */

export interface MatchResult { status: string; ft?: [number, number] | null; ht?: [number, number] | null; corners?: [number, number] | null; led?: [number, number] | '?' }

/** Selecțiile Stil care depind doar de goluri (scor final + pauză), decontate ca pe server (supersocial.won). */
const SS_GOALS: Record<string, (h: number, a: number, t1: number) => boolean> = {
  R1R2: (h, a, t1) => t1 > 0 && h + a - t1 > 0, G13: (h, a) => h + a >= 1 && h + a <= 3, G24: (h, a) => h + a >= 2 && h + a <= 4,
  G25: (h, a) => h + a >= 2 && h + a <= 5, H13x2: (h, a, t1) => t1 >= 1 && t1 <= 3 && h + a - t1 >= 1 && h + a - t1 <= 3,
  GGO25: (h, a) => (h > 0 && a > 0) || h + a > 2, GG: (h, a) => h > 0 && a > 0, O15: (h, a) => h + a > 1,
  DC1X_O15: (h, a) => h >= a && h + a > 1, DC12_O15: (h, a) => h !== a && h + a > 1,
  R1O15: (h, a, t1) => t1 > 0 && h + a > 1, R1O25: (h, a, t1) => t1 > 0 && h + a > 2, H1O05: (_h, _a, t1) => t1 > 0,
  H1O15: (_h, _a, t1) => t1 > 1, H2G13: (h, a, t1) => h + a - t1 >= 1 && h + a - t1 <= 3, DCX2_O15: (h, a) => a >= h && h + a > 1,
  HO05: (h) => h > 0, AO05: (_h, a) => a > 0, HO15: (h) => h > 1, AO15: (_h, a) => a > 1,
  HG13: (h) => h >= 1 && h <= 3, AG13: (_h, a) => a >= 1 && a <= 3, O25: (h, a) => h + a > 2,
  H1U35: (_h, _a, t1) => t1 <= 3, H1U45: (_h, _a, t1) => t1 <= 4,
  BB_H13x2_O15: (h, a, t1) => t1 >= 1 && t1 <= 3 && h + a - t1 >= 1 && h + a - t1 <= 3,
  BB_HG13_U35: (h, _a, t1) => h >= 1 && h <= 3 && t1 <= 3, BB_AG13_U35: (_h, a, t1) => a >= 1 && a <= 3 && t1 <= 3,
  BB_HG14_U45: (h, _a, t1) => h >= 1 && h <= 4 && t1 <= 4, BB_AG14_U45: (_h, a, t1) => a >= 1 && a <= 4 && t1 <= 4,
  // 27.11: piețele care lipseau (biletele mele cu ele rămâneau „în joc” la nesfârșit)
  H1U05: (_h, _a, t1) => t1 < 1, H1U15: (_h, _a, t1) => t1 <= 1, H1U25: (_h, _a, t1) => t1 <= 2,
  H2G12: (h, a, t1) => h + a - t1 >= 1 && h + a - t1 <= 2, H2G23: (h, a, t1) => h + a - t1 >= 2 && h + a - t1 <= 3,
  H2O05: (h, a, t1) => h + a - t1 > 0, H2O15: (h, a, t1) => h + a - t1 > 1, H2U15: (h, a, t1) => h + a - t1 <= 1, H2U25: (h, a, t1) => h + a - t1 <= 2,
  G12: (h, a) => h + a >= 1 && h + a <= 2, G14: (h, a) => h + a >= 1 && h + a <= 4, G15: (h, a) => h + a >= 1 && h + a <= 5,
  G23: (h, a) => h + a >= 2 && h + a <= 3, G26: (h, a) => h + a >= 2 && h + a <= 6, G34: (h, a) => h + a >= 3 && h + a <= 4,
  G35: (h, a) => h + a >= 3 && h + a <= 5, G36: (h, a) => h + a >= 3 && h + a <= 6, G45: (h, a) => h + a >= 4 && h + a <= 5,
  G46: (h, a) => h + a >= 4 && h + a <= 6, U15: (h, a) => h + a <= 1, U25: (h, a) => h + a <= 2, U35: (h, a) => h + a <= 3,
  U45: (h, a) => h + a <= 4, O35: (h, a) => h + a > 3,
  // 10.12: piețele principale din generatorul manual
  O05: (h, a) => h + a > 0, O45: (h, a) => h + a > 4, U55: (h, a) => h + a <= 5,
  M1: (h, a) => h > a, MX: (h, a) => h === a, M2: (h, a) => h < a, DC1X: (h, a) => h >= a, DC12: (h, a) => h !== a, DCX2: (h, a) => h <= a,
  GGN: (h, a) => h === 0 || a === 0,
  DC1X_U35: (h, a) => h >= a && h + a <= 3, DCX2_U35: (h, a) => h <= a && h + a <= 3, DC12_U35: (h, a) => h !== a && h + a <= 3,
  DC1X_U45: (h, a) => h >= a && h + a <= 4, DCX2_U45: (h, a) => h <= a && h + a <= 4, DC12_U45: (h, a) => h !== a && h + a <= 4,
};

const SS_CORNERS: Record<string, (goals: number, corners: number) => boolean> = {
  BB_G05_C65: (g, c) => g > 0 && c > 6, BB_G05_C75: (g, c) => g > 0 && c > 7, BB_G05_C85: (g, c) => g > 0 && c > 8,
  BB_G15_C65: (g, c) => g > 1 && c > 6, BB_G15_C75: (g, c) => g > 1 && c > 7, BB_G15_C85: (g, c) => g > 1 && c > 8,
  C65: (_g, c) => c > 6, C75: (_g, c) => c > 7, C85: (_g, c) => c > 8, C95: (_g, c) => c > 9, C105: (_g, c) => c > 10,
  C115: (_g, c) => c > 11, C125: (_g, c) => c > 12, CU75: (_g, c) => c < 8, CU85: (_g, c) => c < 9, CU95: (_g, c) => c < 10,
  CU105: (_g, c) => c < 11, CU115: (_g, c) => c < 12, CU125: (_g, c) => c < 13, CU145: (_g, c) => c < 15,
  BB_C65_U145: (_g, c) => c > 6 && c < 15,
};
// fiecare echipă peste X cornere (din cornerele gazdelor și ale oaspeților)
const SS_CORNERS_EACH: Record<string, number> = { EC15: 1, EC25: 2, EC35: 3, EC45: 4 };

function fold(s: string) {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/,/g, '.').replace(/\s+/g, ' ').trim();
}

function teamSide(name: string, home: string, away: string): 'h' | 'a' | null {
  const n = fold(name), h = fold(home), a = fold(away);
  if (n.length < 3) return null;
  const hit = (x: string) => !!x && (n === x || x.endsWith(n) || n.endsWith(x));
  if (hit(h)) return 'h';
  if (hit(a)) return 'a';
  return null;
}

function lineOk(dir: string, value: number, line: number) { return dir === 'peste' ? value > line : value < line; }

function sideOk(code: string, h: number, a: number): boolean | null {
  if (code === '1') return h > a;
  if (code === '2') return h < a;
  if (code === 'x') return h === a;
  if (code === '1x') return h >= a;
  if (code === 'x2') return h <= a;
  if (code === '12') return h !== a;
  return null;
}

/** O bucată de Bet Builder. `null` = știm textul, dar lipsește scorul (cornere sau pauză). `undefined` = text necunoscut. */
function oneClause(bit: string, home: string, away: string, res: MatchResult): boolean | null | undefined {
  const h = res.ft![0], a = res.ft![1], ft = h + a;
  const corners = res.corners ? res.corners[0] + res.corners[1] : null;
  let m = /^(peste|sub) ([0-9.]+) (goluri|cornere)$/.exec(bit);
  if (m) return m[3] === 'goluri' ? lineOk(m[1], ft, Number(m[2])) : (corners == null ? null : lineOk(m[1], corners, Number(m[2])));
  m = /^egal sau (.+) castiga$/.exec(bit) ?? /^(.+) castiga sau egal$/.exec(bit);
  if (m) {
    const side = teamSide(m[1], home, away);
    return side == null ? undefined : side === 'h' ? h >= a : a >= h;
  }
  m = /^(.+) (peste|sub) ([0-9.]+) goluri$/.exec(bit);
  if (m) {
    const side = teamSide(m[1], home, away);
    return side == null ? undefined : lineOk(m[2], side === 'h' ? h : a, Number(m[3]));
  }
  m = /^(.+) castiga$/.exec(bit);
  if (m) {
    const side = teamSide(m[1], home, away);
    return side == null ? undefined : side === 'h' ? h > a : a > h;
  }
  return undefined;
}

function builderFlags(leg: TicketLeg, res: MatchResult): Array<boolean | null> | null {
  const sel = leg.selection || '';
  const cut = sel.indexOf('|');
  const market = fold(cut >= 0 ? sel.slice(0, cut) : '');
  const outcome = fold(cut >= 0 ? sel.slice(cut + 1) : sel || leg.label || '');
  const h = res.ft![0], a = res.ft![1], ft = h + a;
  const ht = res.ht ? res.ht[0] + res.ht[1] : null;
  if (market.includes('prima repriza') && market.includes('total goluri')) {
    const m = /^(peste|sub) ([0-9.]+) & (peste|sub) ([0-9.]+)$/.exec(outcome);
    if (!m) return null;
    return [ht == null ? null : lineOk(m[1], ht, Number(m[2])), lineOk(m[3], ft, Number(m[4]))];
  }
  if ((market.startsWith('1x2') || market.startsWith('sansa dubla')) && market.includes('total goluri')) {
    const m = /^(\S+) & (peste|sub) ([0-9.]+)$/.exec(outcome);
    const side = m ? sideOk(m[1], h, a) : null;
    if (!m || side == null) return null;
    return [side, lineOk(m[2], ft, Number(m[3]))];
  }
  // „Total cornere: Peste 8.5” și „Total goluri: Sub 2.5”: felul stă în numele pieței
  const kind = /(^|:)total (goluri|cornere)$/.exec(market)?.[2];
  const blobs = [kind ? `${outcome} ${kind}` : '', outcome, fold(leg.label || '')].filter(Boolean);
  for (const blob of blobs) {
    const bits = blob.split(';').map((s) => s.trim()).filter(Boolean);
    const flags: Array<boolean | null> = [];
    let ok = true;
    for (const bit of bits) {
      const f = oneClause(bit, leg.home, leg.away, res);
      if (f === undefined) { ok = false; break; }
      flags.push(f);
    }
    if (ok && flags.length) return flags;
  }
  return null;
}

const WAIT_STATUSES = new Set(['postponed', 'suspended', 'interrupted', 'delayed']);

function fromFlags(flags: Array<boolean | null>, score: string): { result: LegResult; score: string | null } {
  if (flags.some((f) => f === false)) return { result: 'lost', score };
  if (flags.some((f) => f == null)) return { result: null, score };
  return { result: 'won', score };
}

export function settleLeg(leg: TicketLeg, res: MatchResult | undefined): { result: LegResult; score: string | null } {
  if (!res) return { result: leg.result ?? null, score: leg.score ?? null };
  if (VOID_STATUSES.has(res.status)) {
    // regula Superbet: amânat/suspendat → valabil dacă se joacă în 48 h de la ora inițială; după aceea cota 1.00. Anulat → 1.00 imediat.
    const ko = leg.kickoff_utc ? Date.parse(leg.kickoff_utc) : NaN;
    if (WAIT_STATUSES.has(res.status) && Number.isFinite(ko) && Date.now() < ko + 48 * 3600 * 1000) return { result: null, score: null };
    return { result: 'void', score: null };
  }
  if (!isFinished(res.status) || !res.ft) return { result: null, score: res.ft ? `${res.ft[0]}-${res.ft[1]}` : null };
  const score = `${res.ft[0]}-${res.ft[1]}`;
  if (leg.market === 'ss') {
    const each = SS_CORNERS_EACH[leg.selection];
    if (each != null) return res.corners ? { result: res.corners[0] > each && res.corners[1] > each ? 'won' : 'lost', score } : { result: null, score };
    const corners = SS_CORNERS[leg.selection];
    if (corners) {
      const total = res.corners ? res.corners[0] + res.corners[1] : null;
      return total == null ? { result: null, score } : { result: corners(res.ft[0] + res.ft[1], total) ? 'won' : 'lost', score };
    }
    if (leg.selection.startsWith('Q:')) return { result: qWon(leg.selection, res.ft[0], res.ft[1]) ? 'won' : 'lost', score };
    const f = SS_GOALS[leg.selection];
    if (!f || !res.ht) return { result: null, score };
    return { result: f(res.ft[0], res.ft[1], res.ht[0] + res.ht[1]) ? 'won' : 'lost', score };
  }
  if (leg.market === 'bb' || (leg.selection || '').includes('cornere') || (leg.selection || '').includes('|') || (leg.label || '').includes(';')) {
    const flags = builderFlags(leg, res);
    return flags ? fromFlags(flags, score) : { result: null, score };
  }
  const result = settleSelection(leg.market, leg.line, leg.selection, res.ft[0], res.ft[1]);
  // SuperAvantaj Superbet: „1”/„2” câștigă și dacă echipa a condus oricând cu 2 goluri
  if (result === 'lost' && res.led && leg.market === '1x2' && (leg.selection === 'HOME' || leg.selection === 'AWAY')) {
    return { result: res.led === '?' ? null : res.led[leg.selection === 'HOME' ? 0 : 1] ? 'won' : 'lost', score };
  }
  return { result, score };
}

/** Bilet: pierdut la prima selecție pierdută; void → cota 1.00; jumătate pierdută → 0,5; câștigat doar când totul e decontat. */
export function legFactor(result: string | null | undefined, odds: number): number | null {
  return result === 'won' ? odds : result === 'lost' ? 0 : result === 'void' ? 1 : result === 'half_won' ? (1 + odds) / 2 : result === 'half_lost' ? 0.5 : null;
}

/** Cota mea de la Superbet față de produsul cotelor din aplicație („L-am jucat altfel”); 1 la celelalte bilete. */
const myScale = (t: Pick<Ticket, 'legs' | 'played_as' | 'total_odds'>) => (t.played_as != null && t.total_odds > 0 ? t.total_odds / t.legs.reduce((a, l) => a * l.odds, 1) : 1);

/** Cota reală a unui bilet decontat cu selecții anulate sau pe jumătate (cum o recalculează Superbet); null dacă nu e cazul. */
export function settledOdds(t: Pick<Ticket, 'legs' | 'settled_odds' | 'played_as' | 'total_odds'>): number | null {
  if (t.settled_odds) return t.settled_odds;
  if (!t.legs.length || !t.legs.some((l) => l.result === 'void' || l.result === 'half_won' || l.result === 'half_lost')) return null;
  let m = 1;
  for (const l of t.legs) {
    const f = legFactor(l.result, l.odds);
    if (f == null || f === 0) return null;
    m *= f;
  }
  return Math.round(m * myScale(t) * 100) / 100;
}

/** Câștigată fără ca echipa să bată: a condus cu 2 goluri (SuperAvantaj). */
export function saSaved(l: TicketLeg): boolean {
  if (l.sa_saved) return true;
  const s = /^(\d+)[-–:](\d+)$/.exec(l.score ?? '');
  if (l.result !== 'won' || l.market !== '1x2' || !s) return false;
  return l.selection === 'HOME' ? +s[1] <= +s[2] : l.selection === 'AWAY' ? +s[2] <= +s[1] : false;
}

export function settleTicket(t: Ticket, results: Map<number, MatchResult>): Ticket {
  let lost = false, pending = false, settled = 0, eff = 1, allVoid = true;
  const legs = t.legs.map((l) => {
    const { result, score } = l.result ? { result: l.result, score: l.score ?? null } : settleLeg(l, results.get(l.match_id));
    if (result) settled++;
    if (result === 'lost') lost = true;
    if (!result) pending = true;
    if (result === 'won') { eff *= l.odds; allVoid = false; }
    else if (result === 'half_won') { eff *= (1 + l.odds) / 2; allVoid = false; }
    // linie asiatică pe jumătate pierdută: jumătate din miză merge mai departe la cota 1 (ca la Superbet: selecția valorează 0,5)
    else if (result === 'half_lost') { eff *= 0.5; allVoid = false; }
    else if (result !== 'void') allVoid = false;
    const done = { ...l, result, score };
    return saSaved(done) ? { ...done, sa_saved: true } : done;
  });
  const status: TicketStatus = lost ? 'lost' : pending ? 'pending' : allVoid ? 'void' : eff > 1.0001 ? 'won' : eff > 0.9999 ? 'void' : 'partial';
  // SuperBonus la plată: deloc dacă o selecție a fost salvată de SuperAvantaj; pe biletul făcut de mine se numără doar selecțiile câștigate
  const bonus = status === 'won' && t.superbonus
    ? legs.some(saSaved) ? 0 : t.kind === 'manual' ? bonusOn(legs.filter((l) => l.result === 'won').map((l) => l.odds)) : t.superbonus : t.superbonus;
  return { ...t, ...(bonus === t.superbonus ? {} : { superbonus: bonus }), legs, status, settled_legs: settled, legs_count: legs.length, effective_odds: lost ? 0 : Math.round(eff * myScale(t) * 100) / 100 };
}

export function resultsFromDays(days: Array<Day | null>): Map<number, MatchResult> {
  const map = new Map<number, MatchResult>();
  for (const d of days) for (const m of d?.matches ?? []) map.set(m.id, { status: m.status, ft: m.score?.ft ?? null, ht: m.score?.ht ?? null, corners: m.score?.corners ?? null });
  return map;
}

export function legKey(l: Pick<TicketLeg, 'match_id' | 'market' | 'line' | 'selection'>) { return `${l.match_id}|${marketKey(l.market, l.line)}|${l.selection}`; }
