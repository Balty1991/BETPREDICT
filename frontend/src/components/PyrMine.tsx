import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowDownToLine, RotateCcw } from 'lucide-react';
import { leiRo } from '@/components/YourStake';
import { More } from '@/components/nova/ui';
import { odds as fo, pct } from '@/lib/format';
import { cn } from '@/lib/utils';
import { computeMine, freshMine, netOf, type MineRow, type MineSeries, type MineState, type PyrDay } from '@/lib/pyrMine';

/** Piramida pe înțeles: „pui 10 lei × 1,42 = 14,20 lei”, iar la pasul următor pui tot ce ai. Miza de start și cota se scriu
 *  direct în calcul, iar banii se pot retrage parțial sau total după orice pas câștigat. */

function useMine(track: string, history: PyrDay[], era: string, today: string): [MineState, (f: (s: MineState) => MineState) => void] {
  const key = `bp.pyr.mine.${track}`;
  const [st, setSt] = useState<MineState>(() => {
    try { const x = JSON.parse(localStorage.getItem(key) || 'null') as Partial<MineState> | null; if (x?.since != null) return { ...freshMine(history, era, today), ...x }; } catch { /* fără stocare */ }
    return freshMine(history, era, today);
  });
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(st)); } catch { /* fără stocare */ } }, [key, st]);
  return [st, setSt];
}

const num = (t: string) => Number(t.replace(',', '.'));
const show = (n: number) => String(n).replace('.', ',');

