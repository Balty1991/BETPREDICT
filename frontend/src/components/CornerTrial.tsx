import { Figures } from '@/components/nova/ui';
import { getJSON, useAsync } from '@/lib/fetcher';
import { dayLabel } from '@/lib/format';

interface Agg { n: number; won: number; odds: number | null; back: number | null; se: number | null }
interface Doc { schema: string; since: string | null; min: number; full: number; waiting: number; model: Agg; plain: Agg }

export const useCornerTrial = () => useAsync(() => getJSON<Doc>('api/stats/corner_trial.json').then((d) => (d?.schema === 'betpredict.corner_trial.v1' ? d : null)).catch(() => null), []).data;

const de = (n: number) => `${n.toLocaleString('ro-RO')}${n % 100 >= 20 || (n > 0 && n % 100 === 0) ? ' de' : ''}`;
const in100 = (a: Agg) => (a.n ? Math.round((100 * a.won) / a.n) : 0);
const lei = (a: Agg) => Math.round(100 * (a.back ?? 0));

export const cornerTrialLine = (d: Doc) => (d.model.n < d.min ? `${d.model.n} din ${de(d.full)} meciuri strânse` : `Ies ${in100(d.model)} din 100, după ${de(d.model.n)} meciuri`);

/** Modelul de cornere pe probă: cât iese, față de alegerea doar după cotă pe aceleași meciuri. */
export function CornerTrialPage() {
  const d = useCornerTrial();
  if (!d) return <p className="nv-none">Proba pornește la următoarea actualizare.</p>;
  const ready = d.model.n >= d.min, gap = (d.model.back ?? 0) - (d.plain.back ?? 0);
  return (
    <div className="space-y-5">
      {ready && <Figures items={[
        { k: 'Modelul', v: `${in100(d.model)} din 100`, sub: `la 100 de lei se întorc ${lei(d.model)}` },
        { k: 'Doar după cotă', v: `${in100(d.plain)} din 100`, sub: `la 100 de lei se întorc ${lei(d.plain)}` },
      ]} />}
      <div className="nv-panel nv-prose">
        {ready
          ? <p>{d.model.n < d.full ? `S-au strâns ${d.model.n.toLocaleString('ro-RO')} din ${de(d.full)} meciuri. Până la capăt, diferența poate fi doar noroc.`
            : gap > 0.02 ? 'Modelul a mers mai bine decât alegerea după cotă. Merită să vorbim despre bilete.' : 'Modelul n-a adus destul în plus față de alegerea după cotă, deci nu intră pe bilete.'}</p>
          : <p>{d.model.n ? `S-au terminat ${de(d.model.n)} meciuri.` : 'Încă nu s-a terminat niciun meci.'} Primele cifre apar de la {d.min}, iar concluzia pe la {de(d.full)}, în 3–4 săptămâni.</p>}
        <p>Modelul estimează câte cornere se dau la fiecare meci, din istoricul echipelor. Unde cota Superbet pare bună, notează o selecție „Total cornere” la cota 1,30–1,50. <b>Nu intră pe niciun bilet.</b></p>
        <p>Pe meciurile din noiembrie și decembrie au ieșit 71 din 100, cam cât alegând doar după cotă. De aceea îl verificăm întâi.</p>
        {d.since && <p className="text-muted-foreground">Din {dayLabel(d.since).toLowerCase()}. Mai așteaptă rezultatul {de(d.waiting)} meciuri.</p>}
      </div>
    </div>
  );
}
