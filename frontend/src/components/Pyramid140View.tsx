import { useAsync } from '@/lib/fetcher';
import { loadPyramid, loadPyramid140, loadPyramidGoal130, loadPyramidMici, loadPyramidMix, loadPyramidRisk, loadPyramidSafe } from '@/lib/data';
import { odds as fo, pct, lei } from '@/lib/format';
import { Card, Loading, Stat, Badge, Notice, PriceNote } from '@/components/kit';
import { HeroTicket } from '@/components/TicketCard';
import type { PyramidBacktest } from '@/lib/types';
import { cn } from '@/lib/utils';
import { More } from '@/components/nova/ui';
import { PyrMine } from '@/components/PyrMine';

export type Track = '2.00' | '1.20' | '1.40' | '1.55' | '1.60' | 'boost' | 'mici' | 'r5' | 'r10' | 'r100' | 'mix140' | 'mix25' | 'goal130' | 'sa';
export function useP140(track: Track = '1.40') {
  return useAsync(() => (track === '2.00' ? loadPyramid() : track === 'goal130' ? loadPyramidGoal130() : track === 'mici' ? loadPyramidMici() : track === 'mix140' || track === 'mix25' ? loadPyramidMix(track) : track === 'r5' || track === 'r10' || track === 'r100' ? loadPyramidRisk(track)
    : track === '1.20' || track === '1.55' || track === '1.60' || track === 'boost' || track === 'sa' ? loadPyramidSafe(track) : loadPyramid140()), [track]);
}
type RiskBt = { tickets: number; won: number; hit: number | null; expected_hit: number | null; avg_odds: number | null; flat_roi: number | null; invested_lei: number; returned_lei: number; from: string; to: string; note?: string };
function RiskBacktest({ bt }: { bt?: RiskBt | null }) {
  if (!bt) return null;
  return (
    <Card className="p-4">
      <h2 className="mb-1 font-semibold">Backtest walk-forward ({bt.from} → {bt.to})</h2>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Bilete" value={bt.tickets} sub={`${bt.won} câștigate`} />
        <Stat label="Rată reală" value={bt.hit != null ? pct(bt.hit) : '—'} sub={`estimat ${bt.expected_hit != null ? pct(bt.expected_hit) : '—'}`} />
        <Stat label="Cotă medie" value={bt.avg_odds != null ? fo(bt.avg_odds) : '—'} />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Miză 2 lei pe serie: băgat {lei(bt.invested_lei)}, scos {lei(bt.returned_lei)}. {bt.note}</p>
    </Card>
  );
}
const COPY: Record<Track, { eyebrow: string; title: string; text: string; lost: string }> = {
  '2.00': { eyebrow: 'Value · cotă 1.85–2.20', title: 'Piramida Value 2.00',
    text: 'Începe cu piețele standard 1X2, peste/sub goluri, GG/NG, șansă dublă și egal returnat din ligi non-top; dacă nu există combinație eligibilă, extinde la toate ligile fără să relaxeze filtrele. Maximum 4 evenimente, cel puțin 1.40 pe selecție, cotă totală 1.85–2.20, praguri de șansă și EV, maximum 10 pași. Piețele experimentale rămân pe hârtie. Retragerea orientativă este 50% din profit; nu creștem miza după pierdere.',
    lost: 'Mâine Piramida Value 2.00 reîncepe de la treapta 1.' },
  '1.20': { eyebrow: 'Un bilet pe zi, cotă ~1,45', title: 'Piramida 1,45',
    text: 'O selecție sigură de 1,38–1,55 sau două mici de 1,15–1,25 din ligi diferite, din predicțiile recomandate pentru meciurile de azi (10–24, doar cluburi). Le luăm pe cele cu șansa cea mai mare (~65–70% pe pas). Până pe 11.12 piramida era la cota ~2: un pas ieșea cam o dată din două, iar seriile nu treceau de 2 pași. La ~1,45 seriile merg mai departe (la 70% pe pas, 3 la rând în ~1 din 3 serii). Pui jumătate din bancă. La treptele 3, 6 și 9 se retrage automat jumătate din bancă. Fără selecții potrivite, ziua e pauză.',
    lost: 'S-a pierdut jumătatea pusă. Seria continuă cu ce a rămas.' },
  sa: { eyebrow: 'Un favorit pe zi, cotă ~1,45', title: 'Piramida SuperAvantaj',
    text: 'Un singur favorit pe zi (gazdă sau oaspete, cotă 1,30–1,60), doar din meciurile cu SuperAvantaj Superbet: pariul câștigă și dacă echipa conduce oricând cu 2 goluri, chiar dacă nu mai câștigă meciul. Robotul verifică minutul golurilor și decontează așa. Doar cluburi, azi 10–24. Pui jumătate din bancă; la treptele 3, 6 și 9 se retrage automat jumătate din bancă. Fără favorit potrivit, ziua e pauză. Pe arhivă, SuperAvantaj scade pierderea pe favoriți de la −1,2% la −0,4% (limită de jos): marja casei rămâne, dar e cea mai mică.',
    lost: 'S-a pierdut jumătatea pusă. Seria continuă cu ce a rămas.' },
  '1.40': { eyebrow: 'Cotă în jur de 1.40', title: 'Piramida 1.40',
    text: 'Un singur meci pe zi la cota 1.35–1.40 (≥ 65%), cel mai sigur, corectat cu cât intră de fapt fiecare piață; doar dacă nu există, 2 selecții de cel mult 1.40. Pe istoric: 72% pași câștigați, record 17. Reinvestești tot; încasarea e doar propusă.',
    lost: 'Mâine Piramida 1.40 reîncepe de la treapta 1.' },
  '1.55': { eyebrow: 'Cotă 1.40–1.70 · doar pe plus', title: 'Piramida 1.40–1.70',
    text: 'Un pas pe zi, cotă 1.40–1.70, deci banca urcă cu 40–70% când intră, nu cu 18% ca la 1.20. Intră doar o cotă mărită Superbet din bandă sau o selecție din piețele care au ieșit pe plus (Peste 1.5/2.5, 1X, 12, gazde), și numai dacă pasul nu e pe minus. Altfel e pauză. Reinvestirea totală la 1.40, fără acest filtru, a pierdut pe 2020–2026; de aceea nu jucăm orice pas.',
    lost: 'Mâine piramida 1.40–1.70 reîncepe de la treapta 1.' },
  '1.60': { eyebrow: 'Cotă în jur de 1.60', title: 'Piramida 1.60',
    text: '2 selecții de cel mult 1.40 fiecare (≥ 70%), combinația cu cea mai mare șansă. Pe istoric: 60% pași câștigați, record 13 — serii mai scurte decât la 1.20 și 1.40. Reinvestești tot; încasarea e doar propusă.',
    lost: 'Mâine Piramida 1.60 reîncepe de la treapta 1.' },
  boost: { eyebrow: 'Cote mărite Superbet · EV pozitiv', title: 'Piramida Cote mărite',
    text: 'Un singur pariu pe zi: caută întâi o cotă mărită obișnuită cu EV pozitiv și șansă cât mai mare (1.25–3.20); dacă nu există, încearcă Super Cota doar ca rezervă și numai dacă trece filtrele. Graficul folosește media cotelor efective decontate din această pistă, nu ținta nominală 2.00. Istoricul este scurt și trebuie interpretat prudent; fără candidat potrivit, ziua este pauză.',
    lost: 'Mâine Piramida Cote mărite reîncepe de la treapta 1.' },
  mici: { eyebrow: 'Cotă în jur de 2.00', title: 'Piramida 2.00 Ligi mici',
    text: 'Favoriți din League One, League Two și National League. Reinvestești tot. După 7 câștiguri încasezi tot. După o pierdere reiei de la treapta 1.',
    lost: 'Mâine Piramida Ligi mici reîncepe de la treapta 1.' },
  r5: { eyebrow: 'Riscant · cotă în jur de 5', title: 'Piramida ~5',
    text: 'Din 25.10: 2–4 selecții, fiecare cu cota de cel puțin 1.40, EV realist ≥ −3% (altfel nu se publică), fără meciuri cu start între 00:00 și 07:00 ora României; cota totală ~5, câte una pe meci și pe ligă. Pornești cu 2 lei din bugetul săptămânal și reinvestești; încasarea e doar propusă. După o pierdere evită familia de piață pierdută și reia cu 2 lei. Niciodată mize mai mari după pierderi.',
    lost: 'Mâine Piramida ~5 se reorganizează și reia cu 2 lei.' },
  r10: { eyebrow: 'Riscant · cotă în jur de 10', title: 'Piramida ~10',
    text: 'Din 25.10: 2–4 selecții, fiecare cu cota de cel puțin 1.40, EV realist ≥ −3% (altfel nu se publică), fără meciuri cu start între 00:00 și 07:00 ora României; cota totală ~10, câte una pe meci și pe ligă. Pornești cu 2 lei; încasarea e doar propusă. După o pierdere se reorganizează și reia cu 2 lei. Niciodată mize mai mari după pierderi.',
    lost: 'Mâine Piramida ~10 se reorganizează și reia cu 2 lei.' },
  r100: { eyebrow: 'Experimental · pe hârtie · 5 pași la ~2.5', title: 'Piramida 100+',
    text: 'Un bilet pe zi la cota ~2.5 din cele mai mici cote la Gazdele 1-3 goluri și Cartonașe Sub 4.5/5.5 (cota Superbet), câte una pe meci, fără ligile slabe și fără meciuri de noapte. Reinvestești tot 5 pași (2 lei → ~200+ lei); după o pierdere reiei cu 2 lei. Doar urmărire până avem rezultate live.',
    lost: 'Mâine Piramida 100+ reia cu 2 lei de la treapta 1.' },
  mix140: { eyebrow: 'Cotă 1.35–1.45 · Robot + Supersocial', title: 'Piramida Mix 1.40',
    text: 'O selecție cu probabilitate prudentă ridicată; numai cote Superbet reale. Amestecă piețele principale ale Robotului cu selecții Supersocial doar dacă există minimum 100 de rezultate istorice și lift de cel puțin 1.00. Praguri mai stricte decât pista veche; dacă nu există combinație suficient de bună, ziua rămâne pauză. Miza de start implicită este 2 lei și nu crește după pierdere.',
    lost: 'Mâine seria Mix 1.40 reîncepe de la treapta 1.' },
  mix25: { eyebrow: 'Risc ridicat · cotă 2.50–3.125 · 5 pași', title: 'Piramida Mix 2.5×5',
    text: 'Ținta de cotă rămâne ~2.5 pe pas. Combină piețele Robotului (1X2, egal returnat, GG) cu Supersocial doar pe piețe cu cel puțin 100 de rezultate și lift ≥1.00; maximum 4 selecții, din meciuri și familii diferite, maximum 2 pe ligă. Folosește cote Superbet reale și probabilitate prudentă; publică bilet numai la șansă estimată ≥42% și EV estimat ≥+2%. Dacă nu trece filtrul, este pauză, nu forțăm. Miza de start implicită: 2 lei; fără martingale. Câștigurile și șansa nu sunt garantate.',
    lost: 'Seria Mix 2.5×5 reîncepe de la treapta 1 cu miza ta de start.' },
  goal130: { eyebrow: 'Cotă 1.50–1.70 · 1–3 selecții · serii lungi', title: 'Piramida 1.50–1.70',
    text: 'Pe fiecare treaptă alege 1–3 selecții a căror cotă totală cade în 1.50–1.70, cu cea mai mare șansă comună fără marjă. La egalitate ia mai puține selecții și cota mai aproape de 1.50. Modelul doar oprește o selecție când e mult sub piață. Fără cote lungite, fără start după 21:00, cornere și cartonașe doar dacă istoricul le susține. Procentele sunt estimări.',
    lost: 'Seria reîncepe de la treapta 1 cu miza de start.' },
};
type P100Tp = { steps: number; p_complete: number; multiplier: number; roi_cycle: number; payout_2lei: number; weeks_to_complete: number | null; reach: number[] };
type P100St = { n: number; w: number; wr: number; roi: number; odds: number; legs: number; days: number } | null;
type P100Bt = { rule: string; from: string; to: string; split: string; legs_pool: number; verdict: string;
  targets: { target: number; train: P100St; test: P100St; step_roi_ci90: [number, number]; days_with_ticket: number; take_profit: P100Tp[] }[] };
