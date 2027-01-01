import { useState } from 'react';
import { Link } from 'react-router';
import { CircleCheckBig, Ticket as TicketIcon } from 'lucide-react';
import { Head, More, acc } from '@/components/nova/ui';
import { TicketRow } from '@/components/TicketCard';
import { MyMoney } from './MyMoney';
import { Group, Rows, StatsLink } from './parts';
import { SECTIONS, handMade, isWon, placedApp, sectionTitle } from '@/lib/sections';
import type { Ticket } from '@/lib/types';

const APP = [...SECTIONS.filter((s) => s.id !== 'mele' && s.id !== 'plasate' && s.id !== 'test' && s.id !== 'extra'), { id: 'alt', name: 'Altele', tone: 'sec-test', match: () => true }];
/** Rubrica din care am luat biletul; la cel jucat altfel scrie în numele lui. */
const from = (t: Ticket) => APP.find((s) => (t.variant === 'altfel' ? (t.variant_label ?? '').startsWith(s.name) : s.match(t)) || (s.id === 'robot' && t.kind === 'acca_r2')) ?? APP[APP.length - 1];
const title = (t: Ticket) => (t.created_by === 'user' ? undefined : sectionTitle(t));

/** „Plasate” = biletele aplicației pe care le-am pus; „Ale mele” = doar cele făcute de mine în Generator. */
export function MineTab({ id, tickets, active, done, lost, busy }: { id: 'plasate' | 'mele'; tickets: Ticket[]; active: Ticket[]; done: Ticket[]; lost: Ticket[]; busy: boolean }) {
  const placed = id === 'plasate', is = placed ? placedApp : handMade;
  const [n, setN] = useState(10);
  const [sec, setSec] = useState('all');
  const live = active.filter(is), over = done.filter(is), none = lost.filter(is), won = over.filter(isWon).length;
  const secs = placed ? APP.map((s) => ({ s, k: live.filter((t) => from(t).id === s.id).length })).filter((x) => x.k > 0) : [];
  const shown = secs.some((x) => x.s.id === sec) ? live.filter((t) => from(t).id === sec) : live;
  return (
    <div className="space-y-5">
      <MyMoney tickets={tickets.filter(is)} others={tickets.filter((t) => !is(t))} othersName={placed ? 'Ale mele' : 'Plasate'} />
      <Group icon={placed ? <CircleCheckBig className="h-5 w-5" /> : <TicketIcon className="h-5 w-5" />} tone={placed ? 'sec-plasate' : 'sec-mele'} title="În joc" count={live.length}
        sub={placed ? 'Biletele aplicației marcate „L-am pus”, din orice rubrică. Un bilet rămâne aici până se joacă ultimul lui meci sau până pierde.' : 'Doar biletele făcute de tine în Generator.'}>
        {secs.length > 1 && (
          <div className="nv-chips no-scrollbar mb-2" style={{ flexWrap: 'nowrap', overflowX: 'auto' }} role="group" aria-label="Rubrica din care e biletul">
            <button type="button" className="shrink-0" aria-pressed={shown === live} onClick={() => setSec('all')}>Toate</button>
            {secs.map(({ s, k }) => <button key={s.id} type="button" className="shrink-0 whitespace-nowrap" aria-pressed={sec === s.id} onClick={() => setSec(s.id)} style={acc(s.tone)}><i aria-hidden />{s.name} <span className="num">{k}</span></button>)}
          </div>
        )}
        <Rows list={shown} busy={busy} title={title} empty={placed ? 'Niciun bilet plasat în joc. Apasă „L-am pus” pe orice bilet al aplicației.' : <>Niciun bilet de-al tău în joc. Fă unul în <Link to="/generator" className="font-semibold text-primary">Generator</Link>.</>} />
      </Group>
      {over.length > 0 && (
        <div>
          <Head title="Terminate" n={over.length} />
          <p className="nv-sum mb-2"><b className="num text-win">{won}</b> {won === 1 ? 'câștigat' : 'câștigate'} · le ai și la „Terminate”, pe zile</p>
          <div className="space-y-2">{over.slice(0, n).map((t) => <TicketRow key={String(t.id)} t={t} title={title(t)} />)}</div>
          {over.length > n && <button type="button" className="btn btn-outline mt-2 w-full" onClick={() => setN(n + 15)}>Mai multe ({over.length - n})</button>}
        </div>
      )}
      {none.length > 0 && (
        <More title={`Fără rezultat (${none.length})`} hint="Lipsește rezultatul unui meci sau numărul de cornere">
          <div className="space-y-2">{none.map((t) => <TicketRow key={String(t.id)} t={t} title={title(t)} />)}</div>
        </More>
      )}
      <StatsLink id={id} />
    </div>
  );
}
