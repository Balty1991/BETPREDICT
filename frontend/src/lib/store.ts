/**
 * Stare locală persistentă (localStorage) — setări, bilet în construcție, biletele mele,
 * jurnalul local al propunerilor Robotului și retragerile din piramidă.
 * Jurnalul oficial e pe server (pipeline); acesta e doar pentru ce face utilizatorul pe dispozitiv.
 */
import { bonusPart } from './value';
import { useSyncExternalStore } from 'react';
import { WEEK_BUDGET } from './stake';
import type { Ticket, TicketLeg, PyramidHistoryRow } from './types';
import type { ManualPyr } from './manualPyr';

export interface Settings {
  minOdds: number;
  /** cota minimă aleasă din butoane; fără semn = a rămas din bara veche, mișcată din greșeală la derulare → revine la 1,15 (Alin, 2.01.2027) */
  minOddsSet?: boolean;
  theme: 'dark' | 'light';
  allowEstimatedOdds: boolean;
  defaultStake: number;
  /** banca ta, pentru miza sugerată pe bilete (lei) */
  bank?: number;
  /** bugetul săptămânal (lei), luni–duminică; Robotul nu sugerează peste el */
  weeklyBudget?: number;
  /** plafon pe zi, în lei (gol = 30% din bugetul săptămânii) */
  dailyCap?: number;
  /** arată și urmărește „variantele în plus” la biletele mari (când ai buget mai mare) */
  showExtra?: boolean;
  showTest?: boolean;
  /** arată doar biletele la care se întorc, în medie, măcar atâția lei din 100 (0 sau lipsă = toate) */
  minBack?: number;
  /** câte bilete se arată pe fiecare rubrică și cotă (vezi lib/counts); lipsă = toate */
  ticketCounts?: Record<string, number>;
  /** miza mea pe fiecare fel de bilet din „Ce joc azi” (lei); lipsă = cea din listă */
  planStakes?: Record<string, number>;
  /** contul meu Superbet, scris de mine: cât am depus și am retras în total, cât e acum în cont (lei) */
  wallet?: { in: number; out: number; now: number; at: string };
  pyramid: {
    startBank: number;
    withdrawSteps: number[];
    withdrawPct: number;
    targetMultiple: number;
    targetWithdrawPct: number;
  };
}

export interface Withdrawal { date: string; amount: number; note?: string }

export interface State {
  settings: Settings;
  slip: TicketLeg[];
  myTickets: Ticket[];
  /** bilete generate de Robot și afișate local (cheie zi) — salvare automată */
  robotLog: Record<string, Ticket[]>;
  /** propunerile zilnice de piramidă generate local */
  pyramidLog: Record<string, PyramidHistoryRow & { legs?: TicketLeg[] }>;
  withdrawals: Withdrawal[];
  /** arhivă: TOATE biletele generate de Robot în aplicație (inclusiv regenerările), pentru statistici */
  robotArchive: Ticket[];
  /** piramidele mele manuale (Piramidă → Manuală) */
  manualPyr?: ManualPyr[];
}

export const DEFAULT_SETTINGS: Settings = {
  minOdds: 1.15,
  theme: 'dark',
  allowEstimatedOdds: false,
  defaultStake: 10,
  weeklyBudget: WEEK_BUDGET,
  ticketCounts: {},
  pyramid: { startBank: 100, withdrawSteps: [3, 5, 7], withdrawPct: 0.3, targetMultiple: 8, targetWithdrawPct: 0.5 },
};

const KEY = 'betpredict.v3';
const listeners = new Set<() => void>();

/** Un bilet terminat de o săptămână păstrează meciurile, cotele și rezultatele; motivele și codurile Superbet nu mai folosesc nimănui. */
function slim(t: Ticket): Ticket {
  if (t.status !== 'won' && t.status !== 'lost' && t.status !== 'void' && t.status !== 'partial') return t;
  const last = t.legs.map((l) => l.kickoff_utc ?? '').sort().pop();
  if (!last || Date.now() - Date.parse(last) < 7 * 864e5 || !t.legs.some((l) => l.reasons || l.sb_pick || l.bb_picks || l.bb_steps)) return t;
  return { ...t, reasons: undefined, legs: t.legs.map((l) => ({ ...l, reasons: undefined, sb_pick: undefined, bb_picks: undefined, bb_steps: undefined })) };
}

