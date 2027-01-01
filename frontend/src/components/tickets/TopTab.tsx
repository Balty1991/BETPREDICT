import { useState } from 'react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { useTicketLimit } from '@/lib/counts';
import { PlanToday } from './PlanToday';
import { Loading } from '@/components/kit';
import { TicketRow } from '@/components/TicketCard';
import { More } from '@/components/nova/ui';
import type { Ticket } from '@/lib/types';

interface TopItem {
  rank: number; id: number; type: string; label: string; score: number; p_ticket: number; factor: number;
  type_won: number; type_expected: number; legs: number; ticket: Ticket;
}
interface TopDoc {
  date: string; rule: string; top: TopItem[]; rest: TopItem[];
  backtest: { days: number; top_won: number; top_n: number; days_with_win: number; roi_top: number; roi_all: number; note: string };
}

/** Fila „Ce joc azi”: lista scurtă și progresul ei; toate celelalte bilete ale zilei stau pliate la sfârșit. */
export function TopTab() {
  const { data, loading } = useAsync(() => getJSON<TopDoc>('api/stats/top_today.json'), []);
  const [more, setMore] = useState(10);
  const limit = useTicketLimit();
  if (loading || limit.loading) return <Loading />;
  // doar biletele alese în Setări; locurile se numără din nou
  const top = (data?.top ?? []).filter(limit.show).map((x, i) => ({ ...x, rank: i + 1 }));
  const rest = (data?.rest ?? []).filter(limit.show).map((x, i) => ({ ...x, rank: top.length + i + 1 }));
  if (!data || (!top.length && !rest.length)) return <PlanToday />;
  const b = data.backtest;
  const name = (l: string) => l.replace(/^Test · Test /, 'Test · ').replace(' +EV', '');
  const lead = (n: number) => <span className="nv-rank num" aria-label={`Locul ${n}`}>{n}</span>;
  const list = [...top, ...rest];
  return (
    <div className="space-y-6">
      <PlanToday />
      <div className="nv-list">
        <More title="Alte bilete de azi" hint="Nu fac parte din listă. În ordinea șansei.">
          <div className="nv-prose mb-3">
            <p>Contează doar șansa, corectată după cât de des a ieșit tipul biletului până ieri. Pe ultimele {b.days} zile au ieșit {b.top_won} din {b.top_n} bilete din primele trei.</p>
          </div>
          <div className="space-y-2">{list.slice(0, more).map((x) => <TicketRow key={x.id} t={x.ticket} lead={lead(x.rank)} title={name(x.label)} />)}</div>
          {list.length > more && <button type="button" className="btn btn-outline mt-2 w-full" onClick={() => setMore(more + 20)}>Mai multe ({list.length - more})</button>}
        </More>
      </div>
    </div>
  );
}
