import { CheckCheck, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { Loading } from '@/components/kit';
import { Figures, Head, More, NavRow, SecMark } from '@/components/nova/ui';
import { TicketRow, ticketTitle } from '@/components/TicketCard';
import { getJSON, useAsync } from '@/lib/fetcher';
import { odds as fo, pct, dayLabel } from '@/lib/format';
import { usePlan } from '@/lib/plan';
import { variantLabel } from '@/lib/sections';
import { actions } from '@/lib/store';
import type { Ticket } from '@/lib/types';
import { valueTxt } from '@/lib/value';

const title = (t: Ticket) => (t.kind === 'acca_super' ? `Robot ${variantLabel(t)}` : ticketTitle(t).replace(/^Bilet Claude/, 'Claude'));
const bilete = (n: number) => (n === 1 ? '1 bilet' : `${n} bilete`);

type Row = Pick<Ticket, 'id' | 'kind' | 'variant' | 'target_odds' | 'variant_label'> & { odds: number; lei: number; back: number | null; status: 'won' | 'lost' | 'pending' | 'void' };
type PlanDoc = { since: string; budget: number; total: { days: number; n: number; won: number; won_exp: number; lei: number; back: number; back_exp: number; pending: number }; days: { day: string; tickets: Row[] }[] };
const lei = (x: number) => `${x.toLocaleString('ro-RO', { maximumFractionDigits: 2 })} lei`;
const ST = { won: ['câștigat', 'text-win'], lost: ['pierdut', 'text-loss'], pending: ['în joc', 'text-muted-foreground'], void: ['anulat', 'text-muted-foreground'] } as const;

/** Planul salvat în fiecare dimineață pe server, pentru 50 de lei pe săptămână, și ce s-a ales de el. */
function PlanTrack() {
  const { data } = useAsync(() => getJSON<PlanDoc>('api/stats/plan.json').catch(() => null), []);
  if (!data?.total) return null;
  const { total: t, days } = data;
  return (
    <More title="Cum merge planul" hint={t.n ? `Pus ${lei(t.lei)}, întors ${lei(t.back)}` : t.days ? 'Încă niciun bilet terminat' : `Se măsoară din ${dayLabel(data.since)}`}>
      <div className="space-y-3">
        <p className="text-[13px] text-muted-foreground">În fiecare dimineață salvez planul pentru {data.budget} de lei pe săptămână și nu-l mai schimb. Al tău poate fi altul, după buget și ce ai pus deja.</p>
        {t.n > 0 && <Figures items={[
          { k: 'Pus', v: lei(t.lei) },
          { k: 'Întors', v: lei(t.back), tone: t.back >= t.lei ? 'win' : 'loss', sub: `așteptat ${lei(Math.round(t.back_exp))}` },
          { k: 'Câștigate', v: `${t.won} din ${t.n}`, sub: `așteptat ${t.won_exp.toLocaleString('ro-RO', { maximumFractionDigits: 1 })}` },
        ]} />}
        {t.n > 0 && t.n < 60 && <p className="text-[13px] text-muted-foreground">Sunt prea puține bilete ca să tragem o concluzie: un singur câștig schimbă tot.</p>}
        {days.map((d) => (
          <div key={d.day}>
            <h3 className="mb-1 text-[13px] font-semibold">{dayLabel(d.day)}</h3>
            {d.tickets.length ? <ul className="space-y-1.5 text-[14px]">{d.tickets.map((x) => (
              <li key={x.id} className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1">{title({ ...x, total_odds: x.odds, legs: [] } as unknown as Ticket)} <span className="num text-muted-foreground">· cota {fo(x.odds)} · {lei(x.lei)}</span></span>
                <span className={`num shrink-0 ${ST[x.status][1]}`}>{ST[x.status][0]}{x.status === 'won' && x.back != null ? ` ${lei(x.back)}` : ''}</span>
              </li>))}</ul> : <p className="text-[13px] text-muted-foreground">Niciun bilet nu trecea pragul.</p>}
          </div>
        ))}
      </div>
    </More>
  );
}

/** „Ce joc azi”: biletele care încap în bugetul de azi, cu miza fiecăruia. */
export function PlanToday() {
  const { plan, left, spent, weekLeft, days, budget, count, loading } = usePlan();
  if (loading) return <Loading />;
  const mark = () => {
    const at = new Date().toISOString();
    plan.items.forEach(({ t, lei }) => actions.saveTicket({ ...t, id: `${t.id}`, created_by: t.created_by ?? 'robot', followed: true, played_at: at, stake_lei: lei, stake: lei } as Ticket));
    toast.success(`${bilete(plan.items.length)} în „Ale mele”. Le decontez automat.`);
  };
  const rest = left - plan.lei;
  return (
    <section aria-label="Ce joc azi">
      <Head title="Ce joc azi" n={plan.items.length || undefined} help={<>
        <p>Din toate biletele care se mai pot pune, le alege pe cele cu <b>cea mai mare valoare la 1 leu</b>: cel mult trei cu cota până la 25, unul între 25 și 150 și unul mare. Niciunul nu are un meci comun cu altul sau cu cele pe care le-ai pus deja.</p>
        <p>Sub 0,70 la 1 leu nu recomandă nimic, chiar dacă rămân bani. Bugetul e cel din Setări.</p>
        <p>Intră și Robot 2, care e în probă. Valorile sunt estimări după marja măsurată la Superbet. Un plan bun pierde mai puțin în medie, dar nu garantează câștig.</p>
      </>} />
      {plan.items.length > 0 ? (
        <div className="space-y-3">
          <div className="nv-panel">
            <Figures items={[
              { k: 'Pui', v: `${plan.lei.toLocaleString('ro-RO')} lei` },
              { k: 'Iese măcar unul', v: pct(plan.chance) },
              { k: 'Înapoi, în medie', v: `${valueTxt(plan.back)} lei` },
            ]} />
          </div>
          <div className="space-y-2">{plan.items.map(({ t, lei }) => <TicketRow key={t.id} t={t} title={title(t)} lead={<span className="nv-rank nv-lei num" aria-label={`Miză ${lei} lei`}>{lei}<small>{lei === 1 ? 'leu' : 'lei'}</small></span>} />)}</div>
          <button type="button" className="btn btn-primary min-h-12 w-full" onClick={mark}><CheckCheck className="h-5 w-5" />{plan.items.length === 1 ? 'L-am pus la Superbet' : 'Le-am pus la Superbet'}</button>
          <p className="text-[13px] text-muted-foreground">
            {rest >= 1 && `Rămân ${rest.toLocaleString('ro-RO')} lei nefolosiți: nu trebuie cheltuiți. `}
            Bugetul săptămânii: {weekLeft.toLocaleString('ro-RO')} lei pentru {days === 1 ? 'azi' : `${days} zile`}.
          </p>
        </div>
      ) : (
        <p className="nv-none">{!budget ? 'Pune un buget săptămânal în Setări și îți spun ce bilete încap în el.'
          : left < 1 ? `Bugetul de azi e jucat${count ? `: ${bilete(count)}, ${spent.toLocaleString('ro-RO')} lei` : ''}. Mâine vine alt plan.`
          : count ? `Ai pus ${bilete(count)} azi, ${spent.toLocaleString('ro-RO')} lei. Acum nu mai e alt bilet care să merite.`
          : 'Acum niciun bilet care se mai poate pune nu trece de 0,70 la 1 leu. Mai bine sari peste.'}</p>
      )}
      {count > 0 && <div className="nv-list mt-2"><NavRow to="/bilete?fila=mele" mark={<SecMark id="mele" size="sm" />} name="Puse deja" hint={`${bilete(count)} azi, ${spent.toLocaleString('ro-RO')} lei`} /></div>}
      {(!budget || left < 1) && <div className="nv-list mt-2"><NavRow to="/setari" mark={<span className="nv-ico nv-ico-sm"><Wallet /></span>} name="Bugetul meu" hint="Pe săptămână și pe zi" /></div>}
      <div className="mt-3"><PlanTrack /></div>
    </section>
  );
}
