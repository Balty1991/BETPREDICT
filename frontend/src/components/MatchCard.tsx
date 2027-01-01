import { gapOf } from '@/components/MatchNews';
import { useCallback, useRef, useState, type RefObject } from 'react';
import { useSwipeX } from '@/lib/gestures';
import { SbPickButton, SuperbetLink } from './SuperbetLink';
import { useCardMode } from '@/lib/cardMode';
import { toast } from 'sonner';
import { Link } from 'react-router';
import { Plus, Check, ChevronRight } from 'lucide-react';
import type { MarketPick, Match, Prediction } from '@/lib/types';
import { odds as fo, pct, roTime, roDay, dayLabel } from '@/lib/format';
import { isFinished, isLive, isStarted, marketKey, marketTitle, marketOrder, pickHint } from '@/lib/markets';
import { ConfidenceChip, ProbBar, ResultBadge, TeamLogo, Sheet, SafetyMeter, ProbRing } from './kit';
import { useStore, actions, getState } from '@/lib/store';
import { cn } from '@/lib/utils';
import { isRecommended } from '@/lib/rules';
import { compareOffers, isMeasuredPick, MEASURED_HIT, MEASURED_N } from '@/lib/offer';
import { valueInfo } from '@/lib/ui';
import type { TicketLeg } from '@/lib/types';

export function oneXTwo(m: Match) {
  const g = (s: string) => m.predictions.find((p) => p.market === '1x2' && p.selection === s)?.p;
  const h = g('HOME'), d = g('DRAW'), a = g('AWAY');
  if (h == null || d == null || a == null) return null;
  return [{ label: '1', p: h, tone: 'home' as const }, { label: 'X', p: d, tone: 'draw' as const }, { label: '2', p: a, tone: 'away' as const }];
}

export function toLeg(m: Match, p: Prediction): TicketLeg {
  return {
    prediction_id: p.id, match_id: m.id, sb_pick: p.sb_pick ?? null, sb_event_id: m.superbet_event_id ?? (m.superbet_url ? /-(\d+)$/.exec(m.superbet_url)?.[1] ?? null : null), kickoff_utc: m.kickoff_utc, league: m.league.name, home: m.home.name, away: m.away.name,
    market: p.market, line: p.line, selection: p.selection, label: p.label, odds: p.odds ?? 0, p: p.p, p_market: p.p_market ?? null, grade: p.grade ?? null, result: null,
    reasons: p.reasons, bb_picks: p.bb_picks ?? null, bb_steps: p.bb_steps ?? null,
  };
}

/** Buton de cotă (ca la casele de pariuri): atinge pentru a adăuga/scoate selecția de pe bilet. */
export function OddsButton({ m, p, className }: { m: Match; p: Prediction; className?: string }) {
  const inSlip = useStore((s) => s.slip.some((l) => l.match_id === m.id && l.market === p.market && l.line === p.line && l.selection === p.selection));
  const disabled = p.odds == null || isStarted(m);
  return (
    <button type="button" disabled={disabled} aria-pressed={inSlip}
      aria-label={p.odds == null ? `— fără cotă: ${p.label}` : `${fo(p.odds)} ${inSlip ? 'pe bilet' : 'bilet'} — ${inSlip ? 'scoate' : 'adaugă'} ${p.label}`}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); actions.toggleSlip(toLeg(m, p)); }}
      className={cn('odds-btn', inSlip && 'odds-btn-on', className)}>
      <span className="text-[18px] font-black tabular-nums">{p.odds == null ? '—' : fo(p.odds)}</span>
      <span className={cn('mt-0.5 flex items-center gap-0.5 text-[10px] font-medium', inSlip ? 'text-primary-foreground/90' : 'text-muted-foreground')}>
        {p.odds == null ? 'fără cotă' : isStarted(m) ? 'închis' : inSlip ? <><Check className="h-3 w-3" />pe bilet</> : <><Plus className="h-3 w-3" />bilet</>}
      </span>
    </button>
  );
}
/** Compatibilitate: vechiul buton „+”. */
export const AddButton = OddsButton;

