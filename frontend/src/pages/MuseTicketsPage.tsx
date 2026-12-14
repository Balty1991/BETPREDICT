import { getJSON, useAsync } from '@/lib/fetcher';
import { pct, signed } from '@/lib/format';
import { Empty, Loading } from '@/components/kit';
import { TicketRow } from '@/components/TicketCard';
import type { Ticket } from '@/lib/types';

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
  roi: number | null;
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

function StatLine({ label, tier }: { label: string; tier?: MuseTier | RobotTier }) {
  if (!tier) return null;
  const legRate = 'leg_rate' in tier ? tier.leg_rate : undefined;
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <span className="text-sm font-medium">{label}</span>
      <span className="text-sm text-muted-foreground">
        {tier.won}/{tier.n} câștigate
        {tier.pending > 0 && <> · {tier.pending} în joc</>}
        {tier.roi != null && <> · ROI <span className={tier.roi >= 0 ? 'text-emerald-500' : 'text-red-400'}>{signed(pct(tier.roi))}</span></>}
        {legRate != null && <> · selecții {pct(legRate)} intrate</>}
      </span>
    </div>
  );
}

/** Biletele zilnice ale lui Muse (duelul cu Robotul): analiza independentă, monitorizată separat. */
export default function MuseTicketsPage() {
  const doc = useAsync(() => getJSON<MuseDoc>('api/muse.json'), []);
  const d = doc.data;

  return (
    <div className="space-y-6">
      <header className="desk-hero">
        <p className="dash-kicker">Duel zilnic · analiză independentă</p>
        <h1>Bilete Muse</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Biletele mele zilnice, la aceleași ținte ca Robotul (~10, ~50, ~100, ~500), construite din statistici publice —
          formă, meciuri acasă/deplasare, medii de goluri, confruntări directe — nu din predicțiile modelului.
          Fiecare bilet își arată motivul pe fiecare selecție. Se decontează automat, iar monitorizarea de mai jos
          ține scorul duelului, zi după zi.
        </p>
      </header>

      {doc.loading && !d && <Loading />}
      {!doc.loading && !d && <Empty title="Încă nu sunt bilete Muse publicate" hint="Rubrica apare după prima rulare a aplicației cu biletele zilei." />}

      {d && (
        <>
          <section className="space-y-2" aria-label="Monitorizare">
            <h2 className="text-base font-semibold">Monitorizare · Muse vs Robot</h2>
            <div className="divide-y divide-border rounded-xl border border-border px-3 py-1">
              {d.stats.tiers.map((t) => (
                <div key={t.variant}>
                  <StatLine label={`Muse · țintă ${TARGET_LABEL[t.variant]}`} tier={t} />
                  <StatLine label={`Robot · țintă ${TARGET_LABEL[t.variant]}`} tier={d.robot.find((r) => r.variant === ROBOT_OF[t.variant])} />
                </div>
              ))}
              <StatLine label="Muse · total" tier={d.stats.total} />
            </div>
            <p className="text-xs text-muted-foreground">
              ROI la miză egală (1 unitate pe bilet), pe biletele decontate. O zi nu dovedește nimic — scorul contează cumulat.
            </p>
          </section>

          <section className="space-y-2" aria-label="Biletele de azi">
            <h2 className="text-base font-semibold">Azi</h2>
            {d.today.length === 0 && <Empty title="Niciun bilet Muse azi" hint="Biletele apar dimineața, odată cu oferta zilei." />}
            <div className="space-y-2">
              {d.today.map((t) => (
                <TicketRow key={String(t.id)} t={t} title={`Bilet Muse · țintă ${TARGET_LABEL[t.variant ?? ''] ?? ''}`} />
              ))}
            </div>
          </section>

          {d.history.length > 0 && (
            <section className="space-y-2" aria-label="Istoric">
              <h2 className="text-base font-semibold">Istoric decontat</h2>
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
