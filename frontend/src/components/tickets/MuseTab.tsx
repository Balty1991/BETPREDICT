import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { pct } from '@/lib/format';
import { Empty, Loading } from '@/components/kit';
import { TicketRow } from '@/components/TicketCard';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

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
interface Analyst { name: string; url: string; intro: string; empty: string; robotNote: string }

const MUSE: Analyst = {
  name: 'Muse',
  url: 'api/muse.json',
  intro: 'Biletele alese zilnic de Muse, comparate cu Robotul la cote apropiate. Muse alege din statistici publice, separat de modelul aplicației.',
  empty: 'Biletele noi apar dimineața, odată cu oferta zilei.',
  robotNote: 'Biletele Muse sunt puse pe rând după cota lor reală, nu după ținta anunțată. Robotul joacă aceste ținte de mai demult, deci are mai multe bilete.',
};
const CLAUDE: Analyst = {
  name: 'Claude',
  url: 'api/claude.json',
  intro: 'Bilete făcute de Claude citind meciurile unul câte unul: preț corect, formă, clasament, absențe. La fiecare meci alege cea mai bine plătită piață de goluri din oferta Superbet, la cote între 1,50 și 2,60. Motivul e pe bilet.',
  empty: 'Biletele apar aici după ce Claude face analiza zilei.',
  robotNote: 'Robotul e numărat din aceeași zi de start ca biletele Claude.',
};

const TARGET_LABEL: Record<string, string> = {
  m5: 'sub 5', m10: '~10', m50: '~50', m100: '~100', m500: '~500', e10: '~10', e100: '~100', e500: '~500', e1000: '~1.000',
  c10: 'clasic ~10', c100: 'clasic ~100', c500: 'clasic ~500', c1000: 'clasic ~1.000',
};
const robotOf = (variant?: string) => `s${(variant ?? '').slice(1)}`;
/** Sub atâtea bilete decontate nu tragem concluzii. */
const MIN_N = 30;
const PAGE = 8;

const settled = (t: Ticket) => t.status === 'won' || t.status === 'lost' || t.status === 'partial' || t.status === 'void';
const byDateDesc = (a: Ticket, b: Ticket) => String(b.date ?? '').localeCompare(String(a.date ?? ''));
// Data apare deja pe rând („Azi”, „Ieri”…), deci titlul rămâne scurt.
const ticketTitle = (t: Ticket, who: Analyst) => `${who.name} · ${(TARGET_LABEL[t.variant ?? ''] ?? '').startsWith('clasic') ? '' : 'cotă '}${TARGET_LABEL[t.variant ?? ''] ?? ''}`;

function roiTone(roi: number | null | undefined) {
  return roi == null ? '' : roi >= 0 ? 'text-win' : 'text-loss';
}

function Roi({ v }: { v: number | null | undefined }) {
  return <span className={cn('num font-bold', roiTone(v))}>{v == null ? '—' : `${v > 0 ? '+' : ''}${pct(v)}`}</span>;
}

function SectionHead({ title, count, children }: { title: string; count?: number; children: string }) {
  return (
    <div className="px-0.5">
      <h2 className="font-display flex items-center gap-2 text-[17px] font-black">
        {title}
        {count != null && count > 0 && <span className="num rounded-full bg-primary/15 px-2 py-px text-[11px] font-bold text-primary">{count}</span>}
      </h2>
      <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{children}</p>
    </div>
  );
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

function Finished({ tickets, who }: { tickets: Ticket[]; who: Analyst }) {
  const [shown, setShown] = useState(PAGE);
  return (
    <details className="card group px-3.5 py-3">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
        <span className="min-w-0">
          <span className="font-display block text-[17px] font-black">Încheiate <span className="num text-[12px] font-bold text-muted-foreground">{tickets.length}</span></span>
          <span className="block text-[11.5px] leading-snug text-muted-foreground">Biletele {who.name} decontate, cele mai noi primele.</span>
        </span>
        <span className="shrink-0 text-xs font-semibold text-primary group-open:hidden">Deschide</span>
        <span className="hidden shrink-0 text-xs font-semibold text-primary group-open:inline">Ascunde</span>
      </summary>
      <div className="mt-3 space-y-2 border-t pt-3">
        {tickets.slice(0, shown).map((t) => <TicketRow key={String(t.id)} t={t} title={ticketTitle(t, who)} />)}
        {shown < tickets.length && (
          <button type="button" className="press flex min-h-10 w-full items-center justify-center rounded-xl text-xs font-semibold text-primary"
            onClick={() => setShown((s) => s + PAGE)}>
            Arată mai multe ({tickets.length - shown} rămase)
          </button>
        )}
      </div>
    </details>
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

  if (doc.loading && !d) return <Loading />;
  if (!d) return (
    <Empty title={`Încă nu sunt bilete ${who.name} publicate`} icon={<Sparkles className="h-8 w-8" />}>
      Rubrica apare după prima rulare cu biletele zilei.
    </Empty>
  );

  const todayIds = new Set(d.today.map((t) => String(t.id)));
  const pastLive = d.history.filter((t) => !settled(t) && !todayIds.has(String(t.id))).sort(byDateDesc);
  const live = [...d.today, ...pastLive];
  const done = d.history.filter(settled).sort(byDateDesc);

  return (
    <div className="space-y-5">
      <p className="px-0.5 text-[12.5px] leading-snug text-muted-foreground">
        {who.intro}
      </p>
      {d.note && (
        <p className="card px-3.5 py-3 text-[12px] leading-snug"><b>Analiza zilei.</b> {d.note}</p>
      )}


      {/* Fără bilete terminate, tabelul ar fi doar zerouri. */}
      {d.stats.total.n > 0 && <Summary d={d} who={who} />}

      <section className="space-y-2.5" aria-label="În joc">
        <SectionHead title="În joc" count={live.length}>Biletele de azi și cele din zilele trecute care încă nu s-au terminat.</SectionHead>
        {live.length === 0 ? (
          <Empty title={`Niciun bilet ${who.name} în joc`} icon={<Sparkles className="h-8 w-8" />}>{who.empty}</Empty>
        ) : (
          <div className="space-y-2">
            {live.map((t) => <TicketRow key={String(t.id)} t={t} title={ticketTitle(t, who)} />)}
          </div>
        )}
      </section>

      {done.length > 0 && <Finished tickets={done} who={who} />}
    </div>
  );
}
