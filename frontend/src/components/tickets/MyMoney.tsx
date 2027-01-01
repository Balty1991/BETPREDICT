import { useState } from 'react';
import { Switcher } from '@/components/nova/ui';
import { addDays, roDay, todayRo } from '@/lib/format';
import { budgetCost, weekStart } from '@/lib/stake';
import { cashed, paid } from '@/lib/sections';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';
import { finished } from './shared';

type Span = 'week' | 'month' | 'all';
const lei = (x: number) => (x === 1 ? '1 leu' : `${x.toLocaleString('ro-RO', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 })} lei`);
const n1 = (n: number) => (n === 1 ? '1 bilet' : `${n} ${n >= 20 ? 'de ' : ''}bilete`);
const stakeOf = (t: Ticket) => Number(t.stake_lei ?? t.stake) || 0;
/** Cât am încasat: la închidere suma luată, altfel cota plătită cu SuperBonus. */
const backOf = (t: Ticket) => t.cashout_lei ?? (t.status === 'void' ? stakeOf(t) : t.status === 'won' || t.status === 'partial' || cashed(t) != null ? stakeOf(t) * paid(t) : 0);
/** Ziua în care s-a terminat: ultimul meci jucat (cel care l-a stricat, la cele pierdute), dar nu după azi. */
function endDay(t: Ticket): string {
  const lost = t.legs.filter((l) => l.result === 'lost' || l.result === 'half_lost'), xs = (lost.length ? lost : t.legs).map((l) => l.kickoff_utc).filter((k): k is string => !!k).sort();
  const k = lost.length ? xs[0] : xs[xs.length - 1];
  const d = k ? roDay(k) : t.date ?? '';
  return d > todayRo() ? todayRo() : d;
}

/** Banii mei: pus și încasat pe biletele terminate, plus ce e încă în joc. */
export function MyMoney({ tickets, others = [], othersName }: { tickets: Ticket[]; /** celelalte bilete jucate de mine, pentru totalul pe toate */ others?: Ticket[]; othersName?: string }) {
  const [span, setSpan] = useState<Span>('week');
  const from = span === 'week' ? weekStart() : span === 'month' ? addDays(todayRo(), -29) : '';
  const paidFor = (t: Ticket) => stakeOf(t) > 0 && !budgetCost({ ...t, followed: true }).why.startsWith('pe hârtie');
  const over = (t: Ticket) => finished(t) && endDay(t) >= from;
  const real = tickets.filter(paidFor), noStake = tickets.filter((t) => !finished(t) && !paidFor(t)).length;
  const done = real.filter(over), rest = others.filter((t) => paidFor(t) && over(t));
  const sum = (ts: Ticket[]) => ts.reduce((a, t) => a + backOf(t) - stakeOf(t), 0);
  const sign = (x: number) => `${x > 0.005 ? '+' : x < -0.005 ? '−' : ''}${lei(Math.abs(Math.round(x * 100) / 100))}`;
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
      </div>
    </section>
  );
}