/** Câmp de număr care se salvează la fiecare cifră validă și revine la valoarea bună dacă rămâne gol. */
export function NumField({ value, onChange, label, min, max, className }: { value: number; onChange: (v: number) => void; label: string; min: number; max: number; className?: string }) {
  const [t, setT] = useState<string | null>(null);
  return <input type="text" inputMode="decimal" enterKeyHint="done" aria-label={label} className={cn('num', className)} value={t ?? show(value)}
    onFocus={(e) => { setT(show(value)); e.currentTarget.select(); }} onBlur={() => setT(null)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    onChange={(e) => { const v = e.target.value.replace(/[^\d.,]/g, ''); setT(v); const n = num(v); if (n >= min && n <= max) onChange(Math.round(n * 100) / 100); }} />;
}

const short = (v: number) => (v >= 10000 ? `${Math.round(v / 1000)}k` : v >= 1000 ? `${(v / 1000).toFixed(1).replace('.', ',')}k` : v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace('.', ','));
const dm = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('ro-RO', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** Încasările salvate pe telefon înainte de ecranul nou (28.12): rămân de citit. */
type OldCycle = { id: string; date: string; steps: number; amount: number; start: number };
function oldCycles(track: string): OldCycle[] { try { return JSON.parse(localStorage.getItem(`bp.pyr.history.${track}`) || '[]') as OldCycle[]; } catch { return []; } }
const RES: Record<MineRow['res'], string> = { won: 'intrat', lost: 'pierdut', pending: 'în joc', back: 'anulat', skip: 'n-am pus' };

/** „Pui × Cota = Ai”: câmpurile punctate se pot schimba. */
export function Equation({ stake, odd, note, onStake, onOdd }: { stake: number; odd: number; note: string; onStake?: (v: number) => void; onOdd?: (v: number) => void }) {
  return (
    <div className="nv-pm-eq">
      <label className={cn(onStake && 'nv-pm-edit')}><span>{onStake ? 'Miza de start' : 'Pui'}</span>
        {onStake ? <NumField label="Miza de start (lei)" value={stake} min={0.5} max={100000} onChange={onStake} /> : <b className="num">{show(stake)}</b>}<small>lei</small></label>
      <i aria-hidden>×</i>
      <label className={cn(onOdd && 'nv-pm-edit')}><span>Cota</span>
        {onOdd ? <NumField label="Cota la care pui" value={odd} min={1.01} max={100} onChange={onOdd} /> : <b className="num">{show(odd)}</b>}<small>{note}</small></label>
      <i aria-hidden>=</i>
      <div><span>Ai</span><b className="num text-win">{(stake * odd).toFixed(2).replace('.', ',')}</b><small>lei, dacă intră</small></div>
    </div>
  );
}

/** Treptele: câți lei ai dacă intră toate până acolo și cu ce șansă. */
export function Ladder({ step, maxSteps, stake, odd, chance }: { step: number; maxSteps: number; stake: number; odd: number; chance: number }) {
  const steps = Math.min(maxSteps, Math.max(10, step + 4));
  return (
    <div>
      <div className={cn(steps > 10 && 'overflow-x-auto pb-1')} ref={(el) => { const li = steps > 10 ? el?.querySelector<HTMLElement>('[data-on]') : null; if (el && li) el.scrollLeft = li.offsetLeft - el.clientWidth / 2; }}>
        <ol className="grid items-end gap-1.5" style={{ gridTemplateColumns: steps > 10 ? `repeat(${steps}, 32px)` : `repeat(${steps}, minmax(0, 1fr))` }} aria-label="Treptele piramidei">
          {Array.from({ length: steps }, (_, i) => i + 1).map((k) => {
            const done = k < step, on = k === step, c = Math.pow(chance, k - step + 1);
            return (
              <li key={k} data-on={on || undefined} className="flex flex-col items-center gap-1">
                <span className="num text-[10px] text-muted-foreground">{done ? '' : c < 0.01 ? '<1%' : pct(c)}</span>
                <span className={cn('pyr-step flex w-full items-start justify-center overflow-hidden rounded-t-lg pt-1', done ? 'pyr-done' : on && 'pyr-on')} style={{ height: `${30 + Math.min(k, 12) * 7}px` }}>
                  <span className={cn('num text-[10px] font-bold leading-none', done || on ? 'text-white' : 'text-win')}>{done ? '✓' : short(stake * Math.pow(odd, k - step + 1))}</span>
                </span>
                <span className={cn('num text-[11px] font-bold', on ? 'text-primary' : 'text-muted-foreground')}>{k}</span>
              </li>);
          })}
        </ol>
      </div>
      <p className="nv-pm-note">În treaptă: câți lei ai dacă intră toate până acolo, la cota {show(odd)}. Deasupra: șansa. Pui mereu tot ce ai, deci o pierdere ia tot ce e în joc.</p>
    </div>
  );
}

/** Retragere: jumătate, altă sumă sau tot, cu anulare. */
export function Withdraw({ amount, out, can, note, onOut, onUndo }: { amount: number; out: number; can: boolean; note?: string; onOut: (v: number, all?: boolean) => void; onUndo?: () => void }) {
  const [part, setPart] = useState<string | null>(null);
  const n = num(part ?? ''), ok = n > 0 && n <= amount;
  const take = (v: number, all = false) => { setPart(null); onOut(v, all); };
  return (
    <div className="nv-pm-out">
      <div className="flex items-baseline justify-between gap-3"><h3>Retrage bani</h3>{out > 0 && <span className="text-win">retras {leiRo(out)}</span>}</div>
      {can ? (<>
        <p>Ai în joc <b>{leiRo(amount)}</b>.{note ? ` ${note}` : ''}</p>
        {part == null ? (
          <div className="grid grid-cols-3 gap-2">
            <button type="button" className="nv-btn2" onClick={() => take(amount / 2)}>Jumătate</button>
            <button type="button" className="nv-btn2" onClick={() => setPart('')}>Altă sumă</button>
            <button type="button" className="nv-btn2" onClick={() => take(amount, true)}><ArrowDownToLine />Tot</button>
          </div>
        ) : (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (ok) take(n, n >= amount); }}>
            <input autoFocus inputMode="decimal" className="input num min-w-0 flex-1" aria-label="Cât retrag (lei)" placeholder={`până la ${show(amount)}`} value={part} onChange={(e) => setPart(e.target.value.replace(/[^\d.,]/g, ''))} />
            <button type="submit" className="btn btn-primary" disabled={!ok}>Retrage</button>
            <button type="button" className="btn btn-ghost" onClick={() => setPart(null)}>Renunță</button>
          </form>
        )}
      </>) : <p>{note ?? 'După primul pas câștigat poți retrage o parte sau tot.'}</p>}
      {onUndo && <button type="button" className="nv-pm-link" onClick={onUndo}><RotateCcw />Anulează ultima retragere</button>}
    </div>
  );
}

