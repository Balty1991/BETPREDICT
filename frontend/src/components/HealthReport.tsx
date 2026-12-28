import { getJSON, useAsync } from '@/lib/fetcher';
import { cn } from '@/lib/utils';

type Cal = { n: number; promis: number; intrat: number; raport: number | null; brier: number };
type Market = { label: string; n: number; roi: number; ci90: [number, number]; jumatatea_1: number | null; jumatatea_2: number | null; stabil: boolean; alerta: boolean };
type Roi = { label: string; n: number; won: number; expected?: number; roi?: number; ci95?: [number, number] | null; drawdown_u?: number; profit_u?: number };
type Doc = { bilete?: Roi[]; cornere_calibrare?: Cal | null; motor?: { days: number; by_engine: Record<string, number>; v1_share: number | null; fallback: boolean }; interventii?: { corectii: Record<string, number>; scoase: string[] }; generated_at: string; days: number; calibrare: { total?: Cal; ece?: number; markets?: ({ label: string } & Cal)[] }; piete: Market[]; alerte: string[] };

const LABEL: Record<string, string> = { H1U15: 'Repriza 1 sub 1.5', H2G12: 'Repriza 2: 1–2 goluri', H2G13: 'Repriza 2: 1–3 goluri', HOME: 'Gazda favorită', AWAY: 'Oaspetele favorit', OVER: 'Peste 1.5', YES: 'GG' };

const p = (x: number | null | undefined, d = 0) => (x == null ? '–' : `${x >= 0 && d === 1 ? '+' : ''}${(x * 100).toFixed(d)}%`);
const roi = (x: number | null | undefined) => (x == null ? '–' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`);

type Signal = { id: string; name: string; n: number; z?: number; verdict: 'helps' | 'no' | 'wait' };
const VERDICT = { helps: ['ajută', 'text-win'], no: ['nu aduce nimic în plus', 'text-muted-foreground'], wait: ['se strâng date', 'text-warn'] } as const;

/** Ce surse îmbunătățesc prognoza peste prețul Pinnacle; testul se reface singur în fiecare săptămână. */
export function SignalsCard() {
  const d = useAsync(() => getJSON<{ sources: Signal[]; matches?: number; days?: number; xg_matches?: number }>('api/stats/signals.json').catch(() => null), []).data;
  if (!d?.sources.length) return null;
  return (
    <section className="card space-y-2 p-3" aria-label="Ce ajută cu adevărat">
      <h2 className="text-[15px] font-semibold">Ce ajută cu adevărat</h2>
      <p className="text-[12px] text-muted-foreground">Fiecare sursă e comparată cu prețul corect Pinnacle, pe {d.matches} de meciuri. Dacă nu bate prețul, nu are întâietate pe biletele lungi. Testul se reface în fiecare săptămână.</p>
      <ul className="divide-y divide-border">
        {d.sources.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-3 py-2 text-[13px]">
            <span>{s.name}{(s.id === 'xg' || s.id === 'shots') && s.verdict === 'wait' && <span className="block text-[11px] text-muted-foreground">{d.xg_matches ? `${d.xg_matches} meciuri strânse` : 'colectarea abia a pornit'}</span>}</span>
            <b className={cn('shrink-0 text-right', VERDICT[s.verdict][1])}>{VERDICT[s.verdict][0]}</b>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Sănătatea predicțiilor: dacă șansa promisă se ține și dacă rezultatul pe piețe e stabil (interval de încredere, două jumătăți). */
export function HealthReport() {
  const q = useAsync(() => getJSON<Doc>('api/stats/health.json').catch(() => null), []);
  const d = q.data;
  if (!d) return null;
  const t = d.calibrare.total;
  // scara barelor de ROI: −25% … +15%
  const x = (v: number) => `${Math.max(0, Math.min(100, ((v + 0.25) / 0.4) * 100))}%`;
  // scara pentru bilete: −100% … +150%
  const xb = (v: number) => `${Math.max(0, Math.min(100, ((v + 1) / 2.5) * 100))}%`;
  return (
    <section className="card space-y-3 p-3" aria-label="Sănătatea predicțiilor">
      <div>
        <p className="text-[11px] text-muted-foreground">Se refac la fiecare rulare: dacă Robotul promite cât iese și cum merg piețele pe ultimele {d.days} de zile, pe cotele de închidere Superbet.</p>
      </div>
      {d.alerte.length > 0 && (
        <ul className="space-y-1 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-[12px]">
          {d.alerte.map((a) => <li key={a}>{a}</li>)}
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
      {d.cornere_calibrare && (
        <p className="text-[11px] text-muted-foreground">Cornere: promis <b className="num text-foreground">{p(d.cornere_calibrare.promis)}</b>, intrat <b className="num text-foreground">{p(d.cornere_calibrare.intrat)}</b> pe {d.cornere_calibrare.n} selecții (raport {d.cornere_calibrare.raport?.toFixed(2).replace('.', ',')}).</p>
      )}
      {d.motor && (
        <p className="text-[11px] text-muted-foreground">Model: {d.motor.fallback ? <b className="text-warn">rezerva v1 a rulat la {p(d.motor.v1_share)} din predicții</b> : <b className="text-win">v2 la toate predicțiile</b>} din ultimele {d.motor.days} zile.</p>
      )}
      {d.bilete && d.bilete.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-muted-foreground">Biletele: rezultat la miză egală, cu interval de încredere 95%</div>
          {d.bilete.map((b) => (
            <div key={b.label} className="rounded-xl bg-[hsl(var(--elevated))] px-3 py-2 text-[12px]">
              <div className="flex justify-between gap-2">
                <span className="truncate font-semibold">{b.label}</span>
                <span className="num shrink-0"><b className={(b.roi ?? 0) >= 0 ? 'text-win' : 'text-loss'}>{roi(b.roi)}</b></span>
              </div>
              {b.ci95 && (
                <div className="relative mt-1 h-2 rounded-full bg-muted" aria-hidden>
                  <span className="absolute top-0 h-2 w-px bg-foreground/40" style={{ left: xb(0) }} />
                  <span className={cn('absolute top-0 h-2 rounded-full', b.ci95[1] < 0 ? 'bg-[hsl(var(--loss)/0.6)]' : 'bg-primary/60')} style={{ left: xb(b.ci95[0]), width: `calc(${xb(b.ci95[1])} - ${xb(b.ci95[0])})` }} />
                </div>
              )}
              <div className="mt-0.5 text-[10px] text-muted-foreground">
                {b.won} câștigate din {b.n}{b.expected != null ? ` (așteptat ~${b.expected.toLocaleString('ro-RO', { maximumFractionDigits: 1 })})` : ''}
                {b.ci95 ? ` · interval ${roi(b.ci95[0])} … ${roi(b.ci95[1])}` : ' · prea puține câștiguri pentru un interval'}
                {b.drawdown_u ? ` · cea mai mare scădere ${b.drawdown_u.toLocaleString('ro-RO')} mize` : ''}
              </div>
            </div>
          ))}
          <p className="text-[10px] text-muted-foreground">Dacă intervalul trece de 0 în ambele părți, nu se poate spune încă dacă tipul ăsta de bilet câștigă sau pierde. „Așteptat” = câte ar fi trebuit să iasă după șansele afișate.</p>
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
