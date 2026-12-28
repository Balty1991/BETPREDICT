import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { valueTxt } from '@/lib/value';

type Agg = { n: number; back: number | null; se: number | null; exp: number | null; plain: number | null; saved: number; saved_exp: number };
type Doc = { total: Agg; recent: Agg; recent_days: number; price: Agg; price_days: number; alarms: { code: string; text: string }[] };

const useWatch = () => useAsync(() => getJSON<Doc>('api/stats/superavantaj.json').catch(() => null), []).data;

/** Avertizare scurtă, doar când oferta SuperAvantaj nu mai merge ca la calcul (Acasă, Pe zile). */
export function SaAlarm() {
  const alarms = useWatch()?.alarms ?? [];
  if (!alarms.length) return null;
  return <ul className="nv-notes mb-2" role="status">{alarms.map((a) => <li key={a.code}><AlertTriangle aria-hidden /><span>{a.text}</span></li>)}</ul>;
}

/** „Mai merge SuperAvantaj?”: rezultatele, prețul și oferta, măsurate la fiecare rulare. */
export function SaWatch() {
  const d = useWatch();
  if (!d || !d.total.n || d.total.back == null) return null;
  const row = (name: string, val: string, note: string) => (
    <div className="text-[14px]">
      <div className="flex items-baseline justify-between gap-3"><b>{name}</b><b className="num">{val}</b></div>
      <p className="text-[13px] text-muted-foreground">{note}</p>
    </div>
  );
  return (
    <section className="nv-panel space-y-3" aria-label="Verificarea SuperAvantaj">
      <p className="flex items-center gap-2 text-[15px] font-semibold">
        {d.alarms.length ? <AlertTriangle aria-hidden className="h-5 w-5 text-warn" /> : <ShieldCheck aria-hidden className="h-5 w-5 text-win" />}
        {d.alarms.length ? 'Atenție la SuperAvantaj' : 'SuperAvantaj merge cum trebuie'}
      </p>
      <SaAlarm />
      {row('Din 1 leu s-au întors', valueTxt(d.total.back), `Pe ${d.total.n} de selecții din 19 noiembrie, cu eroare de ±${valueTxt(d.total.se ?? 0)}. Calculul spunea ${valueTxt(d.total.exp ?? 0)}.`)}
      {row('Salvate de cele 2 goluri', String(d.total.saved), `Pariuri pierdute la final, dar plătite. Calculul spunea ~${Math.round(d.total.saved_exp)}.`)}
      {d.price.exp != null && row('Prețul din ultimele zile', valueTxt(d.price.exp), `Cât valora 1 leu pe selecție la startul meciurilor, în ultimele ${d.price_days} zile. Sub 0,98 te avertizez.`)}
    </section>
  );
}
