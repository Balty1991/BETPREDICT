import { useMemo } from 'react';
import { getJSON, useAsync } from './fetcher';
import { loadTickets, loadTicketsHistoryLite } from './data';
import { addDays, todayRo } from './format';
import { isLostTicket } from './board';
import { getState, subscribeState, useStore } from './store';
import { isNativeApp, nativeNotify } from './native';
import { madeValue } from './value';
import { budgetBase } from './stake';
import type { SectionId } from './sections';
import type { Ticket } from './types';

/** „Câte bilete vrei” (Setări): câte bilete se arată pe fiecare rubrică și treaptă de cotă.
 *  Robotul le face pe server, pentru toată lumea la fel; aici alegem câte din ele apar pe telefonul acesta. */
export interface CountTier {
  key: string;
  label: string;
  /** Câte face Robotul cel mult. */
  max: number;
  /** `true` = pe zi; altfel câte stau în joc deodată. */
  daily: boolean;
  odds: number;
}
export interface CountGroup { id: SectionId | 'r2'; name: string; kind: string; tiers: CountTier[] }

const tiers = (kind: string, rows: [string, string, number, boolean, number][]): CountTier[] =>
  rows.map(([v, label, max, daily, odds]) => ({ key: `${kind}:${v}`, label, max, daily, odds }));

export const COUNT_GROUPS: CountGroup[] = [
  { id: 'robot', name: 'Robot', kind: 'acca_super', tiers: tiers('acca_super', [['s10', 'Cotă ~10', 4, true, 12], ['s50', 'Cotă ~50', 3, true, 50], ['s100', 'Cotă 100+', 2, false, 120], ['s500', 'Cotă 500+', 1, false, 600]]) },
  { id: 'cornere', name: 'Cornere', kind: 'acca_corners', tiers: tiers('acca_corners', [['10', 'Cotă ~10', 4, true, 12], ['50', 'Cotă ~50', 3, true, 50], ['100', 'Cotă 100+', 2, false, 120], ['500', 'Cotă 500+', 1, false, 600]]) },
  { id: 'sa', name: 'SuperAvantaj', kind: 'acca_sa', tiers: tiers('acca_sa', [['sa10', 'Cotă ~10', 3, true, 10], ['sa50', 'Cotă ~50', 1, false, 50], ['sa100', 'Cotă ~100', 1, false, 105], ['sa400', 'Cotă ~300–500', 1, false, 400]]) },
  { id: 'zile', name: 'Pe zile', kind: 'acca_week', tiers: tiers('acca_week', [['w1', '3 zile, ~70', 2, false, 70], ['w2', '7 zile, ~300', 3, false, 300], ['w3', 'Big win 4.000+', 1, false, 5000], ['w4', 'Big win 1.000+', 1, false, 1500], ['w5', 'Big win SuperAvantaj', 1, false, 1200]]) },
  { id: 'claude', name: 'Claude', kind: 'claude', tiers: tiers('claude', [['e10', 'Cotă ~10', 1, true, 10], ['e100', 'Cotă ~100', 1, true, 110], ['e500', 'Cotă ~500', 1, true, 500], ['e1000', 'Cotă ~1.000', 1, true, 1000], ['week', '7 zile, ~300', 3, false, 300]]) },
  { id: 'muse', name: 'Muse', kind: 'muse', tiers: tiers('muse', [['m10', 'Cotă ~10', 1, true, 10], ['m50', 'Cotă ~50', 1, true, 50], ['m100', 'Cotă ~100', 1, true, 110], ['m500', 'Cotă ~500', 1, true, 500]]) },
  { id: 'r2', name: 'Robot 2', kind: 'acca_r2', tiers: tiers('acca_r2', [['r2_10', 'Cotă ~10', 2, true, 10], ['r2_50', 'Cotă ~50', 1, false, 50], ['r2_100', 'Cotă ~100', 1, false, 110]]) },
];
const TIER = new Map(COUNT_GROUPS.flatMap((g) => g.tiers).map((t) => [t.key, t]));

export type Counts = Record<string, number>;

