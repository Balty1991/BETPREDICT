import { useState } from 'react';
import { Switcher } from '@/components/nova/ui';
import { Link } from 'react-router';
import { ChevronRight } from 'lucide-react';
import { addDays, todayRo } from '@/lib/format';
import { weekStart } from '@/lib/stake';
import { backOf, bilete as n1, endDay, hasStake as paidFor, isOver as finished, lei, signLei as sign, stakeOf } from '@/lib/money';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

type Span = 'week' | 'month' | 'all';
/** Banii mei: pus și încasat pe biletele terminate, plus ce e încă în joc. */
export function MyMoney({ tickets, others = [], othersName }: { tickets: Ticket[]; /** celelalte bilete jucate de mine, pentru totalul pe toate */ others?: Ticket[]; othersName?: string }) {
  const [span, setSpan] = useState<Span>('week');
  const from = span === 'week' ? weekStart() : span === 'month' ? addDays(todayRo(), -29) : '';
  const over = (t: Ticket) => finished(t) && endDay(t) >= from;
  const real = tickets.filter(paidFor), noStake = tickets.filter((t) => !finished(t) && !paidFor(t)).length;
  const done = real.filter(over), rest = others.filter((t) => paidFor(t) && over(t));
  const sum = (ts: Ticket[]) => ts.reduce((a, t) => a + backOf(t) - stakeOf(t), 0);
  const open = real.filter((t) => !finished(t));
  const put = done.reduce((a, t) => a + stakeOf(t), 0), back = done.reduce((a, t) => a + backOf(t), 0), net = back - put;
  return (
    <section aria-label="Banii mei" className="space-y-2.5">
      <Switcher<Span> soft label="Perioada" value={span} onChange={setSpan} options={[{ value: 'week', label: 'Săptămâna' }, { value: 'month', label: '30 de zile' }, { value: 'all', label: 'Tot' }]} />
      <div className="nv-panel nv-money">
        <b className={cn('num', done.length > 0 && (net > 0.005 ? 'text-win' : net < -0.005 && 'text-loss'))}>{!done.length ? '0 lei' : sign(net)}</b>
        <p>{done.length ? <>Pe {n1(done.length)} {done.length === 1 ? 'terminat' : 'terminate'}: puși <span className="num">{lei(put)}</span>, încasați <span className="num">{lei(Math.round(back * 100) / 100)}</span>.</> : `Niciun bilet de-al tău nu s-a terminat ${span === 'week' ? 'săptămâna asta' : 'în perioada asta'}.`}</p>
        {open.length > 0 && <p>Încă în joc: <span className="num">{lei(open.reduce((a, t) => a + stakeOf(t), 0))}</span>, {n1(open.length)}.</p>}
        {noStake > 0 && <p>{noStake === 1 ? 'Încă un bilet în joc n-are miza trecută și nu intră' : `Încă ${n1(noStake)} în joc n-au miza trecută și nu intră`} la bani.</p>}
        {rest.length > 0 && <p>Împreună cu „{othersName}”: <span className="num">{sign(net + sum(rest))}</span>.</p>}
        <Link to="/statistici?rubrica=bani" className="nv-link mt-3">Bilanțul meu întreg<ChevronRight className="h-4 w-4" /></Link>
      </div>
    </section>
  );
}
