/**
 * Copie de rezervă completă + salvare automată.
 *
 * - Fișierul de backup (v2) conține starea aplicației (biletele tale, „Îl joc”, arhiva, piramida, retragerile,
 *   setările) PLUS cheile locale ale ecranelor (piramidele tale, presetările generatorului, ordinea paginii).
 *   Tokenul de sincronizare (bp-cloud-*) nu intră niciodată în backup.
 * - Salvare automată: la fiecare schimbare (după 20 s de liniște) și la pornire, o copie pe zi în IndexedDB
 *   (ultimele 7 zile), restaurabilă din Setări. În aplicația Android, aceeași copie se scrie și ca fișier în
 *   Descărcări/BetPredict (rămâne și după dezinstalare), ca s-o poți importa pe orice dispozitiv.
 * - Importul îmbină (nu șterge nimic); cheile locale se completează doar unde lipsesc pe acest dispozitiv.
 */
import { actions, getState, mineSignature, mineStoredAt, subscribeState, type State } from './store';
import { isNativeApp } from './native';
import { restoreMineFromNative, saveMineNative } from './mineNative';
import { roDay } from './format';
import type { Ticket } from './types';

export const SCHEMA = 'betpredict.backup.v2';
const EXTRA_RE = /^(bp[._]|BB_)/;
const K_LAST_FILE = 'bp.backup.lastFile';
const K_LAST_AUTO = 'bp.backup.lastAuto';
const K_AUTO_OFF = 'bp.backup.autoOff';
const KEEP_DAYS = 7;

export interface BackupFile {
  schema: typeof SCHEMA;
  created_at: string;
  device: string;
  state: Omit<State, 'slip'>;
  extra: Record<string, string>;
}

function ls(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string | null) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* plin */ } }

function device(): string {
  const ua = navigator.userAgent;
  return isNativeApp() ? 'Aplicația Android' : /Android|iPhone|iPad/.test(ua) ? 'Telefon (browser)' : 'PC';
}

function extras(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !EXTRA_RE.test(k) || k.startsWith('bp.backup.')) continue;
      const v = localStorage.getItem(k);
      if (v != null) out[k] = v;
    }
  } catch { /* fără stocare */ }
  return out;
}

export function buildBackup(): BackupFile {
  const { slip: _slip, ...state } = getState(); void _slip;
  return { schema: SCHEMA, created_at: new Date().toISOString(), device: device(), state, extra: extras() };
}

export const backupJson = () => JSON.stringify(buildBackup());

/** Importă un backup v2 sau unul vechi (starea brută). Întoarce câte chei locale s-au completat. */
export function restoreBackup(json: string): { extras: number } {
  const p = JSON.parse(json) as Partial<BackupFile> & Partial<State>;
  if (!p || typeof p !== 'object') throw new Error('format invalid');
  if (p.schema === SCHEMA) {
    if (!p.state || typeof p.state !== 'object') throw new Error('backup fără date');
    actions.importState(JSON.stringify(p.state));
    let n = 0;
    for (const [k, v] of Object.entries(p.extra ?? {})) {
      if (!EXTRA_RE.test(k) || k.startsWith('bp-cloud') || typeof v !== 'string') continue;
      if (ls(k) == null) { lsSet(k, v); n++; }
    }
    return { extras: n };
  }
  actions.importState(json);
  return { extras: 0 };
}

