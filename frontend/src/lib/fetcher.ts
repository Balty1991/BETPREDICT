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
      if (!r.ok) return null;
      const ct = r.headers.get('content-type') || '';
      if (ct.includes('text/html')) return null; // SPA fallback / 404 servit ca HTML
      try { return (await r.json()) as T; } catch { return null; }
    })
    .catch(() => null)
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
    return () => { alive = false; };
  }, [run, tick]);
  const reload = useCallback(() => { clearCache(); setTick((x) => x + 1); }, []);
  return { ...state, reload };
}
