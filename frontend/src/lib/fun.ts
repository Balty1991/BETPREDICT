import type { Ticket } from './types';

/** Biletele mari ale Robotului (cotă ≥ 80: 100 / 500 / 1.000 / 5.000 / 10.000, cornere lungi).
 *  11.12: 0 câștigate din ~480 — matematic așteptat sub 1. Rămân, dar sunt „distracție”: marcate și ținute în afara
 *  totalului (ROI / profit) din Monitorizare, ca să nu ascundă cum merg biletele de bază. */
export const FUN_MIN_ODDS = 80;
export function isBigTicket(t: Ticket): boolean {
  const o = t.total_odds_published ?? t.total_odds ?? 0;
  return t.created_by !== 'user' && t.kind !== 'pyramid' && !/^pyramid/.test(t.kind) && o >= FUN_MIN_ODDS;
}
