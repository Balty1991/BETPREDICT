import { PlayOnSuperbet, legWebUrl } from './PlayOnSuperbet';
import { PlayedAsButton } from './PlayedAs';
import { isBigTicket } from '@/lib/fun';
import { SuperbetLink } from './SuperbetLink';
import { Fragment, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Trash2, Copy, CheckCircle2, XCircle, Clock, MinusCircle, Ticket as TicketIcon, Triangle, ChevronDown, ChevronRight, ChevronUp, User, ShieldCheck, AlertTriangle, Share2, HelpCircle, Plus, ExternalLink } from 'lucide-react';
import type { Ticket } from '@/lib/types';
import { odds as fo, pct, roDay, roKickoff, roTime, dayLabel } from '@/lib/format';
import { plainPick } from '@/lib/markets';
import { BookmakerTag, ClvChip, InfoTip } from './kit';
import { LegChangesBox } from '@/components/LegChanges';
import { cn } from '@/lib/utils';
import { actions, getState, useStore } from '@/lib/store';
import { HELP } from '@/lib/ui';
import { toast } from 'sonner';
import { isSafeTicket, settledOdds } from '@/lib/robot';
import { PLAY_KINDS, WEEK_BUDGET, stakePct, suggestedLei, budgetBase, weekSpent, daySpent, dailyCapLei } from '@/lib/stake';
import { SECTIONS, handMade, isWon, paid, sectionTitle } from '@/lib/sections';
import { isWeek } from '@/lib/board';
import { useNow } from '@/lib/clock';
import { InsurePanel } from './InsurePanel';
import { LastLegBox } from './LastLeg';
import { AlsoBy } from './AgreeStats';
import { askWeak } from '@/lib/weakAsk';
import { ticketValue } from '@/lib/value';

const pctTxt = (p: number) => (p < 0.001 ? `1/${Math.round(1 / p).toLocaleString('ro-RO')}` : `${(p * 100).toLocaleString('ro-RO', { maximumFractionDigits: p < 0.1 ? 1 : 0 })}%`);

/** Intervalul Monte Carlo (10–90%) al șansei biletului, când Robotul l-a calculat. */
function McRange({ t }: { t: Ticket }) {
  if (!t.p_mc_lo || !t.p_mc_hi) return null;
  return <div className="text-[9.5px] leading-tight text-muted-foreground" title="Simulare Monte Carlo: șansa fiecărei selecții poate fi greșită, iar meciurile din aceeași ligă și oră se mișcă împreună. 8 din 10 simulări cad în intervalul ăsta.">între {pctTxt(t.p_mc_lo)} și {pctTxt(t.p_mc_hi)}</div>;
}

/** Bilet al Robotului cu valoare așteptată negativă: se joacă doar ca distracție. */
export function isFunTicket(t: Ticket): boolean {
  if (isBigTicket(t)) return true;
  const ev = t.ev_mc ?? t.ev;
  return t.created_by !== 'user' && t.kind !== 'pyramid' && ev != null && ev < -0.005;
}

function FunBanner({ t }: { t: Ticket }) {
  if (!isFunTicket(t) || (t.status && t.status !== 'pending')) return null;
  return <p className="mx-4 mb-1 text-[11.5px] leading-snug text-muted-foreground"><b className="text-warn">Doar de distracție</b>: pune bani pe care ți-i permiți să-i pierzi.</p>;
}

/** Cât se întoarce în medie la 100 de lei: marja casei pe fiecare selecție, plus SuperBonusul. */
function ValueLine({ t }: { t: Ticket }) {
  const v = ticketValue(t);
  if (v == null || t.kind === 'acca_promo') return null; // la promoție valoarea vine din pariul gratuit, spusă pe cardul ei
  const sa = t.kind === 'acca_sa' || t.variant === 'w5';
  const n = t.legs.length, bonus = t.superbonus ?? 0;
  // la biletele doar din SuperAvantaj o spun deja motivele biletului
  const bare = t.kind !== 'acca_sa' && bonus > 0 && t.legs.some((l) => l.sa) ? Math.round(100 * (t.play?.odds || t.total_odds)) / 100 : 0;
  return (
    <p className="mx-4 mb-1.5 text-[13px] leading-snug text-muted-foreground">
      La 100 de lei se întorc, în medie, cam <b className="num text-foreground">{Math.round(v * 100)}</b>, cu tot cu SuperBonus{sa || v >= 1
        ? '. E doar calculul: pe bilete întregi încă nu e dovedit, deci miză mică.' : `. Restul e marja casei pe ${n} ${n === 1 ? 'selecție' : 'selecții'}.`}
      {bare > 0 && <> Dacă o selecție iese doar prin SuperAvantaj (2 goluri avans), biletul se plătește fără SuperBonus, la cota <b className="num text-foreground">{fo(bare)}</b>.</>}
    </p>
  );
}

function LegIcon({ r }: { r?: string | null }) {
  if (r === 'won' || r === 'half_won') return <CheckCircle2 className="h-4 w-4 shrink-0 text-win" aria-label="câștigat" />;
  if (r === 'lost' || r === 'half_lost') return <XCircle className="h-4 w-4 shrink-0 text-loss" aria-label="pierdut" />;
  if (r === 'void') return <MinusCircle className="h-4 w-4 shrink-0 text-warn" aria-label="anulat" />;
  return <Clock className="h-4 w-4 shrink-0 text-muted-foreground" aria-label="în așteptare" />;
}

const PILL: Record<string, string> = { win: 'bg-win text-win', loss: 'bg-loss text-loss', warn: 'bg-warn text-warn', pending: 'bg-pending text-pending' };

export function statusTone(s?: string) { return s === 'won' ? 'win' : s === 'lost' ? 'loss' : s === 'void' ? 'warn' : 'pending'; }
const leiTxt = (n: number) => `${n.toLocaleString('ro-RO', { maximumFractionDigits: 2 })} lei`;
export function statusText(s?: string) { return s === 'won' ? 'Câștigat' : s === 'lost' ? 'Pierdut' : s === 'void' ? 'Anulat' : 'În joc'; }

/** Meciul are scor și a trecut de 3 ore. Nu mai e „în joc”, chiar dacă o selecție încă nu se poate închide. */
export function waitingCorners(t: Ticket, now: number) {
  if (t.status === 'won' || t.status === 'lost' || t.status === 'void') return false;
  const open = t.legs.filter((l) => !l.result);
  if (!open.length) return false;
  return open.every((l) => {
    if (!l.score) return false;
    const k = l.kickoff_utc ? Date.parse(l.kickoff_utc) : NaN;
    return Number.isFinite(k) && now - k > 3 * 60 * 60 * 1000;
  });
}

/** Câte selecții au intrat din bilet: „13/15 intrate · 2 pierdute” (doar dacă s-a decontat ceva). */
function legTally(t: Ticket): string | null {
  const won = t.legs.filter((l) => l.result === 'won' || l.result === 'half_won').length;
  const lost = t.legs.filter((l) => l.result === 'lost' || l.result === 'half_lost').length;
  if (!won && !lost) return null;
  return `${won}/${t.legs.length} intrate${lost ? ` · ${lost} ${lost === 1 ? 'pierdută' : 'pierdute'}` : ''}`;
}

const legDay = (l?: Ticket['legs'][number]) => (l?.kickoff_utc ? roDay(l.kickoff_utc) : '');

/** Pentru biletele cu meciuri din mai multe zile: „Azi–Dum”. */
function legSpan(t: Ticket): string | null {
  const ds = [...new Set(t.legs.map((l) => (l.kickoff_utc ? roDay(l.kickoff_utc) : '')).filter(Boolean))].sort();
  return ds.length > 1 ? `${dayLabel(ds[0])} – ${dayLabel(ds[ds.length - 1])}` : null;
}

function overlapWarning(t: Ticket): string | null {
  if (!t.overlap) return null;
  const picks = t.shared_legs == null ? 'Selecții comune' : `${t.shared_legs} ${t.shared_legs === 1 ? 'selecție comună' : 'selecții comune'}`;
  const tickets = t.overlap === 1 ? 'alt bilet activ' : 'alte bilete active';
  return `${picks} cu ${t.overlap} ${tickets}. Dacă o selecție comună pierde, pot pierde simultan mai multe bilete.`;
}