/** Migrare 18.10: mizele vechi salvate în unitățile Robotului (banca piramidei, reinvestiri) nu sunt lei.
 * Fiecare bilet jucat primește miza reală în lei: cea pusă de Alin (stake_lei), altfel plafonată la miza sugerată maximă
 * (Pont ≈ 16% din buget, piramidă = doar miza de start). Duplicatele (același id) se elimină. */
export function sanitizeMine(list: Ticket[], budget: number): Ticket[] {
  const seen = new Set<string>();
  // „L-am jucat altfel” ia locul copiei simple „Plasat” a aceluiași bilet
  const replaced = new Set(list.map((t) => (t.played_as !== String(t.id) ? t.played_as : undefined)).filter(Boolean));
  const out: Ticket[] = [];
  for (const raw0 of list) {
    const t = (raw0.superbonus ?? 0) > 1 ? { ...raw0, superbonus: bonusPart(raw0.superbonus) } : raw0;
    const id = String(t.id);
    if (seen.has(id) || replaced.has(id)) continue;
    seen.add(id);
    if (!t.followed || t.stake_lei != null) { out.push(slim(t)); continue; }
    // 25.10: nu mai inventăm stake_lei din miza internă (umfla bugetul); budgetCost folosește miza de bază a regulii
    if (t.created_by !== 'user') { out.push(slim(t)); continue; }
    const raw = Number(t.stake) || 0;
    const lei = Math.min(raw, budget);
    out.push(slim({ ...t, stake: lei, stake_lei: lei }));
  }
  return out;
}

/** Plafonul arhivei locale a Robotului: arhiva se poate reface oricând din datele serverului,
 *  biletele utilizatorului nu. 2.000 de bilete întregi umpleau localStorage, iar scrierile noi
 *  (bifări „Plasat") picau în tăcere — bifele trăiau doar în sesiunea curentă și dispăreau la
 *  redeschiderea aplicației (raportat de Alin, 14.12.2026). */
const ARCHIVE_CAP = 600;

/** Cheie separată, mică, doar cu biletele utilizatorului („Plasat" / „Ale mele"). Starea mare
 *  (arhivă + jurnale) poate pica la scriere pe telefon; cheia mică se scrie prima la fiecare
 *  schimbare, iar la pornire bifările se refac din ea dacă starea mare le-a pierdut
 *  (raportat de Alin, 14.12.2026: bifele dispăreau la redeschiderea aplicației). */
const MINE_KEY = 'betpredict.mine.v1';
/** Oglinda aceleiași chei în sessionStorage: supraviețuiește garantat unui refresh în aceeași
 *  sesiune, chiar când WebView-ul telefonului pierde scrierile recente din localStorage
 *  (raportat din nou de Alin, 18.12.2026: bifări noi dispărute după refresh, cele vechi rămase). */
const MINE_SESSION_KEY = 'betpredict.mine.session.v1';

interface MinePayload { at?: number; tickets?: Ticket[] }

/** Semnătura datelor PROPRII ale utilizatorului din biletele lui (id + bifat + miză).
 *  Câmpurile reîmprospătate de server (scor, rezultat, cote) NU intră: ele se schimbă
 *  fără ca bifarea să se fi schimbat și nu au voie să facă stocarea locală să pară
 *  „mai nouă" decât copia din IndexedDB. */
