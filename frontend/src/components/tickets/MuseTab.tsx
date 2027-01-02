import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { pct } from '@/lib/format';
import { Empty, Loading } from '@/components/kit';
import { TicketList } from '@/components/TicketCard';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Head, More } from '@/components/nova/ui';
import { isLostTicket } from '@/lib/board';
import { numbered } from './shared';
import { useTicketLimit } from '@/lib/counts';
import { LimitNote } from './LimitNote';

/** Statistici pe o țintă de cotă (api/muse.json → stats.tiers / stats.total). `n` = bilete decontate. */
interface MuseTier {
  /** Câte bilete ar fi trebuit să intre după prețul corect Pinnacle (doar la Claude). */
  expected?: number | null;
  variant?: string;
  target?: number;
  n: number;
  won: number;
  lost: number;
  pending: number;
  roi: number | null;
  legs_hit: number;
  legs_settled: number;
  leg_rate: number | null;
  best: number | null;
  /** Cotele reale numărate pe treaptă (doar la Muse): [de la, până la). */
  range?: [number, number | null];
}

/** Același lucru pentru Robot, pe ținta echivalentă (s10…s500). */
interface RobotTier {
  variant: string;
  target: number;
  n: number;
  won: number;
  lost: number;
  pending: number;
  expected?: number;
  roi: number | null;
  best: number | null;
}

interface MuseDoc {
  schema: string;
  date: string;
  generated_at?: string;
  today: Ticket[];
  history: Ticket[];
  stats: { tiers: MuseTier[]; total: MuseTier };
  robot: RobotTier[];
  /** Pe scurt, ce a fost de analizat azi (doar la Claude). */
  note?: string | null;
  since?: string;
}

/** Un analist cu rubrica lui: aceeași pagină, alt fișier și alte texte. */
interface Analyst { id: 'claude' | 'muse'; name: string; url: string; intro: string; empty: string; robotNote: string }

const MUSE: Analyst = {
  id: 'muse',
  name: 'Muse',
  url: 'api/muse.json',
  intro: 'Biletele alese zilnic de Muse, comparate cu Robotul la cote apropiate. Muse alege din statistici publice, separat de modelul aplicației.',
  empty: 'Biletele noi apar dimineața, odată cu oferta zilei.',
  robotNote: 'Biletele Muse sunt puse pe rând după cota lor reală, nu după ținta anunțată. Robotul joacă aceste ținte de mai demult, deci are mai multe bilete.',
};
const CLAUDE: Analyst = {
  id: 'claude',
  name: 'Claude',
  url: 'api/claude.json',
  intro: 'Bilete făcute de Claude citind meciurile unul câte unul: preț corect, formă, clasament, absențe. La fiecare meci alege cea mai bine plătită piață de goluri din oferta Superbet, la cote între 1,50 și 2,60. Motivul e pe bilet. Biletul pe 7 zile e făcut automat, cu aceeași metodă de preț: când pierde, vine altul.',
  empty: 'Biletele apar aici după ce Claude face analiza zilei.',
  robotNote: 'Robotul e numărat din aceeași zi de start ca biletele Claude.',
};

const TARGET_LABEL: Record<string, string> = {
  week: '7 zile', m5: 'sub 5', m10: '~10', m50: '~50', m100: '~100', m500: '~500', e10: '~10', e100: '~100', e500: '~500', e1000: '~1.000',
  c10: 'clasic ~10', c100: 'clasic ~100', c500: 'clasic ~500', c1000: 'clasic ~1.000',
};
const robotOf = (variant?: string) => `s${(variant ?? '').slice(1)}`;
/** Sub atâtea bilete decontate nu tragem concluzii. */
const MIN_N = 30;
const PAGE = 8;

const settled = (t: Ticket) => t.status === 'won' || t.status === 'lost' || t.status === 'partial' || t.status === 'void';
const byDateDesc = (a: Ticket, b: Ticket) => String(b.date ?? '').localeCompare(String(a.date ?? ''));
// Data apare deja pe rând („Azi”, „Ieri”…), deci titlul rămâne scurt.
const ticketTitle = (t: Ticket) => { const l = TARGET_LABEL[t.variant ?? ''] ?? ''; if (!l && t.variant_label) return t.variant_label; return t.variant === 'week' ? 'Bilet pe 7 zile' : l.startsWith('clasic') ? `Clasic ${l.slice(7)}` : `Cotă ${l}`; };

