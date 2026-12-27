import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { History, Search, X } from 'lucide-react';
import { getJSON, useAsync } from '@/lib/fetcher';
import { isLostTicket } from '@/lib/board';
import { addDays, todayRo } from '@/lib/format';
import { TicketRow, tierLabel } from '@/components/TicketCard';
import { Empty, Skeleton } from '@/components/kit';
import type { Ticket } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Fila „Istoric” din pagina Bilete. Primește toate biletele încheiate deja filtrate
 *  de reset; filtrele (produs, rezultat, perioadă) și gruparea pe zile sunt treaba componentei. */
export interface HistoryTabProps {
  done: Ticket[];          // biletele încheiate (Robot, Cornere, Test, Ale mele), cele mai noi primele
  busy: boolean;
  focusId?: string;        // ?bilet=<id> — biletul de evidențiat și derulat
}

type Prod = 'all' | 'robot' | 'cornere' | 'test' | 'claude' | 'muse' | 'mele';
type Res = 'all' | 'won' | 'lost';

const MUSE_TARGET: Record<string, string> = { m5: 'sub 5', m10: '~10', m50: '~50', m100: '~100', m500: '~500', e10: '~10', e100: '~100', e500: '~500', e1000: '~1.000', c10: '~10', c100: '~100', c500: '~500', c1000: '~1.000' };
const PROD_LABEL: Record<Prod, string> = { all: 'Toate', robot: 'Robot', cornere: 'Cornere', test: 'Test', claude: 'Claude', muse: 'Muse', mele: 'Ale mele' };
const DAYS_STEP = 7;

const isMuse = (t: Ticket) => t.kind === 'muse';
const isClaude = (t: Ticket) => t.kind === 'claude';
const isCorner = (t: Ticket) => t.kind === 'acca_corners';
const mine = (t: Ticket) => t.created_by === 'user' || !!t.followed;
const dayOf = (t: Ticket) => t.date ?? t.created_at?.slice(0, 10) ?? '';
const finished = (t: Ticket) => t.status === 'won' || t.status === 'lost' || t.status === 'void' || isLostTicket(t);
const isWon = (t: Ticket) => t.status === 'won';
const isVoid = (t: Ticket) => t.status === 'void';
const isLost = (t: Ticket) => !isWon(t) && !isVoid(t);

const inProd = (t: Ticket, p: Prod) => {
  switch (p) {
    case 'all': return true;
    case 'robot': return t.kind === 'acca_super' && !t.test;
    case 'cornere': return isCorner(t) && !t.test;
    case 'test': return !!t.test;
    case 'muse': return isMuse(t);
    case 'claude': return isClaude(t);
    case 'mele': return mine(t) && !isMuse(t) && !isClaude(t);
  }
};
const inRes = (t: Ticket, r: Res) => r === 'all' || (r === 'won' ? isWon(t) : isLost(t));

/** Profit pe bilet la miză 1 leu: câștigat = cota − 1, pierdut = −1, anulat = 0. */
const profit = (t: Ticket) => (isWon(t) ? (t.total_odds ?? 0) - 1 : isVoid(t) ? 0 : -1);

const rowTitle = (t: Ticket) => {
  if (isMuse(t) || isClaude(t)) return `${isClaude(t) ? 'Claude' : 'Muse'} · cotă ${MUSE_TARGET[t.variant ?? ''] ?? tierLabel(t)}`;
  if (t.kind === 'acca_super') return `${t.test ? 'Test · ' : ''}Cotă ${tierLabel(t)}`;
  if (isCorner(t) && t.test) return `Test · Cornere ${tierLabel(t)}`;
  return undefined;
};

