import { useMemo, useState } from 'react';
import { Pencil } from 'lucide-react';
import { Empty, Sheet, Skeleton } from '@/components/kit';
import { ticketTitle } from '@/components/TicketCard';
import { Figures, Head, NavRow, PageTop, SecMark, Switcher } from '@/components/nova/ui';
import { addDays, dayLabel, todayRo } from '@/lib/format';
import { ORIGINS, backOf, bilete, curve, endDay, hasStake, isOver, lei, netOf, originOf, per100, signLei, stakeOf, sumUp, type Sum } from '@/lib/money';
import { parseRo } from '@/lib/played';
import { usePlan } from '@/lib/plan';
import { handMade, isWon, wonOdds, type SectionId } from '@/lib/sections';
import { weekStart } from '@/lib/stake';
import { actions, useStore } from '@/lib/store';
import type { Ticket } from '@/lib/types';
import { useSections } from '@/lib/useSections';
import { cn } from '@/lib/utils';

type Span = 'week' | 'month' | 'all';
type By = 'sec' | 'odds';
const BACK = { to: '/statistici', label: 'Statistici' };
const tone = (x: number) => (x > 0.005 ? 'text-win' : x < -0.005 ? 'text-loss' : '');
const ODDS: [string, number, number][] = [['Cotă sub 5', 0, 5], ['Cotă ~10', 5, 25], ['Cotă ~50', 25, 75], ['Cotă ~100', 75, 200], ['Cotă ~500', 200, 1000], ['Big win, 1.000+', 1000, Infinity]];

const HELP = (
  <>
    <p>Aici intră doar biletele pe care le-ai marcat „L-am pus” și cele făcute de tine, cu mizele trecute la fiecare. Un bilet nemarcat nu se vede.</p>
    <p><b>Ai pus</b> și <b>ai luat</b> se socotesc pe biletele terminate, în ziua în care s-au terminat. Câștigul are și SuperBonusul; la un bilet închis mai devreme e suma primită.</p>
    <p>La piramidă, fiecare pas se socotește cu toată suma jucată la pasul acela.</p>
    <p>Impozitul de la retragere nu e scăzut.</p>
  </>
);

/** Câștigul meu adunat zi cu zi. Atingi graficul ca să vezi o zi. */
function Line({ points }: { points: { day: string; v: number }[] }) {
  const [at, setAt] = useState<number | null>(null);
  const W = 340, H = 140, L = 5, R = 6, T = 10, B = 10;
  const vs = points.map((p) => p.v), hi = Math.max(0, ...vs), lo = Math.min(0, ...vs), span = hi - lo || 1;
  const x = (i: number) => L + (i * (W - L - R)) / (points.length - 1), y = (v: number) => T + ((hi - v) * (H - T - B)) / span;
  const i = Math.min(at ?? points.length - 1, points.length - 1), p = points[i];
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - b.left) / b.width) * (points.length - 1)))));
  };
  return (
    <figure className="nv-plan-chart nv-mine-chart">
      <figcaption><span>Adunat până {dayLabel(p.day).replace(/^./, (c) => c.toLowerCase())}: <b className={cn('num', tone(p.v))}>{signLei(p.v)}</b></span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Câștig adunat pe zile, acum ${signLei(points[points.length - 1].v)}`} onPointerDown={pick} onPointerMove={pick} onPointerLeave={() => setAt(null)}>
        <line className="is-zero" x1={0} x2={W} y1={y(0)} y2={y(0)} />
        {at != null && <line className="is-at" x1={x(i)} x2={x(i)} y1={0} y2={H} />}
        <path className="is-list" d={points.map((q, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(q.v).toFixed(1)}`).join('')} />
        <circle className="is-list" cx={x(i)} cy={y(p.v)} r={4} />
      </svg>
      <div className="nv-plan-axis"><span>{dayLabel(points[0].day)}</span><span>{dayLabel(points[points.length - 1].day)}</span></div>
    </figure>
  );
}

