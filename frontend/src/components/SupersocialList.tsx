import { useMemo, useState } from 'react';
import { useAsync, getJSON } from '@/lib/fetcher';
import { SbPickButton, SuperbetLink } from '@/components/SuperbetLink';
import { useDays } from '@/lib/hooks';
import { dayLabel, roDay, roTime } from '@/lib/format';
import { TeamLogo } from '@/components/kit';
import type { Match, Prediction } from '@/lib/types';
import { OddsButton } from '@/components/MatchCard';
import { cn } from '@/lib/utils';
import { useStore } from '@/lib/store';

type Row = { match_id: number; key: string; label: string; p: number; odds?: number | null; fair_odds?: number | null; edge?: number | null;
  kickoff_utc: string; home: string; away: string; src: string; bb: boolean; est?: boolean; corner_mean?: number | null; group?: string; suspect?: boolean };
type SbPick = { market: string; outcome: string; ref?: string };
type GenRow = { m: number; k: string; p?: number; o?: number; pk?: SbPick; bp?: SbPick[]; bs?: string[] };
type GenDoc = { rows: GenRow[]; labels?: Record<string, string> };
type Doc = { count: number; matches: number; note: string; rows: Row[] };
type MeasuredHit = {
  match_id: number; home: string; away: string; league?: string; kickoff_utc: string;
  p: number; odds?: number | null; superbet_event_id?: string | null; superbet_url?: string | null; pk?: SbPick | null;
};
type MeasuredDoc = { rows?: MeasuredHit[] };

function stubMatch(r: MeasuredHit): Match {
  return {
    id: r.match_id, kickoff_utc: r.kickoff_utc, status: 'notstarted',
    league: { id: null, name: r.league || 'Fotbal' },
    home: { id: null, name: r.home }, away: { id: null, name: r.away },
    superbet_event_id: r.superbet_event_id ?? null, superbet_url: r.superbet_url ?? null,
    predictions: [],
  };
}
function measuredAsRow(r: MeasuredHit): Row {
  return {
    match_id: r.match_id, key: 'BB_G05_C75', label: 'Peste 0,5 goluri + Peste 7,5 cornere',
    p: r.p, odds: r.odds ?? null, kickoff_utc: r.kickoff_utc, home: r.home, away: r.away,
    src: 'superbet', bb: true, group: 'cornere',
  };
}

