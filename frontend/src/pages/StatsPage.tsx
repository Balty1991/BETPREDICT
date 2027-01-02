import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Activity, CalendarDays, Flag, LineChart, Swords, Trophy, Wallet, Handshake } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { todayRo, addDays } from '@/lib/format';
import { SECTIONS, sectionOf, sectionTitle, tally, variantLabel, isSettled, isWon, wonOdds, BANDS, inBand, early, oneDay, type Band, type SectionDef, type Tally } from '@/lib/sections';
import { useSections, useWonTickets } from '@/lib/useSections';
import { TicketList } from '@/components/TicketCard';
import { Empty, Skeleton } from '@/components/kit';
import { BankrollPanel } from '@/components/BankrollPanel';
import { SkillCard } from '@/components/SkillCard';
import { HealthReport, SignalsCard } from '@/components/HealthReport';
import { Pyramid140Stats } from '@/components/Pyramid140View';
import { CornerTrack, NearMiss, RuleCheck, TrackStats } from '@/components/tickets/stats';
import type { CornerDoc, RuleDoc, TrackDoc } from '@/components/tickets/shared';
import { Figures, Head, More, NavRow, PageTop, SecMark, Switcher, acc, oddTxt, resTone, resTxt } from '@/components/nova/ui';
import { CornerTrialPage, cornerTrialLine, useCornerTrial } from '@/components/CornerTrial';
import { AgreePage, agreeLine } from '@/components/AgreeStats';
import { useAgree } from '@/lib/agree';
import { ContestPage, contestLine, useContest } from '@/components/Contest';
import { MoneyPage } from '@/components/MoneyPage';
import { WinsHero } from '@/components/nova/Hero';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

const HELP = (
  <>
    <p><b>Câștigate din terminate</b>: 12/92 înseamnă că din 92 de bilete încheiate au ieșit 12.</p>
    <p><b>Rezultatul în procente</b> e la miză egală pe fiecare bilet, cu SuperBonus: +20% înseamnă că la 100 de lei puși ai fi rămas cu 120.</p>
    <p>O selecție anulată sau pierdută pe jumătate scade cota plătită. Cifrele folosesc cota plătită, nu pe cea scrisă la început.</p>
    <p><b>Prea devreme</b> înseamnă că sunt prea puține bilete ca să fi ieșit vreunul. Un procent <b>gri</b> vine din foarte puține câștiguri sau dintr-o singură zi norocoasă. Nu te baza încă pe el.</p>
    <p><b>Cotele se judecă separat.</b> La 200+ iese rar câte un bilet, iar pus la un loc cu cele de ~10 strica procentul tuturor.</p>
  </>
);

/** Statistici: întâi rubricile, fiecare cu biletele ei câștigate; analizele stau separat, dedesubt. */
export default function StatsPage() {
  const [sp] = useSearchParams();
  const id = sp.get('rubrica');
  if (id === 'castigate') return <AllWon />;
  if (id === 'concurs') return <ContestPage />;
  if (id === 'bani') return <MoneyPage />;
  if (id === 'banca') return <Sub title="Banca și simulare" sub="Cât au adus biletele Robotului"><BankrollPanel /></Sub>;
  if (id === 'sanatate') return <Sub title="Sănătatea predicțiilor" sub="Cât de bine nimeresc șansele estimate"><SkillCard /><SignalsCard /><HealthReport /></Sub>;
  if (id === 'probacornere') return <Sub title="Proba la cornere" sub="Un model nou, urmărit înainte să ajungă pe bilete"><CornerTrialPage /></Sub>;
  if (id === 'potriviri') return <Sub title="Ales de mai mulți" sub="Ajută când aplicația și Claude sau Muse aleg la fel?"><AgreePage /></Sub>;
  const sec = sectionOf(id);
  return sec ? <SectionStats key={sec.id} sec={sec} /> : <Hub />;
}

