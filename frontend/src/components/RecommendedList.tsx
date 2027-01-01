import { Fragment, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useAsync, getJSON } from '@/lib/fetcher';
import { addDays, dayLabel } from '@/lib/format';
import { Loading, Empty } from '@/components/kit';
import { cn } from '@/lib/utils';
import { More, acc } from '@/components/nova/ui';
import { LineRow, pickTone } from '@/components/PickRow';
import { TopPicks, type BestDoc, type TopDoc } from '@/components/TopPicks';
import { useSuperAvantaj, type SaRow } from '@/lib/superavantaj';
import { back } from '@/lib/value';
import type { TicketLeg } from '@/lib/types';

type Row = {
  match_id: number; kickoff_utc: string; day: string | null; home: string; away: string; league?: string | null;
  label: string; odds: number; p: number; bonus_ok: boolean; kind: 'tipar' | 'liga' | 'pinnacle' | 'nou'; why: string;
  home_id?: number | null; away_id?: number | null; market?: string | null; sel?: string | null; line?: number | null;
};
type Market = { label: string; n: number; won: number; roi: number | null; hit: number | null; off: boolean; days: number };
type Disc = { key: string; label: string; status: 'proba' | 'activ' | 'scos'; band_lo: number; band_hi: number; n: number; roi: number | null; fwd_n: number | null; fwd_roi: number | null };
type Doc = { generated_at: string; count: number; rows: Row[]; note: string; markets?: Market[]; discovery?: Disc[] };

// pe biletul manual doar piețele pe care aplicația le poate deconta singură (ca în generator)
const SLIP_MARKETS = new Set(['ss', '1x2', 'over_under', 'btts', 'double_chance']);
const slipLine = (r: Row) => r.line ?? (r.market === 'over_under' ? 1.5 : null);
// „Peste 0.5 goluri; Peste 7.5 cornere” (Bet Builder Superbet) = cheia BB_G05_C75, decontată pe server
function bbKey(r: Row): string | null {
  const m = /peste 0\.5 goluri; peste ([678])\.5 cornere/i.exec(r.sel ?? '');
  return m ? `BB_G05_C${m[1]}5` : null;
}
function toLeg(r: Row): TicketLeg | null {
  const bb = r.market === 'bb' ? bbKey(r) : null;
  const market = bb ? 'ss' : r.market;
  const sel = bb ?? r.sel;
  if (!market || !sel || !SLIP_MARKETS.has(market)) return null;
  return { match_id: r.match_id, kickoff_utc: r.kickoff_utc, league: r.league ?? undefined, home: r.home, away: r.away, market,
    line: bb ? null : slipLine(r), selection: sel, label: r.label, odds: r.odds, p: r.p, p_market: 1 / r.odds, odds_source: 'superbet', reasons: [r.why] };
}
// aceeași regulă ca în Robot (super_tickets.INTL): internaționalele și amicalele au ieșit −8% față de +6% la cluburi
const INTL = /international|nations league|world cup|qualif|friendl|euro 20|copa am|gold cup|africa cup/i;
const hourRo = (iso: string) => Number(new Intl.DateTimeFormat('ro-RO', { timeZone: 'Europe/Bucharest', hour: '2-digit', hour12: false }).format(new Date(iso)));
const isNight = (iso: string) => hourRo(iso) < 10;
const isIntl = (r: Row) => INTL.test(r.league ?? '');
const warn = (r: Row) => [r.kind === 'nou' && 'piață nouă', isNight(r.kickoff_utc) && 'meci de noapte', isIntl(r) && 'internațional'].filter(Boolean).join(' · ');

const saLeg = (r: SaRow): TicketLeg => ({ match_id: r.match_id, kickoff_utc: r.kickoff_utc, league: r.league ?? undefined, home: r.home, away: r.away, market: '1x2', line: null,
  selection: r.sel, label: `Victorie ${r.sel === 'HOME' ? r.home : r.away}`, odds: r.odds, p: r.p, p_market: 1 / r.odds, odds_source: 'superbet', reasons: [] });

/** Cât se întoarce în medie din 1 leu: măsurat după cotă, iar unde piața ei a ieșit mai slab, cifra mai mică. Diferența față de alte case nu
 *  intră: pe 14.500 de selecții (nov.–dec. 2026) nu a spus nimic despre cât se întoarce. */
