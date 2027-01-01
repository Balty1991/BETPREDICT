import { Link } from 'react-router';
import { MyChanges } from '@/components/LegChanges';
import { SaAlarm } from '@/components/tickets/SaWatch';
import { AlertTriangle, Calculator, LineChart, Search, Trophy } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTodayBoard, useMeta } from '@/lib/hooks';
import { getJSON, useAsync } from '@/lib/fetcher';
import { loadPyramidSafe, loadTicketsHistoryLite } from '@/lib/data';
import { addDays, dayLabel, longDay, odds as fo, roDay, roTime, todayRo } from '@/lib/format';
import { TicketRow } from '@/components/TicketCard';
import { AnalystBrief } from '@/components/AnalystBrief';
import { Skeleton } from '@/components/kit';
import { afterReset, byOdds, finished, rowTitle } from '@/components/tickets/shared';
import { useHomeOrder, HomeOrderButton, type HomeSection } from '@/components/HomeOrder';
import { Head, More, NavRow, SecMark, acc } from '@/components/nova/ui';
import { PlanHero } from '@/components/nova/Hero';
import { openSearch } from '@/components/nova/SearchSheet';
import { isWeek } from '@/lib/board';
import { usePlanDay } from '@/lib/planDay';
import { useTicketLimit } from '@/lib/counts';
import type { Ticket } from '@/lib/types';

type Brief = { headline?: string; warnings?: string[] };
type Analyst = { today?: Ticket[] };

/** Un drum scurt spre o rubrică, cu cifra ei de azi. */
function Tile({ to, mark, name, value, tone }: { to: string; mark: ReactNode; name: string; value: ReactNode; tone?: string }) {
  return <Link to={to} className="nv-tile" style={tone ? acc(tone) : undefined}>{mark}<span className="nv-tile-n">{name}</span><span className="nv-tile-v">{value}</span></Link>;
}