function P100Backtest({ bt }: { bt?: P100Bt | null }) {
  if (!bt?.targets) return null;
  const main = bt.targets.find((t) => t.target === 2.5) ?? bt.targets[0];
  const tp5 = main.take_profit.find((x) => x.steps === 5);
  return (
    <Card className="p-4">
      <h2 className="mb-1 font-semibold">Backtest walk-forward ({bt.from} → {bt.to})</h2>
      <p className="mb-2 text-[11px] text-muted-foreground">Reguli fixate pe zilele până la {bt.split}, testate după. {bt.legs_pool} selecții la cota Superbet urmărită.</p>
      {tp5 && (
        <div aria-label="Șansa de a ajunge la fiecare treaptă" className="mb-3">
          <div className="mb-1 text-xs font-semibold">Ținta 2.5 · șansa de a trece fiecare treaptă</div>
          <div className="flex items-end gap-2">{tp5.reach.map((p, i) => (
            <div key={i} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1">
              <span className="num text-[10px] font-bold">{(p * 100).toFixed(p < 0.1 ? 1 : 0)}%</span>
              <div className="w-full rounded-t-md bg-[hsl(var(--primary))]" style={{ height: `${Math.max(3, Math.round(p * 150))}px` }} />
              <span className="num text-center text-[10px] leading-tight text-muted-foreground">T{i + 1}<br />×{(Math.pow(tp5.multiplier, (i + 1) / 5)).toFixed(0)}</span>
            </div>))}
          </div>
        </div>
      )}
      <table className="w-full text-xs">
        <thead><tr className="text-muted-foreground"><th className="py-1 text-left font-medium">Țintă</th><th className="text-right font-medium">Pas test</th><th className="text-right font-medium">ROI pas</th><th className="text-right font-medium">5 pași</th><th className="text-right font-medium">Săpt.</th></tr></thead>
        <tbody>{bt.targets.map((t) => { const k5 = t.take_profit.find((x) => x.steps === 5); return (
          <tr key={t.target} className="border-t"><td className="py-1.5">~{t.target}</td><td className="text-right num">{t.test ? `${t.test.w}/${t.test.n}` : '—'}</td>
            <td className="text-right num">{t.test ? pct(t.test.roi) : '—'}</td><td className="text-right num">{k5 ? `${(k5.p_complete * 100).toFixed(1)}% ×${k5.multiplier.toFixed(0)}` : '—'}</td>
            <td className="text-right num">{k5?.weeks_to_complete ?? '—'}</td></tr>); })}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-muted-foreground">{bt.verdict}</p>
    </Card>
  );
}

