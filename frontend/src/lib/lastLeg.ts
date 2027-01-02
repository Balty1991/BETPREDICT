import type { LegResult, Ticket, TicketLeg } from './types';
import type { LegWatchDoc } from './legWatch';
import { legFactor, saSaved } from './robot';
import { bonusOn, bonusPart } from './value';

/** „Ultimul meci”: restul biletului a intrat și mai rămâne o selecție. Cât pui pe pariul opus ca să rămâi cu bani orice ar fi. */
export const legKey = (l: Pick<TicketLeg, 'match_id' | 'market' | 'line' | 'selection'>) => `${l.match_id}|${l.market}|${Number(l.line ?? 0)}|${l.selection}`;
const IN = new Set<LegResult | undefined>(['won', 'void', 'half_won']);
/** Din cotă iese șansa, după marja Superbet. */
const BACK = 0.945;

/** Selecția rămasă; null dacă mai sunt două, dacă una a pierdut sau dacă biletul e închis. */
export function lastLeg(t: Ticket, doc?: LegWatchDoc | null): TicketLeg | null {
  if ((t.status && t.status !== 'pending') || t.cashout_lei != null || t.kind === 'pyramid' || t.pyr_step != null || t.legs.length < 2) return null;
  let left: TicketLeg | null = null;
  for (const l of t.legs) {
    const r = l.result ?? (doc?.res?.[legKey(l)] as LegResult | undefined);
    if (r) { if (!IN.has(r)) return null; continue; }
    if (left) return null;
    left = l;
  }
  return left;
}

/** Cât plătește biletul dacă intră și ultima selecție, cu SuperBonus și cu selecțiile anulate scoase. */
export function lastPayout(t: Ticket, stake: number, doc?: LegWatchDoc | null): number {
  let odds = Number(t.total_odds), cut = false;
  const on: number[] = [];
  for (const l of t.legs) {
    const r = l.result ?? (doc?.res?.[legKey(l)] as LegResult | undefined);
    if (r === 'void' || r === 'half_won') { odds *= (legFactor(r, l.odds) ?? 1) / l.odds; cut = true; }
    if (r !== 'void') on.push(Number(l.odds));
  }
  const bonus = cut ? (t.superbonus ? bonusOn(on) : 0) : bonusPart(t.superbonus);
  return stake * (odds + bonus * Math.max(0, odds - 1));
}

export type HedgeRow = { h: number; /** îți rămân dacă iese selecția ta, după ce scazi miza de contra */ win: number; lose: number };
const r2 = (x: number) => Math.round(x * 100) / 100;
export const hedgeRow = (payout: number, odds: number, h: number): HedgeRow => ({ h, win: r2(payout - h), lose: r2(h * (odds - 1)) });
/** Patru variante: fără contra, o treime, două treimi și „la fel orice ar fi”. */
export function hedgeRows(payout: number, odds: number): HedgeRow[] {
  const full = payout / odds, step = full >= 40 ? 5 : full >= 8 ? 1 : 0.5;
  const at = (x: number) => Math.max(step, Math.round(x / step) * step);
  return [0, ...new Set([at(full / 3), at((2 * full) / 3), at(full)])].map((h) => hedgeRow(payout, odds, h));
}
/** Cât rămâne sigur la acoperirea întreagă; peste suma asta merită mai mult Cash Out-ul. */
export const sureSum = (payout: number, odds: number) => payout - payout / odds;
/** Cât valorează biletul acum, la cota de acum a selecției rămase. */
export const worthNow = (payout: number, oddsNow: number) => payout * Math.min(0.97, BACK / oddsNow);

// ---- contra pusă ----
const FLIP: Record<string, LegResult> = { won: 'lost', lost: 'won', half_won: 'half_lost', half_lost: 'half_won', void: 'void' };
const hedgedLeg = (t: Ticket) => t.legs.find((l) => legKey(l) === t.hedge?.leg);
export const hedgeStake = (t: Ticket) => t.hedge?.stake ?? 0;
/** Contra încă nu s-a terminat. */
export const hedgeOpen = (t: Ticket) => !!t.hedge && t.hedge.cash == null && !hedgedLeg(t)?.result;
/** Cât a adus contra. Când echipa a condus cu 2 goluri și n-a câștigat (SuperAvantaj), ies amândouă. */
export function hedgeBack(t: Ticket): number {
  const h = t.hedge, l = hedgedLeg(t);
  if (!h) return 0;
  if (h.cash != null) return h.cash;
  if (!l?.result) return 0;
  const r = l.result === 'won' && saSaved(l) ? 'won' : FLIP[l.result];
  return h.stake * (legFactor(r, h.odds) ?? 0);
}
