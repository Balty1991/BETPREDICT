import { getJSON, useAsync } from '@/lib/fetcher';
import { sectionOf, type SectionId } from '@/lib/sections';
import { Empty, Skeleton } from '@/components/kit';
import { PageTop, SecMark, acc, roiTxt } from '@/components/nova/ui';
import { cn } from '@/lib/utils';

type Row = {
  id: Exclude<SectionId, 'test'> | 'sa'; n: number; won: number; pending: number; roi: number | null; even: number;
  sel: number; matches: number; ret: number | null; err: number | null;
  /** Cât valora 1 leu pus pe selecții după cotele de la startul meciului (fără noroc). */
  val?: number | null; val_err?: number | null; val_matches?: number | null;
  verdict: 'better' | 'worse' | 'same' | 'open' | 'few'; need: number; more: number; days: number | null;
};
export type ContestDoc = { min_matches: number; diff: number; all: { matches: number; ret: number; err: number; val?: number | null }; methods: Row[] };

export const useContest = () => useAsync(() => getJSON<ContestDoc>('api/stats/contest.json').catch(() => null), []);

const secId = (r: Row): SectionId => (r.id === 'sa' ? 'test' : r.id);
const nameOf = (r: Row) => (r.id === 'sa' ? 'Test SuperAvantaj' : sectionOf(r.id)?.name ?? r.id);
const lei = (x: number) => x.toFixed(2).replace('.', ',');
const num = (x: number) => x.toLocaleString('ro-RO');
const names = (rs: Row[]) => rs.map(nameOf).join(', ').replace(/, ([^,]*)$/, ' și $1');

export function contestLine(d: ContestDoc): string {
  const up = d.methods.filter((r) => r.verdict === 'better'), down = d.methods.filter((r) => r.verdict === 'worse');
  if (up.length) return `Clar mai bine decât restul: ${names(up)}`;
  if (down.length) return `Clar mai slab decât restul: ${names(down)}`;
  const same = d.methods.filter((r) => r.verdict === 'same');
  return same.length > 1 ? `${names(same)} aleg la fel de bine` : 'Încă nicio metodă nu e clar mai bună';
}

const wait = (days: number | null) => (days == null ? '' : days > 365 ? ', peste un an în ritmul de acum' : days < 14 ? `, cam ${days} zile` : days < 60 ? `, cam ${Math.round(days / 7)} săptămâni` : `, cam ${Math.round(days / 30)} luni`);

function status(r: Row): string {
  if (r.verdict === 'better') return 'Alege clar mai bine decât celelalte.';
  if (r.verdict === 'worse') return 'Alege clar mai slab decât celelalte.';
  if (r.verdict === 'same') return 'Nu se deosebește de celelalte: diferența e prea mică să conteze.';
  return `Mai trebuie ${num(r.more)} meciuri${wait(r.days)}.`;
}

const LO = 0.8, HI = 1.2;
const at = (x: number) => `${((Math.min(HI, Math.max(LO, x)) - LO) / (HI - LO)) * 100}%`;

/** Punctul = cât valorează 1 leu; banda = unde poate fi de fapt; linia = 1 leu (nici câștig, nici pierdere). */
function Range({ ret, err }: { ret: number; err: number }) {
  return (
    <div className="ct-range" role="img" aria-label={`${lei(ret)} lei la 1 leu, între ${lei(ret - err)} și ${lei(ret + err)}`}>
      <i className="ct-band" style={{ left: at(ret - err), right: `calc(100% - ${at(ret + err)})` }} />
      <i className="ct-one" style={{ left: at(1) }} />
      <i className="ct-dot" style={{ left: at(ret) }} />
    </div>
  );
}

