import { ChevronRight, TrendingDown } from 'lucide-react';
import { Link } from 'react-router';
import { legChanges, useLegWatch, type LegChange } from '@/lib/legWatch';
import { useNow } from '@/lib/hooks';
import { useStore } from '@/lib/store';
import { odds as fo } from '@/lib/format';
import { plainPick } from '@/lib/markets';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

const pc = (x: number) => `${Math.round(x * 100)}%`;
function Line({ c }: { c: LegChange }) {
  const l = c.leg;
  return (
    <li>
      <b>{l.home} – {l.away}</b>: {plainPick(l.market, l.line, l.selection, l.label)}. Șansa a scăzut de la <b className="num">{pc(c.was)}</b> la <b className="num">{pc(c.now)}</b> (cota {fo(Number(l.odds))} → {fo(c.odds)}).
      {c.out.length > 0 && <> {c.out.length === 1 ? 'Lipsește' : 'Lipsesc'} {c.out.join(', ')}.</>}
    </li>
  );
}

/** Pe biletul jucat: ce șanse au scăzut mult de când l-ai pus. */
export function LegChangesBox({ t, now, className }: { t: Ticket; now: number; className?: string }) {
  const xs = legChanges(t, useLegWatch(), now);
  if (!xs.length) return null;
  return (
    <div className={cn('flex items-start gap-2 rounded-xl bg-warn px-3 py-2 text-warn', className)}>
      <TrendingDown className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0 text-[12.5px] leading-snug">
        <b className="block text-[13px]">S-a schimbat ceva</b>
        <ul className="space-y-1 text-foreground/85">{xs.map((c) => <Line key={`${c.leg.match_id}-${c.leg.selection}`} c={c} />)}</ul>
        <p className="mt-1 text-foreground/70">Cota ta rămâne cea prinsă. Dacă ai cash-out, compară suma cu ce poți câștiga.</p>
      </div>
    </div>
  );
}

/** Pe Acasă: apare doar când s-a schimbat ceva la un bilet jucat. */
export function MyChanges() {
  const mine = useStore((s) => s.myTickets), now = useNow(), doc = useLegWatch(mine.length > 0);
  const hit = mine.map((t) => ({ t, xs: legChanges(t, doc, now) })).filter((x) => x.xs.length);
  if (!hit.length) return null;
  return (
    <section aria-label="S-a schimbat ceva la biletele tale" className="space-y-2">
      {hit.slice(0, 3).map(({ t, xs }) => (
        <Link key={String(t.id)} to={`/bilete?bilet=${t.id}`} className="flex items-start gap-3 rounded-2xl bg-warn px-4 py-3 text-warn">
          <TrendingDown className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1 text-[13.5px] leading-snug">
            <b className="block text-[15px]">S-a schimbat ceva la biletul tău de {fo(t.total_odds)}</b>
            <ul className="mt-0.5 space-y-1 text-foreground/85">{xs.slice(0, 3).map((c) => <Line key={`${c.leg.match_id}-${c.leg.selection}`} c={c} />)}</ul>
          </div>
          <ChevronRight className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
        </Link>
      ))}
      {hit.length > 3 && <p className="text-center text-[13px] text-muted-foreground">și la încă {hit.length - 3}</p>}
    </section>
  );
}
