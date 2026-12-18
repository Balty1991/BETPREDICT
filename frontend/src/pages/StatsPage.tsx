import { useMemo } from 'react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { loadTickets, loadTicketsHistoryLite } from '@/lib/data';
import { todayRo, pct, signed } from '@/lib/format';
import { Pyramid140Stats } from '@/components/Pyramid140View';
import { Loading } from '@/components/kit';
import { BankrollPanel } from '@/components/BankrollPanel';
import { HealthReport } from '@/components/HealthReport';
import type { Ticket } from '@/lib/types';
import { STATS_SINCE } from '@/lib/rules';

const BANDS: Array<[string, string]> = [
  ['4', '4 meciuri'],
  ['6', '6 meciuri'],
  ['500', '500+'],
  ['1000', '1000+'],
  ['10000', '10000+'],
];

type AggS = { n: number; won: number; lost: number; pending: number; expected: number; roi: number | null; best: number | null };

type TierS = { variant: string; target: number; n: number; won: number; lost: number; pending: number; expected: number; roi: number | null; best: number | null };

function fmtTarget(t: number) {
  return String(Math.round(t)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function TierCard({ label, t }: { label: string; t: TierS }) {
  return (
    <article className="band-card">
      <span className="door-k">{label} · cotă {fmtTarget(t.target)}</span>
      <strong className={t.roi == null ? '' : t.roi >= 0 ? 'text-win' : 'text-loss'}>{t.roi == null ? '—' : signed(t.roi * 100, 0, '%')}</strong>
      <span>{t.n ? `${t.won} din ${t.n} câștigate · ${t.pending} în joc` : `${t.pending} în joc, nimic decontat`}</span>
      {t.best != null && <span>record {Math.round(t.best)}</span>}
    </article>
  );
}

function TestCard({ label, a, note }: { label: string; a?: AggS | null; note?: string }) {
  if (!a) return null;
  return (
    <article className="band-card">
      <span className="door-k">{label}</span>
      <strong className={a.roi == null ? '' : a.roi >= 0 ? 'text-win' : 'text-loss'}>{a.roi == null ? '—' : signed(a.roi * 100, 0, '%')}</strong>
      <span>{a.n ? `${a.won} din ${a.n} câștigate · ${a.pending} în joc` : `${a.pending} în joc, nimic decontat`}</span>
      {note && <span>{note}</span>}
    </article>
  );
}

function row(list: Ticket[]) {
  const done = list.filter((t) => t.status === 'won' || t.status === 'lost');
  const won = done.filter((t) => t.status === 'won').length;
  const profit = done.reduce((a, t) => a + (t.status === 'won' ? (t.total_odds_published ?? t.total_odds) - 1 : -1), 0);
  return { n: list.length, settled: done.length, won, lost: done.length - won, profit, roi: done.length ? profit / done.length : null };
}

/** Performanța celor trei produse (bancă, ROI, calibrare, simulator), apoi piramida live și urmărirea cornerelor. */
export default function StatsPage() {
  const superStats = useAsync(() => getJSON<{ tiers?: TierS[]; since?: string; test?: AggS; test_r43?: AggS }>('api/stats/super_tickets.json').catch(() => null), []);
  const cornerStats = useAsync(() => getJSON<{ tiers?: TierS[]; since?: string; test?: AggS }>('api/stats/corner_tickets.json').catch(() => null), []);
  const hist = useAsync(loadTicketsHistoryLite, []);
  const today = useAsync(() => loadTickets(todayRo()), []);
  const tickets = useMemo(() => {
    const map = new Map<string, Ticket>();
    for (const t of [...(today.data?.tickets ?? []), ...(hist.data ?? [])]) {
      if (t.kind !== 'acca_corners') continue;
      if ((t.date ?? '') < STATS_SINCE) continue;
      map.set(String(t.id), t);
    }
    return [...map.values()];
  }, [hist.data, today.data]);
  const loadingCorners = (hist.loading && !hist.data) || (today.loading && !today.data);
  const all = row(tickets);
  const bands = BANDS.map(([v, label]) => ({ label, ...row(tickets.filter((t) => t.variant === v)) })).filter((r) => r.n);
  return (
    <div className="space-y-6">
      <header className="desk-hero">
        <p className="dash-kicker">Performanță și bancă</p>
        <h1>Rezultate</h1>
        <p className="mt-1 text-sm text-muted-foreground">Biletul de ~10, biletele lungi și piramida de 1,45: cât au câștigat față de cât se aștepta, ROI cu SuperBonus, prețuri față de închidere și unde poate ajunge banca.</p>
      </header>

      <BankrollPanel />

      {(superStats.data?.tiers?.length || cornerStats.data?.tiers?.length) ? (
        <section className="space-y-2" aria-label="Detalii pe praguri">
          <div>
            <h2 className="text-base font-semibold">Detalii pe praguri</h2>
            <p className="text-xs text-muted-foreground">Fiecare prag în parte, aceleași cifre ca pe pagina Bilete{(superStats.data?.since || cornerStats.data?.since) ? `, de la ${((superStats.data?.since || cornerStats.data?.since) as string).slice(0, 10).split('-').reverse().join('.')}` : ''}. ROI la 1 unitate pe bilet.</p>
          </div>
          {superStats.data?.tiers?.length ? (
            <>
              <h3 className="text-sm font-semibold">Robot</h3>
              <div className="band-grid">
                {superStats.data.tiers.map((t) => <TierCard key={t.variant} label="Robot" t={t} />)}
              </div>
            </>
          ) : null}
          {cornerStats.data?.tiers?.length ? (
            <>
              <h3 className="text-sm font-semibold">Cornere</h3>
              <div className="band-grid">
                {cornerStats.data.tiers.map((t) => <TierCard key={t.variant} label="Cornere" t={t} />)}
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      <HealthReport />

      <section className="space-y-2" aria-label="Piramidă 1,45">
        <h2 className="text-base font-semibold">Piramida 1,45 · seria în curs</h2>
        <Pyramid140Stats track="1.20" />
      </section>

      <section className="space-y-2" aria-label="Cornere">
        <div>
          <h2 className="text-base font-semibold">Cornere · urmărire</h2>
          <p className="text-xs text-muted-foreground">De la {STATS_SINCE.split('-').reverse().join('.')}, ROI la 1 unitate pe bilet.</p>
        </div>
        {loadingCorners ? <Loading rows={1} /> : (
          <div className="band-grid">
            <article className="band-card band-all">
              <span className="door-k">Toate cornerele</span>
              <strong className={all.roi == null ? '' : all.roi >= 0 ? 'text-win' : 'text-loss'}>{all.roi == null ? '—' : signed(all.roi * 100, 0, '%')}</strong>
              <span>{all.settled ? `${all.won} din ${all.settled} · ${signed(all.profit, 1)} u` : `${all.n} bilete, nimic decontat`}</span>
            </article>
            {bands.map((b) => (
              <article key={b.label} className="band-card">
                <span className="door-k">{b.label}</span>
                <strong className={b.roi == null ? '' : b.roi >= 0 ? 'text-win' : 'text-loss'}>{b.roi == null ? '—' : signed(b.roi * 100, 0, '%')}</strong>
                <span>{b.settled ? `${b.won}/${b.settled} · ${pct(b.won / b.settled)}` : `${b.n} în listă`}</span>
              </article>
            ))}
          </div>
        )}
      </section>

      {(superStats.data?.test || superStats.data?.test_r43 || cornerStats.data?.test) && (
        <section className="space-y-2" aria-label="Test">
          <div>
            <h2 className="text-base font-semibold">Test · experimente urmărite separat</h2>
            <p className="text-xs text-muted-foreground">Biletele de test nu intră în cifrele de mai sus. Citirea variantei R4-3 se face după 100 de bilete decontate.</p>
          </div>
          <div className="band-grid">
            <TestCard label="Robot · Test 100+" a={superStats.data?.test} />
            <TestCard label="Robot · Test R4-3" a={superStats.data?.test_r43} />
            <TestCard label="Cornere · Test" a={cornerStats.data?.test} />
          </div>
        </section>
      )}
    </div>
  );
}