/** Id-urile Superbet ale selecției (simple sau picioarele Bet Builder), pentru „pune pe bilet” în aplicație. */
function legRefs(l: Ticket['legs'][number]) {
  if (!l.sb_event_id) return undefined;
  const picks = l.bb_picks?.length ? l.bb_picks : l.sb_pick ? [l.sb_pick] : [];
  const out = picks.map((p) => p.ref?.split(',')).filter((r): r is string[] => !!r && r.length >= 3 && /^\d+$/.test(r[0]))
    .map((r) => ({ eventId: l.sb_event_id!, outcomeId: Number(r[0]), sbv: r.slice(1, -1).join(','), uuid: r[r.length - 1] }));
  return out.length === picks.length && out.length ? out : undefined;
}

export function ticketTitle(t: Ticket) {
  if (t.kind === 'pyramid') return t.variant_label || (t.variant === 'psa' ? 'Piramida SuperAvantaj' : 'Piramida 1,45');
  if (t.kind === 'acca_corners') {
    const names: Record<string, string> = { '4': 'Cornere · 4 meciuri', '6': 'Cornere · 6 meciuri', '10': 'Cornere ~10', '50': 'Cornere ~50' };
    const v = Number(t.variant);
    return names[t.variant ?? ''] ?? (v ? `Cornere ${v.toLocaleString('ro-RO')}+` : 'Cornere');
  }
  if (t.created_by === 'user') return t.variant === 'altfel' && t.variant_label ? `Al meu · ${t.variant_label}` : 'Biletul meu';
  if (t.kind === 'acca_promo') return 'Promoția SuperLiga';
  if (t.kind === 'acca_sa' || t.kind === 'acca_r2') return sectionTitle(t) ?? 'SuperAvantaj';
  if (isWeek(t)) return t.kind === 'claude' ? 'Claude pe 7 zile' : sectionTitle(t) ?? '7 zile';
  if (t.kind === 'claude') return `Claude ~${(t.target_odds ?? Math.round(t.total_odds)).toLocaleString('ro-RO')}${t.variant?.startsWith('c') ? ' · clasic' : ''}`;
  if (t.kind === 'acca_value') return `Bilet de valoare · ${t.legs.length} selecții`;
  if (t.kind === 'acca_double') return 'Dublu de valoare';
  if (t.kind === 'acca_calea') return t.variant_label ?? 'Calea 100+';
  if (t.kind === 'acca_pont') return t.legs?.length === 2 ? 'Pontul zilei · dublu' : 'Pontul zilei';
  if (t.kind === 'acca_80') return t.variant_label ?? 'Tiparul 80%+';
  if (t.kind === 'acca_stil' || t.variant === 'stil_supersocial') {
    const name = (t.variant_label ?? '').replace(/^Stil Supersocial\s*·\s*/, '').replace(/^Pe val\s*·\s*/, '').trim();
    if (!name || name === 'Supersocial' || /scurt/i.test(name)) return 'Stil Supersocial';
    if (name.startsWith('Alegerea robotului')) return `⭐ ${name}`;
    return `Pe val · ${name}`;
  }
  if (t.lottery || t.variant === 'loterie') return `Loterie ~${t.target_odds ?? Math.round(t.total_odds)}`;
  if (isSafeTicket(t)) return `Bilet sigur ~${t.target_odds ?? Math.round(t.total_odds)}`;
  if (t.kind === 'muse' && t.variant && !['m5', 'm10', 'm50', 'm100', 'm500'].includes(t.variant)) return t.variant_label ?? 'Bilet Muse';
  if (t.target_odds) return `Bilet cotă ~${t.target_odds}`;
  return t.variant_label ?? 'Bilet';
}

/** Ce poate face omul cu un bilet: miza sugerată (din bugetul săptămânii sau din bancă), „L-am pus”, copiere, imagine. Miza sugerată e mereu cea care se salvează. */
export function useTicketPlay(t: Ticket, /** miza aleasă pe ecranul de unde s-a deschis biletul (lista „Ce joc azi”) */ chosen?: number) {
  const copyOf = useStore((s) => s.myTickets.find((x) => `${x.id}` === `${t.id}` || x.played_as === `${t.id}`));
  const placed = !!copyOf, myStake = Number(copyOf?.stake_lei ?? copyOf?.stake) || null;
  const bank = useStore((s) => s.settings.bank ?? 0);
  const budget = useStore((s) => s.settings.weeklyBudget ?? WEEK_BUDGET);
  const open = t.status === 'pending' || !t.status;
  // peste buget nu micșorăm miza pe ascuns: la „L-am pus” aplicația întreabă
  const sugg = myStake ?? chosen ?? (t.kind === 'acca_promo' ? 26 /* miza minimă cerută de promoție */ : !open ? null : budget > 0 ? budgetBase(t, budget) : suggestedLei(t, bank));
  const copy = () => {
    const txt = [`BETPREDICT · ${ticketTitle(t)} · cotă ${fo(t.total_odds)}`, ...t.legs.map((l) => `${roKickoff(l.kickoff_utc)} ${l.home} – ${l.away}: ${plainPick(l.market, l.line, l.selection, l.label)} @ ${fo(l.odds)}`)].join('\n');
    navigator.clipboard?.writeText(txt).then(() => toast.success('Bilet copiat'), () => toast.error('Nu am putut copia'));
  };
  const share = async () => {
    const { shareTicket } = await import('@/lib/shareImage');
    const r = await shareTicket(t, ticketTitle(t), `BETPREDICT · ${ticketTitle(t)} · cotă ${fo(t.total_odds)}`);
    if (r === 'downloaded') toast.success('Imaginea biletului a fost descărcată — o poți trimite pe WhatsApp');
    else if (r === 'failed') toast.error('Nu am putut genera imaginea');
  };
  const home = handMade(t) ? 'Ale mele' : 'Plasate';
  const markPlaced = async () => {
    // biletele din „Ce joc azi” (miza aleasă acolo) au trecut deja de prag
    if (chosen == null && open && !(await askWeak(t))) return;
    const stake = (t.created_by === 'user' ? t.stake : undefined) ?? sugg ?? suggestedLei(t, getState().settings.bank ?? 0) ?? getState().settings.defaultStake;
    const st = getState(), weeklyBudget = st.settings.weeklyBudget ?? WEEK_BUDGET, spentNow = weekSpent(st.myTickets, new Date(), weeklyBudget);
    const cost = Number(stake) || 0, left = Math.max(0, weeklyBudget - spentNow);
    const dLeft = Math.max(0, dailyCapLei(st.settings) - daySpent(st.myTickets, new Date(), weeklyBudget));
    if (weeklyBudget && chosen == null && cost > dLeft && cost <= left && !window.confirm(`Plafonul de azi: mai ai ${dLeft.toLocaleString('ro-RO')} lei din ${dailyCapLei(st.settings).toLocaleString('ro-RO')}, iar biletul costă ${cost.toLocaleString('ro-RO')} lei. L-ai pus totuși?`)) return;
    if (weeklyBudget && cost > left && !window.confirm(`Bugetul săptămânii: mai ai ${left.toLocaleString('ro-RO')} lei din ${weeklyBudget}, iar biletul costă ${cost.toLocaleString('ro-RO')} lei. L-ai pus totuși?`)) return;
    actions.saveTicket({ ...t, id: `${t.id}`, created_by: t.created_by ?? 'robot', followed: true, played_at: new Date().toISOString(), stake_lei: t.created_by === 'user' ? sugg ?? undefined : stake, stake } as Ticket);
    const after = left - cost;
    if (weeklyBudget && after >= 0 && after < weeklyBudget * 0.2) toast.warning(`Pus în „${home}”. Din bugetul săptămânii mai ai ${Math.max(0, after).toLocaleString('ro-RO')} lei.`);
    else toast.success(`Pus în „${home}”. Îl urmăresc și îl decontez singur.`);
  };
  const unplace = () => {
    const mine = getState().myTickets.find((x) => x.played_as === `${t.id}`);
    if (mine && !window.confirm('Ștergi biletul tău, cu cota, miza și meciurile puse de tine?')) return;
    actions.removeTicket(mine ? mine.id : `${t.id}`); toast(`Scos din „${home}”`);
  };
  return { placed, sugg, budget, markPlaced, unplace, copy, share };
}

