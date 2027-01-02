import { useMemo } from 'react';
import { getJSON, useAsync } from './fetcher';
import { loadTickets, loadTicketsHistoryLite, loadTicketsWon } from './data';
import { todayRo } from './format';
import { useSettledTickets } from './hooks';
import { useStore } from './store';
import { SECTIONS, isWon, tally, type SectionId, type Tally } from './sections';
import type { Ticket } from './types';

type AnalystDoc = { today?: Ticket[]; history?: Ticket[] };
const byNew = (a: Ticket, b: Ticket) => (b.date ?? '').localeCompare(a.date ?? '') || String(b.id).localeCompare(String(a.id), undefined, { numeric: true });

/** Toate biletele, împărțite pe rubrici, cu bilanțul fiecăreia. Folosește istoricul ușor: biletele terminate nu au selecții. */
export function useSections() {
  const today = todayRo();
  const lite = useAsync(loadTicketsHistoryLite, []);
  const day = useAsync(() => loadTickets(today), [today]);
  // la Muse treapta e pusă după cota reală doar în fișierul rubricii, deci acesta are prioritate
  const muse = useAsync(() => getJSON<AnalystDoc>('api/muse.json').catch(() => null), []);
  const claude = useAsync(() => getJSON<AnalystDoc>('api/claude.json').catch(() => null), []);
  const { tickets: mine, loading: settling } = useSettledTickets(useStore((s) => s.myTickets));
  const lists = useMemo(() => {
    const map = new Map<string, Ticket>();
    for (const t of [...(day.data?.tickets ?? []), ...(lite.data ?? []), ...(muse.data?.history ?? []), ...(muse.data?.today ?? []), ...(claude.data?.history ?? []), ...(claude.data?.today ?? [])]) map.set(String(t.id), t);
    const all = [...map.values()].sort(byNew);
    // rezultatul serverului are întâietate (știe cornerele și cota recalculată la selecții anulate), ca în Bilete
    const own = mine.map((t) => { const s = t.created_by === 'user' ? undefined : map.get(String(t.id)); return s?.status && s.status !== 'pending' ? { ...t, status: s.status, settled_odds: s.settled_odds, paid: s.paid } : t; });
    const out = {} as Record<SectionId, Ticket[]>;
    for (const s of SECTIONS) out[s.id] = s.id === 'mele' || s.id === 'plasate' ? own.filter(s.match).sort(byNew) : all.filter(s.match);
    return out;
  }, [day.data, lite.data, muse.data, claude.data, mine]);
  const tallies = useMemo(() => {
    const out = {} as Record<SectionId, Tally>;
    for (const s of SECTIONS) out[s.id] = tally(lists[s.id]);
    return out;
  }, [lists]);
  return { lists, tallies, /** biletele mele încă își iau rezultatele */ settling, loading: (lite.loading && !lite.data) || (day.loading && !day.data) };
}

/** Biletele câștigate cu selecțiile lor, ca să poată fi deschise. */
export function useWonTickets(list: Ticket[], enabled = true) {
  const won = useAsync(() => (enabled ? loadTicketsWon() : Promise.resolve(null)), [enabled]);
  const full = useMemo(() => {
    const map = new Map((won.data ?? []).map((t) => [String(t.id), t]));
    // selecțiile vin din fișierul biletelor câștigate, restul (treapta corectată) rămâne din listă
    return list.filter(isWon).map((t) => (t.legs?.length ? t : { ...t, legs: map.get(String(t.id))?.legs ?? [] }));
  }, [won.data, list]);
  return { tickets: full, loading: enabled && won.loading && !won.data };
}
