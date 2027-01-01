import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { History, Search, X } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { isLostTicket, isWeek } from '@/lib/board';
import { addDays, todayRo } from '@/lib/format';
import { TicketRow, tierLabel } from '@/components/TicketCard';
import { Empty, Skeleton } from '@/components/kit';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';
import { cashed, isWon, paid, sectionTitle, wonOdds, handMade, placedApp } from '@/lib/sections';
import { Switcher, acc } from '@/components/nova/ui';

/** Fila „Istoric” din pagina Bilete. Primește toate biletele încheiate deja filtrate
 *  de reset; filtrele (produs, rezultat, perioadă) și gruparea pe zile sunt treaba componentei. */
export interface HistoryTabProps {
  done: Ticket[];          // biletele încheiate (Robot, Cornere, Test, Ale mele), cele mai noi primele
  tests?: Ticket[];        // biletele Test terminate, aduse doar când ceri rubrica Test
  busy: boolean;
  mine: Ticket[];          // ale mele, terminate, din orice rubrică, cu rezultatul la mine
  focusId?: string;        // ?bilet=<id> — biletul de evidențiat și derulat
}

type Prod = 'all' | 'robot' | 'cornere' | 'sa' | 'zile' | 'test' | 'claude' | 'muse' | 'plasate' | 'mele';
type Res = 'all' | 'won' | 'lost';

const MUSE_TARGET: Record<string, string> = { m5: 'sub 5', m10: '~10', m50: '~50', m100: '~100', m500: '~500', week: '7 zile', e10: '~10', e100: '~100', e500: '~500', e1000: '~1.000', c10: '~10', c100: '~100', c500: '~500', c1000: '~1.000' };
const PROD_LABEL: Record<Prod, string> = { all: 'Toate', robot: 'Robot', cornere: 'Cornere', sa: 'SuperAvantaj', zile: 'Pe zile', test: 'Test', claude: 'Claude', muse: 'Muse', plasate: 'Plasate', mele: 'Ale mele' };
const DAYS_STEP = 3;

const isMuse = (t: Ticket) => t.kind === 'muse';
const isClaude = (t: Ticket) => t.kind === 'claude';
const isCorner = (t: Ticket) => t.kind === 'acca_corners';
const dayOf = (t: Ticket) => t.date ?? t.created_at?.slice(0, 10) ?? '';
const finished = (t: Ticket) => cashed(t) != null || t.status === 'won' || t.status === 'lost' || t.status === 'void' || t.status === 'partial' || isLostTicket(t);
const isVoid = (t: Ticket) => cashed(t) == null && t.status === 'void';
const isLost = (t: Ticket) => !isWon(t) && !isVoid(t);

const inProd = (t: Ticket, p: Prod) => {
  switch (p) {
    case 'all': return true;
    case 'robot': return t.kind === 'acca_super' && !t.test;
    case 'cornere': return isCorner(t) && !t.test;
    case 'sa': return t.kind === 'acca_sa';
    case 'zile': return t.kind === 'acca_week';
    case 'test': return !!t.test && t.kind !== 'acca_sa';
    case 'muse': return isMuse(t);
    case 'claude': return isClaude(t);
    case 'plasate': return placedApp(t);
    case 'mele': return handMade(t);
  }
};
const inRes = (t: Ticket, r: Res) => r === 'all' || (r === 'won' ? isWon(t) : isLost(t));

/** Profit pe bilet la miză 1 leu: câștigat = cota − 1, pierdut = −1, anulat = 0. */
const profit = (t: Ticket) => (isWon(t) || t.status === 'partial' || cashed(t) != null ? paid(t) - 1 : isVoid(t) ? 0 : -1);

const rowTitle = (t: Ticket) => {
  if (isWeek(t) || t.kind === 'acca_sa' || t.kind === 'acca_r2') return sectionTitle(t);
  if (isMuse(t) || isClaude(t)) return `${isClaude(t) ? 'Claude' : 'Muse'} · cotă ${MUSE_TARGET[t.variant ?? ''] ?? tierLabel(t)}`;
  if (t.kind === 'acca_super') return `${t.test ? 'Test · ' : ''}Cotă ${tierLabel(t)}`;
  if (isCorner(t) && t.test) return `Test · Cornere ${tierLabel(t)}`;
  return undefined;
};

