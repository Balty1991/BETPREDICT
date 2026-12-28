import { useState } from 'react';
import { Trophy } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { Empty, Loading } from '@/components/kit';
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

/** Fila „Top azi”: cele 3 bilete ale zilei cu cea mai mare șansă corectată (unul pe tip), apoi restul clasate. */
export function TopTab() {
  const { data, loading } = useAsync(() => getJSON<TopDoc>('api/stats/top_today.json'), []);
  const [more, setMore] = useState(10);
  if (loading) return <Loading />;
  if (!data || (!data.top.length && !data.rest.length)) {
    return <Empty title="Încă niciun bilet azi" icon={<Trophy className="h-8 w-8" />}>Topul apare după prima rulare a Robotului de azi.</Empty>;
  }
  const b = data.backtest;
  const name = (l: string) => l.replace(/^Test · Test /, 'Test · ').replace(' +EV', '');
  const lead = (n: number) => <span className="nv-rank num" aria-label={`Locul ${n}`}>{n}</span>;
  return (
    <div className="space-y-5">
      <section>
        <Head title="Primele 3" help={<>
          <p>Dacă vrei să joci puține bilete, astea sunt primele. Ordinea: șansa biletului, corectată după cât de des a ieșit tipul lui până ieri; cel mult un bilet din fiecare tip. Din 28 decembrie intră și biletele SuperAvantaj și Claude.</p>
          <p><b>„1 leu valorează”</b>: cât se întoarce în medie din 1 leu, cu SuperBonus, după marja măsurată pe 2.000 de meciuri Superbet. Cu cât sunt mai puține selecții, cu atât pierzi mai puțin.</p>
          <p>Pe ultimele {b.days} zile: {b.top_won} din {b.top_n} bilete din top au ieșit, cel puțin unul în {b.days_with_win} zile. Rezultatul la miză egală: {Math.round(b.roi_top * 100)}%, față de {Math.round(b.roi_all * 100)}% dacă jucai toate biletele.</p>
          <p>Regula e aleasă pe aceleași zile, deci e o ipoteză: marja casei rămâne pe fiecare bilet.</p>
          {data.top.map((x) => <p key={x.id}><b>{x.rank}. {name(x.label)}</b>: {why(x)}.</p>)}
        </>} />
        <div className="space-y-2">{data.top.map((x) => <TicketRow key={x.id} t={x.ticket} lead={lead(x.rank)} title={name(x.label)} />)}</div>
      </section>

      {data.rest.length > 0 && (
        <More title="Restul biletelor de azi" hint={`${data.rest.length} bilete, în ordinea șansei`}>
          <div className="space-y-2">
            {data.rest.slice(0, more).map((x) => <TicketRow key={x.id} t={x.ticket} lead={lead(x.rank)} title={name(x.label)} />)}
          </div>
          {data.rest.length > more && <button type="button" className="btn btn-outline mt-2 w-full" onClick={() => setMore(more + 20)}>Mai multe ({data.rest.length - more})</button>}
        </More>
      )}
    </div>
  );
}