function Method({ r, min }: { r: Row; min: number }) {
  // prețul de la start când există; altfel (SuperAvantaj, date vechi) cât s-a întors până acum
  const byStart = r.val != null && r.val_err != null;
  const v = byStart ? r.val! : r.ret, err = byStart ? r.val_err! : r.err, m = byStart ? r.val_matches ?? 0 : r.matches;
  const measured = v != null && err != null && m >= min;
  return (
    <li className="ct-row" style={acc(sectionOf(secId(r))?.tone ?? 'primary')}>
      <div className="flex items-center gap-3">
        <SecMark id={secId(r)} />
        <div className="min-w-0 flex-1">
          <b className="block text-[16px] leading-tight">{nameOf(r)}</b>
          <span className="text-[13px] text-muted-foreground">{r.matches ? `${num(r.matches)} ${r.matches === 1 ? 'meci terminat' : 'meciuri terminate'}` : 'niciun meci terminat încă'}</span>
        </div>
        <span className="text-right">
          <b className={cn('num block text-[20px] leading-tight', r.verdict === 'better' && 'text-win', r.verdict === 'worse' && 'text-loss', !measured && 'text-muted-foreground')}>{measured ? lei(v!) : '–'}</b>
          <span className="text-[12px] text-muted-foreground">lei la 1 leu</span>
        </span>
      </div>
      {measured && <Range ret={v!} err={err!} />}
      <p className="mt-3 text-[14px] leading-snug">{status(r)}</p>
      {(r.verdict === 'open' || r.verdict === 'few') && <div className="ct-prog" aria-hidden><i style={{ width: `${Math.min(100, (100 * (r.need - r.more)) / r.need)}%` }} /></div>}
      {byStart && r.ret != null && r.matches >= min && <p className="nv-cap">După rezultate s-au întors <span className="num">{lei(r.ret)}</span> lei la 1 leu, cu tot cu noroc</p>}
      <p className="nv-cap">{r.n
        ? <>Bilete: <b className="num">{r.won}</b> din <span className="num">{r.n}</span> câștigate, rezultat <span className="num">{roiTxt(r.roi)}</span></>
        : r.pending ? `${r.pending} ${r.pending === 1 ? 'bilet' : 'bilete'} în joc, niciunul terminat` : 'Niciun bilet terminat încă'}</p>
    </li>
  );
}

const HELP = (
  <>
    <p><b>Numărul mare</b>: cât valora 1 leu pus pe fiecare selecție, la cota de pe bilet, dacă o compari cu șansa corectă de la startul meciului (Pinnacle, fără marjă). 1,00 înseamnă preț corect; sub 1 plătești marja casei.</p>
    <p><b>De ce așa</b>: rezultatele au mult noroc, iar un bilet la cota 10 iese rar. Prețul de la start arată cine alege bine după zeci de meciuri, nu după mii. L-am verificat pe peste 2.000 de selecții: a prezis aproape exact cât s-a întors.</p>
    <p><b>Banda colorată</b> arată unde poate fi valoarea adevărată. Cu cât se strâng meciuri, cu atât se îngustează.</p>
    <p><b>Când spunem „clar”</b>: doar când diferența e prea mare ca să fie noroc sau o eroare de măsurare.</p>
    <p>Test SuperAvantaj se judecă doar după rezultate, fiindcă plata la 2 goluri avans nu intră în prețul de la start.</p>
    <p>La Robot și Cornere intră și selecțiile din „Variante în plus” și „Test 100+”, fiindcă sunt alese după aceleași reguli.</p>
  </>
);

/** Statistici → Concurs între metode. */
export function ContestPage() {
  const { data, loading } = useContest();
  return (
    <div className="nv-page">
      <PageTop back={{ to: '/statistici', label: 'Statistici' }} title="Concurs" sub="Care metodă alege cel mai bine" help={HELP} />
      {loading ? <Skeleton className="h-96 w-full rounded-3xl" /> : !data?.methods?.length ? <Empty title="Încă nimic de comparat">Clasamentul apare după următoarea rulare a Robotului.</Empty> : (
        <>
          <div className="nv-panel nv-panel-acc" style={acc('primary')}>
            <b className="block text-[19px] leading-snug">{contestLine(data)}.</b>
            <p className="mt-2 text-[14px] leading-relaxed text-muted-foreground">
              Toate la un loc valorează <b className="num text-foreground">{lei(data.all.val ?? data.all.ret)} lei la 1 leu</b> pe selecție, înainte de SuperBonus.
              {(data.all.val ?? data.all.ret + data.all.err) < 1 ? ' E sub 1 leu, deci joacă mize mici.' : ''}
            </p>
          </div>
          <ol className="nv-list">{data.methods.map((r) => <Method key={r.id} r={r} min={data.min_matches} />)}</ol>
          <p className="nv-cap">Linia verticală e 1 leu: nici câștig, nici pierdere. Banda arată unde poate fi valoarea adevărată.</p>
        </>
      )}
    </div>
  );
}
