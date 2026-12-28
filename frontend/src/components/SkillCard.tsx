import { useState } from 'react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { pct } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Head } from '@/components/nova/ui';

type Row = { name: string; matches: number; n: number; said: number; hit: number; se: number; z: number; back: number; verdict: 'peste' | 'sub' | 'cum' };
type Doc = { days: number; min_league: number; all: Row | null; markets: Row[]; leagues: Row[]; few: number };

const TONE = { peste: 'text-win', sub: 'text-loss', cum: '' } as const;

function Rows({ rows, head }: { rows: Row[]; head: string }) {
  return (
    <table className="w-full text-[14px]">
      <thead><tr className="text-[12px] text-muted-foreground"><th className="pb-1.5 text-left font-medium">{head}</th><th className="pb-1.5 text-right font-medium">Meciuri</th><th className="pb-1.5 pl-3 text-right font-medium">Spune</th><th className="pb-1.5 pl-3 text-right font-medium">Iese</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.name} className="border-t border-[hsl(var(--border)/0.6)]"><td className="py-2 pr-2 leading-snug">{r.name}{r.verdict !== 'cum' && <span className={cn('block text-[12px]', TONE[r.verdict])}>{r.verdict === 'peste' ? 'iese mai des decât spune' : 'iese mai rar decât spune'}</span>}</td>
          <td className="num text-right text-muted-foreground">{r.matches.toLocaleString('ro-RO')}</td><td className="num pl-3 text-right">{pct(r.said)}</td><td className={cn('num pl-3 text-right font-bold', TONE[r.verdict])}>{pct(r.hit)}</td></tr>
      ))}</tbody>
    </table>
  );
}

/** „Unde ne ținem de cuvânt”: șansa afișată față de cât a ieșit, pe piețe și pe ligi. */
export function SkillCard() {
  const d = useAsync(() => getJSON<Doc>('api/stats/skill.json').catch(() => null), []).data;
  const [all, setAll] = useState(false);
  if (!d?.all) return null;
  const off = d.leagues.filter((r) => r.verdict !== 'cum').length;
  const leagues = [...d.leagues].sort((a, b) => Number(b.verdict !== 'cum') - Number(a.verdict !== 'cum') || b.matches - a.matches);
  return (
    <section>
      <Head title="Unde ne ținem de cuvânt" help={<>
        <p><b>Spune</b> e șansa afișată, în medie. <b>Iese</b> e cât au intrat de fapt. Când sunt aproape egale, te poți baza pe șansă.</p>
        <p>Cifrele sunt pe ultimele {d.days} de zile, socotite cu regula de acum: șansa stă lângă prețul pieței. Intră doar ligile cu cel puțin {d.min_league} de meciuri.</p>
        <p>Colorăm o ligă doar când diferența e prea mare ca să fie noroc. O șansă corectă nu înseamnă câștig: marja casei rămâne.</p>
      </>} />
      <div className="nv-panel space-y-4">
        <p className="text-[15px] leading-snug">Când aplicația spune <b className="num">{pct(d.all.said)}</b>, ies <b className="num">{pct(d.all.hit)}</b>. {!d.leagues.length ? '' : off ? `Din ${d.leagues.length} de ligi, ${off === 1 ? 'una iese' : `${off} ies`} din rând.` : `Din ${d.leagues.length} de ligi, niciuna nu iese clar din rând: diferențele pot fi noroc.`}</p>
        <Rows rows={d.markets} head="Piața" />
        {leagues.length > 0 && <Rows rows={all ? leagues : leagues.slice(0, 8)} head="Liga" />}
        {leagues.length > 8 && <button type="button" className="btn btn-outline min-h-11 w-full" onClick={() => setAll(!all)}>{all ? 'Arată mai puține' : `Toate ligile (${leagues.length})`}</button>}
        {d.few > 0 && <p className="text-[13px] text-muted-foreground">Alte {d.few} de ligi au prea puține meciuri ca să spunem ceva.</p>}
      </div>
    </section>
  );
}
