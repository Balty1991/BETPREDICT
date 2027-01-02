import { bonusPart } from './value';
import type { Ticket } from './types';
import { isLostTicket } from './board';
import { settledOdds } from './robot';

/** Rubricile de bilete ale aplicației, definite într-un singur loc: aceleași nume, culori și reguli în
 *  Acasă, Bilete, Încheiate, Statistici și Căutare. */
export type SectionId = 'robot' | 'cornere' | 'sa' | 'zile' | 'claude' | 'muse' | 'piramida' | 'boost' | 'test' | 'extra' | 'plasate' | 'mele';

export interface SectionDef {
  id: SectionId;
  name: string;
  hint: string;
  /** Numele variabilei CSS cu accentul rubricii. */
  tone: string;
  /** Unde se văd biletele în joc ale rubricii. */
  live: string;
  match: (t: Ticket) => boolean;
}

// nou început (19.11.2026): biletele Robotului de dinainte nu se mai numără nicăieri
const RESET = '2026-11-19T06:45:00Z';
const fresh = (t: Ticket) => (t.created_at ?? '') >= RESET;
/** Făcut de mine în Generator (sau treaptă din Piramida mea), nu luat din rubricile aplicației. */
export const handMade = (t: Ticket) => t.created_by === 'user' && t.variant !== 'altfel';
/** Bilet al aplicației pe care l-am jucat: marcat „L-am pus”, și cel trecut cu „L-am jucat altfel”. */
export const placedApp = (t: Ticket) => !handMade(t) && (t.created_by === 'user' || !!t.followed);

export const SECTIONS: SectionDef[] = [
  { id: 'robot', name: 'Robot', hint: 'Cotă ~10, ~50 și bilete mari', tone: 'sec-robot', live: '/bilete?fila=robot', match: (t) => t.kind === 'acca_super' && !t.test && !t.extra && fresh(t) },
  { id: 'cornere', name: 'Cornere', hint: 'Goluri și cornere: ~10, ~50 și mari', tone: 'sec-cornere', live: '/bilete?fila=cornere', match: (t) => t.kind === 'acca_corners' && !t.test && !t.extra && fresh(t) },
  { id: 'sa', name: 'SuperAvantaj', hint: 'Plătește și la 2 goluri avans', tone: 'sec-sa', live: '/bilete?fila=sa', match: (t) => t.kind === 'acca_sa' },
  { id: 'zile', name: 'Pe zile', hint: 'Cele mai bune meciuri din fiecare zi', tone: 'sec-zile', live: '/bilete?fila=zile', match: (t) => t.kind === 'acca_week' },
  { id: 'claude', name: 'Claude', hint: 'Analiză meci cu meci', tone: 'sec-claude', live: '/bilete?fila=claude', match: (t) => t.kind === 'claude' },
  { id: 'muse', name: 'Muse', hint: 'Din statistici publice', tone: 'sec-muse', live: '/bilete?fila=muse', match: (t) => t.kind === 'muse' },
  { id: 'piramida', name: 'Piramidă', hint: 'Pași la cote mici', tone: 'sec-piramida', live: '/piramida', match: (t) => t.kind === 'pyramid' },
  { id: 'boost', name: 'Cote mărite', hint: 'Oferte Superbet cu cotă ridicată', tone: 'sec-boost', live: '/bilete', match: (t) => t.kind === 'acca_boost' && fresh(t) },
  { id: 'test', name: 'Test', hint: 'Idei încercate înainte de a fi folosite', tone: 'sec-test', live: '/bilete?fila=test', match: (t) => !!t.test && t.kind !== 'acca_sa' && fresh(t) },
  { id: 'extra', name: 'Variante în plus', hint: 'Al doilea set de bilete mari', tone: 'sec-extra', live: '/bilete?fila=extra', match: (t) => !!t.extra && !t.test && fresh(t) },
  { id: 'plasate', name: 'Plasate', hint: 'Biletele aplicației puse de tine', tone: 'sec-plasate', live: '/bilete?fila=plasate', match: placedApp },
  { id: 'mele', name: 'Ale mele', hint: 'Făcute de tine în Generator', tone: 'sec-mele', live: '/bilete?fila=mele', match: handMade },
];

export const sectionOf = (id: string | null | undefined) => SECTIONS.find((s) => s.id === id);

/** Cât am primit la 1 leu când am închis biletul mai devreme (cash out); null dacă nu l-am închis. */
export const cashed = (t: Ticket) => (t.cashout_lei != null && Number(t.stake_lei) > 0 ? t.cashout_lei / Number(t.stake_lei) : null);
/** Câștigat: a intrat tot sau l-am închis mai devreme cu mai mult decât miza. */
export const isWon = (t: Ticket) => { const c = cashed(t); return c != null ? c > 1 : t.status === 'won'; };
export const isSettled = (t: Ticket) => cashed(t) != null || t.status === 'won' || t.status === 'lost' || t.status === 'partial' || isLostTicket(t);
/** Cota la care s-a plătit biletul: cea scrisă, sau cea recalculată când o selecție a fost anulată ori pe jumătate. */
export const wonOdds = (t: Ticket) => cashed(t) ?? settledOdds(t) ?? t.total_odds ?? 0;
/** Cât încasezi la 1 leu: cota plătită, plus SuperBonusul aplicat pe câștig (ca în pipeline). */
export const paid = (t: Ticket) => { const c = cashed(t); if (c != null) return c; if (t.paid != null) return t.paid; const o = wonOdds(t); return o + bonusPart(t.superbonus) * Math.max(0, o - 1); };