const GROUPS: Array<[string, string, string[]]> = [
  ['all', 'Toate', []],
  ['masurat', 'Măsurat', ['BB_G05_C75']],
  ['reprize', 'Reprize', ['H13x2', 'R1R2', 'BB_H13x2_O15', 'H1O05', 'H1O15', 'H2G13']],
  ['combo', 'Combo', ['R1O15', 'R1O25', 'GGO25', 'GG', 'DCX2_O15', 'DC1X_O15', 'DC12_O15']],
  ['interval', 'Intervale', ['G13', 'G24', 'G25']],
  ['r1_cornere', 'R1 cornere', ['H1CLT5', 'H1C56', 'H1C7P', 'H1C25', 'H1C35', 'H1U65', 'BB_H1C25_U65', 'BB_H1C25_U75']],
  ['cornere', 'Cornere meci', ['BB_G05_C75', 'C65', 'C75', 'C85', 'C95', 'CU145', 'BB_C65_U145']],
  ['cartonase', 'Cartonașe', ['YC35', 'YC45', 'YCU45', 'YCU55', 'BOTH15', 'HY15', 'AY15', 'HY25', 'AY25']],
  ['echipe', 'Pe echipă', ['HO05', 'HO15', 'AO05', 'AO15', 'HG13', 'AG13', 'BB_HG13_U35', 'BB_AG13_U35', 'BB_HG14_U45', 'BB_AG14_U45']],
];
const ICON: Record<string, string> = { all: '◎', masurat: '●', reprize: '⏱', combo: '🔗', interval: '↔', r1_cornere: '⚑', cornere: '⛳', cartonase: '🟨', echipe: '⚽' };
const SHORT: Record<string, string> = { BB_G05_C75: 'Gol + 7,5 cornere', H13x2: '1-3 fiecare repriză', R1R2: 'Gol ambele reprize', BB_H13x2_O15: '1-3 reprize & 1.5',
  R1O15: 'R1 0.5 & 1.5', R1O25: 'R1 0.5 & 2.5', GGO25: 'GG sau 2.5', GG: 'GG', YC35: 'Peste 3.5', YC45: 'Peste 4.5', YCU45: 'Sub 4.5', YCU55: 'Sub 5.5', BOTH15: 'Fiecare 1.5+', HY15: 'Gazde 1.5+', AY15: 'Oaspeți 1.5+', HY25: 'Gazde 2.5+', AY25: 'Oaspeți 2.5+', HO05: 'Gazdele marchează', HO15: 'Gazde 1.5+ goluri', AO05: 'Oaspeții marchează', AO15: 'Oaspeți 1.5+ goluri', DCX2_O15: 'X2 & 1.5', DC1X_O15: '1X & 1.5', DC12_O15: '12 & 1.5', H1O05: 'R1 Peste 0.5', H1O15: 'R1 Peste 1.5', H2G13: 'R2 1-3', G13: '1-3', G24: '2-4', G25: '2-5', H1CLT5: 'sub 5', H1C56: '5-6', H1C7P: '7+',
  H1C25: 'Peste 2.5', H1C35: 'Peste 3.5', H1U65: 'Sub 6.5', BB_H1C25_U65: 'Interval 3-6', BB_H1C25_U75: 'Interval 3-7',
  C65: 'Peste 6.5', C75: 'Peste 7.5', C85: 'Peste 8.5', C95: 'Peste 9.5', CU145: 'Sub 14.5', BB_C65_U145: '6.5 & sub 14.5',
  HG13: 'Gazde 1-3 goluri', AG13: 'Oaspeți 1-3 goluri', BB_HG13_U35: 'Gazde 1-3 & R1 sub 3.5', BB_AG13_U35: 'Oaspeți 1-3 & R1 sub 3.5',
  BB_HG14_U45: 'Gazde 1-4 & R1 sub 4.5', BB_AG14_U45: 'Oaspeți 1-4 & R1 sub 4.5' };
