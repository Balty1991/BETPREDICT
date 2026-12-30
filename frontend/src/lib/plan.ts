import { useMemo } from 'react';
import type { Ticket } from './types';
import { getJSON, useAsync } from './fetcher';
import { loadTicketsHistoryLite } from './data';
import { useNow, useTodayBoard } from './hooks';
import { useTicketLimit } from './counts';
import { useStore } from './store';
import { budgetBase, dailyCapLei, daySpent, PLAY_KINDS, weekSpent, weekStart } from './stake';
import { ticketValue } from './value';
import { roDay, todayRo } from './format';

/** „Ce joc azi”: câteva bilete care încap în buget, cu cea mai mare valoare la 1 leu, fără să depindă de aceleași meciuri.
 *  Cel mult trei cu șansă mai bună (cotă până la 25), unul de 25–150 și unul mare. Biletele puse deja azi își ocupă locul. */
const SLOTS: { max: number; n: number }[] = [{ max: 25, n: 3 }, { max: 150, n: 1 }, { max: Infinity, n: 1 }];
/** Sub atât biletul nu se recomandă: mai bine rămân banii. */
const FLOOR = 0.7;
const MARGIN = 20 * 60_000; // biletul trebuie și pus
const slotOf = (t: Ticket) => SLOTS.findIndex((s) => t.total_odds <= s.max);

export type PlanItem = { t: Ticket; lei: number; value: number };
export type Plan = { items: PlanItem[]; lei: number; /** cât se întoarce în medie, în lei */ back: number; /** șansa să iasă măcar unul */ chance: number };

/** Valoarea la 1 leu cu cotele de acum; null dacă biletul nu se mai poate pune întreg. */
function valueNow(t: Ticket): number | null {
  const v = ticketValue(t), p = t.play;
  if (v == null || (p && p.missing > 0)) return null;
  return p && p.pays_was > 0 ? v * Math.min(1, p.pays / p.pays_was) : v;
}

export function makePlan(tickets: Ticket[], o: { left: number; budget: number; now: number; /** în joc, puse de mine */ mine: Ticket[]; /** puse azi */ today: Ticket[] }): Plan {
  const seen = new Set(o.mine.map((t) => String(t.id)));
  const pool: PlanItem[] = [];
  for (const t of tickets) {
    if (seen.has(String(t.id)) || !PLAY_KINDS.has(t.kind ?? '') || t.extra || t.variant === 'r43' || (t.status && t.status !== 'pending')) continue;
    seen.add(String(t.id));
    if (!t.legs.every((l) => l.kickoff_utc && Date.parse(l.kickoff_utc) > o.now + MARGIN)) continue;
    const value = valueNow(t), lei = budgetBase(t, o.budget);
    if (value != null && value >= FLOOR && lei) pool.push({ t, lei, value });
  }
  pool.sort((a, b) => b.value - a.value || (b.t.p_ticket ?? 0) - (a.t.p_ticket ?? 0));
  const items: PlanItem[] = [];
  const used = SLOTS.map((_, i) => o.today.filter((t) => slotOf(t) === i).length);
  const sets = o.mine.map((t) => new Set(t.legs.map((l) => l.match_id)));
  let left = o.left;
  SLOTS.forEach((s, i) => {
    for (const x of pool) {
      if (used[i] >= s.n) break;
      const ids = x.t.legs.map((l) => l.match_id);
      if (slotOf(x.t) !== i || x.lei > left || sets.some((m) => ids.some((id) => m.has(id)))) continue;
      items.push(x); used[i] += 1; left -= x.lei; sets.push(new Set(ids));
    }
  });
  return {
    items, lei: items.reduce((a, x) => a + x.lei, 0), back: items.reduce((a, x) => a + x.lei * x.value, 0),
    chance: 1 - items.reduce((a, x) => a * (1 - (x.t.p_ticket ?? 0)), 1),
  };
}

type Analyst = { today?: Ticket[] };
const analyst = (n: string) => getJSON<Analyst>(`api/${n}.json`).then((d) => d?.today ?? []).catch(() => []);

/** Planul de azi din toate biletele aplicației, după bugetul din Setări și ce ai pus deja. */
export function usePlan() {
  const board = useTodayBoard(todayRo(), false);
  const lite = useAsync(loadTicketsHistoryLite, []);
  const claude = useAsync(() => analyst('claude'), []);
  const muse = useAsync(() => analyst('muse'), []);
  const limit = useTicketLimit();
  const mine = useStore((s) => s.myTickets);
  const settings = useStore((s) => s.settings);
  const now = useNow();
  const loading = board.loading || lite.loading || limit.loading;
  const budget = settings.weeklyBudget ?? 50;
  return useMemo(() => {
    const at = new Date(now), played = mine.filter((t) => t.followed);
    const spent = daySpent(mine, at, budget), weekLeft = Math.max(0, budget - weekSpent(mine, at, budget));
    const left = Math.max(0, Math.min(dailyCapLei(settings) - spent, weekLeft));
    const today = played.filter((t) => roDay((t as { played_at?: string }).played_at ?? t.date ?? t.created_at ?? '') === roDay(at));
    const plan = makePlan([...board.full, ...(lite.data ?? []), ...(claude.data ?? []), ...(muse.data ?? [])].filter(limit.show),
      { left, budget, now, mine: played.filter((t) => !t.status || t.status === 'pending'), today });
    const days = 7 - Math.round((Date.parse(`${roDay(at)}T12:00:00Z`) - Date.parse(`${weekStart(at)}T12:00:00Z`)) / 86_400_000);
    return { plan, left, spent, weekLeft, days, budget, count: today.length, loading };
  }, [board.full, lite.data, claude.data, muse.data, mine, settings, now, budget, loading, limit]);
}
