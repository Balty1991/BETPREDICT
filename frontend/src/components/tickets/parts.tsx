import type { CSSProperties, ReactNode } from 'react';
import { BarChart3, ChevronDown } from 'lucide-react';
import { HeroTicket, TicketRow } from '@/components/TicketCard';
import { Skeleton } from '@/components/kit';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';
import { pct, type Agg, type Last, type Tone } from './shared';

/** Piesele de bază ale filelor din pagina Bilete: rezumatul filei, rubrica, listele, scara biletelor mari, blocul pliat. */

/** Rezultatele recente ca bile ✓ / ×, cele mai noi la dreapta. */
export function Dots({ last, max = 8 }: { last: Last[]; max?: number }) {
  if (!last.length) return null;
  return (
    <div className="flex shrink-0 items-center gap-[3px]" aria-label="Ultimele rezultate">
      {last.slice(-max).map((x, i) => (
        <span key={i} title={`${x.day} · cotă ${x.odds}`}
          className={cn('flex h-4 w-4 items-center justify-center rounded-full text-[8px] font-black text-white', x.status === 'won' ? 'bg-[hsl(var(--win))]' : 'bg-[hsl(var(--loss)/0.85)]')}>
          {x.status === 'won' ? '✓' : '×'}
        </span>
      ))}
    </div>
  );
}

/** Rândul de rezumat al unei file: câteva cifre pe o singură linie (în joc, câștigate, profit…). */
export function Summary({ items, note, right }: { items: { k: string; v: ReactNode; tone?: string; title?: string }[]; note?: ReactNode; right?: ReactNode }) {
  return (
    <section className="card fade-up px-3 py-2.5" aria-label="Rezumat">
      <div className="flex items-center gap-2">
        <div className="grid min-w-0 flex-1 gap-1.5" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
          {items.map((x) => (
            <div key={x.k} className="min-w-0" title={x.title}>
              <div className={cn('num truncate text-[17px] font-black leading-tight', x.tone)}>{x.v}</div>
              <div className="truncate text-[9.5px] font-bold uppercase tracking-wider text-muted-foreground">{x.k}</div>
            </div>
          ))}
        </div>
        {right}
      </div>
      {note && <p className="mt-1.5 text-[10.5px] leading-snug text-muted-foreground">{note}</p>}
    </section>
  );
}

/** Cifrele uzuale ale unei familii de bilete, pentru Summary: câștigate din terminate și profitul la miză egală. */
export const aggItems = (a?: Agg | null) => [
  { k: 'Câștigate', v: a ? <>{a.won}<span className="text-[11px] font-bold text-muted-foreground">/{a.n}</span></> : '–', tone: a?.won ? 'text-win' : '', title: 'Bilete câștigate din cele terminate' },
  { k: 'Profit', v: pct(a?.roi), tone: a?.roi == null ? '' : a.roi >= 0 ? 'text-win' : 'text-loss', title: 'Cât ai fi câștigat sau pierdut punând aceeași miză pe fiecare bilet (ROI)' },
];

/** Un rând de statistică scurt sub titlul rubricii: câștigate din terminate, cât era de așteptat, profit, ultimele rezultate. */
function MiniStat({ a, last = [] }: { a?: Agg | null; last?: Last[] }) {
  if (!a) return null;
  return (
    <div className="relative mt-2 flex items-center justify-between gap-2 rounded-xl bg-background/40 px-2.5 py-1.5 text-[10.5px] text-muted-foreground">
      <span className="min-w-0 truncate">
        {a.n ? <>
          <b className={cn('num', a.won ? 'text-win' : 'text-foreground')}>{a.won}</b> din <b className="num text-foreground">{a.n}</b> câștigate · așteptat <span className="num">{a.expected.toFixed(1)}</span> · profit <b className={cn('num', a.roi == null ? '' : a.roi >= 0 ? 'text-win' : 'text-loss')}>{pct(a.roi)}</b>
        </> : 'Niciun bilet terminat încă'}
      </span>
      <Dots last={last} max={6} />
    </div>
  );
}

/** O rubrică: titlu, câte sunt în joc, o propoziție „ce e asta”, opțional un rând de statistică; apoi biletele. */
export function Group({ icon, title, count, sub, tone = 'primary', agg, last, right, children }: { icon: ReactNode; title: string; count?: number; sub?: ReactNode; tone?: Tone; agg?: Agg | null; last?: Last[]; right?: ReactNode; children?: ReactNode }) {
  return (
    <section className="fade-up space-y-2.5" aria-label={title} style={{ '--acc': `var(--${tone})` } as CSSProperties}>
      <div className="sec-head">
        <div className="relative flex items-center gap-3">
          <span className="sec-icon">{icon}</span>
          <div className="min-w-0 flex-1 leading-tight">
            <h2 className="font-display flex flex-wrap items-center gap-x-2 text-[16px] font-black">{title}
              {count != null && <span className="whitespace-nowrap rounded-full bg-[hsl(var(--acc)/0.18)] px-2 py-px text-[11px] font-bold text-[hsl(var(--acc))]"><b className="num">{count}</b> în joc</span>}</h2>
            {sub && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{sub}</p>}
          </div>
          {right}
        </div>
        <MiniStat a={agg} last={last} />
      </div>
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

export function Rows({ list, busy, empty, title }: { list: Ticket[]; busy: boolean; empty: ReactNode; title?: (t: Ticket) => string | undefined }) {
  if (busy) return <Skeleton className="h-28 w-full rounded-2xl" />;
  if (!list.length) return <p className="card px-4 py-3 text-[12px] leading-snug text-muted-foreground">{empty}</p>;
  return <div className="stagger space-y-2">{list.map((t) => <TicketRow key={t.id} t={t} title={title?.(t)} />)}</div>;
}

export function Heroes({ list, busy, label, empty }: { list: Ticket[]; busy: boolean; label: string; empty: ReactNode }) {
  if (busy) return <Skeleton className="h-96 w-full rounded-3xl" />;
  if (!list.length) return <>{empty}</>;
  return <div className="stagger space-y-4">{list.map((t, i) => <HeroTicket key={t.id} t={t} eyebrow={`${label} · ${i + 1} din ${list.length}`} />)}</div>;
}

/** Blocul pliat de la finalul filei („Cum merg”) sau o rubrică secundară strânsă. */
export function Fold({ title, sub, icon, open, children }: { title: string; sub?: ReactNode; icon?: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details className="group fade-up" open={open}>
      <summary className="card press flex cursor-pointer list-none items-center gap-3 px-4 py-3">
        <span className="text-primary">{icon ?? <BarChart3 className="h-4 w-4" />}</span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[13px] font-extrabold">{title}</span>
          {sub && <span className="mt-0.5 block text-[11px] text-muted-foreground">{sub}</span>}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="mt-3 space-y-3">{children}</div>
    </details>
  );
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
