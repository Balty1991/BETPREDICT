import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Ticket as TicketIcon, Rocket, History, Target, Flag, Dices, BarChart3, ChevronDown, ChevronRight, Bot, Plus, FlaskConical } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { loadTicketsHistory, loadTicketsHistoryLite } from '@/lib/data';
import { useSettledTickets, useTodayBoard } from '@/lib/hooks';
import { actions, useStore } from '@/lib/store';
import { isLostTicket, pickBoard } from '@/lib/board';
import { todayRo } from '@/lib/format';
import { HeroTicket, TicketRow, tierLabel } from '@/components/TicketCard';
import { BudgetBar } from '@/components/BudgetBar';
import { Empty, Segmented, Skeleton } from '@/components/kit';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

// nou început (19.11.2026): biletele Robotului de dinainte nu mai apar; cele jucate de mine rămân
const TICKETS_RESET = '2026-11-19T06:45:00Z';
const afterReset = (t: Ticket) => (t.created_at ?? '') >= TICKETS_RESET;

const firstKick = (t: Ticket) => Math.min(...t.legs.map((l) => (l.kickoff_utc ? Date.parse(l.kickoff_utc) : Infinity)));
const finished = (t: Ticket) => t.status === 'won' || t.status === 'lost' || t.status === 'void' || isLostTicket(t);
const isShort = (t: Ticket) => t.kind === 'acca_super' && t.variant === 's10';
const isMid = (t: Ticket) => t.kind === 'acca_super' && t.variant === 's50';
const isLong = (t: Ticket) => t.kind === 'acca_super' && t.variant !== 's10' && t.variant !== 's50';
const mine = (t: Ticket) => t.created_by === 'user' || !!t.followed;
const dayOf = (t: Ticket) => t.date ?? t.created_at?.slice(0, 10) ?? '';
const rowTitle = (t: Ticket) => (t.kind === 'acca_super' ? `Cotă ${tierLabel(t)}` : undefined);


type Tab = 'robot' | 'cornere' | 'mele' | 'istoric';
const isCorner = (t: Ticket) => t.kind === 'acca_corners';
const cornerDay = (t: Ticket) => isCorner(t) && (t.variant === '10' || t.variant === '50');
const byOdds = (a: Ticket, b: Ticket) => (a.total_odds ?? 0) - (b.total_odds ?? 0);
const byKick = (a: Ticket, b: Ticket) => firstKick(a) - firstKick(b);

type Tone = 'primary' | 'glow-1' | 'glow-2' | 'glow-3' | 'warn' | 'win' | 'info';
type Last = { variant: string; status: string; odds: number; day: string };

/** Rezultatele recente ca bile ✓ / ×, cele mai noi la dreapta. */
function Dots({ last, max = 8 }: { last: Last[]; max?: number }) {
  if (!last.length) return null;
  return (
    <div className="flex items-center gap-[3px]" aria-label="Ultimele rezultate">
      {last.slice(-max).map((x, i) => (
        <span key={i} title={`${x.day} · cotă ${x.odds}`}
          className={cn('flex h-[18px] w-[18px] items-center justify-center rounded-full text-[9px] font-black text-white shadow-sm', x.status === 'won' ? 'bg-[hsl(var(--win))]' : 'bg-[hsl(var(--loss)/0.85)]')}>
          {x.status === 'won' ? '✓' : '×'}
        </span>
      ))}
    </div>
  );
}

/** Statistica rubricii: câștigate din terminate (cu bara față de cât era de așteptat), ROI, ultimele rezultate. */
type Proxy = { hit: number | null; legs: number; per: number; what: string };

function StatStrip({ a, last, proxy }: { a?: Agg | null; last: Last[]; proxy?: Proxy }) {
  if (!a) return null;
  if (!a.n && proxy?.hit != null && proxy.legs > 0) {
    const t = Math.pow(proxy.hit, proxy.per);
    return (
      <div className="relative mt-3 rounded-2xl bg-background/40 p-2.5 shadow-[inset_0_0_0_1px_hsl(var(--glass-border))]">
        <div className="grid grid-cols-3 gap-2">
          <div>
            <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Selecții intrate</div>
            <div className="num text-[19px] font-black leading-tight">{Math.round(proxy.hit * 100)}%</div>
          </div>
          <div>
            <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Bilet de {proxy.per}</div>
            <div className="num text-[19px] font-black leading-tight">{(t * 100).toFixed(t < 0.1 ? 1 : 0)}%</div>
          </div>
          <div>
            <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">În joc</div>
            <div className="num text-[19px] font-black leading-tight text-[hsl(var(--acc))]">{a.pending}</div>
          </div>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full rounded-full bg-[hsl(var(--acc))] transition-all duration-700" style={{ width: `${proxy.hit * 100}%` }} /></div>
        <p className="mt-2 text-[10px] leading-snug text-muted-foreground">Rubrică nouă, fără bilete terminate încă. Până la primul rezultat: {proxy.what} intrate din {proxy.legs.toLocaleString('ro-RO')}; la procentul ăsta un bilet de {proxy.per} selecții ar ieși cam 1 din {Math.max(1, Math.round(1 / Math.max(t, 1e-6)))}.</p>
      </div>
    );
  }
  if (!a.n) {
    return <p className="relative mt-3 rounded-2xl bg-background/40 px-3 py-2 text-[11px] text-muted-foreground">Niciun bilet terminat încă{a.pending ? ` · ${a.pending} în joc` : ''}. Statistica pornește la primul rezultat.</p>;
  }
  const scale = Math.max(a.won, a.expected, 1);
  return (
    <div className="relative mt-3 rounded-2xl bg-background/40 p-2.5 shadow-[inset_0_0_0_1px_hsl(var(--glass-border))]">
      <div className="grid grid-cols-3 gap-2">
        <div>
          <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Câștigate</div>
          <div className="num text-[19px] font-black leading-tight"><span className={a.won ? 'text-win' : ''}>{a.won}</span><span className="text-[12px] font-bold text-muted-foreground">/{a.n}</span></div>
        </div>
        <div>
          <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Așteptat</div>
          <div className="num text-[19px] font-black leading-tight">{a.expected.toFixed(1)}</div>
        </div>
        <div>
          <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">ROI</div>
          <div className={cn('num text-[19px] font-black leading-tight', a.roi == null ? '' : a.roi >= 0 ? 'text-win' : 'text-loss')}>{pct(a.roi)}</div>
        </div>
      </div>
      <div className="mt-2 space-y-1" aria-hidden>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-[hsl(var(--win))] transition-all duration-700" style={{ width: `${(a.won / scale) * 100}%` }} /></div>
        <div className="h-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-[hsl(var(--acc)/0.7)] transition-all duration-700" style={{ width: `${(a.expected / scale) * 100}%` }} /></div>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
        <span>{a.won >= a.expected ? 'peste așteptări' : 'sub așteptări'}{a.best ? ` · record ${Math.round(a.best).toLocaleString('ro-RO')}` : ''}</span>
        <Dots last={last} />
      </div>
    </div>
  );
}