const myLegs = (t: Ticket) => t.legs.map((l) => `${l.match_id}${l.selection}${l.my_result ? l.result : ''}`).join(',');
/** Ce am schimbat eu pe bilet („L-am jucat altfel”); gol la biletele obișnuite, ca semnătura lor să rămână cea veche. */
const mySig = (t: Ticket) => (t.played_as != null || t.cashout_lei != null ? `:${t.total_odds}:${t.cashout_lei ?? ''}:${myLegs(t)}` : '') + (t.hedge ? `:h${t.hedge.stake}:${t.hedge.odds}:${t.hedge.cash ?? ''}` : '');
export function mineSignature(tickets: Ticket[]): string {
  return tickets.map((t) => `${String(t.id)}:${t.followed ? 1 : 0}:${t.stake_lei ?? ''}:${t.stake ?? ''}${mySig(t)}`).join('|');
}

function writeMine(tickets: Ticket[]): boolean {
  // „at" se mișcă DOAR când bifările se schimbă cu adevărat. Înainte, orice salvare
  // (inclusiv rescrierea de la pornire din load()) ștampila cheia locală cu ora curentă,
  // iar restaurarea din IndexedDB — care compară timpii — era respinsă exact la pornirea
  // la rece unde era nevoie de ea: copia locală veche, fără bifările noi, părea „cea mai
  // nouă", deși bifările supraviețuiseră doar în IndexedDB (Alin, 19.12.2026, a treia
  // reapariție: bifări de dimineață dispărute seara, cele vechi rămase).
  let at = Date.now();
  const sig = mineSignature(tickets);
  let newest: MinePayload | null = null;
  for (const p of readMinePayloads()) if (!newest || (Number(p.at) || 0) > (Number(newest.at) || 0)) newest = p;
  if (newest && Number(newest.at) && mineSignature(newest.tickets ?? []) === sig) at = Number(newest.at);
  const payload = JSON.stringify({ at, tickets });
  let ok = false;
  try { localStorage.setItem(MINE_KEY, payload); ok = true; } catch { /* fără stocare */ }
  try { sessionStorage.setItem(MINE_SESSION_KEY, payload); } catch { /* fără stocare */ }
  return ok;
}

function readMinePayloads(): MinePayload[] {
  const out: MinePayload[] = [];
  try {
    const p = JSON.parse(localStorage.getItem(MINE_KEY) || 'null') as MinePayload | null;
    if (p && Array.isArray(p.tickets)) out.push(p);
  } catch { /* cheie stricată — o ignorăm */ }
  try {
    const p = JSON.parse(sessionStorage.getItem(MINE_SESSION_KEY) || 'null') as MinePayload | null;
    if (p && Array.isArray(p.tickets)) out.push(p);
  } catch { /* cheie stricată — o ignorăm */ }
  return out;
}

function readMine(): Ticket[] {
  // unim toate copiile (localStorage + oglinda de sesiune): la refresh contează cea mai nouă bifare,
  // indiferent care copie a apucat să se scrie pe disc
  const byId = new Map<string, Ticket>();
  for (const p of readMinePayloads()) for (const t of p.tickets ?? []) byId.set(String(t.id), t);
  return [...byId.values()];
}

/** Când a fost scrisă ultima dată cheia mică (localStorage sau oglinda de sesiune). */
export function mineStoredAt(): number {
  return Math.max(0, ...readMinePayloads().map((p) => Number(p.at) || 0));
}

/** Scrie starea în localStorage. Dacă nu încape, taie progresiv din arhiva Robotului (date
 *  recuperabile de pe server) și reîncearcă — o bifare a utilizatorului nu se pierde niciodată
 *  din cauza arhivei. Întoarce starea efectiv scrisă (posibil cu arhiva scurtată). */
