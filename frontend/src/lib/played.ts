import type { LegResult, Ticket, TicketLeg } from './types';
import { manualTicketMetrics, settleTicket } from './robot';
import { bonusOn } from './value';
import { sectionTitle } from './sections';

/** „L-am jucat altfel”: copia mea a unui bilet al aplicației, cu meciurile, cota, miza și suma retrasă exact ca la Superbet. */
export interface PlayedInput {
  /** selecțiile pe care le-am jucat */
  legs: TicketLeg[];
  /** cele scoase: rămân pe bilet doar ca să le pot pune înapoi */
  out: TicketLeg[];
  odds: number;
  stake: number;
  cashout: number | null;
  /** pariul opus pus pe ultimul meci */
  hedge?: Ticket['hedge'];
}

/** Biletul poate fi trecut „altfel”: orice bilet, în afară de piramide (au ecranul lor). */
export const canPlayOtherwise = (t: Ticket) => t.kind !== 'pyramid' && t.kind !== 'acca_boost' && t.legs.length > 0;

/** „751,13”, „1.242,87”, „6.343”, „751.13” → număr; null dacă nu e un număr pozitiv. */
export function parseRo(s: string): number | null {
  const x = s.replace(/\s|lei/gi, '');
  if (!x) return null;
  const n = Number(x.includes(',') ? x.replace(/\./g, '').replace(',', '.') : /^\d{1,3}(\.\d{3})+$/.test(x) ? x.replace(/\./g, '') : x);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Cota rămasă după ce scoți niște meciuri, pornind de la cota biletului. */
export const oddsWithout = (total: number, out: TicketLeg[]) => Math.round((total / out.reduce((a, l) => a * (Number(l.odds) || 1), 1)) * 100) / 100;

/** Pot corecta rezultatul unde aplicația n-are unul sigur: fără date (anulat la noi) sau meci trecut și încă nedecontat. */
export const canFix = (l: TicketLeg, now: number) => !!l.my_result || l.result === 'void' || (!l.result && !!l.kickoff_utc && Date.parse(l.kickoff_utc) < now - 2 * 3600_000);
export const fixLeg = (l: TicketLeg, r: LegResult): TicketLeg => ({ ...l, result: r, my_result: true });

export function buildPlayed(src: Ticket, x: PlayedInput, prev?: Ticket, now = new Date()): Ticket {
  const own = src.created_by === 'user';
  const odds = x.legs.map((l) => Number(l.odds));
  const open = !src.status || src.status === 'pending';
  const bonus = new Set(x.legs.map((l) => l.match_id)).size === x.legs.length ? Math.round(bonusOn(odds) * 1e4) / 1e4 : 0;
  const p = manualTicketMetrics(x.legs).pAdj;
  const t: Ticket = {
    id: own ? src.id : `my-${src.id}`, kind: 'manual', variant: own ? src.variant : 'altfel',
    variant_label: own ? src.variant_label : (sectionTitle(src) ?? src.variant_label ?? 'Bilet').replace(' · ', ' '),
    created_by: 'user', followed: true, played_as: own ? src.played_as ?? String(src.id) : String(src.id),
    date: src.date, created_at: src.created_at,
    // un bilet terminat trecut acum nu consumă plafonul de azi
    played_at: prev?.played_at ?? src.played_at ?? (open ? now.toISOString() : src.created_at ?? src.date),
    total_odds: x.odds, ...(bonus > 0 ? { superbonus: bonus } : {}), p_ticket: p,
    stake: x.stake, stake_lei: x.stake, ...(x.cashout != null ? { cashout_lei: x.cashout } : {}), ...(x.hedge ? { hedge: x.hedge } : {}),
    legs: x.legs, ...(x.out.length ? { out_legs: x.out } : {}), legs_count: x.legs.length, settled_legs: 0, status: 'pending',
  };
  return settleTicket(t, new Map());
}