/** Pe românește ce înseamnă + unde e în Superbet (tab › piață › selecție), după numele pieței din oferta Superbet. */
const SB: Record<string, { what: string; where: string }> = {
  BB_G05_C75: { what: 'Cel puțin un gol și cel puțin 8 cornere. Singura combinație măsurată.', where: 'Bet Builder: Peste 0,5 goluri + Peste 7,5 cornere' },
  C65: { what: 'Cel puțin 7 cornere în meci', where: 'Cornere › Total cornere › Peste 6.5' },
  C75: { what: 'Cel puțin 8 cornere în meci', where: 'Cornere › Total cornere › Peste 7.5' },
  C85: { what: 'Cel puțin 9 cornere în meci', where: 'Cornere › Total cornere › Peste 8.5' },
  C95: { what: 'Cel puțin 10 cornere în meci', where: 'Cornere › Total cornere › Peste 9.5' },
  CU145: { what: 'Cel mult 14 cornere în meci', where: 'Cornere › Total cornere › Sub 14.5' },
  BB_C65_U145: { what: 'Între 7 și 14 cornere în meci', where: 'Bet Builder: Total cornere Peste 6.5 + Sub 14.5' },
  H1C25: { what: 'Cel puțin 3 cornere în prima repriză', where: 'Cornere › Prima repriză - Total cornere › Peste 2.5' },
  H1C35: { what: 'Cel puțin 4 cornere în prima repriză', where: 'Cornere › Prima repriză - Total cornere › Peste 3.5' },
  H1U65: { what: 'Cel mult 6 cornere în prima repriză', where: 'Cornere › Prima repriză - Total cornere › Sub 6.5' },
  H1CLT5: { what: 'Cel mult 4 cornere în prima repriză', where: 'Cornere › Prima repriză - Interval cornere › <5' },
  H1C56: { what: '5 sau 6 cornere în prima repriză', where: 'Cornere › Prima repriză - Interval cornere › 5-6' },
  H1C7P: { what: 'Cel puțin 7 cornere în prima repriză', where: 'Cornere › Prima repriză - Interval cornere › 7+' },
  BB_H1C25_U65: { what: 'Între 3 și 6 cornere în prima repriză', where: 'Bet Builder: Prima repriză - Total cornere Peste 2.5 + Sub 6.5' },
  BB_H1C25_U75: { what: 'Între 3 și 7 cornere în prima repriză', where: 'Bet Builder: Prima repriză - Total cornere Peste 2.5 + Sub 7.5' },
  G13: { what: 'Între 1 și 3 goluri în meci', where: 'Goluri › Interval goluri › 1-3' },
  G24: { what: 'Între 2 și 4 goluri în meci', where: 'Goluri › Interval goluri › 2-4' },
  G25: { what: 'Între 2 și 5 goluri în meci', where: 'Goluri › Interval goluri › 2-5' },
  R1R2: { what: 'Se marchează în ambele reprize', where: 'Reprize › Gol marcat în ambele reprize › Da' },
  R1O15: { what: 'Gol în prima repriză și cel puțin 2 în meci', where: 'Total goluri prima repriză & Total goluri › Peste 0.5 & Peste 1.5' },
  R1O25: { what: 'Gol în prima repriză și cel puțin 3 în meci', where: 'Total goluri prima repriză & Total goluri › Peste 0.5 & Peste 2.5' },
  GGO25: { what: 'Marchează ambele echipe sau cel puțin 3 goluri', where: 'Goluri › GG sau Peste 2.5 goluri › Da' },
  YC35: { what: 'Cel puțin 4 cartonașe în meci', where: 'Cartonașe › Total cartonașe › Peste 3.5' },
  YC45: { what: 'Cel puțin 5 cartonașe în meci', where: 'Cartonașe › Total cartonașe › Peste 4.5' },
  YCU45: { what: 'Cel mult 4 cartonașe în meci', where: 'Cartonașe › Total cartonașe › Sub 4.5' },
  YCU55: { what: 'Cel mult 5 cartonașe în meci', where: 'Cartonașe › Total cartonașe › Sub 5.5' },
  BOTH15: { what: 'Fiecare echipă primește cel puțin 2 cartonașe', where: 'Cartonașe › Fiecare echipă va primi peste X cartonașe › Peste 1.5 - Da' },
  HY15: { what: 'Gazdele primesc cel puțin 2 cartonașe', where: 'Cartonașe › Total cartonașe (gazde) › Peste 1.5' },
  AY15: { what: 'Oaspeții primesc cel puțin 2 cartonașe', where: 'Cartonașe › Total cartonașe (oaspeți) › Peste 1.5' },
  HY25: { what: 'Gazdele primesc cel puțin 3 cartonașe', where: 'Cartonașe › Total cartonașe (gazde) › Peste 2.5' },
  AY25: { what: 'Oaspeții primesc cel puțin 3 cartonașe', where: 'Cartonașe › Total cartonașe (oaspeți) › Peste 2.5' },
  HO05: { what: 'Gazdele marchează cel puțin un gol', where: 'Goluri › Total goluri (gazde) › Peste 0.5' },
  HO15: { what: 'Gazdele marchează cel puțin 2 goluri', where: 'Goluri › Total goluri (gazde) › Peste 1.5' },
  AO05: { what: 'Oaspeții marchează cel puțin un gol', where: 'Goluri › Total goluri (oaspeți) › Peste 0.5' },
  AO15: { what: 'Oaspeții marchează cel puțin 2 goluri', where: 'Goluri › Total goluri (oaspeți) › Peste 1.5' },
  HG13: { what: 'Gazdele marchează între 1 și 3 goluri', where: 'Goluri › Interval goluri (gazde) › 1-3' },
  AG13: { what: 'Oaspeții marchează între 1 și 3 goluri', where: 'Goluri › Interval goluri (oaspeți) › 1-3' },
  BB_HG13_U35: { what: 'Gazdele marchează 1-3 goluri și cel mult 3 goluri la pauză', where: 'Bet Builder: Interval goluri (gazde) 1-3 + Prima repriză - Total goluri Sub 3.5' },
  BB_AG13_U35: { what: 'Oaspeții marchează 1-3 goluri și cel mult 3 goluri la pauză', where: 'Bet Builder: Interval goluri (oaspeți) 1-3 + Prima repriză - Total goluri Sub 3.5' },
  BB_HG14_U45: { what: 'Gazdele marchează 1-4 goluri și cel mult 4 goluri la pauză', where: 'Bet Builder: Total goluri (gazde) Peste 0.5 + Sub 4.5 + Prima repriză - Total goluri Sub 4.5' },
  BB_AG14_U45: { what: 'Oaspeții marchează 1-4 goluri și cel mult 4 goluri la pauză', where: 'Bet Builder: Total goluri (oaspeți) Peste 0.5 + Sub 4.5 + Prima repriză - Total goluri Sub 4.5' },
  GG: { what: 'Marchează ambele echipe', where: 'Goluri › Ambele echipe marchează (GG) › Da' },
  DCX2_O15: { what: 'Gazdele nu câștigă și se marchează cel puțin 2 goluri', where: 'Combinații › Șansă dublă & Total goluri › X2 & Peste 1.5' },
  DC1X_O15: { what: 'Oaspeții nu câștigă și se marchează cel puțin 2 goluri', where: 'Combinații › Șansă dublă & Total goluri (1.5) › 1X & Peste 1.5' },
  DC12_O15: { what: 'Nu e egal și se marchează cel puțin 2 goluri', where: 'Combinații › Șansă dublă & Total goluri (1.5) › 12 & Peste 1.5' },
  H1O05: { what: 'Cel puțin un gol în prima repriză', where: 'Reprize › Prima repriză - Total goluri › Peste 0.5' },
  H1O15: { what: 'Cel puțin 2 goluri în prima repriză', where: 'Reprize › Prima repriză - Total goluri › Peste 1.5' },
  H2G13: { what: 'Între 1 și 3 goluri în a doua repriză', where: 'Reprize › A doua repriză - Interval goluri › 1-3' },
  H13x2: { what: 'Între 1 și 3 goluri în fiecare repriză', where: 'Reprize › Interval goluri în fiecare repriză › 1-3' },
  BB_H13x2_O15: { what: '1-3 goluri în fiecare repriză și cel puțin 2 în meci', where: 'Bet Builder: Interval goluri în fiecare repriză 1-3 + Total goluri Peste 1.5' },
};
const NAME: Record<string, string> = { CU145: 'Cornere Sub 14.5', H1U65: 'R1 Cornere Sub 6.5' };