const rowValue = (r: Row) => Math.min(back(r.odds), r.p * r.odds);
/** Sub atât, selecția stă strânsă la capătul listei. */
const GOOD = 0.935;
type Sort = 'value' | 'time' | 'p';
const SORTS: Record<Sort, string> = { value: 'După valoare', time: 'După oră', p: 'După șansă' };
const NEXT: Record<Sort, Sort> = { value: 'time', time: 'p', p: 'value' };

/** Câte au ieșit până acum din predicțiile de felul ăsta. */
function Hits({ won, n, when }: { won?: number; n?: number; when: string }) {
  if (won == null || !n || n < 30) return null;
  return <p className="pk-hit">Au ieșit <b className="num">{Math.round((won / n) * 100)} din 100</b> {when} ({won} din {n}).</p>;
}

/** Victoriile din oferta SuperAvantaj la un preț bun, de pus pe biletul tău. */
function SaList({ rows, day, today, byP, short }: { rows: SaRow[]; day: string | null; today: string; byP: boolean; short?: boolean }) {
  const xs = byP ? [...rows].sort((a, b) => b.p - a.p) : rows;
  const done = useAsync(() => getJSON<{ total: { n: number; won?: number } }>('api/stats/superavantaj.json').catch(() => null), []).data?.total;
  return (
    <>
      {!short && <p className="text-[13.5px] leading-snug text-muted-foreground">Pariul câștigă și dacă echipa conduce la un moment dat cu 2 goluri. La 100 de lei jucați pe 1.069 de meciuri verificate s-au întors cam 100, față de 96 fără regula asta.</p>}
      {!short && <Hits won={done?.won} n={done?.n} when="de la 19 noiembrie" />}
      <div className="tp-list">
        {xs.map((r, i) => (
          <Fragment key={r.match_id}>
            {!day && !byP && (i === 0 || xs[i - 1].day !== r.day) && <div className="pk-day">{r.day === today ? 'Azi' : dayLabel(r.day)}</div>}
            <LineRow id={r.match_id} day={r.day} kickoff={r.kickoff_utc} home={r.home} away={r.away} league={r.league} pick={`Victorie ${r.sel === 'HOME' ? r.home : r.away}`} p={r.p} odds={r.odds} leg={saLeg(r)} tone="sec-sa"
              more={<p>La 100 de lei jucați pe predicții ca asta se întorc, în medie, cam <b className="num text-foreground">{Math.round(r.q * 100)} lei</b>, calculat la cota de acum.{r.odds < 1.4 ? ' Cota e sub 1,40, deci nu prinde SuperBonus.' : ''}</p>} />
          </Fragment>
        ))}
      </div>
    </>
  );
}