/** O rubrică: antet colorat (iconiță, titlu, câte sunt în joc, ce e) cu statistica ei, apoi biletele. */
function Group({ icon, title, count, sub, tone = 'primary', agg, last = [], proxy, children }: { icon: ReactNode; title: string; count?: number; sub?: ReactNode; tone?: Tone; agg?: Agg | null; last?: Last[]; proxy?: Proxy; children: ReactNode }) {
  return (
    <section className="fade-up space-y-3" aria-label={title} style={{ '--acc': `var(--${tone})` } as CSSProperties}>
      <div className="sec-head">
        <div className="relative flex items-center gap-3">
          <span className="sec-icon">{icon}</span>
          <div className="min-w-0 flex-1 leading-tight">
            <h2 className="font-display flex items-center gap-2 text-[17px] font-black">{title}
              {count != null && <span className="whitespace-nowrap rounded-full bg-[hsl(var(--acc)/0.18)] px-2 py-px text-[11px] font-bold text-[hsl(var(--acc))]"><b className="num">{count}</b> în joc</span>}</h2>
            {sub && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{sub}</p>}
          </div>
        </div>
        <StatStrip a={agg} last={last} proxy={proxy} />
      </div>
      {children}
    </section>
  );
}

/** Scara biletelor mari: pe fiecare țintă, câte sunt în joc din câte ține Robotul. */
function Ladder({ tickets, slots, label }: { tickets: Ticket[]; slots: [string, number][]; label: (v: string) => string }) {
  return (
    <div className="grid grid-cols-4 gap-1.5" aria-label="Bilete mari în joc pe țintă">
      {slots.map(([v, n]) => {
        const have = Math.min(n, tickets.filter((t) => String(t.variant) === v).length);
        return (
          <div key={v} className={cn('relative overflow-hidden rounded-2xl px-2 pb-2 pt-1.5 text-center', have ? 'ladder-on' : 'ladder-off')}>
            <div className="num text-[14px] font-black leading-tight">{label(v)}</div>
            <div className="mt-1 flex justify-center gap-1">
              {Array.from({ length: n }, (_, k) => <span key={k} className={cn('h-1.5 w-4 rounded-full', k < have ? 'bg-[hsl(var(--acc))]' : 'bg-muted')} />)}
            </div>
            <div className="num mt-1 text-[10px] font-bold text-muted-foreground">{have}/{n} în joc</div>
          </div>
        );
      })}
    </div>
  );
}

/** Inelul din antet: cât la sută din selecțiile biletelor au intrat. */
function Ring({ value, label }: { value: number | null; label: string }) {
  const r = 40, c = 2 * Math.PI * r, v = value ?? 0;
  return (
    <div className="relative h-[108px] w-[108px] shrink-0">
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
        <defs><linearGradient id="tk-ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="hsl(var(--glow-2))" /><stop offset="100%" stopColor="hsl(var(--glow-3))" /></linearGradient></defs>
        <circle cx="50" cy="50" r={r} fill="none" stroke="hsl(var(--muted))" strokeWidth="9" />
        <circle cx="50" cy="50" r={r} fill="none" stroke="url(#tk-ring)" strokeWidth="9" strokeLinecap="round" className="ring-anim"
          strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="num text-[24px] font-black leading-none">{value == null ? '–' : `${value}%`}</span>
        <span className="mt-0.5 whitespace-pre-line text-center text-[9px] font-bold uppercase leading-tight tracking-wider text-muted-foreground">{label}</span>
      </div>
    </div>
  );
}

const sumAgg = (xs: Agg[]): Agg | null => {
  if (!xs.length) return null;
  const n = xs.reduce((s, x) => s + x.n, 0);
  return {
    n, won: xs.reduce((s, x) => s + x.won, 0), lost: xs.reduce((s, x) => s + x.lost, 0), pending: xs.reduce((s, x) => s + x.pending, 0),
    expected: xs.reduce((s, x) => s + x.expected, 0), roi: n ? xs.reduce((s, x) => s + (x.roi ?? 0) * x.n, 0) / n : null,
    best: xs.reduce<number | null>((b, x) => (x.best != null && (b == null || x.best > b) ? x.best : b), null),
  };
};

function Rows({ list, busy, empty, title }: { list: Ticket[]; busy: boolean; empty: string; title?: (t: Ticket) => string | undefined }) {
  if (busy) return <Skeleton className="h-28 w-full rounded-2xl" />;
  if (!list.length) return <p className="card px-4 py-3 text-[12px] leading-snug text-muted-foreground">{empty}</p>;
  return <div className="stagger space-y-2">{list.map((t) => <TicketRow key={t.id} t={t} title={title?.(t)} />)}</div>;
}

function Heroes({ list, busy, label, empty }: { list: Ticket[]; busy: boolean; label: string; empty: ReactNode }) {
  if (busy) return <Skeleton className="h-96 w-full rounded-3xl" />;
  if (!list.length) return <>{empty}</>;
  return <div className="stagger space-y-4">{list.map((t, i) => <HeroTicket key={t.id} t={t} eyebrow={`${label} · ${i + 1} din ${list.length}`} />)}</div>;
}