function timeOrStatus(m: Match) {
  if (isFinished(m.status)) return 'Final';
  if (isLive(m.status)) return 'Început';
  if (m.status && m.status !== 'notstarted') return 'Amânat';
  return isStarted(m) ? 'Început' : `${dayLabel(roDay(m.kickoff_utc))} · ${roTime(m.kickoff_utc)}`;
}

function statusClass(m: Match) {
  if (isFinished(m.status)) return 'bg-muted text-muted-foreground';
  if (isLive(m.status) || isStarted(m)) return 'bg-warn/15 text-warn';
  return 'bg-primary/15 text-primary';
}

/** Etichetă doar când regula existentă o justifică. „Selecție” e fallback neutru, nu o recomandare. */
export function PickMark({ p, fallback }: { p: Prediction; fallback?: string }) {
  const rec = isRecommended(p);
  const text = p.is_best ? 'Cea mai bună' : rec ? 'Recomandat' : p.is_pick ? 'Pont' : fallback;
  if (!text) return null;
  return <span className={cn('text-[10px] font-bold uppercase tracking-[0.14em]', p.is_best || rec || p.is_pick ? 'text-primary' : 'text-muted-foreground')}>{text}</span>;
}

function MatchKick({ m }: { m: Match }) {
  const live = isLive(m.status);
  return (
    <span className={cn('m-status shrink-0 rounded-lg px-2 py-1 text-[12px] font-bold tabular-nums', statusClass(m))}>
      {live && <span aria-hidden className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-current align-middle" />}
      {timeOrStatus(m)}
    </span>
  );
}

/** Swipe dreapta = adaugă pe bilet, swipe stânga = scoate (doar touch, doar meciuri neîncepute cu cotă). */
function useSwipeToSlip(ref: RefObject<HTMLElement | null>, m: Match, p: Prediction) {
  useSwipeX(ref, (dir) => {
    if (p.odds == null || isStarted(m)) return;
    const has = getState().slip.some((l) => l.match_id === m.id && l.market === p.market && l.line === p.line && l.selection === p.selection);
    if ((dir === 1) === !!has) return;
    actions.toggleSlip(toLeg(m, p));
    toast(dir === 1 ? `Adăugat pe bilet: ${p.label}` : `Scos de pe bilet: ${p.label}`, { duration: 1400 });
  });
}

/** Formă: ultimele rezultate ca „sparkline” de puncte (V/E/Î). */
export function FormSpark({ seq, label }: { seq?: string | null; label: string }) {
  const s = (seq ?? '').toUpperCase().replace(/[^WDL]/g, '').slice(-6);
  if (!s) return null;
  const y = { W: 2, D: 8, L: 14 } as Record<string, number>;
  const pts = [...s].map((c, i) => `${4 + i * 10},${y[c]}`).join(' ');
  return (
    <span className="inline-flex items-center gap-1" aria-label={`Formă ${label}: ${[...s].map((c) => ({ W: 'V', D: 'E', L: 'Î' })[c]).join('')}`}>
      <svg width={8 + (s.length - 1) * 10} height="16" aria-hidden className="overflow-visible">
        <polyline points={pts} fill="none" stroke="hsl(var(--muted-foreground) / .5)" strokeWidth="1.2" />
        {[...s].map((c, i) => <circle key={i} cx={4 + i * 10} cy={y[c]} r="2.6" fill={c === 'W' ? 'hsl(var(--win))' : c === 'L' ? 'hsl(var(--loss))' : 'hsl(var(--warn))'} />)}
      </svg>
    </span>
  );
}

/** Rând compact: selecția + șansa + cota. Fără jargon; detaliile sunt în pagina meciului. */
export function PredLine({ m, p, showMatch, cmp, hideLeague, plain }: { m: Match; p: Prediction; showMatch?: boolean; cmp?: boolean; hideLeague?: boolean; plain?: boolean }) {
  const v = valueInfo(p.ev);
  const measured = isMeasuredPick(p);
  const row = useRef<HTMLDivElement>(null);
  useSwipeToSlip(row, m, p);
  const ft = isFinished(m.status) ? m.score?.ft : null;
  return (
    <div ref={row} className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        {showMatch && (
          <Link to={`/meci/${m.id}?zi=${roDay(m.kickoff_utc)}`} className="mb-1 block min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              {!hideLeague && <TeamLogo src={m.league.logo} name={m.league.name} size={14} />}
              {!hideLeague && <span className="min-w-0 flex-1 break-words">{m.league.name}</span>}
              {hideLeague && <span className="min-w-0 flex-1" />}
              <MatchKick m={m} />
            </div>
            <div className="mt-1 flex min-w-0 items-start gap-1.5 text-[13px] font-semibold leading-snug text-foreground">
              <span className="min-w-0 flex-1 break-words">{m.home.name}</span>
              <span className={cn('shrink-0 tabular-nums', ft ? 'font-black' : 'text-muted-foreground')}>{ft ? `${ft[0]}–${ft[1]}` : '–'}</span>
              <span className="min-w-0 flex-1 break-words text-right">{m.away.name}</span>
            </div>
          </Link>
        )}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-words text-[15px] font-bold">{p.label}</span>
          <PickMark p={p} fallback={measured ? 'Măsurat' : undefined} />
          <ConfidenceChip grade={p.grade} compact />
          {p.result && <ResultBadge r={p.result} />}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <ProbBar p={p.p} className="h-1 max-w-[120px]" />
          <span className="text-xs tabular-nums text-muted-foreground">{measured ? <>Model <b className="text-foreground">{pct(p.p)}</b> · arhiva veche ~{Math.round(MEASURED_HIT * 100)}% pe selecție</> : <>Șansă <b className="text-foreground">{pct(p.p)}</b></>}</span>
          {v && p.odds != null && !plain && !measured && (p.ev ?? 0) > 0 && <span className={cn('text-xs tabular-nums', v.tone === 'win' ? 'text-win' : 'text-muted-foreground')}>EV {v.text}</span>}
        </div>
        {((cmp && p.odds != null) || (!isStarted(m) && !p.result)) && (
          <details className="mt-0.5 text-[11px] text-muted-foreground">
            <summary className="inline-flex min-h-8 cursor-pointer list-none items-center font-semibold">Cote ▾</summary>
            <SafetyMeter p={p} />
            {cmp && p.odds != null && <OddsCompare p={p} className="mt-1" />}
            {!isStarted(m) && !p.result && <SbPickButton eventId={m.superbet_event_id} picks={p.sb_pick ? [p.sb_pick] : null} webUrl={m.superbet_url} />}
          </details>
        )}
      </div>
      <OddsButton m={m} p={p} />
    </div>
  );
}

/** Toate piețele meciului, grupate, într-un panou separat (nu mai lungesc cardul). */
export function MarketsSheet({ m, open, onClose }: { m: Match; open: boolean; onClose: () => void }) {
  const grouped = new Map<string, Prediction[]>();
  for (const p of m.predictions) { const k = marketKey(p.market, p.line); grouped.set(k, [...(grouped.get(k) ?? []), p]); }
  return (
    <Sheet open={open} onClose={onClose} title={`${m.home.name} – ${m.away.name}`} subtitle={`${m.league.name} · ${timeOrStatus(m)} · ${m.predictions.length} selecții analizate`}>
      <div className="space-y-3">
        {[...grouped.entries()].sort((a, b) => marketOrder(a[0]) - marketOrder(b[0])).map(([k, ps]) => (
          <section key={k} className="rounded-2xl border bg-[hsl(var(--elevated))] px-3">
            <h3 className="eyebrow pt-2.5">{marketTitle(k)}</h3>
            <div className="divide-y">{ps.map((p) => <PredLine key={String(p.id)} m={m} p={p} />)}</div>
          </section>
        ))}
        <Link to={`/meci/${m.id}?zi=${roDay(m.kickoff_utc)}`} className="btn btn-outline w-full" onClick={onClose}>Analiza completă a meciului<ChevronRight className="h-4 w-4" /></Link>
      </div>
    </Sheet>
  );
}

function ResultSplit({ m }: { m: Match }) {
  const parts = oneXTwo(m);
  if (!parts) return null;
  const tone = { home: 'bg-primary', draw: 'bg-[hsl(220_8%_38%)]', away: 'bg-[hsl(var(--muted-foreground))]' };
  return (
    <div className="mx-3.5 mb-2" aria-label="Șanse 1, X și 2">
      <div className="flex h-1.5 gap-px overflow-hidden rounded-full">
        {parts.map((s) => <span key={s.label} className={tone[s.tone]} style={{ flex: Math.max(0.04, s.p) }} />)}
      </div>
      <div className="mt-1 grid grid-cols-3 text-[11px] font-bold tabular-nums text-muted-foreground">
        <span className="text-left"><b className="text-foreground">1</b> {pct(parts[0].p)}</span>
        <span className="text-center"><b className="text-foreground">X</b> {pct(parts[1].p)}</span>
        <span className="text-right"><b className="text-foreground">2</b> {pct(parts[2].p)}</span>
      </div>
    </div>
  );
}

/** Card de meci: echipe + oră mari, UN singur pont evidențiat, restul piețelor într-un panou. */
export function MatchCard({ m, focus }: { m: Match; focus: Prediction[] }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ranked = [...focus].sort(compareOffers);
  const main = ranked[0] ?? m.predictions.find(isRecommended) ?? m.predictions.find((p) => p.is_pick) ?? m.predictions[0];
  const done = isFinished(m.status);
  const ft = done ? m.score?.ft : null;
  const v = main ? valueInfo(main.ev) : null;
  const measured = !!main && isMeasuredPick(main);
  const started = isStarted(m);
  const compact = useCardMode() === 'compact';
  return (
    <article className={cn('card card-hover mcard overflow-hidden', started && !done && 'mcard-started', done && 'mcard-done')}>
      <Link to={`/meci/${m.id}?zi=${roDay(m.kickoff_utc)}`} className="block px-3.5 pb-2.5 pt-3">
        <div className="mb-2 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
          <TeamLogo src={m.league.logo} name={m.league.name} size={14} />
          <span className="min-w-0 truncate">{m.league.name}</span>
        </div>
        <div className="vs-grid">
          <div className="vs-team"><span className="vs-crest"><TeamLogo src={m.home.logo} name={m.home.name} size={40} /></span><span className={cn('vs-name', !!ft && ft[0] > ft[1] && 'text-foreground font-extrabold')}>{m.home.name}</span></div>
          <div className="vs-mid">
            {ft ? <span className="vs-score">{ft[0]}<i>:</i>{ft[1]}</span> : <span className="vs-time"><MatchKick m={m} /></span>}
          </div>
          <div className="vs-team"><span className="vs-crest"><TeamLogo src={m.away.logo} name={m.away.name} size={40} /></span><span className={cn('vs-name', !!ft && ft[1] > ft[0] && 'text-foreground font-extrabold')}>{m.away.name}</span></div>
        </div>
      </Link>
      {!compact && <ResultSplit m={m} />}
      {!compact && <MatchPickNote m={m} pick={m.market_pick} heroLabel={main?.label} />}
      {main ? (
        <div className={cn('pick-row', measured && 'pick-measured')}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <PickMark p={main} fallback={measured ? 'Măsurat' : 'Selecție'} />
                {!measured && <ConfidenceChip grade={main.grade} compact />}
                {main.result && <ResultBadge r={main.result} />}
                {v && main.odds != null && (main.ev ?? 0) > 0 && isRecommended(main) && !main.result && <span className="value-badge">Valoare {v.text}</span>}
              </div>
              <div className="mt-0.5 line-clamp-2 text-[17px] font-extrabold leading-tight">{main.label}</div>
              {measured ? (
                <p className="mt-1 text-[12px] leading-snug text-muted-foreground">Arhiva veche: ~{Math.round(MEASURED_HIT * 100)}% din {MEASURED_N} de selecții, luna asta mai puțin. Modelul zice {pct(main.p)}.</p>
              ) : (
                <>
                  <div className={cn('chance-track mt-2', (main.p ?? 0) >= 0.8 && 'chance-hot')} aria-hidden><span style={{ width: `${Math.max(4, Math.round((main.p ?? 0) * 100))}%` }} /></div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
                    {v && main.odds != null && (main.ev ?? 0) <= -0.12 && <span>Modelul e sub preț. Nu e valoare.</span>}
                    {!started && !main.result && gapOf(main) !== 0 && <span>Modelul zicea {pct(main.p_model)}, piața {pct(main.p_market)}. Urmăm piața.</span>}
                  </div>
                </>
              )}
            </div>
            <div className="flex shrink-0 flex-col items-center gap-1.5">
              <ProbRing p={main.p ?? 0} size={56} stroke={5} label={measured ? 'Model' : 'Șansă'} />
              <OddsButton m={m} p={main} />
            </div>
        </div>
      ) : <div className="px-4 pb-3 text-xs text-muted-foreground">Fără predicții publicate pentru acest meci.</div>}
      {!compact && <CardExtras m={m} p={main} />}
      {m.predictions.length > 1 && (
        <>
          <button onClick={() => setOpen(true)} className="flex min-h-11 w-full items-center justify-between border-t px-3.5 text-[13px] font-semibold text-muted-foreground hover:bg-accent/40 hover:text-foreground">
            <span>Alte piețe <span className="text-xs">({m.predictions.length - 1})</span></span><ChevronRight className="h-4 w-4" />
          </button>
          {open && <MarketsSheet m={m} open={open} onClose={close} />}
        </>
      )}
    </article>
  );
}

export function MatchPickNote({ m, pick, heroLabel }: { m: Match; pick?: MarketPick | null; heroLabel?: string }) {
  if (!pick) return null;
  if (pick.decision === 'no_bet') {
    return <p className="mx-3.5 mb-1 text-[11px] leading-snug text-muted-foreground">Fără pariu: modelul e mult sub preț, și nu mutăm selecția pe partea cealaltă.</p>;
  }
  const q = pick.safest || pick.best_value;
  if (!q || q.odds == null || q.odds < 1.25) return null;
  if (heroLabel && q.label === heroLabel) return null;
  const sameText = (a: string | null | undefined, b: string | null | undefined) =>
    (a ?? '').trim().toLocaleLowerCase() === (b ?? '').trim().toLocaleLowerCase();
  const matched = m.predictions.find((p) => p.market === q.market && p.selection === q.selection)
    ?? m.predictions.find((p) => sameText(p.label, q.label));
  const playable: Prediction | null = !matched ? {
    id: `market-pick-${m.id}-${q.market}-${q.selection}`,
    match_id: m.id,
    market: q.market,
    line: q.line ?? null,
    selection: q.selection,
    label: q.label,
    p: q.p_adj ?? q.p ?? 0.5,
    p_market: q.p_implied ?? null,
    odds: q.odds,
    odds_source: 'market_pick',
    bookmaker: 'Superbet',
    ev: q.ev ?? null,
    reasons: [],
  } : null;
  return (
    <div className="mx-3.5 mb-1 flex items-center gap-2 text-[11px] leading-snug text-muted-foreground">
      <p className="min-w-0 flex-1">Piață, fără marjă: <b className="font-semibold text-foreground/80">{q.label}</b> · {q.odds.toFixed(2)}.</p>
      {matched && <OddsButton m={m} p={matched} className="shrink-0 scale-90" />}
      {playable && <OddsButton m={m} p={playable} className="shrink-0 scale-90" />}
    </div>
  );
}

/** Formă (sparkline), cote comparate și link spre Superbet. */
function CardExtras({ m, p }: { m: Match; p?: Prediction }) {
  const f = m.context?.form;
  const hasCmp = !!p && p.odds != null;
  if (!f?.home?.sequence && !f?.away?.sequence && !hasCmp && !m.superbet_url) return null;
  return (
    <details className="px-3.5 pb-2.5 text-[11px] text-muted-foreground">
      <summary className="flex min-h-10 cursor-pointer list-none items-center font-semibold">Detalii ▾</summary>
      <div className="space-y-1.5">
      {p && !isStarted(m) && !p.result && <SbPickButton eventId={m.superbet_event_id} picks={p.sb_pick ? [p.sb_pick] : null} webUrl={m.superbet_url} />}
      <div>{p && pickHint(p.market, p.line, p.selection, m.home.name, m.away.name)}</div>
      {hasCmp && <OddsCompare p={p!} />}
      <div className="flex items-center gap-2">
        {(f?.home?.sequence || f?.away?.sequence) && <span className="flex min-w-0 items-center gap-1.5">Formă <FormSpark seq={f?.home?.sequence} label={m.home.name} /><span aria-hidden>·</span><FormSpark seq={f?.away?.sequence} label={m.away.name} /></span>}
        {m.superbet_url && !isStarted(m) && <SuperbetLink url={m.superbet_url} eventId={m.superbet_event_id} className="ml-auto inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border px-3 font-semibold text-[hsl(0_75%_55%)] hover:bg-accent/50" />}
      </div>
      </div>
    </details>
  );
}

const BOOK: Record<string, string> = { pinnacle: 'Pinnacle', bet365: 'Bet365', betfair: 'Betfair', unibet: 'Unibet', williamhill: 'William Hill', '1xbet': '1xBet', betway: 'Betway', bwin: 'bwin', marathonbet: 'Marathon', superbet: 'Superbet' };
export const bookName = (k?: string | null) => (k ? BOOK[k.toLowerCase()] ?? k.replace(/[_-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '');

/** Cât bate Superbet piața (consens fără marjă / mediană), ca fracție; null dacă lipsește una. */
export function sbEdge(p: Prediction): number | null {
  const sb = p.odds_alt?.superbet ?? (p.odds_source === 'superbet' ? p.odds ?? null : null);
  const mk = p.odds_alt?.bsd_consensus ?? (p.p_market ? 1 / p.p_market : null);
  return sb && mk ? sb / mk - 1 : null;
}

/** O linie compactă: Superbet · Pinnacle · Max (casă) · piață — doar ce există. */
export function OddsCompare({ p, className }: { p: Prediction; className?: string }) {
  const a = p.odds_alt ?? {};
  const sb = a.superbet ?? (p.odds_source === 'superbet' ? p.odds ?? undefined : undefined);
  const items: [string, number, boolean?][] = [];
  if (sb) items.push(['Superbet', sb]);
  if (a.pinnacle) items.push(['Pinnacle', a.pinnacle]);
  if (a.best) items.push([`Max${p.best_book ? ' ' + bookName(p.best_book) : ''}`, a.best, !!sb && a.best > sb]);
  if (a.bsd_consensus) items.push(['piață', a.bsd_consensus]);
  if (!items.length && p.odds != null) items.push([p.bookmaker ?? 'Cotă', p.odds]);
  if (!items.length) return null;
  const e = sbEdge(p);
  return (
    <div className={cn('flex min-w-0 items-center gap-x-2 overflow-x-auto whitespace-nowrap text-[11px] text-muted-foreground [scrollbar-width:none]', className)} aria-label="Comparație cote">
      {items.map(([k, v, hi], i) => <span key={k} className="shrink-0">{i > 0 && <span aria-hidden className="mr-2">·</span>}{k} <b className={cn('num', hi ? 'text-win' : 'text-foreground')}>{fo(v)}</b></span>)}
      {e != null && <b className={cn('num shrink-0 rounded px-1', e >= 0 ? 'bg-win/15 text-win' : 'text-loss')} title="Superbet față de piață">{e >= 0 ? '+' : ''}{(e * 100).toFixed(1)}%</b>}
      {sb && a.pinnacle && sb >= a.pinnacle && <b className="shrink-0 rounded bg-win/15 px-1 text-win" title="Superbet dă cel puțin cât Pinnacle (casa cu cele mai precise cote): cel mai sigur semn de valoare">≥ Pinnacle</b>}
    </div>
  );
}
