import { isLostTicket } from '@/lib/board';
import { cashed, sectionTitle } from '@/lib/sections';
import { tierLabel } from '@/components/TicketCard';
import type { Ticket } from '@/lib/types';

/** Tipuri și utilitare comune filelor din pagina Bilete (Robot, Cornere, Test). */

// nou început (19.11.2026): biletele Robotului de dinainte nu mai apar; cele jucate de mine rămân
export const TICKETS_RESET = '2026-11-19T06:45:00Z';
export const afterReset = (t: Ticket) => (t.created_at ?? '') >= TICKETS_RESET;

export const firstKick = (t: Ticket) => Math.min(...t.legs.map((l) => (l.kickoff_utc ? Date.parse(l.kickoff_utc) : Infinity)));
export const finished = (t: Ticket) => cashed(t) != null || t.status === 'won' || t.status === 'lost' || t.status === 'void' || t.status === 'partial' || isLostTicket(t);
/** Toate meciurile au trecut de peste 3 zile și tot lipsește un rezultat (sursa nu l-a dat): nu mai e „în joc”. */
export const noResult = (t: Ticket, now: number) => !finished(t) && t.legs.length > 0 && t.legs.every((l) => l.result || (!!l.kickoff_utc && Date.parse(l.kickoff_utc) < now - 72 * 3600_000));
export const isShort = (t: Ticket) => t.kind === 'acca_super' && t.variant === 's10';
export const isMid = (t: Ticket) => t.kind === 'acca_super' && t.variant === 's50';
export const isLong = (t: Ticket) => t.kind === 'acca_super' && t.variant !== 's10' && t.variant !== 's50';
export const isCorner = (t: Ticket) => t.kind === 'acca_corners';
export const cornerDay = (t: Ticket) => isCorner(t) && (t.variant === '10' || t.variant === '50');
export const mine = (t: Ticket) => t.created_by === 'user' || !!t.followed;
export const dayOf = (t: Ticket) => t.date ?? t.created_at?.slice(0, 10) ?? '';
/** Mai multe bilete de același fel deodată (până la trei „pe 7 zile”): numerotate, ca să nu se confunde. */
export const numbered = (list: Ticket[], title: (t: Ticket) => string | undefined) => (t: Ticket) => {
  const same = list.filter((x) => x.kind === t.kind && x.variant === t.variant);
  return same.length > 1 && (t.kind === 'acca_week' || t.variant === 'week') ? `${title(t) ?? 'Bilet'} · ${same.indexOf(t) + 1}` : title(t);
};
export const rowTitle = (t: Ticket) => (t.kind === 'acca_super' ? `Cotă ${tierLabel(t)}` : t.kind === 'acca_week' || t.kind === 'acca_sa' || t.kind === 'acca_r2' ? sectionTitle(t) : undefined);
export const byOdds = (a: Ticket, b: Ticket) => (a.total_odds ?? 0) - (b.total_odds ?? 0);
export const byKick = (a: Ticket, b: Ticket) => firstKick(a) - firstKick(b);
export const byNewest = (a: Ticket, b: Ticket) => dayOf(b).localeCompare(dayOf(a)) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true });

export const pct = (x: number | null | undefined) => (x == null ? '–' : `${x >= 0 ? '+' : ''}${Math.round(x * 100)}%`);
export const bigLbl = (v: string) => `~${Number(v.replace(/^s/, '')).toLocaleString('ro-RO')}`;

export type Tone = 'primary' | 'info' | 'sec-robot' | 'sec-cornere' | 'sec-zile' | 'sec-sa' | 'sec-test' | 'sec-extra' | 'sec-plasate' | 'sec-mele';
export type Last = { variant: string; status: string; odds: number; day: string };

/** Câte bilete s-au terminat, câte au ieșit și câte erau de așteptat după șansă (pe hârtie, miză egală). */
export type Agg = { n: number; won: number; lost: number; pending: number; expected: number; roi: number | null; best: number | null };
export type NearT = { id: number; variant: string | null; odds: number | null; day: string; missed: number; legs: number; won?: number; by: string[] };
export type Near = { lost: number; one: number; two: number; by_market: { label: string; n: number }[]; tickets?: NearT[] };
export type TrackDoc = { since: string | null; short: Agg; mid?: Agg; long: Agg; all: Agg; extra?: Agg; test?: Agg; test_r43?: Agg; test_near?: Near; leg_hit: number | null; legs: number;
  last: Last[]; today_short?: { made: number; matches: number } | null; near?: Near };
export type CornerDoc = { since: string | null; all: Agg; extra?: Agg; test?: Agg; test_near?: Near; tiers: ({ variant: string; target: number } & Agg)[]; leg_hit: number | null; legs: number;
  active_target: number; active_max: number; last: Last[]; near?: Near };
export type RuleRow = { rule: string; label: string; n: number; n_rest: number; roi: number | null; roi_rest: number | null; z: number; status: 'proba' | 'oprita' | 'confirmata' | 'neclar' };
export type RuleDoc = { since: string; checked_week: string | null; min_n: number; off: string[]; rules: RuleRow[] };

export const sumAgg = (xs: (Agg | null | undefined)[]): Agg | null => {
  const ys = xs.filter((x): x is Agg => !!x);
  if (!ys.length) return null;
  const n = ys.reduce((s, x) => s + x.n, 0);
  return {
    n, won: ys.reduce((s, x) => s + x.won, 0), lost: ys.reduce((s, x) => s + x.lost, 0), pending: ys.reduce((s, x) => s + x.pending, 0),
    expected: ys.reduce((s, x) => s + x.expected, 0), roi: n ? ys.reduce((s, x) => s + (x.roi ?? 0) * x.n, 0) / n : null,
    best: ys.reduce<number | null>((b, x) => (x.best != null && (b == null || x.best > b) ? x.best : b), null),
  };
};
