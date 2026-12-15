import type { ReactNode } from 'react';
import { FlaskConical, Flag, Shuffle, History } from 'lucide-react';
import { TicketRow, tierLabel } from '@/components/TicketCard';
import { Skeleton } from '@/components/kit';
import { actions, useStore } from '@/lib/store';
import type { Ticket } from '@/lib/types';
import { aggItems, Fold, Group, Ladder, Summary, Switch } from './parts';
import { AggRow, NearMiss } from './stats';
import { bigLbl, byOdds, sumAgg, type Agg, type CornerDoc, type Near, type Tone, type TrackDoc } from './shared';

/** Fila „Test”: bilete de probă, urmărite separat de cifrele principale. Trei rubrici — Test 100+ Robot, Test R4-3,
 *  Test Cornere — fiecare cu ce testăm, biletele în joc, un rând de monitorizare și rezultatele recente (pliate). */

/** Rezultatele decontate ale unei rubrici Test, pliate; se deschid singure dacă linkul arată spre unul dintre ele. */
function RecentResults({ list, titleFn, focusId }: { list: Ticket[]; titleFn?: (t: Ticket) => string | undefined; focusId?: string }) {
  if (!list.length) return null;
  const won = list.filter((t) => t.status === 'won').length;
  const hasFocus = !!focusId && list.some((t) => String(t.id) === focusId);
  return (
    <Fold title={`Rezultate recente · ${list.length}`} sub={`${won} câștigate, cele mai noi primele`} icon={<History className="h-4 w-4" />} open={hasFocus}>
      <div className="stagger space-y-2">{list.map((t) => <TicketRow key={t.id} t={t} title={titleFn?.(t)} />)}</div>
    </Fold>
  );
}

function TestBlock({ icon, title, tone, sub, live, done, agg, near, ladder, titleFn, focusId, busy, extra }: {
  icon: ReactNode; title: string; tone: Tone; sub: ReactNode; live: Ticket[]; done: Ticket[]; agg?: Agg; near?: Near;
  ladder?: { slots: [string, number][] }; titleFn?: (t: Ticket) => string | undefined; focusId?: string; busy: boolean; extra?: ReactNode;
}) {
  return (
    <Group icon={icon} title={title} tone={tone} count={busy ? undefined : live.length} sub={sub}>
      {agg && <div className="card px-3"><AggRow icon="📊" title="Monitorizare" a={agg} /></div>}
      {near?.lost ? <NearMiss n={near} fila="test" /> : null}
      {extra}
      {busy ? <Skeleton className="h-28 w-full rounded-2xl" /> : live.length ? (<>
        {ladder && <Ladder tickets={live} slots={ladder.slots} label={bigLbl} />}
        <div className="stagger space-y-2">{live.map((t) => <TicketRow key={t.id} t={t} title={titleFn?.(t)} />)}</div>
      </>) : <p className="card px-4 py-3 text-[12px] text-muted-foreground">Niciun bilet în joc acum. Robotul face altele la următoarea rulare, din meciurile care încap.</p>}
      <RecentResults list={done} titleFn={titleFn} focusId={focusId} />
    </Group>
  );
}

export function TestTab({ tickets, done, track, ctrack, busy, focusId }: { tickets: Ticket[]; done: Ticket[]; track?: TrackDoc | null; ctrack?: CornerDoc | null; busy: boolean; focusId?: string }) {
  const showTest = useStore((s) => !!s.settings.showTest);
  const r43 = (t: Ticket) => t.kind === 'acca_super' && t.variant === 'r43';
  const long = (t: Ticket) => t.kind === 'acca_super' && t.variant !== 'r43';
  const corn = (t: Ticket) => t.kind === 'acca_corners';
  const live = [...tickets].sort(byOdds);
  const all = sumAgg([track?.test, track?.test_r43, ctrack?.test]);
  return (
    <div className="space-y-6">
      <Summary
        items={[{ k: 'În joc', v: busy ? '…' : tickets.length }, ...aggItems(all)]}
        note={<>Bilete de probă, ca să vedem dacă o idee merge înainte s-o folosim. <b className="text-foreground">Nu intră</b> în cifrele Robotului sau ale Cornerelor.</>}
        right={<div className="flex shrink-0 flex-col items-center gap-0.5 text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
          <Switch on={showTest} label="Arată Test și în Istoric" onChange={(v) => actions.setSettings({ showTest: v })} />în Istoric
        </div>}
      />
      <TestBlock icon={<FlaskConical className="h-5 w-5" />} title="Test 100+ Robot" tone="warn" busy={busy} focusId={focusId}
        sub="Testăm dacă biletele foarte mari (cote de la 100 la 10.000) ies măcar din când în când. Ține câte ~15 în joc."
        live={live.filter(long)} done={done.filter(long)} agg={track?.test} near={track?.test_near}
        ladder={{ slots: [['s100', 5], ['s500', 4], ['s1000', 3], ['s5000', 2], ['s10000', 1]] }} titleFn={(t) => `Cotă ${tierLabel(t)}`} />
      <TestBlock icon={<Shuffle className="h-5 w-5" />} title="Test R4-3" tone="glow-2" busy={busy} focusId={focusId}
        sub="Testăm o structură de bilet care a mers în simulare: în ~45–50% din cazuri a intrat. Verdictul se dă după 100 de bilete terminate."
        live={live.filter(r43)} done={done.filter(r43)} agg={track?.test_r43} titleFn={() => 'Test R4-3'}
        extra={<p className="px-0.5 text-[11px] leading-snug text-muted-foreground">Simularea s-a făcut pe aceleași date din care a fost aleasă structura, deci e optimistă. Șansa de pe bilete e estimarea prudentă a modelului, de aceea pare mai mică. Pe termen lung ne așteptăm la o pierdere de ~8%.</p>} />
      <TestBlock icon={<Flag className="h-5 w-5" />} title="Test Cornere" tone="win" busy={busy} focusId={focusId}
        sub="Același test ca la Robot, dar cu bilete mari de cornere (100+). Ține câte ~15 în joc."
        live={live.filter(corn)} done={done.filter(corn)} agg={ctrack?.test} near={ctrack?.test_near}
        ladder={{ slots: [['100', 5], ['500', 4], ['1000', 3], ['5000', 2], ['10000', 1]] }} />
      <p className="px-1 text-[10.5px] leading-snug text-muted-foreground">La cote de 100+ șansele sunt foarte mici: „așteptat” arată câte ar fi trebuit să iasă până acum. La câteva zeci de bilete, 0 câștigate e normal.</p>
    </div>
  );
}
