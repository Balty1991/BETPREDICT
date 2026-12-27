import { Link } from 'react-router';
import { ArrowRight, Check, Trophy } from 'lucide-react';
import type { Ticket } from '@/lib/types';
import { odds as fo, roTime } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Liniile terenului, desenate în fundalul cardurilor principale. */
function Pitch() {
  return (
    <svg className="nv-pitch" viewBox="0 0 360 260" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden preserveAspectRatio="xMaxYMid slice">
      <circle cx="300" cy="110" r="78" /><circle cx="300" cy="110" r="3" fill="currentColor" />
      <path d="M300 -20V300M-20 20H400M60 20v180M-20 200H60" />
      <path d="M60 78a34 34 0 0 1 0 64" />
    </svg>
  );
}

/** Inelul cu șansa biletului. */
function Ring({ p }: { p: number }) {
  const r = 30, c = 2 * Math.PI * r;
  return (
    <span className="nv-ring" role="img" aria-label={`Șansă ${(p * 100).toFixed(0)}%`}>
      <svg viewBox="0 0 72 72" aria-hidden><circle cx="36" cy="36" r={r} /><circle className="v" cx="36" cy="36" r={r} strokeDasharray={`${Math.max(0.02, p) * c} ${c}`} /></svg>
      <span><b className="num">{(p * 100).toFixed(0)}%</b><small>șansă</small></span>
    </span>
  );
}

/** Biletul zilei, ca un bilet adevărat: cota mare, șansa, meciurile pe axa orelor și ruptura de jos. */
export function TicketHero({ t, state }: { t: Ticket; state: string }) {
  const legs = [...t.legs].sort((a, b) => (a.kickoff_utc ?? '').localeCompare(b.kickoff_utc ?? ''));
  const first = legs.find((l) => !l.result) ?? legs[0];
  return (
    <Link to={`/bilete?fila=robot&bilet=${t.id}`} className="nv-hero nv-hero-ticket">
      <Pitch />
      <span className="flex w-full items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="nv-hero-k">Biletul zilei</span>
          <span className="nv-hero-v num">{fo(t.total_odds)}</span>
          <span className="nv-hero-s">{legs.length} meciuri · {state}</span>
        </span>
        {t.p_ticket != null && <Ring p={t.p_ticket} />}
      </span>
      <span className="nv-axis" aria-hidden>
        {legs.map((l, i) => (
          <span key={`${l.match_id}-${i}`} className={cn(l.result === 'won' && 'w', l.result === 'lost' && 'l')}>
            <i>{l.result === 'won' && <Check />}</i>
            <small className="num">{roTime(l.kickoff_utc) !== roTime(legs[i - 1]?.kickoff_utc) || i === 0 ? roTime(l.kickoff_utc) : ''}</small>
          </span>
        ))}
      </span>
      <span className="nv-tear" aria-hidden />
      <span className="flex w-full items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="nv-hero-m">{first?.home} – {first?.away}</span>
          <span className="nv-hero-l">{first?.label}</span>
        </span>
        <span className="nv-hero-go" aria-label="Vezi biletul"><ArrowRight className="h-5 w-5" /></span>
      </span>
    </Link>
  );
}

/** Câte bilete au ieșit, cu barele ultimelor 14 zile. */
export function WinsHero({ n, week, best, days, loading }: { n: number; week: number; best: string | null; days: { d: string; n: number }[]; loading: boolean }) {
  const max = Math.max(1, ...days.map((x) => x.n));
  return (
    <Link to="/statistici?rubrica=castigate" className="nv-hero nv-hero-win">
      <Pitch />
      <span className="flex w-full items-end justify-between gap-4">
        <span>
          <span className="nv-hero-k"><Trophy className="h-4 w-4" />Bilete câștigate</span>
          <span className="nv-hero-v num">{loading ? '…' : n}</span>
        </span>
        <span className="nv-bars" role="img" aria-label={`${week} câștigate în ultimele 7 zile`}>
          {days.map((x) => <i key={x.d} className={x.n ? 'on' : ''} style={{ height: `${x.n ? 22 + (x.n / max) * 78 : 7}%` }} />)}
        </span>
      </span>
      <span className="nv-tear" aria-hidden />
      <span className="flex w-full items-center gap-3">
        <span className="min-w-0 flex-1"><span className="nv-hero-m">{loading ? '…' : `${week} în ultimele 7 zile`}</span>{best && <span className="nv-hero-l">Cea mai mare cotă: {best}</span>}</span>
        <span className="nv-hero-go" aria-label="Vezi-le pe toate"><ArrowRight className="h-5 w-5" /></span>
      </span>
    </Link>
  );
}
