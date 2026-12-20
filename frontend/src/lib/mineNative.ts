/**
 * Stratul NATIV al bifărilor „Plasat" (20.12.2026, a patra reapariție a pierderii bifărilor).
 *
 * Straturile web (localStorage, sessionStorage, IndexedDB) nu au ținut pe telefonul lui Alin:
 * WebView-ul aplicației Capacitor pierde scrierile recente, iar bifările de dimineață dispăreau
 * până seara, deși cele vechi rămâneau. Stratul ăsta scrie lista COMPLETĂ a biletelor utilizatorului
 * în SharedPreferences-ul aplicației Android, cu commit() SINCRON pe disc (pluginul
 * BetPredictNative.saveMine) — scriere durabilă imediat, independentă de WebView.
 * La pornire, copia nativă se îmbină în stare: biletele lipsă se adaugă, iar la id-urile existente
 * câmpurile utilizatorului (followed / stake / stake_lei) din copia nativă câștigă — stratul nativ
 * se scrie la FIECARE schimbare reală de semnătură, deci dacă diferă de copia locală, localul
 * a pierdut ceva. Nu se șterge nimic local.
 *
 * În browser (fără aplicația Android) toate funcțiile sunt no-op tăcute.
 */
import { actions, getState, mineSignature } from './store';
import { isNativeApp } from './native';
import type { Ticket } from './types';

export interface MineNativePayload {
  at: number;
  sig: string;
  tickets: Ticket[];
}

/** Payload-ul scris în stratul nativ: lista completă curentă + semnătura câmpurilor utilizatorului. */
export function buildMinePayload(tickets: Ticket[], now: number = Date.now()): MineNativePayload {
  return { at: now, sig: mineSignature(tickets), tickets };
}

/** Parsează răspunsul pluginului ({payload: string} sau direct obiectul) — null la orice format greșit. */
export function parseMinePayload(raw: unknown): MineNativePayload | null {
  try {
    let p: unknown = raw;
    if (p && typeof p === 'object' && 'payload' in (p as Record<string, unknown>)) p = (p as Record<string, unknown>).payload;
    if (typeof p === 'string') p = JSON.parse(p) as unknown;
    if (!p || typeof p !== 'object') return null;
    const o = p as Partial<MineNativePayload>;
    if (!Array.isArray(o.tickets)) return null;
    return { at: Number(o.at) || 0, sig: typeof o.sig === 'string' ? o.sig : mineSignature(o.tickets), tickets: o.tickets };
  } catch { return null; }
}

/** Biletele din copia nativă care trebuie îmbinate peste starea locală: cele lipsă după id,
 *  plus cele existente la care câmpurile utilizatorului diferă. Pură — testabilă fără punte nativă. */
export function mineNativeDiff(local: Ticket[], nativeTickets: Ticket[]): Ticket[] {
  const byId = new Map(local.map((t) => [String(t.id), t]));
  return nativeTickets.filter((n) => {
    const cur = byId.get(String(n.id));
    if (!cur) return true;
    return mineSignature([cur]) !== mineSignature([n]);
  });
}

function nativeCall<T>(method: string, options: Record<string, unknown> = {}): Promise<T> {
  const c = (window as unknown as { Capacitor?: { nativePromise?: (p: string, m: string, o?: unknown) => Promise<unknown> } }).Capacitor;
  if (!c?.nativePromise) return Promise.reject(new Error('indisponibil'));
  return c.nativePromise('BetPredictNative', method, options) as Promise<T>;
}

/** Scrie lista curentă completă în SharedPreferences (commit sincron pe partea Java). Tăcut la erori:
 *  pe APK vechi (fără metodele saveMine/loadMine) sau în browser nu face nimic. */
export async function saveMineNative(tickets: Ticket[]): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const payload = buildMinePayload(tickets);
    await nativeCall('saveMine', { payload: JSON.stringify(payload) });
  } catch { /* strat suplimentar — restul plasei rămâne */ }
}

export async function loadMineNative(): Promise<MineNativePayload | null> {
  if (!isNativeApp()) return null;
  try {
    return parseMinePayload(await nativeCall('loadMine'));
  } catch { return null; }
}

/** La pornire: îmbină copia nativă în stare, dacă diferă de cea locală. Nu compară timpi și nu
 *  respinge pe baza mineStoredAt(): semnături diferite = localul a pierdut bifări (vezi antetul). */
export async function restoreMineFromNative(): Promise<void> {
  const payload = await loadMineNative();
  if (!payload?.tickets.length) return;
  if (payload.sig === mineSignature(getState().myTickets)) return;
  const diff = mineNativeDiff(getState().myTickets, payload.tickets);
  if (diff.length) actions.importState(JSON.stringify({ myTickets: diff }));
}
