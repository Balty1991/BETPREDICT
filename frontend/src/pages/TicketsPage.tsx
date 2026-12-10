import { PageHero } from '@/components/PageHero';
import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { Ticket as TicketIcon, Rocket, History, Target, Flag, Dices, BarChart3, ChevronDown } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { loadTicketsHistory } from '@/lib/data';
import { useSettledTickets, useTodayBoard } from '@/lib/hooks';
import { actions, useStore } from '@/lib/store';
import { isLostTicket, pickBoard } from '@/lib/board';
import { todayRo } from '@/lib/format';
import { HeroTicket, TicketRow, tierLabel } from '@/components/TicketCard';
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

/** Un grup de bilete: titlu, câte sunt, o frază despre ce e, apoi biletele. */
function Group({ icon, title, count, sub, children }: { icon: ReactNode; title: string; count?: number; sub?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2.5" aria-label={title}>
      <div className="flex items-center gap-2.5 px-0.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">{icon}</span>
        <div className="min-w-0 flex-1 leading-tight">
          <h2 className="flex items-center gap-2 text-[15px] font-extrabold tracking-tight">{title}
            {count != null && <span className="num rounded-full bg-muted px-2 py-px text-[11px] font-bold text-muted-foreground">{count}</span>}</h2>
          {sub && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{sub}</p>}
        </div>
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
        const have = tickets.filter((t) => String(t.variant) === v).length;
        const full = have >= n;
        return (
          <div key={v} className={cn('rounded-xl border px-2 py-1.5 text-center', full ? 'border-primary/40 bg-primary/10' : 'border-dashed bg-muted/40')}>
            <div className="num text-[13px] font-extrabold leading-tight">{label(v)}</div>
            <div className={cn('num text-[10px] font-semibold', full ? 'text-primary' : 'text-muted-foreground')}>{have}/{n} în joc</div>
          </div>
        );
      })}
    </div>
  );
}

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
  const history = useAsync(loadTicketsHistory, []);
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
  const todayShort = all.filter((t) => isShort(t) && dayOf(t) === today)
    .sort((a, b) => Number(finished(a)) - Number(finished(b)) || (b.p_ticket ?? 0) - (a.p_ticket ?? 0));
  const todayC10 = all.filter((t) => isCorner(t) && t.variant === '10' && !t.extra && dayOf(t) === today)
    .sort((a, b) => Number(finished(a)) - Number(finished(b)) || (b.p_ticket ?? 0) - (a.p_ticket ?? 0));
  const shownTop = new Set([...todayShort, ...todayC10].map((t) => String(t.id)));
  const active = all.filter((t) => !finished(t) && !shownTop.has(String(t.id)));
  const mids = active.filter(isMid).sort(byKick);
  const longs = active.filter((t) => isLong(t) && !t.extra).sort(byOdds);
  const shortOther = active.filter(isShort).sort(byKick);
  const extras = active.filter((t) => t.extra && (isLong(t) || isCorner(t))).sort((a, b) => Number(isCorner(a)) - Number(isCorner(b)) || byOdds(a, b));
  const myActive = active.filter((t) => t.kind !== 'acca_super' && !isCorner(t) && mine(t)).sort(byKick);
  const cActive = active.filter((t) => isCorner(t) && !t.extra);
  const c10Other = cActive.filter((t) => t.variant === '10').sort(byKick);
  const c50 = cActive.filter((t) => t.variant === '50').sort(byKick);
  const cBig = cActive.filter((t) => !cornerDay(t)).sort(byOdds);
  const done = all.filter((t) => finished(t) && !shownTop.has(String(t.id)) && (!t.extra || showExtra))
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
  useEffect(() => {
    if (!focus || busy) return;
    document.getElementById(`bilet-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focus, busy]);
  const ts = track.data?.today_short;
  const robotLive = todayShort.filter((t) => !finished(t)).length + mids.length + longs.length + shortOther.length;
  const cornerLive = todayC10.filter((t) => !finished(t)).length + cActive.length;
  const wonAll = done.filter(isWon).length;
  const tabs: { value: Tab; label: ReactNode }[] = [
    { value: 'robot', label: <>Robot <span className="num opacity-70">{robotLive}</span></> },
    { value: 'cornere', label: <>Cornere <span className="num opacity-70">{cornerLive}</span></> },
    ...(myActive.length ? [{ value: 'mele' as Tab, label: <>Ale mele <span className="num opacity-70">{myActive.length}</span></> }] : []),
    { value: 'istoric', label: <>Istoric <span className="num opacity-70">{done.length}</span></> },
  ];
  const bigLabel = (v: string) => `~${Number(v.replace(/^s/, '')).toLocaleString('ro-RO')}`;
  return (
    <div className="product-corners space-y-5">
      <PageHero eyebrow="Robot · cornere · istoric" title="Bilete" />
      <div className="grid grid-cols-3 gap-2" aria-label="Pe scurt">
        {([['În joc', robotLive + cornerLive, 'robot + cornere'], ['Azi ~10', todayShort.length + todayC10.length, `${todayShort.length} robot · ${todayC10.length} cornere`],
          ['Câștigate', wonAll, `din ${done.length} terminate`]] as const).map(([k, v, sub]) => (
          <div key={k} className="card px-3 py-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{k}</div>
            <div className={cn('num text-[22px] font-extrabold leading-tight', k === 'Câștigate' && v > 0 && 'text-win')}>{busy ? '…' : v}</div>
            <div className="truncate text-[10px] text-muted-foreground">{sub}</div>
          </div>
        ))}
      </div>
      <div className="filter-bar sticky top-0 z-20 -mx-4 px-4 py-2">
        <Segmented value={tab} onChange={setTab} options={tabs} className="w-full justify-between" />
      </div>

      {tab === 'robot' && (
        <div className="space-y-6">
          <Group icon={<Target className="h-4 w-4" />} title="Azi · cotă ~10" count={busy ? undefined : todayShort.length} sub="1–4 pe zi · meciuri de azi, 10–24 · iese ~1 din 8">
            <Heroes list={todayShort} busy={busy} label="Cotă ~10"
              empty={<Empty title="Azi fără bilet de ~10" icon={<TicketIcon className="h-8 w-8" />}>
                {ts && ts.made === 0
                  ? `${ts.matches === 0 ? 'Nu e niciun meci de cluburi' : `Doar ${ts.matches} ${ts.matches === 1 ? 'meci' : 'meciuri'} de cluburi`} cu piețe recomandate între 10 și 24. Nu forțăm biletul; mâine e din nou.`
                  : 'Biletele de ~10 (până la 4 pe zi) apar aici după rularea de dimineață a Robotului.'}
              </Empty>} />
          </Group>
          {shortOther.length > 0 && (
            <Group icon={<Target className="h-4 w-4" />} title="Cotă ~10 · alte zile" count={shortOther.length} sub="încă în joc">
              <Rows list={shortOther} busy={false} empty="" title={rowTitle} />
            </Group>
          )}
          <Group icon={<Dices className="h-4 w-4" />} title="Cotă ~50" count={busy ? undefined : mids.length} sub="2–3 pe zi · meciuri din 48 h · SuperBonus · ~1 din 60">
            <Rows list={mids} busy={busy} title={rowTitle} empty="Niciun bilet de ~50 în joc. Robotul face 2–3 pe zi, din meciurile următoarelor 48 de ore, cu selecții diferite între ele." />
          </Group>
          <Group icon={<Rocket className="h-4 w-4" />} title="Bilete mari" count={busy ? undefined : longs.length} sub="din toată oferta · altul imediat când se termină unul">
            <Ladder tickets={longs} slots={[['s100', 2], ['s500', 1], ['s1000', 1], ['s10000', 1]]} label={bigLabel} />
            <Rows list={longs} busy={busy} title={rowTitle} empty="Niciun bilet mare în joc. Robotul ține 2 × 100+, 1 × 500+, 1 × 1.000+ și 1 × 10.000+; unul terminat se înlocuiește la următoarea rulare." />
          </Group>
          {(extras.length > 0 || showExtra) && <ExtraSet on={showExtra} tickets={extras} superAgg={track.data?.extra} cornerAgg={ctrack.data?.extra} />}
          <details className="group space-y-3">
            <summary className="card flex cursor-pointer list-none items-center justify-between px-4 py-3 text-[13px] font-bold">
              <span className="flex items-center gap-2"><BarChart3 className="h-4 w-4 text-primary" />Statistici Robot și verificarea regulilor</span>
              <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3 space-y-3"><TrackStats d={track.data} /><RuleCheck d={rules.data} /></div>
          </details>
        </div>
      )}

      {tab === 'cornere' && (
        <div className="space-y-6">
          <p className="px-0.5 text-[12px] leading-snug text-muted-foreground">Fiecare selecție e „Peste 0.5 goluri + Peste 7.5 cornere” (6.5 doar dacă nu ajung meciurile), de la 1.35, ca să intre la SuperBonus.</p>
          <Group icon={<Flag className="h-4 w-4" />} title="Azi · cornere ~10" count={busy ? undefined : todayC10.length} sub="1–2 pe zi · meciuri de azi">
            <Heroes list={todayC10} busy={busy} label="Cornere ~10"
              empty={<p className="card px-4 py-3 text-[12px] text-muted-foreground">Azi încă fără bilet de cornere ~10. Apare după rularea Robotului, dacă sunt destule meciuri de azi cu combinația în ofertă.</p>} />
          </Group>
          {c10Other.length > 0 && (
            <Group icon={<Flag className="h-4 w-4" />} title="Cornere ~10 · alte zile" count={c10Other.length} sub="încă în joc">
              <Rows list={c10Other} busy={false} empty="" />
            </Group>
          )}
          <Group icon={<Dices className="h-4 w-4" />} title="Cornere ~50" count={busy ? undefined : c50.length} sub="2–3 pe zi · meciuri din 48 h">
            <Rows list={c50} busy={busy} empty="Niciun bilet de cornere ~50 în joc. Robotul face 2–3 pe zi, din meciurile următoarelor 48 de ore." />
          </Group>
          <Group icon={<Rocket className="h-4 w-4" />} title="Cornere mari" count={busy ? undefined : cBig.length} sub="altul imediat când se termină unul">
            <Ladder tickets={cBig} slots={[['100', 2], ['500', 1], ['1000', 1], ['10000', 1]]} label={bigLabel} />
            <Rows list={cBig} busy={busy} empty="Niciun bilet mare de cornere în joc. Robotul ține 2 × 100+, 1 × 500+, 1 × 1.000+ și 1 × 10.000+." />
          </Group>
          <details className="group">
            <summary className="card flex cursor-pointer list-none items-center justify-between px-4 py-3 text-[13px] font-bold">
              <span className="flex items-center gap-2"><BarChart3 className="h-4 w-4 text-primary" />Statistici cornere</span>
              <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3"><CornerTrack d={ctrack.data} /></div>
          </details>
        </div>
      )}

      {tab === 'mele' && (
        <Group icon={<TicketIcon className="h-4 w-4" />} title="Ale mele" count={myActive.length} sub="biletele tale în joc">
          <Rows list={myActive} busy={busy} empty="Niciun bilet al tău în joc." />
        </Group>
      )}

      {tab === 'istoric' && (
        <Group icon={<History className="h-4 w-4" />} title="Istoric" count={busy ? undefined : doneP.length} sub="de la noul început, 19 nov.">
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
            : doneShown.length ? <div className="space-y-2">{doneShown.slice(0, limit).map((t) => <TicketRow key={t.id} t={t} title={rowTitle(t)} />)}</div>
            : <p className="card px-4 py-3 text-[12px] text-muted-foreground">Nimic aici încă.</p>}
          {doneShown.length > limit && <button type="button" className="btn btn-outline w-full" onClick={() => setLimit((n) => n + 20)}>Mai multe ({doneShown.length - limit} rămase)</button>}
        </Group>
      )}
    </div>
  );
}

/** Robotul 1000+: câte bilete s-au terminat, câte au ieșit și câte erau de așteptat după șansă (pe hârtie, miză egală). */
type Agg = { n: number; won: number; lost: number; pending: number; expected: number; roi: number | null; best: number | null };
type TrackDoc = { since: string | null; short: Agg; mid?: Agg; long: Agg; all: Agg; extra?: Agg; leg_hit: number | null; legs: number;
  last: { variant: string; status: string; odds: number; day: string }[]; today_short?: { made: number; matches: number } | null; near?: Near };
type Near = { lost: number; one: number; two: number; by_market: { label: string; n: number }[] };

/** Biletele pierdute la limită: la o singură selecție / la două, și piața care le-a picat. */
function NearMiss({ n }: { n?: Near }) {
  if (!n || !n.lost) return null;
  return (
    <div className="rounded-xl bg-[hsl(var(--elevated))] px-3 py-2 text-[11px]">
      <div className="flex justify-between"><span className="text-muted-foreground">Pierdute la limită</span>
        <b>{n.one} la o selecție · {n.two} la două <span className="font-normal text-muted-foreground">din {n.lost}</span></b></div>
      {n.by_market.length > 0 && <div className="mt-1 text-muted-foreground">Le-a picat: {n.by_market.map((m) => `${m.label} (${m.n})`).join(', ')}</div>}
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


type CornerDoc = { since: string | null; all: Agg; extra?: Agg; tiers: ({ variant: string; target: number } & Agg)[]; leg_hit: number | null; legs: number;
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

/** „Variante în plus”: al doilea set de bilete mari (2 × 100+, 500+, 1.000+, 10.000+, la lungi și la cornere), pentru când ai
 *  buget mai mare. Robotul le ține mereu la zi; butonul doar le arată (și le urmărește aici) sau le ascunde. */
function ExtraSet({ on, tickets, superAgg, cornerAgg }: { on: boolean; tickets: Ticket[]; superAgg?: Agg; cornerAgg?: Agg }) {
  return (
    <section className="card space-y-2.5 p-3" aria-label="Variante în plus">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 leading-tight">
          <h2 className="text-sm font-extrabold">➕ Variante în plus</h2>
          <p className="text-[11px] text-muted-foreground">Când ai buget mai mare: încă un set de bilete mari, la lungi și la cornere (2 × 100+, 500+, 1.000+, 10.000+), cu meciurile lui.</p>
        </div>
        <button type="button" role="switch" aria-checked={on} aria-label="Variante în plus" onClick={() => actions.setSettings({ showExtra: !on })}
          className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', on ? 'bg-primary' : 'bg-muted')}>
          <span className={cn('absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all', on ? 'left-[22px]' : 'left-0.5')} />
        </button>
      </div>
      {on && (
        <>
          {(superAgg || cornerAgg) && (
            <div className="grid grid-cols-2 gap-2">
              {superAgg && <TrackTile title="Lungi în plus" emoji="🚀" a={superAgg} note="setul al doilea" />}
              {cornerAgg && <TrackTile title="Cornere în plus" emoji="🚩" a={cornerAgg} note="setul al doilea" />}
            </div>
          )}
          {tickets.length ? <div className="space-y-2">{tickets.map((t) => <TicketRow key={t.id} t={t} title={t.kind === 'acca_super' ? `Cotă ${tierLabel(t)} · în plus` : undefined} />)}</div>
            : <p className="text-[12px] text-muted-foreground">Robotul le face la următoarea rulare (în ~30 de minute), din meciurile care încap.</p>}
        </>
      )}
    </section>
  );
}
