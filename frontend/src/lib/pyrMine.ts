/** Seria mea de piramidă: pui o sumă, dacă intră pui mai departe tot ce ai, până retragi sau pierzi.
 *  Totul se recalculează din rezultatele zilelor + ce ai schimbat tu (miza de start, cota, retrageri), ținut pe telefon.
 *  Nu are legătură cu banca Robotului, care pune jumătate la fiecare pas. */

export type PyrDay = { date: string; status?: string | null; odds?: number | null; result?: string | null };
export type MineState = {
  since: string;                                                 // prima zi numărată
  starts: { from: string; v: number }[];                         // miza de start, valabilă de la o zi încolo
  odds: Record<string, number>;                                  // cota la care am pus eu, pe zi
  plan?: number;                                                 // cota de exemplu, în zilele fără bilet
  outs: { after: string; amount: number; all?: boolean }[];      // retrageri, după pasul din ziua `after`
  sets: { date: string; step: number; amount: number }[];        // „sunt la pasul N cu X lei”
  skip: string[];                                                // zile în care n-am pus biletul
};
export type MineRow = { date: string; stake: number; odds: number; robot: number | null; res: 'won' | 'lost' | 'pending' | 'back' | 'skip'; get: number; out: number };
export type MineSeries = { rows: MineRow[]; start: number; wins: number; amount: number; out: number; end?: 'lost' | 'cashed' | 'top'; key?: string; first?: string };
export type Mine = { cur: MineSeries; closed: MineSeries[]; pending: MineRow | null; next: string; todayRow: MineRow | null };

export const START = 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
export const dayAfter = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
const picks = (h: PyrDay[]) => h.filter((x) => x.status === 'pick').sort((a, b) => a.date.localeCompare(b.date));

/** Prima deschidere: seria mea începe după ultima pierdere a piramidei. */
export function freshMine(history: PyrDay[], era = '', today = ''): MineState {
  const last = picks(history).pop()?.date;
  // pista n-a mai avut bilete de peste două săptămâni: o serie veche nu e seria mea
  if (today && last && Date.parse(today) - Date.parse(last) > 14 * 864e5) return { since: today, starts: [], odds: {}, outs: [], sets: [], skip: [] };
  const lost = picks(history).filter((x) => x.result === 'lost').pop()?.date;
  return { since: lost ? dayAfter(lost) : era, starts: [], odds: {}, outs: [], sets: [], skip: [] };
}

export function startAt(st: MineState, date: string): number {
  return [...st.starts].sort((a, b) => a.from.localeCompare(b.from)).filter((s) => s.from <= date).pop()?.v ?? START;
}

export function computeMine(history: PyrDay[], st: MineState, today: string, maxSteps = 20, plan = 1.45): Mine {
  const closed: MineSeries[] = [];
  let cur: MineSeries = { rows: [], start: 0, wins: 0, amount: 0, out: 0 };
  let open = false, pending: MineRow | null = null, todayRow: MineRow | null = null;
  const sets = [...st.sets].sort((a, b) => a.date.localeCompare(b.date));
  const begin = (date: string) => { const v = startAt(st, date); cur = { rows: [], start: v, wins: 0, amount: v, out: 0, first: date }; open = true; };
  const close = (end: MineSeries['end']) => { closed.unshift({ ...cur, end }); open = false; };
  const withdraw = (key: string) => {
    for (const o of st.outs) {
      if (!open || o.after !== key) continue;
      const v = o.all ? cur.amount : Math.min(o.amount, cur.amount);
      cur.amount = r2(cur.amount - v); cur.out = r2(cur.out + v);
      const last = cur.rows[cur.rows.length - 1];
      if (last) last.out = r2(last.out + v);
      if (cur.amount <= 0) close('cashed');
    }
  };
  const applySets = (date: string) => {
    while (sets.length && sets[0].date <= date) {
      const s = sets.shift()!;
      if (!open) begin(date);
      cur.wins = s.step - 1; cur.amount = s.amount; cur.key = `set:${s.date}`;
      withdraw(cur.key);
    }
  };
  for (const d of picks(history)) {
    if (d.date < st.since) continue;
    applySets(d.date);
    const robot = d.odds ?? null, odds = st.odds[d.date] ?? robot ?? st.plan ?? plan;
    if (st.skip.includes(d.date)) {
      const row: MineRow = { date: d.date, stake: 0, odds, robot, res: 'skip', get: 0, out: 0 };
      if (open) cur.rows.push(row);
      if (d.date === today) todayRow = row;
      continue;
    }
    if (!open) begin(d.date);
    const res = d.result === 'won' || d.result === 'lost' ? d.result : d.result === 'pending' || !d.result ? 'pending' : 'back';
    const row: MineRow = { date: d.date, stake: cur.amount, odds, robot, res, get: res === 'lost' ? 0 : res === 'back' ? cur.amount : r2(cur.amount * odds), out: 0 };
    cur.rows.push(row);
    if (d.date === today) todayRow = row;
    if (res === 'pending') { pending = row; continue; }
    cur.key = d.date;
    if (res === 'lost') { cur.amount = 0; close('lost'); continue; }
    if (res === 'won') { cur.wins += 1; cur.amount = row.get; }
    withdraw(d.date);
    if (open && cur.wins >= maxSteps) { cur.out = r2(cur.out + cur.amount); cur.amount = 0; close('top'); }
  }
  // ziua următorului pariu: azi, sau mâine dacă biletul de azi s-a terminat
  const next = todayRow && todayRow.res !== 'pending' && todayRow.res !== 'skip' ? dayAfter(today) : today;
  applySets(next);
  if (!open) { begin(next); cur.first = undefined; }
  return { cur, closed, pending, next, todayRow };
}

/** Câștigul net al unei serii: retras + ce e încă în joc − miza de start. */
export const netOf = (s: MineSeries) => r2(s.out + s.amount - s.start);
