import { useEffect, useMemo, useState } from 'react';
import { useNow } from './clock';
export { useNow } from './clock';
import { getJSON, useAsync } from './fetcher';
import { loadDay, loadMeta, loadScores, loadSsResults, loadTickets, loadTicketsHistory, loadLegResults } from './data';
import { pickBoard, isLostTicket } from './board';
import { useStore, actions } from './store';
import { legKey, resultsFromDays, settleTicket } from './robot';
import { roDay } from './format';
import type { Day, Ticket, TicketLeg } from './types';

export function useMeta() { return useAsync(loadMeta, []); }

export function useDay(date: string, enabled = true) {
  const minOdds = useStore((s) => s.settings.minOdds);
  return useAsync(() => (enabled ? loadDay(date, minOdds) : Promise.resolve(null)), [date, minOdds, enabled]);
}

export function useDays(dates: string[]) {
  const minOdds = useStore((s) => s.settings.minOdds);
  const key = dates.join(',');
   
  return useAsync(async () => {
    // doar zilele publicate (api/days/index.json): pentru celelalte, fiecare cerere costa 1 + 7 fișiere 404 pe telefon
    const idx = await getJSON<{ days?: string[] }>('api/days/index.json');
    const have = idx?.days?.length ? new Set(idx.days) : null;
    return Promise.all(dates.map((d) => (have && !have.has(d) ? Promise.resolve(null) : loadDay(d, minOdds)))) as Promise<Array<Day | null>>;
  }, [key, minOdds]);
}

/** Decontează automat biletele (rezultatele vin din fișierele zilelor). */
function sameSettlement(a: Ticket[], b: Ticket[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (a[i].id !== b[i].id || a[i].status !== b[i].status || a[i].settled_legs !== b[i].settled_legs
      || a[i].total_odds !== b[i].total_odds || a[i].stake_lei !== b[i].stake_lei || a[i].cashout_lei !== b[i].cashout_lei
      || a[i].legs.length !== b[i].legs.length || (b[i].played_as != null && a[i].legs !== b[i].legs)) return false;
  }
  return true;
}

/** Pierdut, dar cu meciuri fără rezultat: biletul rămâne pierdut, iar celelalte selecții se completează (altfel păreau „în joc” și nu se număra câte au greșit). */
const unfinished = (t: Ticket) => t.status === 'lost' && t.legs.some((l) => !l.result);
const finish = (t: Ticket, res: Parameters<typeof settleTicket>[1]): Ticket => ({ ...settleTicket(t, res), status: 'lost', effective_odds: 0 });

export function useSettledTickets(tickets: Ticket[]): { tickets: Ticket[]; loading: boolean } {
  const now = useNow();
  const dates = useMemo(() => {
    const s = new Set<string>();
    // fișierele zilelor se publică doar pentru ultimele câteva zile: pentru meciuri mai vechi nu le mai cerem
    // (zeci de cereri 404 pe telefon); acelea se decontează din leg_results.json și scores.json
    const oldest = now - DAY_FILES_MS;
    for (const t of tickets) if (t.status === 'pending' || !t.status) for (const l of t.legs) {
      const k = l.kickoff_utc ? Date.parse(l.kickoff_utc) : NaN;
      if (k < now) s.add(k >= oldest ? roDay(l.kickoff_utc as string) : 'old');
    }
    for (const t of tickets) if (unfinished(t)) for (const l of t.legs) {
      const k = !l.result && l.kickoff_utc ? Date.parse(l.kickoff_utc) : NaN;
      if (k < now && k >= oldest) s.add(roDay(l.kickoff_utc as string));
    }
    return [...s].sort();
  }, [tickets, now]);
  const days = useDays(useMemo(() => dates.filter((d) => d !== 'old'), [dates]));
  const scores = useAsync(() => (dates.length ? loadScores() : Promise.resolve([])), [dates.length > 0]);
  // selecțiile fără scor simplu (cornere, cartonașe, Bet Builder, Stil) se decontează doar pe server: le luăm rezultatul
  // din istoricul biletelor Robotului (aceeași selecție, același meci), altfel copia mea ar rămâne „în curs” la nesfârșit
  // fișierul mic cu rezultatele selecțiilor; istoricul complet (~10 MB) doar dacă fișierul mic lipsește
  const history = useAsync(async () => {
    if (!dates.length) return [] as Pick<TicketLeg, 'match_id' | 'market' | 'line' | 'selection' | 'result' | 'score'>[];
    const small = await loadLegResults();
    return small ?? (await loadTicketsHistory()).flatMap((t) => t.legs);
  }, [dates.length > 0]);
  // plus rezultatele tuturor selecțiilor Stil urmărite pe server (orice piață cu preț Superbet, nu doar cele de pe biletele Robotului)
  const ssRes = useAsync(() => (dates.length ? loadSsResults() : Promise.resolve({} as Record<string, Record<string, 'w' | 'l' | 'v'>>)), [dates.length > 0]);
  const known = useMemo(() => {
    const m = new Map<string, Pick<TicketLeg, 'result' | 'score'>>();
    const R = { w: 'won', l: 'lost', v: 'void' } as const;
    for (const [mid, keys] of Object.entries(ssRes.data ?? {})) for (const [k, r] of Object.entries(keys)) for (const line of [null, 0]) m.set(legKey({ match_id: Number(mid), market: 'ss', line, selection: k }), { result: R[r], score: null });
    for (const l of history.data ?? []) if (l.result) m.set(legKey(l), { result: l.result, score: l.score ?? null });
    return m;
  }, [history.data, ssRes.data]);
  const [out, setOut] = useState<Ticket[]>(tickets);
  useEffect(() => {
    const next = !days.data && !known.size && !scores.data?.length ? tickets : (() => {
      const res = resultsFromDays(days.data ?? []);
      for (const m of scores.data ?? []) if (m.led && res.has(m.id)) res.get(m.id)!.led = m.led;
      for (const m of scores.data ?? []) if (!res.has(m.id)) res.set(m.id, { status: m.status || 'finished', ft: m.ft ?? null, ht: m.ht ?? null, corners: m.corners ?? null, led: m.led });
      const fill = (t: Ticket): Ticket => ({ ...t, legs: t.legs.map((l) => (l.result ? l : { ...l, ...known.get(legKey(l)) })) });
      return tickets.map((t) => (t.status === 'pending' || !t.status ? settleTicket(known.size ? fill(t) : t, res) : unfinished(t) ? finish(fill(t), res) : t));
    })();
    // array nou la fiecare render (filter) — fără comparație, setOut redeclanșează efectul la infinit (React #185) și blochează meniul
    // eslint-disable-next-line react-hooks/set-state-in-effect -- identitate stabilă cerută de consumatori; setOut e no-op când decontarea nu s-a schimbat
    setOut((prev) => (sameSettlement(prev, next) ? prev : next));
  }, [days.data, tickets, known, scores.data]);
  // „loading” cât timp mai vin scorurile/rezultatele: altfel biletele încă nedecontate se numără „în joc” o clipă
  return { tickets: out, loading: dates.length > 0 && (days.loading || scores.loading || history.loading || ssRes.loading) };
}

