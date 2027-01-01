import { useState } from 'react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { useTicketLimit } from '@/lib/counts';
import { PlanToday } from './PlanToday';
import { Loading } from '@/components/kit';
import { TicketRow } from '@/components/TicketCard';
import { Head, More } from '@/components/nova/ui';
import type { Ticket } from '@/lib/types';

interface TopItem {
  rank: number; id: number; type: string; label: string; score: number; p_ticket: number; factor: number;
  type_won: number; type_expected: number; legs: number; ticket: Ticket;
}
interface TopDoc {
  date: string; rule: string; top: TopItem[]; rest: TopItem[];
  backtest: { days: number; top_won: number; top_n: number; days_with_win: number; roi_top: number; roi_all: number; note: string };
}

const why = (x: TopItem) => x.factor > 1.02 ? `tipul a ieșit mai des decât promitea (${x.type_won} câștigate, ~${x.type_expected.toFixed(1).replace('.', ',')} așteptate)`
  : x.factor < 0.98 ? `tipul a ieșit mai rar decât promitea (${x.type_won} câștigate, ~${x.type_expected.toFixed(1).replace('.', ',')} așteptate)` : 'tipul e cam cât promite';

/** Fila „Ce joc azi”: lista scurtă și progresul ei, apoi cele 3 bilete ale zilei cu cea mai mare șansă corectată (unul pe tip), apoi restul clasate. */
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
  return (
    <div className="space-y-5">
      <PlanToday />
      {top.length > 0 && <section>
        <Head title="Primele 3 după șansă" help={<>
          <p>Aici contează doar șansa, nu și cât valorează biletul. Nu fac parte din lista de sus. Ordinea: șansa biletului, corectată după cât de des a ieșit tipul lui până ieri; cel mult un bilet din fiecare tip. Din 28 decembrie intră și biletele SuperAvantaj și Claude.</p>
          <p><b>„1 leu valorează”</b>: cât se întoarce în medie din 1 leu, cu SuperBonus, după marja măsurată pe 2.000 de meciuri Superbet. Cu cât sunt mai puține selecții, cu atât pierzi mai puțin.</p>
          <p>Pe ultimele {b.days} zile: {b.top_won} din {b.top_n} bilete din top au ieșit, cel puțin unul în {b.days_with_win} zile. Rezultatul la miză egală: {Math.round(b.roi_top * 100)}%, față de {Math.round(b.roi_all * 100)}% dacă jucai toate biletele.</p>
          <p>Regula e aleasă pe aceleași zile, deci e o ipoteză: marja casei rămâne pe fiecare bilet.</p>
          {top.map((x) => <p key={x.id}><b>{x.rank}. {name(x.label)}</b>: {why(x)}.</p>)}
        </>} />
        <div className="space-y-2">{top.map((x) => <TicketRow key={x.id} t={x.ticket} lead={lead(x.rank)} title={name(x.label)} />)}</div>
      </section>}

      {rest.length > 0 && (
        <More title="Restul biletelor de azi" hint={`${rest.length} bilete, în ordinea șansei`}>
          <div className="space-y-2">
            {rest.slice(0, more).map((x) => <TicketRow key={x.id} t={x.ticket} lead={lead(x.rank)} title={name(x.label)} />)}
          </div>
          {rest.length > more && <button type="button" className="btn btn-outline mt-2 w-full" onClick={() => setMore(more + 20)}>Mai multe ({rest.length - more})</button>}
        </More>
      )}
    </div>
  );
}