/** Bilete, pe file: Robot (azi ~10, ~50, bilete mari), Cornere (la fel), ale mele și istoricul. Statisticile stau strânse jos. */
export default function TicketsPage() {
  const today = todayRo();
  const { full, map, loading } = useTodayBoard(today);
  // Istoricul ușor vine primul (paginile nu mai plătesc parsarea celor ~6 MB); cel complet,
  // cu selecțiile biletelor încheiate, se încarcă doar când e nevoie de el (fila Istoric sau un bilet anume).
  const [earlyParams] = useSearchParams();
  const showTestEarly = useStore((s) => !!s.settings.showTest);
  // Cu Test pornit se încarcă istoricul complet, ca rezultatele recente să se poată deschide cu selecții, ca la restul biletelor.
  const needFull = earlyParams.get('fila') === 'istoric' || !!earlyParams.get('bilet') || showTestEarly;
  const historyLite = useAsync(loadTicketsHistoryLite, []);
  const historyFull = useAsync(() => (needFull ? loadTicketsHistory() : Promise.resolve(null)), [needFull]);
  const history = { data: historyFull.data ?? historyLite.data, loading: historyLite.loading && !historyFull.data };
  const track = useAsync(() => getJSON<TrackDoc>('api/stats/super_tickets.json').catch(() => null), []);
  const ctrack = useAsync(() => getJSON<CornerDoc>('api/stats/corner_tickets.json').catch(() => null), []);
  const rules = useAsync(() => getJSON<RuleDoc>('api/stats/rule_check.json').catch(() => null), []);
  const [params, setParams] = useSearchParams();
  const [limit, setLimit] = useState(10);
  const [res, setRes] = useState<'all' | 'won' | 'lost'>('all');
  const [prod, setProd] = useState<'all' | 'robot' | 'cornere' | 'mele'>('all');
  const todayAll = full.map((t) => map.get(t.id) ?? t);
  const robotPast = pickBoard((history.data ?? []).filter((t) => (t.date ?? '') < today));
  // biletele jucate de mine („Îl joc”, generator): dacă biletul e și în lista Robotului se păstrează o singură dată
  const myTickets = useStore((s) => s.myTickets);
  const mineSettled = useSettledTickets(myTickets).tickets;
  const robotIds = new Set([...todayAll, ...robotPast].map((t) => String(t.id)));
  const own = mineSettled.filter((t) => !robotIds.has(String(t.id)));
  const all = [...todayAll, ...robotPast, ...own]
    .filter((t) => (t.kind === 'acca_corners' || t.kind === 'acca_super' || mine(t)) && afterReset(t));
  const showExtra = useStore((s) => !!s.settings.showExtra);
  const showTest = useStore((s) => !!s.settings.showTest);
  const todayShort = all.filter((t) => isShort(t) && dayOf(t) === today)
    .sort((a, b) => Number(finished(a)) - Number(finished(b)) || (b.p_ticket ?? 0) - (a.p_ticket ?? 0));
  const todayC10 = all.filter((t) => isCorner(t) && t.variant === '10' && !t.extra && !t.test && dayOf(t) === today)
    .sort((a, b) => Number(finished(a)) - Number(finished(b)) || (b.p_ticket ?? 0) - (a.p_ticket ?? 0));
  const shownTop = new Set([...todayShort, ...todayC10].map((t) => String(t.id)));
  const active = all.filter((t) => !finished(t) && !shownTop.has(String(t.id)));
  const mids = active.filter(isMid).sort(byKick);
  const longs = active.filter((t) => isLong(t) && !t.extra && !t.test).sort(byOdds);
  const shortOther = active.filter(isShort).sort(byKick);
  const extras = active.filter((t) => t.extra && (isLong(t) || isCorner(t))).sort((a, b) => Number(isCorner(a)) - Number(isCorner(b)) || byOdds(a, b));
  const testTix = active.filter((t) => t.test && (isLong(t) || isCorner(t))).sort((a, b) => Number(isCorner(a)) - Number(isCorner(b)) || byOdds(a, b));
  const myActive = active.filter((t) => t.kind !== 'acca_super' && !isCorner(t) && mine(t)).sort(byKick);
  const cActive = active.filter((t) => isCorner(t) && !t.extra && !t.test);
  const c10Other = cActive.filter((t) => t.variant === '10').sort(byKick);
  const c50 = cActive.filter((t) => t.variant === '50').sort(byKick);
  const cBig = cActive.filter((t) => !cornerDay(t)).sort(byOdds);
  const done = all.filter((t) => finished(t) && !shownTop.has(String(t.id)) && (!t.extra || showExtra) && (!t.test || showTest))
    .sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));
  // Rezultatele Test vin direct din istoric: lista „done" trece prin tabloul zilei (pickBoard),
  // care nu păstrează biletele Test decontate din zilele trecute.
  const testDone = (history.data ?? []).filter((t) => t.test && finished(t))
    .sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));
  const isWon = (t: Ticket) => t.status === 'won';
  const prodOk = (t: Ticket) => prod === 'all' || (prod === 'robot' ? t.kind === 'acca_super' : prod === 'cornere' ? isCorner(t) : mine(t));
  const doneP = done.filter(prodOk);
  const doneShown = doneP.filter((t) => res === 'all' || (res === 'won' ? isWon(t) : !isWon(t) && t.status !== 'void'));
  const busy = loading || history.loading;
  const focus = params.get('bilet') ?? '';
  const focusT = focus ? all.find((t) => String(t.id) === focus) : undefined;
  const tabParam = params.get('fila') as Tab | null;
  const tab: Tab = tabParam ?? (focusT ? (finished(focusT) && !shownTop.has(focus) ? 'istoric' : isCorner(focusT) ? 'cornere' : mine(focusT) && focusT.kind !== 'acca_super' ? 'mele' : 'robot') : 'robot');
  const setTab = (t: Tab) => { const p = new URLSearchParams(params); p.set('fila', t); p.delete('bilet'); setParams(p, { replace: true }); };
  const focusIdx = focus && tab === 'istoric' ? doneShown.findIndex((t) => String(t.id) === focus) : -1;
  const shownLimit = Math.max(limit, focusIdx + 5);
  useEffect(() => {
    if (!focus || busy) return;
    document.getElementById(`bilet-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focus, busy, shownLimit]);
  const ts = track.data?.today_short;
  const robotLive = todayShort.filter((t) => !finished(t)).length + mids.length + longs.length + shortOther.length;
  const cornerLive = todayC10.filter((t) => !finished(t)).length + cActive.length;
  const wonAll = done.filter(isWon).length;
  const tl = track.data?.last ?? [];
  const cl = ctrack.data?.last ?? [];
  const ctier = (v: string) => ctrack.data?.tiers.find((x) => x.variant === v) ?? null;
  const cBigAgg = sumAgg((ctrack.data?.tiers ?? []).filter((x) => x.variant !== '10' && x.variant !== '50'));
  const recent = [...tl, ...cl].sort((a, b) => a.day.localeCompare(b.day));
  const cProxy = (per: number): Proxy => ({ hit: ctrack.data?.leg_hit ?? null, legs: ctrack.data?.legs ?? 0, per, what: 'selecțiile de cornere de până acum' });
  const rProxy = (per: number): Proxy => ({ hit: track.data?.leg_hit ?? null, legs: track.data?.legs ?? 0, per, what: 'selecțiile Robotului de până acum' });
  const legPct = track.data?.leg_hit == null ? null : Math.round(track.data.leg_hit * 100);
  const robotRoi = track.data?.all?.roi ?? null;
  const tabs: { value: Tab; label: string; icon: ReactNode; n: number }[] = [
    { value: 'robot', label: 'Robot', icon: <Bot className="h-[18px] w-[18px]" />, n: robotLive },
    { value: 'cornere', label: 'Cornere', icon: <Flag className="h-[18px] w-[18px]" />, n: cornerLive },
    ...(myActive.length ? [{ value: 'mele' as Tab, label: 'Ale mele', icon: <TicketIcon className="h-[18px] w-[18px]" />, n: myActive.length }] : []),
    { value: 'istoric', label: 'Istoric', icon: <History className="h-[18px] w-[18px]" />, n: done.length },
  ];
  const bigLabel = (v: string) => `~${Number(v.replace(/^s/, '')).toLocaleString('ro-RO')}`;
  const dateLabel = new Date().toLocaleDateString('ro-RO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Bucharest' });
  return (
    <div className="product-corners space-y-5">
      <section className="tk-hero fade-up" aria-label="Bilete">
        <div className="tk-hero-glow" aria-hidden />
        <div className="relative flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="eyebrow capitalize">{dateLabel}</div>
            <h1 className="font-display text-[34px] font-black leading-none tracking-tight">Bilete</h1>
          </div>
          <span className="tk-live"><span className="tk-live-dot" />{busy ? '…' : robotLive + cornerLive} în joc</span>
        </div>
        <div className="relative mt-4 flex items-center gap-4">
          <Ring value={legPct} label={'selecții\nintrate'} />
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
            {([
              ['Azi ~10', busy ? '…' : todayShort.length + todayC10.length, `${todayShort.length} robot · ${todayC10.length} cornere`, ''],
              ['Câștigate', busy ? '…' : wonAll, `${done.length} terminate`, wonAll > 0 ? 'text-win' : ''],
              ['ROI Robot', pct(robotRoi), 'miză egală', robotRoi == null ? '' : robotRoi >= 0 ? 'text-win' : 'text-loss'],
              ['Așteptat', track.data?.all ? track.data.all.expected.toFixed(1) : '–', 'după șanse', ''],
            ] as const).map(([k, v, sub, tone]) => (
              <div key={k} className="kpi">
                <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">{k}</div>
                <div className={cn('num text-[20px] font-black leading-tight', tone)}>{v}</div>
                <div className="truncate text-[9.5px] text-muted-foreground">{sub}</div>
              </div>
            ))}
          </div>
        </div>
        {recent.length > 0 && (
          <div className="relative mt-3 flex items-center justify-between gap-2 rounded-2xl bg-background/35 px-3 py-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Ultimele bilete</span>
            <Dots last={recent} max={10} />
          </div>
        )}
        <div className="relative mt-3 rounded-2xl bg-background/35 px-3 py-2.5">
          <BudgetBar compact />
        </div>
      </section>
      <nav className="filter-bar sticky top-0 z-20 -mx-4 px-4 py-2" aria-label="File bilete">
        <div className="tk-tabs" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
          {tabs.map((t) => (
            <button key={t.value} type="button" aria-pressed={tab === t.value} onClick={() => setTab(t.value)} className={cn('tk-tab press', tab === t.value && 'tk-tab-on')}>
              {tab === t.value && <span aria-hidden className="seg-thumb tk-tab-thumb" />}
              <span className="relative flex items-center gap-1">{t.icon}<span className="num text-[11px] font-black opacity-80">{t.n}</span></span>
              <span className="relative text-[11px] font-bold">{t.label}</span>
            </button>
          ))}
        </div>
      </nav>

      {tab === 'robot' && (
        <div className="space-y-6">
          <Group icon={<Target className="h-5 w-5" />} tone="glow-1" agg={track.data?.short} last={tl.filter((x) => x.variant === 's10')} title="Azi · cotă ~10" count={busy ? undefined : todayShort.filter((t) => !finished(t)).length} sub="1–4 pe zi · meciuri de azi, 10–24 · iese ~1 din 8">
            <Heroes list={todayShort} busy={busy} label="Cotă ~10"
              empty={<Empty title="Azi fără bilet de ~10" icon={<TicketIcon className="h-8 w-8" />}>
                {ts && ts.made === 0
                  ? `${ts.matches === 0 ? 'Nu e niciun meci de cluburi' : `Doar ${ts.matches} ${ts.matches === 1 ? 'meci' : 'meciuri'} de cluburi`} cu piețe recomandate între 10 și 24. Nu forțăm biletul; mâine e din nou.`
                  : 'Biletele de ~10 (până la 4 pe zi) apar aici după rularea de dimineață a Robotului.'}
              </Empty>} />
          </Group>
          {shortOther.length > 0 && (
            <Group icon={<Target className="h-5 w-5" />} tone="glow-1" title="Cotă ~10 · alte zile" count={shortOther.length} sub="încă în joc">
              <Rows list={shortOther} busy={false} empty="" title={rowTitle} />
            </Group>
          )}
          <Group icon={<Dices className="h-5 w-5" />} tone="glow-2" agg={track.data?.mid} proxy={rProxy(11)} last={tl.filter((x) => x.variant === 's50')} title="Cotă ~50" count={busy ? undefined : mids.length} sub="2–3 pe zi · meciuri din 48 h · SuperBonus · ~1 din 60">
            <Rows list={mids} busy={busy} title={rowTitle} empty="Niciun bilet de ~50 în joc. Robotul face 2–3 pe zi, din meciurile următoarelor 48 de ore, cu selecții diferite între ele." />
          </Group>
          <Group icon={<Rocket className="h-5 w-5" />} tone="glow-3" agg={track.data?.long} last={tl.filter((x) => x.variant !== 's10' && x.variant !== 's50')} title="Bilete mari" count={busy ? undefined : longs.length} sub="din toată oferta · altul imediat când se termină unul">
            <Ladder tickets={longs} slots={[['s100', 2], ['s500', 1], ['s1000', 1], ['s10000', 1]]} label={bigLabel} />
            <Rows list={longs} busy={busy} title={rowTitle} empty="Niciun bilet mare în joc. Robotul ține 2 × 100+, 1 × 500+, 1 × 1.000+ și 1 × 10.000+; unul terminat se înlocuiește la următoarea rulare." />
          </Group>
          {(extras.length > 0 || showExtra) && <ExtraSet on={showExtra} tickets={extras} superAgg={track.data?.extra} cornerAgg={ctrack.data?.extra} />}
          {(testTix.length > 0 || showTest) && <TestSet on={showTest} tickets={testTix} done={testDone} superAgg={track.data?.test} superR43={track.data?.test_r43} cornerAgg={ctrack.data?.test} superNear={track.data?.test_near} cornerNear={ctrack.data?.test_near} />}
          <details className="group space-y-3">
            <summary className="card flex cursor-pointer list-none items-center justify-between px-4 py-3 text-[13px] font-bold">
              <span className="flex items-center gap-2"><BarChart3 className="h-4 w-4 text-primary" />Detalii: selecții, ratări la limită, reguli</span>
              <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3 space-y-3"><TrackStats d={track.data} /><RuleCheck d={rules.data} /></div>
          </details>
        </div>
      )}

      {tab === 'cornere' && (
        <div className="space-y-6">
          <p className="px-0.5 text-[12px] leading-snug text-muted-foreground">Fiecare selecție e „Peste 0.5 goluri + Peste 7.5 cornere” (6.5 doar dacă nu ajung meciurile), de la 1.35, ca să intre la SuperBonus.</p>
          <Group icon={<Flag className="h-5 w-5" />} tone="win" agg={ctier('10')} proxy={cProxy(7)} last={cl.filter((x) => x.variant === '10')} title="Azi · cornere ~10" count={busy ? undefined : todayC10.filter((t) => !finished(t)).length} sub="1–2 pe zi · meciuri de azi">
            <Heroes list={todayC10} busy={busy} label="Cornere ~10"
              empty={<p className="card px-4 py-3 text-[12px] text-muted-foreground">Azi încă fără bilet de cornere ~10. Apare după rularea Robotului, dacă sunt destule meciuri de azi cu combinația în ofertă.</p>} />
          </Group>
          {c10Other.length > 0 && (
            <Group icon={<Flag className="h-5 w-5" />} tone="win" title="Cornere ~10 · alte zile" count={c10Other.length} sub="încă în joc">
              <Rows list={c10Other} busy={false} empty="" />
            </Group>
          )}
          <Group icon={<Dices className="h-5 w-5" />} tone="glow-2" agg={ctier('50')} proxy={cProxy(10)} last={cl.filter((x) => x.variant === '50')} title="Cornere ~50" count={busy ? undefined : c50.length} sub="2–3 pe zi · meciuri din 48 h">
            <Rows list={c50} busy={busy} empty="Niciun bilet de cornere ~50 în joc. Robotul face 2–3 pe zi, din meciurile următoarelor 48 de ore." />
          </Group>
          <Group icon={<Rocket className="h-5 w-5" />} tone="warn" agg={cBigAgg} last={cl.filter((x) => x.variant !== '10' && x.variant !== '50')} title="Cornere mari" count={busy ? undefined : cBig.length} sub="altul imediat când se termină unul">
            <Ladder tickets={cBig} slots={[['100', 2], ['500', 1], ['1000', 1], ['10000', 1]]} label={bigLabel} />
            <Rows list={cBig} busy={busy} empty="Niciun bilet mare de cornere în joc. Robotul ține 2 × 100+, 1 × 500+, 1 × 1.000+ și 1 × 10.000+." />
          </Group>
          <details className="group">
            <summary className="card flex cursor-pointer list-none items-center justify-between px-4 py-3 text-[13px] font-bold">
              <span className="flex items-center gap-2"><BarChart3 className="h-4 w-4 text-primary" />Detalii cornere: selecții, ratări la limită</span>
              <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3"><CornerTrack d={ctrack.data} /></div>
          </details>
        </div>
      )}

      {tab === 'mele' && (
        <Group icon={<TicketIcon className="h-5 w-5" />} tone="info" title="Ale mele" count={myActive.length} sub="biletele tale în joc">
          <Rows list={myActive} busy={busy} empty="Niciun bilet al tău în joc." />
        </Group>
      )}

      {tab === 'istoric' && (
        <Group icon={<History className="h-5 w-5" />} tone="primary" title="Istoric" agg={prod === 'robot' ? track.data?.all : prod === 'cornere' ? ctrack.data?.all : prod === 'all' ? sumAgg([track.data?.all, ctrack.data?.all].filter((x): x is Agg => !!x)) : undefined} last={prod === 'robot' ? tl : prod === 'cornere' ? cl : prod === 'all' ? recent : []} sub="de la noul început, 19 nov.">
          <div className="space-y-2">
            <Segmented size="sm" value={prod} onChange={(v) => { setProd(v); setLimit(10); }}
              options={[{ value: 'all', label: 'Toate' }, { value: 'robot', label: 'Robot' }, { value: 'cornere', label: 'Cornere' }, { value: 'mele', label: 'Ale mele' }]} />
            <div className="flex gap-1.5" role="group" aria-label="Rezultat">
              {([['all', 'Toate', doneP.length], ['won', 'Câștigate', doneP.filter(isWon).length], ['lost', 'Pierdute', doneP.filter((t) => !isWon(t) && t.status !== 'void').length]] as const).map(([k, label, n]) => (
                <button key={k} type="button" aria-pressed={res === k} onClick={() => { setRes(k); setLimit(10); }}
                  className={cn('press shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold', res === k ? (k === 'won' ? 'border-emerald-500 bg-emerald-500/15 text-win' : k === 'lost' ? 'border-red-500 bg-red-500/15 text-loss' : 'border-primary bg-primary/15 text-primary') : 'text-muted-foreground')}>
                  {label} <span className="num opacity-75">{n}</span>
                </button>
              ))}
            </div>
          </div>
          {busy ? <Skeleton className="h-24 w-full rounded-2xl" />
            : doneShown.length ? <div className="space-y-2">{doneShown.slice(0, shownLimit).map((t) => <TicketRow key={t.id} t={t} title={rowTitle(t)} />)}</div>
            : <p className="card px-4 py-3 text-[12px] text-muted-foreground">Nimic aici încă.</p>}
          {doneShown.length > shownLimit && <button type="button" className="btn btn-outline w-full" onClick={() => setLimit(shownLimit + 20)}>Mai multe ({doneShown.length - shownLimit} rămase)</button>}
        </Group>
      )}
    </div>
  );
}

/** Robotul 1000+: câte bilete s-au terminat, câte au ieșit și câte erau de așteptat după șansă (pe hârtie, miză egală). */
type Agg = { n: number; won: number; lost: number; pending: number; expected: number; roi: number | null; best: number | null };
type TrackDoc = { since: string | null; short: Agg; mid?: Agg; long: Agg; all: Agg; extra?: Agg; test?: Agg; test_r43?: Agg; test_near?: Near; leg_hit: number | null; legs: number;
  last: { variant: string; status: string; odds: number; day: string }[]; today_short?: { made: number; matches: number } | null; near?: Near };
type NearT = { id: number; variant: string | null; odds: number | null; day: string; missed: number; legs: number; won?: number; by: string[] };
type Near = { lost: number; one: number; two: number; by_market: { label: string; n: number }[]; tickets?: NearT[] };

const nearTitle = (t: NearT) => {
  const v = String(t.variant ?? '');
  const n = Number(v.replace(/^s/, ''));
  const tier = Number.isFinite(n) && n > 0 ? `~${n.toLocaleString('ro-RO')}` : v;
  return v.startsWith('s') ? `Cotă ${tier}` : `Cornere ${tier}`;
};

/** Biletele pierdute la limită: la o singură selecție / la două, și piața care le-a picat. */
function NearMiss({ n }: { n?: Near }) {
  if (!n || !n.lost) return null;
  return (
    <div className="rounded-xl bg-[hsl(var(--elevated))] px-3 py-2 text-[11px]">
      <div className="flex justify-between"><span className="text-muted-foreground">Pierdute la limită</span>
        <b>{n.one} la o selecție · {n.two} la două <span className="font-normal text-muted-foreground">din {n.lost}</span></b></div>
      {n.by_market.length > 0 && <div className="mt-1 text-muted-foreground">Le-a picat: {n.by_market.map((m) => `${m.label} (${m.n})`).join(', ')}</div>}
      {!!n.tickets?.length && (
        <details className="group mt-2">
          <summary className="flex cursor-pointer list-none items-center justify-between rounded-lg bg-background/50 px-2.5 py-2 font-bold text-primary">
            <span>Vezi biletele ({n.tickets.length})</span><ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
          </summary>
          <ul className="mt-1.5 space-y-1.5">
            {n.tickets.map((t) => (
              <li key={t.id}>
                <Link to={`/bilete?fila=istoric&bilet=${t.id}`} className="press flex items-center gap-2.5 rounded-xl bg-background/50 px-2.5 py-2 shadow-[inset_0_0_0_1px_hsl(var(--glass-border))]">
                  <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-black text-white', t.missed === 1 ? 'bg-[hsl(var(--warn))]' : 'bg-[hsl(var(--loss)/0.85)]')}>−{t.missed}</span>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block text-[12px] font-bold text-foreground">{nearTitle(t)} <span className="num font-semibold text-muted-foreground">· {t.won ?? (t.legs - t.missed)}/{t.legs} intrate</span></span>
                    <span className="block truncate text-[10.5px]">{new Date(t.day).toLocaleDateString('ro-RO', { day: 'numeric', month: 'short' })} · a picat: {t.by.join(', ')}</span>
                  </span>
                  {t.odds != null && <span className="num shrink-0 text-[13px] font-black text-foreground">{t.odds >= 100 ? Math.round(t.odds).toLocaleString('ro-RO') : t.odds.toFixed(2)}</span>}
                  <ChevronRight className="h-4 w-4 shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const pct = (x: number | null) => (x == null ? '–' : `${x >= 0 ? '+' : ''}${Math.round(x * 100)}%`);

/** O familie de bilete: câștigate din jucate, bara „câștigate vs așteptat”, ROI, câte sunt în joc. */
function TrackTile({ title, emoji, a, note }: { title: string; emoji: string; a: Agg; note: string }) {
  const max = Math.max(1, a.n);
  return (
    <div className="relative overflow-hidden rounded-2xl border border-white/5 bg-gradient-to-br from-primary/15 via-[hsl(var(--elevated))] to-[hsl(var(--elevated))] p-3">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{emoji} {title}</span>
        {a.pending > 0 && <span className="rounded-full bg-primary/20 px-2 py-0.5 text-[10px] font-bold text-primary">{a.pending} în joc</span>}
      </div>
      <div className="mt-1 flex items-end gap-1">
        <span className="num text-3xl font-black leading-none text-win">{a.won}</span>
        <span className="num pb-0.5 text-sm font-bold text-muted-foreground">/ {a.n} câștigate</span>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-[hsl(var(--win))]" style={{ width: `${(a.won / max) * 100}%` }} />
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
        <span>așteptat {a.expected.toFixed(1)}</span>
        <span>ROI <b className={cn((a.roi ?? 0) >= 0 ? 'text-win' : 'text-loss')}>{pct(a.roi)}</b></span>
      </div>
      <div className="mt-1 text-[10px] text-muted-foreground">{note}</div>
    </div>
  );
}

/** Urmărirea biletelor Robotului de la noul început: ~10 și lungi, ROI la miză egală, selecții intrate, ultimele rezultate. */
function TrackStats({ d }: { d?: TrackDoc | null }) {
  if (!d?.all) return null;
  const legPct = d.leg_hit == null ? null : Math.round(d.leg_hit * 100);
  return (
    <section className="card space-y-3 p-3" aria-label="Urmărire bilete Robot">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/15 text-base">📈</span>
          <div className="leading-tight">
            <h2 className="text-sm font-extrabold">Urmărire Robot</h2>
            <p className="text-[11px] text-muted-foreground">{d.all.n} terminate · {d.all.pending} în joc</p>
          </div>
        </div>
        {d.since && <span className="rounded-full border px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">din {new Date(d.since).toLocaleDateString('ro-RO', { day: 'numeric', month: 'short', timeZone: 'Europe/Bucharest' })}</span>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <TrackTile title="Cotă ~10" emoji="🎯" a={d.short} note="până la 4 pe zi · iese ~1 din 8" />
        {d.mid && (d.mid.n > 0 || d.mid.pending > 0) && <TrackTile title="Cotă ~50" emoji="🎲" a={d.mid} note="2–3 pe zi · iese ~1 din 60" />}
        <TrackTile title="Lungi" emoji="🚀" a={d.long} note={d.long.best ? `record ${Math.round(d.long.best).toLocaleString('ro-RO')}` : '100 – 10.000 · cu SuperBonus'} />
      </div>
      <div className="flex items-center gap-3 rounded-xl bg-[hsl(var(--elevated))] px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex justify-between text-[11px]"><span className="text-muted-foreground">Selecții intrate</span><b>{legPct == null ? '–' : `${legPct}%`} <span className="font-normal text-muted-foreground">din {d.legs}</span></b></div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${legPct ?? 0}%` }} /></div>
        </div>
        {d.last.length > 0 && (
          <div className="flex shrink-0 items-center gap-1" aria-label="Ultimele rezultate">
            {d.last.slice(-8).map((x, i) => (
              <span key={i} title={`${x.day} · cotă ${x.odds}`} className={cn('flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-black text-white', x.status === 'won' ? 'bg-[hsl(var(--win))]' : 'bg-[hsl(var(--loss))]')}>{x.status === 'won' ? '✓' : '×'}</span>
            ))}
          </div>
        )}
      </div>
      <NearMiss n={d.near} />
      <details className="text-[11px] text-muted-foreground">
        <summary className="cursor-pointer font-semibold text-primary">Cum citesc cifrele</summary>
        <p className="mt-1 leading-snug">„Câștigate / jucate” numără doar biletele terminate. „Așteptat” = câte ar fi trebuit să iasă după șansa lor: dacă cele câștigate țin pasul, regulile merg. ROI la miză egală, cu SuperBonus inclus. Un bilet de ~10 iese cam 1 din 11, unul lung foarte rar.</p>
      </details>
    </section>
  );
}


