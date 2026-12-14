import type { CSSProperties } from 'react';
import { Sparkles, Target, History, Scale } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { pct } from '@/lib/format';
import { Empty, Loading } from '@/components/kit';
import { TicketRow } from '@/components/TicketCard';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

interface MuseTier {
  variant: string;
  target: number;
  n: number;
  won: number;
  lost: number;
  pending: number;
  roi: number | null;
  legs_hit: number;
  legs_settled: number;
  leg_rate: number | null;
  best: number | null;
}

interface RobotTier {
  variant: string;
  target: number;
  n: number;
  won: number;
  lost: number;
  pending: number;
  expected: number;
  roi: number | null;
  best: number | null;
}

interface MuseDoc {
  schema: string;
  date: string;
  today: Ticket[];
  history: Ticket[];
  stats: { tiers: MuseTier[]; total: MuseTier };
  robot: RobotTier[];
}

const TARGET_LABEL: Record<string, string> = { m10: '~10', m50: '~50', m100: '~100', m500: '~500' };
const ROBOT_OF: Record<string, string> = { m10: 's10', m50: 's50', m100: 's100', m500: 's500' };

/** Inelul din antet, ca pe pagina Bilete: cât la sută din selecții au intrat. */
function Ring({ value, label }: { value: number | null; label: string }) {
  const r = 40, c = 2 * Math.PI * r, v = value ?? 0;
  return (
    <div className="relative h-[108px] w-[108px] shrink-0">
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
        <defs><linearGradient id="muse-ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="hsl(var(--glow-2))" /><stop offset="100%" stopColor="hsl(var(--glow-3))" /></linearGradient></defs>
        <circle cx="50" cy="50" r={r} fill="none" stroke="hsl(var(--muted))" strokeWidth="9" />
        <circle cx="50" cy="50" r={r} fill="none" stroke="url(#muse-ring)" strokeWidth="9" strokeLinecap="round" className="ring-anim"
          strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="num text-[24px] font-black leading-none">{value == null ? '–' : `${value}%`}</span>
        <span className="mt-0.5 whitespace-pre-line text-center text-[9px] font-bold uppercase leading-tight tracking-wider text-muted-foreground">{label}</span>
      </div>
    </div>
  );
}

function Dots({ tickets }: { tickets: Ticket[] }) {
  const last = tickets.filter((t) => t.status === 'won' || t.status === 'lost').slice(-10);
  if (!last.length) return null;
  return (
    <div className="relative mt-3 flex items-center justify-between gap-2 rounded-2xl bg-background/35 px-3 py-2">
      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Ultimele bilete</span>
      <div className="flex items-center gap-[3px]" aria-label="Ultimele rezultate">
        {last.map((t) => (
          <span key={String(t.id)} title={`${t.date ?? ''} · cotă ${t.total_odds ?? ''}`}
            className={cn('flex h-[18px] w-[18px] items-center justify-center rounded-full text-[9px] font-black text-white shadow-sm', t.status === 'won' ? 'bg-[hsl(var(--win))]' : 'bg-[hsl(var(--loss)/0.85)]')}>
            {t.status === 'won' ? '✓' : '×'}
          </span>
        ))}
      </div>
    </div>
  );
}

function DuelRow({ name, won, n, pending, roi, legs }: { name: string; won: number; n: number; pending: number; roi: number | null; legs?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[12px] font-bold">{name}</span>
      <span className="text-right text-[12px] text-muted-foreground">
        <b className={cn('num text-[14px] font-black text-foreground', won > 0 && 'text-win')}>{won}</b>
        <span className="num text-[11px] font-bold">/{n}</span> câștigate
        {pending > 0 && <> · <span className="num font-bold text-[hsl(var(--acc))]">{pending}</span> în joc</>}
        {roi != null && <> · ROI <b className={cn('num font-black', roi >= 0 ? 'text-win' : 'text-loss')}>{pct(roi)}</b></>}
        {legs && <> · selecții {legs}</>}
      </span>
    </div>
  );
}