function Rows({ s, onOdds, onSkip }: { s: MineSeries; onOdds?: (date: string, v: number) => void; onSkip?: (date: string, on: boolean) => void }) {
  return <ul className="nv-pm-rows">{s.rows.map((r) => (
    <li key={r.date}>
      <span className="nv-pm-day">{dm(r.date)}</span>
      {r.res === 'skip' ? <span className="flex-1">n-am pus biletul</span> : <span className="num min-w-0 flex-1">{leiRo(r.stake)} × {onOdds
        ? <NumField className="nv-pm-mini" label={`Cota mea din ${dm(r.date)}`} value={r.odds} min={1.01} max={100} onChange={(v) => onOdds(r.date, v)} /> : fo(r.odds)}{r.res === 'won' ? <> = {leiRo(r.get)}</> : null}
        {r.out > 0 && <small>retras {leiRo(r.out)}</small>}</span>}
      <b className={r.res === 'won' ? 'text-win' : r.res === 'lost' ? 'text-loss' : 'text-muted-foreground'}>{r.res === 'skip' ? '' : RES[r.res]}</b>
      {onSkip && <button type="button" onClick={() => onSkip(r.date, r.res !== 'skip')}>{r.res === 'skip' ? 'L-am pus' : 'N-am pus'}</button>}
    </li>))}</ul>;
}

