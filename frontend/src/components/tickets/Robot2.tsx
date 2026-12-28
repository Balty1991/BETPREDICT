import { FlaskConical } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { valueTxt } from '@/lib/value';
import type { Ticket } from '@/lib/types';
import { More } from '@/components/nova/ui';
import { Group, Rows } from './parts';
import { byOdds, byNewest, finished, rowTitle } from './shared';

type Side = { n: number; won: number; val: number | null; val_n: number };
type Row = { target: number; robot: Side; r2: Side; verdict: 'few' | 'same' | 'better' | 'worse' };
type Doc = { since: string; min_tickets: number; rows: Row[] };

const verdict = (r: Row, min: number) => r.verdict === 'better' ? <b className="text-win">Robot 2 e mai bun</b> : r.verdict === 'worse' ? <b className="text-warn">Robotul e mai bun</b>
  : r.verdict === 'same' ? 'Nicio diferență clară' : `Se decide după ${min} bilete de fiecare (sunt ${Math.min(r.robot.val_n, r.r2.val_n)})`;

/** „Robot 2”, în probă lângă Robot: aceleași predicții, combinate după cât valorează biletul. */
export function Robot2({ live, done, busy }: { live: Ticket[]; done: Ticket[]; busy: boolean }) {
  const doc = useAsync(() => getJSON<Doc>('api/stats/robot2.json').catch(() => null), []).data;
  const rows = (doc?.rows ?? []).filter((r) => r.robot.n + r.r2.n > 0);
  const old = [...done].sort(byNewest).slice(0, 12);
  return (
    <Group icon={<FlaskConical className="h-5 w-5" />} tone="sec-test" title="Robot 2 · în probă" count={busy ? undefined : live.length}
      sub={<>Aceleași predicții ca Robotul, dar puse în combinația care valorează cel mai mult: doar cote de la 1,42, ca toate să prindă SuperBonus, cât mai puține selecții și cel mult jumătate din SuperAvantaj. Face două bilete de ~10 pe zi și ține câte unul de ~50 și ~100. Nu schimbă nimic la Robot și nu intră în cifrele lui.</>}>
      <Rows list={[...live].sort(byOdds)} busy={busy} title={rowTitle} empty="Niciun bilet în joc. Apar la următoarea rulare, când sunt destule meciuri la un preț bun." />
      {doc && <div className="nv-panel !mt-3 space-y-3">
        <p className="text-[15px] font-semibold">Cât valora 1 leu la startul meciurilor</p>
        {!rows.length && <p className="text-[13px] text-muted-foreground">Comparația cu Robotul apare după primele bilete terminate.</p>}
        {rows.map((r) => (
          <div key={r.target} className="text-[14px]">
            <div className="flex items-baseline justify-between gap-3"><b>Cotă ~{r.target}</b>
              <span className="num">Robot <b>{r.robot.val == null ? '–' : valueTxt(r.robot.val)}</b> · Robot 2 <b>{r.r2.val == null ? '–' : valueTxt(r.r2.val)}</b></span></div>
            <p className="text-[13px] text-muted-foreground">{verdict(r, doc.min_tickets)}. Câștigate: <span className="num">{r.robot.won}/{r.robot.n}</span> și <span className="num">{r.r2.won}/{r.r2.n}</span>.</p>
          </div>
        ))}
      </div>}
      {old.length > 0 && <More title="Robot 2, terminate" hint={`${done.filter((t) => t.status === 'won').length} câștigate din ${done.length}`}><Rows list={old} busy={false} title={rowTitle} empty="" /></More>}
    </Group>
  );
}

export const isR2 = (t: Ticket) => t.kind === 'acca_r2';
export const r2Live = (t: Ticket) => isR2(t) && !finished(t);
