import type { Ticket, TicketLeg } from './types';

/** Cât se întoarce în medie din 1 leu pe o selecție Superbet, după cotă: 2.000 de meciuri, ~265.000 de selecții la cotele de
 *  închidere (13.11–28.12.2026). Peste 2,20 nu am măsurat, folosim ultima treaptă. SuperAvantaj („1”/„2” plătit și la 2 goluri
 *  avans): 1.069 de meciuri, cote 1,30–2,40, 1,00 din 1 leu. */
export const back = (odds: number, sa?: boolean) => (sa && odds <= 2.4 ? 1 : odds < 1.6 ? 0.95 : odds < 1.9 ? 0.935 : 0.923);

const GRID: Record<number, number> = { 3: 0.03, 4: 0.04, 5: 0.06, 6: 0.08, 7: 0.1, 8: 0.15, 9: 0.2, 10: 0.25 };
export const gridPct = (n: number) => (n < 3 ? 0 : GRID[n] ?? Math.min(1, 0.25 + 0.05 * (n - 10)));
/** SuperBonusul ca parte (0,18). Copiile salvate pe telefon până în decembrie 2026 îl au în procente (18), ca serverul de atunci; peste 100% nu există. */
export const bonusPart = (b: number | null | undefined) => (!b ? 0 : b > 1 ? b / 100 : b);
const prod = (xs: number[]) => xs.reduce((a, b) => a * b, 1);
/** Cota minimă ca o selecție să prindă SuperBonus (regulament). */
export const BONUS_MIN = 1.4;

/** SuperBonus după regulament (la fel ca `calea100.bonus_on`): doar cotele de la 1,40, ca parte din profitul biletului. */
export function bonusOn(odds: number[]): number {
  const ok = odds.filter((o) => o >= BONUS_MIN), total = prod(odds);
  return total > 1 ? (gridPct(ok.length) * (prod(ok) - 1)) / (total - 1) : 0;
}

type Leg = { odds: number; sa?: boolean; /** valoarea la prețul corect de acum, de la server */ q?: number | null };
/** Cât valorează 1 leu pus pe bilet, cu SuperBonus. Un bilet salvat de cele 2 goluri avans e plătit fără bonus (cam 4% din selecții). */
export function legsValue(legs: Leg[], bonus = bonusOn(legs.map((l) => l.odds))): number {
  const total = prod(legs.map((l) => l.odds));
  return prod(legs.map((l) => l.q || back(l.odds, l.sa))) * (1 + ((bonus * (total - 1)) / total) * 0.96 ** legs.filter((l) => l.sa).length);
}

/** Valoarea unui bilet; null unde nu avem o măsurătoare (cote mărite, două selecții din același meci) sau biletul e gata. */
export function ticketValue(t: Ticket): number | null {
  if ((t.status && t.status !== 'pending') || !t.legs.length) return null;
  if (t.legs.some((l) => l.result || l.market === 'boost' || !(Number(l.odds) > 1))) return null;
  if (new Set(t.legs.map((l) => l.match_id)).size < t.legs.length) return null;
  return legsValue(t.legs.map((l) => ({ odds: Number(l.odds), sa: l.sa || t.kind === 'acca_sa', q: l.q })), t.superbonus);
}

/** Valoarea biletului așa cum a fost făcut, și după ce a început: pentru filtrul „se întorc cel puțin”. null = nu e măsurat. */
export function madeValue(t: Ticket): number | null {
  const legs = Array.isArray(t.legs) ? t.legs : [];
  return ticketValue({ ...t, status: 'pending', legs: legs.map((l) => ({ ...l, result: null })) });
}

export const valueTxt = (v: number) => v.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type SlipInfo = { total: number; /** ca parte din profitul biletului */ bonus: number; /** procentul din grilă */ pct: number; value: number | null; tips: string[] };
const NEXT = 1.45;
const pc = (x: number) => `${Math.round(x * 100)}%`;
/** Calculul pentru „Biletul meu”: bonusul, valoarea la 1 leu și ce ar îmbunătăți biletul. */
export function slipInfo(legs: TicketLeg[], isSa: (l: TicketLeg) => boolean): SlipInfo {
  const total = prod(legs.map((l) => l.odds));
  // selecțiile din același meci se pun ca Bet Builder, cu altă cotă: nici bonusul, nici valoarea nu se pot socoti de aici
  if (!legs.length || new Set(legs.map((l) => l.match_id)).size < legs.length) return { total, bonus: 0, pct: 0, value: null, tips: [] };
  const boosted = legs.some((l) => l.market === 'boost');
  const xs = legs.map((l) => ({ odds: l.odds, sa: isSa(l) }));
  const ok = legs.filter((l) => l.odds >= BONUS_MIN && l.market !== 'boost');
  const pct = gridPct(ok.length), bonus = total > 1 ? (pct * (prod(ok.map((l) => l.odds)) - 1)) / (total - 1) : 0;
  const value = boosted ? null : legsValue(xs, bonus);
  const tips: string[] = [];
  const low = legs.filter((l) => l.odds < BONUS_MIN);
  if (low.length === 1) tips.push(`${low[0].home} – ${low[0].away} (${valueTxt(low[0].odds)}) nu prinde SuperBonus: îi trebuie cel puțin 1,40.`);
  else if (low.length > 1) tips.push(`${low.length} selecții sub 1,40 nu prind SuperBonus.`);
  if (value != null) {
    const add = (sa: boolean, n: number) => legsValue([...xs, ...Array.from({ length: n }, () => ({ odds: NEXT, sa }))]);
    const need = Math.max(1, 3 - ok.length), to = pc(gridPct(ok.length + need));
    const one = need === 1 ? 'Încă o selecție' : `Încă ${need} selecții`;
    const up = pct ? `urcă de la ${pc(pct)} la ${to}` : `începe, cu ${to}`;
    if (add(false, need) > value + 0.004) tips.push(`${one} de la 1,42 și SuperBonusul ${up}. Biletul ar valora mai mult.`);
    else if (add(true, need) > value + 0.004) tips.push(`Dacă mai adaugi ${need === 1 ? 'una' : need}, alege din SuperAvantaj, de la 1,42: SuperBonusul ${up}, iar biletul câștigă valoare. Cu o selecție obișnuită ar pierde.`);
  }
  return { total, bonus, pct, value, tips };
}

/** Cât rămâne în mână dintr-un câștig retras o dată, după impozitul reținut (Legea 141/2025): 4% până la 10.000 lei, 20% din ce trece, 40% peste 66.750. */
export const afterTax = (x: number) => x - (x <= 10_000 ? 0.04 * x : x <= 66_750 ? 400 + 0.2 * (x - 10_000) : 11_750 + 0.4 * (x - 66_750));