export function downloadBackup() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(buildBackup(), null, 1)], { type: 'application/json' }));
  a.download = `betpredict-backup-${roDay(new Date())}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  lsSet(K_LAST_FILE, String(Date.now()));
}

// ── instantanee automate (IndexedDB) ──────────────────────────────────────────
interface Snap { day: string; at: number; tickets: number; json: string }

function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    if (typeof indexedDB === 'undefined') { rej(new Error('IndexedDB indisponibil')); return; }
    const r = indexedDB.open('betpredict-backup', 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('snaps')) d.createObjectStore('snaps', { keyPath: 'day' });
      // v2 (18.12.2026): depozit separat, mic, doar cu biletele utilizatorului („Plasat")
      if (!d.objectStoreNames.contains('mine')) d.createObjectStore('mine');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function txOn<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then((d) => new Promise<T>((res, rej) => {
    const t = d.transaction(store, mode); const rq = fn(t.objectStore(store));
    t.oncomplete = () => { d.close(); res(rq.result); };
    t.onerror = () => { d.close(); rej(t.error); };
  }));
}
function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return txOn('snaps', mode, fn);
}

// ── înregistrarea mică „Plasat" (IndexedDB) ───────────────────────────────────
/** Doar biletele utilizatorului, într-o singură înregistrare mică: se scrie repede (nu așteaptă
 *  instantaneul complet de 1–2 MB), deci bifarea ajunge pe disc aproape imediat. La pornire se
 *  reface din ea doar dacă e MAI NOUĂ decât cheia din localStorage — altfel ar putea readuce
 *  un bilet scos între timp. */
interface MineRec { at: number; tickets: Ticket[] }

async function saveMineRecord(tickets: Ticket[]): Promise<void> {
  try {
    // nu reștampilăm înregistrarea cu același conținut: „at" rămâne ora bifării reale,
    // altfel o stare mai săracă, salvată mai târziu, ar părea „mai nouă" decât bifările
    // și restaurarea de la pornire n-ar mai putea deosebi copiile (19.12.2026)
    const cur = await readMineRecord();
    if (cur && mineSignature(cur.tickets) === mineSignature(tickets)) return;
    await txOn('mine', 'readwrite', (s) => s.put({ at: Date.now(), tickets } satisfies MineRec, 'current'));
  } catch { /* fără IndexedDB */ }
}

async function readMineRecord(): Promise<MineRec | null> {
  try {
    const r = await txOn<MineRec | undefined>('mine', 'readonly', (s) => s.get('current') as IDBRequest<MineRec | undefined>);
    return r && Array.isArray(r.tickets) ? r : null;
  } catch { return null; }
}

async function restoreMineFromRecord(): Promise<void> {
  const rec = await readMineRecord();
  if (!rec?.tickets.length) return;
  if (rec.at <= mineStoredAt()) return; // stocarea locală e la fel de nouă — nimic de refăcut
  const have = new Set(getState().myTickets.map((t) => String(t.id)));
  const missing = rec.tickets.filter((t) => !have.has(String(t.id)));
  if (missing.length) actions.importState(JSON.stringify({ myTickets: missing }));
}

export async function listSnapshots(): Promise<Omit<Snap, 'json'>[]> {
  try {
    const all = await tx<Snap[]>('readonly', (s) => s.getAll() as IDBRequest<Snap[]>);
    return all.map(({ json: _j, ...r }) => { void _j; return r; }).sort((a, b) => b.day.localeCompare(a.day));
  } catch { return []; }
}

export async function restoreSnapshot(day: string) {
  const s = await tx<Snap | undefined>('readonly', (st) => st.get(day) as IDBRequest<Snap | undefined>);
  if (!s) throw new Error('copia nu mai există');
  return restoreBackup(s.json);
}

/** La pornire: dacă stocarea locală a pierdut bifări recente (scrieri neajunse pe disc la
 *  închiderea aplicației de pe telefon), le refacem din cel mai nou instantaneu automat —
 *  el e scris din memoria aplicației la trecerea în fundal, deci e mai nou decât starea
 *  care a apucat să se piardă. Îmbinăm doar biletele utilizatorului; restul stării nu se atinge. */
async function restoreMineFromSnapshots(): Promise<void> {
  try {
    const all = await tx<Snap[]>('readonly', (s) => s.getAll() as IDBRequest<Snap[]>);
    if (!all.length) return;
    const newest = all.sort((a, b) => b.at - a.at)[0];
    // un instantaneu mai vechi decât cheia locală nu reface nimic: ar putea readuce bifări scoase între timp
    if (newest.at <= mineStoredAt()) return;
    const p = JSON.parse(newest.json) as Partial<BackupFile>;
    const theirs = p.state?.myTickets ?? [];
    if (!theirs.length) return;
    const have = new Set(getState().myTickets.map((t) => String(t.id)));
    const missing = theirs.filter((t) => !have.has(String(t.id)));
    if (missing.length) actions.importState(JSON.stringify({ myTickets: missing }));
  } catch { /* fără instantanee — nimic de refăcut */ }
}

function fingerprint(json: string): string {
  // O singură serializare (făcută la salvare), apoi FNV pe tot șirul: ~ms chiar la 1–2 MB. Pe eșantion nu merge:
  // o miză 5 → 6 sau un rezultat schimbat pot cădea între caracterele luate și copia n-ar mai fi actualizată.
  // Sărim antetul (created_at se schimbă la fiecare apel): de la „device” încolo e doar conținutul.
  const from = Math.max(0, json.indexOf('"device"'));
  let h = 2166136261;
  for (let i = from; i < json.length; i++) { h ^= json.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${json.length - from}:${(h >>> 0).toString(36)}`;
}

export interface AutoStatus { enabled: boolean; lastAuto: number; lastFile: number; nativePath: string | null; error: string | null }
let status: AutoStatus = {
  enabled: ls(K_AUTO_OFF) !== '1', lastAuto: Number(ls(K_LAST_AUTO) || 0), lastFile: Number(ls(K_LAST_FILE) || 0), nativePath: ls('bp.backup.nativePath'), error: null,
};
const subs = new Set<(s: AutoStatus) => void>();
const emit = (p: Partial<AutoStatus>) => { status = { ...status, ...p }; subs.forEach((f) => f(status)); };
export const autoStatus = () => status;
export function onAutoStatus(f: (s: AutoStatus) => void) { subs.add(f); return () => { subs.delete(f); }; }
export function setAutoBackup(on: boolean) { lsSet(K_AUTO_OFF, on ? null : '1'); emit({ enabled: on }); if (on) void autoSaveNow(); }

let lastPrint = '';
let saving: Promise<void> | null = null;
let saveDirty = false;