type MiciBt = { train: { days: number; win_rate: number; runs: number; net: number; roi_pct: number }; test: { days: number; win_rate: number; avg_odds: number; runs: number; staked: number; returned: number; net: number; roi_pct: number; max_steps: number; cashouts_at_7: number }; note?: string };
function MiciBacktest({ bt }: { bt?: MiciBt | null }) {
  if (!bt?.test) return null;
  const t = bt.test;
  return (
    <Card className="p-4">
      <h2 className="mb-1 font-semibold">Backtest pe istoric (iul. 2024 → azi, 100 lei/serie)</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Pași câștigați" value={pct(t.win_rate, 0)} sub={`${t.days} zile · cotă medie ${fo(t.avg_odds)}`} />
        <Stat label="Serii" value={t.runs} sub={`${t.cashouts_at_7} încasări la pasul 7`} />
        <Stat label="Investit / încasat" value={`${lei(t.staked)}`} sub={`încasat ${lei(t.returned)}`} />
        <Stat label="Rezultat net" value={lei(t.net)} tone={t.net >= 0 ? 'win' : 'loss'} sub={`antrenare 2021–24: ${lei(bt.train.net)}`} />
      </div>
      {bt.note && <p className="mt-2 text-[11px] text-muted-foreground">{bt.note}</p>}
    </Card>
  );
}