function roiTone(roi: number | null | undefined) {
  return roi == null ? '' : roi >= 0 ? 'text-win' : 'text-loss';
}

function Roi({ v }: { v: number | null | undefined }) {
  return <span className={cn('num font-bold', roiTone(v))}>{v == null ? '—' : `${v > 0 ? '+' : ''}${pct(v)}`}</span>;
}

/** Rezumatul: analistul pe un rând de cifre, apoi comparația cu Robotul pe aceleași ținte, într-un tabel mic. */
function Summary({ d, who }: { d: MuseDoc; who: Analyst }) {
  const t = d.stats.total;
  const few = t.n < MIN_N;
  // Două serii Claude pe aceeași țintă: Robotul se numără o singură dată.
  const variants = new Set(d.stats.tiers.map((x) => robotOf(x.variant)));
  const robotAll = d.robot.filter((r) => variants.has(r.variant ?? ''));
  const rWon = robotAll.reduce((s, r) => s + r.won, 0);
  const rN = robotAll.reduce((s, r) => s + r.n, 0);
  // ROI total la miză egală = media ROI-urilor ponderată cu numărul de bilete decontate.
  const rRoi = rN ? robotAll.reduce((s, r) => s + (r.roi ?? 0) * r.n, 0) / rN : null;
  return (
    <section className="card space-y-3 p-3.5" aria-label={`Rezumat ${who.name}`}>
      <div className="grid grid-cols-3 gap-2 text-center">
        <div>
          <div className="num text-[20px] font-black leading-tight"><span className={t.won > 0 ? 'text-win' : ''}>{t.won}</span><span className="text-[13px] text-muted-foreground">/{t.n}</span></div>
          <div className="text-[10px] font-semibold text-muted-foreground">bilete câștigate din terminate</div>
        </div>
        <div>
          <div className="num text-[20px] font-black leading-tight">{t.leg_rate == null ? '—' : pct(t.leg_rate)}</div>
          <div className="text-[10px] font-semibold text-muted-foreground">selecții intrate ({t.legs_hit}/{t.legs_settled})</div>
        </div>
        <div>
          <div className="text-[20px] font-black leading-tight"><Roi v={t.roi} /></div>
          <div className="text-[10px] font-semibold text-muted-foreground">rezultat la miză egală pe bilet</div>
        </div>
      </div>

      <table className="w-full text-[12px]">
        <caption className="sr-only">{who.name} comparat cu Robotul, pe aceleași ținte de cotă</caption>
        <thead>
          <tr className="text-[10px] uppercase tracking-wider text-muted-foreground">
            <th scope="col" className="pb-1 text-left font-bold">Țintă cotă</th>
            <th scope="col" className="pb-1 text-right font-bold">{who.name}</th>
            <th scope="col" className="pb-1 text-right font-bold">Robot</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {d.stats.tiers.filter((m) => m.n > 0 || !/^(c|m5$)/.test(m.variant ?? '')).map((m) => {
            const r = d.robot.find((x) => x.variant === robotOf(m.variant));
            return (
              <tr key={m.variant}>
                <th scope="row" className="py-1.5 text-left font-semibold">{TARGET_LABEL[m.variant ?? ''] ?? m.target}
                  {m.range && m.variant !== 'm5' && <span className="num ml-1.5 text-[10px] font-normal text-muted-foreground">{m.range[1] ? `${m.range[0]}–${m.range[1]}` : `peste ${m.range[0]}`}</span>}
                </th>
                <td className="py-1.5 text-right"><span className="num">{m.won}/{m.n}</span> · <Roi v={m.roi} /></td>
                <td className="py-1.5 text-right">{r ? <><span className="num">{r.won}/{r.n}</span> · <Roi v={r.roi} /></> : '—'}</td>
              </tr>
            );
          })}
          <tr className="font-bold">
            <th scope="row" className="py-1.5 text-left">Total</th>
            <td className="py-1.5 text-right"><span className="num">{t.won}/{t.n}</span> · <Roi v={t.roi} /></td>
            <td className="py-1.5 text-right"><span className="num">{rWon}/{rN}</span> · <Roi v={rRoi} /></td>
          </tr>
        </tbody>
      </table>

      <p className="text-[11px] leading-snug text-muted-foreground">
        Cifrele sunt „câștigate/terminate · rezultat la miză egală” (+50% = ai fi câștigat jumătate din cât ai pus). {who.robotNote}
        {few && <> <b className="text-foreground">Prea puține bilete {who.name} ({t.n}) ca să tragem concluzii</b> — comparația începe să spună ceva abia după câteva zeci.</>}
      </p>
    </section>
  );
}

