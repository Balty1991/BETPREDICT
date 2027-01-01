import { useState } from 'react';
import { CheckCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Loading } from '@/components/kit';
import { Figures, Head, More, NavRow, SecMark } from '@/components/nova/ui';
import { TicketRow, ticketTitle } from '@/components/TicketCard';
import { odds as fo, dayLabel, todayRo } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { ROLE_NAME, usePlan, type PlanDoc, type PlanLive } from '@/lib/plan';
import { actions, useStore } from '@/lib/store';
import type { Ticket } from '@/lib/types';

const title = (t: Ticket) => ticketTitle(t).replace(/^Bilet Claude/, 'Claude');
const bilete = (n: number) => (n === 1 ? '1 bilet' : `${n.toLocaleString('ro-RO')} ${n % 100 >= 20 || (n > 0 && n % 100 === 0) ? 'de ' : ''}bilete`);
const lei = (x: number) => (x === 1 ? '1 leu' : `${x.toLocaleString('ro-RO', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 })} lei`);
const sign = (x: number) => (Math.abs(x) < 0.005 ? '0 lei' : `${x > 0 ? '+' : '−'}${lei(Math.abs(x))}`);
const low = (day: string) => dayLabel(day).replace(/^./, (c) => c.toLowerCase());
const few = (x: number) => x > 0 && x < 0.05 ? 'sub 0,1' : x.toLocaleString('ro-RO', { maximumFractionDigits: 1 });
const tone = (x: number) => (x > 0 ? 'text-win' : x < 0 ? 'text-loss' : '');
const ST = { won: ['câștigat', 'text-win'], lost: ['pierdut', 'text-loss'], partial: ['parțial', 'text-muted-foreground'], pending: ['în joc', 'text-muted-foreground'], void: ['anulat', 'text-muted-foreground'] } as const;