export function PyrMine({ track, title, sub, history, today, era = '', maxSteps, plan = 1.45, ticketOdds, chance, reason, renderTicket, children }: {
  track: string; title: string; sub: string; history: PyrDay[]; today: string; era?: string; maxSteps: number; plan?: number;
  ticketOdds: number | null; chance: number; reason?: string | null; renderTicket: (stake: number, odd: number) => ReactNode; children?: ReactNode;
}) {
  const [st, set] = useMine(track, history, era, today);
  const m = useMemo(() => computeMine(history, st, today, maxSteps, plan), [history, st, today, maxSteps, plan]);
  const [fix, setFix] = useState({ step: '', amount: '' });
  const [old] = useState(() => oldCycles(track));
  const { cur, pending, todayRow } = m;
  const step = cur.wins + 1;
  // biletul deschis: cel de azi sau unul mai vechi, nedecontat; altfel calculul e un exemplu pentru următorul bilet
  const row = pending;
  const robotOdd = row?.robot ?? null;
  const odd = row?.odds ?? st.plan ?? plan;
  const stake = row?.stake ?? cur.amount;
  const setOdd = (date: string, v: number) => set((s) => { const o = { ...s.odds, [date]: v }; if (history.find((h) => h.date === date)?.odds === v) delete o[date]; return { ...s, odds: o }; });
  const setStart = (v: number) => set((s) => { const from = cur.first ?? m.next; return { ...s, starts: [...s.starts.filter((x) => x.from < from), { from, v }] }; });
  const skip = (date: string, on: boolean) => set((s) => ({ ...s, skip: on ? [...s.skip, date] : s.skip.filter((x) => x !== date) }));
  const canOut = cur.wins > 0 && cur.amount > 0 && !!cur.key;
  const out = (amount: number, all = false) => { if (!cur.key) return; set((s) => ({ ...s, outs: [...s.outs, { after: cur.key!, amount: Math.round(amount * 100) / 100, all }] })); };
  const cashed = m.closed[0]?.end === 'cashed' && !cur.wins && !cur.rows.some((r) => r.res !== 'pending') ? m.closed[0] : null;
  const total = m.closed.reduce((a, s) => a + netOf(s), 0);
  const fixStep = Math.round(num(fix.step)), fixAmount = num(fix.amount);
  const status = row ? (row.date === today ? 'Biletul de azi' : `Biletul din ${dm(row.date)} încă nu e terminat`)
    : todayRow?.res === 'won' ? 'Azi a intrat. Așa arată pasul următor'
    : todayRow?.res === 'lost' ? 'Azi a pierdut. Mâine pornești din nou'
    : todayRow?.res === 'skip' ? 'N-ai pus biletul de azi. Banii rămân pe loc'
    : 'Azi e pauză. Așa arată următorul bilet';
  return (
    <div className="space-y-5">
      <section className="nv-panel nv-pyr" aria-label={title}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0"><h2>{title}</h2><p className="nv-sub">{sub}</p></div>
          <div className="shrink-0 text-right"><div className="nv-pyr-odd num">{step}<small className="text-muted-foreground">/{maxSteps}</small></div><div className="nv-cap">pasul</div></div>
        </div>
        <div>
          <p className="nv-pm-status">{status}</p>
          <Equation stake={stake} odd={odd} onStake={cur.wins === 0 ? setStart : undefined}
            onOdd={(v) => (row ? setOdd(row.date, v) : set((s) => ({ ...s, plan: v })))}
            note={!row ? 'exemplu' : robotOdd != null && robotOdd !== odd ? `robot ${fo(robotOdd)}` : 'schimb-o'} />
          {row && robotOdd != null && robotOdd !== odd && <button type="button" className="nv-pm-link" onClick={() => setOdd(row.date, robotOdd)}>Revino la cota robotului, {fo(robotOdd)}</button>}
        </div>
        <Ladder step={step} maxSteps={maxSteps} stake={stake} odd={odd} chance={chance} />
        <Withdraw amount={cur.amount} out={cur.out} can={canOut} onOut={out}
          note={canOut ? (pending ? 'Retrage doar dacă nu ai pus încă biletul deschis.' : undefined) : cashed ? `Ai retras tot, ${leiRo(cashed.out)}. Seria nouă pornește cu ${leiRo(cur.start)}.` : undefined}
          onUndo={st.outs.length > 0 && (cur.out > 0 || cashed) ? () => set((s) => ({ ...s, outs: s.outs.slice(0, -1) })) : undefined} />
      </section>
      <section className="space-y-2.5" aria-label="Biletul de azi">
        {ticketOdds != null ? <>{renderTicket(todayRow?.stake || stake, todayRow?.odds ?? ticketOdds)}
          {todayRow && todayRow.res !== 'won' && todayRow.res !== 'lost' && <button type="button" className="nv-pm-link" onClick={() => skip(today, todayRow.res !== 'skip')}>{todayRow.res === 'skip' ? 'Am pus totuși biletul de azi' : 'N-am pus biletul de azi'}</button>}</>
          : <p className="nv-panel nv-prose">{reason ?? 'Azi nu e bilet. Banii rămân pe loc.'}</p>}
      </section>
      <div className="nv-list">
        <More title="Seria mea" hint={cur.wins ? `${cur.wins} ${cur.wins === 1 ? 'pas câștigat' : 'pași câștigați'}, ${leiRo(cur.amount)} în joc` : 'Pașii, cotele tale și seriile trecute'}>
          <div className="nv-pm-mine">
            {cur.rows.length ? <Rows s={cur} onOdds={setOdd} onSkip={skip} /> : <p>Seria pornește cu următorul bilet.</p>}
            {cur.wins > 0 && <label className="nv-pm-line">Miza de start<NumField className="input" label="Miza de start (lei)" value={cur.start} min={0.5} max={100000} onChange={setStart} /></label>}
            <form className="nv-pm-line" onSubmit={(e) => { e.preventDefault(); set((s) => ({ ...s, sets: [...s.sets.filter((x) => x.date !== (pending?.date ?? m.next)), { date: pending?.date ?? m.next, step: fixStep, amount: fixAmount }] })); setFix({ step: '', amount: '' }); }}>
              Sunt la pasul <input inputMode="numeric" className="input" aria-label="Pasul meu" placeholder={String(step)} value={fix.step} onChange={(e) => setFix({ ...fix, step: e.target.value.replace(/\D/g, '') })} />
              cu <input inputMode="decimal" className="input" aria-label="Lei în joc" placeholder={show(cur.amount)} value={fix.amount} onChange={(e) => setFix({ ...fix, amount: e.target.value.replace(/[^\d.,]/g, '') })} /> lei
              <button type="submit" className="btn btn-outline" disabled={!(fixStep >= 1 && fixStep <= maxSteps && fixAmount > 0)}>Setează</button>
            </form>
            {st.sets.length > 0 && <button type="button" className="nv-pm-link" onClick={() => set((s) => ({ ...s, sets: s.sets.slice(0, -1) }))}><RotateCcw />Anulează ultima setare</button>}
            {m.closed.length > 0 && <>
              <h3>Serii terminate · {total > 0 ? '+' : ''}{leiRo(total)}</h3>
              {m.closed.map((s, i) => <details key={s.rows[0]?.date ?? i}><summary>{s.rows[0] ? dm(s.rows[0].date) : ''} · {s.wins} {s.wins === 1 ? 'pas' : 'pași'} · {s.end === 'lost' ? 'pierdut' : 'retras tot'} <b className={netOf(s) >= 0 ? 'text-win' : 'text-loss'}>{netOf(s) > 0 ? '+' : ''}{leiRo(netOf(s))}</b></summary><Rows s={s} onOdds={setOdd} onSkip={skip} /></details>)}
            </>}
            {old.length > 0 && <><h3>Încasări salvate mai demult</h3>{old.map((o) => <p key={o.id} className="m-0 text-muted-foreground">{dm(o.date)} · {o.steps} pași · încasat {leiRo(o.amount)} din {leiRo(o.start)}</p>)}</>}
          </div>
        </More>
        {children}
      </div>
    </div>
  );
}
