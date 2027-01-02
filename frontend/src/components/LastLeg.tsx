import { useState } from 'react';
import { ChevronRight, ShieldCheck, Trash2 } from 'lucide-react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { odds as fo, roDay, roTime, dayLabel } from '@/lib/format';
import { useNow, useSettledTickets } from '@/lib/hooks';
import { hedgeBack, hedgeOpen, hedgeRow, hedgeRows, lastLeg, lastPayout, legKey, sureSum, worthNow } from '@/lib/lastLeg';
import { useLegWatch } from '@/lib/legWatch';
import { plainPick } from '@/lib/markets';
import { lei } from '@/lib/money';
import { parseRo } from '@/lib/played';
import { actions, useStore } from '@/lib/store';
import type { Ticket, TicketLeg } from '@/lib/types';
import { cn } from '@/lib/utils';
import { PlayedAsButton } from './PlayedAs';

const round = (x: number) => lei(Math.round(x));
const when = (l: TicketLeg) => (l.kickoff_utc ? `${dayLabel(roDay(l.kickoff_utc)).toLowerCase()}, ${roTime(l.kickoff_utc)}` : '');
const pickOf = (l: TicketLeg) => plainPick(l.market, l.line, l.selection, l.label);

/** Pe biletul meu: a rămas un singur meci. Arată cât pun pe pariul opus și cu cât rămân în fiecare caz; apoi ține minte ce am pus. */
export function LastLegBox({ t, className }: { t: Ticket; className?: string }) {
  const copy = useStore((s) => s.myTickets.find((x) => String(x.id) === String(t.id) || x.played_as === String(t.id)));
  const doc = useLegWatch(!!copy), now = useNow();
  const [own, setOwn] = useState<string | null>(null);
  const [price, setPrice] = useState<string | null>(null);
  const [pick, setPick] = useState(2);
  if (!copy) return null;
  // rezultatele vin din biletul deschis (decontat), miza și contra din copia mea
  const res = new Map(t.legs.map((l) => [legKey(l), l]));
  const mine: Ticket = { ...copy, status: copy.played_as ? copy.status : t.status, legs: copy.legs.map((l) => ({ ...l, ...(l.result ? {} : { result: res.get(legKey(l))?.result ?? l.result, sa_saved: res.get(legKey(l))?.sa_saved, score: res.get(legKey(l))?.score ?? l.score }) })) };
  if (copy.hedge) return <Placed t={mine} copy={copy} className={className} />;
  const l = lastLeg(mine, doc), stake = Number(copy.stake_lei ?? copy.stake) || 0;
  if (!l || !stake) return null;
  const pay = lastPayout(mine, stake, doc), opp = doc?.opp?.[legKey(l)], started = !!l.kickoff_utc && Date.parse(l.kickoff_utc) <= now;
  const sa = l.market === '1x2' && (l.sa || t.kind === 'acca_sa');
  const typed = price == null ? null : parseRo(price), o = price != null ? (typed && typed > 1 ? typed : null) : started ? null : opp?.p ?? null;
  const rows = o ? hedgeRows(pay, o) : [], at = own != null ? null : rows[Math.min(pick, rows.length - 1)];
  const chosen = own != null ? (o && parseRo(own) ? hedgeRow(pay, o, parseRo(own)!) : null) : at;
  const label = opp ? `${opp.m}: ${opp.o}` : null;
  const save = () => {
    if (!chosen || !o || !label || !(chosen.h > 0)) return;
    actions.saveTicket({ ...copy, hedge: { leg: legKey(l), label, odds: o, stake: chosen.h } });
    toast.success('Contra e trecută pe bilet. O socotesc singur la bani.');
  };
  return (
    <section className={cn('nv-last', className)} aria-label="Ultimul meci">
      <h3><ShieldCheck aria-hidden />A rămas un singur meci</h3>
      <p><b>{l.home} – {l.away}</b>, {when(l)}. Dacă iese „{pickOf(l)}”, iei <b className="num">{round(pay)}</b>.</p>
      {label ? <>
        <label className="nv-last-price"><span>Contra pe Superbet, ca pariu simplu:<b>{label}</b></span>
          <input className="input num" inputMode="decimal" aria-label="Cota de la Superbet" placeholder="cota" value={price ?? (o ? fo(o) : '')} onChange={(e) => setPrice(e.target.value)} /></label>
        <p className="nv-last-note">{started ? 'Meciul a început, cotele se mișcă. Scrie cota de acum de la Superbet.' : opp?.p ? `Cota e de la ${roTime(opp.at)}. Dacă la Superbet e alta, scrie-o aici.` : 'Scrie cota de la Superbet.'}</p>
        {o && <>
          <div className="nv-last-t" role="radiogroup" aria-label="Cât pui pe contra">
            <div className="is-head" aria-hidden><span>Pui</span><span>Iese pariul tău</span><span>Nu iese</span></div>
            {rows.map((r, i) => (
              <button key={r.h} type="button" role="radio" aria-checked={own == null && chosen === r} onClick={() => { setOwn(null); setPick(i); }}>
                <span className="num">{r.h ? lei(r.h) : 'nimic'}</span><span className="num">{round(r.win)}</span><span className={cn('num', !r.lose && 'is-zero')}>{round(r.lose)}</span>
              </button>
            ))}
            {own != null && chosen && <div className="is-own"><span className="num">{lei(chosen.h)}</span><span className={cn('num', chosen.win < 0 && 'text-loss')}>{round(chosen.win)}</span><span className="num">{round(chosen.lose)}</span></div>}
          </div>
          <p className="nv-last-note">Atât îți rămâne după ce scazi banii puși pe contra.{sa ? ` Dacă ${l.selection === 'HOME' ? l.home : l.away} conduce cu 2 goluri și apoi nu câștigă, ies amândouă.` : ''}</p>
          <p>Cash Out-ul e mai bun doar dacă îți dă peste <b className="num">{round(sureSum(pay, o))}</b>.</p>
          <div className="nv-last-act">
            {own == null ? <button type="button" className="btn btn-outline" onClick={() => setOwn('')}>Altă sumă</button>
              : <input autoFocus className="input num" inputMode="decimal" placeholder="lei" aria-label="Câți lei pui pe contra" value={own} onChange={(e) => setOwn(e.target.value)} />}
            <button type="button" className="btn btn-primary" disabled={!chosen?.h} onClick={save}>{chosen?.h ? `Am pus ${lei(chosen.h)}` : 'Am pus contra'}</button>
          </div>
        </>}
      </> : !doc?.opp || (l.kickoff_utc && Date.parse(l.kickoff_utc) - now > 23 * 36e5) ? <p>Contra și cota ei apar aici în ziua meciului, la următoarea actualizare.</p>
        : <p>La pariul ăsta nu există un singur pariu opus. Biletul valorează acum cam <b className="num">{round(worthNow(pay, doc?.odds[legKey(l)] ?? Number(l.odds)))}</b>: ia Cash Out doar dacă îți dă aproape de atât.</p>}
    </section>
  );
}