/** Biletele zilnice ale lui Muse (duelul cu Robotul): analiza independentă, monitorizată separat. */
export default function MuseTicketsPage() {
  const doc = useAsync(() => getJSON<MuseDoc>('api/muse.json'), []);
  const d = doc.data;
  const total = d?.stats.total;
  const legPct = total?.leg_rate == null ? null : Math.round(total.leg_rate * 100);
  const live = total?.pending ?? 0;
  const dateLabel = new Date().toLocaleDateString('ro-RO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Bucharest' });

  return (
    <div className="space-y-5">
      <section className="tk-hero fade-up" aria-label="Bilete Muse">
        <div className="tk-hero-glow" aria-hidden />
        <div className="relative flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="eyebrow capitalize">{dateLabel}</div>
            <h1 className="font-display text-[34px] font-black leading-none tracking-tight">Bilete Muse</h1>
            <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">Duel zilnic · analiză independentă, din statistici publice — nu din predicțiile modelului.</p>
          </div>
          <span className="tk-live"><span className="tk-live-dot" />{doc.loading && !d ? '…' : live} în joc</span>
        </div>
        <div className="relative mt-4 flex items-center gap-4">
          <Ring value={legPct} label={'selecții\nintrate'} />
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
            {([
              ['Azi', d ? d.today.length : '…', '4 ținte · ~10 – ~500', ''],
              ['Câștigate', total ? total.won : '…', `din ${total?.n ?? 0} terminate`, (total?.won ?? 0) > 0 ? 'text-win' : ''],
              ['ROI Muse', pct(total?.roi), 'miză egală', total?.roi == null ? '' : total.roi >= 0 ? 'text-win' : 'text-loss'],
              ['Selecții', total ? `${total.legs_hit}/${total.legs_settled}` : '…', 'intrate din decontate', ''],
            ] as const).map(([k, v, sub, tone]) => (
              <div key={k} className="kpi">
                <div className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">{k}</div>
                <div className={cn('num text-[20px] font-black leading-tight', tone)}>{v}</div>
                <div className="truncate text-[9.5px] text-muted-foreground">{sub}</div>
              </div>
            ))}
          </div>
        </div>
        {d && <Dots tickets={[...d.history].reverse()} />}
      </section>

      {doc.loading && !d && <Loading />}
      {!doc.loading && !d && (
        <Empty title="Încă nu sunt bilete Muse publicate" icon={<Sparkles className="h-8 w-8" />}>
          Rubrica apare după prima rulare a aplicației cu biletele zilei.
        </Empty>
      )}

      {d && (
        <>
          <section className="fade-up space-y-3" aria-label="Monitorizare" style={{ '--acc': 'var(--glow-2)' } as CSSProperties}>
            <div className="sec-head">
              <div className="relative flex items-center gap-3">
                <span className="sec-icon"><Scale className="h-5 w-5" /></span>
                <div className="min-w-0 flex-1 leading-tight">
                  <h2 className="font-display flex items-center gap-2 text-[17px] font-black">Monitorizare · Muse vs Robot</h2>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">aceleași ținte, aceeași miză egală · scorul se strânge zilnic</p>
                </div>
              </div>
            </div>
            <div className="space-y-2">
              {d.stats.tiers.map((t) => {
                const r = d.robot.find((x) => x.variant === ROBOT_OF[t.variant]);
                return (
                  <div key={t.variant} className="rounded-2xl bg-background/40 p-3 shadow-[inset_0_0_0_1px_hsl(var(--glass-border))]">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Țintă {TARGET_LABEL[t.variant]}</span>
                      {t.best != null && <span className="text-[10px] text-muted-foreground">record Muse {Math.round(t.best).toLocaleString('ro-RO')}</span>}
                    </div>
                    <div className="space-y-1">
                      <DuelRow name="Muse" won={t.won} n={t.n} pending={t.pending} roi={t.roi}
                        legs={t.leg_rate == null ? undefined : pct(t.leg_rate)} />
                      {r && <DuelRow name="Robot" won={r.won} n={r.n} pending={r.pending} roi={r.roi} />}
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                      <div className="h-full rounded-full bg-[hsl(var(--acc))] transition-all duration-700" style={{ width: `${(t.leg_rate ?? 0) * 100}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="px-0.5 text-[11px] leading-snug text-muted-foreground">
              Bara arată procentul selecțiilor Muse intrate pe fiecare țintă. ROI la miză egală (1 unitate pe bilet),
              pe biletele decontate — o zi nu dovedește nimic, scorul contează cumulat.
            </p>
          </section>

          <section className="fade-up space-y-3" aria-label="Biletele de azi" style={{ '--acc': 'var(--glow-1)' } as CSSProperties}>
            <div className="sec-head">
              <div className="relative flex items-center gap-3">
                <span className="sec-icon"><Target className="h-5 w-5" /></span>
                <div className="min-w-0 flex-1 leading-tight">
                  <h2 className="font-display flex items-center gap-2 text-[17px] font-black">Azi
                    {d.today.length > 0 && <span className="whitespace-nowrap rounded-full bg-[hsl(var(--acc)/0.18)] px-2 py-px text-[11px] font-bold text-[hsl(var(--acc))]"><b className="num">{d.today.length}</b> bilete</span>}
                  </h2>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">fiecare selecție își arată motivul statistic</p>
                </div>
              </div>
            </div>
            {d.today.length === 0 && (
              <Empty title="Niciun bilet Muse azi" icon={<Sparkles className="h-8 w-8" />}>
                Biletele apar dimineața, odată cu oferta zilei.
              </Empty>
            )}
            <div className="space-y-2">
              {d.today.map((t) => (
                <TicketRow key={String(t.id)} t={t} title={`Bilet Muse · țintă ${TARGET_LABEL[t.variant ?? ''] ?? ''}`} />
              ))}
            </div>
          </section>

          {d.history.length > 0 && (
            <section className="fade-up space-y-3" aria-label="Istoric" style={{ '--acc': 'var(--glow-3)' } as CSSProperties}>
              <div className="sec-head">
                <div className="relative flex items-center gap-3">
                  <span className="sec-icon"><History className="h-5 w-5" /></span>
                  <div className="min-w-0 flex-1 leading-tight">
                    <h2 className="font-display flex items-center gap-2 text-[17px] font-black">Istoric decontat</h2>
                    <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">biletele Muse din zilele trecute, pe rezultate</p>
                  </div>
                </div>
              </div>
              <div className="space-y-2">
                {d.history.map((t) => (
                  <TicketRow key={String(t.id)} t={t} title={`Bilet Muse · țintă ${TARGET_LABEL[t.variant ?? ''] ?? ''} · ${t.date ?? ''}`} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
