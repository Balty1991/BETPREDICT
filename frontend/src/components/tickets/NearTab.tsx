import { useState } from 'react';
import { Target, X } from 'lucide-react';
import { TicketRow } from '@/components/TicketCard';
import { Empty, Skeleton } from '@/components/kit';
import { Head, Switcher, acc } from '@/components/nova/ui';
import { loadTicketsNear, nearMissed } from '@/lib/data';
import { useAsync } from '@/lib/fetcher';
import { useSettledTickets } from '@/lib/hooks';
import { plainPick } from '@/lib/markets';
import { SECTIONS, sectionTitle, type SectionId } from '@/lib/sections';
import { useStore } from '@/lib/store';
import type { Ticket, TicketLeg } from '@/lib/types';
import { cn } from '@/lib/utils';

const PAGE = 15;
const secOf = (t: Ticket): SectionId | undefined => (t.test && t.kind !== 'acca_sa' ? 'test' : SECTIONS.find((s) => s.match(t))?.id);
const pickTxt = (l: TicketLeg) => plainPick(l.market, l.line, l.selection, l.label);
const missed = (l: TicketLeg) => l.result === 'lost' || l.result === 'half_lost';
const goals = (n: number) => (n === 1 ? 'un gol' : `${n} goluri`);

/** Cât a lipsit selecției, doar când se vede sigur din scorul final. */
function gap(l: TicketLeg): string | null {
  const m = /^(\d+)-(\d+)$/.exec(l.score ?? '');
  if (!m) return null;
  const h = Number(m[1]), a = Number(m[2]), total = h + a;
  const sel = l.selection ?? '';
  const asian = /^SB:Total goluri asiatice\|(Sub|Peste) ([\d.]+)$/.exec(sel);
  const line = l.market === 'over_under' ? Number(l.line) : asian ? Number(asian[2]) : NaN;
  if (Number.isFinite(line)) {
    const under = asian ? asian[1] === 'Sub' : sel === 'UNDER';
    const d = under ? total - Math.floor(line) : Math.ceil(line) - total;
    return d > 0 ? `${goals(d)} ${under ? 'în plus' : 'în minus'}` : null;
  }
  if (l.market === '1x2' && sel !== 'DRAW') return h === a ? 'a lipsit un gol' : null;
  if (l.market === 'btts') return sel === 'NO' ? 'au marcat ambele' : total === 0 ? 'fără goluri' : `n-a marcat ${h === 0 ? l.home : l.away}`;
  if (l.market === 'bb' && /^Peste 0\.5 goluri; Peste [\d.]+ cornere(\||$)/.test(sel)) return total === 0 ? 'fără gol' : 'prea puține cornere';
  return null;
}

