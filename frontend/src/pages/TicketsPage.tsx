import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CalendarRange, Goal, SlidersHorizontal, Ticket as TicketIcon, Rocket, Target, Flag, Dices, Trophy } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { loadTicketsHistory, loadTicketsHistoryLite } from '@/lib/data';
import { useNow, usePersistMySettlement, useSettledTickets, useStuck, useTodayBoard } from '@/lib/hooks';
import { useStore } from '@/lib/store';
import { pickBoard } from '@/lib/board';
import { todayRo } from '@/lib/format';
import { BudgetLine } from '@/components/BudgetBar';
import { MyMoney } from '@/components/tickets/MyMoney';
import { PLAY_KINDS } from '@/lib/stake';
import { TicketRow } from '@/components/TicketCard';
import { Head, More, NavRow, PageTop, SecMark, Switcher, acc } from '@/components/nova/ui';
import { isWon, sectionOf, tally, type SectionId } from '@/lib/sections';
import { Empty } from '@/components/kit';
import { HistoryTab } from '@/components/tickets/HistoryTab';
import { NearTab } from '@/components/tickets/NearTab';
import { ClaudeTab, MuseTab } from '@/components/tickets/MuseTab';
import { TestTab } from '@/components/tickets/TestTab';
import { Robot2, isR2 } from '@/components/tickets/Robot2';
import { SaAlarm, SaWatch } from '@/components/tickets/SaWatch';
import { TopTab } from '@/components/tickets/TopTab';
import { LimitNote } from '@/components/tickets/LimitNote';
import { useTicketLimit } from '@/lib/counts';
import { ExtraSet } from '@/components/tickets/ExtraSet';
import { Group, Heroes, Ladder, Rows } from '@/components/tickets/parts';
import {
  afterReset, bigLbl, byKick, byNewest, byOdds, cornerDay, dayOf, finished, isCorner, isLong, isMid, isShort, mine, noResult, numbered, rowTitle, sumAgg,
  type CornerDoc, type TrackDoc,
} from '@/components/tickets/shared';
import type { Ticket } from '@/lib/types';

type Tab = 'top' | 'robot' | 'cornere' | 'sa' | 'zile' | 'test' | 'extra' | 'claude' | 'muse' | 'mele' | 'istoric' | 'limita';
const TABS: Tab[] = ['top', 'robot', 'cornere', 'sa', 'zile', 'test', 'extra', 'claude', 'muse', 'mele', 'istoric', 'limita'];

const byLiveThenP = (a: Ticket, b: Ticket) => Number(finished(a)) - Number(finished(b)) || (b.p_ticket ?? 0) - (a.p_ticket ?? 0);