type CornerDoc = { since: string | null; all: Agg; extra?: Agg; test?: Agg; test_near?: Near; tiers: ({ variant: string; target: number } & Agg)[]; leg_hit: number | null; legs: number;
  active_target: number; active_max: number; last: { variant: string; status: string; odds: number; day: string }[]; near?: Near };

/** Urmărirea rubricii Cornere: bilete câștigate din terminate, pe praguri, selecții intrate, ultimele rezultate. */
function CornerTrack({ d }: { d?: CornerDoc | null }) {
  if (!d?.all) return null;
  const legPct = d.leg_hit == null ? null : Math.round(d.leg_hit * 100);
  return (
    <div className="card space-y-2.5 p-3" aria-label="Urmărire bilete cornere">
      <div className="grid grid-cols-[1fr_auto] items-start gap-2">
        <TrackTile title="Cornere" emoji="🚩" a={d.all} note={d.all.best ? `record ${Math.round(d.all.best).toLocaleString('ro-RO')}` : `${d.active_target} în joc, până la ${d.active_max} în zilele bune`} />
        <div className="flex flex-col gap-1">
          {d.tiers.filter((x) => x.n || x.pending).map((x) => (
            <span key={x.variant} className="num flex items-center justify-between gap-2 rounded-lg bg-[hsl(var(--elevated))] px-2 py-1 text-[10px]">
              <b>{Number(x.target).toLocaleString('ro-RO')}</b>
              <span className="text-muted-foreground"><span className="text-win">{x.won}</span>/{x.n}{x.pending ? ` · ${x.pending}▶` : ''}</span>
            </span>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-3 rounded-xl bg-[hsl(var(--elevated))] px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex justify-between text-[11px]"><span className="text-muted-foreground">Selecții intrate</span><b>{legPct == null ? '–' : `${legPct}%`} <span className="font-normal text-muted-foreground">din {d.legs}</span></b></div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${legPct ?? 0}%` }} /></div>
        </div>
        {d.last.length > 0 && (
          <div className="flex shrink-0 items-center gap-1" aria-label="Ultimele rezultate">
            {d.last.slice(-6).map((x, i) => (
              <span key={i} title={`${x.day} · cotă ${x.odds}`} className={cn('flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-black text-white', x.status === 'won' ? 'bg-[hsl(var(--win))]' : 'bg-[hsl(var(--loss))]')}>{x.status === 'won' ? '✓' : '×'}</span>
            ))}
          </div>
        )}
      </div>
      <NearMiss n={d.near} />
    </div>
  );
}

type RuleRow = { rule: string; label: string; n: number; n_rest: number; roi: number | null; roi_rest: number | null; z: number; status: 'proba' | 'oprita' | 'confirmata' | 'neclar' };
type RuleDoc = { since: string; checked_week: string | null; min_n: number; off: string[]; rules: RuleRow[] };
const RULE_ST: Record<RuleRow['status'], [string, string]> = {
  proba: ['în probă', 'bg-muted text-muted-foreground'], confirmata: ['confirmată', 'bg-[hsl(var(--win)/0.15)] text-win'],
  neclar: ['neclar încă', 'bg-amber-500/15 text-amber-600 dark:text-amber-400'], oprita: ['oprită', 'bg-[hsl(var(--loss)/0.15)] text-loss'],
};

/** Subcategoria „Test”: doar bilete mari (100+) de probă — câte ~15 în joc la Robot și la Cornere, înlocuite când se
 *  termină unul. Stă ascunsă după un întrerupător; monitorizarea ei (urmărire, ROI, ratări la limită) e separată
 *  de cifrele principale și biletele nu apar în listele obișnuite cât e închisă. */
/** Rezultatele decontate dintr-un bloc Test: strâns arată primele 4 (să nu ocupe spațiu), desfăcut le arată pe toate. */
function RecentResults({ list, titleFn }: { list: Ticket[]; titleFn?: (t: Ticket) => string | undefined }) {
  const [open, setOpen] = useState(false);
  if (!list.length) return null;
  const shown = open ? list : list.slice(0, 4);
  return (
    <div className="space-y-2 pt-1">
      <div className="px-0.5 text-[11px] font-extrabold text-muted-foreground">Rezultate recente · {list.length}</div>
      <div className="stagger space-y-2">{shown.map((t) => <TicketRow key={t.id} t={t} title={titleFn?.(t)} />)}</div>
      {list.length > 4 && (
        <button type="button" className="btn btn-outline w-full" onClick={() => setOpen(!open)}>
          {open ? 'Arată mai puține' : `Arată toate cele ${list.length} rezultate`}
        </button>
      )}
    </div>
  );
}

function TestSet({ on, tickets, done, superAgg, superR43, cornerAgg, superNear, cornerNear }: { on: boolean; tickets: Ticket[]; done: Ticket[]; superAgg?: Agg; superR43?: Agg; cornerAgg?: Agg; superNear?: Near; cornerNear?: Near }) {
  const longT = tickets.filter((t) => t.kind === 'acca_super' && t.variant !== 'r43');
  const r43T = tickets.filter((t) => t.kind === 'acca_super' && t.variant === 'r43');
  const cornT = tickets.filter((t) => t.kind === 'acca_corners');
  const longD = done.filter((t) => t.kind === 'acca_super' && t.variant !== 'r43');
  const r43D = done.filter((t) => t.kind === 'acca_super' && t.variant === 'r43');
  const cornD = done.filter((t) => t.kind === 'acca_corners');
  const aggPanel = (icon: string, title: string, a?: Agg) => (a ? (
    <div className="divide-y divide-[hsl(var(--glass-border))] rounded-2xl bg-background/40 px-3 shadow-[inset_0_0_0_1px_hsl(var(--glass-border))]">
      <AggRow icon={icon} title={title} a={a} />
    </div>
  ) : null);
  return (
    <section className="fade-up space-y-3" aria-label="Test" style={{ '--acc': 'var(--warn)' } as CSSProperties}>
      <div className="sec-head">
        <div className="relative flex items-center gap-3">
          <span className="sec-icon"><FlaskConical className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1 leading-tight">
            <h2 className="font-display flex items-center gap-2 text-[17px] font-black">Test
              {on && <span className="whitespace-nowrap rounded-full bg-[hsl(var(--acc)/0.18)] px-2 py-px text-[11px] font-bold text-[hsl(var(--acc))]"><b className="num">{tickets.length}</b> în joc</span>}</h2>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">Cote 100+ și varianta R4-3 — doar monitorizare, separat de restul biletelor</p>
          </div>
          <button type="button" role="switch" aria-checked={on} aria-label="Test" onClick={() => actions.setSettings({ showTest: !on })}
            className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', on ? 'bg-[hsl(var(--acc))]' : 'bg-muted')}>
            <span className={cn('absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all', on ? 'left-[22px]' : 'left-0.5')} />
          </button>
        </div>
        {on && (superNear?.lost || cornerNear?.lost) ? (
          <div className="relative mt-2 space-y-2">
            {superNear?.lost ? <div><div className="mb-1 px-0.5 text-[11px] font-extrabold">🧪 Robot · Test</div><NearMiss n={superNear} /></div> : null}
            {cornerNear?.lost ? <div><div className="mb-1 px-0.5 text-[11px] font-extrabold">🚩 Cornere · Test</div><NearMiss n={cornerNear} /></div> : null}
          </div>
        ) : null}
      </div>
      {on && (tickets.length ? (
        <div className="space-y-4">
          {(longT.length > 0 || longD.length > 0) && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5"><span className="text-[12px] font-extrabold">🧪 Robot · Test</span><span className="num text-[11px] text-muted-foreground">{longT.length} în joc</span></div>
              {aggPanel('🧪', 'Robot · Test', superAgg)}
              {longT.length > 0 && (<>
                <Ladder tickets={longT} slots={[['s100', 5], ['s500', 4], ['s1000', 3], ['s5000', 2], ['s10000', 1]]} label={bigLbl} />
                <div className="stagger space-y-2">{longT.sort((a, b) => (a.total_odds ?? 0) - (b.total_odds ?? 0)).map((t) => <TicketRow key={t.id} t={t} title={`Cotă ${tierLabel(t)}`} />)}</div>
              </>)}
              {<RecentResults list={longD} titleFn={(t) => `Cotă ${tierLabel(t)}`} />}
            </div>
          )}
          {(r43T.length > 0 || r43D.length > 0) && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5"><span className="text-[12px] font-extrabold">🧪 Robot · Test R4-3</span><span className="num text-[11px] text-muted-foreground">{r43T.length} în joc</span></div>
              {aggPanel('🧪', 'Robot · Test R4-3', superR43)}
              <p className="px-0.5 text-[11px] leading-snug text-muted-foreground">În replay, structura a intrat în ~45–50% din bilete (ROI +7%, in-sample — calculat pe datele din care a fost aleasă). Șansa și EV-ul de pe fiecare bilet sunt estimarea prudentă a modelului, de aceea par mai mici. Pierdere așteptată pe termen lung ~8% (calcul pe picioare). Citirea se face după 100 de bilete decontate.</p>
              {r43T.length > 0 && <div className="stagger space-y-2">{r43T.sort((a, b) => (a.total_odds ?? 0) - (b.total_odds ?? 0)).map((t) => <TicketRow key={t.id} t={t} title="Test R4-3" />)}</div>}
              {<RecentResults list={r43D} titleFn={() => 'Test R4-3'} />}
            </div>
          )}
          {(cornT.length > 0 || cornD.length > 0) && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5"><span className="text-[12px] font-extrabold">🚩 Cornere · Test</span><span className="num text-[11px] text-muted-foreground">{cornT.length} în joc</span></div>
              {aggPanel('🚩', 'Cornere · Test', cornerAgg)}
              {cornT.length > 0 && (<>
                <Ladder tickets={cornT} slots={[['100', 5], ['500', 4], ['1000', 3], ['5000', 2], ['10000', 1]]} label={bigLbl} />
                <div className="stagger space-y-2">{cornT.sort((a, b) => (a.total_odds ?? 0) - (b.total_odds ?? 0)).map((t) => <TicketRow key={t.id} t={t} />)}</div>
              </>)}
              {<RecentResults list={cornD} />}
            </div>
          )}
        </div>
      ) : <p className="card px-4 py-3 text-[12px] text-muted-foreground">Robotul le face la următoarea rulare, din meciurile care încap.</p>)}
    </section>
  );
}