/** Fila „La limită”: biletele pierdute din cauza unui singur meci sau a două, cu meciul care le-a stricat. */
export function NearTab() {
  const api = useAsync(loadTicketsNear, []);
  const own = useSettledTickets(useStore((s) => s.myTickets)).tickets;
  const [k, setK] = useState<'0' | '1' | '2'>('0');
  const [prod, setProd] = useState<SectionId | 'all'>('all');
  const [sort, setSort] = useState<'new' | 'odds'>('new');
  const [n, setN] = useState(PAGE);
  // „L-am jucat altfel” ia locul biletului aplicației din care vine
  const replaced = new Set(own.map((t) => (t.played_as !== String(t.id) ? t.played_as : undefined)).filter(Boolean));

  const byId = new Map<string, Ticket>();
  for (const t of [...own.filter((x) => nearMissed(x) > 0), ...(api.data ?? [])]) if (secOf(t) && !replaced.has(String(t.id))) byId.set(String(t.id), t);
  const all = [...byId.values()];
  const inProd = all.filter((t) => prod === 'all' || secOf(t) === prod);
  const shown = inProd.filter((t) => k === '0' || String(nearMissed(t)) === k)
    .sort((a, b) => (sort === 'odds' ? (b.total_odds ?? 0) - (a.total_odds ?? 0) : 0) || (b.date ?? '').localeCompare(a.date ?? '') || (b.total_odds ?? 0) - (a.total_odds ?? 0));
  const prods = SECTIONS.filter((s) => all.some((t) => secOf(t) === s.id));

  // ce selecții le-au stricat și de câte ori fuseseră puse pe aceleași bilete
  const tallyBy = new Map<string, { lost: number; n: number }>();
  for (const t of shown) for (const l of t.legs) {
    const x = tallyBy.get(pickTxt(l)) ?? { lost: 0, n: 0 };
    x.n += 1; if (missed(l)) x.lost += 1;
    tallyBy.set(pickTxt(l), x);
  }
  const culprits = [...tallyBy.entries()].filter(([, x]) => x.lost > 0).sort((a, b) => b[1].lost - a[1].lost).slice(0, 3);

  if (api.loading && !api.data) return <div className="space-y-2" aria-busy><Skeleton className="h-12 w-full rounded-full" /><Skeleton className="h-28 w-full rounded-2xl" /><Skeleton className="h-28 w-full rounded-2xl" /></div>;
  if (!all.length) return <div className="card"><Empty title="Niciun bilet pierdut la limită" icon={<Target className="h-8 w-8" />}>Aici apar biletele care au căzut din cauza unui singur meci sau a două.</Empty></div>;

  return (
    <section className="space-y-3" aria-label="Bilete pierdute la limită">
      <Switcher<'0' | '1' | '2'> soft label="Câte meciuri au lipsit" value={k} onChange={(v) => { setK(v); setN(PAGE); }} options={[
        { value: '0', label: 'Toate', n: inProd.length },
        { value: '1', label: 'Un meci', n: inProd.filter((t) => nearMissed(t) === 1).length },
        { value: '2', label: 'Două', n: inProd.filter((t) => nearMissed(t) === 2).length }]} />
      <div className="nv-chips" role="group" aria-label="Rubrica">
        <button type="button" aria-pressed={prod === 'all'} onClick={() => { setProd('all'); setN(PAGE); }}>Toate</button>
        {prods.map((s) => <button key={s.id} type="button" aria-pressed={prod === s.id} style={acc(s.tone)} onClick={() => { setProd(s.id); setN(PAGE); }}><i aria-hidden />{s.name}</button>)}
      </div>
      {!shown.length ? <p className="nv-none">Niciun bilet aici.</p> : <>
        <div className="flex justify-end gap-3 text-[13px]">
          {([['new', 'Cele mai noi'], ['odds', 'Cota cea mai mare']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={sort === v} className={cn('nv-sort', sort === v && 'is-on')} onClick={() => setSort(v)}>{l}</button>)}
        </div>
        <div className="tp-list tk-list">
          {shown.slice(0, n).map((t) => (
            <TicketRow key={String(t.id)} t={t} title={t.created_by === 'user' ? undefined : sectionTitle(t)} near={t.legs.filter(missed).map((l, i) => (
              <span key={i} className="nv-miss"><X aria-hidden /><span>
                <b>{l.home} – {l.away}{l.score ? <span className="num whitespace-nowrap"> {l.score}</span> : null}</b>
                <small>{[pickTxt(l), l.result === 'half_lost' ? 'pierdută pe jumătate' : null, gap(l)].filter(Boolean).join(' · ')}</small>
              </span></span>
            ))} />
          ))}
        </div>
        {shown.length > n && <button type="button" className="btn btn-outline w-full" onClick={() => setN(n + PAGE)}>Mai multe ({shown.length - n})</button>}
        <Head title="Ce le-a stricat" />
        <ul className="nv-list">
          {culprits.map(([name, x]) => <li key={name} className="nv-row"><span className="nv-row-main"><span className="nv-row-name">{name}</span><span className="nv-row-hint">căzută de {x.lost} ori din {x.n} pe biletele de mai sus</span></span></li>)}
        </ul>
      </>}
    </section>
  );
}