/** Selecțiile recomandate: piețele din care Robotul face biletele, cu motivul din istoric. Filtre: piață, doar cluburi. */
export function RecommendedList({ day, today }: { day: string | null; today: string }) {
  const q = useAsync(() => getJSON<Doc>('api/recommended.json').catch(() => null), []);
  const top = useAsync(() => getJSON<TopDoc>('api/top.json').catch(() => null), []).data;
  const best = useAsync(() => getJSON<BestDoc>('api/stats/best_pick.json').catch(() => null), []).data;
  const [sort, setSort] = useState<Sort>('value');
  const [market, setMarket] = useState('');
  const [clubs, setClubs] = useState(true);
  const [limit, setLimit] = useState(40);
  const [now] = useState(() => Date.now());
  const [sp, setSp] = useSearchParams();
  const saDoc = useSuperAvantaj();
  const saRows = useMemo(() => (saDoc?.rows ?? []).filter((r) => (!day || r.day === day) && Date.parse(r.kickoff_utc) > now), [saDoc, day, now]);
  const saOn = sp.get('sa') === '1';
  const pick = (m: string, sa = false) => { setMarket(m); if (sa !== saOn) { if (sa) sp.set('sa', '1'); else sp.delete('sa'); setSp(sp, { replace: true }); } };
  const ofDay = useMemo(() => (q.data?.rows ?? []).filter((r) => !day || r.day === day), [q.data, day]);
  const labels = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of ofDay) if (!clubs || !isIntl(r)) n.set(r.label, (n.get(r.label) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]);
  }, [ofDay, clubs]);
  const rows = useMemo(() => {
    const xs = ofDay.filter((r) => (!clubs || !isIntl(r)) && (!market || r.label === market));
    return sort === 'p' ? [...xs].sort((a, b) => b.p - a.p) : xs;
  }, [ofDay, clubs, market, sort]);
  if (q.loading) return <Loading />;
  // „Toate zilele”: topul primei zile care mai are meciuri
  const topDay = day ?? Object.keys(top?.days ?? {}).sort().find((d) => top!.days[d].some((r) => Date.parse(r.kickoff_utc) > now));
  const topRows = (topDay && top?.days[topDay]) || [];
  const topView = topDay && topRows.length > 0 ? <TopPicks key={topDay} rows={topRows} day={topDay} name={topDay === today ? 'azi' : topDay === addDays(today, 1) ? 'mâine' : dayLabel(topDay)} best={best} /> : null;
  if (!q.data) return topView ?? <Empty title="Lista recomandată nu e încă publicată">Apare după următoarea rulare a Robotului.</Empty>;
  const activeMarket = market && labels.some(([l]) => l === market) ? market : '';
  const hit = (l: string) => q.data?.markets?.find((m) => m.label.toLowerCase() === l.toLowerCase());
  const shown = activeMarket ? hit(activeMarket) : undefined;
  const total = labels.reduce((a, [, n]) => a + n, 0);
  const intl = ofDay.filter(isIntl).length;
  // „După valoare”, fără filtru: întâi SuperAvantaj, apoi restul pe ore, iar cele la preț slab strânse jos
  const split = sort === 'value' && !activeMarket && !saOn;
  const good = rows.filter((r) => rowValue(r) >= GOOD), weak = rows.filter((r) => rowValue(r) < GOOD);
  const saTop = split ? saRows : [];
  const item = (r: Row, i: number, arr: Row[]) => (
    <Fragment key={`${r.match_id}-${r.label}`}>
      {!day && sort !== 'p' && (i === 0 || arr[i - 1].day !== r.day) && <div className="pk-day">{r.day === today ? 'Azi' : dayLabel(r.day ?? '')}</div>}
      <LineRow id={r.match_id} day={r.day} kickoff={r.kickoff_utc} home={r.home} away={r.away} league={r.league} pick={r.label.replace(/(\d)\.(\d)/g, '$1,$2')} p={r.p} odds={r.odds}
        leg={toLeg(r)} started={Date.parse(r.kickoff_utc) <= now}
        badge={warn(r) && <span className="text-warn"> · {warn(r)}</span>}
        more={<><Hits won={hit(r.label)?.won} n={hit(r.label)?.n} when="pe piața asta, în ultimele 30 de zile" /><p>La 100 de lei jucați pe predicții ca asta se întorc, în medie, cam <b className="num text-foreground">{Math.round(rowValue(r) * 100)} lei</b>. {r.why}{r.bonus_ok ? ' Intră la SuperBonus.' : ''}</p></>} />
    </Fragment>
  );
  return (
    <div className="space-y-4">
      {topView}
      <div className="tp-head tp-head-2"><h2>Pentru bilete</h2><p>Din ele își face Robotul biletele</p></div>
      <div className="pk-chips" role="group" aria-label="Piață">
        <button type="button" className={cn('chip', !activeMarket && !saOn && 'chip-on')} aria-pressed={!activeMarket && !saOn} onClick={() => pick('')}>Toate <span className="num">{total + saRows.length}</span></button>
        {(saRows.length > 0 || saOn) && <button type="button" className={cn('chip', saOn && 'chip-on')} aria-pressed={saOn} style={acc('sec-sa')} onClick={() => pick('', true)}><i className="pk-dot" aria-hidden />SuperAvantaj <span className="num">{saRows.length}</span></button>}
        {labels.map(([l, n]) => <button key={l} type="button" className={cn('chip', !saOn && activeMarket === l && 'chip-on')} aria-pressed={!saOn && activeMarket === l} style={acc(pickTone(l))} onClick={() => pick(l)}><i className="pk-dot" aria-hidden />{l.replace(/(\d)\.(\d)/g, '$1,$2')} <span className="num">{n}</span></button>)}
      </div>
      <div className="pk-bar">
        {saOn ? <span>Victorii la preț bun</span> : intl > 0 ? <button type="button" className="min-h-10 text-left" onClick={() => setClubs(!clubs)}>{clubs ? <>{intl} internaționale ascunse. <b className="text-primary">Arată-le</b></> : <>Cu internaționale. <b className="text-primary">Doar cluburi</b></>}</button> : <span />}
        <button type="button" className="min-h-10 shrink-0 font-semibold text-primary" onClick={() => setSort(NEXT[sort])}>{SORTS[sort]} ⇅</button>
      </div>
      {!saOn && shown && <Hits won={shown.won} n={shown.n} when={`în ultimele ${shown.days} de zile`} />}
      {saOn ? (saRows.length ? <SaList rows={saRows} day={day} today={today} byP={sort === 'p'} /> : <Empty title="Nicio victorie SuperAvantaj la preț bun">Alege altă zi sau „Toate zilele”.</Empty>) : !rows.length && !saTop.length ? <Empty title="Nicio predicție recomandată aici">Alege altă zi sau „Toate zilele”.</Empty> : (
        <div className="tp-groups">
          {saTop.length > 0 && <>
            <div className="pk-grp" style={acc('sec-sa')}><b>Cel mai bun preț: SuperAvantaj</b><span>La 100 de lei se întorc cam 100. Câștigă și la 2 goluri avans.</span></div>
            <SaList rows={saTop} day={day} today={today} byP={false} short />
          </>}
          {split && good.length > 0 && saTop.length > 0 && <div className="pk-grp"><b>Restul selecțiilor bune</b><span>La 100 de lei se întorc cam 95.</span></div>}
          {(split ? good : rows).length > 0 && <div className="tp-list">{(split ? good : rows).slice(0, limit).map((r, i, arr) => item(r, i, arr))}</div>}
        </div>
      )}
      {split && weak.length > 0 && <More title={`La preț mai slab (${weak.length})`} hint="La 100 de lei se întorc, în medie, sub 94"><div className="tp-list tp-flat">{weak.map((r, i, arr) => item(r, i, arr))}</div></More>}
      {!saOn && (split ? good : rows).length > limit && <button type="button" className="btn btn-outline min-h-11 w-full" onClick={() => setLimit((l) => l + 40)}>Încă {Math.min(40, (split ? good : rows).length - limit)}</button>}
      <div className="nv-list"><More title="Despre piețe" hint="Cum merg pe Superbet și ce a găsit Robotul nou"><div className="space-y-3">
      <div className="nv-prose"><p>{q.data.note}</p></div>
      <details className="nv-det">
        <summary className="cursor-pointer text-sm font-bold">Piețe noi găsite de Robot ({(q.data.discovery ?? []).filter((d) => d.status !== 'scos').length})</summary>
        <div className="mt-2 space-y-1.5 text-sm">
          {!(q.data.discovery ?? []).length && <p className="text-xs text-muted-foreground">Încă niciuna. Robotul verifică zilnic toate piețele Superbet (cluburi, ziua, cote de închidere); una nouă intră în probă după 150 de selecții, dacă a ieșit pe plus cu cel puțin 3% în ambele jumătăți ale ultimelor 60 de zile.</p>}
          {(q.data.discovery ?? []).map((d) => (
            <div key={`${d.key}-${d.band_lo}`} className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 truncate">{d.label} <span className="text-xs text-muted-foreground">{d.band_lo.toFixed(2)}–{d.band_hi.toFixed(2)}</span></span>
              <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-bold', d.status === 'activ' ? 'bg-primary/15 text-primary' : d.status === 'proba' ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400' : 'bg-muted text-muted-foreground')}>{d.status === 'activ' ? 'pe bilete' : d.status === 'proba' ? `în probă ${d.fwd_n ?? 0}/80` : 'scoasă'}</span>
              <span className="w-12 text-right text-xs font-bold tabular-nums">{d.roi == null ? '–' : `${d.roi >= 0 ? '+' : ''}${Math.round(d.roi * 100)}%`}</span>
            </div>
          ))}
        </div>
      </details>
      {!!q.data.markets?.length && (
        <details className="nv-det">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold">Cum merg piețele pe Superbet (ultimele {q.data.markets[0].days} de zile)</summary>
          <div className="mt-2 divide-y text-sm">
            {[...q.data.markets].sort((a, b) => (b.roi ?? -9) - (a.roi ?? -9)).map((m) => (
              <div key={m.label} className="flex items-center justify-between gap-2 py-1.5">
                <span className="min-w-0 flex-1 truncate">{m.label}{m.off && <span className="ml-1 text-[11px] font-bold text-destructive">· scoasă de pe bilete</span>}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{m.won}/{m.n}</span>
                <span className={cn('w-14 text-right font-bold tabular-nums', (m.roi ?? 0) >= 0 ? 'text-primary' : 'text-destructive')}>{m.roi == null ? '–' : `${m.roi >= 0 ? '+' : ''}${Math.round(m.roi * 100)}%`}</span>
              </div>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">La cota de închidere Superbet. O piață care pierde peste 6% pe cel puțin 150 de selecții iese singură de pe bilete până își revine.</p>
        </details>
      )}
      </div></More></div>
    </div>
  );
}