export function BacktestCard({ bt, title = '1.40' }: { bt?: PyramidBacktest | null; title?: string }) {
  if (!bt?.distribution?.length) return null;
  const reach = bt.reach_probability ?? {};
  const mx = Math.max(1, ...bt.distribution.map((d) => d.runs));
  return (
    <Card className="p-4">
      <h2 className="mb-1 font-semibold">Backtest {title} pe istoric</h2>
      <p className="mb-3 text-xs text-muted-foreground">{title === 'goal130'
        ? `${bt.days} zile jucate (${bt.from ?? '—'} → ${bt.to ?? '—'}). ${bt.note ?? 'Aceeași regulă ca treapta de azi: șansă comună fără marjă, cotă 1.50–1.70, 1–3 selecții. Barele sunt lungimile seriilor până la prima pierdere.'}`
        : `${bt.days} zile de joc (${bt.from} → ${bt.to}), football-data, aceleași reguli ca Robotul: cea mai mare șansă comună în banda de cotă, corectată cu cât a intrat fiecare piață până în ziua aceea.`}</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Pași câștigați" value={pct(bt.win_rate ?? 0, 1)} sub={`cotă medie ${fo(bt.avg_odds ?? 0)} · ${bt.avg_legs} sel.`} />
        <Stat label="Pași / serie (medie)" value={bt.avg_steps ?? '—'} sub={`mediană ${bt.median_steps ?? '—'}`} />
        <Stat label="Cea mai lungă serie" value={bt.max_steps ?? '—'} sub={`${bt.runs} serii`} />
        <Stat label="Ajunge la pasul 5" value={pct(reach['5'] ?? 0, 1)} sub={`pasul 10: ${pct(reach['10'] ?? 0, 1)} · 17: ${pct(reach['17'] ?? 0, 1)} · 20: ${pct(reach['20'] ?? 0, 1)}`} />
      </div>
      <div className="mt-3 space-y-1" aria-label="Distribuția seriilor">
        {bt.distribution.map((d) => (
          <div key={String(d.steps)} className="flex items-center gap-2 text-xs">
            <span className="num w-10 text-right text-muted-foreground">{d.steps} p.</span>
            <span className="h-3 rounded bg-primary/70" style={{ width: `${(d.runs / mx) * 75}%` }} />
            <span className="num text-muted-foreground">{d.runs}</span>
          </div>
        ))}
      </div>
      {bt.bank_sim && <p className="mt-2 text-[11px] text-muted-foreground">Simulare 100 lei/serie cu retragere 50% din profit: investit {lei(bt.bank_sim.restarts_cost)}, retras {lei(bt.bank_sim.withdrawn)}, net {lei(bt.bank_sim.net)}. Marja casei se adună la fiecare pas.</p>}
    </Card>
  );
}

