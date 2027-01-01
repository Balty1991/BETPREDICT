import { useEffect, useState, useCallback } from 'react';

/** Rădăcina site-ului (GitHub Pages servește aplicația dintr-un subfolder). */
export const BASE = import.meta.env.BASE_URL || './';

const cache = new Map<string, Promise<unknown>>();
// 5 min pentru datele zilei (bilete, rezultate, piramidă: se schimbă din oră în oră); 30 min doar pentru istoricele mari
// (history.json are MB întregi, iar biletele încheiate nu se mai schimbă)
const STALE_MS = 5 * 60 * 1000;
const STALE_BIG_MS = 30 * 60 * 1000;
const staleFor = (url: string) => (/history(_lite)?\.json$/.test(url) ? STALE_BIG_MS : STALE_MS);
const stamps = new Map<string, number>();
const FETCH_TIMEOUT_MS = 25_000;

/**
 * Citește un JSON static publicat de pipeline. Fără autentificare, fără chei:
 * browserul nu vorbește niciodată cu API-ul BSD. Rezultatul e ținut în memorie 5 min (istoricele mari 30 min,
 * ca să nu se descarce și parseze la fiecare câteva minute de navigare).
 * Întoarce `null` dacă fișierul lipsește (404) sau nu e JSON valid.
 */
export function getJSON<T>(path: string, opts: { fresh?: boolean } = {}): Promise<T | null> {
  const url = `${BASE}${path}`;
  const t = stamps.get(url) ?? 0;
  if (!opts.fresh && cache.has(url) && Date.now() - t < staleFor(url)) return cache.get(url) as Promise<T | null>;
  // limită de timp: o cerere care nu răspunde (WebView, rețea mobilă) nu are voie să țină pagina în „…” la nesfârșit
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS) : null;
  const p = fetch(url, { cache: 'no-cache', signal: ctl?.signal })
    .then(async (r) => {
      down = false;
      if (!r.ok) return null;
      const ct = r.headers.get('content-type') || '';
      if (ct.includes('text/html')) return null; // SPA fallback / 404 servit ca HTML
      try { return (await r.json()) as T; } catch { return null; }
    })
    .catch(() => { down = true; return null; })
    .then((v) => {
      if (timer) clearTimeout(timer);
      // un eșec (rețea, 404, JSON stricat) nu rămâne în cache: următoarea cerere reîncearcă imediat
      if (v === null && cache.get(url) === p) { cache.delete(url); stamps.delete(url); }
      return v;
    });
  cache.set(url, p);
  stamps.set(url, Date.now());
  return p;
}

export function clearCache() { cache.clear(); stamps.clear(); }

/** Ultima cerere a căzut din cauza rețelei (nu un fișier lipsă): paginile spun „nu pot citi”, nu „nu există”. */
let down = false;
export const netDown = () => down;

const watchers = new Set<() => void>();
/** Anunță când Robotul a publicat date noi (pentru date ținute în afara componentelor). */
export const onFreshData = (f: () => void) => { watchers.add(f); };
// Rețea lentă: service worker-ul a dat întâi ultima copie; când sosesc cifrele noi, paginile deschise le iau pe loc.
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  let t: ReturnType<typeof setTimeout> | undefined;
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
    if ((e.data as { type?: string } | null)?.type !== 'DATA') return;
    const u = String((e.data as { url?: string }).url ?? '');
    for (const k of [...cache.keys()]) if (new URL(k, location.href).href === u) { cache.delete(k); stamps.delete(k); }
    clearTimeout(t);
    t = setTimeout(() => watchers.forEach((f) => f()), 400);
  });
}
let seen: string | null = null;
let checking = false;

/** Datele se reîmprospătează singure: întreabă doar de api/meta.json (câțiva KB) și, dacă Robotul a publicat ceva nou,
 *  paginile deschise își recitesc datele pe loc, fără „Se încarcă…” și fără să piardă ce ai deschis. `true` = am putut verifica. */
export async function refreshIfNew(): Promise<boolean> {
  if (checking) return true;
  checking = true;
  try {
    const url = `${BASE}api/meta.json`;
    if (seen === null && cache.has(url)) seen = ((await cache.get(url)) as { generated_at?: string } | null)?.generated_at ?? null;
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return false;
    const at = ((await r.json()) as { generated_at?: string }).generated_at ?? null;
    const changed = !!at && seen !== null && at !== seen;
    if (at) seen = at;
    if (changed) { clearCache(); watchers.forEach((f) => f()); }
    return true;
  } catch { return false; } finally { checking = false; }
}

export interface AsyncState<T> { data: T | null; loading: boolean; error: string | null; reload: () => void }

/** Hook minimal de încărcare asincronă (lazy, per pagină). */
export function useAsync<T>(fn: () => Promise<T | null>, deps: unknown[]): AsyncState<T> {
  const [state, setState] = useState<{ data: T | null; loading: boolean; error: string | null }>({ data: null, loading: true, error: null });
  const [tick, setTick] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    run()
      .then((data) => { if (alive) setState({ data, loading: false, error: null }); })
      .catch((e: unknown) => { if (alive) setState({ data: null, loading: false, error: e instanceof Error ? e.message : String(e) }); });
    // date noi publicate cât pagina e deschisă: le schimbăm pe loc, iar dacă nu se pot citi rămân cele de pe ecran
    const quiet = () => { run().then((data) => { if (alive && data != null) setState({ data, loading: false, error: null }); }).catch(() => {}); };
    watchers.add(quiet);
    return () => { alive = false; watchers.delete(quiet); };
  }, [run, tick]);
  const reload = useCallback(() => { clearCache(); setTick((x) => x + 1); }, []);
  return { ...state, reload };
}