/** Predicții „Stil Supersocial” (cornere, reprize, intervale, BB) sortate după șansă, cu prețul Superbet și EV. */
export function SupersocialList({ day = null, today }: { day?: string | null; today?: string } = {}) {
  const [g, setG] = useState('masurat');
  const [more, setMore] = useState(false);
  const feed = useAsync(() => getJSON<MeasuredDoc>('api/supersocial/measured.json'), []);
  // Catalogul Stil (today.json ~0,5 MB) și zilele (~1 MB) doar dacă utilizatorul cere alte piețe
  // sau dacă fișierul mic al combinației măsurate încă nu e publicat.
  const heavy = g !== 'masurat' || more || (!feed.loading && !feed.data);
  const q = useAsync(() => (heavy ? getJSON<Doc>('api/supersocial/today.json') : Promise.resolve(null)), [heavy]);
  const gq = useAsync(() => (heavy ? getJSON<GenDoc>('api/supersocial/generator.json').catch(() => null) : Promise.resolve(null)), [heavy]);
  const picks = useMemo(() => {
    const mp = new Map<string, GenRow>();
    if (!heavy) for (const r of feed.data?.rows ?? []) if (r.pk) mp.set(`${r.match_id}|BB_G05_C75`, { m: r.match_id, k: 'BB_G05_C75', p: r.p, o: r.odds ?? undefined, pk: r.pk });
    for (const r of gq.data?.rows ?? []) mp.set(`${r.m}|${r.k}`, r);
    return mp;
  }, [gq.data, feed.data, heavy]);
  const [k, setK] = useState('');
  const [minP, setMinP] = useState(0);
  const [info, setInfo] = useState(false);
  const [limit, setLimit] = useState(40);
  const [now] = useState(() => Date.now());
  const keys = GROUPS.find((x) => x[0] === g)![2];
  const minOdds = useStore((s) => s.settings.minOdds) ?? 1.15;
  const all = useMemo(() => (heavy ? (q.data?.rows ?? []) : []).filter((r) => (!day || roDay(r.kickoff_utc) === day) && (r.odds ?? r.fair_odds ?? 99) >= minOdds)
    .sort((a, b) => Number(b.odds != null) - Number(a.odds != null) || b.p - a.p), [q.data, day, minOdds, heavy]);
  const dates = useMemo(() => {
    if (!heavy) return [];
    const s = new Set(all.map((r) => roDay(r.kickoff_utc)));
    if (day) s.add(day);
    return [...s].filter(Boolean).sort();
  }, [all, day, heavy]);
  const days = useDays(dates);
  const byId = useMemo(() => {
    const m = new Map<number, Match>();
    if (!heavy) {
      for (const r of feed.data?.rows ?? []) m.set(r.match_id, stubMatch(r));
      return m;
    }
    for (const d of days.data ?? []) for (const x of d?.matches ?? []) m.set(x.id, x);
    return m;
  }, [days.data, feed.data, heavy]);
  const pool = useMemo(() => {
    if (!heavy) {
      return (feed.data?.rows ?? [])
        .filter((r) => (!day || roDay(r.kickoff_utc) === day) && (r.odds ?? 99) >= minOdds)
        .map(measuredAsRow);
    }
    const have = new Set(all.map((r) => `${r.match_id}|${r.key}`));
    const extra: Row[] = [];
    for (const r of gq.data?.rows ?? []) {
      if (r.k !== 'BB_G05_C75' || r.o == null || r.p == null || r.o < minOdds) continue;
      const match = byId.get(r.m);
      if (!match) continue;
      if (day && roDay(match.kickoff_utc) !== day) continue;
      if (have.has(`${r.m}|${r.k}`)) continue;
      extra.push({
        match_id: r.m, key: r.k, label: gq.data?.labels?.[r.k] ?? 'Peste 0,5 goluri + Peste 7,5 cornere',
        p: r.p, odds: r.o, kickoff_utc: match.kickoff_utc, home: match.home.name, away: match.away.name,
        src: 'superbet', bb: true, group: 'cornere',
      });
    }
    return [...extra, ...all].sort((a, b) => Number(b.key === 'BB_G05_C75') - Number(a.key === 'BB_G05_C75') || Number(b.odds != null) - Number(a.odds != null) || b.p - a.p);
  }, [heavy, feed.data, all, gq.data, byId, day, minOdds]);
  const playable = (r: Row) => r.key === 'BB_G05_C75' || (!!r.odds && !r.est && !r.suspect && r.odds >= 1.3 && r.odds <= 2.2);
  const passMin = (r: Row, floor = minP) => r.key === 'BB_G05_C75' ? floor <= 0.8 : r.p >= floor;
  const cnt = (f: (r: Row) => boolean) => pool.filter((r) => f(r) && passMin(r)).length;
  const rows = useMemo(() => {
    const ok = (r: Row) => (r.key === 'BB_G05_C75' ? minP <= 0.8 : r.p >= minP);
    const play = (r: Row) => r.key === 'BB_G05_C75' || (!!r.odds && !r.est && !r.suspect && r.odds >= 1.3 && r.odds <= 2.2);
    return pool.filter((r) => {
      if (k) return r.key === k && ok(r);
      if (g === 'masurat') return r.key === 'BB_G05_C75';
      if (g === 'all') return play(r) && ok(r);
      return keys.includes(r.key) && ok(r);
    });
  }, [pool, g, keys, k, minP]);
  const cards = useMemo(() => {
    const grouped = new Map<number, Row[]>();
    for (const r of rows) grouped.set(r.match_id, [...(grouped.get(r.match_id) ?? []), r]);
    const live = (iso: string) => Date.parse(iso) > now;
    return [...grouped.values()]
      .map((rs) => [...rs].sort((a, b) => Number(b.key === 'BB_G05_C75') - Number(a.key === 'BB_G05_C75') || b.p - a.p))
      .sort((a, b) => Number(live(b[0].kickoff_utc)) - Number(live(a[0].kickoff_utc)) || Number(b[0].key === 'BB_G05_C75') - Number(a[0].key === 'BB_G05_C75') || a[0].kickoff_utc.localeCompare(b[0].kickoff_utc));
  }, [rows, now]);
  if ((!heavy && feed.loading) || (heavy && q.loading)) return <div className="card p-4 text-sm text-muted-foreground">Se încarcă…</div>;
  if (heavy && !q.data) return <div className="card p-4 text-sm text-muted-foreground">Predicțiile Stil Supersocial nu sunt publicate încă.</div>;
  if (day && today && day < today) return <div className="card p-4 text-sm text-muted-foreground">Pentru zilele trecute, rezultatele Stil sunt în <b>Statistici › Audit piețe</b> și în Istoric. Aici apar doar meciurile care urmează.</div>;
  if (day && !pool.length) return <div className="card p-4 text-sm text-muted-foreground">Pentru ziua asta nu e încă oferta Superbet citită: Stil apare pentru azi și mâine.</div>;
  return (
    <div className="space-y-2 overflow-x-hidden">
      {g === 'masurat' && !more ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-[12px] text-muted-foreground">Doar Peste 0,5 goluri + Peste 7,5 cornere.</p>
          <button type="button" className="btn btn-outline min-h-9 shrink-0 px-3 text-xs" onClick={() => setMore(true)}>Alte piețe Stil</button>
        </div>
      ) : (
      <div className="scrollbar-none -mx-1 flex snap-x gap-1.5 overflow-x-auto px-1 pb-0.5">
        {GROUPS.map(([id, l, ks]) => (
          <button key={id} className={cn('chip shrink-0 snap-start whitespace-nowrap min-h-[40px]', g === id && 'chip-on')} aria-pressed={g === id}
            onClick={() => { setG(id); setK(''); setLimit(40); }}>
            <span aria-hidden>{ICON[id]}</span> {l}
            <span className="num ml-1 rounded-full bg-white/10 px-1.5 text-[10px]">{cnt((r) => id === 'all' ? playable(r) : !ks.length || ks.includes(r.key))}</span>
          </button>
        ))}
      </div>
      )}
      {g !== 'masurat' && <p className="text-[12px] text-muted-foreground">Catalog Stil. Nu e măsurat.</p>}
      {keys.length > 1 && (
        <div className="scrollbar-none -mx-1 flex gap-1 overflow-x-auto px-1">
          <button className={cn('chip shrink-0 whitespace-nowrap px-2.5 py-1 text-[11px] min-h-[34px]', !k && 'chip-on')} onClick={() => setK('')}>Toate</button>
          {keys.map((x) => <button key={x} className={cn('chip shrink-0 whitespace-nowrap px-2.5 py-1 text-[11px] min-h-[34px]', k === x && 'chip-on')} aria-pressed={k === x}
            onClick={() => { setK(x); setLimit(40); }}>{SHORT[x] ?? x} <span className="num opacity-70">{cnt((r) => r.key === x)}</span></button>)}
        </div>
      )}
      {g !== 'masurat' && <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="Șansă minimă">
        {[0, 0.6, 0.7, 0.8, 0.9].map((x) => {
          const n = pool.filter((r) => (k ? r.key === k : g === 'all' ? playable(r) : keys.includes(r.key)) && passMin(r, x)).length;
          return (
            <button key={x} type="button" aria-pressed={minP === x} onClick={() => { setMinP(x); setLimit(40); }}
              className={cn('pred-hud press !min-h-[54px] !py-1.5', minP === x && 'pred-hud-on')}>
              <span className="num text-[15px] font-extrabold leading-none">{n}</span>
              <span className="text-[10px] font-bold leading-tight text-muted-foreground">{x ? `${x * 100}%+` : 'Orice'}</span>
            </button>
          );
        })}
      </div>}
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">{g === 'masurat'
          ? <><b className="num text-foreground">{cards.length}</b> meciuri cu gol + 7,5 cornere</>
          : <><b className="num text-foreground">{cards.length}</b> meciuri · <b className="num text-foreground">{rows.length}</b> selecții</>}</span>
        <button aria-label="Informații" aria-expanded={info} onClick={() => setInfo(!info)}
          className={cn('ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-full border border-white/10 text-sm', info && 'chip-on')}>ⓘ</button>
      </div>
      {minP >= 0.8 && rows.length > 0 && rows.every((r) => /^(C|H1|BB_C|BB_H1C|CU)/.test(r.key)) && (
        <p className="text-[11px] text-muted-foreground">Peste {minP * 100}% intră doar cornere: piețele de goluri pe reprize și intervale nu ajung atât de sus. Coboară pragul ca să le vezi.</p>
      )}
      {!cards.length && <div className="card p-4 text-sm text-muted-foreground">{g === 'masurat' ? 'Pentru ziua asta Superbet nu are combinația măsurată.' : 'Nimic în filtrul ăsta.'}</div>}
      {info && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/60" onClick={() => setInfo(false)}>
          <div className="card w-full rounded-b-none p-4 pb-8 text-sm" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between"><b>Despre Stil Supersocial</b>
              <button className="chip min-h-[36px]" onClick={() => setInfo(false)}>Închide</button></div>
            <p className="text-xs text-muted-foreground">Gol + 7,5 cornere e singura combinație urmărită pe multe selecții. Pe arhiva veche a intrat ~75% din 354; ultimele 30 de zile sunt mai slabe și se văd în Generator. Restul sunt estimări. EV-ul lor nu e un avantaj dovedit. {q.data?.note ?? ''}</p>
          </div>
        </div>
      )}
      <div className="stagger grid gap-3 md:grid-cols-2">
        {cards.slice(0, limit).map((rs) => <SsCard key={rs[0].match_id} rows={rs} m={byId.get(rs[0].match_id)} picks={picks} />)}
      </div>
      {cards.length > limit && (
        <button type="button" className="btn btn-outline w-full" onClick={() => setLimit((n) => n + 40)}>
          Mai multe meciuri ({cards.length - limit} rămase)
        </button>
      )}
    </div>
  );
}