/** Contul Superbet, din sumele scrise de mine: singurul calcul care nu depinde de câte bilete am marcat. */
function Account() {
  const w = useStore((s) => s.settings.wallet);
  const [open, setOpen] = useState(false);
  const net = w ? w.out + w.now - w.in : 0, left = w ? w.in - w.out : 0;
  // la retragere se opresc 4% (până la 10.000 de lei), deci ca să rămână suma întreagă se cere puțin mai mult
  const need = left > 0 ? Math.ceil(left / 0.96) : 0;
  return (
    <section>
      <Head title="Contul Superbet" help={<>
        <p>Scrii cât ai depus și cât ai retras în total, și cât ai acum în cont. Le găsești în aplicația Superbet, la istoricul tranzacțiilor.</p>
        <p>E cel mai sigur bilanț, fiindcă nu depinde de câte bilete ai marcat. Banii de pe biletele încă în joc nu sunt în cont, deci nu se văd aici până nu se termină.</p>
        <p>Sumele se păstrează împreună cu setările tale.</p>
      </>} />
      <div className="nv-panel nv-money">
        {w ? <>
          <b className={cn('num', tone(net))}>{signLei(net)}</b>
          <p>{net > 0 ? 'E câștigul tău de când ai început, cu tot ce ai retras și ce ai în cont.' : net < 0 ? 'Atât ai pierdut de când ai început, socotind tot ce ai retras și ce ai în cont.' : 'Ești exact pe zero.'}</p>
          <div className="mt-4"><Figures items={[{ k: 'Depus', v: lei(w.in) }, { k: 'Retras', v: lei(w.out) }, { k: 'În cont', v: lei(w.now) }]} /></div>
          {left <= 0 ? <p>Ți-ai scos deja toți banii depuși. Ce e în cont e numai câștig.</p>
            : need < w.now ? <p>Ca să-ți scoți banii depuși, retragi <span className="num">{lei(need)}</span>. Îți rămân de joc <span className="num">{lei(Math.round((w.now - need) * 100) / 100)}</span>, numai din câștig.</p> : null}
          <button type="button" className="btn btn-outline mt-4 w-full" onClick={() => setOpen(true)}><Pencil className="h-4 w-4" aria-hidden />Actualizează sumele</button>
          <p>Scrise {dayLabel(w.at).replace(/^./, (c) => c.toLowerCase())}.</p>
        </> : <>
          <p className="!mt-0">Scrie cât ai depus, cât ai retras și cât ai în cont. Îți arăt câștigul adevărat, chiar dacă n-ai marcat toate biletele.</p>
          <button type="button" className="btn btn-primary mt-4 w-full" onClick={() => setOpen(true)}>Trece sumele</button>
        </>}
      </div>
      {open && <AccountEdit onClose={() => setOpen(false)} />}
    </section>
  );
}

function AccountEdit({ onClose }: { onClose: () => void }) {
  const w = useStore((s) => s.settings.wallet);
  const txt = (x?: number) => (x == null ? '' : x.toLocaleString('ro-RO', { maximumFractionDigits: 2, useGrouping: false }));
  const [v, setV] = useState({ in: txt(w?.in), out: txt(w?.out), now: txt(w?.now) });
  const num = (s: string) => (/^\s*0+([.,]0*)?\s*$/.test(s) ? 0 : parseRo(s));
  const a = num(v.in), b = v.out.trim() ? num(v.out) : 0, c = num(v.now), ok = a != null && a > 0 && b != null && c != null;
  const field = (k: keyof typeof v, label: string, hint: string) => (
    <label className="block">
      <span className="block text-[15px] font-semibold">{label}</span>
      <span className="mb-1.5 block text-[13px] text-muted-foreground">{hint}</span>
      <input className="input num h-12 w-full text-[17px]" inputMode="decimal" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value.replace(/[^\d.,]/g, '') })} placeholder="0" />
    </label>
  );
  return (
    <Sheet open onClose={onClose} title="Contul Superbet" subtitle="Sumele în lei, de când ai început">
      <div className="space-y-4">
        {field('in', 'Cât ai depus în total', 'Doar banii tăi, fără bonusuri')}
        {field('out', 'Cât ai retras în total', 'Lasă gol dacă n-ai retras nimic')}
        {field('now', 'Cât ai acum în cont', 'Soldul de bani reali')}
        <button type="button" className="btn btn-primary h-12 w-full" disabled={!ok} onClick={() => { actions.setSettings({ wallet: { in: a!, out: b!, now: c!, at: todayRo() } }); onClose(); }}>Salvează</button>
      </div>
    </Sheet>
  );
}

