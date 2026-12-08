import { getJSON, useAsync } from '@/lib/fetcher';
import { cn } from '@/lib/utils';

type Cal = { n: number; promis: number; intrat: number; raport: number | null; brier: number };
type Market = { label: string; n: number; roi: number; ci90: [number, number]; jumatatea_1: number | null; jumatatea_2: number | null; stabil: boolean; alerta: boolean };
type Doc = { interventii?: { corectii: Record<string, number>; scoase: string[] }; generated_at: string; days: number; calibrare: { total?: Cal; ece?: number; markets?: ({ label: string } & Cal)[] }; piete: Market[]; alerte: string[] };

const LABEL: Record<string, string> = { H1U15: 'Repriza 1 sub 1.5', H2G12: 'Repriza 2: 1–2 goluri', H2G13: 'Repriza 2: 1–3 goluri', HOME: 'Gazda favorită', AWAY: 'Oaspetele favorit', OVER: 'Peste 1.5', YES: 'GG' };

const p = (x: number | null | undefined, d = 0) => (x == null ? '–' : `${x >= 0 && d === 1 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const roi = (x: number | null | undefined) => (x == null ? '–' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`);

/** Sănătatea predicțiilor: dacă șansa promisă se ține și dacă rezultatul pe piețe e stabil (interval de încredere, două jumătăți). */
export function HealthReport() {
  const q = useAsync(() => getJSON<Doc>('api/stats/health.json').catch(() => null), []);
  const d = q.data;
  if (!d) return null;
  const t = d.calibrare.total;
  // scara barelor de ROI: −25% … +15%
  const x = (v: number) => `${Math.max(0, Math.min(100, ((v + 0.25) / 0.4) * 100))}%`;
  return (
    <section className="card space-y-3 p-3" aria-label="Sănătatea predicțiilor">
      <div>
        <h2 className="text-base font-semibold">🩺 Sănătatea predicțiilor</h2>
        <p className="text-[11px] text-muted-foreground">Se refac la fiecare rulare: dacă Robotul promite cât iese și cum merg piețele pe ultimele {d.days} de zile, pe cotele de închidere Superbet.</p>
      </div>
      {d.alerte.length > 0 && (
        <ul className="space-y-1 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-[12px]">
          {d.alerte.map((a) => <li key={a}>⚠️ {a}</li>)}
        </ul>
      )}
      {t && (
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl bg-[hsl(var(--elevated))] p-2"><div className="text-[10px] text-muted-foreground">promis</div><b className="num">{p(t.promis)}</b></div>
          <div className="rounded-xl bg-[hsl(var(--elevated))] p-2"><div className="text-[10px] text-muted-foreground">intrat</div><b className="num">{p(t.intrat)}</b></div>
          <div className="rounded-xl bg-[hsl(var(--elevated))] p-2"><div className="text-[10px] text-muted-foreground">abatere medie</div><b className="num">{p(d.calibrare.ece, 1).replace('+', '')}</b></div>
          <p className="col-span-3 text-left text-[11px] text-muted-foreground">Pe {t.n} selecții de pe biletele Robotului. Dacă „intrat” e aproape de „promis”, șansele afișate sunt cinstite.</p>
        </div>
      )}
      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold text-muted-foreground">Piețele: rezultat la 1 leu, cu interval de încredere 90%</div>
        {d.piete.map((m) => (
          <div key={m.label} className="text-[12px]">
            <div className="flex justify-between gap-2">
              <span className="truncate font-semibold">{m.label}</span>
              <span className="num shrink-0"><b className={m.roi >= 0 ? 'text-win' : 'text-loss'}>{roi(m.roi)}</b> <span className="text-muted-foreground">· {m.n}</span></span>
            </div>
            <div className="relative mt-1 h-2 rounded-full bg-muted" aria-hidden>
              <span className="absolute top-0 h-2 w-px bg-foreground/40" style={{ left: x(0) }} />
              <span className={cn('absolute top-0 h-2 rounded-full', m.ci90[1] < 0 ? 'bg-[hsl(var(--loss)/0.6)]' : 'bg-primary/60')} style={{ left: x(m.ci90[0]), width: `calc(${x(m.ci90[1])} - ${x(m.ci90[0])})` }} />
            </div>
            <div className="mt-0.5 text-[10px] text-muted-foreground">prima jumătate {roi(m.jumatatea_1)} · a doua {roi(m.jumatatea_2)} · {m.stabil ? 'stabil' : 'se schimbă de la o perioadă la alta'}</div>
          </div>
        ))}
      </div>
      {d.interventii && (
        <div className="rounded-xl bg-[hsl(var(--elevated))] px-3 py-2 text-[11px]">
          <b>Ce face Robotul singur cu raportul:</b>
          {Object.keys(d.interventii.corectii).length === 0 && d.interventii.scoase.length === 0
            ? <span className="text-muted-foreground"> nimic de corectat acum.</span>
            : (
              <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                {Object.entries(d.interventii.corectii).map(([k, f]) => (
                  <li key={k}>{LABEL[k] ?? k.split('|')[0]}: șansa micșorată cu {Math.round((1 - f) * 100)}% (promitea mai mult decât intra), deci apare mai rar pe bilete</li>
                ))}
                {d.interventii.scoase.map((k) => <li key={k}>{k}: scoasă de pe bilete (pierde sigur la acest preț)</li>)}
              </ul>
            )}
        </div>
      )}
      <p className="text-[10px] text-muted-foreground">Bara arată intervalul în care e probabil rezultatul real (linia subțire = 0). Dacă bara e toată sub 0, piața pierde sigur la acest preț.</p>
    </section>
  );
}