function persist(s: State): State {
  writeMine(s.myTickets ?? []);
  let out = s;
  const shrink: Array<() => void> = [
    () => { /* întâi încercăm starea întreagă */ },
    () => { out = { ...out, robotArchive: (out.robotArchive ?? []).slice(-1200) }; },
    () => { out = { ...out, robotArchive: (out.robotArchive ?? []).slice(-ARCHIVE_CAP) }; },
    () => { out = { ...out, robotArchive: (out.robotArchive ?? []).slice(-300) }; },
    () => { out = { ...out, robotArchive: [] }; },
    () => {
      const ks = Object.keys(out.robotLog ?? {}).sort();
      if (ks.length > 14) { const keep = new Set(ks.slice(-14)); out = { ...out, robotLog: Object.fromEntries(Object.entries(out.robotLog).filter(([k]) => keep.has(k))) }; }
    },
  ];
  for (const step of shrink) {
    step();
    try {
      localStorage.setItem(KEY, JSON.stringify(out));
      // cheia mică se rescrie și DUPĂ starea mare: dacă prima scriere a picat pe spațiu plin,
      // tăierea arhivei de mai sus a eliberat locul între timp (18.12.2026)
      writeMine(out.myTickets ?? []);
      return out;
    } catch { /* spațiu plin — micșorăm și reîncercăm */ }
  }
  // cu sute de bilete puse, starea mare nu mai încape deloc și se pierdeau setările (tema, bugetul, mizele). Biletele
  // sunt oricum în cheia lor, iar la pornire load() le pune la loc; aici le lăsăm afară ca restul să se salveze.
  if (writeMine(out.myTickets ?? [])) try { localStorage.setItem(KEY, JSON.stringify({ ...out, myTickets: [] })); } catch { /* fără stocare */ }
  return out;
}

function load(): State {
  const empty: State = { settings: DEFAULT_SETTINGS, slip: [], myTickets: [], robotLog: {}, pyramidLog: {}, withdrawals: [], robotArchive: [] };
  try {
    const raw = localStorage.getItem(KEY);
    const reset = 'bp.stats.reset.2026-11-08';
    // dispozitiv nou / date șterse: resetarea din 08.11 nu mai are ce curăța — o marcăm ca făcută,
    // altfel la a doua pornire ar goli biletele salvate între timp (sau importate dintr-un backup)
    if (!raw) { try { localStorage.setItem(reset, '1'); } catch { /* fără stocare */ } const mine0 = readMine(); return mine0.length ? persist({ ...empty, myTickets: sanitizeMine(mine0, WEEK_BUDGET) }) : empty; }
    const s = JSON.parse(raw) as Partial<State>;
    // 1.01.2027: lista „Ce joc azi” are 65 de lei pe săptămână; cine a rămas pe vechea valoare implicită (50) primea „ai depășit” la lista recomandată
    const b65 = 'bp.budget.2027-01-01';
    if (!localStorage.getItem(b65)) {
      if (s.settings?.weeklyBudget === 50) s.settings = { ...s.settings, weeklyBudget: WEEK_BUDGET };
      try { localStorage.setItem(b65, '1'); } catch { /* fără stocare */ }
    }
    const budget = s.settings?.weeklyBudget ?? WEEK_BUDGET;
    if (!localStorage.getItem(reset)) {
      s.myTickets = [];
      s.robotArchive = [];
      s.robotLog = {};
      s.pyramidLog = {};
      s.withdrawals = [];
      try { localStorage.setItem(reset, '1'); } catch { /* fără stocare */ }
    }
    const out = {
      ...empty, ...s,
      myTickets: sanitizeMine(s.myTickets ?? [], budget),
      robotArchive: s.robotArchive ?? Object.entries(s.robotLog ?? {}).flatMap(([d, ts]) => (ts ?? []).map((t) => ({ ...t, date: t.date ?? d }))),
      settings: { ...DEFAULT_SETTINGS, ...(s.settings ?? {}), ...(s.settings?.minOddsSet ? {} : { minOdds: DEFAULT_SETTINGS.minOdds }), pyramid: { ...DEFAULT_SETTINGS.pyramid, ...(s.settings?.pyramid ?? {}) } },
    };
    // refacem bifările din cheia mică, dacă starea mare le-a pierdut la o scriere picată
    const mine = readMine();
    if (mine.length) {
      const byId = new Map(out.myTickets.map((t) => [String(t.id), t]));
      for (const t of mine) byId.set(String(t.id), t);
      out.myTickets = sanitizeMine([...byId.values()], budget);
    }
    return persist(out);
  } catch {
    const mine = readMine();
    return mine.length ? { ...empty, myTickets: sanitizeMine(mine, WEEK_BUDGET) } : empty;
  }
}

