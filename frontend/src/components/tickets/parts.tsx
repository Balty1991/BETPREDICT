import type { CSSProperties, ReactNode } from 'react';
import { BarChart3, Trophy } from 'lucide-react';
import { TicketList } from '@/components/TicketCard';
import { Help, More, NavRow } from '@/components/nova/ui';
import { Skeleton } from '@/components/kit';
import type { SectionId } from '@/lib/sections';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';
import type { Agg, Last, Tone } from './shared';

/** Piesele de bază ale filelor din pagina Bilete: rezumatul filei, rubrica, listele, scara biletelor mari, blocul pliat. */

/** O rubrică: titlu, câte sunt în joc, cât a câștigat până acum; „ce e asta” stă la „?”. */
export function Group({ icon, title, count, sub, tone = 'primary', agg, right, children }: { icon: ReactNode; title: string; count?: number; sub?: ReactNode; tone?: Tone; agg?: Agg | null; last?: Last[]; right?: ReactNode; children?: ReactNode }) {
  return (
    <section className="nv-group" aria-label={title} style={{ '--acc': `var(--${tone})` } as CSSProperties}>
      <div className="nv-head">
        <span className="nv-head-i" aria-hidden>{icon}</span>
        <h2>{title}{count != null && <span className="nv-n num">{count}</span>}</h2>
        {right}
        {sub && <Help title={title}><p>{sub}</p></Help>}
      </div>
      {agg && agg.n > 0 && <p className="nv-group-s">{agg.won ? <>Au ieșit <b className="num">{agg.won} din {agg.n}</b> până acum</> : <>Din <b className="num">{agg.n}</b> terminate n-a ieșit niciunul încă</>}</p>}
      {children}
    </section>
  );
}

/** Scara biletelor mari: pe fiecare țintă, câte sunt în joc din câte ține Robotul. */
export function Ladder({ tickets, slots, label }: { tickets: Ticket[]; slots: [string, number][]; label: (v: string) => string }) {
  return (
    <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${slots.length}, minmax(0, 1fr))` }} aria-label="Bilete mari în joc pe țintă">
      {slots.map(([v, n]) => {
        const have = Math.min(n, tickets.filter((t) => String(t.variant) === v).length);
        return (
          <div key={v} className={cn('relative overflow-hidden rounded-2xl px-1.5 pb-2 pt-1.5 text-center', have ? 'ladder-on' : 'ladder-off')}>
            <div className="num truncate text-[13px] font-black leading-tight">{label(v)}</div>
            <div className="mt-1 flex justify-center gap-0.5">
              {Array.from({ length: n }, (_, k) => <span key={k} className={cn('h-1.5 w-2.5 rounded-full', k < have ? 'bg-[hsl(var(--acc))]' : 'bg-muted')} />)}
            </div>
            <div className="num mt-1 text-[10px] font-bold text-muted-foreground">{have}/{n}</div>
          </div>
        );
      })}
    </div>
  );
}

export function Rows({ list, busy, empty, title, spot }: { /** primul bilet care se mai poate pune, în cardul mare */ spot?: boolean; list: Ticket[]; busy: boolean; empty: ReactNode; title?: (t: Ticket) => string | undefined }) {
  if (busy) return <Skeleton className="h-28 w-full rounded-2xl" />;
  if (!list.length) return <p className="nv-none">{empty}</p>;
  return <div className="tk-stack"><TicketList list={list} title={title} spot={spot} /></div>;
}

export function Heroes({ list, busy, label, empty }: { list: Ticket[]; busy: boolean; label: string; empty: ReactNode }) {
  if (busy) return <Skeleton className="h-40 w-full rounded-3xl" />;
  if (!list.length) return <>{empty}</>;
  return <div className="tk-stack"><TicketList list={list} hero spot title={(_, i) => (list.length > 1 ? `${label} · ${i + 1}` : label)} /></div>;
}

/** Bloc pliat: conținutul apare la atingere. */
export function Fold({ title, sub, icon, open, children }: { title: string; sub?: ReactNode; icon?: ReactNode; open?: boolean; children: ReactNode }) {
  return <More title={title} hint={sub} icon={icon ?? <BarChart3 className="h-4 w-4" />} open={open}>{children}</More>;
}

/** Întrerupător mic (pornit / oprit). */
export function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', on ? 'bg-[hsl(var(--acc,var(--primary)))]' : 'bg-muted')}>
      <span className={cn('absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all', on ? 'left-[22px]' : 'left-0.5')} />
    </button>
  );
}

/** Drumul din rubrică spre cifrele și biletele ei câștigate. */
export function StatsLink({ id }: { id: SectionId }) {
  return <div className="nv-list"><NavRow to={`/statistici?rubrica=${id}`} mark={<span className="nv-ico nv-ico-win"><Trophy /></span>} name="Câștigate și statistici" hint="Biletele ieșite și cifrele rubricii" /></div>;
}
