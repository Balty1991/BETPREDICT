import { useEffect, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { Ticket as TicketIcon, Rocket, History, Target, Flag, Dices, Bot, FlaskConical, Brain, Sparkles, Trophy } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { loadTicketsHistory, loadTicketsHistoryLite } from '@/lib/data';
import { usePersistMySettlement, useSettledTickets, useTodayBoard } from '@/lib/hooks';
import { useStore } from '@/lib/store';
import { pickBoard } from '@/lib/board';
import { todayRo } from '@/lib/format';
import { BudgetBar } from '@/components/BudgetBar';
import { Empty } from '@/components/kit';
import { HistoryTab } from '@/components/tickets/HistoryTab';
import { ClaudeTab, MuseTab } from '@/components/tickets/MuseTab';
import { TestTab } from '@/components/tickets/TestTab';
import { TopTab } from '@/components/tickets/TopTab';
import { ExtraSet } from '@/components/tickets/ExtraSet';
import { aggItems, Fold, Group, Heroes, Ladder, Rows, Summary } from '@/components/tickets/parts';
import { CornerTrack, RuleCheck, TrackStats } from '@/components/tickets/stats';
import {
  afterReset, bigLbl, byKick, byNewest, byOdds, cornerDay, dayOf, finished, isCorner, isLong, isMid, isShort, mine, rowTitle, sumAgg,
  type CornerDoc, type RuleDoc, type TrackDoc,
} from '@/components/tickets/shared';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

type Tab = 'top' | 'robot' | 'cornere' | 'test' | 'claude' | 'muse' | 'mele' | 'istoric';
const TABS: Tab[] = ['top', 'robot', 'cornere', 'test', 'claude', 'muse', 'mele', 'istoric'];

const byLiveThenP = (a: Ticket, b: Ticket) => Number(finished(a)) - Number(finished(b)) || (b.p_ticket ?? 0) - (a.p_ticket ?? 0);
const legPctOf = (x?: number | null) => (x == null ? '–' : `${Math.round(x * 100)}%`);

/** Bilete, pe file: Robot · Cornere · Test · Claude · Muse · Ale mele · Istoric. Fiecare filă: un rând de rezumat, rubricile
 *  (Azi → alte zile → ~50 → bilete mari) și, la final, statisticile pliate („Cum merg”). */
export default function TicketsPage() {
  const today = todayRo();
  const { full, map, loading } = useTodayBoard(today);
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('fila') as Tab | null;
  const focus = params.get('bilet') ?? '';
  // Istoricul ușor vine primul (paginile nu mai plătesc parsarea celor ~6 MB); cel complet, cu selecțiile biletelor
  // încheiate, se încarcă doar când e nevoie de el (fila Istoric, fila Test sau un bilet anume).
  const needFull = tabParam === 'istoric' || tabParam === 'test' || !!focus;
  const historyLite = useAsync(loadTicketsHistoryLite, []);
  const historyFull = useAsync(() => (needFull ? loadTicketsHistory() : Promise.resolve(null)), [needFull]);
  const history = { data: historyFull.data ?? historyLite.data, loading: historyLite.loading && !historyFull.data };
  const track = useAsync(() => getJSON<TrackDoc>('api/stats/super_tickets.json').catch(() => null), []);
  const ctrack = useAsync(() => getJSON<CornerDoc>('api/stats/corner_tickets.json').catch(() => null), []);
  const rules = useAsync(() => getJSON<RuleDoc>('api/stats/rule_check.json').catch(() => null), []);
  const showExtra = useStore((s) => !!s.settings.showExtra);
  const showTest = useStore((s) => !!s.settings.showTest);

  const todayAll = full.map((t) => map.get(t.id) ?? t);
  const robotPast = pickBoard((history.data ?? []).filter((t) => (t.date ?? '') < today));
  // biletele jucate de mine („Îl joc”, generator): dacă biletul e și în lista Robotului se păstrează o singură dată
  const myTickets = useStore((s) => s.myTickets);
  const mineSettled = useSettledTickets(myTickets).tickets;
  // rezultatele calculate se salvează în telefon: la următoarea deschidere biletele terminate nu mai apar „în joc”
  usePersistMySettlement(mineSettled, myTickets);
  const robotIds = new Set([...todayAll, ...robotPast].map((t) => String(t.id)));
  const own = mineSettled.filter((t) => !robotIds.has(String(t.id)));
  const all = [...todayAll, ...robotPast, ...own]
    .filter((t) => (t.kind === 'acca_corners' || t.kind === 'acca_super' || mine(t)) && afterReset(t));

  // Robot
  const todayShort = all.filter((t) => isShort(t) && dayOf(t) === today).sort(byLiveThenP);
  const todayC10 = all.filter((t) => isCorner(t) && t.variant === '10' && !t.extra && !t.test && dayOf(t) === today).sort(byLiveThenP);
  const shownTop = new Set([...todayShort, ...todayC10].map((t) => String(t.id)));
  const active = all.filter((t) => !finished(t) && !shownTop.has(String(t.id)));
  const shortOther = active.filter(isShort).sort(byKick);
  const mids = active.filter(isMid).sort(byKick);
  const longs = active.filter((t) => isLong(t) && !t.extra && !t.test).sort(byOdds);
  const extras = active.filter((t) => t.extra && (isLong(t) || isCorner(t))).sort((a, b) => Number(isCorner(a)) - Number(isCorner(b)) || byOdds(a, b));
  // Cornere
  const cActive = active.filter((t) => isCorner(t) && !t.extra && !t.test);
  const c10Other = cActive.filter((t) => t.variant === '10').sort(byKick);
  const c50 = cActive.filter((t) => t.variant === '50').sort(byKick);
  const cBig = cActive.filter((t) => !cornerDay(t)).sort(byOdds);
  // Test: în joc din tablou; rezultatele direct din istoric (tabloul zilei nu păstrează biletele Test decontate din zilele trecute)
  const testTix = active.filter((t) => t.test && (isLong(t) || isCorner(t)));
  const testDone = (history.data ?? []).filter((t) => t.test && finished(t) && afterReset(t)).sort(byNewest);
  // Ale mele
  const myActive = active.filter((t) => t.kind !== 'acca_super' && !isCorner(t) && mine(t)).sort(byKick);
  // Istoric: toate biletele încheiate (Variante în plus / Test doar dacă sunt pornite)
  const done = all.filter((t) => finished(t) && !shownTop.has(String(t.id)) && (!t.extra || showExtra) && (!t.test || showTest)).sort(byNewest);

  const busy = loading || history.loading;
  const focusT = focus ? (all.find((t) => String(t.id) === focus) ?? testDone.find((t) => String(t.id) === focus)) : undefined;
  const autoTab: Tab = !focusT ? 'top'
    : focusT.test ? 'test'
    : finished(focusT) && !shownTop.has(focus) ? 'istoric'
    : isCorner(focusT) ? 'cornere'
    : mine(focusT) && focusT.kind !== 'acca_super' ? 'mele' : 'robot';
  const tab: Tab = tabParam && TABS.includes(tabParam) ? tabParam : autoTab;
  const setTab = (t: Tab) => { const p = new URLSearchParams(params); p.set('fila', t); p.delete('bilet'); setParams(p, { replace: true }); };
  useEffect(() => {
    // Fila Istoric își derulează singură biletul cerut (are paginare și filtre).
    if (!focus || busy || tab === 'istoric') return;
    document.getElementById(`bilet-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focus, busy, tab]);

  const ts = track.data?.today_short;
  const tl = track.data?.last ?? [];
  const cl = ctrack.data?.last ?? [];
  const ctier = (v: string) => ctrack.data?.tiers.find((x) => x.variant === v) ?? null;
  const cBigAgg = sumAgg((ctrack.data?.tiers ?? []).filter((x) => x.variant !== '10' && x.variant !== '50'));
  const robotLive = todayShort.filter((t) => !finished(t)).length + shortOther.length + mids.length + longs.length;
  const cornerLive = todayC10.filter((t) => !finished(t)).length + cActive.length;
  const n = (x: number) => (busy ? '…' : x);

  const tabs: { value: Tab; label: string; icon: ReactNode; n?: number }[] = [
    { value: 'top', label: 'Top azi', icon: <Trophy className="h-[18px] w-[18px]" /> },
    { value: 'robot', label: 'Robot', icon: <Bot className="h-[18px] w-[18px]" />, n: robotLive },
    { value: 'cornere', label: 'Cornere', icon: <Flag className="h-[18px] w-[18px]" />, n: cornerLive },
    ...(showTest || testTix.length || tab === 'test' ? [{ value: 'test' as Tab, label: 'Test', icon: <FlaskConical className="h-[18px] w-[18px]" />, n: testTix.length }] : []),
    { value: 'claude', label: 'Claude', icon: <Brain className="h-[18px] w-[18px]" /> },
    { value: 'muse', label: 'Muse', icon: <Sparkles className="h-[18px] w-[18px]" /> },
    ...(myActive.length || tab === 'mele' ? [{ value: 'mele' as Tab, label: 'Ale mele', icon: <TicketIcon className="h-[18px] w-[18px]" />, n: myActive.length }] : []),
    { value: 'istoric', label: 'Istoric', icon: <History className="h-[18px] w-[18px]" />, n: historyFull.data ? done.length : undefined },
  ];
  const dateLabel = new Date().toLocaleDateString('ro-RO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Bucharest' });

  return (
    <div className="product-corners space-y-5">
      <section className="tk-hero fade-up" aria-label="Bilete">
        <div className="tk-hero-glow" aria-hidden />
        <div className="relative flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="eyebrow capitalize">{dateLabel}</div>
            <h1 className="font-display text-[28px] font-black leading-none tracking-tight">Bilete</h1>
          </div>
          <span className="tk-live"><span className="tk-live-dot" />{busy ? '…' : robotLive + cornerLive + testTix.length + myActive.length} în joc</span>
        </div>
        <div className="relative mt-3 rounded-2xl bg-background/35 px-3 py-2.5">
          <BudgetBar compact />
        </div>
      </section>

      <nav className="filter-bar sticky top-0 z-20 -mx-4 px-4 py-2" aria-label="File bilete">
        <div className="scrollbar-none -mx-1 overflow-x-auto px-1">
          <div className="tk-tabs" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(56px, 1fr))` }}>
            {tabs.map((t) => (
              <button key={t.value} type="button" aria-pressed={tab === t.value} onClick={() => setTab(t.value)} className={cn('tk-tab press px-1', tab === t.value && 'tk-tab-on')}>
                {tab === t.value && <span aria-hidden className="seg-thumb tk-tab-thumb" />}
                <span className="relative flex items-center gap-1">{t.icon}{t.n != null && <span className="num text-[11px] font-black opacity-80">{busy ? '' : t.n}</span>}</span>
                <span className="relative whitespace-nowrap text-[11px] font-bold">{t.label}</span>
              </button>
            ))}
          </div>
        </div>
      </nav>

      {tab === 'top' && <TopTab />}

      {tab === 'robot' && (
        <div className="space-y-6">
          <Summary
            items={[{ k: 'În joc', v: n(robotLive) }, ...aggItems(track.data?.all), { k: 'Selecții ✓', v: legPctOf(track.data?.leg_hit), title: 'Cât la sută din selecțiile biletelor au intrat' }]}
            note="Profit = cât ai fi câștigat (sau pierdut) punând aceeași miză pe fiecare bilet terminat." />
          <Group icon={<Target className="h-5 w-5" />} tone="glow-1" title="Azi · cotă ~10" count={busy ? undefined : todayShort.filter((t) => !finished(t)).length}
            agg={track.data?.short} last={tl.filter((x) => x.variant === 's10')}
            sub="Biletul principal al zilei: 1–4 bilete din meciurile de azi, cotă între 10 și 24. Iese cam 1 din 8.">
            <Heroes list={todayShort} busy={busy} label="Cotă ~10"
              empty={<Empty title="Azi fără bilet de ~10" icon={<TicketIcon className="h-8 w-8" />}>
                {ts && ts.made === 0
                  ? `${ts.matches === 0 ? 'Nu e niciun meci de cluburi' : `Doar ${ts.matches} ${ts.matches === 1 ? 'meci' : 'meciuri'} de cluburi`} cu piețe recomandate între 10 și 24. Nu forțăm biletul; mâine e din nou.`
                  : 'Biletele de ~10 (până la 4 pe zi) apar aici după rularea de dimineață a Robotului.'}
              </Empty>} />
          </Group>
          {shortOther.length > 0 && (
            <Group icon={<Target className="h-5 w-5" />} tone="glow-1" title="Cotă ~10 · alte zile" count={shortOther.length} sub="Bilete de ~10 făcute în zilele trecute, încă în joc.">
              <Rows list={shortOther} busy={false} empty="" title={rowTitle} />
            </Group>
          )}
          <Group icon={<Dices className="h-5 w-5" />} tone="glow-2" title="Cotă ~50" count={busy ? undefined : mids.length}
            agg={track.data?.mid} last={tl.filter((x) => x.variant === 's50')}
            sub="2–3 pe zi, din meciurile următoarelor 48 de ore, cu SuperBonus. Iese cam 1 din 60.">
            <Rows list={mids} busy={busy} title={rowTitle} empty="Niciun bilet de ~50 în joc. Robotul face 2–3 pe zi, din meciurile următoarelor 48 de ore, cu selecții diferite între ele." />
          </Group>
          <Group icon={<Rocket className="h-5 w-5" />} tone="glow-3" title="Bilete mari" count={busy ? undefined : longs.length}
            agg={track.data?.long} last={tl.filter((x) => x.variant !== 's10' && x.variant !== 's50')}
            sub={<>🎟️ <b className="text-warn">Doar de distracție</b>: cote de la 100 la 10.000, ies foarte rar. Când se termină unul, Robotul face altul.</>}>
            <Ladder tickets={longs} slots={[['s100', 2], ['s500', 1], ['s1000', 1], ['s10000', 1]]} label={bigLbl} />
            <Rows list={longs} busy={busy} title={rowTitle} empty="Niciun bilet mare în joc. Robotul ține 2 × 100+, 1 × 500+, 1 × 1.000+ și 1 × 10.000+; unul terminat se înlocuiește la următoarea rulare." />
          </Group>
          {(extras.length > 0 || showExtra) && <ExtraSet on={showExtra} tickets={extras} superAgg={track.data?.extra} cornerAgg={ctrack.data?.extra} />}
          <Fold title="Cum merg (statistici)" sub="Câștigate pe tipuri, selecții intrate, ratări la limită, verificarea regulilor">
            <TrackStats d={track.data} />
            <RuleCheck d={rules.data} />
          </Fold>
        </div>
      )}

      {tab === 'cornere' && (
        <div className="space-y-6">
          <Summary
            items={[{ k: 'În joc', v: n(cornerLive) }, ...aggItems(ctrack.data?.all), { k: 'Selecții ✓', v: legPctOf(ctrack.data?.leg_hit), title: 'Cât la sută din selecțiile de cornere au intrat' }]}
            note="Fiecare selecție e „Peste 0.5 goluri + Peste 7.5 cornere” (6.5 dacă nu ajung meciurile), de la cota 1.35, ca să intre la SuperBonus." />
          <Group icon={<Flag className="h-5 w-5" />} tone="win" title="Azi · cornere ~10" count={busy ? undefined : todayC10.filter((t) => !finished(t)).length}
            agg={ctier('10')} last={cl.filter((x) => x.variant === '10')}
            sub="1–2 bilete pe zi, doar din meciurile de azi.">
            <Heroes list={todayC10} busy={busy} label="Cornere ~10"
              empty={<p className="card px-4 py-3 text-[12px] text-muted-foreground">Azi încă fără bilet de cornere ~10. Apare după rularea Robotului, dacă sunt destule meciuri de azi cu combinația în ofertă.</p>} />
          </Group>
          {c10Other.length > 0 && (
            <Group icon={<Flag className="h-5 w-5" />} tone="win" title="Cornere ~10 · alte zile" count={c10Other.length} sub="Bilete de cornere ~10 din zilele trecute, încă în joc.">
              <Rows list={c10Other} busy={false} empty="" />
            </Group>
          )}
          <Group icon={<Dices className="h-5 w-5" />} tone="glow-2" title="Cornere ~50" count={busy ? undefined : c50.length}
            agg={ctier('50')} last={cl.filter((x) => x.variant === '50')}
            sub="2–3 pe zi, din meciurile următoarelor 48 de ore.">
            <Rows list={c50} busy={busy} empty="Niciun bilet de cornere ~50 în joc. Robotul face 2–3 pe zi, din meciurile următoarelor 48 de ore." />
          </Group>
          <Group icon={<Rocket className="h-5 w-5" />} tone="warn" title="Cornere mari" count={busy ? undefined : cBig.length}
            agg={cBigAgg} last={cl.filter((x) => x.variant !== '10' && x.variant !== '50')}
            sub={<>🎟️ <b className="text-warn">Doar de distracție</b>: cote de la 100 la 10.000, ies foarte rar. Când se termină unul, Robotul face altul.</>}>
            <Ladder tickets={cBig} slots={[['100', 2], ['500', 1], ['1000', 1], ['10000', 1]]} label={bigLbl} />
            <Rows list={cBig} busy={busy} empty="Niciun bilet mare de cornere în joc. Robotul ține 2 × 100+, 1 × 500+, 1 × 1.000+ și 1 × 10.000+." />
          </Group>
          <Fold title="Cum merg (statistici)" sub="Câștigate pe praguri, selecții intrate, ratări la limită">
            <CornerTrack d={ctrack.data} />
          </Fold>
        </div>
      )}

      {tab === 'test' && <TestTab tickets={testTix} done={testDone} track={track.data} ctrack={ctrack.data} busy={busy} focusId={focus || undefined} />}

      {tab === 'claude' && <ClaudeTab />}
      {tab === 'muse' && <MuseTab />}

      {tab === 'mele' && (
        <div className="space-y-6">
          <Summary items={[
            { k: 'În joc', v: n(myActive.length) },
            { k: 'Terminate', v: n(done.filter((t) => mine(t) && t.kind !== 'acca_super' && !isCorner(t)).length) },
            { k: 'Câștigate', v: n(done.filter((t) => mine(t) && t.kind !== 'acca_super' && !isCorner(t) && t.status === 'won').length), tone: 'text-win' },
          ]} note="Biletele tale (din „Îl joc” sau din generator). Cele terminate sunt în Istoric." />
          <Group icon={<TicketIcon className="h-5 w-5" />} tone="info" title="Ale mele" count={myActive.length} sub="Biletele tale încă în joc.">
            <Rows list={myActive} busy={busy} empty="Niciun bilet al tău în joc." />
          </Group>
        </div>
      )}

      {tab === 'istoric' && <HistoryTab done={done} busy={busy} focusId={focus || undefined} />}
    </div>
  );
}
