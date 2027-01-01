import { Link } from 'react-router';
import { ArrowRight, Trophy } from 'lucide-react';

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

/** Acasă începe cu ce e de făcut: cât pui azi, până la ce oră și câte bilete sunt deja în joc. */
export function PlanHero({ lei, n, before, placed, week, budget, ready, off }: { /** lista nu s-a putut citi */ off?: boolean; lei: string; n: number; before: string | null; placed: number; week: string; budget: number | null; /** lista de azi e gata */ ready: boolean }) {
  const b = (x: number) => (x === 1 ? '1 bilet' : `${x} bilete`);
  return (
    <Link to="/bilete?fila=top" className="nv-hero nv-hero-ticket">
      <Pitch />
      <span className="nv-hero-k">{n ? 'De pus azi' : 'Ce joc azi'}</span>
      {(n || placed) > 0 && <span className="nv-hero-v num">{n ? lei : placed}<small>{n ? (lei === '1' ? 'leu' : 'lei') : placed === 1 ? 'bilet' : 'bilete'}</small></span>}
      {n || placed ? <span className="nv-hero-s">{n ? `${b(n)}, înainte de ${before}` : 'puse de tine, în joc'}</span>
        : <span className="nv-hero-t">{off ? 'Nu pot citi lista acum' : ready ? 'Azi nu mai e nimic de pus' : 'Lista de azi vine după miezul nopții'}</span>}
      <span className="nv-tear" aria-hidden />
      <span className="flex w-full items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="nv-hero-m">{n ? (placed ? `Puse deja: ${b(placed)} în joc` : 'Încă nu ai pus niciunul') : 'Vezi lista'}</span>
          {budget != null && <span className="nv-hero-l num">Lista săptămânii: {week} din {budget} lei</span>}
        </span>
        <span className="nv-hero-go" aria-hidden><ArrowRight className="h-5 w-5" /></span>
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
