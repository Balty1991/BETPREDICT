import { ArrowDownRight, ArrowUpRight, Scale, UserX, Users } from 'lucide-react';
import { odds as fo, pct } from '@/lib/format';
import { isStarted } from '@/lib/markets';
import type { Match, Prediction } from '@/lib/types';
import { Card } from '@/components/kit';

type Out = Array<{ name: string | null; key: boolean }>;
export type News = {
  moves: Array<{ label: string; from: number; to: number; pct: number }>; since: string | null;
  out: { home: Out; away: Out }; lineups: { home?: string | null; away?: string | null } | null;
};

const LABEL: Record<string, string> = { '1': 'Victorie gazde', X: 'Egal', '2': 'Victorie oaspeți', GG: 'Ambele marchează', NG: 'Nu marchează ambele' };
const names = (l: Out) => {
  const s = [...l].sort((a, b) => Number(b.key) - Number(a.key)).map((x) => x.name).filter(Boolean) as string[];
  return s.slice(0, 4).join(', ') + (s.length > 4 ? ` și încă ${s.length - 4}` : '');
};

/** „Ce s-a schimbat”: cotele față de ieri, absențele, echipele de start. */
export function NewsCard({ n, home, away }: { n: News; home: string; away: string }) {
  const rose = n.moves.some((m) => m.pct > 0.05);
  return (
    <Card className="p-4">
      <h3 className="mb-2 font-semibold">Ce s-a schimbat</h3>
      <ul className="space-y-2 text-[14px] leading-snug">
        {n.moves.map((m) => (
          <li key={m.label} className="flex items-center gap-2">
            {m.pct < 0 ? <ArrowDownRight className="h-4 w-4 shrink-0 text-win" aria-hidden /> : <ArrowUpRight className="h-4 w-4 shrink-0 text-loss" aria-hidden />}
            <span className="min-w-0 flex-1">{LABEL[m.label] ?? m.label}</span>
            <span className="num shrink-0 text-muted-foreground">{fo(m.from)} → <b className="text-foreground">{fo(m.to)}</b></span>
          </li>
        ))}
        {!n.moves.length && <li className="text-muted-foreground">{n.since ? 'Cotele sunt aproape ca ieri.' : 'Cotele sunt prea noi ca să le compar cu ziua de ieri.'}</li>}
        {(['home', 'away'] as const).map((s) => n.out[s].length > 0 && (
          <li key={s} className="flex gap-2"><UserX className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /><span><b>{s === 'home' ? home : away}</b> fără {names(n.out[s])}.</span></li>
        ))}
        <li className="flex gap-2"><Users className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>{n.lineups ? `Echipele de start sunt confirmate${n.lineups.home && n.lineups.away ? `: ${n.lineups.home} și ${n.lineups.away}` : ''}.` : <span className="text-muted-foreground">Echipele de start apar cu o oră sau două înainte de meci.</span>}</span></li>
      </ul>
      {rose && <p className="mt-2 text-[13px] text-muted-foreground">Când o cotă crește cu peste 5%, piața crede mai puțin în ea. Robotul nu mai ia astfel de selecții.</p>}
    </Card>
  );
}

const DNB: Record<string, string> = { HOME: 'Gazde, fără egal', AWAY: 'Oaspeți, fără egal' };
const GAP = 0.08;
export const gapOf = (p?: Prediction | null) => (p?.p_model != null && p.p_market != null && Math.abs(p.p_model - p.p_market) >= GAP ? p.p_model - p.p_market : 0);

/** Unde modelul singur vede altceva decât piața. Șansa afișată urmează piața. */
export function GapCard({ m }: { m: Match }) {
  if (isStarted(m)) return null;
  const seen = new Set<string>();
  const rows = m.predictions.filter((p) => gapOf(p)).sort((a, b) => Math.abs(gapOf(b)) - Math.abs(gapOf(a)))
    .filter((p) => { const k = p.market === 'double_chance' || p.market === 'draw_no_bet' ? '1x2' : p.market; return seen.has(k) ? false : seen.add(k); }).slice(0, 3);
  if (!rows.length) return null;
  return (
    <Card className="p-4">
      <h3 className="mb-2 flex items-center gap-2 font-semibold"><Scale className="h-4 w-4 text-warn" aria-hidden />Modelul și piața nu sunt de acord</h3>
      <table className="w-full text-[14px]">
        <thead><tr className="text-[12px] text-muted-foreground"><th className="pb-1 text-left font-medium">Selecție</th><th className="pb-1 text-right font-medium">Modelul</th><th className="pb-1 pl-3 text-right font-medium">Piața</th></tr></thead>
        <tbody>{rows.map((p) => <tr key={String(p.id)}><td className="py-1 pr-2">{p.market === 'draw_no_bet' ? DNB[p.selection.toUpperCase()] ?? p.label : p.label}</td><td className="num text-right text-muted-foreground">{pct(p.p_model)}</td><td className="num pl-3 text-right font-bold">{pct(p.p_market)}</td></tr>)}</tbody>
      </table>
      <p className="mt-2 text-[13px] leading-snug text-muted-foreground">La diferențe mari a avut dreptate piața, de aceea șansa afișată o urmează.</p>
    </Card>
  );
}
