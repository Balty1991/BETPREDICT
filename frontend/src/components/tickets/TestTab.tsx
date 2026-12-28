import type { ReactNode } from 'react';
import { FlaskConical, Flag, Goal, History } from 'lucide-react';
import { TicketRow, tierLabel } from '@/components/TicketCard';
import { Skeleton } from '@/components/kit';
import { actions, useStore } from '@/lib/store';
import type { Ticket } from '@/lib/types';
import { Fold, Group, Ladder, Switch } from './parts';
import { bigLbl, byOdds, type Agg, type CornerDoc, type Tone, type TrackDoc } from './shared';

/** Fila „Test”: bilete de probă, urmărite separat de cifrele principale. Două rubrici — Test 100+ Robot și
 *  Test Cornere — fiecare cu ce testăm, biletele în joc, un rând de monitorizare și rezultatele recente (pliate). */

/** Rezultatele decontate ale unei rubrici Test, pliate; se deschid singure dacă linkul arată spre unul dintre ele. */
function RecentResults({ list, titleFn, focusId }: { list: Ticket[]; titleFn?: (t: Ticket) => string | undefined; focusId?: string }) {
  if (!list.length) return null;
  const won = list.filter((t) => t.status === 'won').length;
  const hasFocus = !!focusId && list.some((t) => String(t.id) === focusId);
  return (
    <Fold title={`Rezultate recente · ${list.length}`} sub={`${won} câștigate, cele mai noi primele`} icon={<History className="h-4 w-4" />} open={hasFocus}>
      <div className="space-y-2">{list.map((t) => <TicketRow key={t.id} t={t} title={titleFn?.(t)} />)}</div>
    </Fold>
  );
}

function TestBlock({ icon, title, tone, sub, live, done, agg, ladder, titleFn, focusId, busy, empty }: {
  icon: ReactNode; title: string; tone: Tone; sub: ReactNode; live: Ticket[]; done: Ticket[]; agg?: Agg;
  ladder?: { slots: [string, number][] }; titleFn?: (t: Ticket) => string | undefined; focusId?: string; busy: boolean; empty?: string;
}) {
  return (
    <Group icon={icon} title={title} tone={tone} count={busy ? undefined : live.length} sub={sub} agg={agg}>
      {busy ? <Skeleton className="h-28 w-full rounded-2xl" /> : live.length ? (<>
        {ladder && <Ladder tickets={live} slots={ladder.slots} label={bigLbl} />}
        <div className="space-y-2">{live.map((t) => <TicketRow key={t.id} t={t} title={titleFn?.(t)} />)}</div>
      </>) : <p className="nv-none">{empty ?? 'Niciun bilet în joc acum. Robotul face altele la următoarea rulare, din meciurile care încap.'}</p>}
      <RecentResults list={done} titleFn={titleFn} focusId={focusId} />
    </Group>
  );
}

export function TestTab({ tickets, done, track, ctrack, busy, focusId }: { tickets: Ticket[]; done: Ticket[]; track?: TrackDoc | null; ctrack?: CornerDoc | null; busy: boolean; focusId?: string }) {
  const showTest = useStore((s) => !!s.settings.showTest);
  const long = (t: Ticket) => t.kind === 'acca_super' && t.variant !== 'r43';
  const sa = (t: Ticket) => t.kind === 'acca_sa';
  const corn = (t: Ticket) => t.kind === 'acca_corners';
  const live = [...tickets].sort(byOdds);
  return (
    <div className="space-y-5">
      <div className="nv-toggle"><span className="min-w-0 flex-1">Arată biletele de test și la „Terminate”</span><Switch on={showTest} label="Arată Test și la Terminate" onChange={(v) => actions.setSettings({ showTest: v })} /></div>
      <TestBlock icon={<Goal className="h-5 w-5" />} title="SuperAvantaj ~10" tone="sec-test" busy={busy} focusId={focusId}
        sub="Un bilet pe zi, doar cu „1” sau „2” la meciurile unde Superbet plătește și dacă echipa conduce oricând cu 2 goluri. Vedem dacă iese mai des decât biletul obișnuit de ~10."
        live={live.filter(sa)} done={done.filter(sa)} titleFn={() => 'SuperAvantaj ~10'}
        empty="Azi nu sunt destule meciuri din oferta SuperAvantaj la un preț bun. Robotul mai încearcă la fiecare rulare." />
      <TestBlock icon={<FlaskConical className="h-5 w-5" />} title="Test 100+ Robot" tone="sec-test" busy={busy} focusId={focusId}
        sub="Testăm dacă biletele foarte mari (cote de la 100 la 10.000) ies măcar din când în când. Ține câte ~15 în joc."
        live={live.filter(long)} done={done.filter(long)} agg={track?.test}
        ladder={{ slots: [['s100', 5], ['s500', 4], ['s1000', 3], ['s5000', 2], ['s10000', 1]] }} titleFn={(t) => `Cotă ${tierLabel(t)}`} />
      <TestBlock icon={<Flag className="h-5 w-5" />} title="Test Cornere" tone="sec-test" busy={busy} focusId={focusId}
        sub="Același test ca la Robot, dar cu bilete mari de cornere (100+). Ține câte ~15 în joc."
        live={live.filter(corn)} done={done.filter(corn)} agg={ctrack?.test}
        ladder={{ slots: [['100', 5], ['500', 4], ['1000', 3], ['5000', 2], ['10000', 1]] }} />
    </div>
  );
}
