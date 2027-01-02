import { useNavigate } from 'react-router';
import { odds as fo } from '@/lib/format';
import { useWeakAsk } from '@/lib/weakAsk';
import { Sheet } from './kit';
import { ticketTitle } from './TicketCard';

const back = (v: number) => Math.round(v * 100);
/** Înainte să trec un bilet slab la „Plasate”: cât se întoarce din el și ce e mai bun, la aceeași cotă. */
export function WeakAskSheet() {
  const a = useWeakAsk(), go = useNavigate();
  if (!a) return null;
  return (
    <Sheet open onClose={() => a.done(false)} title="Biletul ăsta e slab plătit" subtitle={`${ticketTitle(a.t)}, cota ${fo(a.t.total_odds)}`}>
      <div className="nv-prose">
        <p>La 100 de lei jucați pe bilete ca ăsta se întorc în medie cam <b className="num">{back(a.v)}</b>.</p>
        {a.alt ? <p>Ai unul mai bun, la cotă apropiată: <b>{ticketTitle(a.alt.t)}</b>, cota {fo(a.alt.t.total_odds)}. La el se întorc cam <b className="num text-win">{back(a.alt.v)}</b>.</p>
          : <p>Acum nu e altul mai bun la cota asta. Poți aștepta următoarea actualizare.</p>}
      </div>
      <div className="mt-4 space-y-2">
        {a.alt && <button type="button" className="btn btn-primary h-12 w-full" onClick={() => { a.done(false); go(`/bilete?bilet=${a.alt!.t.id}`); }}>Vezi biletul mai bun</button>}
        <button type="button" className="btn btn-outline h-12 w-full" onClick={() => a.done(true)}>L-am pus totuși</button>
        {!a.alt && <button type="button" className="btn btn-primary h-12 w-full" onClick={() => a.done(false)}>Nu îl pun</button>}
      </div>
    </Sheet>
  );
}
