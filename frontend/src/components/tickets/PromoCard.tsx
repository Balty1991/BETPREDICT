import { useState, type CSSProperties } from 'react';
import { CheckCheck, CheckCircle2, ChevronRight, Gift } from 'lucide-react';
import { toast } from 'sonner';
import { Sheet } from '@/components/kit';
import { Head } from '@/components/nova/ui';
import { legProgress, TicketCard } from '@/components/TicketCard';
import { getJSON, useAsync } from '@/lib/fetcher';
import { dayLabel, roDay, roTime } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { actions, useStore } from '@/lib/store';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

interface Doc {
  schema: string; stake: number; free: number; min_odds: number;
  next: { label: string; first: string; last: string; matches: number } | null;
  now: { ticket: Ticket; round: string; last: string; value: number | null; settled_at: string | null; replaces?: number | null } | null;
  free_bet?: { id: number; round: string | null; until: string } | null;
}
const load = () => getJSON<Doc>('api/promo.json').then((d) => (d?.schema === 'betpredict.promo.v1' ? d : null)).catch(() => null);
const two = (x: number) => x.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const low = (iso: string) => dayLabel(roDay(iso)).toLowerCase();
const up = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

/** Promoția SuperLiga: la fiecare etapă, biletul care îndeplinește condițiile, pașii și ce faci cu pariul gratuit. */
export function PromoCard({ free }: { /** biletul de ~10 al zilei, bun pentru pariul gratuit */ free?: Ticket }) {
  const d = useAsync(load, []).data;
  const mine = useStore((s) => s.myTickets);
  const now = useNow();
  const [open, setOpen] = useState(false);
  if (!d) return null;
  const help = (
    <>
      <p>La fiecare etapă din SuperLiga, Superbet dă un Pariu Gratuit de {d.free} de lei dacă primul tău bilet pus după ce activezi promoția pierde.</p>
      <p>Biletul trebuie să aibă minimum {d.stake} de lei, cota totală minimum {two(d.min_odds)} și cel puțin un SuperPariu din etapa aceea. Fără sistem, Cote Mărite sau Cash Out.</p>
      <p>Biletul iese cam de 37 de ori din 100. Câștigul în plus vine din pariul gratuit: cam 13 lei pe etapă, în medie. Trebuie să ai activate ofertele promoționale în contul tău.</p>
      <p>Cei {d.stake} de lei nu intră în suma listei de mai jos. Promoția ține până pe 30 mai 2027.</p>
    </>
  );
  // pariul gratuit de la etapa trecută, cât mai e bun, și după ce a apărut biletul etapei noi
  const freeRow = d.free_bet && Date.parse(d.free_bet.until) > now && (!d.now || (String(d.free_bet.id) !== String(d.now.ticket.id) && d.now.ticket.status !== 'lost')) ? (
    <div className="nv-slot"><span className="nv-ico"><Gift /></span><span className="nv-slot-b">
      <span className="nv-slot-t">Pariu Gratuit de {d.free} de lei</span>
      <span className="nv-slot-m">Dacă ai pus biletul de la {d.free_bet.round ?? 'etapa trecută'}, îl mai poți juca până {low(d.free_bet.until).replace(/\.$/, '')}. Merge bine pe biletul de ~10{free ? `: aduce cam ${Math.round(d.free * (free.total_odds - 1))} de lei` : ''}.</span>
    </span></div>) : null;
  const head = <Head title="Promoția SuperLiga" help={help} />;
  if (!d.now) {
    return (
      <section aria-label="Promoția SuperLiga">
        {head}
        <div className="nv-list nv-slots">{freeRow}<div className="nv-slot is-empty"><span className="nv-ico"><Gift /></span><span className="nv-slot-b">
          <span className="nv-slot-t">{d.next ? up(d.next.label) : 'Campionatul e în pauză'}</span>
          <span className="nv-slot-m">{d.next ? (Date.parse(d.next.first) > now ? `Începe ${low(d.next.first)}. Biletul apare cu cel mult 3 zile înainte.` : 'Încă niciun bilet potrivit la etapa asta.') : 'Biletul apare singur, înainte de prima etapă.'}</span>
        </span></div></div>
      </section>
    );
  }
  // biletul pus de mine rămâne cel afișat, chiar dacă între timp s-a făcut altul
  const t0 = d.now.ticket, own = mine.find((t) => String(t.id) === String(t0.id) || (t.kind === 'acca_promo' && !!t.round_first && t.round_first === t0.round_first));
  const t = own && String(own.id) !== String(t0.id) ? own : t0;
  const pr = legProgress(t, now), won = t.status === 'won', lost = !won && (t.status === 'lost' || pr.lost > 0), off = t.status === 'void', started = pr.won + pr.lost + pr.live > 0 || won || lost || off;
  const odds = t.play?.odds ?? t.total_odds, bad = !own && !started && (odds < d.min_odds || !!t.play?.missing);
  const until = d.now.settled_at ? new Date(Date.parse(d.now.settled_at) + 7 * 864e5).toISOString() : null;
  const put = () => {
    actions.saveTicket({ ...t, id: `${t.id}`, created_by: t.created_by ?? 'robot', followed: true, played_at: new Date().toISOString(), stake_lei: d.stake, stake: d.stake } as Ticket);
    toast.success('Biletul e în „Ale mele”. Îl decontez automat.');
  };
  const line = off ? 'Biletul a fost anulat: miza se întoarce, iar pariul gratuit nu se dă.'
    : won ? 'A intrat. Promoția nu mai dă nimic la etapa asta.'
    : lost ? `Dacă l-ai pus, ai primit ${d.free} de lei Pariu Gratuit${until ? `, bun până ${low(until).replace(/\.$/, '')}` : ''}.`
      : bad ? 'Cota nu mai e bună pentru promoție. La următoarea actualizare vine alt bilet.'
        : started ? `${pr.won} din ${t.legs.length} intrate` : `Până ${pr.next ? `${low(pr.next)}, ora ${roTime(pr.next)}` : 'la primul meci'}. Dacă pierde, primești ${d.free} de lei Pariu Gratuit.`;
  return (
    <section aria-label="Promoția SuperLiga">
      {head}
      <div className="nv-list nv-slots">
        <button type="button" id={`bilet-${t.id}`} className={cn('nv-slot', lost && 'is-lost')} style={{ '--acc': 'var(--sec-sa)' } as CSSProperties} onClick={() => setOpen(true)}>
          <span className="nv-ico"><Gift /></span>
          <span className="nv-slot-b">
            <span className="nv-slot-t">{up(d.now.round)}{own && <CheckCircle2 aria-label="Pus la Superbet" />}</span>
            <span className="nv-slot-w num">{off ? <b>Anulat</b> : won ? <b className="text-win">Câștigat</b> : lost ? <b className="text-loss">Pierdut</b> : <>{d.stake} lei <i aria-label="aduc">→</i> <b>{Math.round(d.stake * (t.play?.pays || odds))} lei</b></>}</span>
          </span>
          <span className="nv-slot-o num">{two(odds)}<small>cota</small></span>
          <ChevronRight className="nv-slot-go" aria-hidden />
          <span className={cn('nv-slot-m', bad && 'text-warn')}>{line}</span>
        </button>{freeRow}
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} title={`Promoția SuperLiga, ${d.now.round}`} subtitle={`${d.stake} de lei, cota ${two(odds)}`}>
        {!started && !own && !bad && <div className="nv-promo">
          {d.now.replaces ? <p>Biletul dinainte nu mai era bun pentru promoție. Dacă l-ai pus deja, nu mai pune altul: contează doar primul.</p> : null}
          <ol>
            <li>În contul Superbet, la <b>Promoții și Bonusuri</b>, apasă <b>Activează promoția</b>. Fără pasul ăsta nu primești nimic.</li>
            <li>Pune biletul de mai jos cu <b>{d.stake} de lei</b>, bani reali, înaintea altor bilete. Meciurile SuperLiga le găsești la SuperPariuri.</li>
            <li>Verifică pe bilet cota totală: minimum <b>{two(d.min_odds)}</b>. Nu folosi Cash Out.</li>
          </ol>
          <button type="button" className="btn btn-primary w-full" onClick={put}><CheckCheck className="h-5 w-5" aria-hidden />L-am pus la Superbet</button>
        </div>}
        {lost && <div className="nv-promo"><p>Pariul Gratuit îl joci o singură dată, pe un bilet care se termină în 7 zile. Din câștig se scade miza, așa că merge mai bine la o cotă mare, în jur de 10.</p>
          {free && <p>Azi se potrivește biletul de la „Cotă ~10” din lista de mai jos: la {d.free} de lei aduce cam {Math.round(d.free * (free.total_odds - 1))} de lei dacă iese.</p>}</div>}
        <TicketCard t={t} stake={d.stake} saved={!started && !own && !bad} />
      </Sheet>
    </section>
  );
}
