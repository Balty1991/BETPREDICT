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
export function TrackStats({ d }: { d?: TrackDoc | null }) {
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

/** Urmărirea rubricii Cornere: bilete câștigate din terminate, pe praguri, selecții intrate, ultimele rezultate. */
export function CornerTrack({ d }: { d?: CornerDoc | null }) {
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
