import { useState } from 'react';
import { Link } from 'react-router';
import { Check, ChevronRight, Plus } from 'lucide-react';
import { ResultBadge } from '@/components/kit';
import { acc } from '@/components/nova/ui';
import { Crest, LineRow, pickTone, Ring, teamLogo, useOnSlip } from '@/components/PickRow';
import { odds as fo, roTime } from '@/lib/format';
import { actions } from '@/lib/store';
import type { LegResult, TicketLeg } from '@/lib/types';
import { cn } from '@/lib/utils';

export type TopRow = {
  match_id: number; kickoff_utc: string; home: string; away: string; home_id?: number | null; away_id?: number | null; league?: string | null;
  label: string; odds: number; p: number; market: string; line: number | null; selection: string; sb_pick?: TicketLeg['sb_pick']; why: string[]; result?: LegResult | null; score?: [number, number] | null;
};
export type TopDoc = { generated_at: string; days: Record<string, TopRow[]> };
export type BestDoc = { min: number; all: { n: number; won: number }; top?: { n: number; won: number } };

const toLeg = (r: TopRow): TicketLeg => ({ match_id: r.match_id, kickoff_utc: r.kickoff_utc, league: r.league ?? undefined, home: r.home, away: r.away, market: r.market, line: r.line,
  selection: r.selection, label: r.label, odds: r.odds, p: r.p, p_market: 1 / r.odds, odds_source: 'superbet', sb_pick: r.sb_pick ?? null, result: null, reasons: r.why });

/** Prima predicție a zilei, mare: pariul, șansa și butonul de bilet. */
function Spot({ r, day }: { r: TopRow; day: string }) {
  const leg = toLeg(r);
  const on = useOnSlip(leg);
  return (
    <article className={cn('tp-spot', on && 'is-on')} style={acc(pickTone(r.label))}>
      <div className="tp-spot-head"><span className="tp-first">Nr. 1</span><span className="min-w-0 truncate"><b className="num">{roTime(r.kickoff_utc)}</b>{r.league && <> · {r.league}</>}</span></div>
      <Link to={`/meci/${r.match_id}?zi=${day}`} className="tp-spot-body">
        <span className="min-w-0 flex-1">
          <b className={cn('tp-spot-pick', r.label.length > 34 && 'is-long')}>{r.label}</b>
          <span className="tp-team"><Crest src={teamLogo(r.home_id)} name={r.home} /><span>{r.home}</span></span>
          <span className="tp-team"><Crest src={teamLogo(r.away_id)} name={r.away} /><span>{r.away}</span></span>
        </span>
        <Ring p={r.p} />
      </Link>
      <button type="button" className={cn('tp-cta', on && 'is-on')} aria-pressed={on} onClick={() => actions.toggleSlip(leg)}>
        <span>{on ? <><Check aria-hidden />Pe bilet</> : <><Plus aria-hidden />Pune pe bilet</>}</span><b className="num">{fo(r.odds)}</b>
      </button>
    </article>
  );
}

/** „Top 10”: cele mai bine plătite predicții ale zilei, din toate piețele Superbet. */
export function TopPicks({ rows, day, name, best }: { rows: TopRow[]; day: string; name: string; best?: BestDoc | null }) {
  const [now] = useState(() => Date.now());
  const [all, setAll] = useState(false);
  const first = rows.find((r) => Date.parse(r.kickoff_utc) > now);
  const rest = rows.filter((r) => r !== first);
  const shown = all ? rest : rest.slice(0, 5);
  const done = rows.filter((r) => r.result === 'won' || r.result === 'lost'), won = done.filter((r) => r.result === 'won').length;
  const t = best?.top && best.top.n >= best.min ? best.top : null;
  return (
    <section className="tp" aria-label={`Top ${rows.length} ${name}`}>
      <div className="tp-head">
        <h2>Top {rows.length} <span>{name}</span></h2>
        <p>{done.length > 0 ? <><b>{won} din {done.length}</b> au ieșit până acum</> : t ? <>Au ieșit <b>{Math.round((t.won / t.n) * 100)} din 100</b> până acum</> : <>Regula a scos <b>71 din 100</b> la verificare</>}</p>
      </div>
      {first && <Spot r={first} day={day} />}
      {shown.length > 0 && <div className="tp-list">
        {shown.map((r) => (
          <LineRow key={r.match_id} id={r.match_id} day={day} kickoff={r.kickoff_utc} home={r.home} away={r.away} league={r.league} pick={r.label} p={r.p} odds={r.odds} leg={toLeg(r)}
            started={Date.parse(r.kickoff_utc) <= now} score={r.score ? `${r.score[0]}–${r.score[1]}` : null} badge={r.result ? <ResultBadge r={r.result} /> : null} rank={rows.indexOf(r) + 1}
            more={r.why.map((w) => <p key={w}>{w}</p>)} />
        ))}
        {rest.length > 5 && <button type="button" className="tp-all" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Arată mai puține' : `Încă ${rest.length - 5} din top`}<ChevronRight className={cn('h-4 w-4 transition-transform', all ? '-rotate-90' : 'rotate-90')} /></button>}
      </div>}
    </section>
  );
}
