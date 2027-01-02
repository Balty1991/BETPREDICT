import { roDay, todayRo } from './format';
import { usePlan, type PlanLive } from './plan';
import { weekStart } from './stake';
import { useStore } from './store';
import { useNow } from './hooks';
import { isLostTicket } from './board';
import type { Ticket } from './types';

/** Lista de azi cu mizele mele, aceeași pe Acasă și la „Ce joc azi”. */
export function usePlanDay() {
  const { data: d, loading } = usePlan();
  const mine = useStore((s) => s.myTickets);
  const stakes = useStore((s) => s.settings.planStakes);
  const now = useNow();
  const have = new Map(mine.filter((t) => t.followed || t.played_as).flatMap((t): [string, Ticket][] => [[String(t.id), t], ...(t.played_as ? [[String(t.played_as), t] as [string, Ticket]] : [])]));
  const isToday = d?.day === todayRo();
  const live = (d?.live ?? []).filter((x) => (isToday && x.day === d?.day) || !x.ticket.status || x.ticket.status === 'pending');
  const fresh = isToday ? live.filter((x) => x.day === d?.day) : [];
  const kick = (x: PlanLive) => Math.min(...x.ticket.legs.map((l) => (l.kickoff_utc ? Date.parse(l.kickoff_utc) : 0)));
  const todo = fresh.filter((x) => !have.has(String(x.ticket.id)) && kick(x) > now);
  // miza: cea pusă de mine la bilet, apoi cea aleasă pentru felul ăsta de bilet, apoi cea din listă
  const stakeOf = (x: PlanLive) => have.get(String(x.ticket.id))?.stake_lei ?? (kick(x) > now ? stakes?.[x.role] : undefined) ?? x.lei;
  const sum = (xs: PlanLive[]) => xs.reduce((a, x) => a + stakeOf(x), 0);
  // toate biletele săptămânii, și cele terminate, cu miza pusă de mine
  const liveStake = new Map(live.map((x) => [x.ticket.id, stakeOf(x)]));
  const week = (d?.days ?? []).filter((x) => x.day >= weekStart(new Date(now))).flatMap((x) => x.tickets).reduce((a, x) => a + (have.get(String(x.id))?.stake_lei ?? liveStake.get(x.id) ?? x.lei), 0);
  const placed = live.filter((x) => have.has(String(x.ticket.id)) && !isLostTicket(x.ticket) && (!x.ticket.status || x.ticket.status === 'pending'));
  // următoarele bune din fiecare categorie, cât se mai pot pune și nu le am deja
  const more = isToday ? (d?.more ?? []).filter((x) => !have.has(String(x.ticket.id)) && kick(x) > now) : [];
  // banii care mai pot aduce ceva: pe biletele din listă și pe restul celor puse de mine
  const inList = new Set([...(d?.ids ?? []), ...(d?.live ?? []).map((x) => x.ticket.id)].map(String));
  const open = mine.filter((t) => (t.followed || t.played_as) && (!t.status || t.status === 'pending') && t.cashout_lei == null && !isLostTicket(t));
  const money = { list: 0, other: 0, others: 0 };
  for (const t of open) {
    const lei = Number(t.stake_lei ?? t.stake) || 0;
    if (inList.has(String(t.id)) || inList.has(String(t.played_as))) money.list += lei; else { money.other += lei; money.others += 1; }
  }
  const before = todo.length ? new Date(Math.min(...todo.map(kick))).toISOString() : null;
  return { d, loading, now, have, isToday, live, fresh, kick, todo, stakeOf, sum, week, placed, more, money, /** primul meci: biletele se pun înainte de ora asta */ before, beforeToday: !!before && roDay(before) === todayRo() };
}