/** Card de meci în stilul „Toate predicțiile”: ligă, echipe cu sigle, ora; apoi selecțiile Supersocial, cea mai sigură sus. */
function SsCard({ rows, m, picks }: { rows: Row[]; m?: Match; picks: Map<string, GenRow> }) {
  const [more, setMore] = useState(false);
  const r0 = rows[0];
  const shown = more ? rows : rows.slice(0, 2);
  const iso = r0.kickoff_utc;
  return (
    <article className="card card-hover mcard overflow-hidden">
      <div className="flex items-start gap-3 px-3.5 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {m && <TeamLogo src={m.league.logo} name={m.league.name} size={14} />}
            <span className="min-w-0 break-words">{m?.league.name ?? 'Fotbal'}</span>
          </div>
          <div className="space-y-1">
            {[[r0.home, m?.home.logo], [r0.away, m?.away.logo]].map(([name, logo]) => (
              <div key={name as string} className="flex items-center gap-2.5">
                <TeamLogo src={logo as string | null | undefined} name={name as string} size={28} />
                <span className="min-w-0 flex-1 break-words text-[16px] font-semibold leading-tight">{name}</span>
              </div>
            ))}
          </div>
        </div>
        <span className="m-status shrink-0 rounded-lg bg-primary/15 px-2 py-1 text-[12px] font-bold tabular-nums text-primary">{dayLabel(roDay(iso))} · {roTime(iso)}</span>
      </div>
      {r0.corner_mean && rows.some((r) => /C/.test(r.key)) && <div className="px-3.5 pb-2 text-[11px] text-muted-foreground">Cornere așteptate ~{r0.corner_mean} · {r0.src}</div>}
      <div className="space-y-2 px-3 pb-3">
        {shown.map((r) => <SsPick key={r.key} r={r} m={m} gen={picks.get(`${r.match_id}|${r.key}`)} />)}
      </div>
      <div className="flex items-center gap-2 border-t px-3.5">
        {rows.length > 2 && (
          <button type="button" onClick={() => setMore(!more)} className="min-h-11 text-[13px] font-semibold text-muted-foreground hover:text-foreground">
            {more ? 'Mai puține' : `Încă ${rows.length - 2} ${rows.length - 2 === 1 ? 'piață' : 'piețe'}`}
          </button>
        )}
        {m?.superbet_url && <SuperbetLink url={m.superbet_url} eventId={m.superbet_event_id} className="ml-auto inline-flex min-h-11 shrink-0 items-center gap-1 px-1 text-[13px] font-semibold text-[hsl(0_75%_55%)]" />}
      </div>
    </article>
  );
}

