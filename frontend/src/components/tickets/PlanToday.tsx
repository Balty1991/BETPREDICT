import { useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router';
import { CheckCheck, CheckCircle2, ChevronRight, ExternalLink, Hourglass, Minus, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Loading, Sheet } from '@/components/kit';
import { Head, More, SecMark } from '@/components/nova/ui';
import { LegBar, legProgress, TicketCard, ticketTitle } from '@/components/TicketCard';
import { dayLabel, roDay, roTime } from '@/lib/format';
import { usePlanDay } from '@/lib/planDay';
import { ROLE_NAME, type PlanDoc, type PlanLive, type PlanRole, type PlanSum } from '@/lib/plan';
import { SECTIONS } from '@/lib/sections';
import { PromoCard } from './PromoCard';
import { PlayOnSuperbet } from '@/components/PlayOnSuperbet';
import { actions, useStore } from '@/lib/store';
import { afterTax } from '@/lib/value';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

const title = ticketTitle;
const bilete = (n: number) => (n === 1 ? '1 bilet' : `${n.toLocaleString('ro-RO')} ${n % 100 >= 20 || (n > 0 && n % 100 === 0) ? 'de ' : ''}bilete`);
const ro = (x: number) => x.toLocaleString('ro-RO', { maximumFractionDigits: 2 });
const lei = (x: number) => (x === 1 ? '1 leu' : `${x.toLocaleString('ro-RO', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 })} lei`);
const sign = (x: number) => (Math.abs(x) < 0.005 ? '0 lei' : `${x > 0 ? '+' : '−'}${lei(Math.abs(x))}`);
const low = (day: string) => dayLabel(day).replace(/^./, (c) => c.toLowerCase());
const few = (x: number) => x > 0 && x < 0.05 ? 'sub 0,1' : x.toLocaleString('ro-RO', { maximumFractionDigits: 1 });
const tone = (x: number) => (x > 0 ? 'text-win' : x < 0 ? 'text-loss' : '');
const cota = (x: number) => x.toLocaleString('ro-RO', x >= 100 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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

/** Lista față de modul vechi: trei rânduri care se citesc dintr-o privire. Restul cifrelor stau la „Toate cifrele”. */
function Progress({ d }: { d: PlanDoc }) {
  const { total: a, old: b } = d;
  const per = (x: { lei: number; back: number }) => (x.lei ? `${(x.back / x.lei).toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei` : '—');
  const res = (x: { n: number; lei: number; back: number }) => (x.n ? sign(Math.round(x.back - x.lei)) : '—');
  const side = (k: string, x: PlanSum, on?: boolean) => (
    <div className={cn('nv-duel-c', on && 'is-list')}>
      <h3><i aria-hidden />{k}</h3>
      <b className={cn('num', x.n > 0 && tone(x.back - x.lei))}>{res(x)}</b>
      <p><span className="num">{x.won.toLocaleString('ro-RO')} din {x.n.toLocaleString('ro-RO')}</span> câștigate</p>
      {x.lei > 0 && <p>din 1 leu s-au întors <span className="num">{per(x)}</span></p>}
    </div>
  );
  return (
    <section aria-label="Progres">
      <Head title="Progres" help={<>
        <p>Ambele părți se socotesc din {low(d.since)}, pe aceleași zile și doar pe bilete terminate. <b>Lista</b> = biletele de aici, cu miza scrisă pe ele, la cotele din clipa în care au intrat în listă.</p>
        <p><b>Modul vechi</b> = toate biletele făcute de aplicație în aceste zile (Robot, Robot 2, Cornere, SuperAvantaj, Pe zile, Claude, Muse), câte {b.stake} lei pe fiecare. Fără piramide și bilete de probă. Nu sunt biletele puse de tine: pe acelea le vezi la „Plasate”.</p>
        <p>Cel mai cinstit se compară „din 1 leu s-au întors”, fiindcă modul vechi pune mult mai mulți bani.</p>
      </>} />
      <div className="nv-panel nv-duel">
        {a.n + b.n > 0 && <>{side('Lista', a, true)}{side('Modul vechi', b)}</>}
        {d.chart.length > 1 && <Chart points={d.chart} />}
        {a.n < 60 && <p className="nv-duel-n">{a.n ? `${bilete(a.n)} din listă ${a.n === 1 ? 's-a terminat' : 's-au terminat'}. Abia pe la 60 se vede care e mai bun.` : 'Primele rezultate apar după ce se termină biletele de azi.'}</p>}
      </div>
    </section>
  );
}

function Numbers({ d }: { d: PlanDoc }) {
  const { total: a, old: b } = d;
  const rows: [string, string, string][] = [
    ['Bilete făcute', a.made.toLocaleString('ro-RO'), b.made.toLocaleString('ro-RO')],
    ['Terminate', a.n.toLocaleString('ro-RO'), b.n.toLocaleString('ro-RO')],
    ['Câștiguri peste 500 de lei', a.hits.toLocaleString('ro-RO'), b.hits.toLocaleString('ro-RO')],
    ['Pus pe cele terminate', lei(a.lei), lei(b.lei)],
    ['Întors', lei(a.back), lei(b.back)],
  ];
  return (
    <div className="space-y-5">
      <div className="nv-table nv-plan-vs"><table>
        <thead><tr><th scope="col">Din {low(d.since)}</th><th scope="col">Lista</th><th scope="col">Modul vechi</th></tr></thead>
        <tbody>{rows.map(([k, x, y]) => <tr key={k}><th scope="row">{k}</th><td className="num">{x}</td><td className="num">{y}</td></tr>)}</tbody>
      </table></div>
      <div className="nv-table nv-plan-vs"><table>
        <thead><tr><th scope="col">Din listă</th><th scope="col">Câștigate</th><th scope="col">Așteptat</th><th scope="col">Rezultat</th></tr></thead>
        <tbody>{d.roles.map((r) => <tr key={r.role}><th scope="row">{ROLE_NAME[r.role]}</th><td className="num">{r.n ? `${r.won} din ${r.n}` : '—'}</td><td className="num">{r.n ? few(r.won_exp) : '—'}</td><td className={`num ${tone(r.back - r.lei)}`}>{r.n ? sign(r.back - r.lei) : '—'}</td></tr>)}</tbody>
      </table></div>
    </div>
  );
}

const Days = ({ d }: { d: PlanDoc }) => (
  <div className="space-y-4">{d.days.map((day) => (
    <div key={day.day}>
      <h3 className="mb-1 text-[13px] font-semibold">{dayLabel(day.day)}</h3>
      {day.tickets.length ? <ul className="space-y-1.5 text-[14px]">{day.tickets.map((x) => (
        <li key={x.id} className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1">{title({ ...x, total_odds: x.odds, legs: [] } as unknown as Ticket)} <span className="num text-muted-foreground">· {lei(x.lei)}, cota {cota(x.odds)}</span></span>
          <span className={`num shrink-0 ${ST[x.status][1]}`}>{ST[x.status][0]}{x.back ? ` ${lei(x.back)}` : ''}</span>
        </li>))}</ul> : <p className="text-[13px] text-muted-foreground">Nimic nou în listă.</p>}
    </div>))}
  </div>
);

/** Cât încasezi dacă iese, cu SuperBonus, la cotele de acum. */
const wins = (t: Ticket, n: number) => n * (t.play?.pays || t.total_odds + (t.superbonus ?? 0) * (t.total_odds - 1));
const oneIn = (p: number) => { const x = 1 / p; return (x >= 1000 ? Math.round(x / 100) * 100 : Math.round(x)).toLocaleString('ro-RO'); };
const meciuri = (n: number) => `${n}${n >= 20 ? ' de' : ''} ${n === 1 ? 'meci' : 'meciuri'}`;

/** Miza biletului, schimbată de mine: − / + din 50 în 50 de bani sau scrisă. */
function StakeEdit({ value, onChange, note }: { value: number; onChange: (v: number) => void; note: string }) {
  const [txt, setTxt] = useState<string | null>(null);
  const put = (v: number) => { setTxt(null); if (Number.isFinite(v) && v >= 0.5 && v <= 10_000) onChange(Math.round(v * 100) / 100); };
  return (
    <div className="nv-stake">
      <label htmlFor="miza-mea">Miza mea</label>
      <span className="nv-stake-c">
        <button type="button" aria-label="Micșorează miza" disabled={value <= 0.5} onClick={() => put(Math.max(0.5, value - 0.5))}><Minus /></button>
        <input id="miza-mea" className="num" inputMode="decimal" value={txt ?? ro(value)} onFocus={(e) => e.target.select()} onChange={(e) => setTxt(e.target.value.replace(/[^\d.,]/g, ''))}
          onBlur={() => txt != null && put(Number((/^\d{1,3}(\.\d{3})+$/.test(txt) ? txt.replace(/\./g, '') : txt).replace(',', '.')))} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        <button type="button" aria-label="Mărește miza" onClick={() => put(value + 0.5)}><Plus /></button>
      </span>
      <p>{note}</p>
    </div>
  );
}

/** Un bilet din listă: ce e, cât pui și cât iese, cota. Atins, se deschide întreg. */
function Row({ x, mine, stake, now }: { x: PlanLive; /** copia pusă de mine */ mine?: Ticket; stake: number; now: number }) {
  // „L-am jucat altfel”: rândul arată ce am pus eu (meciuri, cotă, miză), nu biletul din listă
  const t = mine?.played_as ? mine : x.ticket, placed = !!mine, out = mine?.cashout_lei ?? null, off = t.status === 'void';
  const stakes = useStore((s) => s.settings.planStakes);
  const [params] = useSearchParams();
  const wanted = params.get('bilet') === String(x.ticket.id);
  const [open, setOpen] = useState(wanted);
  const [asked, setAsked] = useState(wanted);
  if (asked !== wanted) { setAsked(wanted); if (wanted) setOpen(true); }
  const [play, setPlay] = useState(false);
  const p = t.p_mc ?? t.p_ticket, pr = legProgress(t, now), n = t.legs.length, sec = SECTIONS.find((s) => s.match(t));
  const won = t.status === 'won', lost = !won && (t.status === 'lost' || pr.lost > 0), started = pr.won + pr.lost + pr.live > 0 || won || lost || off || out != null;
  return (
    <>
      <button type="button" id={`bilet-${x.ticket.id}`} className={cn('nv-slot', lost && 'is-lost')} style={{ '--acc': `var(--${sec?.tone ?? 'primary'})` } as CSSProperties} onClick={() => setOpen(true)}>
        {sec && <SecMark id={sec.id} />}
        <span className="nv-slot-b">
          <span className="nv-slot-t">{title(t)}{placed && <CheckCircle2 aria-label="Pus la Superbet" />}</span>
          <span className="nv-slot-w num">{out != null ? <b>Retras {lei(out)}</b> : off ? <b>Anulat, miza se întoarce</b> : won ? <b className="text-win">Câștigat</b> : lost ? <b className="text-loss">Pierdut</b> : <>{lei(stake)} <i aria-label="aduc">→</i> <b>{lei(Math.round(wins(t, stake)))}</b></>}</span>
        </span>
        <span className="nv-slot-o num">{cota(t.total_odds)}<small>{p && !lost && !won && !started ? `iese 1 din ${oneIn(p)}` : 'cota'}</small></span>
        <ChevronRight className="nv-slot-go" aria-hidden />
        <span className="nv-slot-m">{started ? `${pr.won} din ${n} intrate` : `${meciuri(n)}, ${pr.next ? `${low(roDay(pr.next))} de la ${roTime(pr.next)}` : 'ora se anunță'}`}</span>
        {started && !won && <span className="nv-slot-bar"><LegBar st={pr.st} /></span>}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title={title(t)} subtitle={`Dacă iese: ${lei(Math.round(wins(t, stake)))}${wins(t, stake) > 10_000 ? `, cam ${lei(Math.round(afterTax(wins(t, stake)) / 100) * 100)} după impozit` : ''}`}>
        {out == null && !off && (mine ? !won && !lost : !started) && <StakeEdit value={stake}
          onChange={(v) => (mine ? actions.saveTicket({ ...mine, stake: v, stake_lei: v }) : actions.setSettings({ planStakes: { ...stakes, [x.role]: v } }))}
          note={mine ? 'Se schimbă doar la biletul ăsta, pe care l-ai pus deja.' : `O țin minte și pentru următoarele: ${ROLE_NAME[x.role]}.`} />}
        {!started && t.legs.some((l) => l.sb_event_id) && <button type="button" className="btn btn-primary mb-3 h-12 w-full rounded-2xl text-[15px] font-bold" onClick={() => setPlay(true)}><ExternalLink className="h-4 w-4" aria-hidden />Deschide pe Superbet</button>}
        <TicketCard t={t} stake={stake} />
      </Sheet>
      {play && <PlayOnSuperbet t={t} open={play} onClose={() => setPlay(false)} />}
    </>
  );
}

const GROUPS: { name: string; hint: string; roles: PlanRole[] }[] = [
  { name: 'Big win', hint: 'pe 7 zile, mereu două în joc', roles: ['big', 'big1', 'big2'] },
  { name: 'Zi de zi', hint: 'mereu în joc', roles: ['zece', 'zece2', 'cincizeci', 'suta', 'tun', 'tun2'] },
];
const EMPTY: Record<PlanRole, string> = {
  big: 'Se face la următoarea actualizare', big1: 'Se face la următoarea actualizare', big2: 'Se face când sunt destule meciuri SuperAvantaj', zece: 'Azi niciun bilet nu e destul de bun', zece2: '', cincizeci: 'Intră când se face unul nou', suta: 'Intră când se face unul nou', tun: 'Intră când se face unul nou', tun2: 'Intră când se face unul nou',
};

/** „Ce joc azi”: cât pui azi, biletele pe locurile listei și progresul față de modul vechi. */
export function PlanToday() {
  const { d, loading, now, have, isToday, live, fresh, kick, todo, stakeOf, sum, week, before, beforeToday, more, money } = usePlanDay();
  if (loading) return <Loading />;
  const mark = () => {
    const at = new Date().toISOString();
    todo.map((x) => ({ t: x.ticket, n: stakeOf(x) })).forEach(({ t, n }) => actions.saveTicket({ ...t, id: `${t.id}`, created_by: t.created_by ?? 'robot', followed: true, played_at: at, stake_lei: n, stake: n } as Ticket));
    toast.success(`${bilete(todo.length)} în „Plasate”. Le decontez automat.`);
  };
  const placed = fresh.filter((x) => have.has(String(x.ticket.id)));
  return (
    <div className="space-y-6">
      <section aria-label="Ce joc azi" className="nv-hero nv-plan-hero">
        {todo.length > 0 ? <>
          <span className="nv-hero-k">De pus azi</span>
          <span className="nv-hero-v num">{ro(sum(todo))}<small>{sum(todo) === 1 ? 'leu' : 'lei'}</small></span>
          <span className="nv-hero-s">{bilete(todo.length)}, înainte de {beforeToday ? 'ora ' : `${low(roDay(before!))}, `}{roTime(before)}</span>
          <button type="button" className="nv-plan-btn" onClick={mark}><CheckCheck aria-hidden />{todo.length === 1 ? 'L-am pus la Superbet' : 'Le-am pus la Superbet'}</button>
        </> : <>
          <span className="nv-hero-k">{placed.length ? 'Puse azi' : 'Azi'}</span>
          <span className="nv-hero-v num">{ro(sum(placed))}<small>{sum(placed) === 1 ? 'leu' : 'lei'}</small></span>
          <span className="nv-hero-s">{placed.length ? `${bilete(placed.length)}. Nu mai ai nimic de pus.` : isToday && d?.today ? 'Nimic nou de pus acum.' : 'Lista de azi apare puțin după miezul nopții.'}</span>
        </>}
        {d && <span className="nv-plan-week"><span className="nv-plan-track"><i style={{ width: `${Math.min(100, (week / d.budget) * 100)}%` }} /></span><span className="num">Săptămâna asta: {ro(week)} din {d.budget} lei</span></span>}
      </section>

      {money.others > 0 && money.other > 0 && <p className="nv-inplay">Ai în joc <b className="num">{lei(money.list + money.other)}</b>: <b className="num">{lei(money.list)}</b> pe lista de aici și <b className="num">{lei(money.other)}</b> pe {money.others === 1 ? 'alt bilet' : `alte ${bilete(money.others)}`}. Cele deja pierdute nu se pun la socoteală.</p>}

      <PromoCard free={live.find((x) => x.role === 'zece' && kick(x) > now)?.ticket} />

      {d && GROUPS.map((g, i) => (
        <section key={g.name} aria-label={g.name}>
          <Head title={<>{g.name} <span className="nv-head-s">{g.hint}</span></>} help={i === 0 ? <>
            <p><b>Big win:</b> două bilete pe 7 zile, cel mult 5 meciuri pe zi: unul la cota 1.000–1.800, cu 20–22 de meciuri, și unul la 900–1.500 din 10–14 victorii SuperAvantaj, plătite și la 2 goluri avans. Când unul se pierde, vine altul. Ies foarte rar: șansa o vezi pe bilet. Cel de 4.000+ îl găsești la Rubrici → Pe zile.</p>
            <p><b>Zi de zi:</b> un bilet de ~10 în fiecare zi, pentru câștiguri mai dese, câte unul de ~50 și ~100 și două de ~300–500, mereu în așteptare.</p>
            <p><b>Cum se aleg:</b> pe fiecare loc concurează biletele din toate rubricile. Fiecare pariu e comparat cu prețul corect de pe piață din acel moment, iar biletul la care se întorc cei mai mulți bani în medie ia locul.</p>
            <p>În zilele bune intră și al doilea bilet de ~10, tot cu 3 lei, cu alte meciuri.</p>
            <p>În total cel mult {d.budget} de lei pe săptămână, cu mizele scrise pe bilete.</p>
            <p>Lista se face puțin după miezul nopții, din bilete care se mai pot pune și la 8 dimineața. Un bilet intrat rămâne; la 6 și peste zi se adaugă doar ce lipsește. Biletele de același fel au în comun cel mult un sfert din meciuri.</p>
            <p>Miza o schimbi atingând biletul. La „Progres” se socotesc mizele din listă, nu cele schimbate de tine.</p>
            <p>Suma din dreptul săgeții e cât încasezi dacă iese biletul, cu SuperBonus. Lista pierde mai puțin în medie, dar nu garantează câștig.</p>
          </> : undefined} />
          <div className="nv-list nv-slots">{g.roles.flatMap((r) => {
            const xs = live.filter((x) => x.role === r);
            return xs.length ? xs.map((x) => <Row key={x.ticket.id} x={x} now={now} stake={stakeOf(x)} mine={have.get(String(x.ticket.id))} />)
              : r === 'big' || r === 'zece2' ? [] : [<div key={r} className="nv-slot is-empty"><span className="nv-ico"><Hourglass /></span><span className="nv-slot-b"><span className="nv-slot-t">{ROLE_NAME[r]}</span><span className="nv-slot-m">{EMPTY[r]}</span></span></div>];
          })}</div>
        </section>
      ))}

      {more.length > 0 && (
        <section aria-label="În plus">
          <Head title={<>În plus <span className="nv-head-s">cele mai bune din afara listei</span></>} help={<>
            <p>Următorul cel mai bun din fiecare categorie, ales la fel ca lista, din toate rubricile.</p>
            <p>Nu sunt în bugetul de {d!.budget} de lei și nici la „Progres”. Dacă vrei mai multe bilete decât are lista, ia-le de aici.</p>
          </>} />
          <div className="nv-list nv-slots">{more.map((x) => <Row key={x.ticket.id} x={x} now={now} stake={stakeOf(x)} />)}</div>
        </section>
      )}

      {d && d.total.days > 0 && <Progress d={d} />}
      <div className="nv-list">
        {d && d.total.days > 0 && <More title="Toate cifrele"><Numbers d={d} /></More>}
        {d && d.total.days > 0 && <More title="Lista pe zile"><Days d={d} /></More>}
        <More title="Ce fac cu câștigurile">
          <div className="nv-prose">
            <p><b>Sub 100 de lei:</b> rămân la joc.</p>
            <p><b>Peste 100 de lei:</b> retragi jumătate.</p>
            <p><b>Peste 500 de lei:</b> retragi 80%.</p>
            <p>Nu mări miza după pierderi și nu adăuga bilete ca să recuperezi.</p>
          </div>
        </More>
      </div>
    </div>
  );
}