function CornerNote() {
  return (
    <Card className="p-4">
      <h2 className="mb-1 font-semibold">De unde vine biletul</h2>
      <p className="text-xs text-muted-foreground">
        Selecțiile vin din lista recomandată (Predicții → Top), verificată zilnic pe cotele de închidere Superbet: piețele pe reprize au ieșit cel mai aproape de prețul corect. Un bilet de ~1,45 iese cam 2 din 3. Seria nu are un backtest lung. Nu e o garanție.
      </p>
    </Card>
  );
}

export default function Pyramid140View({ track = '1.40' }: { track?: Track }) {
  const api = useP140(track);
  const cp = COPY[track];
  const d = api.data;
  if (api.loading || (d?.track && d.track !== track)) return <Loading />;
  if (!d) return <Notice>{cp.title} pornește la următoarea rulare a robotului.</Notice>;
  const rules = d.rules as { max_steps?: number; stake_fraction?: number; target_odds?: number } | undefined;
  const main = d.today?.status === 'pick' ? d.today.main : null;
  const plan = track === 'sa' || track === '1.20' ? 1.45 : Number(rules?.target_odds) || 1.4;
  const picks = (d.history ?? []).filter((h) => h.status === 'pick');
  const lastPick = picks.reduce((a, h) => (h.date > a ? h.date : a), '');
  const idle = !main && lastPick && Date.parse(d.date) - Date.parse(lastPick) > 14 * 864e5;
  const chance = main?.p_ticket ?? (d.backtest as PyramidBacktest | undefined)?.win_rate ?? (track === '2.00' ? 0.52 : track === 'sa' || track === '1.20' ? 0.68 : 0.95 / plan);
  return (
    <PyrMine track={track} title={cp.title} sub={cp.eyebrow} history={d.history ?? []} today={d.date} era={ERA_START[track]} plan={plan}
      maxSteps={Math.min(31, Number(rules?.max_steps) || 20)} ticketOdds={main?.total_odds ?? null} chance={Math.min(0.97, Math.max(0.05, chance))}
      reason={idle ? `Robotul nu mai face bilete pentru piramida asta (ultimul: ${dm(lastPick)}). Pentru biletele tale folosește „Manuală”.` : d.today?.reason}
      renderTicket={(stake, odd) => main && <>{track !== '1.20' && <PriceNote ev={main.ev} />}<HeroTicket t={main} eyebrow="Biletul de azi" stake={stake} odd={odd} /></>}>
      <More title="Seriile Robotului" hint="Recordul și fiecare serie, zi cu zi">
        <p className="nv-prose mb-3">Robotul își ține separat o bancă de test{rules?.stake_fraction && rules.stake_fraction < 1 ? ' și pune la fiecare pas doar jumătate din ea' : ''}. Sumele de aici sunt ale lui, nu ale tale.</p>
        <SeriesTimeline d={d} track={track} /></More>
      <More title="Cum funcționează" hint="Regula piramidei și probele pe istoric"><div className="space-y-3">
        {track === '1.20' ? <CornerNote /> : track === 'sa' ? <p className="nv-prose">Un favorit pe zi la cotă 1,30–1,60, doar din meciurile cu SuperAvantaj Superbet: pariul câștigă și dacă echipa conduce oricând cu 2 goluri.</p> : <p className="nv-prose">{cp.text}</p>}
        {track === '1.20' ? null : track === 'mici' ? <MiciBacktest bt={d.backtest as unknown as MiciBt} /> : track === 'r100' ? <P100Backtest bt={d.backtest as unknown as P100Bt} /> : track === 'r5' || track === 'r10' ? <RiskBacktest bt={d.backtest as unknown as RiskBt} /> : <BacktestCard bt={d.backtest} title={track} />}
        {track !== '1.20' && <GridCard grid={(d as unknown as { grid?: PyramidGrid }).grid} />}
      </div></More>
    </PyrMine>
  );
}