/** Bilet ca la casa de pariuri: selecțiile sus, perforație, apoi cota totală, șansa și miza. */
/** Bilet pierdut: status „lost” sau (acumulator, nu sistem) cel puțin o selecție pierdută. Ascuns peste tot în afară de Statistici. */
export { isLostTicket } from '@/lib/board';

/** Înainte să-l joci: se mai poate pune întreg și cât plătește acum. Nu sfătuiește după cote scăzute: scăderea mică nu strică biletul. */
function PlayVerdict({ t, now, placed, className }: { t: Ticket; now: number; placed: boolean; className?: string }) {
  if (placed || t.followed || t.created_by === 'user' || (t.status && t.status !== 'pending') || !PLAY_KINDS.has(t.kind)) return null;
  const started = t.legs.some((l) => l.result || (l.kickoff_utc && Date.parse(l.kickoff_utc) <= now));
  const p = t.play;
  if (!started && !p) return null;
  const lei = (x: number) => `${Math.round(2 * x).toLocaleString('ro-RO')} lei`;
  const pc = (x: number) => `${Math.round(x * 100)}%`;
  const less = !!p && p.pays < p.pays_was * 0.9;
  const [tone, Ico, title, text] = started ? ['bg-muted text-muted-foreground', AlertTriangle, 'Nu se mai poate pune întreg', 'Un meci a început deja.'] as const
    : p!.missing ? ['bg-loss text-loss', AlertTriangle, 'Acum nu se poate pune întreg', `${p!.missing === 1 ? 'O selecție nu e' : `${p!.missing} selecții nu sunt`} în oferta Superbet; ${p!.missing === 1 ? 'e marcată' : 'sunt marcate'} mai jos.`] as const
    : p!.unread ? ['bg-muted text-muted-foreground', HelpCircle, 'Verifică cotele pe Superbet', `La ${p!.unread === 1 ? 'un meci' : `${p!.unread} meciuri`} nu avem cota de acum.`] as const
    : less ? ['bg-warn text-warn', AlertTriangle, 'Se poate pune, dar plătește mai puțin', `2 lei aduc ${lei(p!.pays)} în loc de ${lei(p!.pays_was)}${p!.bonus < p!.bonus_was ? `; SuperBonusul a scăzut de la ${pc(p!.bonus_was)} la ${pc(p!.bonus)}` : ''}.`] as const
    : ['bg-win text-win', CheckCircle2, 'Se poate pune acum', `2 lei aduc ${lei(p!.pays)}${p!.bonus ? ', cu SuperBonus' : ''}.`] as const;
  return (
    <div className={cn('flex items-start gap-2 rounded-xl px-3 py-2', tone, className)}>
      <Ico className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p className="min-w-0 text-[12.5px] leading-snug"><b className="block text-[13px]">{title}</b><span className="text-foreground/85">{text}{!started && p?.read_at ? ` Cote citite la ${roTime(p.read_at)}.` : ''}</span></p>
    </div>
  );
}