/** Câte bilete vrea utilizatorul pe treapta asta (implicit toate câte face Robotul). */
export function wanted(counts: Counts | undefined, key: string): number {
  const max = TIER.get(key)?.max ?? Infinity, n = counts?.[key];
  return n == null || !Number.isFinite(n) ? max : Math.max(0, Math.min(max, n));
}
/** O treaptă e limitată doar dacă s-a ales sub maximum: la maximum nu se ascunde nimic. */
const limited = (counts: Counts | undefined, key: string) => wanted(counts, key) < (TIER.get(key)?.max ?? Infinity);

/** Treapta unui bilet; `null` la cele fără limită (piramide, cote mărite, Test, variante în plus). */
export function tierKey(t: Ticket): string | null {
  return t.extra || isTrial(t) ? null : keyOf(t);
}
/** Biletele de probă ale Robotului și ale cornerelor: nu ocupă locuri, dar nu apar nici pe o cotă limitată de tine. */
const isTrial = (t: Ticket) => !!t.test && t.kind !== 'acca_sa' && t.kind !== 'acca_r2';
function keyOf(t: Ticket): string | null {
  const v = String(t.variant ?? '');
  // biletele de peste 500 stau pe treapta „500+”
  const k = t.kind === 'acca_super' && /^s1000+$/.test(v) ? 's500' : t.kind === 'acca_corners' && /^1000+$/.test(v) ? '500' : v;
  const key = `${t.kind}:${k}`;
  return TIER.has(key) ? key : null;
}

const open = (t: Ticket) => (!t.status || t.status === 'pending') && !isLostTicket(t);

/** Biletele care nu se arată după alegerea din Setări.
 *  Pe zi: primele N ale zilei, chiar dacă s-au terminat. În joc deodată: primele N neterminate, iar când unul se termină vine următorul.
 *  Ordinea e cea în care au apărut, ca lista să nu se schimbe de la o oră la alta. Aceeași regulă o au notificările:
 *  serverul grupează biletele (publish/notify.py), telefonul alege (mobile/…/Choice.java).
 *  Un bilet marcat „Îl joc” se vede mereu și își ocupă locul. */
