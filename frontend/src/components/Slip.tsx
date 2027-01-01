import { useState } from 'react';
import { Trash2, Save, AlertTriangle, ChevronUp, Lightbulb } from 'lucide-react';
import { Sheet } from '@/components/kit';
import { useCountUp } from '@/lib/gestures';
import { PlayOnSuperbet } from './PlayOnSuperbet';
import type { Ticket } from '@/lib/types';
import { useStore, actions } from '@/lib/store';
import { odds as fo, pct, roKickoff, todayRo } from '@/lib/format';
import { plainPick } from '@/lib/markets';
import { confidence } from '@/lib/ui';
import { toast } from 'sonner';
import { manualTicketMetrics } from '@/lib/robot';
import { slipInfo, valueTxt } from '@/lib/value';
import { isSa, useSuperAvantaj } from '@/lib/superavantaj';

const lei = (x: number) => `${x.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei`;

/** Bara de bilet (stil Superbet): în fluxul app shell-ului, deasupra meniului; crește când adaugi selecții. */
export function SlipBar() {
  const slip = useStore((s) => s.slip);
  const minOdds = useStore((s) => s.settings.minOdds);
  const stakeDef = useStore((s) => s.settings.defaultStake);
  const [open, setOpen] = useState(false);
  const [stake, setStake] = useState<number>(stakeDef);
  const [play, setPlay] = useState(false);
  useSuperAvantaj(slip.length > 0);
  if (!slip.length && !open) return null;
  const { total, bonus, pct: grid, value, tips } = slipInfo(slip, isSa);
  const payout = stake * (total + bonus * (total - 1));
  // probabilitate prudentă (model 50% spre piață), ca la biletele Robotului; miza sugerată ¼ Kelly
  const { pAdj: p, evAdj: ev, stakeUnits, correlated, unknown } = manualTicketMetrics(slip);
  const sameMatch = new Set(slip.map((l) => l.match_id)).size < slip.length;
  const leagues = new Map<string, number>();
  slip.forEach((l) => leagues.set(l.league ?? '', (leagues.get(l.league ?? '') ?? 0) + 1));
  const warnings: string[] = [];
  if (slip.some((l) => l.odds < minOdds)) warnings.push(`Selecții sub cota minimă ${minOdds.toFixed(2)}`);
  if ([...leagues.values()].some((v) => v > 2)) warnings.push('Peste 2 selecții din aceeași ligă (corelație)');
  const weak = [...new Set(slip.map((l) => l.grade).filter((g): g is string => g === 'C' || g === 'D'))];
  if (weak.length) warnings.push(`Conține selecții cu încredere ${weak.map((g) => confidence(g)?.short ?? g).join(' sau ')}`);
  const save = () => {
    actions.saveTicket({
      id: `manual-${Date.now().toString(36)}`, kind: 'manual', variant: 'manual', variant_label: 'Bilet manual', created_by: 'user',
      date: todayRo(), created_at: new Date().toISOString(), total_odds: Math.round(total * 100) / 100, ...(bonus > 0 ? { superbonus: Math.round(bonus * 1e4) / 1e4 } : {}), p_ticket: p, ev, status: 'pending',
      legs: slip.map((l) => (isSa(l) ? { ...l, sa: true } : l)).sort((a, b) => (a.kickoff_utc ?? '').localeCompare(b.kickoff_utc ?? '')), legs_count: slip.length, settled_legs: 0, stake, followed: true, played_at: new Date().toISOString(), stake_lei: stake, stake_units: stakeUnits || null,
    });
    actions.clearSlip();
    setOpen(false);
    toast.success('Bilet salvat în „Ale mele”. Îl decontez automat.');
  };
  return (
    <>
      {slip.length > 0 && <SlipStrip n={slip.length} total={total} payout={payout} last={slip[slip.length - 1]} onOpen={() => setOpen(true)} />}
      <Sheet open={open} onClose={() => setOpen(false)} title="Biletul meu" subtitle={`${slip.length} selecții · cotă ${fo(total)}`}>
            {!slip.length && <p className="text-sm text-muted-foreground">Adaugă selecții din pagina Predicții cu butonul „+”.</p>}
            <ul className="divide-y">
              {slip.map((l) => (
                <li key={`${l.match_id}-${l.market}-${l.line ?? ''}-${l.selection}`} className="flex items-start gap-2 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium leading-snug [overflow-wrap:anywhere]">{l.home} – {l.away}</div>
                    <div className="text-xs font-semibold">{plainPick(l.market, l.line, l.selection, l.label)}</div>
                    <div className="text-xs text-muted-foreground">{roKickoff(l.kickoff_utc)}{l.league ? ` · ${l.league}` : ''}</div>
                    {isSa(l) && <div className="text-xs font-semibold" style={{ color: 'hsl(var(--sec-sa))' }}>SuperAvantaj: câștigă și la 2 goluri avans</div>}
                  </div>
                  <span className="odd-chip text-sm">{fo(l.odds)}</span>
                  <button className="btn btn-ghost h-10 w-10 p-0" aria-label="Scoate selecția" onClick={() => actions.toggleSlip(l)}><Trash2 className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
            {slip.length > 0 && (
              <div className="mt-3 space-y-2">
                <div className="grid grid-cols-3 gap-2 text-center text-sm">
                  <div className="rounded-xl bg-muted p-2"><div className="text-xs text-muted-foreground">Șansă</div><div className="num font-bold">{unknown ? 'corelate' : pct(p, p != null && p < 0.1 ? 1 : 0)}</div></div>
                  <div className="rounded-xl bg-muted p-2"><div className="text-xs text-muted-foreground">SuperBonus</div><div className={bonus > 0 ? 'num font-bold text-win' : 'num font-bold'}>{sameMatch ? '–' : bonus > 0 ? `+${Math.round(grid * 100)}%` : 'nu'}</div></div>
                  <div className="rounded-xl bg-muted p-2"><div className="text-xs text-muted-foreground">1 leu valorează</div><div className="num font-bold">{value == null ? '–' : valueTxt(value)}</div></div>
                </div>
                {tips.map((x) => <div key={x} className="flex items-start gap-2 rounded-xl border px-3 py-2 text-[13px] leading-snug"><Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden /><span>{x}</span></div>)}
                <div className="rounded-lg border px-2 py-1.5 text-xs text-muted-foreground">
                  {stakeUnits > 0 ? <>Sugestie <b className="text-foreground">{stakeUnits}u</b> · 1u = 1% din bancă</> : <>Fără avantaj după ajustare. Sugestia este <b className="text-foreground">0</b>.</>}
                </div>
                {sameMatch && <div className="flex items-start gap-2 rounded-lg bg-warn px-2 py-1.5 text-xs text-warn"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>Superbet poate cere selecțiile de pe același meci ca Bet Builder. {unknown ? 'Sunt corelate: șansa nu se înmulțește ca la selecții independente.' : correlated ? 'Șansa folosește corelația cunoscută (lift), nu independența.' : ''}</span></div>}
                {warnings.map((w) => <div key={w} className="flex items-center gap-2 rounded-lg bg-warn px-2 py-1.5 text-xs text-warn"><AlertTriangle className="h-3.5 w-3.5" />{w}</div>)}
                <label className="flex items-center gap-2 text-sm">Miză (lei)
                  <input type="number" min={1} className="input w-24" value={stake} onChange={(e) => setStake(Number(e.target.value) || 0)} />
                </label>
                <div className="flex items-baseline justify-between gap-2 rounded-xl bg-muted px-3 py-2.5 text-sm">
                  <span className="text-muted-foreground">Câștig posibil{bonus > 0 && <span className="num block text-xs">din care {lei(payout - stake * total)} SuperBonus</span>}</span>
                  <b className="num text-lg">{lei(payout)}</b>
                </div>
                {slip.some((l) => l.sb_event_id) && <button className="btn btn-outline w-full font-bold text-[hsl(0_75%_55%)]" onClick={() => setPlay(true)}>Joacă pe Superbet (bilet precompletat)</button>}
                <div className="flex gap-2">
                  <button className="btn btn-outline flex-1" onClick={() => actions.clearSlip()}>Golește</button>
                  <button className="btn btn-primary flex-1" onClick={save}><Save className="h-4 w-4" />Salvează biletul</button>
                </div>
              </div>
            )}
      </Sheet>
      {play && <PlayOnSuperbet open={play} onClose={() => setPlay(false)} t={{ id: 'slip', kind: 'manual', date: todayRo(), total_odds: total, status: 'pending', legs: slip } as unknown as Ticket} />}
    </>
  );
}

function SlipStrip({ n, total, payout, last, onOpen }: { n: number; total: number; payout: number; last: { home?: string; away?: string; label?: string; market: string; line?: number | null; selection: string; odds: number }; onOpen: () => void }) {
  const t = useCountUp(total, 450), w = useCountUp(payout, 450);
  return (
    <div className="slip-strip relative z-[79] shrink-0 px-3 pt-2 md:mx-auto md:w-full md:max-w-6xl md:px-6">
      <button type="button" onClick={onOpen} aria-label={`Deschide biletul: ${n} selecții, cotă ${total.toFixed(2)}`}
        className="slip-bar press flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left">
        <span key={n} className="slip-count num grid h-9 w-9 shrink-0 place-items-center rounded-xl text-sm font-extrabold">{n}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-bold">{plainPick(last.market, last.line ?? null, last.selection, last.label ?? '')} <span className="font-medium opacity-80">· {last.home} – {last.away}</span></span>
          <span className="block text-[11px] opacity-80">Câștig posibil <b className="num">{lei(w)}</b></span>
        </span>
        <span className="text-right"><span className="block text-[10px] font-semibold uppercase tracking-wider opacity-80">Cotă</span><span className="num block text-lg font-extrabold leading-none">{t.toFixed(2)}</span></span>
        <ChevronUp className="h-4 w-4 opacity-80" aria-hidden />
      </button>
    </div>
  );
}