export function TicketCard({ t, saved, onRemove, compact, play: playMode, stake }: { t: Ticket; /** miza arătată și salvată (lista „Ce joc azi”) */ stake?: number; saved?: boolean; onRemove?: () => void; compact?: boolean; play?: boolean }) {
  // biletul e deja în „Plasate” (apăsat „L-am pus”): butonul devine „Pus”
  const { placed, sugg, budget, markPlaced, unplace, copy, share } = useTicketPlay(t, stake);
  const slip = useStore((s) => s.slip);
  const now = useNow();
  // piramidă pe hârtie (100+): o singură miză, în lei, cea a regulii (2 lei la repornire) — nu „u”, nu buget
  const paperLei = t.kind === 'pyramid' && (t as { paper?: boolean }).paper === true && t.created_by !== 'user' && !t.followed ? Number(t.stake_units) || null : null;
  const [params] = useSearchParams();
  const wanted = params.get('bilet') === String(t.id);
  const [all, setAll] = useState(!compact || wanted);
  const [details, setDetails] = useState(false);
  const tone = statusTone(t.cashout_lei != null ? (isWon(t) ? 'won' : 'void') : t.status);
  const maxLegs = all ? t.legs.length : Math.min(t.legs.length, 3);
  const safe = isSafeTicket(t) && t.created_by !== 'user';
  const ticketPlayable = t.playable === true;
  const isSupersocial = t.kind === 'acca_stil' || t.variant === 'stil_supersocial';
  const negEv = !playMode && t.kind !== 'acca_promo' && t.created_by !== 'user' && !t.followed && t.kind !== 'pyramid' && t.kind !== 'claude' && t.kind !== 'acca_calea' && t.kind !== 'acca_safe'
    && (isSupersocial ? ticketPlayable && (t.informational || (t.ev ?? 0) < 0)
      : t.kind !== 'acca_stil' && t.variant !== 'stil_supersocial' && (t.informational || (t.ev ?? 0) < 0));
  const Icon = t.kind === 'pyramid' ? Triangle : t.created_by === 'user' ? User : safe ? ShieldCheck : TicketIcon;
  const [play, setPlay] = useState(false);
  const open = t.legs.filter((l) => !l.result);
  const oneLeft = t.status === 'pending' && t.kind !== 'pyramid' && t.legs.length >= 3 && open.length === 1 && !t.legs.some((l) => l.result === 'lost') ? open[0] : null;
  // Biletele vechi păstrează eticheta „pe hârtie”; cele noi o elimină doar dacă API-ul le marchează explicit jucabile.
  const exper = !ticketPlayable && !PLAY_KINDS.has(t.kind ?? '') && (t.paper === true || ['acca_test', 'acca_stil', 'acca_mono'].includes(t.kind ?? '') || t.variant === 'stil_supersocial');
  const hasBoost = t.kind !== 'acca_boost' && t.legs.some((l) => l.market === 'boost');
  const chip = t.variant === 't100' || t.variant === 't1000' || t.variant === 't10000' ? (t.bucket ?? '') : t.lottery ? 'Loterie' : t.kind === 'acca_stil' || t.variant === 'stil_supersocial' ? '' : (t.bucket ?? '').replace(/\(vechi\)/i, '').trim();
  const variantNote = !isWeek(t) && t.kind !== 'acca_promo' && t.kind !== 'acca_sa' && t.kind !== 'acca_r2' && t.kind !== 'pyramid' && t.kind !== 'claude' && t.kind !== 'acca_stil' && t.variant !== 'stil_supersocial' && !safe && t.variant_label && t.target_odds && /[a-z0-9]/i.test(t.variant_label) && !t.variant_label.includes('_') ? t.variant_label.replace(/[\s·]+$/, '') : null;
  return (
    <article id={`bilet-${t.id}`} data-product={t.kind === 'pyramid' ? 'pyr' : t.kind === 'acca_corners' ? 'corners' : 'other'} className={cn('card card-hover flex flex-col overflow-hidden scroll-mt-24', wanted && 'bilet-focus', t.status === 'won' && 'border-[hsl(var(--win)/0.5)]', t.status === 'lost' && 'opacity-85')}>
      <header className={cn('flex items-center gap-2.5 px-4 pb-2.5 pt-3.5', t.kind === 'pyramid' ? 'ticket-top-pyr' : safe ? 'ticket-top-safe' : 'ticket-top')}>
        <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ring-1 ring-inset ring-[hsl(var(--glass-border))]', t.kind === 'pyramid' ? 'bg-info text-info' : safe ? 'bg-win text-win' : 'bg-primary/15 text-primary')}><Icon className="h-[18px] w-[18px]" /></span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[16px] font-extrabold leading-tight tracking-[-0.03em]">{ticketTitle(t)}</div>
          {(t.lottery || (!negEv && (t.kind === 'acca_value' || t.kind === 'acca_double') && (t.ev ?? 0) > 0)) && <div className="mt-0.5 flex flex-wrap gap-1">{t.lottery ? <span className="nv-tag">Loterie</span> : <span className="rounded-full bg-win px-2 py-px text-[10px] font-bold uppercase tracking-wider text-win">joacă</span>}</div>}
          {ticketPlayable && t.created_by !== 'user' && <div className="mt-0.5 flex flex-wrap gap-1"><span className="rounded-full bg-win px-2 py-px text-[10px] font-bold uppercase tracking-wider text-win">jucabil</span>{(t.ev ?? 0) < 0 && <span className="rounded-full bg-warn px-2 py-px text-[10px] font-bold uppercase tracking-wider text-warn">miză mică</span>}</div>}
          {oneLeft && <div className="mt-0.5"><span className="rounded-full bg-win px-2 py-px text-[10px] font-bold uppercase tracking-wider text-win">mai lipsește o selecție: {oneLeft.home} – {oneLeft.away}</span></div>}
          {!t.play && t.legs.some((l) => l.unavailable) && <div className="mt-0.5"><span className="rounded-full bg-loss px-2 py-px text-[10px] font-bold uppercase tracking-wider text-loss">o selecție nu se mai poate pune</span></div>}
          {hasBoost && <div className="mt-0.5 flex flex-wrap gap-1">
            {hasBoost && <span className="rounded-full bg-[hsl(var(--glow-3)/0.18)] px-2 py-px text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--glow-3))]">cu cotă mărită</span>}
          </div>}
          <div className="line-clamp-2 text-xs leading-snug text-muted-foreground">{[legSpan(t) ?? (t.date && dayLabel(t.date)), variantNote ?? (chip && !ticketTitle(t).includes(chip) ? chip : null), exper && t.created_by !== 'user' ? 'pe hârtie' : null, `${t.legs.length} ${t.legs.length === 1 ? 'meci' : 'meciuri'}`, t.one_in_n ? `1 din ${t.one_in_n}` : null, t.superbonus ? `SuperBonus ${Math.round(t.superbonus * 100)}%` : null, legTally(t), t.overlap ? `suprapunere cu ${t.overlap} ${t.overlap === 1 ? 'bilet' : 'bilete'}` : null, t.followed && 'jucat de mine'].filter(Boolean).join(' · ')}</div>
          {t.is_new && <div className="mt-0.5"><span className="rounded-full bg-primary px-2 py-px text-[10px] font-bold uppercase tracking-wider text-primary-foreground">NOU</span>{t.recommended && <span className="ml-1 rounded-full bg-win px-2 py-px text-[10px] font-bold uppercase tracking-wider text-win">recomandat</span>}</div>}
        </div>
        <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold', PILL[tone])}>{waitingCorners(t, now) ? (t.legs.some((l) => !l.result && /cornere/i.test(`${l.selection} ${l.label}`)) ? 'Lipsesc cornerele' : 'Nedecontat') : t.cashout_lei != null ? `Retras ${leiTxt(t.cashout_lei)}` : statusText(t.status)}{t.cashout_lei == null && t.status === 'pending' && t.settled_legs && !waitingCorners(t, now) ? ` · ${t.settled_legs}/${t.legs_count ?? t.legs.length}` : ''}</span>
      </header>
      <PlayVerdict t={t} now={now} placed={placed} className="mx-4 mb-2" />
      {(placed || t.followed || t.created_by === 'user') && <LegChangesBox t={t} now={now} className="mx-4 mb-2" />}
      <ValueLine t={t} />
      {overlapWarning(t) ? (
        <p className="mx-4 mb-2 flex items-start gap-1.5 rounded-lg bg-warn/20 px-2.5 py-1.5 text-[11px] font-medium text-warn">
          <AlertTriangle className="mt-px h-3 w-3 shrink-0" aria-hidden />
          <span>{overlapWarning(t)}</span>
        </p>
      ) : null}
      {playMode && (t.kind === 'acca_stil' || t.variant === 'stil_supersocial') && (
        <p className="mx-4 mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground"><AlertTriangle className="h-3 w-3 shrink-0 text-warn" aria-hidden />O selecție ratată pierde biletul. Hârtie, miză {String(t.stake ?? 0.05).replace('.', ',')} unități.</p>
      )}
      {playMode && t.kind !== 'acca_stil' && t.variant !== 'stil_supersocial' && (t.ev ?? 0) <= 0 && (
        <p className="mx-4 mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground"><AlertTriangle className="h-3 w-3 shrink-0 text-warn" aria-hidden />Casa rămâne în avantaj: miză mică</p>
      )}
      {t.kind === 'acca_calea' && t.p_ticket ? (
        <p className="mx-4 mb-1 flex items-start gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1.5 text-[11px] font-medium">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
          <span><b>{(t as { calea_tier_label?: string }).calea_tier_label ?? 'Calea 100+'} · șansă onestă ~{(t.p_ticket * 100).toFixed(2)}% (1 din {Math.round(1 / t.p_ticket)}).</b> Miză {Math.round((Number(t.stake_units ?? t.stake) || 0.1) * 10)} lei; reguli înghețate, bilanț separat pe trepte.</span>
        </p>
      ) : null}
      {isWeek(t) && t.status === 'pending' && t.p_ticket ? (
        <p className="mx-4 mb-1 rounded-lg bg-primary/10 px-3 py-2 text-[12.5px] leading-snug">
          {!t.play && <><b>2 lei aduc {Math.round(2 * paid(t)).toLocaleString('ro-RO')} lei</b> dacă intră tot{t.superbonus ? ', cu SuperBonus' : ''}. </>}Intră cam 1 din {Math.round(1 / t.p_ticket).toLocaleString('ro-RO')} de astfel de bilete.
        </p>
      ) : t.kind === 'claude' && t.status === 'pending' && t.p_ticket ? (
        <p className="mx-4 mb-1 flex items-start gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1.5 text-[11px] font-medium">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
          <span><b>Intră cam 1 din {Math.round(1 / t.p_ticket).toLocaleString('ro-RO')}.</b> Pe termen lung tot casa câștigă: miză mică.</span>
        </p>
      ) : null}
      {!!t.no_data?.length && (
        <p className="mx-4 mb-1 rounded-lg bg-warn/15 px-2.5 py-1.5 text-[11px] font-medium text-warn">
          Fără date: {t.legs.filter((l) => t.no_data!.includes(l.match_id)).map((l) => `${l.home} – ${l.away}`).join(', ')}. Nicio sursă n-a publicat statisticile meciului nici după 3 zile, așa că selecția e anulată aici (cota 1). Verifică rezultatul real pe Superbet.
        </p>
      )}
      {t.stuck_reason && (
        <p className="mx-4 mb-1 rounded-lg bg-loss/15 px-2.5 py-1.5 text-[11px] font-medium text-loss">Nedecontat: {t.stuck_reason}</p>
      )}
      {negEv && !isFunTicket(t) && (
        <p className="mx-4 mb-1 flex items-start gap-1.5 rounded-lg bg-warn px-2.5 py-1.5 text-[11px] font-medium text-warn">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
          <span><b>Informativ.</b> Cotele nu acoperă marja casei: miză mică sau deloc.</span>
        </p>
      )}

      <ul className="px-4">
        {t.legs.slice(0, maxLegs).map((l, i) => (
          <Fragment key={`${l.match_id}-${i}`}>
          {isWeek(t) && legDay(l) !== legDay(t.legs[i - 1]) && <li className="nv-day-sep"><b>{dayLabel(legDay(l))}</b><span className="num">{t.legs.filter((x) => legDay(x) === legDay(l)).length} {t.legs.filter((x) => legDay(x) === legDay(l)).length === 1 ? 'meci' : 'meciuri'}</span></li>}
          <li className="flex items-center gap-3 border-t border-dashed py-2.5 first:border-t-0">
            <LegIcon r={l.result} />
            <div className="min-w-0 flex-1">
              <div className="break-words text-[15px] font-extrabold leading-tight">{plainPick(l.market, l.line, l.selection, l.label)}
                {l.is_weakest && <span className="ml-1.5 inline-block rounded-full bg-warn px-1.5 py-px align-middle text-[10px] font-bold uppercase tracking-wider text-warn">cel mai slab</span>}
                {l.steam && <span className="ml-1.5 inline-block rounded-full bg-primary/15 px-1.5 py-px align-middle text-[10px] font-bold uppercase tracking-wider text-primary">steam</span>}
                {l.market === 'boost' && t.kind !== 'acca_boost' && <span className="ml-1.5 inline-block rounded-full bg-[hsl(var(--glow-3)/0.18)] px-1.5 py-px align-middle text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--glow-3))]">cotă mărită</span>}</div>
              <Link to={`/meci/${l.match_id}?zi=${l.kickoff_utc ? roDay(l.kickoff_utc) : ''}`} className="mt-0.5 block break-words text-[13px] leading-snug text-foreground/85 hover:text-primary">
                {l.home} – {l.away}{l.score ? <b className="num ml-1">{l.score}</b> : null}{l.sa_saved ? <span className="ml-1 text-win">· a condus cu 2 goluri</span> : null}
              </Link>
              <div className="num mt-0.5 text-[11px] font-medium text-muted-foreground">{roKickoff(l.kickoff_utc)}{l.absences ? ` · absenți ${l.absences.home}–${l.absences.away}` : ''}</div>
              <AlsoBy t={t} l={l} />
              {l.reasons?.[0] && t.kind === 'claude' ? <div className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{l.reasons.slice(0, 2).join(' · ')}</div> : null}
              {l.unavailable && <div className="mt-0.5 text-[11px] font-bold text-loss">Nu se mai poate pune pe Superbet acum</div>}
              {!l.unavailable && l.odds_now ? <div className="mt-0.5 text-[11px] font-bold text-warn">Cota pe Superbet acum: {fo(l.odds_now)}</div> : null}
              {!l.result && l.super_cota ? <div className="mt-0.5 text-[11px] font-bold text-win">Joacă-l ca Super Cotă: {fo(l.super_cota)} în loc de {fo(l.odds)}</div> : null}
              <div className={cn('mt-0.5 flex-wrap items-center gap-x-3', details ? 'flex' : 'hidden')}>
                {(l.superbet_url || l.sb_event_id) && <SuperbetLink url={legWebUrl(l)} eventId={l.sb_event_id} bets={legRefs(l)} className="inline-flex min-h-8 items-center gap-1 text-[11px] font-semibold text-primary" />}
                {!l.result && t.status === 'pending' && (!l.kickoff_utc || Date.parse(l.kickoff_utc) > now) && (() => {
                  const on = slip.some((x) => x.match_id === l.match_id && x.market === l.market && x.line === l.line && x.selection === l.selection);
                  return (
                    <button type="button" className={cn('inline-flex min-h-8 items-center gap-1 text-[11px] font-semibold', on ? 'text-win' : 'text-muted-foreground hover:text-primary')}
                      aria-pressed={on} onClick={() => { actions.toggleSlip({ ...l, result: null, score: null, odds: l.odds_now ?? l.odds }); toast(on ? 'Scos de pe biletul meu' : 'Adăugat pe biletul meu'); }}>
                      {on ? <><CheckCircle2 className="h-3 w-3" />Pe biletul meu</> : <><Plus className="h-3 w-3" />Biletul meu</>}
                    </button>
                  );
                })()}
              </div>
            </div>
            <span className="flex shrink-0 flex-col items-end gap-1">
              <span className="odd-chip">{fo(l.odds)}</span>
              {l.odds_source !== 'superbet' && <BookmakerTag source={l.odds_source} />}
            </span>
          </li>
          </Fragment>
        ))}
      </ul>
      {t.legs.length > 3 && (
        <button className="mx-4 mb-1 flex min-h-[36px] items-center justify-center gap-1 rounded-lg text-xs font-semibold text-primary hover:bg-accent/50" onClick={() => setAll(!all)}>
          {all ? <><ChevronUp className="h-3.5 w-3.5" />Arată mai puține</> : <><ChevronDown className="h-3.5 w-3.5" />Încă {t.legs.length - 3} {t.legs.length - 3 === 1 ? 'meci' : 'meciuri'}</>}
        </button>
      )}
      <LastLegBox t={t} className="mx-4 mb-3" />
      <InsurePanel t={t} />
      <FunBanner t={t} />

      <div className="perforation my-2" aria-hidden />

      <div className="slip-sum mx-3 mb-3 grid grid-cols-[1.2fr_1fr_1fr] overflow-hidden rounded-2xl">
        <div className="slip-odds px-3 py-2.5">
          <div className="text-[10px] font-extrabold uppercase tracking-wider text-primary-foreground/75">Cotă</div>
          <div className="big-num text-[30px] leading-none text-primary-foreground">{fo(settledOdds(t) ?? t.total_odds)}</div>
          {settledOdds(t) != null && <div className="text-[10px] text-primary-foreground/75">recalculată · era <s>{fo(t.total_odds)}</s></div>}
          {t.repriced && t.total_odds_published ? <div className="text-[10px] text-primary-foreground/75">publicat {fo(t.total_odds_published)}</div> : null}
          {t.clv != null && <ClvChip clv={t.clv} />}
        </div>
        <div className="flex flex-col items-center justify-center px-1.5 py-2 text-center">
          <div className="flex items-center text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Șansă estimată<InfoTip text={HELP.prudent} label="Ce înseamnă șansa biletului?" /></div>
          <div className="num text-[18px] font-extrabold leading-tight">{t.p_ticket != null && t.p_ticket > 0 && t.p_ticket < 0.001 ? `1/${Math.round(1 / t.p_ticket).toLocaleString('ro-RO')}` : pct(t.p_ticket, (t.p_ticket ?? 1) < 0.1 ? 1 : 0)}</div>
          <McRange t={t} />
        </div>
        <div className="flex flex-col items-center justify-center px-1.5 py-2 text-center">
          <div className="flex items-center text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Miză<InfoTip text={HELP.stake} label="Ce înseamnă miza sugerată?" /></div>
          {paperLei != null
            ? <><div className="num text-[18px] font-extrabold leading-tight">{paperLei.toLocaleString('ro-RO')}<span className="text-[11px]"> lei</span></div><div className="text-[10px] text-muted-foreground">pe hârtie</div></>
            : t.created_by === 'user' || t.followed
            ? <div className="num text-[18px] font-extrabold leading-tight">{t.stake ? <>{Number(t.stake).toLocaleString('ro-RO')}<span className="text-[11px]"> lei</span></> : t.stake_units ? `${t.stake_units}u` : '—'}</div>
            : <div className="num text-[18px] font-extrabold leading-tight">{sugg && !negEv ? <span className="text-primary">{sugg.toLocaleString('ro-RO')}<span className="text-[11px]"> lei</span></span> : t.stake_units ? `${t.stake_units}u` : '—'}</div>}
          {paperLei != null ? null : t.cashout_lei != null ? <div className="text-[11px] font-semibold text-win">retras {leiTxt(t.cashout_lei)}</div>
            : (t.created_by === 'user' || t.followed) && t.stake ? <div className="text-[10px] text-muted-foreground">dacă iese {(t.stake * t.total_odds).toLocaleString('ro-RO', { maximumFractionDigits: 2 })} lei</div>
            : negEv ? <div className="text-[10px] text-muted-foreground">informativ</div>
            : placed && sugg ? <div className="text-[10px] text-muted-foreground">miza mea</div>
            : sugg ? <div className="stake-chip mt-0.5" title={budget > 0 ? 'din bugetul săptămânii' : `${((stakePct(t) ?? 0) * 100).toLocaleString('ro-RO')}% din bancă`}>sugerat</div>
            : t.stake_units ? <div className="text-[10px] text-muted-foreground">din bancă</div> : null}
        </div>
      </div>


      {details && (
        <div className="space-y-1 border-t bg-[hsl(var(--elevated))] px-4 py-2.5 text-xs text-muted-foreground">
          {t.generated_label && <p>Bilet {t.generated_label}.</p>}
          {t.reasons?.map((r) => <p key={r}>{r}</p>)}
          {t.legs.filter((l) => l.reasons?.length).map((l, i) => <p key={i}><b className="text-foreground">{plainPick(l.market, l.line, l.selection, l.label)}</b> ({l.home} – {l.away}): {l.reasons!.slice(0, 2).join(' · ')}</p>)}
        </div>
      )}

      <PlayedAsButton t={t} className="mx-3 mb-2" />
      <footer className="mt-auto flex items-center gap-1 px-3 pb-3">
        <button className="slip-ico" aria-expanded={details} aria-label={details ? 'Ascunde detaliile' : 'Detalii și linkuri pe fiecare meci'} onClick={() => setDetails(!details)}><HelpCircle className="h-4 w-4" /></button>
        <button className="slip-ico" onClick={copy} aria-label="Copiază biletul ca text"><Copy className="h-4 w-4" /></button>
        <button className="slip-ico" onClick={() => void share()} aria-label="Partajează biletul ca imagine"><Share2 className="h-4 w-4" /></button>
        {onRemove && <button className="slip-ico" onClick={onRemove} aria-label="Șterge biletul"><Trash2 className="h-4 w-4" /></button>}
        <div className="ml-auto flex gap-1.5">
          {t.status === 'pending' && t.legs.some((l) => l.sb_event_id) && <button className="btn h-10 rounded-xl px-3" onClick={() => setPlay(true)}>Superbet</button>}
          {!saved && ((t.paper || t.experimental || t.kind === 'acca_manus') && t.created_by !== 'user' ? (
            placed ? (
              <button className="btn h-10 gap-1 rounded-xl border-[hsl(var(--win))] px-3 text-win" title="E în „Plasate”. Atinge ca să-l scoți."
                onClick={unplace}><CheckCircle2 className="h-4 w-4" />Pus</button>
            ) : t.status === 'pending' ? (
              <button className="btn btn-primary h-10 rounded-xl px-3" title="Trece biletul în „Plasate”. Pariul nu se trimite automat la Superbet."
                onClick={() => void markPlaced()}>L-am pus</button>
            ) : <span className="inline-flex h-10 items-center rounded-xl bg-warn px-3 text-xs font-bold text-warn">Pe hârtie</span>
          ) : placed ? (
            <button className="btn h-10 gap-1 rounded-xl border-[hsl(var(--win))] px-3 text-win" title="E în „Plasate”. Atinge ca să-l scoți."
              onClick={unplace}><CheckCircle2 className="h-4 w-4" />Pus</button>
          ) : t.status && t.status !== 'pending' ? null : (
            <button className="btn btn-primary h-10 rounded-xl px-3" title="Adaugă biletul la „Plasate” (cu miza ta)." onClick={() => void markPlaced()}>L-am pus</button>
          ))}
        </div>
      </footer>
      {play && <PlayOnSuperbet t={t} open={play} onClose={() => setPlay(false)} />}
    </article>
  );
}

