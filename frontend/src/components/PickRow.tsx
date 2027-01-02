import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Check, ChevronRight, Plus } from 'lucide-react';
import { odds as fo, roDay, roTime } from '@/lib/format';
import { isFinished, isStarted, plainPick } from '@/lib/markets';
import { MarketsSheet, toLeg } from '@/components/MatchCard';
import { ResultBadge } from '@/components/kit';
import { acc } from '@/components/nova/ui';
import { isSa, useSuperAvantaj } from '@/lib/superavantaj';
import { actions, useStore } from '@/lib/store';
import type { Match, Prediction, TicketLeg } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Culoarea spune felul pariului: cornere, reprize, ambele marchează, rezultat, goluri. */
export function pickTone(label: string): string {
  const t = label.toLowerCase();
  return /corner/.test(t) ? 'sec-cornere' : /cartona/.test(t) ? 'sec-boost' : /repriz|pauz/.test(t) ? 'sec-claude' : /ambele|\bgg\b/.test(t) ? 'sec-muse' : /gol|peste|sub /.test(t) ? 'sec-zile' : 'sec-robot';
}
export const teamLogo = (id?: number | null) => (id ? `https://sports.bzzoiro.com/img/team/${id}/` : null);

export function Crest({ src, name }: { src?: string | null; name: string }) {
  const [bad, setBad] = useState(false);
  return <span className="pk-crest" aria-hidden>{src && !bad ? <img src={src} alt="" loading="lazy" onError={() => setBad(true)} /> : name.slice(0, 1)}</span>;
}

const C = 2 * Math.PI * 23;
/** Inelul cu șansa de reușită: plin = 100%. */
export function Ring({ p }: { p?: number | null }) {
  return (
    <span className="pk-chance">
      <span className="pk-ring">
        <svg viewBox="0 0 54 54" aria-hidden><circle cx="27" cy="27" r="23" /><circle className="on" cx="27" cy="27" r="23" strokeDasharray={`${C * Math.min(1, p ?? 0)} ${C}`} /></svg>
        <span className="num">{p == null ? '–' : <>{Math.round(p * 100)}<small>%</small></>}</span>
      </span>
      <small>șansă</small>
    </span>
  );
}

export const useOnSlip = (leg?: TicketLeg | null) => useStore((s) => !!leg && s.slip.some((l) => l.match_id === leg.match_id && l.market === leg.market && l.line === leg.line && l.selection === leg.selection));

type RowProps = {
  id: number; day?: string | null; kickoff: string; home: string; away: string; homeLogo?: string | null; awayLogo?: string | null; league?: string | null; pick: string; p?: number | null; odds?: number | null;
  /** selecția pentru bilet; fără ea cota se vede, dar nu se poate pune */ leg?: TicketLeg | null; started?: boolean; score?: string | null; badge?: ReactNode; /** detaliile de la atingere */ more?: ReactNode; tone?: string;
};

function Odd({ leg, odds, can, on }: { leg?: TicketLeg | null; odds?: number | null; can: boolean; on: boolean }) {
  return (
    <button type="button" disabled={!can} aria-pressed={on} className={cn('pk-odd', on && 'is-on')}
      aria-label={odds == null ? 'Fără cotă' : !can ? `Cotă ${fo(odds)}` : `Cotă ${fo(odds)}: ${on ? 'scoate de pe bilet' : 'pune pe bilet'}`}
      onClick={() => leg && actions.toggleSlip(leg)}>
      <span className="num">{odds == null ? '–' : fo(odds)}</span>
      <small>{!can ? 'cotă' : on ? <><Check aria-hidden />pe bilet</> : <><Plus aria-hidden />bilet</>}</small>
    </button>
  );
}

const SA_NOTE = 'SuperAvantaj: pariul câștigă și dacă echipa conduce la un moment dat cu 2 goluri.';