const BACK = { to: '/statistici', label: 'Statistici' };
function Sub({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return <div className="nv-page"><PageTop back={BACK} title={title} sub={sub} />{children}</div>;
}

function Hub() {
  const { lists, loading } = useSections();
  const contest = useContest().data;
  const trial = useCornerTrial();
  const agree = useAgree();
  const wonAll = useMemo(() => allWon(lists), [lists]);
  const week = addDays(todayRo(), -6);
  const best = wonAll.filter((t) => t.kind !== 'pyramid').reduce<Ticket | null>((b, t) => (!b || wonOdds(t) > wonOdds(b) ? t : b), null);
  const [band, setBand] = useState<Band>('sub');
  const rows = useMemo(() => SECTIONS.map((s) => ({ s, t: tally(inBand(lists[s.id], band)) })).filter((x) => x.t.n + x.t.pending > 0 || (band === 'sub' && (x.s.id === 'mele' || x.s.id === 'plasate'))), [lists, band]);
  return (
    <div className="nv-page">
      <PageTop title="Statistici" sub="Cifrele și biletele câștigate, pe rubrici" help={HELP} />
      <WinsHero loading={loading} n={wonAll.length} week={wonAll.filter((t) => (t.date ?? '') >= week).length} best={best && oddTxt(wonOdds(best))}
        days={Array.from({ length: 14 }, (_, i) => addDays(todayRo(), i - 13)).map((d) => ({ d, n: wonAll.filter((t) => t.date === d).length }))} />

      <div className="nv-list"><NavRow to="/statistici?rubrica=bani" mark={<span className="nv-ico"><Wallet /></span>} name="Banii mei" hint="Cât ai pus și cât ai luat, doar pe biletele tale" /></div>

      <section>
        <Head title="Pe rubrici" />
        <div className="nv-chips mb-2" role="group" aria-label="Cota biletelor">
          {BANDS.map((b) => <button key={b.id} type="button" aria-pressed={band === b.id} onClick={() => setBand(b.id)}>{b.label}</button>)}
        </div>
        <p className="nv-cap mb-3 mt-0">{BANDS.find((b) => b.id === band)!.says}</p>
        {loading ? <Skeleton className="h-72 w-full rounded-3xl" /> : !rows.length ? <Empty title="Niciun bilet la cota asta">Alege altă cotă de mai sus.</Empty> : (
          <div className="nv-list">
            {rows.map(({ s, t }) => {
              return (
                <NavRow key={s.id} to={`/statistici?rubrica=${s.id}`} mark={<SecMark id={s.id} />} name={s.name}
                  hint={t.n ? <><b className={cn('num', t.won && 'text-win')}>{t.won}</b> din <span className="num">{t.n}</span> câștigate{oneDay(t) && <> · <span className="whitespace-nowrap">{t.day} într-o zi</span></>}</> : t.pending ? `${t.pending} în joc, niciunul terminat` : 'niciun bilet încă'}
                  right={<Res t={t} />} />
              );
            })}
          </div>
        )}
      </section>

      <section>
        <Head title="Analize" />
        <div className="nv-list">
          <NavRow to="/statistici?rubrica=concurs" mark={<span className="nv-ico"><Swords /></span>} name="Concurs între metode" hint={contest?.methods?.length ? contestLine(contest) : 'Care rubrică alege cel mai bine'} />
          <NavRow to="/statistici?rubrica=banca" mark={<span className="nv-ico"><LineChart /></span>} name="Banca și simulare" hint="Cât a câștigat Robotul" />
          <NavRow to="/statistici?rubrica=sanatate" mark={<span className="nv-ico"><Activity /></span>} name="Sănătatea predicțiilor" hint="Șansa estimată față de cât a ieșit" />
          {agree && <NavRow to="/statistici?rubrica=potriviri" mark={<span className="nv-ico"><Handshake /></span>} name="Ales de mai mulți" hint={agreeLine(agree)} />}
          {trial && <NavRow to="/statistici?rubrica=probacornere" mark={<span className="nv-ico"><Flag /></span>} name="Proba la cornere" hint={cornerTrialLine(trial)} />}
        </div>
      </section>
    </div>
  );
}

function Res({ t }: { t: Tally }) {
  const soon = early(t) && !t.won;
  return <span className={cn('nv-val nv-pill num', soon && 'is-soon', resTone(t) === 'win' && 'text-win', resTone(t) === 'loss' && 'text-loss', (early(t) || oneDay(t)) && 'text-muted-foreground')}>{resTxt(t)}</span>;
}

const allWon = (lists: ReturnType<typeof useSections>['lists']) => {
  const seen = new Map<string, Ticket>();
  for (const s of SECTIONS) for (const t of lists[s.id]) if (isWon(t)) seen.set(String(t.id), t);
  return [...seen.values()].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || Number(b.id) - Number(a.id));
};

function AllWon() {
  const { lists, loading } = useSections();
  const [sec, setSec] = useState<SectionDef['id'] | 'all'>('all');
  const all = useMemo(() => allWon(lists), [lists]);
  const has = SECTIONS.filter((s) => lists[s.id].some(isWon));
  const list = sec === 'all' ? all : lists[sec].filter(isWon);
  return (
    <div className="nv-page">
      <PageTop back={BACK} title="Bilete câștigate" sub="Atinge un bilet ca să-i vezi selecțiile" />
      <div className="nv-chips" role="group" aria-label="Rubrica">
        <button type="button" aria-pressed={sec === 'all'} onClick={() => setSec('all')}>Toate <span className="num">{all.length}</span></button>
        {has.map((s) => <button key={s.id} type="button" aria-pressed={sec === s.id} onClick={() => setSec(s.id)} style={acc(s.tone)}><i aria-hidden />{s.name} <span className="num">{lists[s.id].filter(isWon).length}</span></button>)}
      </div>
      <WonList key={sec} list={list} busy={loading} />
    </div>
  );
}

