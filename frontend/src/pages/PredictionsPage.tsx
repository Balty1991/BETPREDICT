import { SupersocialList } from '@/components/SupersocialList';
import { RecommendedList } from '@/components/RecommendedList';
import { NavRow, PageTop, Switcher } from '@/components/nova/ui';
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { SlidersHorizontal, Search, CalendarDays, Flag, FlaskConical } from 'lucide-react';
import { useDay, useDays, useStuck } from '@/lib/hooks';
import { useAsync, getJSON } from '@/lib/fetcher';
import { loadDayIndex } from '@/lib/data';
import { actions, DEFAULT_SETTINGS, useStore } from '@/lib/store';
import { addDays, todayRo, longDay, roDay } from '@/lib/format';
import { MARKET_GROUPS, SAFE_GOALS, isFinished, isStarted, passesSafeGoal, safeGoalKind, superbetPrice } from '@/lib/markets';
import { Segmented, Loading, Empty, Notice, Sheet } from '@/components/kit';
import { confidence, isHighSafety, safetyOf } from '@/lib/ui';
import { isRecommended, REC } from '@/lib/rules';
import { compareOffers, withBest, MEASURED_KEY, measuredPrediction, type MeasuredRow } from '@/lib/offer';
import { MatchCard, sbEdge } from '@/components/MatchCard';
import { ListHead, MatchPickRow } from '@/components/PickRow';
import { LoadMore } from '@/components/LoadMore';
import type { Match, Prediction } from '@/lib/types';
import { cn } from '@/lib/utils';

const ExperimentalMarkets = lazy(() => import('@/components/ExperimentalMarkets').then((m) => ({ default: m.ExperimentalMarkets })));

type Sort = 'time' | 'p' | 'ev' | 'conf' | 'safety';
type View = 'match' | 'cards' | 'flat';
type Status = 'all' | 'upcoming' | 'done';
type Slot = 'all' | 'am' | 'pm' | 'eve';
type Mode = 'top' | 'all' | 'ss' | 'exp';
const MODE_SUB: Record<Mode, string> = { top: 'Cele mai bune ale zilei', all: 'Tot ce are cotă la Superbet', ss: 'Cornere, reprize, cartonașe', exp: 'Se testează, nu intră pe bilete' };
const MODE_TITLE: Record<Mode, string> = { top: 'Predicții', all: 'Predicții', ss: 'Piețe speciale', exp: 'Experimente' };
type Goal = 'off' | 'o15' | 'ht' | 'both';

const ro2 = (v: number) => v.toFixed(2).replace('.', ',');
const hourRo = (iso: string) => Number(new Intl.DateTimeFormat('ro-RO', { timeZone: 'Europe/Bucharest', hour: '2-digit', hour12: false }).format(new Date(iso)));

const wdFmt = new Intl.DateTimeFormat('ro-RO', { weekday: 'short', timeZone: 'UTC' });
const dmFmt = new Intl.DateTimeFormat('ro-RO', { day: 'numeric', month: 'short', timeZone: 'UTC' });
function dayPill(d: string, today: string): [string, string] {
  const dt = new Date(`${d}T12:00:00Z`);
  const top = d === today ? 'Azi' : d === addDays(today, 1) ? 'Mâine' : d === addDays(today, -1) ? 'Ieri' : wdFmt.format(dt).replace('.', '');
  return [top, dmFmt.format(dt).replace('.', '')];
}

function DayHeader({ d, today }: { d: string; today: string }) {
  return (
    <h2 className="col-span-full -mb-1 mt-2 flex items-baseline gap-2 first:mt-0">
      <span className="text-[17px] font-extrabold">{d === today ? 'Azi' : longDay(d)}</span>
      {d === today && <span className="text-xs font-semibold text-muted-foreground">{longDay(d)}</span>}
    </h2>
  );
}

/** Un rând de filtru cu explicație: ce face, într-o propoziție. */
function FilterToggle({ on, onClick, title, desc }: { on: boolean; onClick: () => void; title: string; desc: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cn('press flex w-full items-center gap-3 rounded-2xl border px-3 py-2.5 text-left', on ? 'border-primary/60 bg-primary/10' : 'bg-card')}>
      <span className="min-w-0 flex-1"><span className={cn('block text-sm font-bold', on && 'text-primary')}>{title}</span><span className="block text-xs text-muted-foreground">{desc}</span></span>
      <span aria-hidden className={cn('relative h-6 w-10 shrink-0 rounded-full transition-colors', on ? 'bg-primary' : 'bg-muted')}><span className={cn('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform', on ? 'translate-x-[18px]' : 'translate-x-0.5')} /></span>
    </button>
  );
}

function FilterGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** true după ce utilizatorul derulează în jos (dincolo de 220px); false la derulare în sus. */
export default function PredictionsPage() {
  const [sp, setSp] = useSearchParams();
  const today = todayRo();
  const ALL = 'toate';
  const rawDate = sp.get('zi') || today;
  const isAll = rawDate === ALL;
  const date = isAll ? today : rawDate;
  const setDate = (d: string) => { sp.set('zi', d); setSp(sp, { replace: true }); };
  const settingsMin = useStore((s) => s.settings.minOdds);
  const rawMode = sp.get('mod');
  const marketMode: Mode = rawMode === 'all' || rawMode === 'ss' || rawMode === 'exp' ? rawMode : 'top';
  const setMarketMode = (m: Mode) => { if (m === 'top') sp.delete('mod'); else sp.set('mod', m); setSp(sp, { replace: true }); };
  const catalog = marketMode === 'all';
  const index = useAsync(() => loadDayIndex(settingsMin), [settingsMin]);
  const day = useDay(date, catalog && !isAll);
  const allDates = useMemo(() => (catalog && isAll ? (index.data?.days ?? []).filter((d) => d >= today).sort() : []), [catalog, isAll, index.data, today]);
  const multi = useDays(allDates);

  const [group, setGroup] = useState('all');
  const [minP, setMinP] = useState(0.5);
  const [minOdds, setMinOdds] = useState(settingsMin);
  const [maxOdds, setMaxOdds] = useState(10);
  const [onlyRec, setOnlyRec] = useState(false);
  const [onlySafe, setOnlySafe] = useState(false);
  const [onlySbBeats, setOnlySbBeats] = useState(false); // Superbet > piață cu ≥2%
  const [onlyWithOdds, setOnlyWithOdds] = useState(true); // implicit: doar selecții cu cotă reală
  const [showCheap, setShowCheap] = useState(false); // și selecțiile sub cota minimă din Setări (ex. 80%+ la 1.05–1.14)
  const [grades, setGrades] = useState<string[]>([]);
  const [league, setLeague] = useState('');
  const [status, setStatus] = useState<Status>('all');
  const [slot, setSlot] = useState<Slot>('all');
  const [goal, setGoal] = useState<Goal>('off');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('time');
  const gen = useAsync(() => (catalog ? getJSON<{ rows: MeasuredRow[]; labels?: Record<string, string> }>('api/supersocial/generator.json') : Promise.resolve(null)), [catalog]);
  const measured = useMemo(() => {
    const map = new Map<number, MeasuredRow>();
    for (const r of gen.data?.rows ?? []) if (r.k === MEASURED_KEY && r.o >= 1.2 && r.p > 0) map.set(r.m, r);
    return map;
  }, [gen.data]);
  const best = useAsync(() => (catalog ? getJSON<{ min: number; all: { n: number; won: number } }>('api/stats/best_pick.json') : Promise.resolve(null)), [catalog]).data;
  const [view, setView] = useState<View>('match');
  const [limit, setLimit] = useState(12);
  const [sheet, setSheet] = useState(false);
  const ssMode = marketMode === 'ss';
  const expMode = marketMode === 'exp';
  const topMode = marketMode === 'top';
  const specialMode = ssMode || expMode || topMode;
  const main = topMode || catalog;
  const dayBox = useRef<HTMLDivElement>(null);
  const [bar, stuck] = useStuck();
  useEffect(() => { // ziua aleasă se vede mereu, și când e la capătul rândului
    const box = dayBox.current, el = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (box && el) box.scrollTo({ left: el.offsetLeft - (box.clientWidth - el.offsetWidth) / 2 });
  }, [rawDate, marketMode, index.data]);
  const closeSheet = useCallback(() => setSheet(false), []);

  // ieri … ultima zi publicată (pipeline-ul publică azi + 6 zile; minim până la +6)
  const lastDay = index.data?.days?.length ? index.data.days.reduce((a, b) => (b > a ? b : a)) : '';
  const strip = useMemo(() => {
    const out: string[] = [];
    for (let i = catalog ? -1 : 0; i <= 13; i++) {
      const d = addDays(today, i);
      if (i > 6 && d > lastDay) break;
      out.push(d);
    }
    return out;
  }, [today, lastDay, catalog]);
  const available = new Set(index.data?.days ?? []);

  const matches = useMemo(() => (isAll ? (multi.data ?? []).flatMap((d) => d?.matches ?? []) : day.data?.matches ?? []).map(withBest), [isAll, multi.data, day.data]);
  const loadingList = isAll ? index.loading || multi.loading : day.loading;
  const leagues = useMemo(() => [...new Set(matches.map((m) => m.league.name))].sort((a, b) => a.localeCompare(b, 'ro')), [matches]);
  const g = MARKET_GROUPS.find((x) => x.id === group) ?? MARKET_GROUPS[0];

  // o = filtre „ce-ar fi dacă” (cifrele de sus numără exact ce ar apărea la atingere)
  type Over = { minP?: number; onlyRec?: boolean; status?: Status; noOddsFloor?: boolean };
  const passP = (p: Prediction, o: Over = {}) => {
    const mp = o.minP ?? minP, rec = o.onlyRec ?? onlyRec;
    if (goal !== 'off') return passesSafeGoal(p, goal);
    return g.match(p) && p.p >= mp &&
    (p.odds == null ? !onlyWithOdds && minOdds <= settingsMin : ((o.noOddsFloor ?? showCheap) || p.odds >= Math.max(minOdds, settingsMin)) && p.odds <= maxOdds) &&
    (!onlySbBeats || ((sbEdge(p) ?? -1) >= 0.02 && (sbEdge(p) ?? 1) <= 0.3)) && // >30% = aproape sigur linie/piață nepotrivită
    (!rec || isRecommended(p)) &&
    (!onlySafe || isHighSafety(p)) &&
    (!grades.length || (p.grade != null && grades.includes(p.grade)));
  };

  const passM = (m: Match, o: Over = {}) => {
    const st = o.status ?? status;
    if (league && m.league.name !== league) return false;
    if (q && !`${m.home.name} ${m.away.name} ${m.league.name}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (st === 'upcoming' && m.status !== 'notstarted') return false;
    if (st === 'done' && !isFinished(m.status)) return false;
    if (slot !== 'all') { const h = hourRo(m.kickoff_utc); if (slot === 'am' && h >= 12) return false; if (slot === 'pm' && (h < 12 || h >= 18)) return false; if (slot === 'eve' && h < 18) return false; }
    return true;
  };

  const sortP = (a: Prediction, b: Prediction) => onlySbBeats ? (sbEdge(b) ?? -1) - (sbEdge(a) ?? -1) : Number(b.odds != null) - Number(a.odds != null) || (sort === 'safety' ? safetyOf(b) - safetyOf(a) : sort === 'ev' ? (b.ev ?? -9) - (a.ev ?? -9) : sort === 'conf' ? (b.confidence ?? b.p * 100) - (a.confidence ?? a.p * 100) : b.p - a.p);
  const offerOpen = group === 'all' && goal === 'off' && !onlyRec && !onlySafe && !onlySbBeats && !grades.length;
  const filtered = useMemo(() => {
    const out: Array<{ m: Match; ps: Prediction[] }> = [];
    const floor = Math.max(minOdds, settingsMin);
    for (const m of matches) {
      if (!passM(m)) continue;
      const ps = m.predictions.filter((p) => passP(p));
      const row = offerOpen ? measured.get(m.id) : undefined;
      if (row && row.o >= floor && row.o <= maxOdds && row.p >= minP && !ps.some((p) => p.selection === MEASURED_KEY)) {
        ps.push(measuredPrediction(row, gen.data?.labels?.[row.k]));
      }
      ps.sort(sort === 'time' && !onlySbBeats ? compareOffers : sortP);
      const noFilter = group === 'all' && minP <= 0.5 && !onlyRec && !onlySafe && !grades.length;
      if (!ps.length && !(noFilter && q && !m.predictions.length)) continue;
      out.push({ m, ps });
    }
    const key = (x: { m: Match; ps: Prediction[] }) => x.ps[0];
    const hasOdds = (x: { ps: Prediction[] }) => Number(x.ps[0]?.odds != null);
    if (sort === 'time' && !onlySbBeats) out.sort((a, b) => (isAll ? roDay(a.m.kickoff_utc).localeCompare(roDay(b.m.kickoff_utc)) : 0) || Number(isStarted(a.m)) - Number(isStarted(b.m)) || hasOdds(b) - hasOdds(a) || Number(isFinished(a.m.status)) - Number(isFinished(b.m.status)) || a.m.kickoff_utc.localeCompare(b.m.kickoff_utc));
    else out.sort((a, b) => { const pa = key(a), pb = key(b); if (!pa) return 1; if (!pb) return -1; return sortP(pa, pb); });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches, isAll, group, minP, minOdds, maxOdds, onlyRec, onlySafe, onlySbBeats, onlyWithOdds, showCheap, grades, league, status, slot, q, sort, settingsMin, goal, offerOpen, measured, gen.data]);
  const flat = useMemo(() => filtered.flatMap(({ m, ps }) => ps.map((p) => ({ m, p }))).sort((a, b) => sort === 'time' && !onlySbBeats ? Number(b.p.odds != null) - Number(a.p.odds != null) || a.m.kickoff_utc.localeCompare(b.m.kickoff_utc) : sortP(a.p, b.p)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filtered, sort]);
  // cardul mare: primul meci din listă care se mai poate juca
  const spot = filtered.find((x) => x.ps.length > 0 && x.ps[0].odds != null && !isStarted(x.m));
  const ended = filtered.map((x) => x.ps[0]?.result).filter((r) => r === 'won' || r === 'lost');
  const nPred = flat.length;
  // meciuri ascunse doar de cota minimă din Setări (Alin, 2.01.2027: la 1,80+ rămânea un singur meci din 83, fără nicio explicație)
  const shown = new Set(filtered.map(({ m }) => m.id));
  const hiddenCheap = !showCheap && minOdds <= settingsMin && (settingsMin > DEFAULT_SETTINGS.minOdds || minP >= 0.7)
    ? matches.filter((m) => !shown.has(m.id) && passM(m) && m.predictions.some((p) => passP(p, { noOddsFloor: true }))).length : 0;
  const nActive = [goal !== 'off', group !== 'all', minP !== 0.5, minOdds !== settingsMin, maxOdds < 10, onlyRec, onlySafe, onlySbBeats, !onlyWithOdds, showCheap, grades.length > 0, !!league, status !== 'all', slot !== 'all'].filter(Boolean).length;
  const reset = () => { setGoal('off'); setGroup('all'); setMinP(0.5); setMinOdds(settingsMin); setMaxOdds(10); setOnlyRec(false); setOnlySafe(false); setOnlySbBeats(false); setOnlyWithOdds(true); setShowCheap(false); setGrades([]); setLeague(''); setStatus('all'); setSlot('all'); };
  const goalScan = useMemo(() => {
    let priced = 0, cheap = 0, low = 0, htSeen = 0;
    for (const m of matches) for (const p of m.predictions) {
      const kind = safeGoalKind(p);
      if (!kind || (goal !== 'both' && goal !== 'off' && kind !== goal)) continue;
      if (kind === 'ht') htSeen += 1;
      if (goal === 'off') continue;
      const sb = superbetPrice(p);
      const rule = SAFE_GOALS[kind];
      if (sb == null) continue;
      priced += 1;
      if (sb < rule.minOdds) cheap += 1;
      else if (p.p < rule.minP) low += 1;
    }
    return { priced, cheap, low, htSeen };
  }, [matches, goal]);

  const filterBody = (
    <div className="space-y-5">
      <FilterGroup title="Ordine">
        <Segmented size="sm" value={sort} onChange={setSort} options={[{ value: 'time', label: 'Oră' }, { value: 'p', label: 'Șansă' }, { value: 'conf', label: 'Date' }, { value: 'safety', label: 'Scor' }]} />
      </FilterGroup>
      <FilterGroup title="Afișare">
        <Segmented size="sm" value={view} onChange={setView} options={[{ value: 'match', label: 'Una pe meci' }, { value: 'flat', label: 'Toate' }, { value: 'cards', label: 'Carduri' }]} />
      </FilterGroup>
      <FilterGroup title="Ce predicții vrei">
        <FilterToggle on={onlyRec} onClick={() => setOnlyRec(!onlyRec)} title="Recomandate" desc={`Trec toate pragurile Robotului: șansă de cel puțin ${REC.minP * 100}%, cotă ${REC.minOdds}–${REC.maxOdds}, cotă peste șansa estimată.`} />
        <FilterToggle on={onlySafe} onClick={() => setOnlySafe(!onlySafe)} title="Șansă mare" desc="Șansă de cel puțin 60% și date bune sau solide." />
        <FilterToggle on={onlySbBeats} onClick={() => setOnlySbBeats(!onlySbBeats)} title="Superbet plătește mai bine" desc="Cota Superbet e cu cel puțin 2% peste media pieței." />
        <FilterToggle on={onlyWithOdds} onClick={() => setOnlyWithOdds(!onlyWithOdds)} title="Doar cu cotă reală" desc="Ascunde selecțiile fără cotă la Superbet (nu se pot juca)." />
      </FilterGroup>
      <FilterGroup title="Goluri sigure (Superbet)">
        <p className="text-xs text-muted-foreground">Peste 1,5 în meci (șansă ≥ {Math.round(SAFE_GOALS.o15.minP * 100)}%, cotă de la {SAFE_GOALS.o15.minOdds.toFixed(2)}) sau gol până la pauză (șansă ≥ {Math.round(SAFE_GOALS.ht.minP * 100)}%, cotă de la {SAFE_GOALS.ht.minOdds.toFixed(2)}).</p>
        <Segmented size="sm" value={goal} onChange={setGoal} options={[{ value: 'off', label: 'Oprit' }, { value: 'o15', label: 'Peste 1,5' }, { value: 'ht', label: 'Pauză' }, { value: 'both', label: 'Ambele' }]} />
      </FilterGroup>
      <FilterGroup title="Piață">
        <div className="flex flex-wrap gap-1.5">
          {MARKET_GROUPS.map((m) => <button key={m.id} className={cn('chip', group === m.id && 'chip-on')} onClick={() => setGroup(m.id)}>{m.label}</button>)}
        </div>
      </FilterGroup>
      <FilterGroup title="Șansă și cote">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-xs text-muted-foreground">Șansă minimă: <b className="text-foreground">{minP <= 0 ? 'toate' : `${Math.round(minP * 100)}%`}</b>
            <input type="range" min={0} max={0.95} step={0.05} value={minP} onChange={(e) => setMinP(Number(e.target.value))} className="mt-1 h-8 w-full" />
          </label>
          <label className="text-xs text-muted-foreground">Cotă minimă: <b className="text-foreground">{minOdds.toFixed(2)}</b>
            <input type="range" min={settingsMin} max={3} step={0.05} value={minOdds} onChange={(e) => setMinOdds(Number(e.target.value))} className="mt-1 h-8 w-full" />
          </label>
          <label className="text-xs text-muted-foreground">Cotă maximă: <b className="text-foreground">{maxOdds >= 10 ? 'fără limită' : maxOdds.toFixed(2)}</b>
            <input type="range" min={1.3} max={10} step={0.1} value={maxOdds} onChange={(e) => setMaxOdds(Number(e.target.value))} className="mt-1 h-8 w-full" />
          </label>
        </div>
      </FilterGroup>
      <FilterGroup title="Încredere">
        <div className="flex flex-wrap gap-1.5">{['A', 'B', 'C', 'D'].map((x) => <button key={x} aria-pressed={grades.includes(x)} className={cn('chip justify-center', grades.includes(x) && 'chip-on')} onClick={() => setGrades(grades.includes(x) ? grades.filter((y) => y !== x) : [...grades, x])}>{confidence(x)!.short}</button>)}</div>
      </FilterGroup>
      <FilterGroup title="Ligă">
        <select aria-label="Ligă" className="input min-h-11" value={league} onChange={(e) => setLeague(e.target.value)}>
          <option value="">Toate ligile ({leagues.length})</option>
          {leagues.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </FilterGroup>
      <FilterGroup title="Stare și oră">
        <div className="flex flex-col gap-2">
          <Segmented size="sm" value={status} onChange={setStatus} options={[{ value: 'all', label: 'Toate' }, { value: 'upcoming', label: 'Nejucate' }, { value: 'done', label: 'Terminate' }]} />
          <Segmented size="sm" value={slot} onChange={setSlot} options={[{ value: 'all', label: 'Orice oră' }, { value: 'am', label: '< 12' }, { value: 'pm', label: '12–18' }, { value: 'eve', label: '> 18' }]} />
        </div>
      </FilterGroup>
    </div>
  );
  const advanced = [
    group !== 'all' ? { k: 'piață', t: g.label, x: () => setGroup('all') } : null,
    minP !== 0.5 ? { k: 'șansă', t: minP <= 0 ? 'orice șansă' : `șansă ≥ ${Math.round(minP * 100)}%`, x: () => setMinP(0.5) } : null,
    minOdds !== settingsMin ? { k: 'min', t: `cotă ≥ ${minOdds.toFixed(2)}`, x: () => setMinOdds(settingsMin) } : null,
    maxOdds < 10 ? { k: 'max', t: `cotă ≤ ${maxOdds.toFixed(2)}`, x: () => setMaxOdds(10) } : null,
    onlyRec ? { k: 'rec', t: 'recomandate', x: () => setOnlyRec(false) } : null,
    goal !== 'off' ? { k: 'goal', t: goal === 'o15' ? 'goluri sigure: peste 1,5' : goal === 'ht' ? 'goluri sigure: pauză' : 'goluri sigure', x: () => setGoal('off') } : null,
    onlySafe ? { k: 'safe', t: 'șansă mare', x: () => setOnlySafe(false) } : null,
    onlySbBeats ? { k: 'sb', t: 'Superbet plătește mai bine', x: () => setOnlySbBeats(false) } : null,
    !onlyWithOdds ? { k: 'odds', t: 'și fără cotă', x: () => setOnlyWithOdds(true) } : null,
    showCheap ? { k: 'cheap', t: `și cote sub ${settingsMin.toFixed(2)}`, x: () => setShowCheap(false) } : null,
    grades.length ? { k: 'gr', t: `încredere ${grades.join('')}`, x: () => setGrades([]) } : null,
    league ? { k: 'lg', t: league, x: () => setLeague('') } : null,
    status !== 'all' ? { k: 'st', t: status === 'upcoming' ? 'nejucate' : 'terminate', x: () => setStatus('all') } : null,
    slot !== 'all' ? { k: 'ora', t: slot === 'am' ? 'înainte de 12' : slot === 'pm' ? '12–18' : 'după 18', x: () => setSlot('all') } : null,
  ].filter((v): v is { k: string; t: string; x: () => void } => !!v);

  return (
    <div className="nv-page">
      <PageTop title={MODE_TITLE[marketMode]} sub={MODE_SUB[marketMode]} back={main ? undefined : { to: '/predictii', label: 'Predicții' }} help={<>
        <p><b>Top 10</b>: cele mai bine plătite predicții ale zilei, câte una pe meci, căutate în toate piețele de goluri Superbet la cote de 1,30–1,50. <b>Pentru bilete</b>: predicțiile din care își face Robotul biletele. Atinge una ca să vezi de ce e aleasă.</p>
        <p><b>Toate meciurile</b>: cea mai bună predicție la fiecare meci, căutată în toate piețele de goluri Superbet la cote de 1,30–1,50. La 2.110 meciuri verificate au ieșit 71 din 100. Din filtre poți cere o piață, o șansă minimă sau toate predicțiile.</p>
        <p><b>SuperAvantaj</b> (în Recomandate): victorii care se plătesc și dacă echipa conduce la un moment dat cu 2 goluri, la un preț bun acum.</p>
        <p><b>Șansa</b> (procentul din cerc) spune cât de des ar trebui să iasă predicția: 70% = cam 7 din 10. <b>Cota</b> din dreapta se pune pe biletul tău când o atingi.</p>
        <p>Nicio predicție nu bate sigur casa: la 100 de lei jucați se întorc în medie cam 95. Toate orele sunt în ora României.</p>
      </>} />
      {main && <Switcher<Mode> label="Ce predicții vezi" value={marketMode} onChange={setMarketMode}
        options={[{ value: 'top', label: 'Recomandate' }, { value: 'all', label: 'Toate meciurile' }]} />}

      <div ref={bar} className={cn('filter-bar sticky top-0 z-20 -mx-4 px-4 py-2', stuck && 'is-stuck')}>
        <div className="-mx-4 flex items-center gap-1.5 overflow-x-auto px-4 scrollbar-none" role="group" aria-label="Alege ziua" ref={dayBox}>
          {strip.map((d) => { const on = !isAll && d === date; const [top, bottom] = dayPill(d, today); return (
            <button key={d} type="button" aria-pressed={on} onClick={() => setDate(d)} className={cn('pk-dayb', on && 'pill-on', !available.has(d) && !on && 'opacity-50')}>
              <span>{top}</span><b className="num">{bottom}</b>
            </button>); })}
          <button type="button" aria-pressed={isAll} onClick={() => setDate(ALL)} className={cn('pk-dayb', isAll && 'pill-on')}><span>Toate</span><b>zilele</b></button>
          {catalog && <label className="flex min-h-[46px] shrink-0 cursor-pointer items-center gap-1 rounded-2xl border bg-card px-2.5"><CalendarDays className="h-4 w-4 text-muted-foreground" />
            <input type="date" aria-label="Alege data" className="w-[112px] bg-transparent text-[13px] outline-none" value={isAll ? '' : date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </label>}
        </div>
      </div>
      {catalog && <div>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input className="input rounded-full pl-10" aria-label="Caută echipă sau ligă" placeholder="Echipă sau ligă" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <button type="button" className="btn btn-outline h-11 shrink-0 gap-2 rounded-full px-4" onClick={() => setSheet(true)}><SlidersHorizontal className="h-4 w-4" />Filtre{nActive > 0 && <span className="num">{nActive}</span>}</button>
        </div>
        {advanced.length > 0 && <div className="mt-2 flex gap-1.5 overflow-x-auto scrollbar-none">
          {advanced.map((a) => <button key={a.k} type="button" className="chip chip-on shrink-0" onClick={a.x}>{a.t} ×</button>)}
          <button type="button" className="chip shrink-0" onClick={reset}>Șterge tot</button>
        </div>}
      </div>}
      <Sheet open={sheet} onClose={closeSheet} title="Filtre" subtitle={`${filtered.length} meciuri · ${nPred} selecții · se actualizează imediat`}
        footer={<div className="flex gap-2"><button className="btn btn-outline min-h-11 flex-1" onClick={reset}>Resetează tot</button><button className="btn btn-primary min-h-11 flex-1" onClick={closeSheet}>Gata · {nPred}</button></div>}>
        {filterBody}
      </Sheet>

      {day.data?._source === 'legacy' && <Notice tone="warn">Ziua asta nu e încă actualizată: vezi predicțiile vechi, unele fără cotă.</Notice>}

      {!specialMode && hiddenCheap > 0 && (
        <Notice tone={settingsMin > DEFAULT_SETTINGS.minOdds ? 'warn' : undefined}>
          {settingsMin > DEFAULT_SETTINGS.minOdds ? <>
            Ai cota minimă {ro2(settingsMin)} în Setări, așa că {hiddenCheap === 1 ? <><b>1</b> meci e ascuns</> : <><b>{hiddenCheap}</b> meciuri sunt ascunse</>}.{' '}
            <button type="button" className="inline-flex min-h-11 items-center font-bold text-primary underline" onClick={() => { actions.setSettings({ minOdds: DEFAULT_SETTINGS.minOdds }); setMinOdds(DEFAULT_SETTINGS.minOdds); }}>Arată toate meciurile</button>
          </> : <>
            Încă <b>{hiddenCheap}</b> {hiddenCheap === 1 ? 'meci are' : 'meciuri au'} selecții cu șansă mare, dar cu cota sub {ro2(settingsMin)}.{' '}
            <button type="button" className="inline-flex min-h-11 items-center font-bold text-primary underline" onClick={() => setShowCheap(true)}>Arată-le</button>
          </>}
        </Notice>
      )}
      {catalog && filtered.length > 0 && <ListHead n={view === 'flat' ? nPred : filtered.length} one={view === 'flat' ? 'predicție' : 'meci'} many={view === 'flat' ? 'predicții' : 'meciuri'}
        name={isAll ? 'pe toate zilele' : date === today ? 'azi' : date === addDays(today, 1) ? 'mâine' : date === addDays(today, -1) ? 'ieri' : longDay(date).toLowerCase()}>
        {offerOpen && view === 'match' && (ended.length >= 5 ? <><b>{ended.filter((r) => r === 'won').length} din {ended.length}</b> au ieșit {date < today && !isAll ? '' : 'până acum'}</> : best && best.all.n >= best.min ? <>Au ieșit <b>{Math.round((best.all.won / best.all.n) * 100)} din 100</b> până acum</> : <>Regula a scos <b>71 din 100</b> la verificare</>)}
      </ListHead>}

      {topMode ? <RecommendedList day={isAll ? null : date} today={today} /> : ssMode ? <SupersocialList day={isAll ? null : date} today={today} /> : expMode ? <Suspense fallback={<Loading />}><ExperimentalMarkets day={isAll ? null : date} /></Suspense> : loadingList ? <Loading /> : !matches.length ? (
        <Empty title="Nu există meciuri publicate pentru această zi" icon={<CalendarDays className="h-6 w-6" />}>Alege altă zi. Programul se publică pe ±7 zile.</Empty>
      ) : !filtered.length ? (
        <Empty title={goal !== 'off' ? 'Nimic în banda asta' : 'Niciun rezultat cu filtrele curente'}>
          {goal !== 'off' ? (
            <p className="text-sm text-muted-foreground">
              {goal !== 'o15' && goalScan.htSeen === 0 ? 'Peste 0,5 la pauză nu e încă în predicțiile publicate. ' : ''}
              {goalScan.cheap > 0 ? `${goalScan.cheap} meciuri au cotă Superbet sub prag, deși șansa e mare. ` : ''}
              {goalScan.low > 0 ? `${goalScan.low} au cota bună, dar șansa e sub prag. ` : ''}
              Mai bine pauză decât un preț prea mic.
            </p>
          ) : <button type="button" className="btn btn-outline mt-1 min-h-11" onClick={reset}>Resetează filtrele</button>}
        </Empty>
      ) : view === 'match' ? (
        <div className="tp">
          {spot && <MatchPickRow key={spot.m.id} m={spot.m} p={spot.ps[0]} all spot={sort === 'time' ? 'Urmează' : sort === 'p' ? 'Cea mai mare șansă' : 'Nr. 1'} />}
          {filtered.length > (spot ? 1 : 0) && <div className="tp-list">
            {filtered.filter((x) => x !== spot).slice(0, limit * 2).map(({ m, ps }, i, arr) => (
              <Fragment key={m.id}>
                {isAll && sort === 'time' && (i === 0 || roDay(arr[i - 1].m.kickoff_utc) !== roDay(m.kickoff_utc)) && <div className="pk-day">{roDay(m.kickoff_utc) === today ? 'Azi' : longDay(roDay(m.kickoff_utc))}</div>}
                {!isAll && sort === 'time' && isStarted(m) && (i === 0 ? !!spot : !isStarted(arr[i - 1].m)) && <div className="pk-day">Deja începute</div>}
                <MatchPickRow m={m} p={ps[0]} all />
              </Fragment>
            ))}
          </div>}
        </div>
      ) : view === 'cards' ? (
        <div className="stagger grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {filtered.slice(0, limit).map(({ m, ps }, i, arr) => (
            <Fragment key={m.id}>
              {isAll && sort === 'time' && (i === 0 || roDay(arr[i - 1].m.kickoff_utc) !== roDay(m.kickoff_utc)) && <DayHeader d={roDay(m.kickoff_utc)} today={today} />}
              <MatchCard m={m} focus={ps} />
            </Fragment>
          ))}
        </div>
      ) : (
        <div className="tp-groups"><div className="tp-list">
          {flat.slice(0, limit * 2).map(({ m, p }, i, arr) => (
            <Fragment key={`${m.id}-${p.id}`}>
              {isAll && sort === 'time' && (i === 0 || roDay(arr[i - 1].m.kickoff_utc) !== roDay(m.kickoff_utc)) && <div className="pk-day">{roDay(m.kickoff_utc) === today ? 'Azi' : longDay(roDay(m.kickoff_utc))}</div>}
              <MatchPickRow m={m} p={p} />
            </Fragment>
          ))}
        </div></div>
      )}
      {catalog && (view === 'cards' ? filtered.length > limit : (view === 'flat' ? flat.length : filtered.length) > limit * 2) && (
        <LoadMore key={limit} onMore={() => setLimit((l) => l + 16)} />
      )}
      {main && <div className="nv-list">
        <NavRow to="/predictii?mod=ss" mark={<span className="nv-ico"><Flag /></span>} name="Piețe speciale" hint="Cornere, reprize, cartonașe" />
        <NavRow to="/predictii?mod=exp" mark={<span className="nv-ico"><FlaskConical /></span>} name="Experimente" hint="Se testează, nu intră pe bilete" />
      </div>}
    </div>
  );
}