/** Salvează instantaneul zilei (și fișierul din Descărcări în aplicația Android) dacă s-a schimbat ceva. */
export function autoSaveNow(force = false): Promise<void> {
  if (!status.enabled && !force) return Promise.resolve();
  // o salvare e deja în curs: NU pierdem cererea — o marcăm și o rulăm imediat după cea curentă.
  // Altfel bifarea făcută în timpul salvării rămânea doar în instantaneul vechi (18.12.2026).
  if (saving) { saveDirty = true; return saving; }
  saving = (async () => {
    try {
      const b = buildBackup();
      const nTickets = b.state.myTickets.length + b.state.robotArchive.length + (b.state.manualPyr?.length ?? 0);
      const empty = nTickets === 0 && !Object.keys(b.state.pyramidLog).length && !b.state.withdrawals.length;
      const json = JSON.stringify(b);
      const fp = fingerprint(json);
      if (!force && (fp === lastPrint || empty)) return; // nu suprascriem o copie bună cu una goală
      const day = roDay(new Date());
      await tx('readwrite', (s) => s.put({ day, at: Date.now(), tickets: nTickets, json } satisfies Snap));
      const days = (await listSnapshots()).map((x) => x.day);
      for (const d of days.slice(KEEP_DAYS)) await tx('readwrite', (s) => s.delete(d));
      let nativePath = status.nativePath;
      if (isNativeApp()) {
        try {
          const r = await nativeSave(json, day);
          nativePath = r.path; lsSet('bp.backup.nativePath', r.path);
        } catch (e) { emit({ error: `Fișierul din telefon: ${String((e as Error)?.message ?? e)}` }); }
      }
      lastPrint = fp;
      lsSet(K_LAST_AUTO, String(Date.now()));
      emit({ lastAuto: Date.now(), nativePath, error: isNativeApp() && nativePath == null ? status.error : null });
    } catch (e) {
      emit({ error: String((e as Error)?.message ?? e) });
    } finally {
      saving = null;
      // starea s-a schimbat în timpul salvării: rulăm încă una, cu starea curentă
      if (saveDirty) { saveDirty = false; void autoSaveNow(force); }
    }
  })();
  return saving;
}

function nativeSave(json: string, day: string): Promise<{ path: string }> {
  const c = (window as unknown as { Capacitor?: { nativePromise?: (p: string, m: string, o?: unknown) => Promise<unknown> } }).Capacitor;
  if (!c?.nativePromise) return Promise.reject(new Error('indisponibil'));
  return c.nativePromise('BetPredictNative', 'saveBackup', { json, day }) as Promise<{ path: string }>;
}

let started = false;
export function startAutoBackup() {
  if (started || typeof window === 'undefined') return;
  started = true;
  // Stratul nativ întâi (cel mai durabil — SharedPreferences cu commit sincron), apoi plasele web;
  // toate îmbină, niciuna nu șterge (20.12.2026).
  void restoreMineFromNative().then(() => {
    void restoreMineFromRecord();
    void restoreMineFromSnapshots();
  });
  let t: ReturnType<typeof setTimeout> | null = null;
  const later = () => { if (t) clearTimeout(t); t = setTimeout(() => { t = null; void autoSaveNow(); }, 20_000); };
  subscribeState(later);
  // Bifările („Plasat") se salvează aproape imediat, nu după 20 s: înregistrarea mică din IndexedDB
  // la 400 ms (se scrie repede, fără tot instantaneul), iar instantaneul complet rămâne plasa a doua.
  // Sunt datele cele mai importante ale utilizatorului, iar fereastra în care un refresh sau
  // închiderea aplicației le-ar putea pierde din stocarea locală trebuie să fie cât mai mică.
  // Semnătura declanșatorului e mineSignature (id + bifat + miză), NU doar ID-urile: o schimbare
  // de bifare/miză pe același set de bilete trebuie să declanșeze salvarea — cu semnătura doar din
  // ID-uri, bifarea unui bilet deja salvat nu scria nimic în IndexedDB/stratul nativ (20.12.2026).
  let mineSig = mineSignature(getState().myTickets);
  let mt: ReturnType<typeof setTimeout> | null = null;
  const flushMine = () => {
    if (mt) { clearTimeout(mt); mt = null; }
    void saveMineRecord(getState().myTickets);
    void saveMineNative(getState().myTickets);
    void autoSaveNow();
  };
  subscribeState(() => {
    const sig = mineSignature(getState().myTickets);
    if (sig === mineSig) return;
    mineSig = sig;
    if (mt) clearTimeout(mt);
    mt = setTimeout(() => { mt = null; flushMine(); }, 400);
  });
  // Prima salvare nu concurează cu pornirea și primele navigări: așteaptă un moment liber al firului principal.
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (ric) ric(() => { void autoSaveNow(); }, { timeout: 30_000 });
  else setTimeout(() => { void autoSaveNow(); }, 25_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    if (t) { clearTimeout(t); t = null; void autoSaveNow(); }
    flushMine();
  });
  // refresh-ul declanșează pagehide, nu neapărat visibilitychange: prindem bifările și la plecare
  window.addEventListener('pagehide', flushMine);
}