/** Rândul unei predicții: stă în panoul `tp-list`, fără cardul lui. */
export function LineRow({ id, day, kickoff, home, away, league, pick, p, odds, leg, started, score, badge, more, tone, rank }: RowProps & { rank?: number }) {
  const [open, setOpen] = useState(false);
  const on = useOnSlip(leg);
  useSuperAvantaj(leg?.market === '1x2');
  const sa = !!leg && !started && isSa(leg);
  return (
    <article className={cn('tp-row', on && 'is-on')} style={acc(tone ?? pickTone(pick))}>
      <div className="flex items-center gap-3">
        <button type="button" className="pk-main" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Ring p={p} />
          <span className="min-w-0 flex-1">
            <b className="pk-pick">{pick}</b>
            <span className="tp-match">{home} – {away}</span>
            <span className="pk-sub">{rank != null && <>Nr. {rank} · </>}<b className="num">{score ?? roTime(kickoff)}</b>{sa && <b className="pk-sa"> · SuperAvantaj</b>} {badge}{league && <> · {league}</>}</span>
          </span>
        </button>
        <Odd leg={leg} odds={odds} can={!!leg && !started && odds != null} on={on} />
      </div>
      {open && (
        <div className="pk-more">
          {more}
          {sa && <p>{SA_NOTE}</p>}
          <Link to={`/meci/${id}${day ? `?zi=${day}` : ''}`} className="pk-link">Analiza meciului<ChevronRight className="h-4 w-4" /></Link>
        </div>
      )}
    </article>
  );
}

/** Cardul mare din capul listei: pariul, șansa și butonul de bilet. `foot` = ce mai are meciul, sub buton. */
export function SpotCard({ id, day, kickoff, home, away, homeLogo, awayLogo, league, pick, p, odds, leg, tone, tag, foot }: RowProps & { tag: string; foot?: ReactNode }) {
  const on = useOnSlip(leg);
  useSuperAvantaj(leg?.market === '1x2');
  const sa = !!leg && isSa(leg);
  return (
    <article className={cn('tp-spot', on && 'is-on')} style={acc(tone ?? pickTone(pick))}>
      <div className="tp-spot-head"><span className="tp-first">{tag}</span><span className="min-w-0 truncate"><b className="num">{roTime(kickoff)}</b>{sa && <b className="pk-sa"> · SuperAvantaj</b>}{league && <> · {league}</>}</span></div>
      <Link to={`/meci/${id}${day ? `?zi=${day}` : ''}`} className="tp-spot-body">
        <span className="min-w-0 flex-1">
          <b className={cn('tp-spot-pick', pick.length > 34 && 'is-long')}>{pick}</b>
          <span className="tp-team"><Crest src={homeLogo} name={home} /><span>{home}</span></span>
          <span className="tp-team"><Crest src={awayLogo} name={away} /><span>{away}</span></span>
        </span>
        <Ring p={p} />
      </Link>
      {leg && odds != null && <button type="button" className={cn('tp-cta', on && 'is-on')} aria-pressed={on} onClick={() => actions.toggleSlip(leg)}>
        <span>{on ? <><Check aria-hidden />Pe bilet</> : <><Plus aria-hidden />Pune pe bilet</>}</span><b className="num">{fo(odds)}</b>
      </button>}
      {foot}
    </article>
  );
}

/** Titlul listei, ca la „Top 10”: numărul cu alb, ziua colorată, explicația în dreapta. */
export function ListHead({ n, one, many, name, children }: { n: number; one: string; many: string; name: string; children?: ReactNode }) {
  return <div className="tp-head"><h2>{n} {n === 1 ? one : n % 100 >= 20 || (n && n % 100 === 0) ? `de ${many}` : many} <span>{name}</span></h2>{children && <p>{children}</p>}</div>;
}

const final = (m: Match) => { const ft = isFinished(m.status) ? m.score?.ft : null; return ft ? `${ft[0]}–${ft[1]}` : null; };

/** O predicție din catalog. `all` = și butonul cu celelalte piețe ale meciului; `spot` = cardul mare, cu eticheta lui. */
export function MatchPickRow({ m, p, all, spot }: { m: Match; p?: Prediction; all?: boolean; spot?: string }) {
  const [sheet, setSheet] = useState(false);
  const n = m.predictions.length;
  const more = all && n > 1 ? <button type="button" className="pk-link" onClick={() => setSheet(true)}>Alte {n - 1} predicții la meciul ăsta<ChevronRight className="h-4 w-4" /></button> : null;
  const row = { id: m.id, day: roDay(m.kickoff_utc), kickoff: m.kickoff_utc, home: m.home.name, away: m.away.name, homeLogo: m.home.logo, awayLogo: m.away.logo, league: m.league.name,
    pick: p ? plainPick(p.market, p.line, p.selection, p.label) : 'Fără predicție', p: p?.p, odds: p?.odds, leg: p ? toLeg(m, p) : null };
  return (
    <>
      {spot ? <SpotCard {...row} tag={spot} foot={more} /> : <LineRow {...row} started={isStarted(m)} score={final(m)} badge={p?.result ? <ResultBadge r={p.result} /> : null} more={more} />}
      {sheet && <MarketsSheet m={m} open onClose={() => setSheet(false)} />}
    </>
  );
}