/** Selecția Stil ca predicție de bilet: „+ bilet” o pune pe biletul meu, cu piața Superbet pentru biletul precompletat. */
function asPrediction(r: Row, g?: GenRow): Prediction {
  return { id: `ss-${r.match_id}-${r.key}`, match_id: r.match_id, market: 'ss', line: null, selection: r.key, label: SS_NAME(r), p: r.p,
    odds: r.odds ?? null, p_market: null, grade: null, market_healthy: true, reasons: ['Stil Supersocial: șansa realistă, după rezultatele reale pe piață'],
    sb_pick: g?.pk ?? null, bb_picks: g?.bp ?? null, bb_steps: g?.bs ?? null } as unknown as Prediction;
}
const SS_NAME = (r: Row) => NAME[r.key] ?? (r.label === r.key ? SHORT[r.key] ?? r.label : r.label);

function SsPick({ r, m, gen }: { r: Row; m?: Match; gen?: GenRow }) {
  const picks = gen?.bp ?? (gen?.pk ? [gen.pk] : undefined);
  const measured = r.key === 'BB_G05_C75';
  const name = measured ? 'Peste 0,5 goluri + Peste 7,5 cornere' : SS_NAME(r);
  const info = SB[r.key];
  return (
    <div className={cn('rounded-[14px] bg-[hsl(var(--elevated))] px-3 py-2.5', measured ? 'shadow-[inset_3px_0_0_hsl(var(--primary))]' : 'shadow-[inset_3px_0_0_hsl(var(--border))]')}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="break-words text-[16px] font-extrabold leading-tight">{name}</div>
          {measured ? <div className="mt-0.5 break-words text-[12px] text-muted-foreground">Arhiva veche: ~75% din 354 de selecții, luna asta mai puțin. Modelul zice {Math.round(r.p * 100)}%.</div>
            : info && <div className="mt-0.5 break-words text-[12px] text-muted-foreground">{info.what}</div>}
          <div className="chance-track mt-2" aria-hidden><span style={{ width: `${Math.max(4, Math.round(r.p * 100))}%` }} /></div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
            <span>{measured ? 'Model' : 'Șansă'} <b className="num text-foreground">{Math.round(r.p * 100)}%</b></span>
            {!measured && r.edge != null && <span>EV <b className={cn('num', r.edge > 0.02 ? 'text-foreground' : 'text-muted-foreground')}>{r.edge > 0 ? '+' : ''}{(r.edge * 100).toFixed(1)}%</b></span>}
            {r.suspect && <span className="rounded bg-amber-500/15 px-1 text-[10px] font-bold text-amber-400" title="EV peste 25%: probabil model greșit sau piață confundată. Nu intră pe bilete.">EV suspect</span>}
            {r.bb && !measured && <span className="rounded bg-muted px-1 text-[10px] font-bold">Bet Builder</span>}
            {measured && <span className="rounded bg-primary/15 px-1 text-[10px] font-bold text-primary">Măsurat</span>}
          </div>
        </div>
        {measured && r.odds ? <span className="num shrink-0 text-[22px] font-extrabold">{r.odds.toFixed(2)}</span>
          : r.odds && m ? <OddsButton m={m} p={asPrediction(r, gen)} className="shrink-0" />
          : r.odds ? <span className="odd-chip shrink-0 text-[15px]">{r.odds.toFixed(2)}{r.est ? '*' : ''}</span>
          : <span className="num shrink-0 text-[11px] text-muted-foreground">corect {r.fair_odds?.toFixed(2)}</span>}
      </div>
      {info && <div className="mt-1.5 break-words text-[11px] text-muted-foreground">Pe Superbet: <b className="font-semibold text-foreground/80">{info.where}</b>{r.est ? ' · cotă estimată' : ''}</div>}
      {m && <SbPickButton eventId={m.superbet_event_id} picks={picks} webUrl={m.superbet_url} />}
    </div>
  );
}