export interface Tally { n: number; won: number; pending: number; profit: number; roi: number | null; best: number | null; expected: number; /** câte ar trebui să iasă după cote ca să fii pe zero */ even: number; /** cele mai multe câștigate în aceeași zi */ day: number }
/** Câștigate, terminate și rezultatul la miză egală (1 leu pe bilet). */
export function tally(list: Ticket[]): Tally {
  const done = list.filter(isSettled);
  const won = done.filter(isWon);
  const profit = done.reduce((s, t) => s + (cashed(t) ?? (isWon(t) || t.status === 'partial' ? paid(t) : 0)), 0) - done.length;
  return {
    n: done.length, won: won.length, pending: list.filter((t) => cashed(t) == null && (!t.status || t.status === 'pending') && !isLostTicket(t)).length,
    profit, roi: done.length ? profit / done.length : null, best: won.length ? Math.max(...won.map(wonOdds)) : null,
    expected: done.reduce((s, t) => s + (t.p_ticket ?? 0), 0),
    even: done.reduce((s, t) => s + (t.total_odds > 1 ? 1 / t.total_odds : 0), 0),
    day: Math.max(0, ...Object.values(won.reduce<Record<string, number>>((m, t) => { const d = t.date ?? '?'; m[d] = (m[d] ?? 0) + 1; return m; }, {}))),
  };
}

/** Treptele de cotă, aceleași la toate rubricile: cote de 10 și de 5.000 într-un singur procent nu spun nimic. */
export type Band = 'sub' | '10' | '50' | '100' | 'big';
export const BANDS: { id: Band; label: string; says: string; has: (o: number) => boolean }[] = [
  { id: 'sub', label: 'Sub 200', says: 'Toate biletele cu cota sub 200.', has: (o) => o < 200 },
  { id: '10', label: '~10', says: 'Biletele cu cota între 5 și 25.', has: (o) => o >= 5 && o < 25 },
  { id: '50', label: '~50', says: 'Biletele cu cota între 25 și 75.', has: (o) => o >= 25 && o < 75 },
  { id: '100', label: '~100', says: 'Biletele cu cota între 75 și 200.', has: (o) => o >= 75 && o < 200 },
  { id: 'big', label: '200+', says: 'La cotele astea iese rar câte unul. Abia după mii de bilete se vede dacă merg.', has: (o) => o >= 200 },
];
export const inBand = (list: Ticket[], id: Band) => { const b = BANDS.find((x) => x.id === id)!; return list.filter((t) => b.has(Number(t.total_odds) || 0)); };

/** Prea puține bilete pentru o concluzie: după cote, nici nu era de așteptat să iasă măcar 3. */
export const early = (t: Pick<Tally, 'n' | 'even'>) => t.n > 0 && t.even < 3;
/** Peste jumătate din câștiguri au venit în aceeași zi (de obicei bilete cu aceleași meciuri). */
export const oneDay = (t: Pick<Tally, 'won' | 'day'>) => t.won >= 3 && t.day > t.won / 2;

const VAR: Record<string, string> = {
  m5: 'sub 5', m10: '~10', m50: '~50', m100: '~100', m500: '~500',
  e10: '~10', e100: '~100', e500: '~500', e1000: '~1.000',
  w1: '3 zile', w2: '7 zile', w3: 'big win 4.000+', w4: 'big win 1.000+', w5: 'big win SuperAvantaj', week: '7 zile',
  c10: 'clasic ~10', c100: 'clasic ~100', c500: 'clasic ~500', c1000: 'clasic ~1.000',
  p120: 'Piramida 1,45', psa: 'SuperAvantaj', sa10: '~10', sa50: '~50', sa100: '~100', sa400: '~400', r2_10: '~10', r2_50: '~50', r2_100: '~100', p200v: 'Value 2.00', r43: 'R4-3', cote_marite: 'Cotă mărită',
};
/** Eticheta scurtă a tipului de bilet în rubrica lui: „~10”, „clasic ~100”, „SuperAvantaj”. */
export function variantLabel(t: Pick<Ticket, 'variant' | 'kind' | 'variant_label' | 'target_odds'>): string {
  const v = String(t.variant ?? '');
  if (VAR[v]) return VAR[v];
  const n = Number(v.replace(/^s/, ''));
  if (Number.isFinite(n) && n > 0) return `~${n.toLocaleString('ro-RO')}`;
  if (t.variant_label) return t.variant_label;
  return t.target_odds ? `~${t.target_odds.toLocaleString('ro-RO')}` : 'Altele';
}

/** Titlul unui bilet în liste: rubrica și tipul. */
export function sectionTitle(t: Ticket): string | undefined {
  if (t.kind === 'acca_r2') return `Robot 2 · ${variantLabel(t)}`;
  const s = t.test && t.kind !== 'acca_sa' ? sectionOf('test') : SECTIONS.find((x) => x.id !== 'mele' && x.id !== 'plasate' && x.match(t));
  if (!s) return undefined;
  const v = variantLabel(t);
  if (s.id === 'zile') return t.variant === 'w3' ? 'Big win 4.000+' : t.variant === 'w4' ? 'Big win 1.000+' : t.variant === 'w5' ? 'Big win SuperAvantaj' : `Bilet pe ${v}`;
  if (s.id === 'piramida' || s.id === 'boost') return v;
  if (s.id === 'test' && t.kind === 'acca_corners') return `Test · cornere ${v}`;
  if (s.id === 'sa') return `SuperAvantaj ${v}`;
  return `${s.name} · ${v}`;
}
