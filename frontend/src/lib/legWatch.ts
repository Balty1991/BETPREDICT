import { useEffect, useSyncExternalStore } from 'react';
import { getJSON, onFreshData } from './fetcher';
import type { Ticket, TicketLeg } from './types';

/** Cotele de acum la meciurile din următoarele ore (`api/leg_watch.json`), cheia `meci|piață|linie|selecție`. */
export type LegWatchDoc = { generated_at: string; drop: number; odds: Record<string, number>; out: Record<string, { home: string[]; away: string[] }>;
  /** pariul opus (piața, ieșirea, cota și când a fost citită), pentru ultimul meci */ opp?: Record<string, { m: string; o: string; p?: number; at?: string }>;
  /** rezultatele selecțiilor decontate de curând */ res?: Record<string, string> };

let doc: LegWatchDoc | null | undefined;
const subs = new Set<() => void>();
function load() {
  void getJSON<LegWatchDoc>('api/leg_watch.json').catch(() => null).then((d) => { doc = d; subs.forEach((f) => f()); });
}
onFreshData(() => { if (doc !== undefined) load(); });
export function useLegWatch(enabled = true): LegWatchDoc | null | undefined {
  useEffect(() => { if (enabled && doc === undefined) load(); }, [enabled]);
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => doc);
}

const MAX_AGE_H = 2.5;
const BACK = 0.945; // cât rămâne din 1 leu după marja Superbet: din cotă iese șansa, dacă biletul nu o are
export type LegChange = { leg: TicketLeg; was: number; now: number; odds: number; out: string[] };

/** Echipa pe care mizează selecția: absența ei contează; la goluri și cornere nu spunem nimic. */
const side = (l: TicketLeg): 'home' | 'away' | null => {
  const s = String(l.selection ?? '');
  if (['1x2', 'draw_no_bet', 'double_chance', 'sb'].includes(String(l.market))) {
    if (s === 'HOME' || s === '1X' || s === 'SB:Final|1') return 'home';
    if (s === 'AWAY' || s === 'X2' || s === 'SB:Final|2') return 'away';
  }
  return null;
};

/** Selecțiile neîncepute ale unui bilet jucat la care șansa a scăzut mult de când l-ai pus: aceeași marjă, altă cotă. */
export function legChanges(t: Ticket, d: LegWatchDoc | null | undefined, now: number): LegChange[] {
  if (!d || (t.status && t.status !== 'pending') || now - Date.parse(d.generated_at) > MAX_AGE_H * 3600e3 || t.legs.some((l) => l.result === 'lost')) return [];
  return t.legs.flatMap((leg) => {
    const took = Number(leg.odds), cur = d.odds[`${leg.match_id}|${leg.market}|${Number(leg.line ?? 0)}|${leg.selection}`];
    if (leg.result || !leg.kickoff_utc || Date.parse(leg.kickoff_utc) <= now || !(took > 1) || !(cur > took)) return [];
    const was = Math.min(0.97, leg.p && leg.p * took < 1.1 && leg.p * took > 0.8 ? leg.p : BACK / took), chance = (was * took) / cur;
    if (was - chance < d.drop) return [];
    const sd = side(leg);
    return [{ leg, was, now: chance, odds: cur, out: (sd && d.out[String(leg.match_id)]?.[sd]) || [] }];
  });
}
