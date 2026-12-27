import { Link } from 'react-router';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { pct, type Agg, type CornerDoc, type Near, type NearT, type RuleDoc, type RuleRow, type TrackDoc } from './shared';

/** Statisticile din blocurile pliate „Cum merg”: urmărirea Robotului și a Cornerelor, ratările la limită, verificarea regulilor. */

const nearTitle = (t: NearT) => {
  const v = String(t.variant ?? '');
  const n = Number(v.replace(/^s/, ''));
  const tier = Number.isFinite(n) && n > 0 ? `~${n.toLocaleString('ro-RO')}` : v;
  return v.startsWith('s') ? `Cotă ${tier}` : `Cornere ${tier}`;
};

/** Biletele pierdute la limită: la o singură selecție / la două, și piața care le-a picat. */
export function NearMiss({ n, fila = 'istoric' }: { n?: Near; fila?: string }) {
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
                <Link to={`/bilete?fila=${fila}&bilet=${t.id}`} className="press flex items-center gap-2.5 rounded-xl bg-background/50 px-2.5 py-2 shadow-[inset_0_0_0_1px_hsl(var(--glass-border))]">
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

/** Urmărirea biletelor Robotului de la noul început: ~10 și lungi, ROI la miză egală, selecții intrate, ultimele rezultate. */
export function TrackStats({ d }: { d?: TrackDoc | null }) {
  if (!d?.all) return null;
  const legPct = d.leg_hit == null ? null : Math.round(d.leg_hit * 100);
  return (
    <section className="card space-y-3 p-3" aria-label="Urmărire bilete Robot">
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
    </section>
  );
}

/** Urmărirea rubricii Cornere: bilete câștigate din terminate, pe praguri, selecții intrate, ultimele rezultate. */
export function CornerTrack({ d }: { d?: CornerDoc | null }) {
  if (!d?.all) return null;
  const legPct = d.leg_hit == null ? null : Math.round(d.leg_hit * 100);
  return (
    <div className="card space-y-2.5 p-3" aria-label="Urmărire bilete cornere">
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

const RULE_ST: Record<RuleRow['status'], [string, string]> = {
  proba: ['în probă', 'bg-muted text-muted-foreground'], confirmata: ['confirmată', 'bg-[hsl(var(--win)/0.15)] text-win'],
  neclar: ['neclar încă', 'bg-amber-500/15 text-amber-600 dark:text-amber-400'], oprita: ['oprită', 'bg-[hsl(var(--loss)/0.15)] text-loss'],
};

/** Regulile de clasare adăugate pe 25.11, verificate pe meciurile jucate de atunci; cele contrazise se opresc singure (săptămânal). */
export function RuleCheck({ d }: { d?: RuleDoc | null }) {
  if (!d?.rules?.length) return null;
  return (
    <details className="card group px-3 py-2.5">
      <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-extrabold">
        <span>Verificarea regulilor</span>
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

/** Un rând de statistică pentru un set: câștigate din terminate, așteptat, ROI, câte sunt în joc. */
export function AggRow({ icon, title, a }: { icon: string; title: string; a?: Agg }) {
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
