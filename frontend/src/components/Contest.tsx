import { getJSON, useAsync } from '@/lib/fetcher';
import { sectionOf, type SectionId } from '@/lib/sections';
import { Empty, Skeleton } from '@/components/kit';
import { PageTop, SecMark, acc, roiTxt } from '@/components/nova/ui';
import { cn } from '@/lib/utils';

type Row = {
  id: Exclude<SectionId, 'test'> | 'sa'; n: number; won: number; pending: number; roi: number | null; even: number;
  sel: number; matches: number; ret: number | null; err: number | null;
  verdict: 'better' | 'worse' | 'same' | 'open' | 'few'; need: number; more: number; days: number | null;
};
export type ContestDoc = { min_matches: number; diff: number; all: { matches: number; ret: number; err: number }; methods: Row[] };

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
  return 'Încă nicio metodă nu e clar mai bună';
}

const wait = (days: number | null) => (days == null ? '' : days > 365 ? ', peste un an în ritmul de acum' : days < 14 ? `, cam ${days} zile` : days < 60 ? `, cam ${Math.round(days / 7)} săptămâni` : `, cam ${Math.round(days / 30)} luni`);

function status(r: Row): string {
  if (r.verdict === 'better') return 'Alege clar mai bine decât celelalte.';
  if (r.verdict === 'worse') return 'Alege clar mai slab decât celelalte.';
  if (r.verdict === 'same') return 'Are destule meciuri: nu se deosebește de celelalte.';
  return `Mai trebuie ${num(r.more)} meciuri${wait(r.days)}.`;
}

const LO = 0.7, HI = 1.3;
const at = (x: number) => `${((Math.min(HI, Math.max(LO, x)) - LO) / (HI - LO)) * 100}%`;

/** Punctul = cât s-a întors la 1 leu; banda = unde poate fi de fapt; linia = 1 leu (nici câștig, nici pierdere). */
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
  const measured = r.ret != null && r.err != null && r.matches >= min;
  return (
    <li className="ct-row" style={acc(sectionOf(secId(r))?.tone ?? 'primary')}>
      <div className="flex items-center gap-3">
        <SecMark id={secId(r)} />
        <div className="min-w-0 flex-1">
          <b className="block text-[16px] leading-tight">{nameOf(r)}</b>
          <span className="text-[13px] text-muted-foreground">{r.matches ? `${num(r.matches)} meciuri terminate` : 'niciun meci terminat încă'}</span>
        </div>
        <span className="text-right">
          <b className={cn('num block text-[20px] leading-tight', r.verdict === 'better' && 'text-win', r.verdict === 'worse' && 'text-loss', !measured && 'text-muted-foreground')}>{measured ? lei(r.ret!) : '–'}</b>
          <span className="text-[12px] text-muted-foreground">lei la 1 leu</span>
        </span>
      </div>
      {measured && <Range ret={r.ret!} err={r.err!} />}
      <p className="mt-3 text-[14px] leading-snug">{status(r)}</p>
      {(r.verdict === 'open' || r.verdict === 'few') && <div className="ct-prog" aria-hidden><i style={{ width: `${Math.min(100, (100 * r.matches) / r.need)}%` }} /></div>}
      <p className="nv-cap">{r.n
        ? <>Bilete: <b className="num">{r.won}</b> din <span className="num">{r.n}</span> câștigate, rezultat <span className="num">{roiTxt(r.roi)}</span></>
        : r.pending ? `${r.pending} ${r.pending === 1 ? 'bilet' : 'bilete'} în joc, niciunul terminat` : 'Niciun bilet terminat încă'}</p>
    </li>
  );
}

const HELP = (
  <>
    <p><b>Ce comparăm</b>: cât s-ar fi întors dacă puneai câte 1 leu pe fiecare selecție de pe bilete, la cota de atunci, fără SuperBonus. 1,00 înseamnă nici câștig, nici pierdere.</p>
    <p><b>De ce selecțiile, nu biletele</b>: la cota 10 iese un bilet din zece, așa că un singur noroc schimbă tot. Selecțiile sunt de zeci de ori mai multe și arată mai repede cine alege bine.</p>
    <p><b>Banda colorată</b> arată unde poate fi rezultatul adevărat. Cu cât se strâng meciuri, cu atât se îngustează.</p>
    <p><b>Când spunem „clar”</b>: doar când diferența e prea mare ca să fie noroc. „Mai trebuie” înseamnă câte meciuri lipsesc ca să se vadă o diferență de 5 bani la 1 leu, adică vreo 40% în plus pe un bilet cu 7 meciuri.</p>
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
              Toate la un loc întorc <b className="num text-foreground">{lei(data.all.ret)} lei la 1 leu</b> pe selecție, înainte de SuperBonus.
              {data.all.ret + data.all.err < 1 ? ' E sub 1 leu, deci joacă mize mici.' : ''}
            </p>
          </div>
          <ol className="nv-list">{data.methods.map((r) => <Method key={r.id} r={r} min={data.min_matches} />)}</ol>
          <p className="nv-cap">Linia verticală e 1 leu: nici câștig, nici pierdere. Banda arată unde poate fi rezultatul adevărat.</p>
        </>
      )}
    </div>
  );
}