let state: State = typeof localStorage !== 'undefined' ? load() : { settings: DEFAULT_SETTINGS, slip: [], myTickets: [], robotLog: {}, pyramidLog: {}, withdrawals: [], robotArchive: [] };

export function getState() { return state; }
export function setState(fn: (s: State) => State) {
  state = fn(state);
  // păstrăm doar ultimele 60 de zile în jurnalele locale
  const keys = Object.keys(state.robotLog).sort();
  if (keys.length > 60) {
    const keep = new Set(keys.slice(-60));
    state = { ...state, robotLog: Object.fromEntries(Object.entries(state.robotLog).filter(([k]) => keep.has(k))) };
  }
  state = persist(state);
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) { listeners.add(l); return () => listeners.delete(l); }
/** Pentru salvarea automată: anunță orice schimbare a stării. */
export function subscribeState(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }

export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state), () => sel(state));
}

export const actions = {
  setSettings(patch: Partial<Settings>) { setState((s) => ({ ...s, settings: { ...s.settings, ...patch } })); },
  setPyramidRules(patch: Partial<Settings['pyramid']>) { setState((s) => ({ ...s, settings: { ...s.settings, pyramid: { ...s.settings.pyramid, ...patch } } })); },
  toggleSlip(leg: TicketLeg) {
    setState((s) => {
      const same = s.slip.find((l) => l.match_id === leg.match_id && l.market === leg.market && l.line === leg.line && l.selection === leg.selection);
      if (same) return { ...s, slip: s.slip.filter((l) => l !== same) };
      // Mai multe selecții de pe același meci rămân pe biletul manual (Bet Builder la Superbet).
      return { ...s, slip: [...s.slip, leg] };
    });
  },
  clearSlip() { setState((s) => ({ ...s, slip: [] })); },
  saveTicket(t: Ticket) { setState((s) => ({ ...s, myTickets: [t, ...s.myTickets.filter((x) => String(x.id) !== String(t.id) && String(x.id) !== t.played_as)] })); },
  removeTicket(id: Ticket['id']) { setState((s) => ({ ...s, myTickets: s.myTickets.filter((x) => x.id !== id) })); },
  updateTickets(list: Ticket[]) {
    setState((s) => {
      const byId = new Map(list.map((t) => [t.id, t]));
      // rezultatele vin de la server, dar miza, „jucat” și autorul rămân cele ale lui Alin
      return { ...s, myTickets: s.myTickets.map((t) => { const n = byId.get(t.id);
        // biletul schimbat de mine între timp („L-am jucat altfel”) nu se suprascrie cu o decontare a variantei vechi
        if (n && mySig(n) !== mySig(t)) return t;
        return n ? { ...n, followed: t.followed, stake: t.stake, stake_lei: t.stake_lei, created_by: t.created_by ?? n.created_by } : t; }) };
    });
  },
  logRobotTickets(date: string, tickets: Ticket[], replace = false) {
    setState((s) => {
      const prev = s.robotLog[date] ?? [];
      if (!replace && prev.length) return s;
      const known = new Set(s.robotArchive.map((t) => t.id));
      const add = tickets.filter((t) => !known.has(t.id)).map((t) => ({ ...t, date: t.date ?? date }));
      return { ...s, robotLog: { ...s.robotLog, [date]: tickets }, robotArchive: [...s.robotArchive, ...add].slice(-ARCHIVE_CAP) };
    });
  },
  updateRobotLog(date: string, tickets: Ticket[]) { setState((s) => ({ ...s, robotLog: { ...s.robotLog, [date]: tickets } })); },
  updateArchive(list: Ticket[]) {
    setState((s) => { const byId = new Map(list.map((t) => [t.id, t])); return { ...s, robotArchive: s.robotArchive.map((t) => byId.get(t.id) ?? t) }; });
  },
  logPyramid(date: string, row: PyramidHistoryRow & { legs?: TicketLeg[] }, replace = false) {
    setState((s) => (s.pyramidLog[date] && !replace ? s : { ...s, pyramidLog: { ...s.pyramidLog, [date]: row } }));
  },
  saveManualPyr(p: ManualPyr) { setState((s) => ({ ...s, manualPyr: [p, ...(s.manualPyr ?? []).filter((x) => x.id !== p.id)] })); },
  removeManualPyr(id: string) { setState((s) => ({ ...s, manualPyr: (s.manualPyr ?? []).filter((x) => x.id !== id) })); },
  addWithdrawal(w: Withdrawal) { setState((s) => ({ ...s, withdrawals: [...s.withdrawals, w] })); },
  removeWithdrawal(i: number) { setState((s) => ({ ...s, withdrawals: s.withdrawals.filter((_, k) => k !== i) })); },
  /** Import cu ÎMBINARE (nu suprascrie): biletele se unesc după id, zilele de piramidă după dată. */
  importState(json: string) {
    const parsed = JSON.parse(json) as Partial<State>;
    if (!parsed || typeof parsed !== 'object') throw new Error('format invalid');
    try { localStorage.setItem('bp.stats.reset.2026-11-08', '1'); } catch { /* fără stocare */ }
    setState((s) => mergeState(s, parsed));
  },
};

