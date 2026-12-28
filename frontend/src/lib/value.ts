import type { Ticket } from './types';

/** Cât se întoarce în medie din 1 leu pe o selecție Superbet, după cotă: 2.000 de meciuri, ~265.000 de selecții la cotele de
 *  închidere (13.11–28.12.2026). Peste 2,20 nu am măsurat, folosim ultima treaptă. */
const back = (odds: number) => (odds < 1.6 ? 0.95 : odds < 1.9 ? 0.935 : 0.923);

const GRID: Record<number, number> = { 3: 0.03, 4: 0.04, 5: 0.06, 6: 0.08, 7: 0.1, 8: 0.15, 9: 0.2, 10: 0.25 };
const prod = (xs: number[]) => xs.reduce((a, b) => a * b, 1);

/** SuperBonus după regulament (la fel ca `calea100.bonus_on`): doar cotele de la 1,40, ca parte din profitul biletului. */
function bonusOn(odds: number[]): number {
  const ok = odds.filter((o) => o >= 1.4), total = prod(odds);
  const pct = ok.length < 3 ? 0 : GRID[ok.length] ?? Math.min(1, 0.25 + 0.05 * (ok.length - 10));
  return total > 1 ? (pct * (prod(ok) - 1)) / (total - 1) : 0;
}

/** Cât valorează 1 leu pus pe bilet, cu SuperBonus. null unde nu avem o măsurătoare (cote mărite) sau biletul e gata. */
export function ticketValue(t: Ticket): number | null {
  if ((t.status && t.status !== 'pending') || !t.legs.length) return null;
  if (t.legs.some((l) => l.result || l.market === 'boost' || !(Number(l.odds) > 1))) return null;
  const odds = t.legs.map((l) => Number(l.odds)), total = prod(odds);
  const bonus = t.superbonus ?? bonusOn(odds);
  // SuperAvantaj: 1.069 de meciuri, cote 1,30–2,40: 1,00 pe selecție (0,96 la scorul final). Bonusul vine doar dacă niciuna nu e salvată de cele 2 goluri.
  if (t.kind === 'acca_sa') return 1 + bonus * ((total - 1) / total) * 0.96 ** odds.length;
  return prod(odds.map(back)) * (1 + (bonus * (total - 1)) / total);
}

export const valueTxt = (v: number) => v.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