function Finished({ tickets }: { tickets: Ticket[] }) {
  const [shown, setShown] = useState(PAGE);
  return (
    <More title="Terminate" hint={`${tickets.length} bilete, cele mai noi primele`}>
      <div className="tk-stack">
        <TicketList list={tickets.slice(0, shown)} title={ticketTitle} />
        {shown < tickets.length && <button type="button" className="btn btn-outline w-full" onClick={() => setShown((s) => s + PAGE)}>Mai multe ({tickets.length - shown})</button>}
      </div>
    </More>
  );
}

/** Fila „Muse”: își încarcă singură api/muse.json. */
export function MuseTab() {
  return <AnalystTab key="muse" who={MUSE} />;
}

/** Fila „Claude”: aceeași pagină, din api/claude.json. */
export function ClaudeTab() {
  return <AnalystTab key="claude" who={CLAUDE} />;
}

function AnalystTab({ who }: { who: Analyst }) {
  const doc = useAsync(() => getJSON<MuseDoc>(who.url), [who.url]);
  const d = doc.data;
  const limit = useTicketLimit();

  if ((doc.loading && !d) || limit.loading) return <Loading />;
  if (!d) return (
    <Empty title={`Încă nu sunt bilete ${who.name} publicate`} icon={<Sparkles className="h-8 w-8" />}>
      Rubrica apare după prima rulare cu biletele zilei.
    </Empty>
  );

  const todayIds = new Set(d.today.map((t) => String(t.id)));
  const pastLive = d.history.filter((t) => !settled(t) && !todayIds.has(String(t.id))).sort(byDateDesc);
  // Biletele pe 7 zile stau unul lângă altul, după cele ale zilei.
  const all = [...d.today, ...pastLive].filter(limit.show);
  const live = [...all.filter((t) => t.variant !== 'week'), ...all.filter((t) => t.variant === 'week')];
  // biletele de azi deja pierdute rămân în listă, dar nu se numără
  const openN = live.filter((t) => !settled(t) && !isLostTicket(t)).length;
  const title = numbered(live, ticketTitle);
  const done = d.history.filter(settled).sort(byDateDesc);

  return (
    <div className="space-y-5">
      <section aria-label="În joc">
        <Head title="În joc" n={openN} help={<><p>{who.intro}</p>{d.note && <p><b>Analiza zilei.</b> {d.note}</p>}</>} />
        <LimitNote section={who.id} shown={openN} />
        {live.length === 0 ? (
          limit.minBack > 0 ? <p className="nv-none">Niciun bilet peste limita aleasă mai sus.</p> : <Empty title={`Niciun bilet ${who.name} în joc`} icon={<Sparkles className="h-8 w-8" />}>{who.empty}</Empty>
        ) : (
          <div className="tk-stack"><TicketList list={live} title={title} spot /></div>
        )}
      </section>

      {/* Fără bilete terminate, tabelul ar fi doar zerouri. */}
      {d.stats.total.n > 0 && <More title="Față de Robot" hint={`${d.stats.total.won} câștigate din ${d.stats.total.n}, pe trepte de cotă`}><Summary d={d} who={who} /></More>}
      {done.length > 0 && <Finished tickets={done} />}
    </div>
  );
}
