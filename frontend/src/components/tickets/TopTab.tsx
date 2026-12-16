import { useState } from 'react';
import { Trophy } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { Empty, Loading } from '@/components/kit';
import { TicketCard, TicketRow } from '@/components/TicketCard';
import type { Ticket } from '@/lib/types';

interface TopItem {
  rank: number; id: number; type: string; label: string; score: number; p_ticket: number; factor: number;
  type_won: number; type_expected: number; legs: number; ticket: Ticket;
}
interface TopDoc {
  date: string; rule: string; top: TopItem[]; rest: TopItem[];
  backtest: { days: number; top_won: number; top_n: number; days_with_win: number; roi_top: number; roi_all: number; note: string };
}

const pc = (x: number) => (x >= 0.995 ? '99%' : x >= 0.1 ? `${Math.round(x * 100)}%` : x >= 0.01 ? `${(x * 100).toFixed(1).replace('.', ',')}%` : `1 la ${Math.round(1 / Math.max(x, 1e-6)).toLocaleString('ro-RO')}`);
const why = (x: TopItem) => x.factor > 1.02 ? `tipul a ieșit mai des decât promitea (${x.type_won} câștigate, ~${x.type_expected.toFixed(1).replace('.', ',')} așteptate)`
  : x.factor < 0.98 ? `tipul a ieșit mai rar decât promitea (${x.type_won} câștigate, ~${x.type_expected.toFixed(1).replace('.', ',')} așteptate)` : 'tipul e cam cât promite';

/** Fila „Top azi”: cele 3 bilete ale zilei cu cea mai mare șansă corectată (unul pe tip), apoi restul clasate. */
export function TopTab() {
  const { data, loading } = useAsync(() => getJSON<TopDoc>('api/stats/top_today.json'), []);
  const [more, setMore] = useState(10);
  if (loading) return <Loading />;
  if (!data || (!data.top.length && !data.rest.length)) {
    return <Empty title="Încă niciun bilet azi" icon={<Trophy className="h-8 w-8" />}>Topul apare după prima rulare a Robotului de azi.</Empty>;
  }
  const b = data.backtest;
  return (
    <div className="space-y-5">
      <div className="card space-y-1.5 px-4 py-3">
        <div className="flex items-center gap-2 text-[14px] font-bold"><Trophy className="h-4 w-4 text-primary" />Top azi · {data.top.length} bilete</div>
        <p className="text-[12px] leading-snug text-muted-foreground">
          Dacă vrei să joci puține bilete, astea sunt primele (doar Robot și Cornere, fără piramide și Muse). Ordinea: șansa biletului, corectată după cât de des a ieșit tipul lui până ieri; cel mult un bilet din fiecare tip.
        </p>
        <p className="text-[11px] leading-snug text-muted-foreground">
          Pe zilele trecute ({b.days}): {b.top_won} din {b.top_n} bilete din top au ieșit, cel puțin unul în {b.days_with_win} zile din {b.days}; rezultat {Math.round(b.roi_top * 100)}% la miză egală, față de {Math.round(b.roi_all * 100)}% dacă jucai toate biletele. Regula e aleasă pe aceleași zile, deci e o ipoteză: marja casei rămâne pe fiecare bilet.
        </p>
      </div>

      <section className="space-y-3">
        {data.top.map((x) => (
          <div key={x.id} id={`bilet-${x.id}`} className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2 px-1">
              <span className="text-[13px] font-bold"><span className="num mr-1.5 text-primary">#{x.rank}</span>{x.label}</span>
              <span className="num shrink-0 text-[12px] font-bold">șansă {pc(x.score)}</span>
            </div>
            <p className="px-1 text-[11px] text-muted-foreground">{why(x)}</p>
            <TicketCard t={x.ticket} />
          </div>
        ))}
      </section>

      {data.rest.length > 0 && (
        <section className="space-y-2">
          <h2 className="px-1 text-[13px] font-bold">Restul biletelor de azi, clasate</h2>
          {data.rest.slice(0, more).map((x) => (
            <div key={x.id} className="flex items-start gap-2">
              <span className="num w-8 shrink-0 pt-3 text-right text-[12px] font-bold text-muted-foreground">#{x.rank}</span>
              <div className="min-w-0 flex-1"><TicketRow t={x.ticket} title={`${x.label} · șansă ${pc(x.score)}`} /></div>
            </div>
          ))}
          {data.rest.length > more && (
            <button type="button" className="btn btn-outline w-full" onClick={() => setMore(more + 20)}>Mai multe ({data.rest.length - more} rămase)</button>
          )}
        </section>
      )}
    </div>
  );
}
