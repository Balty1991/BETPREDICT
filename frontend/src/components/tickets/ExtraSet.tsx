import type { CSSProperties } from 'react';
import { Plus } from 'lucide-react';
import { TicketRow, tierLabel } from '@/components/TicketCard';
import { actions } from '@/lib/store';
import type { Ticket } from '@/lib/types';
import { Fold, Ladder, Switch } from './parts';
import { AggRow } from './stats';
import { bigLbl, byOdds, type Agg } from './shared';

/** „Variante în plus”: al doilea set de bilete mari (2 × 100+, 500+, 1.000+, 10.000+, la lungi și la cornere), pentru când ai
 *  buget mai mare. Robotul le ține mereu la zi; întrerupătorul doar le arată (și le pune în Istoric) sau le ascunde.
 *  Se deschide din Statistici → Variante în plus. */
export function ExtraSet({ on, tickets, superAgg, cornerAgg }: { on: boolean; tickets: Ticket[]; superAgg?: Agg; cornerAgg?: Agg }) {
  const longX = tickets.filter((t) => t.kind === 'acca_super').sort(byOdds);
  const cornX = tickets.filter((t) => t.kind === 'acca_corners').sort(byOdds);
  return (
    <div style={{ '--acc': 'var(--info)' } as CSSProperties}>
      <Fold title={`Variante în plus${on ? ` · ${tickets.length} în joc` : ''}`} sub="Al doilea set de bilete mari, pentru buget mai mare" icon={<Plus className="h-4 w-4" />} open>
        <div className="card flex items-center gap-3 px-4 py-3">
          <span className="min-w-0 flex-1 text-[12px] leading-snug">Arată-le aici și în Istoric</span>
          <Switch on={on} label="Variante în plus" onChange={(v) => actions.setSettings({ showExtra: v })} />
        </div>
        {on && (superAgg || cornerAgg) && (
          <div className="card divide-y divide-[hsl(var(--glass-border))] px-3">
            <AggRow icon="🚀" title="Lungi în plus" a={superAgg} />
            <AggRow icon="🚩" title="Cornere în plus" a={cornerAgg} />
          </div>
        )}
        {on && (tickets.length ? (<>
          {longX.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5"><span className="text-[12px] font-extrabold">Lungi în plus</span><span className="num text-[11px] text-muted-foreground">{longX.length} în joc</span></div>
              <Ladder tickets={longX} slots={[['s100', 2], ['s500', 1], ['s1000', 1], ['s10000', 1]]} label={bigLbl} />
              <div className="stagger space-y-2">{longX.map((t) => <TicketRow key={t.id} t={t} title={`Cotă ${tierLabel(t)}`} />)}</div>
            </div>
          )}
          {cornX.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5"><span className="text-[12px] font-extrabold">Cornere în plus</span><span className="num text-[11px] text-muted-foreground">{cornX.length} în joc</span></div>
              <Ladder tickets={cornX} slots={[['100', 2], ['500', 1], ['1000', 1], ['10000', 1]]} label={bigLbl} />
              <div className="stagger space-y-2">{cornX.map((t) => <TicketRow key={t.id} t={t} />)}</div>
            </div>
          )}
          <p className="px-0.5 text-[10.5px] leading-snug text-muted-foreground">Șansele la cote de 100+ sunt foarte mici: „așteptat” arată câte ar fi trebuit să iasă până acum. La câteva zeci de bilete, 0 câștigate e normal.</p>
        </>) : <p className="card px-4 py-3 text-[12px] text-muted-foreground">Robotul le face la următoarea rulare (în ~30 de minute), din meciurile care încap.</p>)}
      </Fold>
    </div>
  );
}