/** Lista „Ce joc azi” față de restul biletelor puse de mine, pe aceleași zile și la mizele mele. */
function ListVsRest({ all }: { all: Ticket[] }) {
  const plan = usePlan().data;
  if (!plan) return null;
  const ids = new Set([...(plan.ids ?? []), ...plan.days.flatMap((d) => d.tickets.map((t) => t.id)), ...plan.live.map((x) => x.ticket.id)].map(String));
  const mine = all.filter((t) => (t.date ?? '') >= plan.since), on = (t: Ticket) => ids.has(String(t.id)) || (t.played_as != null && ids.has(t.played_as));
  const list = mine.filter(on), rest = mine.filter((t) => !on(t));
  const a = sumUp(list.filter(isOver)), b = sumUp(rest.filter(isOver));
  const side = (k: string, s: Sum, live: number, first?: boolean) => (
    <div className={cn('nv-duel-c', first && 'is-list')}>
      <h3><i aria-hidden />{k}</h3>
      <b className={cn('num', s.n > 0 && tone(s.net))}>{s.n ? signLei(s.net) : '—'}</b>
      {s.n > 0 && <><p><span className="num">{s.won} din {s.n}</span> câștigate</p><p>din 100 de lei s‑au întors <span className="num">{per100(s)}</span></p></>}
      {live > 0 && <p><span className="num">{live}</span> în joc</p>}
    </div>
  );
  return (
    <section>
      <Head title="Lista față de restul" help={<>
        <p><b>Lista</b> = biletele din „Ce joc azi” pe care le-ai pus. <b>Restul</b> = toate celelalte puse de tine. Se compară din {dayLabel(plan.since).toLowerCase()}, de când există lista.</p>
        <p>Uită-te la câți lei s‑au întors din 100: suma întreagă e mai mare acolo unde ai pus mai mulți bani.</p>
      </>} />
      <div className="nv-panel nv-duel">
        {side('Lista', a, list.filter((t) => !isOver(t)).length, true)}{side('Restul', b, rest.filter((t) => !isOver(t)).length)}
        {a.n < 30 && <p className="nv-duel-n">{!list.length ? 'N-ai marcat încă niciun bilet din listă. Apasă „L-am pus” pe cele pe care le joci.' : `${a.n === 0 ? 'Niciun bilet din listă nu s-a terminat' : a.n === 1 ? 'Un singur bilet din listă s-a terminat' : `${bilete(a.n)} din listă s-au terminat`}. Sunt prea puține ca să tragi o concluzie.`}</p>}
      </div>
    </section>
  );
}

