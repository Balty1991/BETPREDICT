import { useSyncExternalStore } from 'react';
import { loadTickets } from './data';
import { todayRo } from './format';
import { loadPlan } from './plan';
import { PLAY_KINDS } from './stake';
import { getState } from './store';
import { madeValue, ticketValue } from './value';
import type { Ticket } from './types';

/** Sub pragul ăsta întreb înainte să trec biletul la „Plasate”; e același prag sub care un bilet nu intră în „Ce joc azi”. */
export const WEAK = 0.8;
/** Cu cât trebuie să fie mai bun ca să-l propun. */
const BETTER = 0.08;
export type WeakAsk = { t: Ticket; v: number; alt: { t: Ticket; v: number } | null; done: (put: boolean) => void };

let cur: WeakAsk | null = null;
const subs = new Set<() => void>();
const set = (x: WeakAsk | null) => { cur = x; subs.forEach((f) => f()); };
export const useWeakAsk = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => cur);

/** Cel mai bun bilet neînceput și nepus, la o cotă apropiată. */
export function betterOf(t: Ticket, v: number, pool: Ticket[], mine: Set<string>, now: number): WeakAsk['alt'] {
  let best: WeakAsk['alt'] = null;
  const o = Number(t.total_odds);
  for (const x of pool) {
    const r = Number(x.total_odds) / o;
    if (String(x.id) === String(t.id) || !PLAY_KINDS.has(x.kind ?? '') || x.test || x.extra || mine.has(String(x.id)) || r < 0.6 || r > 1.7) continue;
    if (x.legs.some((l) => !l.kickoff_utc || Date.parse(l.kickoff_utc) <= now)) continue;
    const q = ticketValue(x);
    if (q != null && q >= v + BETTER && (!best || q > best.v)) best = { t: x, v: q };
  }
  return best;
}

/** Întreabă doar la biletele aplicației cu valoarea sub prag. `true` = îl pun. */
export async function askWeak(t: Ticket): Promise<boolean> {
  const v = PLAY_KINDS.has(t.kind ?? '') && t.created_by !== 'user' ? madeValue(t) : null;
  if (v == null || v >= WEAK) return true;
  const [day, plan] = await Promise.all([loadTickets(todayRo()).catch(() => null), loadPlan()]);
  const mine = new Set(getState().myTickets.flatMap((x) => [String(x.id), x.played_as ?? '']));
  const alt = betterOf(t, v, [...(plan?.live ?? []), ...(plan?.more ?? [])].map((x) => x.ticket).concat(day?.tickets ?? []), mine, Date.now());
  return new Promise((ok) => set({ t, v, alt, done: (put) => { set(null); ok(put); } }));
}