export function hiddenTickets(tickets: Ticket[], counts: Counts | undefined, mine: ReadonlySet<string>): Set<string> {
  const hidden = new Set<string>();
  if (!counts || ![...TIER.keys()].some((k) => limited(counts, k))) return hidden;
  const groups = new Map<string, Map<string, Ticket>>();
  for (const t of tickets) {
    if (isTrial(t)) {
      const k = keyOf(t);
      if (k && limited(counts, k) && !mine.has(String(t.id))) hidden.add(String(t.id));
      continue;
    }
    const key = tierKey(t);
    if (!key || !limited(counts, key)) continue;
    const daily = TIER.get(key)!.daily;
    if (!daily && !open(t)) continue;
    const g = daily ? `${key}|${t.date ?? ''}` : key;
    if (!groups.has(g)) groups.set(g, new Map());
    groups.get(g)!.set(String(t.id), t);
  }
  for (const [g, list] of groups) {
    const n = wanted(counts, g.split('|')[0]);
    const order = [...list.values()].sort((a, b) => Number(mine.has(String(b.id))) - Number(mine.has(String(a.id)))
      || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
    for (const t of order.slice(n)) if (!mine.has(String(t.id))) hidden.add(String(t.id));
  }
  return hidden;
}

/** Câte bilete aduce alegerea: noi pe zi, lungi în joc deodată, și cât costă cele zilnice la miza sugerată. */
export function countSummary(counts: Counts | undefined, budget: number) {
  let day = 0, live = 0, lei = 0;
  for (const g of COUNT_GROUPS) for (const t of g.tiers) {
    const n = wanted(counts, t.key);
    if (!t.daily) { live += n; continue; }
    day += n;
    lei += n * (budgetBase({ kind: g.kind, total_odds: t.odds, status: 'pending', legs: [] } as unknown as Ticket, budget) ?? 0);
  }
  return { day, live, lei };
}

/** O selecție scurtă: un bilet pe zi la Robot și SuperAvantaj, plus cele lungi ale SuperAvantajului. */
export const FEW: Counts = Object.fromEntries([...TIER.keys()].map((k) => [k, ['acca_super:s10', 'acca_sa:sa10', 'acca_sa:sa50', 'acca_sa:sa100', 'acca_sa:sa400'].includes(k) ? 1 : 0]));

type Doc = { today?: Ticket[]; history?: Ticket[] };
const NONE: Ticket[] = [];

/** Filtrul de bilete al telefonului, același pe toate paginile: se calculează din toate biletele, nu doar din cele ale paginii. */
export function useTicketLimit() {
  const counts = useStore((s) => s.settings.ticketCounts);
  const my = useStore((s) => s.myTickets);
  const minBack = useStore((s) => s.settings.minBack ?? 0);
  const today = todayRo();
  const on = useMemo(() => [...TIER.keys()].some((k) => limited(counts, k)), [counts]);
  const all = useAsync(async () => {
    if (!on) return NONE;
    const doc = (who: string) => getJSON<Doc>(`api/${who}.json`).catch(() => null);
    const [day, lite, claude, muse] = await Promise.all([loadTickets(today), loadTicketsHistoryLite(), doc('claude'), doc('muse')]);
    const from = addDays(today, -21); // un bilet lung nu stă în joc mai mult
    // un bilet apare în mai multe fișiere: rămâne varianta din fișierul rubricii (la Muse treapta e pusă după cota reală)
    const list = [...lite, ...(day?.tickets ?? []), ...[claude, muse].flatMap((d) => [...(d?.history ?? []), ...(d?.today ?? [])])].filter((t) => (t.date ?? '') >= from);
    return [...new Map(list.map((t) => [String(t.id), t])).values()];
  }, [on, today]);
  const mine = useMemo(() => new Set(my.filter((t) => t.followed).flatMap((t) => [String(t.id), ...(t.played_as ? [t.played_as] : [])])), [my]);
  const hidden = useMemo(() => hiddenTickets(all.data ?? NONE, counts, mine), [all.data, counts, mine]);
  return useMemo(() => {
    /** Sub limita aleasă la „Se întorc cel puțin”. Cele puse de mine și cele nemăsurate rămân la vedere. */
    const weak = (t: Ticket) => minBack > 0 && t.created_by !== 'user' && !mine.has(String(t.id)) && (madeValue(t) ?? 1) * 100 < minBack - 0.5;
    return {
    on, loading: on && all.loading && !all.data?.length,
    show: (t: Ticket) => !hidden.has(String(t.id)) && !weak(t),
    minBack,
    /** Ascuns doar de limita de valoare. */
    weak: (t: Ticket) => !hidden.has(String(t.id)) && weak(t),
    /** Treapta e oprită din Setări (0 bilete). */
    off: (key: string) => wanted(counts, key) === 0,
    want: (key: string) => wanted(counts, key),
    /** Câte bilete în joc ale rubricii sunt ascunse de alegere. */
    hiddenIn: (kind: string) => (all.data ?? NONE).filter((t) => t.kind === kind && !!tierKey(t) && open(t) && hidden.has(String(t.id))).length,
  }; }, [on, all.loading, all.data, hidden, counts, mine, minBack]);
}

/** O singură dată (2.01.2027): rămân pornite doar „Ce joc azi”, Cash Out și câștigurile; restul se pot porni din Setări. */
const FOCUS = 'bp.notify.focus.v1';
export function focusNotifications() {
  if (!isNativeApp() || localStorage.getItem(FOCUS)) return;
  nativeNotify.setPrefs({ tickets_new: false, tickets_lost: false, pyramid: false, weekly: false, legs: false }).then(() => localStorage.setItem(FOCUS, '1'), () => {});
}

/** Alegerea ajunge și la notificările aplicației Android, care verifică biletele în fundal, fără site. Doar treptele limitate. */
export function startCountSync() {
  if (!isNativeApp()) return;
  let last = '';
  const send = () => {
    const c = getState().settings.ticketCounts;
    const out = Object.fromEntries([...TIER.keys()].filter((k) => limited(c, k)).map((k) => [k, wanted(c, k)]));
    const sig = JSON.stringify(out);
    if (sig === last) return;
    last = sig;
    nativeNotify.setPrefs({ ticket_counts: out }).catch(() => { last = ''; });
  };
  send();
  subscribeState(send);
}