const lei1 = (n: number) => {
  const a = Math.abs(n);
  const d = a >= 100 ? 0 : 1; // „−231 lei” încape în rezumat; sub 100 păstrăm o zecimală
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${a.toLocaleString('ro-RO', { minimumFractionDigits: d, maximumFractionDigits: d })} lei`;
};
const oddsTxt = (n: number) => (n >= 100 ? String(Math.round(n)) : n.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

const dayFmt = new Intl.DateTimeFormat('ro-RO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short' });
function dayHead(day: string): string {
  if (!day) return 'Fără dată';
  const s = dayFmt.format(new Date(`${day}T12:00:00Z`));
  const nice = s.charAt(0).toUpperCase() + s.slice(1);
  const t = todayRo();
  if (day === t) return `Azi · ${nice}`;
  if (day === addDays(t, -1)) return `Ieri · ${nice}`;
  return nice;
}

const teamText = (t: Ticket) => t.legs.map((l) => `${l.home ?? ''} ${l.away ?? ''}`).join(' ').toLowerCase();

/** Fila Istoric: toate biletele încheiate, cu filtre pe produs și rezultat, grupate pe zile. */
export function HistoryTab({ done: doneAll, mine: own, tests, busy, focusId }: HistoryTabProps) {
  // Biletele Muse și Claude nu vin în `done`: le aduce fila singură din fișierele lor.
  const muse = useAsync(() => getJSON<{ history?: Ticket[] }>('api/muse.json').catch(() => null), []);
  const [params, setParams] = useSearchParams();
  const asked = (params.get('produs') ?? 'all') as Prod;
  const mineOnly = asked === 'mele' || asked === 'plasate';
  const done = mineOnly ? own.filter((t) => inProd(t, asked)) : asked === 'test' && tests ? [...doneAll.filter((t) => !t.test), ...tests] : doneAll;
  const seen = new Set(done.map((t) => String(t.id)));
  const claude = useAsync(() => getJSON<{ history?: Ticket[] }>('api/claude.json').catch(() => null), []);
  const museDone = mineOnly ? [] : [...(muse.data?.history ?? []), ...(claude.data?.history ?? [])].filter((t) => finished(t) && !seen.has(String(t.id)));
  const all = [...done, ...museDone].sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));

  // TicketRow se evidențiază singur când ?bilet= e în adresă; altfel îl încadrăm noi.
  const ringFocus = !!focusId && params.get('bilet') !== focusId;
  const focusT = focusId ? all.find((t) => String(t.id) === focusId) : undefined;
  // filtrele stau în adresă: din Statistici ajungi direct la rubrica și rezultatul dorit
  const prod: Prod = asked in PROD_LABEL ? asked : 'all';
  const res: Res = params.get('rezultat') === 'castigate' ? 'won' : params.get('rezultat') === 'pierdute' ? 'lost' : 'all';
  const put = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); n.delete('bilet'); return n; }, { replace: true });
  const setProd = (p: Prod) => put('produs', p === 'all' ? null : p);
  const setRes = (r: Res) => put('rezultat', r === 'won' ? 'castigate' : r === 'lost' ? 'pierdute' : null);
  const [q, setQ] = useState('');
  const [days, setDays] = useState(DAYS_STEP);

  // Un bilet cerut prin link trebuie să fie vizibil: la sosirea lui, dacă filtrele îl ascund, revin la „Toate”.
  const [seenFocus, setSeenFocus] = useState<string | undefined>(undefined);
  if (focusT && seenFocus !== focusId) {
    setSeenFocus(focusId);
    if (q) setQ('');
  }

  const prodCounts = {} as Record<Prod, number>;
  (Object.keys(PROD_LABEL) as Prod[]).forEach((p) => { prodCounts[p] = p === 'mele' || p === 'plasate' ? own.filter((t) => inProd(t, p)).length : all.filter((t) => inProd(t, p)).length; });
  const prods = (Object.keys(PROD_LABEL) as Prod[]).filter((p) => p === 'all' || mineOnly || prodCounts[p] > 0 || p === prod);

  const needle = q.trim().toLowerCase();
  const byProd = all.filter((t) => inProd(t, prod) && (!needle || teamText(t).includes(needle)));
  const shown = focusT && (!inProd(focusT, prod) || !inRes(focusT, res)) ? all : byProd.filter((t) => inRes(t, res));

  // Rezumatul selecției curente
  const won = shown.filter(isWon).length;
  const settled = shown.filter((t) => !isVoid(t)).length;
  const pnl = shown.reduce((s, t) => s + profit(t), 0);
  const best = shown.filter(isWon).reduce<Ticket | null>((b, t) => (!b || wonOdds(t) > wonOdds(b) ? t : b), null);

  // Grupare pe zile, cele mai noi primele
  const byDay = new Map<string, Ticket[]>();
  for (const t of shown) { const d = dayOf(t); const arr = byDay.get(d); if (arr) arr.push(t); else byDay.set(d, [t]); }
  const groups = [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  const focusDayIdx = focusT ? groups.findIndex(([d]) => d === dayOf(focusT)) : -1;
  const dayLimit = Math.max(days, focusDayIdx + 1);
  const visible = groups.slice(0, dayLimit);
  const hiddenDays = groups.length - visible.length;

  useEffect(() => {
    if (!focusId || busy) return;
    const id = window.setTimeout(() => document.getElementById(`bilet-${focusId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    return () => window.clearTimeout(id);
  }, [focusId, busy, dayLimit, prod, res]);

  const resetLimit = () => setDays(DAYS_STEP);
  const resCount = (r: Res) => byProd.filter((t) => inRes(t, r)).length;

  if (busy && !all.length) return (
    <div className="space-y-2" aria-busy>
      <Skeleton className="h-10 w-full rounded-full" />
      <Skeleton className="h-16 w-full rounded-2xl" />
      <Skeleton className="h-24 w-full rounded-2xl" />
    </div>
  );

  if (!all.length) return (
    <div className="card">
      <Empty title="Încă niciun bilet încheiat" icon={<History className="h-8 w-8" />}>
        Aici apar biletele după ce se termină ultimul meci: câștigate, pierdute sau anulate. Revino mâine.
      </Empty>
    </div>
  );

  return (
    <section className="space-y-3" aria-label="Istoric bilete">
      <Switcher<Res> soft label="Rezultat" value={res} onChange={(r) => { setRes(r); resetLimit(); }} options={[
        { value: 'all', label: 'Toate', n: resCount('all') }, { value: 'won', label: 'Câștigate', n: resCount('won') }, { value: 'lost', label: 'Pierdute', n: resCount('lost') }]} />
      <div className="nv-chips" role="group" aria-label="Rubrica">
        {prods.map((p) => (
          <button key={p} type="button" aria-pressed={prod === p} style={p === 'all' ? undefined : acc(`sec-${p}`)} onClick={() => { setProd(p); resetLimit(); }}>{p !== 'all' && <i aria-hidden />}{PROD_LABEL[p]}</button>
        ))}
      </div>
      <label className="nv-search">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <input value={q} onChange={(e) => { setQ(e.target.value); resetLimit(); }} placeholder="Caută o echipă" aria-label="Caută după echipă" />
        {q && <button type="button" onClick={() => setQ('')} aria-label="Șterge căutarea"><X className="h-4 w-4" /></button>}
      </label>
      {shown.length > 0 && (
        <p className="nv-sum">
          <b className="num">{shown.length}</b> {shown.length === 1 ? 'bilet' : 'bilete'}{settled && res !== 'won' ? <> · <b className="num">{won}</b> {won === 1 ? 'câștigat' : 'câștigate'}</> : null} · la 1 leu pe bilet <b className={cn('num', pnl > 0 ? 'text-win' : pnl < 0 ? 'text-loss' : '')}>{lei1(pnl)}</b>
          {best && <> · cel mai mare <b className="num">{oddsTxt(wonOdds(best))}</b></>}
        </p>
      )}

      {!shown.length ? (
        <div className="card">
          <Empty title="Niciun bilet pentru filtrele alese" icon={<Search className="h-8 w-8" />}>
            {needle ? <>Nu găsesc „{q.trim()}” în biletele încheiate. </> : null}
            <button type="button" className="font-semibold text-primary underline-offset-2 hover:underline" onClick={() => { setParams({ fila: 'istoric' }, { replace: true }); setQ(''); resetLimit(); }}>Arată toate biletele</button>
          </Empty>
        </div>
      ) : (
        <div className="space-y-4 [&_[id^=bilet-]]:scroll-mt-[8.5rem]">
          {visible.map(([day, list]) => {
            const w = list.filter(isWon).length;
            const n = list.filter((t) => !isVoid(t)).length;
            const p = list.reduce((s, t) => s + profit(t), 0);
            return (
              <div key={day || 'x'} role="group" aria-label={dayHead(day)}>
                <div className="mb-2 flex items-baseline justify-between gap-2 pt-1">
                  <h3 className="truncate text-[15px] font-bold">{dayHead(day)}</h3>
                  <span className="num shrink-0 text-[12px] text-muted-foreground">
                    {w}/{n} · <b className={cn(p > 0 ? 'text-win' : p < 0 ? 'text-loss' : '')}>{lei1(p)}</b>
                  </span>
                </div>
                <div className="space-y-2">
                  {list.map((t) => (
                    <div key={String(t.id)} className={cn('rounded-2xl', ringFocus && String(t.id) === focusId && 'bilet-focus')}>
                      <TicketRow t={t} title={rowTitle(t)} />
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {hiddenDays > 0 && (
            <button type="button" className="btn btn-outline w-full" onClick={() => setDays(dayLimit + DAYS_STEP)}>
              Arată mai multe zile <span className="num opacity-70">({hiddenDays} rămase)</span>
            </button>
          )}
          {hiddenDays === 0 && groups.length > DAYS_STEP && (
            <p className="py-1 text-center text-[11px] text-muted-foreground">Ai ajuns la începutul istoricului.</p>
          )}
        </div>
      )}
    </section>
  );
}