/** Câștigul adunat zi cu zi: lista (linia colorată) și modul vechi (linia gri). Atingi graficul ca să vezi o zi. */
function Chart({ points }: { points: PlanDoc['chart'] }) {
  const [at, setAt] = useState<number | null>(null);
  const W = 340, H = 150, L = 4, R = 4, T = 10, B = 10;
  const all = points.flatMap((p) => [p.list, p.old]), hi = Math.max(0, ...all), lo = Math.min(0, ...all), span = hi - lo || 1;
  const x = (i: number) => L + (i * (W - L - R)) / (points.length - 1), y = (v: number) => T + ((hi - v) * (H - T - B)) / span;
  const path = (k: 'list' | 'old') => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
  const i = at ?? points.length - 1, p = points[i];
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - b.left) / b.width) * (points.length - 1)))));
  };
  return (
    <figure className="nv-plan-chart">
      <figcaption>
        <span>{dayLabel(p.day)}, câștig adunat</span>
        <span className="num"><i className="is-list" aria-hidden />Lista {sign(p.list)}</span>
        <span className="num"><i aria-hidden />Modul vechi {sign(p.old)}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Câștig adunat pe zile: lista ${sign(p.list)}, modul vechi ${sign(p.old)}`} onPointerDown={pick} onPointerMove={pick} onPointerLeave={() => setAt(null)}>
        <line className="is-zero" x1={0} x2={W} y1={y(0)} y2={y(0)} />
        {at != null && <line className="is-at" x1={x(i)} x2={x(i)} y1={0} y2={H} />}
        <path className="is-old" d={path('old')} /><path className="is-list" d={path('list')} />
        <circle className="is-old" cx={x(i)} cy={y(p.old)} r={4} /><circle className="is-list" cx={x(i)} cy={y(p.list)} r={4} />
      </svg>
      <div className="nv-plan-axis"><span>{dayLabel(points[0].day)}</span><span>{dayLabel(points[points.length - 1].day)}</span></div>
    </figure>
  );
}

/** Cum merge lista, față de modul vechi: toate biletele aplicației din aceleași zile. */
function Progress({ d }: { d: PlanDoc }) {
  const { total: a, old: b } = d;
  const per = (x: { lei: number; back: number }) => (x.lei ? (x.back / x.lei).toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
  const rows: [string, string, string, string?, string?][] = [
    ['Bilete făcute', a.made.toLocaleString('ro-RO'), b.made.toLocaleString('ro-RO')],
    ['Terminate', a.n.toLocaleString('ro-RO'), b.n.toLocaleString('ro-RO')],
    ['Câștigate', a.won.toLocaleString('ro-RO'), b.won.toLocaleString('ro-RO')],
    ['Peste 500 de lei', a.hits.toLocaleString('ro-RO'), b.hits.toLocaleString('ro-RO')],
    ['Pus', lei(a.lei), lei(b.lei)],
    ['Întors', lei(a.back), lei(b.back)],
    ['Rezultat', a.n ? sign(a.back - a.lei) : '—', b.n ? sign(b.back - b.lei) : '—', tone(a.back - a.lei), tone(b.back - b.lei)],
    ['Din 1 leu s-au întors', per(a), per(b)],
  ];
  const shown = d.roles.filter((r) => r.made > 0);
  return (
    <section aria-label="Progres">
      <Head title="Progres" help={<>
        <p>Ambele coloane se socotesc din {low(d.since)}, pe aceleași zile. <b>Lista</b> = biletele de aici, cu miza scrisă pe ele, la cotele din clipa în care au intrat în listă.</p>
        <p><b>Modul vechi</b> = toate biletele făcute de aplicație în aceste zile (Robot, Robot 2, Cornere, SuperAvantaj, Pe zile, Claude, Muse), câte {b.stake} lei pe fiecare. Fără piramide și bilete de probă. Nu sunt biletele puse de tine: pe acelea le vezi la „Ale mele”.</p>
        <p>„Pus” și „Întors” numără doar biletele terminate. Cel mai cinstit se compară ultimul rând, fiindcă modul vechi pune mult mai mulți bani.</p>
      </>} />
      <div className="nv-panel space-y-4">
        {d.chart.length > 1 && <Chart points={d.chart} />}
        <div className="nv-table nv-plan-vs">
          <table>
            <thead><tr><th scope="col">Din {low(d.since)}</th><th scope="col">Lista</th><th scope="col">Modul vechi</th></tr></thead>
            <tbody>{rows.map(([k, x, y, tx, ty]) => <tr key={k}><th scope="row">{k}</th><td className={`num ${tx ?? ''}`}>{x}</td><td className={`num ${ty ?? ''}`}>{y}</td></tr>)}</tbody>
          </table>
        </div>
        {a.n < 60 && <p className="text-[13px] text-muted-foreground">{a.n ? `Doar ${bilete(a.n)} din listă s-au terminat. ` : 'Niciun bilet din listă nu s-a terminat încă. '}Până pe la 60, un singur câștig schimbă tot.</p>}
      </div>
      <div className="nv-list mt-2">
        {shown.length > 0 && <More title="Pe feluri de bilete" hint="Câte au ieșit și câte erau de așteptat">
          <div className="nv-table nv-plan-vs">
            <table>
              <thead><tr><th scope="col">Bilet</th><th scope="col">Câștigate</th><th scope="col">Așteptat</th><th scope="col">Rezultat</th></tr></thead>
              <tbody>{shown.map((r) => <tr key={r.role}><th scope="row">{ROLE_NAME[r.role]}</th><td className="num">{r.n ? `${r.won} din ${r.n}` : '—'}</td><td className="num">{few(r.won_exp)}</td><td className={`num ${tone(r.back - r.lei)}`}>{r.n ? sign(r.back - r.lei) : '—'}</td></tr>)}</tbody>
            </table>
          </div>
        </More>}
        <More title="Lista pe zile" hint={`${bilete(a.made)} în ${a.days === 1 ? '1 zi' : `${a.days} zile`}`}>
          <div className="space-y-3">{d.days.map((day) => (
            <div key={day.day}>
              <h3 className="mb-1 text-[13px] font-semibold">{dayLabel(day.day)}</h3>
              {day.tickets.length ? <ul className="space-y-1.5 text-[14px]">{day.tickets.map((x) => (
                <li key={x.id} className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1">{title({ ...x, total_odds: x.odds, legs: [] } as unknown as Ticket)} <span className="num text-muted-foreground">· cota {fo(x.odds)} · {lei(x.lei)}</span></span>
                  <span className={`num shrink-0 ${ST[x.status][1]}`}>{ST[x.status][0]}{x.back ? ` ${lei(x.back)}` : ''}</span>
                </li>))}</ul> : <p className="text-[13px] text-muted-foreground">Nimic nou în listă.</p>}
            </div>))}
          </div>
        </More>
      </div>
    </section>
  );
}

const Row = ({ x }: { x: PlanLive }) => (
  <TicketRow t={x.ticket} title={title(x.ticket)} lead={<span className="nv-rank nv-lei num" aria-label={`Miză ${lei(x.lei)}`}>{x.lei}<small>{x.lei === 1 ? 'leu' : 'lei'}</small></span>} />
);

/** „Ce joc azi”: biletele noi de azi cu miza lor, cele din listă încă în joc și progresul față de modul vechi. */
export function PlanToday() {
  const { data: d, loading } = usePlan();
  const mine = useStore((s) => s.myTickets);
  const now = useNow();
  if (loading) return <Loading />;
  const fresh = d && d.day === todayRo() ? d.live.filter((x) => x.day === d.day) : [];
  const wait = d ? d.live.filter((x) => !fresh.includes(x) && (!x.ticket.status || x.ticket.status === 'pending')) : [];
  const have = new Set(mine.filter((t) => t.followed || t.played_as).flatMap((t) => [String(t.id), String(t.played_as ?? '')]));
  const todo = fresh.filter((x) => !have.has(String(x.ticket.id)) && x.ticket.legs.every((l) => l.kickoff_utc && Date.parse(l.kickoff_utc) > now));
  const sum = fresh.reduce((a, x) => a + x.lei, 0);
  const mark = () => {
    const at = new Date().toISOString();
    todo.forEach(({ ticket: t, lei: n }) => actions.saveTicket({ ...t, id: `${t.id}`, created_by: t.created_by ?? 'robot', followed: true, played_at: at, stake_lei: n, stake: n } as Ticket));
    toast.success(`${bilete(todo.length)} în „Ale mele”. Le decontez automat.`);
  };
  return (
    <div className="space-y-5">
      <section aria-label="Ce joc azi">
        <Head title="Ce joc azi" n={fresh.length || undefined} help={<>
          <p>O listă scurtă, cam 40 de lei pe săptămână, cel mult {d?.budget ?? 50}:</p>
          <p><b>Câștiguri mai dese:</b> un bilet de ~10 pe zi, 3 lei. SuperAvantaj sau Claude, cel care valorează mai mult la 1 leu.</p>
          <p><b>Lovituri, câte 2 lei:</b> mereu câte unul de ~50 și unul de ~100 în așteptare (următorul vine după ce se încheie cel dinainte), două pe 7 zile și un big win pe săptămână.</p>
          <p>Lista se face dimineața, după ora 8. Un bilet intrat rămâne; peste zi se adaugă doar ce lipsește. Două bilete au în comun cel mult un sfert din meciuri, ca un singur rezultat să nu le strice pe toate.</p>
          <p>Celelalte rubrici merg ca înainte, doar că nu intră aici. Lista pierde mai puțin în medie, dar nu garantează câștig.</p>
        </>} />
        {fresh.length > 0 && d ? (
          <div className="space-y-3">
            <div className="nv-panel"><Figures items={[
              { k: 'Azi', v: lei(sum), sub: bilete(fresh.length) },
              { k: 'Săptămâna asta', v: lei(d.week_lei), sub: `din cel mult ${d.budget}` },
              { k: 'În joc', v: fresh.filter((x) => !x.ticket.status || x.ticket.status === 'pending').length + wait.length, sub: 'din listă' },
            ]} /></div>
            <div className="space-y-2">{fresh.map((x) => <Row key={x.ticket.id} x={x} />)}</div>
            {todo.length > 0 && <button type="button" className="btn btn-primary min-h-12 w-full" onClick={mark}><CheckCheck className="h-5 w-5" />{todo.length === 1 ? 'L-am pus la Superbet' : 'Le-am pus la Superbet'}</button>}
          </div>
        ) : <p className="nv-none">{d?.day === todayRo() && d.today ? 'Azi nu e nimic nou de pus. Așteaptă biletele de mai jos.' : 'Lista de azi se face dimineața, după ora 8.'}</p>}
        {have.size > 0 && <div className="nv-list mt-2"><NavRow to="/bilete?fila=mele" mark={<SecMark id="mele" size="sm" />} name="Ale mele" hint="Biletele puse de tine" /></div>}
      </section>
      {wait.length > 0 && <section aria-label="În așteptare">
        <Head title="În așteptare" n={wait.length} />
        <div className="space-y-2">{wait.map((x) => <Row key={x.ticket.id} x={x} />)}</div>
      </section>}
      {d && d.total.days > 0 && <Progress d={d} />}
      <div className="nv-list"><More title="Ce fac cu câștigurile" hint="Cât rămâne la joc și cât retragi">
        <div className="nv-prose">
          <p><b>Sub 100 de lei:</b> rămân la joc.</p>
          <p><b>Peste 100 de lei:</b> retragi jumătate.</p>
          <p><b>Peste 500 de lei:</b> retragi 80%.</p>
          <p>Nu mări miza după pierderi și nu adăuga bilete ca să recuperezi.</p>
        </div>
      </More></div>
    </div>
  );
}