type PyrDoc = NonNullable<ReturnType<typeof useP140>['data']>;
const DOT: Record<string, string> = { won: 'bg-[hsl(var(--win))] text-white', lost: 'bg-[hsl(var(--loss))] text-white', pending: 'bg-primary/20 text-primary ring-1 ring-primary', no_bet: 'bg-muted text-muted-foreground' };
const dm = (iso?: string | null) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('ro-RO', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');

/** Piramida 1,45 a pornit pe 11.12 (seria 17 a vechii piramide de cotă 2): e o piramidă nouă, deci seriile,
 *  recordul și pașii se numără de la zero de atunci. Istoricul de cotă 2 rămâne în DB, doar nu se mai amestecă aici. */
const ERA_START: Partial<Record<Track, string>> = { '1.20': '2026-12-11' };

/** Recordul și istoricul seriilor: fiecare serie cu zilele ei (✓ pas câștigat, × pierdut, · pauză), cea curentă sus. */
function SeriesTimeline({ d, track }: { d: PyrDoc; track: Track }) {
  const era = ERA_START[track] ?? '';
  const eraRuns = (d.runs ?? []).filter((r) => (r.start_date ?? '') >= era);
  const firstId = Math.min(...eraRuns.map((r) => r.id ?? 0));
  const no = (r: { id?: number | null }) => (era ? (r.id ?? 0) - firstId + 1 : r.id);  // numerotare de la 1 în piramida nouă
  const runs = [...eraRuns].sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  const hist = [...(d.history ?? [])].filter((h) => h.date >= era).sort((a, b) => a.date.localeCompare(b.date));
  const rec = era ? 0 : d.record?.steps ?? 0;
  const best = Math.max(0, ...runs.map((r) => r.steps ?? 0));
  const settled = hist.filter((h) => h.result === 'won' || h.result === 'lost');
  const won = settled.filter((h) => h.result === 'won').length;
  const bt = (d.backtest as PyramidBacktest | undefined)?.max_steps;
  const kind = (h: (typeof hist)[number]) => (h.status === 'no_bet' ? 'no_bet' : h.result === 'won' ? 'won' : h.result === 'lost' ? 'lost' : 'pending');
  // zilele fiecărei serii: de la start până la startul seriei următoare (pauzele de după o pierdere stau la seria pierdută)
  const daysOf = (r: (typeof runs)[number], i: number) => {
    const next = runs[i - 1]?.start_date;
    return hist.filter((h) => h.date >= (r.start_date ?? '') && (!next || h.date < next));
  };
  return (
    <section className="card space-y-3 p-4" aria-label="Seriile">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Seriile Robotului</h2>
        {MY_RECORD[track] && <span className="text-[11px] text-muted-foreground">{MY_RECORD[track]}</span>}
      </div>
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl bg-[hsl(var(--elevated))] px-2 py-2.5"><div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">🏆 Record</div><div className="big-num mt-0.5 text-[24px]">{Math.max(rec, best)}</div><div className="text-[10px] text-muted-foreground">{bt ? `backtest ${bt}` : 'pași la rând'}</div></div>
        <div className="rounded-2xl bg-[hsl(var(--elevated))] px-2 py-2.5"><div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Pași</div><div className="big-num mt-0.5 text-[24px]">{won}<span className="text-sm text-muted-foreground">/{settled.length}</span></div><div className="text-[10px] text-muted-foreground">câștigați</div></div>
        <div className="rounded-2xl bg-[hsl(var(--elevated))] px-2 py-2.5"><div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Serii</div><div className="big-num mt-0.5 text-[24px]">{runs.length}</div><div className="text-[10px] text-muted-foreground">{hist.filter((h) => h.status === 'no_bet').length} zile pauză</div></div>
      </div>
      {runs.length ? (
        <ol className="relative space-y-3 border-l border-dashed border-[hsl(var(--glass-border))] pl-4">
          {runs.map((r, i) => {
            const days = daysOf(r, i);
            const on = r.status === 'active';
            return (
              <li key={r.id} className="relative">
                <span className={cn('absolute -left-[22px] top-1 h-3 w-3 rounded-full ring-4 ring-[hsl(var(--card))]', on ? 'bg-primary' : r.status === 'lost' ? 'bg-[hsl(var(--loss))]' : 'bg-[hsl(var(--win))]')} aria-hidden />
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="text-[13px] font-extrabold">Seria {no(r)}{on && <span className="ml-1.5 rounded-full bg-primary/15 px-1.5 py-px text-[10px] font-bold uppercase text-primary">în curs</span>}</span>
                  <span className="num text-[11px] text-muted-foreground">{dm(r.start_date)}{r.end_date && r.end_date !== r.start_date ? ` → ${dm(r.end_date)}` : !r.end_date ? ' → azi' : ''}</span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {r.steps ?? 0} {(r.steps ?? 0) === 1 ? 'pas câștigat' : 'pași câștigați'}{r.status === 'lost' ? ', apoi pierdut' : ''}{r.max_bank ? ` · bancă max. ${lei(r.max_bank)}` : ''}{r.withdrawn ? ` · retras ${lei(r.withdrawn)}` : ''}
                </div>
                {days.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Zilele seriei">
                    {days.map((h) => { const k = kind(h); return (
                      <span key={h.date} title={`${h.date}${h.odds ? ` · cotă ${fo(h.odds)}` : ''}${k === 'no_bet' ? ' · pauză' : ''}`}
                        className={cn('flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[10px] font-black', DOT[k])}>
                        {k === 'won' ? '✓' : k === 'lost' ? '×' : k === 'no_bet' ? '·' : '…'}
                      </span>); })}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      ) : <p className="text-xs text-muted-foreground">Prima serie începe cu primul bilet.</p>}
      <p className="text-[10px] text-muted-foreground">✓ pas câștigat · × pierdut · · pauză (fără bilet) · … nedecontat</p>
    </section>
  );
}

/** Recordul tău manual, afișat lângă recordul live. */
const MY_RECORD: Partial<Record<Track, string>> = { '1.40': 'recordul tău manual: 17' };

export function Pyramid140Stats({ track = '1.40' }: { track?: Track }) {
  const api = useP140(track);
  const d = api.data;
  const expected = track;
  if (api.loading || (d?.track && d.track !== expected)) return <Loading />;
  if (!d) return <Notice>Încă nu există date pentru {COPY[track].title}.</Notice>;
  const start = ERA_START[track] ?? null;
  const h = (d.history ?? []).filter((x) => !start || x.date >= start);
  const runs = (d.runs ?? []).filter((x) => !start || (x.start_date ?? '') >= start);
  const won = h.filter((x) => x.result === 'won').length, lost = h.filter((x) => x.result === 'lost').length;
  const settled = h.filter((x) => x.result === 'won' || x.result === 'lost');
  const settledWithOdds = settled.filter((x) => x.odds != null);
  const flatRoi = settledWithOdds.length ? settledWithOdds.reduce((sum, x) => sum + (x.result === 'won' ? x.odds! - 1 : -1), 0) / settledWithOdds.length : null;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Stat label="Zile urmărite" value={h.length} sub={`${h.filter((x) => x.status === 'pick').length} cu bilet`} />
        <Stat label="Decontate" value={`${won} / ${lost}`} sub={`${settled.length} bilete`} />
        <Stat label="Rată câștig" value={settled.length ? pct(won / settled.length) : '—'} sub="din decontate" />
        <Stat label="ROI fix 1u" value={flatRoi == null ? '—' : `${flatRoi > 0 ? '+' : ''}${(flatRoi * 100).toFixed(1).replace('.', ',')}%`} sub={`cotă la generare · ${settledWithOdds.length} bilete`} tone={flatRoi == null ? undefined : flatRoi >= 0 ? 'win' : 'loss'} />
        <Stat label="Serii" value={runs.length} sub={`cel mai bun pas: ${Math.max(0, ...runs.map((r) => r.steps ?? 0))}`} />
        <Stat label="Total retras" value={lei(runs.reduce((s, r) => s + (r.withdrawn ?? 0), 0))} />
      </div>
      <Card className="overflow-hidden"><table className="w-full text-sm"><tbody>{h.slice(0, 60).map((r) => (
        <tr key={r.date} className="border-t"><td className="px-3 py-1.5 text-xs">{r.date}</td><td className="text-right">{r.odds ? fo(r.odds) : '—'}</td><td className="text-right">{r.p != null ? pct(r.p) : ''}</td>
          <td className="px-3 text-right"><Badge tone={r.result === 'won' ? 'win' : r.result === 'lost' ? 'loss' : 'muted'}>{r.status === 'no_bet' ? 'pauză' : r.result === 'won' ? 'câștigat' : r.result === 'lost' ? 'pierdut' : 'în curs'}</Badge></td></tr>
      ))}</tbody></table></Card>
      {track === '1.20' ? null : track === 'mici' ? <MiciBacktest bt={d.backtest as unknown as MiciBt} /> : track === 'r100' ? <P100Backtest bt={d.backtest as unknown as P100Bt} /> : track === 'r5' || track === 'r10' ? <RiskBacktest bt={d.backtest as unknown as RiskBt} /> : <BacktestCard bt={d.backtest} title={track} />}
    </div>
  );
}

type GridRow = { markets: string; real_prices: boolean; leagues: string; drift_filter: boolean; min_leg_p: number; max_legs: number; withdraw: number; label?: string;
  test: { days: number; win_rate: number | null; max_step: number; reach: Record<string, number>; roi_pct: number; flat_roi_pct: number | null; avg_odds: number | null } };
export type PyramidGrid = { matches: number; split: string; tested: number; both_positive: number; baseline?: GridRow | null; top: GridRow[]; verdict?: string };
const MK: Record<string, string> = { '1x2_fav': 'Favoriți 1X2', ou25_real: 'Peste/Sub 2.5', real_mix: '1X2 + O/U 2.5', sansa_dubla: 'Șansă dublă', 'peste_0.5_1.5': 'Peste 0.5/1.5', 'sub_3.5_4.5': 'Sub 3.5/4.5', mix_tot: 'Mix toate' };
const LG: Record<string, string> = { toate: 'toate ligile', top: 'ligi top', liga2: 'ligi 2', altele: 'ligi mici' };

export function GridCard({ grid }: { grid?: PyramidGrid | null }) {
  if (!grid?.top) return null;
  const rows = [...(grid.baseline ? [{ ...grid.baseline, label: 'Regula live' }] : []), ...grid.top];
  return (
    <Card className="overflow-hidden p-0">
      <div className="p-3"><h2 className="font-semibold">Variante testate ({grid.tested})</h2>
        <p className="text-xs text-muted-foreground">{grid.matches.toLocaleString('ro-RO')} meciuri; variantele alese pe 2021–2024, rezultatele de mai jos pe perioada de test ({grid.split} → azi). * = cote modelate, nu reale.</p></div>
      <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-xs">
        <thead className="text-muted-foreground"><tr><th className="px-3 text-left">Variantă</th><th className="text-right">Pași câșt.</th><th className="text-right">Max</th><th className="text-right">≥3 / 5 / 7 / 10 / 15</th><th className="text-right">ROI fix</th><th className="px-3 text-right">ROI piramidă</th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i} className={cn('border-t', r.label && 'bg-[hsl(var(--elevated))]')}>
            <td className="px-3 py-1.5">{r.label ? <b>{r.label}: </b> : null}{MK[r.markets] ?? r.markets}{r.real_prices ? '' : '*'} · {LG[r.leagues] ?? r.leagues} · ≥{Math.round(r.min_leg_p * 100)}% · max {r.max_legs} · {r.drift_filter ? 'fără cote în creștere' : 'orice cotă'} · retras {Math.round(r.withdraw * 100)}%</td>
            <td className="num text-right">{pct(r.test.win_rate ?? 0, 0)}</td><td className="num text-right">{r.test.max_step}</td>
            <td className="num text-right">{['3', '5', '7', '10', '15'].map((k) => pct(r.test.reach[k] ?? 0, 0)).join(' / ')}</td>
            <td className={cn('num text-right', (r.test.flat_roi_pct ?? 0) >= 0 ? 'text-win' : 'text-loss')}>{(r.test.flat_roi_pct ?? 0) > 0 ? '+' : ''}{r.test.flat_roi_pct}%</td>
            <td className={cn('num px-3 text-right', r.test.roi_pct >= 0 ? 'text-win' : 'text-loss')}>{r.test.roi_pct > 0 ? '+' : ''}{r.test.roi_pct}%</td></tr>
        ))}</tbody></table></div>
      {grid.verdict && <p className="p-3 text-xs text-muted-foreground">{grid.verdict}</p>}
    </Card>
  );
}