/** Contra e pusă: cu cât rămân, sau cât a adus. */
function Placed({ t, copy, className }: { t: Ticket; copy: Ticket; className?: string }) {
  const h = copy.hedge!, l = t.legs.find((x) => legKey(x) === h.leg), stake = Number(copy.stake_lei ?? copy.stake) || 0;
  const r = hedgeRow(lastPayout(t, stake), h.odds, h.stake), open = hedgeOpen(t);
  return (
    <section className={cn('nv-last', className)} aria-label="Contra pusă">
      <h3><ShieldCheck aria-hidden />Contra: {lei(h.stake)} la {fo(h.odds)}</h3>
      <p>{h.label}{l ? `, la ${l.home} – ${l.away}` : ''}.</p>
      {open && t.cashout_lei == null ? <p>Dacă iese pariul tău îți rămân <b className="num">{round(r.win)}</b>, dacă nu, <b className="num">{round(r.lose)}</b>. Lasă-le pe amândouă până la final.</p>
        : !open && <p>{h.cash != null ? 'Închisă cu Cash Out' : 'Terminată'}: ai luat înapoi <b className="num">{lei(Math.round(hedgeBack(t) * 100) / 100)}</b>.</p>}
      <div className="nv-last-act">
        <PlayedAsButton t={t} label="Am dat Cash Out" />
        <button type="button" className="btn btn-outline" onClick={() => { actions.saveTicket({ ...copy, hedge: undefined }); toast('Am scos contra de pe bilet.'); }}><Trash2 className="h-4 w-4" aria-hidden />Scoate contra</button>
      </div>
    </section>
  );
}

/** Pe Acasă: biletele mele la care mai e un singur meci, cât încă se mai poate pune contra. */
export function LastLegHome() {
  const all = useStore((s) => s.myTickets), now = useNow(), { tickets } = useSettledTickets(all), doc = useLegWatch(all.length > 0);
  const hit = tickets.flatMap((t) => {
    const l = t.hedge ? null : lastLeg(t, doc), stake = Number(t.stake_lei ?? t.stake) || 0;
    return l && stake && l.kickoff_utc && Date.parse(l.kickoff_utc) > now ? [{ t, l, pay: lastPayout(t, stake, doc) }] : [];
  }).sort((a, b) => a.l.kickoff_utc!.localeCompare(b.l.kickoff_utc!));
  if (!hit.length) return null;
  return (
    <section aria-label="Bilete cu un singur meci rămas" className="space-y-2">
      {hit.slice(0, 3).map(({ t, l, pay }) => (
        <Link key={String(t.id)} to={`/bilete?bilet=${t.id}`} className="nv-last-home">
          <ShieldCheck aria-hidden />
          <span><b>Mai ai un singur meci pentru {round(pay)}</b>{l.home} – {l.away}, {when(l)}. Vezi cât poți pune contra.</span>
          <ChevronRight aria-hidden />
        </Link>
      ))}
    </section>
  );
}