/** Eticheta scurtă a unei trepte de cotă: s10 → „~10”, s5000 → „~5.000”. */
export function tierLabel(t: Ticket): string {
  const n = Number(String(t.variant ?? '').replace(/^s/, '')) || t.target_odds || Math.round(t.total_odds);
  return `~${Number(n).toLocaleString('ro-RO')}`;
}

type LegState = 'won' | 'lost' | 'void' | 'live' | 'open';
function legState(l: Ticket['legs'][number], now: number): LegState {
  const r = l.result;
  if (r === 'won' || r === 'half_won') return 'won';
  if (r === 'lost' || r === 'half_lost') return 'lost';
  if (r === 'void') return 'void';
  const ko = l.kickoff_utc ? Date.parse(l.kickoff_utc) : NaN;
  return ko <= now && ko > now - 72 * 3600_000 ? 'live' : 'open'; // după 3 zile fără rezultat nu se mai joacă
}

const GEN_FMT = new Intl.DateTimeFormat('ro-RO', { timeZone: 'Europe/Bucharest', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** „Generat vin. 20 nov., 00:36” — când a făcut Robotul biletul (ora României). */
function genAt(t: Ticket): string | null {
  if (!t.created_at) return null;
  const d = new Date(t.created_at);
  return Number.isNaN(d.getTime()) ? null : `Generat ${GEN_FMT.format(d)}`;
}

/** Selecțiile unui bilet: câte au intrat, câte au pierdut, câte se joacă acum, câte urmează și următorul start. */
export function legProgress(t: Ticket, now: number) {
  const st = t.legs.map((l) => legState(l, now));
  const next = t.legs.filter((l) => !l.result && l.kickoff_utc && Date.parse(l.kickoff_utc) > now).map((l) => l.kickoff_utc!).sort()[0] ?? null;
  return { st, won: st.filter((x) => x === 'won').length, lost: st.filter((x) => x === 'lost').length, live: st.filter((x) => x === 'live').length,
    open: st.filter((x) => x === 'open').length, next };
}

const SEG: Record<LegState, string> = { won: 'bg-[hsl(var(--win))]', lost: 'bg-[hsl(var(--loss))]', void: 'bg-[hsl(var(--warn))]', live: 'bg-primary animate-pulse', open: 'bg-muted-foreground/25' };

/** Bara cu o bucată pe selecție: verde intrată, roșu pierdută, albastru pulsând în joc, gri urmează. */
export function LegBar({ st, className }: { st: LegState[]; className?: string }) {
  return (
    <div className={cn('flex h-1.5 w-full gap-[2px]', className)} aria-hidden>
      {st.map((x, i) => <span key={i} className={cn('h-full min-w-0 flex-1 rounded-full', SEG[x])} />)}
    </div>
  );
}

function statusLabel(t: Ticket, live: number, now = Date.now()): { text: string; tone: string } {
  if (t.cashout_lei != null) return { text: `Retras ${leiTxt(t.cashout_lei)}`, tone: isWon(t) ? PILL.win : PILL.warn };
  if (t.status === 'won') return { text: 'Câștigat', tone: PILL.win };
  if (t.status === 'lost' || t.legs.some((l) => l.result === 'lost')) return { text: 'Pierdut', tone: PILL.loss };
  if (t.status === 'void') return { text: 'Anulat', tone: PILL.warn };
  if (t.legs.length && t.legs.every((l) => l.result || (!!l.kickoff_utc && Date.parse(l.kickoff_utc) < now - 72 * 3600_000))) return { text: 'Fără rezultat', tone: PILL.pending };
  if (live || t.legs.some((l) => l.result || (l.kickoff_utc && Date.parse(l.kickoff_utc) <= now))) return { text: 'În joc', tone: 'bg-primary/15 text-primary' };
  return { text: 'Neînceput', tone: PILL.pending };
}

/** Biletul zilei, mare: cotă, șansă, miză sugerată, fiecare meci cu ora și cota, un buton „Deschide pe Superbet”. */
export function HeroTicket({ t, eyebrow, stake, odd }: { t: Ticket; eyebrow?: string; stake?: number | null; odd?: number }) {
  const myOdd = odd != null && odd !== t.total_odds ? odd : null;  // cota la care am pus eu, dacă s-a schimbat
  const now = useNow();
  const { placed, sugg, markPlaced, unplace, copy, share } = useTicketPlay(t, stake == null ? undefined : Math.round(stake * 100) / 100);
  const [play, setPlay] = useState(false);
  const [params] = useSearchParams();
  const wanted = params.get('bilet') === String(t.id);
  const pr = legProgress(t, now);
  const s = statusLabel(t, pr.live, now);
  const pending = t.status === 'pending' && !pr.lost;
  const kicks = t.legs.map((l) => l.kickoff_utc).filter((k): k is string => !!k).sort();
  const p = t.p_ticket ?? null;
  const oneIn = t.one_in_n ?? (p ? Math.max(1, Math.round(1 / p)) : null);
  const pyr = t.kind === 'pyramid';
  return (
    <article id={`bilet-${t.id}`} className={cn('hero-ticket card relative flex scroll-mt-24 flex-col overflow-hidden', wanted && 'bilet-focus', t.status === 'won' && 'border-[hsl(var(--win)/0.6)]')}>
      <div className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-primary/20 to-transparent" aria-hidden />
      <header className="relative flex items-start justify-between gap-3 px-4 pt-4">
        <div className="min-w-0">
          <div className="eyebrow">{eyebrow ?? (pyr ? 'Treapta de azi' : `Biletul zilei · cotă ${tierLabel(t)}`)}</div>
          <div className="mt-1 text-[13px] font-semibold text-muted-foreground">
            {t.legs.length} {t.legs.length === 1 ? 'meci' : 'meciuri'}{kicks.length ? ` · ${roTime(kicks[0])}${kicks.length > 1 && roTime(kicks[kicks.length - 1]) !== roTime(kicks[0]) ? `–${roTime(kicks[kicks.length - 1])}` : ''}` : ''}{t.superbonus ? ` · SuperBonus ${Math.round(t.superbonus * 100)}%` : ''}
          </div>
        </div>
        <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold', s.tone)}>{s.text}{pr.won || pr.lost ? ` · ${pr.won}/${t.legs.length}` : ''}</span>
      </header>
      <div className="relative mx-4 mt-3 grid grid-cols-3 gap-2">
        <div className="slip-odds col-span-1 rounded-2xl px-3 py-2.5">
          <div className="text-[10px] font-extrabold uppercase tracking-wider text-primary-foreground/75">Cotă</div>
          <div className="big-num text-[30px] leading-none text-primary-foreground">{fo(myOdd ?? settledOdds(t) ?? t.total_odds)}</div>
          {myOdd != null ? <div className="text-[10px] text-primary-foreground/75">cota ta · robot {fo(t.total_odds)}</div> : settledOdds(t) != null && <div className="text-[10px] text-primary-foreground/75">recalculată · era <s>{fo(t.total_odds)}</s></div>}
        </div>
        <div className="rounded-2xl bg-[hsl(var(--elevated))] px-2.5 py-2.5">
          <div className="flex items-center text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Șansă estimată<InfoTip text={HELP.prudent} label="Ce înseamnă șansa biletului?" /></div>
          <div className="num text-[20px] font-extrabold leading-tight">{pct(p, (p ?? 1) < 0.1 ? 1 : 0)}</div>
          {oneIn != null && oneIn > 1 && <div className="text-[10px] text-muted-foreground">cam 1 din {oneIn}</div>}
          <McRange t={t} />
        </div>
        <div className="rounded-2xl bg-[hsl(var(--elevated))] px-2.5 py-2.5">
          <div className="flex items-center text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Miză<InfoTip text={HELP.stake} label="Ce înseamnă miza sugerată?" /></div>
          {(() => {
            const st = stake != null ? Math.round(stake * 100) / 100 : t.followed || t.created_by === 'user' ? Number(t.stake) || sugg : sugg;
            return st ? <><div className="num text-[20px] font-extrabold leading-tight text-primary">{st.toLocaleString('ro-RO')}<span className="text-[11px]"> lei</span></div>
              <div className="text-[10px] text-muted-foreground">iese {(st * (myOdd ?? t.total_odds)).toLocaleString('ro-RO', { maximumFractionDigits: stake != null ? 2 : 0 })} lei</div></>
              : <div className="num text-[20px] font-extrabold leading-tight">—</div>;
          })()}
        </div>
      </div>
      <PlayVerdict t={t} now={now} placed={placed} className="relative mx-4 mt-3" />
      {(placed || t.followed || t.created_by === 'user') && <LegChangesBox t={t} now={now} className="relative mx-4 mt-3" />}
      <LastLegBox t={t} className="relative mx-4 mt-3" />
      <div className="relative mt-3"><ValueLine t={t} /></div>
      <LegBar st={pr.st} className="relative mx-4 mt-3 w-auto" />
      <ol className="relative mt-1 px-4">
        {t.legs.map((l, i) => {
          const ls = pr.st[i];
          return (
            <li key={`${l.match_id}-${i}`} className="flex items-center gap-3 border-t border-dashed py-2.5 first:border-t-0">
              <div className="flex w-12 shrink-0 flex-col items-center">
                <span className={cn('num text-[15px] font-extrabold leading-none', ls === 'live' && 'text-primary')}>{roTime(l.kickoff_utc)}</span>
                <span className="mt-1 text-[9px] font-bold uppercase tracking-wider text-muted-foreground">{ls === 'live' ? 'în joc' : l.kickoff_utc ? dayLabel(roDay(l.kickoff_utc)) : ''}</span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="break-words text-[15px] font-extrabold leading-tight">{plainPick(l.market, l.line, l.selection, l.label)}</div>
                <Link to={`/meci/${l.match_id}?zi=${l.kickoff_utc ? roDay(l.kickoff_utc) : ''}`} className="mt-0.5 block break-words text-[13px] leading-snug text-foreground/85 hover:text-primary">
                  {l.home} – {l.away}{l.score ? <b className="num ml-1">{l.score}</b> : null}{l.sa_saved ? <span className="ml-1 text-win">· a condus cu 2 goluri</span> : null}
                </Link>
                {l.league && <div className="truncate text-[11px] text-muted-foreground">{l.league}</div>}
                <AlsoBy t={t} l={l} />
                {l.unavailable && <div className="text-[11px] font-bold text-loss">Nu se mai poate pune pe Superbet acum</div>}
                {!l.unavailable && l.odds_now ? <div className="text-[11px] font-bold text-warn">Cota acum: {fo(l.odds_now)}</div> : null}
              </div>
              <span className="flex shrink-0 items-center gap-2">
                <span className="odd-chip">{fo(l.odds)}</span>
                <LegIcon r={l.result} />
              </span>
            </li>
          );
        })}
      </ol>
      {pending && !pyr && p != null && p < 0.2 && (
        <p className="mx-4 mb-1 rounded-xl bg-[hsl(var(--elevated))] px-3 py-2 text-[11px] leading-snug text-muted-foreground">
          Joacă doar miza sugerată și nu dubla după o pierdere.{genAt(t) ? ` ${genAt(t)}.` : ''}
        </p>
      )}
      <footer className="mt-2 space-y-2 px-4 pb-4">
        <PlayedAsButton t={t} />
        {pending && t.legs.some((l) => l.sb_event_id) && (
          <button type="button" className="btn btn-primary h-12 w-full rounded-2xl text-[15px] font-extrabold" onClick={() => setPlay(true)}>
            <ExternalLink className="h-4 w-4" />Deschide pe Superbet
          </button>
        )}
        <div className="grid grid-cols-3 gap-2">
          <button type="button" className="btn h-10 rounded-xl px-2 text-xs" onClick={copy}><Copy className="h-4 w-4" />Copiază</button>
          <button type="button" className="btn h-10 rounded-xl px-2 text-xs" onClick={() => void share()}><Share2 className="h-4 w-4" />Imagine</button>
          {placed
            ? <button type="button" className="btn h-10 rounded-xl border-[hsl(var(--win))] px-2 text-xs text-win" title="E în „Plasate”. Atinge ca să-l scoți." onClick={unplace}><CheckCircle2 className="h-4 w-4" />Pus</button>
            : pending ? <button type="button" className="btn h-10 rounded-xl px-2 text-xs" title="Adaugă biletul la „Plasate” (cu miza sugerată)." onClick={() => void markPlaced()}><Plus className="h-4 w-4" />L-am pus</button>
            : <span className="inline-flex h-10 items-center justify-center rounded-xl bg-muted text-xs font-bold text-muted-foreground">{statusText(t.status)}</span>}
        </div>
      </footer>
      {play && <PlayOnSuperbet t={t} open={play} onClose={() => setPlay(false)} />}
    </article>
  );
}

const RC = 2 * Math.PI * 23;
const SEGC: Record<LegState, string> = { won: 'var(--win)', lost: 'var(--loss)', void: 'var(--warn)', live: 'var(--primary)', open: 'var(--acc) / 0.3' };
/** Inelul biletului: o bucată pe meci (verde intrat, roșu pierdut). În mijloc: câte meciuri are sau câte au intrat. */
function LegRing({ st, n, won, started, done }: { st: LegState[]; n: number; won: number; started: boolean; /** câștigat */ done: boolean }) {
  const k = st.length || 1, gap = k > 1 ? (k > 16 ? 1.8 : 2.8) : 0, len = RC / k - gap;
  return (
    <span className="pk-chance tk-chance">
      <span className="pk-ring">
        <svg viewBox="0 0 54 54" aria-hidden>{(st.length ? st : (['open'] as LegState[])).map((x, i) => (
          <circle key={i} className={cn('seg', x === 'live' && 'animate-pulse')} cx="27" cy="27" r="23" style={{ stroke: `hsl(${done ? 'var(--win)' : SEGC[x]})` }} strokeDasharray={`${len} ${RC - len}`} strokeDashoffset={-i * (len + gap)} />
        ))}</svg>
        <span className={cn('num', started && won > 9 && 'is-tight')}>{started && st.length ? <>{won}<small>/{n}</small></> : n}</span>
      </span>
      <small>{started && st.length ? 'intrate' : n === 1 ? 'meci' : 'meciuri'}</small>
    </span>
  );
}

const oneOf = (p: number) => `iese 1 din ${Math.max(1, Math.round(1 / p)).toLocaleString('ro-RO')}`;

/** Un bilet din listă, același peste tot: stă în `TicketList`, fără cardul lui. `spot` = cardul mare din capul listei. La atingere se deschide biletul întreg. */
export function TicketRow({ t, title, hero, rank, near, spot }: { t: Ticket; /** pierdut la limită: meciurile care l-au stricat */ near?: ReactNode; title?: string; /** la deschidere: biletul mare al zilei */ hero?: boolean; /** locul în top */ rank?: number; spot?: boolean }) {
  const now = useNow();
  const [params] = useSearchParams();
  const wanted = params.get('bilet') === String(t.id);
  const [open, setOpen] = useState(wanted);
  const [play, setPlay] = useState(false);
  // link către bilet când pagina e deja deschisă: se deschide și atunci
  const [asked, setAsked] = useState(wanted);
  if (asked !== wanted) { setAsked(wanted); if (wanted) setOpen(true); }
  const pr = legProgress(t, now);
  const s = statusLabel(t, pr.live, now);
  const placed = useStore((st) => st.myTickets.some((x) => `${x.id}` === `${t.id}` || x.played_as === `${t.id}`));
  const lost = t.status !== 'won' && (t.status === 'lost' || pr.lost > 0);
  const started = pr.won + pr.lost + pr.live > 0 || (!!t.status && t.status !== 'pending');
  const p = t.p_mc ?? t.p_ticket;
  const n = t.legs.length || t.legs_count || 0;
  const val = started || lost || t.cashout_lei != null ? null : ticketValue(t);
  const fresh = !started && !lost && !!pr.next;
  if (open) return (
    <div className="tk-open">
      {hero ? <HeroTicket t={t} eyebrow={title} /> : <TicketCard t={t} compact />}
      <button type="button" className="flex min-h-11 w-full items-center justify-center gap-1 text-[14px] font-semibold text-primary" onClick={() => setOpen(false)}><ChevronUp className="h-4 w-4" />Restrânge</button>
    </div>
  );
  const name = title ?? ticketTitle(t);
  // cât n-a început: când începe, nu când a fost făcut
  const when = fresh ? `${dayLabel(roDay(pr.next!))} de la ${roTime(pr.next)}` : t.date ? dayLabel(t.date) : null;
  const chance = (!t.status || t.status === 'pending') && !lost && t.cashout_lei == null && p ? oneOf(p) : null;
  const back = val != null ? `la 100 de lei se întorc ~${Math.round(val * 100)}` : null;
  const style = { '--acc': `var(--${SECTIONS.find((x) => x.match(t))?.tone ?? 'primary'})` } as CSSProperties;
  const ring = <LegRing st={pr.st} n={n} won={pr.won} started={started} done={isWon(t)} />;
  const cota = fo(settledOdds(t) ?? t.total_odds);

  if (spot) {
    const legs = [...t.legs].sort((a, b) => (a.kickoff_utc ?? '').localeCompare(b.kickoff_utc ?? ''));
    const more = legs.length - 3;
    return (
      <article id={`bilet-${t.id}`} className="tp-spot scroll-mt-24" style={style}>
        <div className="tp-spot-head"><span className="tp-first">{name}</span><b className="min-w-0 truncate">{when}</b>{placed && <CheckCircle2 className="ml-auto h-5 w-5 shrink-0 text-win" aria-label="E în „Plasate”" />}</div>
        <button type="button" className="tp-spot-body text-left" aria-expanded={false} onClick={() => setOpen(true)}>
          <span className="min-w-0 flex-1">
            <b className="tk-odds"><span className="num">{cota}</span><small>cotă</small></b>
            <span className="tk-why">{chance && <b>{chance[0].toUpperCase() + chance.slice(1)}</b>}{back && <span>{back[0].toUpperCase() + back.slice(1)}</span>}</span>
          </span>
          {ring}
        </button>
        <ul className="tk-legs">
          {legs.slice(0, 3).map((l, i) => <li key={`${l.match_id}-${i}`}><span className="num">{roTime(l.kickoff_utc)}{l.kickoff_utc && roDay(l.kickoff_utc) !== roDay(new Date(now).toISOString()) && <small>{dayLabel(roDay(l.kickoff_utc))}</small>}</span><span><b>{l.market === '1x2' && l.selection === 'HOME' ? `Câștigă ${l.home}` : l.market === '1x2' && l.selection === 'AWAY' ? `Câștigă ${l.away}` : plainPick(l.market, l.line, l.selection, l.label)}</b><small>{l.home} – {l.away}</small></span><span className="num">{fo(l.odds)}</span></li>)}
        </ul>
        {t.legs.some((l) => l.sb_event_id) && <button type="button" className="tp-cta" onClick={() => setPlay(true)}><span><ExternalLink aria-hidden />Deschide pe Superbet</span></button>}
        <button type="button" className="pk-link" onClick={() => setOpen(true)}>{more > 0 ? `Tot biletul, încă ${more} ${more === 1 ? 'meci' : 'meciuri'}` : 'Tot biletul'}<ChevronRight className="h-4 w-4" /></button>
        {play && <PlayOnSuperbet t={t} open={play} onClose={() => setPlay(false)} />}
      </article>
    );
  }
  const tone = t.status === 'won' ? 'text-win' : lost ? 'text-loss' : 'text-info';
  const state = started && !near && t.cashout_lei == null ? s.text : null;
  const line = [when?.replace(' de la', ','), started ? null : chance].filter(Boolean) as string[];
  const sub = [rank != null ? `Nr. ${rank}` : null, t.cashout_lei != null ? `retras ${leiTxt(t.cashout_lei)}` : null, started ? chance : null, back,
    lost && !near && pr.lost ? `${pr.lost} ${pr.lost === 1 ? 'meci pierdut' : 'meciuri pierdute'}` : null,
    t.status === 'won' && settledOdds(t) != null ? `cota redusă de la ${fo(t.total_odds)}` : null].filter(Boolean) as string[];
  return (
    <button type="button" id={`bilet-${t.id}`} onClick={() => setOpen(true)} aria-expanded={false} style={style}
      className={cn('tk-row scroll-mt-24', wanted && 'bilet-focus', isWon(t) && 'is-won', lost && !isWon(t) && !near && 'is-lost')}>
      <span className="flex w-full items-center gap-3">
        {ring}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <b className="tk-t">{name}</b>
            {placed && <CheckCircle2 className="h-4 w-4 shrink-0 text-win" aria-label="E în „Plasate”" />}
          </span>
          <span className="tk-m">{state && <><b className={tone}>{state}</b>{line.length > 0 && ' · '}</>}{line.map((m, i) => <Fragment key={m}><span>{m}{i < line.length - 1 && ' ·'}</span> </Fragment>)}</span>
          {sub.length > 0 && <span className="tk-s">{sub.join(' · ')}</span>}
        </span>
        <span className="pk-odd tk-odd"><span className="num">{cota}</span><small>cotă</small></span>
      </span>
      {near && <span className="tk-near">{near}</span>}
    </button>
  );
}

/** Panoul cu bilete; cu `spot`, primul bilet care se mai poate pune stă în cardul mare. */
export function TicketList({ list, title, hero, spot }: { list: Ticket[]; title?: (t: Ticket, i: number) => string | undefined; hero?: boolean; spot?: boolean }) {
  const now = useNow();
  const first = spot ? list.find((t) => (!t.status || t.status === 'pending') && t.legs.length > 0 && !t.play?.missing && !t.legs.some((l) => l.result || (l.kickoff_utc && Date.parse(l.kickoff_utc) <= now))) : undefined;
  const rest = list.filter((t) => t !== first);
  const row = (t: Ticket, big?: boolean) => <TicketRow key={String(t.id)} t={t} hero={hero} spot={big} title={title?.(t, list.indexOf(t))} />;
  return <>{first && row(first, true)}{rest.length > 0 && <div className="tp-list tk-list">{rest.map((t) => row(t))}</div>}</>;
}