const lei1 = (n: number) => {
  const a = Math.abs(n);
  const d = a >= 100 ? 0 : 1; // „−231 lei” încape în rezumat; sub 100 păstrăm o zecimală
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${a.toLocaleString('ro-RO', { minimumFractionDigits: d, maximumFractionDigits: d })} lei`;
};
const oddsTxt = (n: number) => (n >= 100 ? String(Math.round(n)) : n.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

const dayFmt = new Intl.DateTimeFormat('ro-RO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short' });
function dayHead(day: string): string {
  if (!day) return 'Fără dată';
  const s = dayFmt.format(new Date(`${day}T12:00:00Z`));
  const nice = s.charAt(0).toUpperCase() + s.slice(1);
  const t = todayRo();
  if (day === t) return `Azi · ${nice}`;
  if (day === addDays(t, -1)) return `Ieri · ${nice}`;
  return nice;
}

const teamText = (t: Ticket) => t.legs.map((l) => `${l.home ?? ''} ${l.away ?? ''}`).join(' ').toLowerCase();

/** Fila Istoric: toate biletele încheiate, cu filtre pe produs și rezultat, grupate pe zile. */
export function HistoryTab({ done, busy, focusId }: HistoryTabProps) {
  // Biletele Muse și Claude nu vin în `done`: le aduce fila singură din fișierele lor.
  const muse = useAsync(() => getJSON<{ history?: Ticket[] }>('api/muse.json').catch(() => null), []);
  const seen = new Set(done.map((t) => String(t.id)));
  const claude = useAsync(() => getJSON<{ history?: Ticket[] }>('api/claude.json').catch(() => null), []);
  const museDone = [...(muse.data?.history ?? []), ...(claude.data?.history ?? [])].filter((t) => finished(t) && !seen.has(String(t.id)));
  const all = [...done, ...museDone].sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));

  // TicketRow se evidențiază singur când ?bilet= e în adresă; altfel îl încadrăm noi.
  const [params] = useSearchParams();
  const ringFocus = !!focusId && params.get('bilet') !== focusId;
  const focusT = focusId ? all.find((t) => String(t.id) === focusId) : undefined;
  const [prod, setProd] = useState<Prod>('all');
  const [res, setRes] = useState<Res>('all');
  const [q, setQ] = useState('');
  const [days, setDays] = useState(DAYS_STEP);

  // Un bilet cerut prin link trebuie să fie vizibil: la sosirea lui, dacă filtrele îl ascund, revin la „Toate”.
  const [seenFocus, setSeenFocus] = useState<string | undefined>(undefined);
  if (focusT && seenFocus !== focusId) {
    setSeenFocus(focusId);
    if (!inProd(focusT, prod) || !inRes(focusT, res) || q) { setProd('all'); setRes('all'); setQ(''); }
  }

  const prodCounts = {} as Record<Prod, number>;
  (Object.keys(PROD_LABEL) as Prod[]).forEach((p) => { prodCounts[p] = all.filter((t) => inProd(t, p)).length; });
  const prods = (Object.keys(PROD_LABEL) as Prod[]).filter((p) => p === 'all' || prodCounts[p] > 0 || p === prod);

  const needle = q.trim().toLowerCase();
  const byProd = all.filter((t) => inProd(t, prod) && (!needle || teamText(t).includes(needle)));
  const shown = byProd.filter((t) => inRes(t, res));

  // Rezumatul selecției curente
  const won = shown.filter(isWon).length;
  const settled = shown.filter((t) => !isVoid(t)).length;
  const pnl = shown.reduce((s, t) => s + profit(t), 0);
  const best = shown.filter(isWon).reduce<Ticket | null>((b, t) => (!b || (t.total_odds ?? 0) > (b.total_odds ?? 0) ? t : b), null);

  // Grupare pe zile, cele mai noi primele
  const byDay = new Map<string, Ticket[]>();
  for (const t of shown) { const d = dayOf(t); const arr = byDay.get(d); if (arr) arr.push(t); else byDay.set(d, [t]); }
  const groups = [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  const focusDayIdx = focusT ? groups.findIndex(([d]) => d === dayOf(focusT)) : -1;
  const dayLimit = Math.max(days, focusDayIdx + 1);
  const visible = groups.slice(0, dayLimit);
  const hiddenDays = groups.length - visible.length;

  useEffect(() => {
    if (!focusId || busy) return;
    const id = window.setTimeout(() => document.getElementById(`bilet-${focusId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    return () => window.clearTimeout(id);
  }, [focusId, busy, dayLimit, prod, res]);

  const resetLimit = () => setDays(DAYS_STEP);
  const resCount = (r: Res) => byProd.filter((t) => inRes(t, r)).length;

  if (busy && !all.length) return (
    <div className="space-y-2" aria-busy>
      <Skeleton className="h-10 w-full rounded-full" />
      <Skeleton className="h-16 w-full rounded-2xl" />
      <Skeleton className="h-24 w-full rounded-2xl" />
    </div>
  );

  if (!all.length) return (
    <div className="card">
      <Empty title="Încă niciun bilet încheiat" icon={<History className="h-8 w-8" />}>
        Aici apar biletele după ce se termină ultimul meci: câștigate, pierdute sau anulate. Revino mâine.
      </Empty>
    </div>
  );

  return (
    <section className="space-y-3" aria-label="Istoric bilete">
      <div className="space-y-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Produs">
          {prods.map((p) => (
            <Chip key={p} on={prod === p} n={prodCounts[p]} onClick={() => { setProd(p); resetLimit(); }}>{PROD_LABEL[p]}</Chip>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <div className="flex shrink-0 gap-1.5" role="group" aria-label="Rezultat">
            <Chip on={res === 'all'} n={resCount('all')} onClick={() => { setRes('all'); resetLimit(); }}>Orice rezultat</Chip>
            <Chip on={res === 'won'} tone="win" n={resCount('won')} onClick={() => { setRes('won'); resetLimit(); }}>Câștigate</Chip>
            <Chip on={res === 'lost'} tone="loss" n={resCount('lost')} onClick={() => { setRes('lost'); resetLimit(); }}>Pierdute</Chip>
          </div>
        </div>
        <label className="flex h-9 items-center gap-2 rounded-full border bg-[hsl(var(--card))] px-3 text-[13px]">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <input value={q} onChange={(e) => { setQ(e.target.value); resetLimit(); }} placeholder="Caută o echipă…" aria-label="Caută după echipă"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground" />
          {q && <button type="button" onClick={() => setQ('')} aria-label="Șterge căutarea" className="press -mr-1 rounded-full p-1 text-muted-foreground"><X className="h-3.5 w-3.5" /></button>}
        </label>
      </div>

      {shown.length > 0 && (
        <div className="card grid grid-cols-4 divide-x divide-[hsl(var(--border))] px-1 py-2.5 text-center" aria-label="Rezumatul selecției">
          <Kpi label="bilete" value={String(shown.length)} />
          <Kpi label={`${won} câștigate`} value={settled ? `${Math.round((won / settled) * 100)}%` : '—'} tone={won ? 'win' : undefined} help={`${won} câștigate din ${settled} terminate (fără cele anulate).`} />
          <Kpi label="la 1 leu/bilet" value={lei1(pnl)} tone={pnl > 0 ? 'win' : pnl < 0 ? 'loss' : undefined} help="Cât ai fi câștigat sau pierdut în total dacă puneai câte 1 leu pe fiecare bilet de aici." />
          <Kpi label="cel mai mare" value={best ? `×${oddsTxt(best.total_odds)}` : '—'} tone={best ? 'win' : undefined} help={best ? `Cel mai mare câștig: cota ${oddsTxt(best.total_odds)}, din ${dayHead(dayOf(best))}.` : 'Niciun bilet câștigat în selecția asta.'} />
        </div>
      )}

      {!shown.length ? (
        <div className="card">
          <Empty title="Niciun bilet pentru filtrele alese" icon={<Search className="h-8 w-8" />}>
            {needle ? <>Nu găsesc „{q.trim()}” în biletele încheiate. </> : null}
            <button type="button" className="font-semibold text-primary underline-offset-2 hover:underline" onClick={() => { setProd('all'); setRes('all'); setQ(''); resetLimit(); }}>Arată toate biletele</button>
          </Empty>
        </div>
      ) : (
        <div className="space-y-4 [&_[id^=bilet-]]:scroll-mt-[8.5rem]">
          {visible.map(([day, list]) => {
            const w = list.filter(isWon).length;
            const n = list.filter((t) => !isVoid(t)).length;
            const p = list.reduce((s, t) => s + profit(t), 0);
            return (
              <div key={day || 'x'} role="group" aria-label={dayHead(day)}>
                <div className="sticky z-10 -mx-4 mb-2 flex items-baseline justify-between gap-2 bg-background/92 px-4 py-1.5 backdrop-blur"
                  style={{ top: 'var(--tk-tabs-h, 4.5rem)' }}>
                  <h3 className="truncate text-[13px] font-extrabold">{dayHead(day)}</h3>
                  <span className="num shrink-0 text-[11px] text-muted-foreground">
                    {w} din {n} câștigate · <b className={cn(p > 0 ? 'text-win' : p < 0 ? 'text-loss' : '')}>{lei1(p)}</b>
                  </span>
                </div>
                <div className="space-y-2">
                  {list.map((t) => (
                    <div key={String(t.id)} className={cn('rounded-2xl', ringFocus && String(t.id) === focusId && 'bilet-focus')}>
                      <TicketRow t={t} title={rowTitle(t)} />
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {hiddenDays > 0 && (
            <button type="button" className="btn btn-outline w-full" onClick={() => setDays(dayLimit + DAYS_STEP)}>
              Arată mai multe zile <span className="num opacity-70">({hiddenDays} rămase)</span>
            </button>
          )}
          {hiddenDays === 0 && groups.length > DAYS_STEP && (
            <p className="py-1 text-center text-[11px] text-muted-foreground">Ai ajuns la începutul istoricului.</p>
          )}
        </div>
      )}
    </section>
  );
}

function Chip({ on, n, tone, onClick, children }: { on: boolean; n: number; tone?: 'win' | 'loss'; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cn('press flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-xs font-semibold',
        on ? (tone === 'win' ? 'border-emerald-500 bg-emerald-500/15 text-win' : tone === 'loss' ? 'border-red-500 bg-red-500/15 text-loss' : 'pill-on')
          : 'text-muted-foreground')}>
      {children}<span className="num opacity-75">{n}</span>
    </button>
  );
}

function Kpi({ label, value, tone, help }: { label: string; value: string; tone?: 'win' | 'loss'; help?: string }) {
  return (
    <div className="min-w-0 px-1.5" title={help}>
      <div className={cn('num truncate text-[15px] font-black leading-tight', tone === 'win' && 'text-win', tone === 'loss' && 'text-loss')}>{value}</div>
      <div className="mt-0.5 truncate text-[10px] text-muted-foreground">{label}</div>
    </div>
  );
}