/** „Banii mei”: cât am pus, cât am luat și de unde, numai din biletele mele. */
export function MoneyPage() {
  const { lists, loading: busy, settling } = useSections();
  // până vin rezultatele, suma ar fi greșită: aștept în loc să arăt una care sare
  const loading = busy || settling;
  const [span, setSpan] = useState<Span>('all');
  const [by, setBy] = useState<By>('sec');
  const mine = useMemo(() => [...lists.plasate, ...lists.mele], [lists]);
  const real = useMemo(() => mine.filter(hasStake), [mine]);
  const from = span === 'week' ? weekStart() : span === 'month' ? addDays(todayRo(), -29) : '';
  const done = useMemo(() => real.filter((t) => isOver(t) && endDay(t) >= from), [real, from]);
  const s = sumUp(done), points = useMemo(() => curve(done), [done]);
  const live = real.filter((t) => !isOver(t)), noStake = mine.length - real.length;
  const top = done.filter(isWon).reduce<Ticket | null>((b, t) => (!b || netOf(t) > netOf(b) ? t : b), null);
  const groups = (by === 'sec'
    ? [...ORIGINS.map((o) => ({ id: o.id, name: o.name, ts: done.filter((t) => !handMade(t) && originOf(t).id === o.id) })), { id: 'mele' as const, name: 'Ale mele', ts: done.filter(handMade) }]
    : ODDS.map(([name, lo, hi]) => ({ id: null, name, ts: done.filter((t) => (Number(t.total_odds) || 0) >= lo && (Number(t.total_odds) || 0) < hi) })))
    .filter((g) => g.ts.length).map((g) => ({ ...g, s: sumUp(g.ts) }));
  const rows = by === 'sec' ? [...groups].sort((a, b) => b.s.net - a.s.net) : groups;
  const r100 = per100(s);

  return (
    <div className="nv-page">
      <PageTop back={BACK} title="Banii mei" sub="Cât ai pus și cât ai luat, doar pe biletele tale" help={HELP} />
      {loading ? <Skeleton className="h-72 w-full rounded-3xl" /> : !mine.length ? (
        <Empty title="Încă n-ai marcat niciun bilet">Apasă „L-am pus” pe biletele pe care le joci și scrie miza. De acolo se face bilanțul.</Empty>
      ) : (
        <section className="space-y-3">
          <Switcher<Span> soft label="Perioada" value={span} onChange={setSpan} options={[{ value: 'all', label: 'Tot' }, { value: 'month', label: '30 de zile' }, { value: 'week', label: 'Săptămâna' }]} />
          <div className="nv-panel nv-money">
            <b className={cn('num', s.n > 0 && tone(s.net))}>{s.n ? signLei(s.net) : '0 lei'}</b>
            {s.n ? <>
              <p>Ai pus <span className="num">{lei(Math.round(s.put * 100) / 100)}</span> pe {bilete(s.n)} {s.n === 1 ? 'terminat' : 'terminate'} și ai luat înapoi <span className="num">{lei(Math.round(s.back * 100) / 100)}</span>. {r100 != null && <>Din 100 de lei s‑au întors <span className="num">{r100}</span>.</>}</p>
              <p>{s.won === 1 ? 'A ieșit' : 'Au ieșit'} <span className="num">{s.won}</span> din <span className="num">{s.n}</span>.{top && s.won > 1 && <> Cel mai mare ți-a adus <span className="num">{lei(Math.round(backOf(top)))}</span> ({ticketTitle(top)}, cota <span className="num">{wonOdds(top).toLocaleString('ro-RO', { maximumFractionDigits: 2 })}</span>, miza <span className="num">{lei(stakeOf(top))}</span>). Fără el ai fi fost la <span className="num">{signLei(s.net - netOf(top))}</span>.</>}</p>
            </> : <p>Niciun bilet de-al tău nu s-a terminat {span === 'week' ? 'săptămâna asta' : 'în perioada asta'}.</p>}
            {live.length > 0 && <p>Mai ai în joc <span className="num">{lei(live.reduce((a, t) => a + stakeOf(t), 0))}</span>, pe {bilete(live.length)}.</p>}
            {noStake > 0 && <p>{noStake === 1 ? 'Un bilet nu intră în calcul: n-are miza trecută sau era' : `${bilete(noStake)} nu intră în calcul: n-au miza trecută sau erau`} de probă.</p>}
            {points.length > 2 && <Line points={points} />}
          </div>
        </section>
      )}

      <Account />
      {!loading && real.length > 0 && <ListVsRest all={real} />}

      {!loading && rows.length > 0 && (
        <section>
          <Head title="De unde vin și unde se duc" />
          <Switcher<By> soft label="Împarte după" value={by} onChange={setBy} options={[{ value: 'sec', label: 'Pe rubrici' }, { value: 'odds', label: 'Pe cote' }]} />
          <div className="nv-list mt-3">
            {rows.map((g) => (
              <div key={g.name} className="nv-row nv-mine-row">
                {g.id && <SecMark id={(g.id === 'alt' ? 'test' : g.id) as SectionId} />}
                <span className="min-w-0 flex-1">
                  <span className="nv-row-name">{g.name}</span>
                  <span className="nv-row-hint num">{g.s.won} din {g.s.n} câștigate</span>
                  <span className="nv-row-hint num">puși {lei(Math.round(g.s.put))}, luați {lei(Math.round(g.s.back))}</span>
                </span>
                <b className={cn('num shrink-0 text-[17px]', tone(g.s.net))}>{signLei(Math.round(g.s.net))}</b>
              </div>
            ))}
          </div>
          <p className="nv-cap">Un singur bilet mare poate întoarce o rubrică pe plus. Uită-te și la câte au ieșit.</p>
        </section>
      )}
      <div className="nv-list"><NavRow to="/bilete?fila=istoric&produs=plasate" mark={<SecMark id="plasate" size="sm" />} name="Biletele mele terminate" hint="Pe zile, și cele pierdute" /></div>
    </div>
  );
}