const done = (t: Ticket) => t.legs.filter((l) => l.result).length;

/** Persistă decontarea biletelor mele, ca rezultatele să rămână și offline. */
export function usePersistMySettlement(settled: Ticket[], original: Ticket[]) {
  useEffect(() => {
    // DOAR înainte: un bilet „în joc” trece la terminat sau la mai multe selecții decontate — niciodată înapoi.
    // Fără regula asta, decontarea (calculată cu un pas în urmă) și copia salvată se rescriau una pe alta la
    // nesfârșit (6 ↔ 16 selecții), iar pagina Bilete îngheța pe telefon (React #185, 25.12.2026).
    const changed = settled.filter((t, i) => {
      const o = original[i];
      if (!o || t.id !== o.id || (o.status && o.status !== 'pending' && !(unfinished(o) && t.status === 'lost'))) return false;
      if (o.status === 'lost') return done(t) > done(o);
      return (t.status !== 'pending' && !!t.status) || (t.settled_legs ?? 0) > (o.settled_legs ?? 0);
    });
    if (changed.length) actions.updateTickets(changed);
  }, [settled, original]);
}

const NO_TICKETS: Ticket[] = [];
const DAY_FILES_MS = 7 * 86_400_000;

/** Lista de bilete de azi (aceeași pe Acasă și în Bilete): fără multi-zi și fără cele deja pierdute.
 *  Acasă nu decontează: decontarea trage fișierele zilelor (~1 MB) doar ca să ascundă un bilet pierdut. */
export function useTodayBoard(today: string, settle = true) {
  const api = useAsync(() => loadTickets(today), [today]);
  const tickets = useMemo(() => (api.data?.tickets ?? []).filter((t) => t.variant !== 'multi_zi'), [api.data]);
  const settled = useSettledTickets(settle ? tickets : NO_TICKETS);
  const map = useMemo(() => new Map(settled.tickets.map((t) => [t.id, t])), [settled.tickets]);
  // lista se alege o dată, pe toate biletele zilei (exact ce urmăresc Statisticile); cele pierdute doar se ascund,
  // altfel un bilet pierdut ar lăsa loc altuia care nu a fost niciodată în listă
  const full = useMemo(() => pickBoard(tickets), [tickets]);
  const board = useMemo(() => full.filter((t) => !isLostTicket(map.get(t.id) ?? t)), [full, map]);
  return { board, full, map, loading: api.loading };
}

/** Bară lipită sus: `true` cât conținutul derulează pe sub ea (atunci primește fundal). */
export function useStuck(): [(el: HTMLElement | null) => void, boolean] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const box = document.getElementById('bp-scroll');
    if (!el || !box) return;
    const check = () => setStuck(box.scrollTop > 0 && el.getBoundingClientRect().top - box.getBoundingClientRect().top < 1);
    check();
    box.addEventListener('scroll', check, { passive: true });
    return () => box.removeEventListener('scroll', check);
  }, [el]);
  return [setEl, stuck];
}