/** Acasă: ce e de pus azi, drumurile scurte și ce e important azi. Restul se deschide la atingere. */
export default function HomePage() {
  const today = todayRo();
  const meta = useMeta();
  const board = useTodayBoard(today, false);
  const limit = useTicketLimit();
  const full = board.full.filter(limit.show);
  const loading = board.loading || limit.loading;
  const history = useAsync(loadTicketsHistoryLite, []);
  const pyr = useAsync(() => loadPyramidSafe('1.20'), []);
  const pyrSa = useAsync(() => loadPyramidSafe('sa'), []);
  const claude = useAsync(() => getJSON<Analyst>('api/claude.json').catch(() => null), []);
  const muse = useAsync(() => getJSON<Analyst>('api/muse.json').catch(() => null), []);
  const brief = useAsync(() => getJSON<Brief>('api/brief/today.json').catch(() => null), []);
  const plan = usePlanDay();
  const [order, setOrder] = useHomeOrder();

  const s10 = full.filter((t) => t.kind === 'acca_super' && t.variant === 's10').sort((a, b) => Number(finished(a)) - Number(finished(b)));
  const seen = new Set<string>();
  const long = [...full, ...(history.data ?? [])]
    .filter((t) => t.kind === 'acca_super' && t.variant !== 's10' && !t.extra && !t.test && afterReset(t) && !finished(t) && limit.show(t))
    .filter((t) => { const id = String(t.id); if (seen.has(id)) return false; seen.add(id); return true; })
    .sort(byOdds);
  const robotN = s10.filter((t) => !finished(t)).length + long.length;
  const week7 = [...new Map([...(history.data ?? []), ...full, ...(claude.data?.today ?? [])].filter((t) => isWeek(t) && !finished(t) && limit.show(t)).map((t) => [String(t.id), t])).values()].sort(byOdds);
  // Sunt până la 9 deodată: aici câte unul din fiecare fel, cel cu cele mai multe selecții intrate.
  const hits = (t: Ticket) => t.legs.filter((l) => l.result === 'won').length;
  const week1 = week7.filter((t) => !week7.some((x) => x !== t && x.kind === t.kind && x.variant === t.variant && (hits(x) > hits(t) || (hits(x) === hits(t) && week7.indexOf(x) < week7.indexOf(t)))));
  const week = addDays(today, -6);
  const won = (history.data ?? []).filter((t) => t.status === 'won' && (t.date ?? '') >= week).length;
  const cornere = full.filter((t) => t.kind === 'acca_corners' && !t.test && !t.extra && !finished(t)).length;
  const sa = new Set([...full, ...(history.data ?? [])].filter((t) => t.kind === 'acca_sa' && !finished(t) && limit.show(t)).map((t) => String(t.id))).size;
  const step = (p: typeof pyr.data) => p?.action?.step ?? (p?.run?.step != null ? p.run.step + 1 : null);
  const stepTxt = (q: typeof pyr) => (q.loading ? '…' : !q.data ? 'fără date' : q.data.today?.status === 'pick' && q.data.today.main?.status === 'won' ? `azi a intrat, urmează pasul ${(q.data.run?.step ?? 0) + 1}`
    : q.data.today?.status === 'pick' && q.data.today.main?.status === 'lost' ? 'azi a pierdut, mâine de la pasul 1'
    : q.data.today?.status === 'pick' ? `pasul ${step(q.data) ?? 1}, cotă ${fo(q.data.today.main?.total_odds ?? null)}` : 'pauză azi');
  const count = (q: { data: Analyst | null; loading: boolean }) => { const n = (q.data?.today ?? []).filter(limit.show).length; return q.loading || limit.loading ? '…' : n ? `${n} ${n === 1 ? 'bilet' : 'bilete'}` : 'fără bilete'; };
  const warnings = brief.data?.warnings ?? [];

  const blocks: Record<HomeSection, ReactNode> = {
    zile: week7.length > 0 && (
      <section key="zile">
        <Head title="Bilete pe zile" to="/bilete?fila=zile" link={week7.length > week1.length ? 'Toate' : 'Rubrica'} />
        <div className="space-y-2">{week1.map((t) => <TicketRow key={t.id} t={t} title={rowTitle(t)} />)}</div>
      </section>
    ),
    s10: s10.length > 0 && (
      <section key="s10">
        <Head title="Cotă ~10 de la Robot" to="/bilete?fila=robot" link="Toate" />
        <div className="space-y-2">{s10.map((t) => <TicketRow key={t.id} t={t} hero title="Cotă ~10" />)}</div>
      </section>
    ),
    brief: (
      <section key="brief">
        <Head title="De știut azi" />
        <SaAlarm />
        {warnings.length > 0 && <ul className="nv-notes">{warnings.slice(0, 2).map((w) => <li key={w}><AlertTriangle aria-hidden /><span>{w}</span></li>)}</ul>}
        <div className="nv-list mt-2"><More title="Analiza zilei" hint={brief.data?.headline}><AnalystBrief /></More></div>
      </section>
    ),
    pyramid: (
      <section key="pyramid">
        <Head title="Piramide" />
        <div className="nv-list">
          <NavRow to="/piramida?pista=sa" mark={<SecMark id="piramida" />} name="SuperAvantaj" hint={stepTxt(pyrSa)} />
          <NavRow to="/piramida?pista=145" mark={<SecMark id="piramida" />} name="Piramida 1,45" hint={stepTxt(pyr)} />
        </div>
      </section>
    ),
    long: (long.length > 0 || history.loading) && (
      <section key="long">
        <div className="nv-list">
          <More title="Bilete mari în joc" hint={history.loading ? 'Se încarcă…' : `${long.length} bilete, cote ${fo(long[0]?.total_odds)} – ${Math.round(long[long.length - 1]?.total_odds ?? 0).toLocaleString('ro-RO')}`}>
            <div className="space-y-2">{long.map((t) => <TicketRow key={t.id} t={t} title={rowTitle(t)} />)}</div>
          </More>
        </div>
      </section>
    ),
    bank: <div key="bank" className="nv-list"><NavRow to="/statistici?rubrica=banca" mark={<span className="nv-ico"><LineChart /></span>} name="Banca și simulare" hint="Profit pe zile și unde poate ajunge" /></div>,
  };

  return (
    <div className="nv-page">
      <header className="nv-top">
        <h1>{longDay(today).split(',')[0]}</h1>
        <p className="nv-sub">{longDay(today).split(',').slice(1).join(',').trim()}{meta.data?.generated_at ? ` · actualizat ${roDay(meta.data.generated_at) === today ? 'la' : `${dayLabel(roDay(meta.data.generated_at)).toLowerCase()},`} ${roTime(meta.data.generated_at)}` : ''}</p>
      </header>

      <button type="button" className="nv-search nv-search-btn" onClick={openSearch}><Search className="h-5 w-5 text-muted-foreground" aria-hidden /><span>Caută o echipă sau o rubrică</span></button>

      <MyChanges />
      {plan.loading ? <Skeleton className="h-52 w-full rounded-3xl" /> : (
        <PlanHero lei={plan.sum(plan.todo).toLocaleString('ro-RO', { maximumFractionDigits: 2 })} n={plan.todo.length} placed={plan.placed.length} off={!plan.d} ready={plan.isToday && !!plan.d?.today}
          before={plan.before && `${plan.beforeToday ? 'ora ' : `${dayLabel(roDay(plan.before)).toLowerCase()}, `}${roTime(plan.before)}`}
          week={plan.week.toLocaleString('ro-RO', { maximumFractionDigits: 2 })} budget={plan.d?.budget ?? null} />
      )}

      <div className="nv-list"><NavRow to="/bilete?fila=sa" mark={<SecMark id="sa" />} name="Bilete SuperAvantaj" hint={`Plătite și la 2 goluri avans${sa ? ` · ${sa} în joc` : ''}`} /></div>

      <nav className="nv-grid" aria-label="Rubrici">
        <Tile to="/bilete?fila=robot" tone="sec-robot" mark={<SecMark id="robot" size="sm" />} name="Robot" value={loading || history.loading ? '…' : robotN ? `${robotN} ${robotN === 1 ? 'bilet' : 'bilete'}` : 'vezi rubrica'} />
        <Tile to="/bilete?fila=cornere" tone="sec-cornere" mark={<SecMark id="cornere" size="sm" />} name="Cornere" value={loading ? '…' : cornere ? `${cornere} ${cornere === 1 ? 'bilet' : 'bilete'}` : 'vezi rubrica'} />
        <Tile to="/bilete?fila=claude" tone="sec-claude" mark={<SecMark id="claude" size="sm" />} name="Claude" value={count(claude)} />
        <Tile to="/bilete?fila=muse" tone="sec-muse" mark={<SecMark id="muse" size="sm" />} name="Muse" value={count(muse)} />
        <Tile to="/statistici?rubrica=castigate" mark={<span className="nv-mark nv-mark-sm"><Trophy /></span>} tone="win" name="Câștigate" value={history.loading ? '…' : history.data ? `${won} în 7 zile` : 'fără date'} />
        <Tile to="/generator" tone="sec-extra" mark={<span className="nv-mark nv-mark-sm"><Calculator /></span>} name="Generator" value="bilet propriu" />
      </nav>

      {order.map((k) => blocks[k])}

      <div className="flex justify-center"><HomeOrderButton order={order} onChange={setOrder} /></div>
    </div>
  );
}