const PAGE = 15;
/** Biletele câștigate ale unei rubrici: cele mai noi sau cele mai mari primele; la atingere se deschide biletul întreg. */
function WonList({ list, busy, empty }: { list: Ticket[]; busy: boolean; empty?: string }) {
  const { tickets, loading } = useWonTickets(list);
  const [sort, setSort] = useState<'new' | 'odds'>('new');
  const [n, setN] = useState(PAGE);
  if (busy || (loading && list.length > 0)) return <div className="space-y-2" aria-busy><Skeleton className="h-20 w-full rounded-2xl" /><Skeleton className="h-20 w-full rounded-2xl" /><Skeleton className="h-20 w-full rounded-2xl" /></div>;
  if (!tickets.length) return <Empty title="Niciun bilet câștigat încă" icon={<Trophy className="h-8 w-8" />}>{empty ?? 'Primul apare aici imediat ce se termină ultimul lui meci.'}</Empty>;
  const sorted = sort === 'odds' ? [...tickets].sort((a, b) => wonOdds(b) - wonOdds(a)) : tickets;
  return (
    <div className="space-y-2">
      {tickets.length > 1 && <div className="flex justify-end gap-3 text-[13px]">
        {([['new', 'Cele mai noi'], ['odds', 'Cota cea mai mare']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={sort === v} className={cn('nv-sort', sort === v && 'is-on')} onClick={() => setSort(v)}>{l}</button>)}
      </div>}
      <TicketList list={sorted.slice(0, n)} title={sectionTitle} />
      {sorted.length > n && <button type="button" className="btn btn-outline w-full" onClick={() => setN(n + PAGE)}>Mai multe ({sorted.length - n})</button>}
    </div>
  );
}

type View = 'won' | 'tiers' | 'more';

function SectionStats({ sec }: { sec: SectionDef }) {
  const { lists, tallies, loading } = useSections();
  const [view, setView] = useState<View>('won');
  const list = lists[sec.id];
  const t = tallies[sec.id];
  const low = useMemo(() => tally(inBand(list, 'sub')), [list]), big = useMemo(() => tally(inBand(list, 'big')), [list]);
  const deep = ['robot', 'cornere', 'piramida', 'test', 'extra'].includes(sec.id);
  const last = list.filter(isSettled).slice(0, 20).reverse();
  return (
    <div className="nv-page" style={acc(sec.tone)}>
      <PageTop back={BACK} mark={<SecMark id={sec.id} size="lg" />} title={sec.name} sub={sec.hint} help={HELP} />
      <div className="nv-panel nv-panel-acc">
        <Figures items={[
          { k: 'Câștigate', v: loading ? '…' : <>{t.won}<small>/{t.n}</small></>, tone: t.won ? 'win' : '' },
          { k: big.n ? 'Sub 200' : 'Rezultat', v: loading ? '…' : !low.n ? '—' : early(low) && !low.won ? <small>prea devreme</small> : resTxt(low), tone: resTone(low) },
          big.n ? { k: 'Peste 200', v: <>{big.won}<small>/{big.n}</small></>, tone: big.won ? 'win' as const : '' as const } : { k: 'Cota max', v: loading ? '…' : oddTxt(t.best) },
          { k: 'În joc', v: loading ? '…' : t.pending },
        ]} />
        {last.length > 3 && (
          <div className="nv-spark" role="img" aria-label={`Ultimele ${last.length} bilete terminate, cele mai noi la dreapta: ${last.filter(isWon).length} câștigate`}>
            {last.map((x) => <i key={String(x.id)} className={isWon(x) ? 'w' : 'l'} />)}
          </div>
        )}
        {last.length > 3 && <p className="nv-cap">Ultimele {last.length} terminate, cel mai nou la dreapta</p>}
        {!loading && (oneDay(low) || (early(low) && low.won > 0)) && <p className="nv-cap">{oneDay(low) ? `${low.day} din cele ${low.won} câștigate au ieșit în aceeași zi, deci poate fi doar noroc.` : 'Sunt încă puține bilete: un singur câștig mută mult procentul.'}</p>}
      </div>

      <Switcher<View> label="Ce vezi" value={view} onChange={setView} options={[
        { value: 'won', label: 'Câștigate', n: loading ? undefined : t.won },
        { value: 'tiers', label: 'Pe cote' },
        ...(deep ? [{ value: 'more' as View, label: 'Detalii' }] : []),
      ]} />

      {view === 'won' && <WonList list={list} busy={loading} empty={t.n ? `Din ${t.n} terminate încă n-a ieșit niciunul.` : undefined} />}
      {view === 'tiers' && <Tiers list={list} />}
      {view === 'more' && <Deep id={sec.id} />}

      <div className="nv-list">
        <NavRow to={sec.live} mark={<SecMark id={sec.id} size="sm" />} name="Biletele în joc" hint={sec.id === 'piramida' ? 'Deschide piramida' : 'Deschide rubrica în Bilete'} />
        {['robot', 'cornere', 'sa', 'zile', 'claude', 'muse', 'plasate', 'mele', 'test'].includes(sec.id) && <NavRow to={`/bilete?fila=istoric&produs=${sec.id}`} mark={<span className="nv-ico nv-ico-sm"><CalendarDays /></span>} name="Toate terminate" hint="Și cele pierdute, pe zile" />}
      </div>
    </div>
  );
}

function Tiers({ list }: { list: Ticket[] }) {
  const rows = useMemo(() => {
    const g = new Map<string, Ticket[]>();
    for (const t of list) { const k = variantLabel(t); g.set(k, [...(g.get(k) ?? []), t]); }
    const mid = (ts: Ticket[]) => ts.reduce((s, t) => s + Number(t.target_odds ?? t.total_odds ?? 0), 0) / ts.length;
    return [...g.entries()].map(([k, ts]) => ({ k, t: tally(ts), o: mid(ts) })).filter((x) => x.t.n + x.t.pending > 0).sort((a, b) => a.o - b.o);
  }, [list]);
  if (!rows.length) return <Empty title="Încă nimic de arătat">Cifrele apar după primele bilete terminate.</Empty>;
  return (
    <div className="nv-panel nv-table">
      <table>
        <thead><tr><th scope="col">Tip</th><th scope="col">Câștigate</th><th scope="col">Așteptat</th><th scope="col">Rezultat</th></tr></thead>
        <tbody>{rows.map(({ k, t }) => (
          <tr key={k}><th scope="row">{k}</th>
            <td className="num"><b className={t.won ? 'text-win' : ''}>{t.won}</b>/{t.n}</td>
            <td className="num">{t.n ? t.expected.toFixed(1).replace('.', ',') : '—'}</td>
            <td className={cn('num font-bold', resTone(t) === 'win' && 'text-win', resTone(t) === 'loss' && 'text-loss', (early(t) || oneDay(t)) && 'font-medium text-muted-foreground')}>{resTxt(t)}</td></tr>
        ))}</tbody>
      </table>
      <p className="nv-cap">„Așteptat” = câte ar fi trebuit să iasă după șansele scrise pe bilete. Gri sau „prea devreme” = prea puține bilete ca să tragi o concluzie.</p>
    </div>
  );
}

function Deep({ id }: { id: SectionDef['id'] }) {
  const track = useAsync(() => getJSON<TrackDoc>('api/stats/super_tickets.json').catch(() => null), []);
  const corners = useAsync(() => getJSON<CornerDoc>('api/stats/corner_tickets.json').catch(() => null), []);
  const rules = useAsync(() => getJSON<RuleDoc>('api/stats/rule_check.json').catch(() => null), []);
  if (id === 'piramida') return <Pyramid140Stats track="1.20" />;
  if (track.loading || corners.loading) return <Skeleton className="h-60 w-full rounded-3xl" />;
  if (id === 'robot') return <div className="space-y-3"><TrackStats d={track.data} /><RuleCheck d={rules.data} /></div>;
  if (id === 'cornere') return <CornerTrack d={corners.data} />;
  if (id === 'test') return (
    <div className="space-y-3">
      <NearMiss n={track.data?.test_near} fila="test" /><NearMiss n={corners.data?.test_near} fila="test" />
      <More title="Ce se testează" open><div className="nv-prose"><p><b>100+</b>: dacă biletele foarte mari ies măcar din când în când.</p><p><b>Robot 2</b>: aceleași predicții ca Robotul, combinate după cât valorează biletul. Îl vezi în Bilete, la Robot.</p><p><b>R4-3</b>: oprit pe 28 decembrie, a ieșit sub așteptări. Biletele terminate rămân în cifrele de mai sus.</p><p>Biletele de test nu intră în cifrele Robotului și ale Cornerelor.</p></div></More>
    </div>
  );
  return <p className="nv-panel nv-prose">Al doilea set de bilete mari, pentru buget mai mare. Nu intră în cifrele Robotului.</p>;
}
