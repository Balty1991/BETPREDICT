import { useEffect, useSyncExternalStore } from 'react';
import { getJSON, onFreshData } from './fetcher';

/** Selecțiile „1”/„2” la preț bun și meciurile viitoare din oferta SuperAvantaj (pariul câștigă și la 2 goluri avans). */
export type SaRow = {
  match_id: number; kickoff_utc: string; day: string; home: string; away: string; league?: string | null; home_id?: number | null; away_id?: number | null;
  sel: 'HOME' | 'AWAY'; odds: number; /** șansa cu tot cu cele 2 goluri avans */ p: number; /** cât din ea vine din avans */ extra: number; /** cât se întoarce din 1 leu */ q: number;
};
export type SaDoc = { generated_at: string; rows: SaRow[]; matches: number[] };

// un singur document pentru toate cardurile de pe pagină; undefined = încă nu a venit
let doc: SaDoc | null | undefined;
let ids = new Set<number>();
const subs = new Set<() => void>();
function load() {
  void getJSON<SaDoc>('api/superavantaj.json').then((d) => {
    if (d ? d === doc : doc !== undefined) return;
    doc = d; ids = new Set(d?.matches ?? []);
    subs.forEach((f) => f());
  });
}
onFreshData(() => { if (doc !== undefined) load(); });
export function useSuperAvantaj(enabled = true): SaDoc | null | undefined {
  useEffect(() => { if (enabled) load(); }, [enabled]);
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => doc);
}

type Sel = { match_id: number; market?: string | null; selection?: string | null };
/** Selecția e plătită și dacă echipa conduce oricând cu 2 goluri? Se folosește într-o componentă care a cerut `useSuperAvantaj`. */
export const isSa = (l: Sel): boolean => ids.has(l.match_id)
  && ((l.market === '1x2' && (l.selection === 'HOME' || l.selection === 'AWAY')) || (l.market === 'sb' && (l.selection === 'SB:Final|1' || l.selection === 'SB:Final|2')));