export function exportState(): string { return JSON.stringify(state, null, 2); }

const byId = <T extends { id: string | number }>(a: T[], b: T[] = []) => { const m = new Map<string, T>(); for (const t of [...a, ...b]) m.set(String(t.id), t); return [...m.values()]; };

export function mergeState(s: State, p: Partial<State>): State {
  const robotLog = { ...s.robotLog };
  for (const [d, ts] of Object.entries(p.robotLog ?? {})) robotLog[d] = byId(robotLog[d] ?? [], ts);
  const wkey = (w: Withdrawal) => JSON.stringify(w);
  const wd = new Map(s.withdrawals.map((w) => [wkey(w), w])); for (const w of p.withdrawals ?? []) wd.set(wkey(w), w);
  return {
    ...s,
    settings: { ...s.settings, ...(p.settings ?? {}), pyramid: { ...s.settings.pyramid, ...(p.settings?.pyramid ?? {}) } },
    myTickets: byId(s.myTickets, p.myTickets),
    robotArchive: byId(s.robotArchive, p.robotArchive).slice(-ARCHIVE_CAP),
    robotLog,
    pyramidLog: { ...(p.pyramidLog ?? {}), ...s.pyramidLog, ...Object.fromEntries(Object.entries(p.pyramidLog ?? {}).filter(([d, r]) => r.result && r.result !== 'pending' && !(s.pyramidLog[d]?.result && s.pyramidLog[d].result !== 'pending'))) },
    withdrawals: [...wd.values()],
    manualPyr: byId(s.manualPyr ?? [], p.manualPyr ?? []),
  };
}

/** Cod de sincronizare (fără server, fără secrete): JSON comprimat gzip + base64url. */
export async function exportSyncCode(): Promise<string> {
  const { slip: _slip, ...rest } = state; void _slip;
  const bytes = new TextEncoder().encode(JSON.stringify(rest));
  let out: Uint8Array = bytes;
  if (typeof CompressionStream !== 'undefined') {
    out = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  }
  let bin = ''; for (let i = 0; i < out.length; i++) bin += String.fromCharCode(out[i]);
  return (typeof CompressionStream !== 'undefined' ? 'BP1' : 'BP0') + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function importSyncCode(code: string): Promise<void> {
  const c = code.trim();
  const kind = c.slice(0, 3);
  if (kind !== 'BP1' && kind !== 'BP0') throw new Error('cod invalid');
  const b64 = c.slice(3).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  const txt = kind === 'BP1'
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : new TextDecoder().decode(bytes);
  actions.importState(txt);
}
