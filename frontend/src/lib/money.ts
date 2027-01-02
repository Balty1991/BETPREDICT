import { addDays, roDay, todayRo } from './format';
import { isLostTicket } from './board';
import { SECTIONS, cashed, isWon, paid, type SectionId } from './sections';
import { budgetCost } from './stake';
import { hedgeBack, hedgeOpen, hedgeStake } from './lastLeg';
import type { Ticket } from './types';

/** Banii pe biletele puse de mine: aceleași reguli la „Plasate”, „Ale mele” și „Banii mei”. */
export const lei = (x: number) => (x === 1 ? '1 leu' : `${x.toLocaleString('ro-RO', Math.abs(x) >= 100 ? { maximumFractionDigits: 0 } : { maximumFractionDigits: 2, minimumFractionDigits: Math.abs(x % 1) < 0.005 ? 0 : 2 })} lei`);
export const signLei = (x: number) => `${x > 0.005 ? '+' : x < -0.005 ? '−' : ''}${lei(Math.abs(Math.round(x * 100) / 100))}`;
export const bilete = (n: number) => (n === 1 ? '1 bilet' : `${n.toLocaleString('ro-RO')} ${n % 100 >= 20 || (n > 0 && n % 100 === 0) ? 'de ' : ''}bilete`);

export const isOver = (t: Ticket) => !hedgeOpen(t) && (cashed(t) != null || t.status === 'won' || t.status === 'lost' || t.status === 'void' || t.status === 'partial' || isLostTicket(t));
/** Cât am pus pe bilet. La piramidă pasul se joacă cu tot ce a adunat: și miza, și câștigul se socotesc pe suma asta, altfel un pas pierdut nu s-ar vedea. */
/** Cu tot cu contra, dacă am pus una. */
export const stakeOf = (t: Ticket) => ownStake(t) + hedgeStake(t);
const ownStake = (t: Ticket) => Number(t.pyr_step != null ? t.stake : t.stake_lei ?? t.stake) || 0;
/** Cât am încasat: la închidere suma luată, altfel cota plătită cu SuperBonus. */
export const backOf = (t: Ticket) => hedgeBack(t) + (t.cashout_lei ?? (t.status === 'void' ? ownStake(t) : t.status === 'won' || t.status === 'partial' || cashed(t) != null ? ownStake(t) * paid(t) : 0));
export const netOf = (t: Ticket) => backOf(t) - stakeOf(t);
/** Are miza trecută, deci intră la bani. */
export const hasStake = (t: Ticket) => stakeOf(t) > 0 && !budgetCost({ ...t, followed: true }).why.startsWith('pe hârtie');
/** Ziua în care s-a terminat: ultimul meci jucat (cel care l-a stricat, la cele pierdute), dar nu după azi. */
export function endDay(t: Ticket): string {
  const lost = t.legs.filter((l) => l.result === 'lost' || l.result === 'half_lost'), xs = (lost.length ? lost : t.legs).map((l) => l.kickoff_utc).filter((k): k is string => !!k).sort();
  const k = lost.length ? xs[0] : xs[xs.length - 1];
  const d = k ? roDay(k) : t.date ?? '';
  return d > todayRo() ? todayRo() : d;
}

export interface Origin { id: SectionId | 'alt'; name: string; tone: string }
const APP: (Origin & { match: (t: Ticket) => boolean })[] = [...SECTIONS.filter((s) => s.id !== 'mele' && s.id !== 'plasate' && s.id !== 'test' && s.id !== 'extra'), { id: 'alt', name: 'Altele', tone: 'sec-test', match: () => true }];
/** Rubrica din care am luat biletul; la cel jucat altfel scrie în numele lui. */
export const originOf = (t: Ticket): Origin => APP.find((s) => (t.variant === 'altfel' ? (t.variant_label ?? '').startsWith(s.name) : s.match(t)) || (s.id === 'robot' && t.kind === 'acca_r2')) ?? APP[APP.length - 1];
export const ORIGINS: Origin[] = APP;

export interface Sum { n: number; won: number; put: number; back: number; net: number }
export const sumUp = (ts: Ticket[]): Sum => {
  const put = ts.reduce((a, t) => a + stakeOf(t), 0), back = ts.reduce((a, t) => a + backOf(t), 0);
  return { n: ts.length, won: ts.filter(isWon).length, put, back, net: back - put };
};
/** Cât s-a întors la 100 de lei puși. */
export const per100 = (s: Sum) => (s.put > 0 ? Math.round((s.back / s.put) * 100) : null);

/** Câștigul adunat zi cu zi, pornind de la 0 în ziua dinaintea primei. */
export function curve(done: Ticket[]): { day: string; v: number }[] {
  const by = new Map<string, number>();
  for (const t of done) { const d = endDay(t); if (d) by.set(d, (by.get(d) ?? 0) + netOf(t)); }
  const days = [...by.keys()].sort();
  if (!days.length) return [];
  const out = [{ day: addDays(days[0], -1), v: 0 }];
  for (const d of days) out.push({ day: d, v: Math.round((out[out.length - 1].v + by.get(d)!) * 100) / 100 });
  return out;
}