/** Regulile de clasare adăugate pe 25.11, verificate pe meciurile jucate de atunci; cele contrazise se opresc singure (săptămânal). */
function RuleCheck({ d }: { d?: RuleDoc | null }) {
  if (!d?.rules?.length) return null;
  return (
    <details className="card group px-3 py-2.5">
      <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-extrabold">
        <span>🧪 Verificarea regulilor</span>
        <span className="text-[11px] font-semibold text-primary group-open:hidden">Arată</span><span className="hidden text-[11px] font-semibold text-primary group-open:inline">Ascunde</span>
      </summary>
      <p className="mt-1 text-[11px] text-muted-foreground">Regulile noi din 25 nov., verificate pe meciurile jucate de atunci (date pe care nu au fost făcute). O dată pe săptămână, cele contrazise clar se opresc singure. Sub {d.min_n} selecții nu se decide nimic.</p>
      <ul className="mt-2 space-y-1.5">
        {d.rules.map((r) => (
          <li key={r.rule} className="flex items-center justify-between gap-2 text-[12px]">
            <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{r.label}</span>
              <span className="text-[11px] text-muted-foreground">{r.n} selecții{r.roi != null && r.roi_rest != null ? ` · ${pct(r.roi)} față de ${pct(r.roi_rest)} în rest` : ''}</span></span>
            <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold', RULE_ST[r.status][1])}>{RULE_ST[r.status][0]}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

const bigLbl = (v: string) => `~${Number(v.replace(/^s/, '')).toLocaleString('ro-RO')}`;

/** Un rând de statistică pentru un set: câștigate din terminate, așteptat, ROI, câte sunt în joc. */
function AggRow({ icon, title, a }: { icon: string; title: string; a?: Agg }) {
  if (!a) return null;
  return (
    <div className="flex items-center gap-2.5 py-2">
      <span className="text-lg leading-none">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-extrabold leading-tight">{title}</div>
        <div className="text-[10px] text-muted-foreground">așteptat {a.expected.toFixed(1)}{a.pending ? ` · ${a.pending} în joc` : ''}</div>
      </div>
      <div className="text-right leading-tight">
        <div className="num text-[17px] font-black"><span className={a.won ? 'text-win' : ''}>{a.won}</span><span className="text-[11px] font-bold text-muted-foreground">/{a.n}</span></div>
        <div className={cn('num text-[10px] font-bold', a.roi == null ? 'text-muted-foreground' : a.roi >= 0 ? 'text-win' : 'text-loss')}>ROI {pct(a.roi)}</div>
      </div>
    </div>
  );
}

/** „Variante în plus”: al doilea set de bilete mari (2 × 100+, 500+, 1.000+, 10.000+, la lungi și la cornere), pentru când ai
 *  buget mai mare. Robotul le ține mereu la zi; butonul doar le arată (și le urmărește aici) sau le ascunde. */
function ExtraSet({ on, tickets, superAgg, cornerAgg }: { on: boolean; tickets: Ticket[]; superAgg?: Agg; cornerAgg?: Agg }) {
  const longX = tickets.filter((t) => t.kind === 'acca_super');
  const cornX = tickets.filter((t) => t.kind === 'acca_corners');
  return (
    <section className="fade-up space-y-3" aria-label="Variante în plus" style={{ '--acc': 'var(--info)' } as CSSProperties}>
      <div className="sec-head">
        <div className="relative flex items-center gap-3">
          <span className="sec-icon"><Plus className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1 leading-tight">
            <h2 className="font-display flex items-center gap-2 text-[17px] font-black">Variante în plus
              {on && <span className="whitespace-nowrap rounded-full bg-[hsl(var(--acc)/0.18)] px-2 py-px text-[11px] font-bold text-[hsl(var(--acc))]"><b className="num">{tickets.length}</b> în joc</span>}</h2>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">Al doilea set de bilete mari, pentru buget mai mare</p>
          </div>
          <button type="button" role="switch" aria-checked={on} aria-label="Variante în plus" onClick={() => actions.setSettings({ showExtra: !on })}
            className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', on ? 'bg-[hsl(var(--acc))]' : 'bg-muted')}>
            <span className={cn('absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all', on ? 'left-[22px]' : 'left-0.5')} />
          </button>
        </div>
        {on && (superAgg || cornerAgg) && (
          <div className="relative mt-3 divide-y divide-[hsl(var(--glass-border))] rounded-2xl bg-background/40 px-3 shadow-[inset_0_0_0_1px_hsl(var(--glass-border))]">
            <AggRow icon="🚀" title="Lungi în plus" a={superAgg} />
            <AggRow icon="🚩" title="Cornere în plus" a={cornerAgg} />
          </div>
        )}
        {on && <p className="relative mt-2 text-[10px] leading-snug text-muted-foreground">Șansele la cote de 100+ sunt foarte mici: „așteptat” arată câte ar fi trebuit să iasă până acum. La câteva zeci de bilete, 0 câștigate e normal.</p>}
      </div>
      {on && (tickets.length ? (
        <div className="space-y-4">
          {longX.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5"><span className="text-[12px] font-extrabold">🚀 Lungi în plus</span><span className="num text-[11px] text-muted-foreground">{longX.length} în joc</span></div>
              <Ladder tickets={longX} slots={[['s100', 2], ['s500', 1], ['s1000', 1], ['s10000', 1]]} label={bigLbl} />
              <div className="stagger space-y-2">{longX.sort((a, b) => (a.total_odds ?? 0) - (b.total_odds ?? 0)).map((t) => <TicketRow key={t.id} t={t} title={`Cotă ${tierLabel(t)}`} />)}</div>
            </div>
          )}
          {cornX.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5"><span className="text-[12px] font-extrabold">🚩 Cornere în plus</span><span className="num text-[11px] text-muted-foreground">{cornX.length} în joc</span></div>
              <Ladder tickets={cornX} slots={[['100', 2], ['500', 1], ['1000', 1], ['10000', 1]]} label={bigLbl} />
              <div className="stagger space-y-2">{cornX.sort((a, b) => (a.total_odds ?? 0) - (b.total_odds ?? 0)).map((t) => <TicketRow key={t.id} t={t} />)}</div>
            </div>
          )}
        </div>
      ) : <p className="card px-4 py-3 text-[12px] text-muted-foreground">Robotul le face la următoarea rulare (în ~30 de minute), din meciurile care încap.</p>)}
    </section>
  );
}