/** Bilete: Rubrici (prima: Robot, Cornere, SuperAvantaj, Pe zile, Claude, Muse, Ale mele), Top azi, Terminate și La limită. Test și Variante în plus se deschid din Statistici. Adresele vechi (`?fila=`, `?bilet=`) merg în continuare. */
export default function TicketsPage() {
  const today = todayRo();
  const { full, map, loading } = useTodayBoard(today);
  const [params, setParams] = useSearchParams();
  const [doneN, setDoneN] = useState(10);
  const [bar, stuck] = useStuck();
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
  const limit = useTicketLimit();
  const ana = useAnalysts(limit.show);
  const showExtra = useStore((s) => !!s.settings.showExtra);
  const showTest = useStore((s) => !!s.settings.showTest);

  const todayAll = full.map((t) => map.get(t.id) ?? t);
  const robotPast = pickBoard((history.data ?? []).filter((t) => (t.date ?? '') < today));
  // biletele jucate de mine („L-am pus”, generator): dacă biletul e și în lista Robotului se păstrează o singură dată
  const myTickets = useStore((s) => s.myTickets);
  const mineLocal = useSettledTickets(myTickets).tickets;
  // rezultatele calculate se salvează în telefon: la următoarea deschidere biletele terminate nu mai apar „în joc”
  usePersistMySettlement(mineLocal, myTickets);
  // rezultatul final al serverului are întâietate: știe cornerele și SuperBonusul recalculat la selecții anulate
  const server = new Map([...todayAll, ...(history.data ?? [])].map((t) => [String(t.id), t]));
  const mineSettled = mineLocal.map((t) => { const s = t.created_by === 'user' ? undefined : server.get(String(t.id)); return s && s.status && s.status !== 'pending' ? { ...t, status: s.status, settled_odds: s.settled_odds, paid: s.paid } : t; });
  const robotIds = new Set([...todayAll, ...robotPast].map((t) => String(t.id)));
  const own = mineSettled.filter((t) => !robotIds.has(String(t.id)));
  const all = [...todayAll, ...robotPast, ...own]
    .filter((t) => (t.kind === 'acca_corners' || t.kind === 'acca_super' || t.kind === 'acca_week' || t.kind === 'acca_sa' || isR2(t) || mine(t)) && afterReset(t));

  // Robot
  const todayShort = all.filter((t) => isShort(t) && dayOf(t) === today && limit.show(t)).sort(byLiveThenP);
  const todayC10 = all.filter((t) => isCorner(t) && t.variant === '10' && !t.extra && !t.test && dayOf(t) === today && limit.show(t)).sort(byLiveThenP);
  const shownTop = new Set([...todayShort, ...todayC10].map((t) => String(t.id)));
  const active = all.filter((t) => !finished(t) && !shownTop.has(String(t.id)) && limit.show(t));
  const shortOther = active.filter(isShort).sort(byKick);
  const mids = active.filter(isMid).sort(byKick);
  const longs = active.filter((t) => isLong(t) && !t.extra && !t.test).sort(byOdds);
  const extras = active.filter((t) => t.extra && (isLong(t) || isCorner(t))).sort((a, b) => Number(isCorner(a)) - Number(isCorner(b)) || byOdds(a, b));
  const r2live = active.filter(isR2);
  // Cornere
  const cActive = active.filter((t) => isCorner(t) && !t.extra && !t.test);
  const c10Other = cActive.filter((t) => t.variant === '10').sort(byKick);
  const c50 = cActive.filter((t) => t.variant === '50').sort(byKick);
  const cBig = cActive.filter((t) => !cornerDay(t)).sort(byOdds);
  // SuperAvantaj
  const saT = active.filter((t) => t.kind === 'acca_sa').sort(byOdds);
  const saAgg = (v: string) => { const x = tally(all.filter((t) => t.kind === 'acca_sa' && t.variant === v)); return { ...x, lost: x.n - x.won }; };
  // 7 zile
  const weekT = active.filter((t) => t.kind === 'acca_week').sort(byOdds);
  // Test: în joc din tablou; rezultatele direct din istoric (tabloul zilei nu păstrează biletele Test decontate din zilele trecute)
  const testTix = all.filter((t) => !finished(t) && !shownTop.has(String(t.id)) && t.test && t.variant !== 'r43' && (isLong(t) || isCorner(t)));
  const testDone = (history.data ?? []).filter((t) => t.test && t.kind !== 'acca_sa' && finished(t) && afterReset(t)).sort(byNewest);
  // Ale mele
  const now = useNow();
  // R4-3 nu mai are rubrică (oprit pe 28.12): un bilet marcat „L-am pus” rămâne vizibil aici
  // toate biletele puse de mine, din orice rubrică, cu miza mea
  const myLeft = mineSettled.filter((t) => !finished(t)).sort(byKick);
  const myActive = myLeft.filter((t) => !noResult(t, now));
  const myLost = myLeft.filter((t) => noResult(t, now));
  const myDone = mineSettled.filter(finished).sort(byNewest);
  const myWon = myDone.filter(isWon).length;
  // Istoric: toate biletele încheiate (Variante în plus / Test doar dacă sunt pornite)
  const done = all.filter((t) => finished(t) && !shownTop.has(String(t.id)) && (!t.extra || showExtra) && (!t.test || t.kind === 'acca_sa' || showTest)).sort(byNewest);

  const busy = loading || history.loading || limit.loading;
  /** Treapta oprită din Setări dispare cu tot cu titlu, dacă n-are un bilet jucat de mine. */
  const off = (key: string, list: Ticket[]) => !list.length && limit.off(key);
  const focusT = focus ? (all.find((t) => String(t.id) === focus) ?? testDone.find((t) => String(t.id) === focus)) : undefined;
  const autoTab: Tab = !focusT ? 'robot'
    : isR2(focusT) && !finished(focusT) ? 'robot'
    : focusT.test && focusT.kind !== 'acca_sa' ? 'test'
    : finished(focusT) && !shownTop.has(focus) ? 'istoric'
    : focusT.extra ? 'extra'
    : isCorner(focusT) ? 'cornere'
    : focusT.kind === 'acca_sa' ? 'sa'
    : focusT.kind === 'acca_week' ? 'zile'
    : mine(focusT) && focusT.kind !== 'acca_super' ? 'mele' : 'robot';
  const tab: Tab = tabParam && TABS.includes(tabParam) ? tabParam : autoTab;
  const setTab = (t: Tab) => { const p = new URLSearchParams(params); p.set('fila', t); for (const k of ['bilet', 'produs', 'rezultat']) p.delete(k); setParams(p, { replace: true }); };
  useEffect(() => {
    // Fila Istoric își derulează singură biletul cerut (are paginare și filtre).
    if (!focus || busy || tab === 'istoric') return;
    document.getElementById(`bilet-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focus, busy, tab]);

  const slots = (x: [string, string][]) => x.map(([v, key]): [string, number] => [v, limit.want(key)]).filter(([, n]) => n > 0);
  const ts = track.data?.today_short;
  const tl = track.data?.last ?? [];
  const cl = ctrack.data?.last ?? [];
  const ctier = (v: string) => ctrack.data?.tiers.find((x) => x.variant === v) ?? null;
  const cBigAgg = sumAgg((ctrack.data?.tiers ?? []).filter((x) => x.variant !== '10' && x.variant !== '50'));
  const robotLive = todayShort.filter((t) => !finished(t)).length + shortOther.length + mids.length + longs.length;
  const cornerLive = todayC10.filter((t) => !finished(t)).length + cActive.length;
  const live = { robot: robotLive, cornere: cornerLive, sa: saT.length, zile: weekT.length, claude: ana.claude, muse: ana.muse, mele: myActive.length };
  const pick: SectionId[] = ['robot', 'cornere', 'sa', 'zile', 'claude', 'muse', 'mele'];
  const mode: Mode = tab === 'top' ? 'azi' : tab === 'istoric' ? 'gata' : tab === 'limita' ? 'limita' : 'rubrici';
  // biletele mele luate din celelalte rubrici sunt deja numărate acolo
  const onlyMine = myActive.filter((t) => t.created_by === 'user' || !PLAY_KINDS.has(t.kind ?? '')).length;
  const total = busy ? '…' : Object.values(live).reduce<number>((a, x) => a + (x ?? 0), 0) - myActive.length + onlyMine;

  return (
    <div className="nv-page">
      <PageTop title={tab === 'test' ? 'Test' : tab === 'extra' ? 'Variante în plus' : 'Bilete'} back={tab === 'test' || tab === 'extra' ? { to: '/statistici', label: 'Statistici' } : undefined} sub={<><b className="num text-foreground">{total}</b> în joc{tab !== 'top' && <> · <BudgetLine /></>}</>}
        right={tab !== 'test' && tab !== 'extra' && <Link to="/setari?grup=bilete" className="nv-help" aria-label="Câte bilete vrei"><SlidersHorizontal className="h-[18px] w-[18px]" aria-hidden /></Link>}
        help={<>
          <p><b>Rubrici</b>: toate biletele în joc, după cine le face.</p>
          <p><b>Ce joc azi</b>: lista scurtă de azi, cu miza fiecărui bilet, progresul ei față de modul vechi și primele trei bilete după șansă.</p>
          <p><b>Terminate</b>: tot ce s-a încheiat, câștigat sau pierdut, cu filtre și căutare după echipă.</p>
          <p><b>La limită</b>: biletele pierdute din cauza unui singur meci (din minimum 4) sau a două (din minimum 6), cu meciul care le-a stricat.</p>
          <p><b>L-am jucat altfel</b>: pe orice bilet deschis. Scoți meciurile pe care nu le-ai pus și treci cota, miza și suma luată la închidere, ca la Superbet.</p>
          <p>Pe bilet scrie dacă se mai poate pune întreg și cât plătește acum. Un meci stă pe cel mult 3 bilete ale aplicației, plus unul SuperAvantaj și unul Robot 2 (Muse și cornerele de la ~50 în sus nu intră la socoteală), ca să nu cadă toate odată.</p>
          <p>Atinge un bilet ca să-i vezi meciurile, să-l deschizi pe Superbet sau să-l marchezi „L-am pus”.</p>
        </>} />
      {tab !== 'test' && tab !== 'extra' && <div ref={bar} className={stuck ? 'nv-sticky is-stuck' : 'nv-sticky'}>
        <Switcher<Mode> label="Ce bilete vezi" value={mode} onChange={(m) => setTab(m === 'azi' ? 'top' : m === 'gata' ? 'istoric' : m === 'limita' ? 'limita' : 'robot')}
          options={[{ value: 'rubrici', label: 'Rubrici' }, { value: 'azi', label: 'Ce joc azi' }, { value: 'gata', label: 'Terminate' }, { value: 'limita', label: 'La limită' }]} />
      </div>}
      {pick.includes(tab as SectionId) && (
        <PickRow ids={pick} value={tab} onPick={(id) => setTab(id as Tab)} n={(id) => (busy ? undefined : live[id as keyof typeof live])} />
      )}

      {tab === 'top' && <TopTab />}

      {tab === 'robot' && (
        <div className="space-y-5">
          <LimitNote section="robot" shown={live.robot + r2live.length} />
          {!off('acca_super:s10', todayShort) && <Group icon={<Target className="h-5 w-5" />} tone="sec-robot" title="Azi · cotă ~10" count={busy ? undefined : todayShort.filter((t) => !finished(t)).length}
            agg={track.data?.short} last={tl.filter((x) => x.variant === 's10')}
            sub="Biletul principal al zilei: 1–4 bilete din meciurile de azi, cotă între 10 și 24. Iese cam 1 din 8.">
            <Heroes list={todayShort} busy={loading || limit.loading} label="Cotă ~10"
              empty={<Empty title="Azi fără bilet de ~10" icon={<TicketIcon className="h-8 w-8" />}>
                {ts && ts.made === 0
                  ? `${ts.matches === 0 ? 'Nu e niciun meci de cluburi' : `Doar ${ts.matches} ${ts.matches === 1 ? 'meci' : 'meciuri'} de cluburi`} cu piețe recomandate între 10 și 24. Nu forțăm biletul; mâine e din nou.`
                  : 'Biletele de ~10 (până la 4 pe zi) apar aici după rularea de dimineață a Robotului.'}
              </Empty>} />
          </Group>}
          {shortOther.length > 0 && (
            <Group icon={<Target className="h-5 w-5" />} tone="sec-robot" title="Cotă ~10 · alte zile" count={shortOther.length} sub="Bilete de ~10 făcute în zilele trecute, încă în joc.">
              <Rows list={shortOther} busy={false} empty="" title={rowTitle} />
            </Group>
          )}
          {!off('acca_super:s50', mids) && <Group icon={<Dices className="h-5 w-5" />} tone="sec-robot" title="Cotă ~50" count={busy ? undefined : mids.length}
            agg={track.data?.mid} last={tl.filter((x) => x.variant === 's50')}
            sub="2–3 pe zi, din meciurile următoarelor 48 de ore, cu SuperBonus. Iese cam 1 din 60.">
            <Rows list={mids} busy={busy} title={rowTitle} empty="Niciun bilet de ~50 în joc. Robotul face 2–3 pe zi, din meciurile următoarelor 48 de ore, cu selecții diferite între ele." />
          </Group>}
          {!(off('acca_super:s100', longs) && limit.off('acca_super:s500')) && <Group icon={<Rocket className="h-5 w-5" />} tone="sec-robot" title="Bilete mari" count={busy ? undefined : longs.length}
            agg={track.data?.long} last={tl.filter((x) => x.variant !== 's10' && x.variant !== 's50')}
            sub={<><b className="text-warn">Doar de distracție</b>: ies foarte rar. În joc e cel mult unul de 500+; altul vine după ce se termină.</>}>
            <Ladder tickets={longs.map((t) => (t.variant === 's100' ? t : { ...t, variant: 's500' }))} slots={slots([['s100', 'acca_super:s100'], ['s500', 'acca_super:s500']])} label={(v) => (v === 's500' ? '500+' : bigLbl(v))} />
            <Rows list={longs} busy={busy} title={rowTitle} empty="Niciun bilet mare în joc. Robotul ține 2 × 100+ și 1 × 500+; unul terminat se înlocuiește la următoarea rulare." />
          </Group>}
          {!(off('acca_r2:r2_10', r2live) && limit.off('acca_r2:r2_50') && limit.off('acca_r2:r2_100')) && <Robot2 live={r2live} done={(history.data ?? []).filter((t) => isR2(t) && finished(t))} busy={busy} />}
          <StatsLink id="robot" />
        </div>
      )}

      {tab === 'cornere' && (
        <div className="space-y-5">
          <LimitNote section="cornere" shown={live.cornere} />
          {!off('acca_corners:10', todayC10) && <Group icon={<Flag className="h-5 w-5" />} tone="sec-cornere" title="Azi · cornere ~10" count={busy ? undefined : todayC10.filter((t) => !finished(t)).length}
            agg={ctier('10')} last={cl.filter((x) => x.variant === '10')}
            sub="Până la 4 bilete pe zi, doar din meciurile de azi, câte ajung.">
            <Heroes list={todayC10} busy={loading || limit.loading} label="Cornere ~10"
              empty={<p className="nv-none">Azi încă fără bilet de cornere ~10. Apare după rularea Robotului, dacă sunt destule meciuri de azi cu combinația în ofertă.</p>} />
          </Group>}
          {c10Other.length > 0 && (
            <Group icon={<Flag className="h-5 w-5" />} tone="sec-cornere" title="Cornere ~10 · alte zile" count={c10Other.length} sub="Bilete de cornere ~10 din zilele trecute, încă în joc.">
              <Rows list={c10Other} busy={false} empty="" />
            </Group>
          )}
          {!off('acca_corners:50', c50) && <Group icon={<Dices className="h-5 w-5" />} tone="sec-cornere" title="Cornere ~50" count={busy ? undefined : c50.length}
            agg={ctier('50')} last={cl.filter((x) => x.variant === '50')}
            sub="Până la 3 pe zi, din meciurile următoarelor 48 de ore. Prețul e slab: 1 leu jucat valorează cam 54 de bani, deci miză mică.">
            <Rows list={c50} busy={busy} empty="Niciun bilet de cornere ~50 în joc. Robotul face până la 3 pe zi, când sunt destule meciuri cu combinația în ofertă." />
          </Group>}
          {!(off('acca_corners:100', cBig) && limit.off('acca_corners:500')) && <Group icon={<Rocket className="h-5 w-5" />} tone="sec-cornere" title="Cornere mari" count={busy ? undefined : cBig.length}
            agg={cBigAgg} last={cl.filter((x) => x.variant !== '10' && x.variant !== '50')}
            sub={<><b className="text-warn">Doar de distracție</b>: ies foarte rar, iar 1 leu jucat valorează cam 48 de bani. Când se termină unul, Robotul face altul.</>}>
            <Ladder tickets={cBig} slots={slots([['100', 'acca_corners:100'], ['500', 'acca_corners:500']])} label={bigLbl} />
            <Rows list={cBig} busy={busy} empty="Niciun bilet mare de cornere în joc. Robotul ține 2 × 100+ și 1 × 500+, când sunt destule meciuri." />
          </Group>}
          <StatsLink id="cornere" />
        </div>
      )}

      {tab === 'sa' && (
        <div className="space-y-5">
          <LimitNote section="sa" shown={live.sa} />
          {!off('acca_sa:sa10', saT.filter((t) => t.variant === 'sa10')) && <Group icon={<Goal className="h-5 w-5" />} tone="sec-sa" title="Cotă ~10" count={busy ? undefined : saT.filter((t) => t.variant === 'sa10').length} agg={saAgg('sa10')}
            sub={<>
              Doar „1” sau „2” la meciurile unde Superbet plătește pariul și dacă echipa conduce <b>oricând cu 2 goluri</b>, chiar dacă la final nu câștigă. Pariul trebuie pus înainte de meci, la „Final”, nu la Super Cota.
              La verificare, la 100 de lei jucați pe câte o selecție s-au întors cam 100, față de 96 după scorul final. Pe bilete întregi e prea devreme să știm. Dacă o selecție e salvată de cele 2 goluri, biletul se plătește fără SuperBonus.
            </>}>
            <Heroes list={saT.filter((t) => t.variant === 'sa10')} busy={busy} label="SuperAvantaj ~10"
              empty={<p className="nv-none">Niciun bilet de ~10 în joc. Robotul face unul pe zi, când sunt destule meciuri în ofertă la un preț bun.</p>} />
          </Group>}
          {!off('acca_sa:sa50', saT.filter((t) => t.variant === 'sa50')) && <Group icon={<Dices className="h-5 w-5" />} tone="sec-sa" title="Cotă ~50" count={busy ? undefined : saT.filter((t) => t.variant === 'sa50').length} agg={saAgg('sa50')}
            sub="Mereu unul în joc, din meciurile următoarelor 2–3 zile. Iese cam 1 din 60.">
            <Rows list={saT.filter((t) => t.variant === 'sa50')} busy={busy} title={rowTitle} empty="Niciun bilet de ~50 în joc. Apare când sunt destule meciuri în ofertă." />
          </Group>}
          {!off('acca_sa:sa100', saT.filter((t) => t.variant === 'sa100')) && <Group icon={<Rocket className="h-5 w-5" />} tone="sec-sa" title="Cotă ~100" count={busy ? undefined : saT.filter((t) => t.variant === 'sa100').length} agg={saAgg('sa100')}
            sub="Mereu unul în joc, din meciurile următoarelor 2–4 zile. Iese cam 1 din 130.">
            <Rows list={saT.filter((t) => t.variant === 'sa100')} busy={busy} title={rowTitle} empty="Niciun bilet de ~100 în joc. Apare când sunt destule meciuri în ofertă." />
          </Group>}
          {!off('acca_sa:sa400', saT.filter((t) => t.variant === 'sa400')) && <Group icon={<Rocket className="h-5 w-5" />} tone="sec-sa" title="Cotă ~300–500" count={busy ? undefined : saT.filter((t) => t.variant === 'sa400').length} agg={saAgg('sa400')}
            sub="Mereu unul în joc, din meciurile următoarelor 3–5 zile. Iese foarte rar: cam 1 din 400.">
            <Rows list={saT.filter((t) => t.variant === 'sa400')} busy={busy} title={rowTitle} empty="Niciun bilet de ~300–500 în joc. Apare când sunt destule meciuri în ofertă." />
          </Group>}
          <SaWatch />
          <StatsLink id="sa" />
        </div>
      )}

      {tab === 'zile' && (
        <div className="space-y-5">
          <LimitNote section="zile" shown={live.zile} />
          <SaAlarm />
          {!(off('acca_week:w1', weekT) && limit.off('acca_week:w2') && limit.off('acca_week:w3') && limit.off('acca_week:w4') && limit.off('acca_week:w5')) && <Group icon={<CalendarRange className="h-5 w-5" />} tone="sec-zile" title="Pe mai multe zile" count={busy ? undefined : weekT.length}
            sub={<>
              <b>3 zile</b>: 8–12 meciuri, cel mult 4 pe zi, cota între 50 și 95; iese cam 1 din 95. <b>7 zile</b>: 12–16 meciuri, cota între 200 și 400; iese cam 1 din 400. <b>Big win</b>: 20–24 de meciuri, două în joc: unul la cota 1.000–1.800 (iese cam 1 din 3.000) și unul la 4.000–8.000 (cam 1 din 10.000), plus 75–95% SuperBonus. Al treilea, <b>big win SuperAvantaj</b>, are 10–14 victorii plătite și la 2 goluri avans, cota 900–1.500 și iese cam 1 din 1.400, după calcul. E loterie curată.
              Toate cotele sunt de la 1,42 în sus, ca să intre la SuperBonus. Robotul ia combinația care valorează cel mai mult: piețe de goluri la preț bun și victorii din SuperAvantaj, cel mult jumătate, câte 6 meciuri pe zi cel mult. În joc stau până la două pe 3 zile, trei pe 7 zile și trei big win, cu cel mult 3 meciuri comune: când unul pierde, Robotul face altul la următoarea rulare. Joacă-le cu miză mică și mereu aceeași; un bilet pierdut e regula, nu excepția.
            </>}>
            <Rows list={weekT} busy={busy} title={numbered(weekT, rowTitle)} empty="Biletele apar la următoarea rulare a Robotului, dacă sunt destule meciuri în ofertă." />
          </Group>}
          <div className="nv-list">
            <NavRow to="/bilete?fila=claude" mark={<SecMark id="claude" size="sm" />} name="Biletele pe 7 zile ale lui Claude" hint="Până la trei, cu alte meciuri" />
            <NavRow to="/bilete?fila=istoric&produs=zile" mark={<span className="nv-ico nv-ico-sm"><CalendarRange /></span>} name="Biletele terminate" hint="Câștigate și pierdute, pe zile" />
          </div>
          <StatsLink id="zile" />
        </div>
      )}

      {tab === 'extra' && <><ExtraSet on={showExtra} tickets={extras} superAgg={track.data?.extra} cornerAgg={ctrack.data?.extra} /><StatsLink id="extra" /></>}

      {tab === 'test' && <><TestTab tickets={testTix} done={testDone} track={track.data} ctrack={ctrack.data} busy={busy} focusId={focus || undefined} /><StatsLink id="test" /></>}

      {tab === 'claude' && <><ClaudeTab /><StatsLink id="claude" /></>}
      {tab === 'muse' && <><MuseTab /><StatsLink id="muse" /></>}

      {tab === 'mele' && (
        <div className="space-y-5">
          <MyMoney tickets={mineSettled} />
          <Group icon={<TicketIcon className="h-5 w-5" />} tone="sec-mele" title="În joc" count={myActive.length} sub="Biletele marcate „L-am pus”, din orice rubrică, și cele făcute în Generator.">
            <Rows list={myActive} busy={busy} empty={<>Niciun bilet al tău în joc. Apasă „L-am pus” pe orice bilet sau fă unul în <Link to="/generator" className="font-semibold text-primary">Generator</Link>.</>} />
          </Group>
          {myDone.length > 0 && (
            <div>
              <Head title="Terminate" n={myDone.length} />
              <p className="nv-sum mb-2"><b className="num text-win">{myWon}</b> {myWon === 1 ? 'câștigat' : 'câștigate'} · le ai și la „Terminate”, pe zile</p>
              <div className="space-y-2">{myDone.slice(0, doneN).map((t) => <TicketRow key={String(t.id)} t={t} title={rowTitle(t)} />)}</div>
              {myDone.length > doneN && <button type="button" className="btn btn-outline mt-2 w-full" onClick={() => setDoneN(doneN + 15)}>Mai multe ({myDone.length - doneN})</button>}
            </div>
          )}
          {myLost.length > 0 && (
            <More title={`Fără rezultat (${myLost.length})`} hint="Lipsește rezultatul unui meci sau numărul de cornere">
              <div className="space-y-2">{myLost.map((t) => <TicketRow key={String(t.id)} t={t} title={rowTitle(t)} />)}</div>
            </More>
          )}
          <StatsLink id="mele" />
        </div>
      )}

      {tab === 'limita' && <NearTab />}
      {tab === 'istoric' && <HistoryTab done={done} mine={myDone} tests={testDone} busy={busy} focusId={focus || undefined} />}
    </div>
  );
}

type Mode = 'limita' | 'azi' | 'rubrici' | 'gata';
const countLive = (d: { today?: Ticket[]; history?: Ticket[] } | null | undefined, show: (t: Ticket) => boolean) => {
  if (!d) return undefined;
  const all = new Map([...(d.history ?? []), ...(d.today ?? [])].map((t) => [String(t.id), t]));
  return [...all.values()].filter((t) => !finished(t) && t.status !== 'partial' && show(t)).length;
};
/** Câte bilete Claude și Muse sunt în joc (fișierele lor sunt deja în cache când deschizi fila). */
function useAnalysts(show: (t: Ticket) => boolean) {
  const c = useAsync(() => getJSON<{ today?: Ticket[]; history?: Ticket[] }>('api/claude.json').catch(() => null), []);
  const m = useAsync(() => getJSON<{ today?: Ticket[]; history?: Ticket[] }>('api/muse.json').catch(() => null), []);
  return { claude: countLive(c.data, show), muse: countLive(m.data, show) };
}

/** Rubricile pe un singur rând, derulat lateral: primul bilet se vede fără să cobori. */
function PickRow({ ids, value, onPick, n }: { ids: SectionId[]; value: string; onPick: (id: SectionId) => void; n: (id: SectionId) => number | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (el && box.current) box.current.scrollTo({ left: el.offsetLeft - (box.current.clientWidth - el.offsetWidth) / 2 });
  }, [value]);
  return (
    <div className="nv-pick" role="group" aria-label="Rubrica" ref={box}>
      {ids.map((id) => {
        const sec = sectionOf(id)!, k = n(id);
        return (
          <button key={id} type="button" aria-pressed={value === id} style={acc(sec.tone)} onClick={() => onPick(id)}>
            <SecMark id={id} size="sm" />
            <span>{sec.name}</span>
            {k ? <span className="num nv-pick-n">{k}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Drumul din rubrică spre cifrele și biletele ei câștigate. */
function StatsLink({ id }: { id: SectionId }) {
  return <div className="nv-list"><NavRow to={`/statistici?rubrica=${id}`} mark={<span className="nv-ico nv-ico-win"><Trophy /></span>} name="Câștigate și statistici" hint="Biletele ieșite și cifrele rubricii" /></div>;
}
