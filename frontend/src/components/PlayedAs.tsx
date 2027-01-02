import { useState } from 'react';
import { Check, PencilLine } from 'lucide-react';
import { toast } from 'sonner';
import { Sheet } from './kit';
import { actions, useStore } from '@/lib/store';
import { legKey } from '@/lib/lastLeg';
import { buildPlayed, canFix, canPlayOtherwise, fixLeg, oddsWithout, parseRo } from '@/lib/played';
import { handMade } from '@/lib/sections';
import { plainPick } from '@/lib/markets';
import { roKickoff } from '@/lib/format';
import type { LegResult, Ticket, TicketLeg } from '@/lib/types';
import { cn } from '@/lib/utils';

const txt = (n: number) => n.toLocaleString('ro-RO', { maximumFractionDigits: 2, useGrouping: false });
const word = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : (n > 0 && n % 100 === 0) || n % 100 > 19 ? `de ${many}` : many}`;
const RES: [Exclude<LegResult, null>, string][] = [['won', 'A intrat'], ['lost', 'A pierdut'], ['void', 'Anulat']];
const resTxt = (l: TicketLeg) => (l.result === 'won' || l.result === 'half_won' ? 'intrat' : l.result === 'lost' ? 'pierdut' : l.result === 'half_lost' ? 'pierdut pe jumătate' : l.result === 'void' ? 'anulat' : roKickoff(l.kickoff_utc));

/** „L-am jucat altfel”: deschide foaia; dacă l-am trecut deja, îl modifică. */
export function PlayedAsButton({ t, className, label }: { t: Ticket; className?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const done = useStore((s) => s.myTickets.find((x) => x.played_as === String(t.id)));
  if (!canPlayOtherwise(t)) return null;
  const own = t.created_by === 'user';
  return (
    <>
      <button type="button" className={cn('nv-other', className)} onClick={() => setOpen(true)}><PencilLine aria-hidden />{label ?? (own || done ? 'Modifică biletul meu' : 'L-am jucat altfel')}</button>
      {open && <PlayedAsSheet src={t} mine={own ? undefined : done} onClose={() => setOpen(false)} />}
    </>
  );
}

function PlayedAsSheet({ src, mine, onClose }: { src: Ticket; mine?: Ticket; onClose: () => void }) {
  const copy = useStore((s) => s.myTickets.find((x) => String(x.id) === String(src.id)));
  const t = mine ?? src;
  const [legs, setLegs] = useState<TicketLeg[]>(() => [...t.legs, ...(t.out_legs ?? [])].sort((a, b) => (a.kickoff_utc ?? '').localeCompare(b.kickoff_utc ?? '')));
  const key = (l: TicketLeg) => `${l.match_id}|${l.market}|${l.line ?? ''}|${l.selection}`;
  const [off, setOff] = useState<Set<string>>(() => new Set((t.out_legs ?? []).map(key)));
  const [odds, setOdds] = useState<string | null>(() => (t.played_as ? txt(t.total_odds) : null)); // null = calculată din cotele biletului
  const [stake, setStake] = useState(() => { const s = t.stake_lei ?? copy?.stake_lei ?? copy?.stake ?? (t.created_by === 'user' ? t.stake : undefined); return s ? txt(Number(s)) : ''; });
  const [cash, setCash] = useState(() => (t.cashout_lei != null ? txt(t.cashout_lei) : ''));
  const hedge = t.hedge ?? copy?.hedge;
  const [contra, setContra] = useState(!!hedge);
  const [hs, setHs] = useState(() => (hedge ? txt(hedge.stake) : ''));
  const [ho, setHo] = useState(() => (hedge ? txt(hedge.odds) : ''));
  const [hc, setHc] = useState(() => (hedge?.cash != null ? txt(hedge.cash) : ''));
  const [now] = useState(() => Date.now());

  const on = legs.filter((l) => !off.has(key(l))), out = legs.filter((l) => off.has(key(l)));
  // pornește de la cota biletului fără meciurile scoase acum
  const auto = oddsWithout(t.total_odds * (t.out_legs ?? []).reduce((a, l) => a * l.odds, 1), out);
  const o = odds == null ? auto : parseRo(odds), st = parseRo(stake), co = cash.trim() ? parseRo(cash) : null;
  const end = on[on.length - 1], hStake = parseRo(hs), hOdds = parseRo(ho), hCash = hc.trim() ? parseRo(hc) : null;
  const badContra = !contra ? null : !hStake ? 'Scrie cât ai pus pe contra.' : !hOdds || hOdds <= 1 ? 'Scrie cota de la contra.' : hc.trim() && hCash == null ? 'Suma primită pe contra nu e un număr.' : null;
  const bad = !on.length ? 'Lasă cel puțin un meci pe bilet.' : !o || o <= 1 ? 'Scrie cota totală de la Superbet.' : !st ? 'Scrie miza, în lei.' : cash.trim() && co == null ? 'Suma primită nu e un număr.' : badContra;
  const won = on.filter((l) => l.result === 'won' || l.result === 'half_won').length, lost = on.filter((l) => l.result === 'lost' || l.result === 'half_lost').length;
  const toggle = (l: TicketLeg) => setOff((s) => { const n = new Set(s); if (!n.delete(key(l))) n.add(key(l)); return n; });
  const fix = (l: TicketLeg, r: LegResult) => setLegs((xs) => xs.map((x) => (key(x) === key(l) ? fixLeg(x, r) : x)));
  const save = () => {
    if (bad || !o || !st) return;
    actions.saveTicket(buildPlayed(mine ?? src, { legs: on, out, odds: o, stake: st, cashout: co,
      ...(contra && hStake && hOdds && end ? { hedge: { leg: hedge?.leg ?? legKey(end), label: hedge?.label ?? 'Pariul opus', odds: hOdds, stake: hStake, ...(hCash != null ? { cash: hCash } : {}) } } : {}) }, copy));
    toast.success(`Salvat. E la „${handMade(t) ? 'Ale mele' : 'Plasate'}”, cu cota și miza ta.`);
    onClose();
  };

  return (
    <Sheet open onClose={onClose} title="L-am jucat altfel" subtitle="Fă-l ca pe Superbet: meciurile, cota și miza ta."
      footer={<div className="space-y-2">
        {bad && <p className="text-[13px] text-muted-foreground" aria-live="polite">{bad}</p>}
        <button type="button" className="btn btn-primary h-12 w-full rounded-2xl text-[15px] font-bold" disabled={!!bad} onClick={save}>Salvează biletul meu</button>
      </div>}>
      <div className="nv-other-form">
        <label>Cota totală<input className="input num" inputMode="decimal" value={odds ?? txt(auto)} onChange={(e) => setOdds(e.target.value)} /></label>
        <label>Miza (lei)<input className="input num" inputMode="decimal" placeholder="2" value={stake} onChange={(e) => setStake(e.target.value)} /></label>
        <label className="is-wide">L-ai închis mai devreme? Cât ai primit (lei)<input className="input num" inputMode="decimal" placeholder="Lasă gol dacă nu" value={cash} onChange={(e) => setCash(e.target.value)} /></label>
      </div>
      <button type="button" className="nv-other mt-3 w-full" aria-expanded={contra} onClick={() => setContra(!contra)}>{contra ? 'N-am pus contra' : 'Am pus și contra pe ultimul meci'}</button>
      {contra && end && <div className="nv-other-form mt-3">
        <label>Miza la contra (lei)<input className="input num" inputMode="decimal" placeholder="80" value={hs} onChange={(e) => setHs(e.target.value)} /></label>
        <label>Cota la contra<input className="input num" inputMode="decimal" placeholder="1,68" value={ho} onChange={(e) => setHo(e.target.value)} /></label>
        <label className="is-wide">Ai dat Cash Out și la contra? Cât ai primit (lei)<input className="input num" inputMode="decimal" placeholder="Lasă gol dacă nu" value={hc} onChange={(e) => setHc(e.target.value)} /></label>
        <p className="is-wide text-[13px] text-muted-foreground">Contra e pariul opus la {end.home} – {end.away}.</p>
      </div>}
      <p className="nv-other-sum" aria-live="polite"><b>{word(on.length, 'meci', 'meciuri')}</b>{out.length ? ` din ${legs.length}` : ''}{won + lost > 0 ? `: ${word(won, 'intrat', 'intrate')}, ${word(lost, 'pierdut', 'pierdute')}` : ''}. Atinge ca să scoți un meci pe care nu l-ai pus.</p>
      <ul className="nv-other-legs">
        {legs.map((l) => {
          const yes = !off.has(key(l));
          return (
            <li key={key(l)} className={cn(!yes && 'is-off')}>
              <button type="button" role="checkbox" aria-checked={yes} onClick={() => toggle(l)}>
                <i aria-hidden>{yes && <Check />}</i>
                <span className="min-w-0 flex-1"><b>{l.home} – {l.away}{l.score ? <span className="num"> {l.score}</span> : null}</b>
                  <small>{plainPick(l.market, l.line, l.selection, l.label)}</small></span>
                <span className={cn('nv-other-r', (l.result === 'won' || l.result === 'half_won') && 'text-win', (l.result === 'lost' || l.result === 'half_lost') && 'text-loss', l.result === 'void' && 'text-warn')}>{yes ? resTxt(l) : 'scos'}</span>
              </button>
              {yes && canFix(l, now) && (
                <div className="nv-other-fix" role="group" aria-label={`Rezultat la Superbet, ${l.home} – ${l.away}`}>
                  <span>La Superbet:</span>
                  {RES.map(([r, label]) => <button key={r} type="button" aria-pressed={l.result === r} onClick={() => fix(l, r)}>{label}</button>)}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
