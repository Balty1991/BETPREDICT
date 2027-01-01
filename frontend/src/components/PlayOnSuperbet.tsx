import { useEffect, useState, type MouseEvent } from 'react';
import { CheckCircle2, Circle, ExternalLink, HelpCircle, Loader2, AlertTriangle } from 'lucide-react';
import { Sheet } from './kit';
import type { Ticket, TicketLeg } from '@/lib/types';
import { getJSON } from '@/lib/fetcher';
import { plainPick } from '@/lib/markets';
import { odds as fo, roKickoff } from '@/lib/format';
import { canOpenSuperbetApp, getSbMode } from '@/lib/native';
import { betslipAppLink, eventAppLink, openSuperbet, pickRef, resolveOdd, type SbResolved, type SbBetRef } from '@/lib/superbet';
import { cn } from '@/lib/utils';

type R = SbResolved | null | undefined;
const slug = (x: string) => (x || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^ -~]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/** URL-ul real al meciului (slug + id, ca în publish/day.py). „meci-<id>” fără slug deschidea mereu același meci. */
export const legWebUrl = (l: { sb_event_id?: string | null; home: string; away: string; superbet_url?: string | null }) =>
  l.superbet_url || `https://superbet.ro/cote/fotbal/${slug(l.home)}-vs-${slug(l.away)}-${l.sb_event_id}`;

/**
 * „Joacă pe Superbet”: deschide biletul precompletat în aplicația Superbet (rosuperbetsport://betslip),
 * plus un ghid pas-cu-pas pe selecții. Nu plasează nimic: miza și confirmarea le faci tu în aplicație.
 */
type LegX = Pick<TicketLeg, 'sb_pick' | 'bb_picks' | 'bb_steps' | 'sb_event_id'>;
const lkey = (match: number, market: string, sel: string) => `${match}|${market}|${sel}`;
let fresh: Promise<Map<string, LegX>> | null = null;
/** Id-urile Superbet publicate acum de Robot (bilete active + selecțiile Stil din generator), pentru biletele salvate
 *  înainte să existe sau care nu se mai actualizează (copiile „L-am pus”). */
function freshPicks(): Promise<Map<string, LegX>> {
  if (!fresh) {
    type Gen = { rows: Array<{ m: number; k: string; pk?: LegX['sb_pick']; bp?: LegX['bb_picks']; bs?: string[] }> };
    fresh = Promise.all([
      getJSON<{ tickets: Ticket[] }>('api/tickets/upcoming.json').catch(() => null),
      getJSON<Gen>('api/supersocial/generator.json').catch(() => null),
    ]).then(([up, gen]) => {
      const m = new Map<string, LegX>();
      for (const r of gen?.rows ?? []) m.set(lkey(r.m, 'ss', r.k), { sb_pick: r.pk ?? null, bb_picks: r.bp ?? null, bb_steps: r.bs ?? null });
      for (const tk of up?.tickets ?? []) for (const l of tk.legs) {
        if (l.sb_pick || l.bb_picks?.length) m.set(lkey(l.match_id, l.market, l.selection), { sb_pick: l.sb_pick, bb_picks: l.bb_picks, bb_steps: l.bb_steps, sb_event_id: l.sb_event_id });
      }
      return m;
    });
    setTimeout(() => { fresh = null; }, 10 * 60 * 1000);
  }
  return fresh;
}

export function PlayOnSuperbet({ t, open, onClose }: { t: Ticket; open: boolean; onClose: () => void }) {
  const [extra, setExtra] = useState<Map<string, LegX> | null>(null);
  const legs = t.legs.filter((l) => !l.result).map((l) => {
    if (l.sb_pick || l.bb_picks?.length) return l;
    const x = extra?.get(lkey(l.match_id, l.market, l.selection));
    return x ? { ...l, ...x, sb_event_id: l.sb_event_id ?? x.sb_event_id } : l;
  });
  const needFresh = t.legs.some((l) => !l.result && !l.sb_pick && !l.bb_picks?.length);
  useEffect(() => {
    if (!open || !needFresh || extra) return;
    let alive = true;
    freshPicks().then((m) => { if (alive) setExtra(m); });
    return () => { alive = false; };
  }, [open, needFresh, extra]);
  const ready0 = !needFresh || !!extra;
  const [res, setRes] = useState<R[]>([]);
  // Bet Builder: picioarele lui ca selecții simple din același meci (încercare: aplicația Superbet le poate combina)
  const [bb, setBb] = useState<Array<SbResolved[] | null>>([]);
  // bifele rămân în telefon: poți închide foaia sau trece în Superbet și te întorci unde ai rămas
  const store = `bp.pus.${t.id}`;
  const [done, setDoneSt] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(store) || '[]') as string[]); } catch { return new Set(); } });
  const key = (l: TicketLeg) => `${l.match_id}|${l.selection}`;
  const tick = (l: TicketLeg, on?: boolean) => setDoneSt((d) => {
    const n = new Set(d), k = key(l);
    if (on ?? !n.has(k)) n.add(k); else n.delete(k);
    try { if (n.size) localStorage.setItem(store, JSON.stringify([...n])); else localStorage.removeItem(store); } catch { /* fără stocare */ }
    return n;
  });
  useEffect(() => {
    if (!open || !ready0) return;
    let alive = true;
    Promise.all(legs.map((l) => (l.sb_event_id ? resolveOdd({ eventId: l.sb_event_id, market: l.market, line: l.line, selection: l.selection, pick: l.sb_pick }) : Promise.resolve(null))))
      .then((r) => { if (alive) setRes(r); });
    Promise.all(legs.map((l) => (l.sb_event_id && l.bb_picks?.length
      ? Promise.all(l.bb_picks.map((p) => resolveOdd({ eventId: l.sb_event_id!, market: 'ss', selection: '', pick: p }))).then((xs) => (xs.every(Boolean) ? (xs as SbResolved[]) : null))
      : Promise.resolve(null))))
      .then((r) => { if (alive) setBb(r); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, t.id, ready0]);
  const now = Date.now();
  const started = (i: number) => { const k = legs[i].kickoff_utc; return !!k && Date.parse(k) <= now; };
  const legBets = legs.map((l, i): Array<SbBetRef & { eventId: string }> => {
    if (!l.sb_event_id || started(i)) return [];
    const rs = res[i] ? [res[i]!] : bb[i] ?? [];
    return rs.map((r) => ({ eventId: l.sb_event_id!, outcomeId: r.outcomeId, sbv: r.sbv, uuid: r.uuid }));
  });
  const ready = legBets.flat();
  const nReady = legBets.filter((b) => b.length).length;
  const loading = open && (res.length !== legs.length || bb.length !== legs.length);
  // selecțiile pe care Superbet nu le mai are acum (suspendate / linie mutată): nu intră pe biletul precompletat
  const missing = loading ? [] : legs.filter((l, i) => !started(i) && !!l.sb_event_id && !legBets[i].length);
  // cota = exact ce ajunge pe biletul Superbet (fără selecțiile lipsă)
  const total = legs.reduce((a, l, i) => (started(i) || (!loading && l.sb_event_id && !legBets[i].length) ? a : a * (res[i]?.price || l.odds || 1)), 1);
  const begun = legs.filter((_, i) => started(i));
  const totalTxt = fo(total);
  const todo = legs.filter((_, i) => !started(i)), put = todo.filter((l) => done.has(key(l))).length;
  // pe telefon, dacă în Setări e aleasă aplicația (implicit), rândul nu mai e link: nu poate ajunge în browser
  const inApp = canOpenSuperbetApp() && getSbMode() === 'app';
  const openLeg = (e: MouseEvent, i: number) => {
    const eid = legs[i].sb_event_id;
    if (!eid || started(i)) { e.preventDefault(); return; }
    tick(legs[i], true);
    // aplicația Superbet nu deschide meciul din link (doar Acasă), dar primește biletul: selecția se pune direct pe bilet;
    // pe calculator sau cu „Browser” ales în Setări, meciul se deschide pe superbet.ro (linkul nativ <a target=unic>, fiecare meci în tabul lui)
    // cât se citește oferta ajung id-urile publicate de Robot
    if (!inApp) return;
    const refs = (legs[i].bb_picks?.length ? legs[i].bb_picks! : [legs[i].sb_pick]).map((p) => pickRef(eid, p));
    const bets = legBets[i].length ? legBets[i] : loading && refs.every(Boolean) ? (refs as SbBetRef[]) : [];
    e.preventDefault();
    openSuperbet(bets.length ? betslipAppLink(bets) : eventAppLink(eid), legWebUrl(legs[i]), 'app');
  };
  return (
    <Sheet open={open} onClose={onClose} title="Joacă pe Superbet" subtitle="Tu alegi miza și confirmi în aplicație. BetPredict nu plasează pariuri.">
      <div className="space-y-3">
        <button className="btn btn-primary w-full" disabled={loading || !ready.length}
          onClick={() => openSuperbet(betslipAppLink(ready), ready.length ? legWebUrl(legs.find((l) => l.sb_event_id === ready[0].eventId)!) : 'https://superbet.ro/pariuri-sportive/fotbal', 'app')}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-4 w-4" />}
          Deschide biletul precompletat ({nReady}/{legs.length - begun.length}) · cotă {totalTxt}
        </button>
        {missing.length > 0 && (
          <div className="rounded-lg bg-loss px-2.5 py-1.5 text-[11px] text-loss">
            <p className="font-semibold">{missing.length === 1 ? 'O selecție nu mai e' : `${missing.length} selecții nu mai sunt`} acum în oferta Superbet (piață suspendată sau linie schimbată) și nu {missing.length === 1 ? 'intră' : 'intră'} pe bilet. Biletul se deschide cu {nReady}, la cota de mai sus:</p>
            <ul className="mt-0.5 list-disc pl-4">{missing.map((l) => <li key={`${l.match_id}-${l.selection}`}>{l.home} – {l.away}: {plainPick(l.market, l.line, l.selection, l.label)}</li>)}</ul>
            <p className="mt-0.5">Poți căuta meciul în Superbet (atinge selecția de mai jos) și pune ce e disponibil, sau joci biletul fără {missing.length === 1 ? 'ea' : 'ele'}.</p>
          </div>
        )}
        {begun.length > 0 && (
          <div className="rounded-lg bg-warn px-2.5 py-1.5 text-[11px] text-warn">
            <p className="font-semibold">{begun.length === 1 ? 'Un meci a început' : `${begun.length} meciuri au început`} și nu mai intră pe bilet (Superbet nu le mai primește înainte de start). Biletul se deschide cu celelalte {legs.length - begun.length}, la cota de mai sus:</p>
            <ul className="mt-0.5 list-disc pl-4">{begun.map((l) => <li key={`${l.match_id}-${l.selection}`}>{l.home} – {l.away} · {roKickoff(l.kickoff_utc)}: {plainPick(l.market, l.line, l.selection, l.label)}</li>)}</ul>
          </div>
        )}
        {!loading && nReady < legs.filter((l, i) => l.market !== 'boost' && !started(i)).length && (
          <p className="flex items-start gap-1.5 rounded-lg bg-warn px-2.5 py-1.5 text-[11px] text-warn"><AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />Unele selecții nu au fost găsite în oferta Superbet (s-au închis sau s-au schimbat); verifică-le cu pașii de mai jos.</p>
        )}
        <details className="text-[12px] leading-snug text-muted-foreground">
          <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 font-semibold"><HelpCircle className="h-4 w-4" aria-hidden />Cum îl pun</summary>
          <div className="space-y-1.5 pb-1">
            <p>Butonul de sus deschide biletul gata făcut în <b>aplicația Superbet</b> (instalată, cu contul logat). Site-ul superbet.ro nu primește bilete prin link.</p>
            <p>Sau pui pe rând: atinge selecția și se deschide la Superbet, apoi bifa din stânga rămâne pusă aici, și dacă închizi foaia.</p>
          </div>
        </details>
        {legs.some((l) => l.bb_steps?.length) && (
          <p className="rounded-lg bg-info px-2.5 py-1.5 text-[11px] text-info">Bet Builder-ele le trimitem pe bilet ca selecții din același meci; dacă aplicația Superbet nu le combină singură, atinge meciul, deschide <b>Bet Builder</b> și bifează ce scrie sub selecție.</p>
        )}
        {legs.some((l) => l.market === 'boost') && (
          <p className="rounded-lg bg-info px-2.5 py-1.5 text-[11px] text-info">Cotele mărite (Super Cota, Cote mărite) le trimitem și ele pe bilet; dacă lipsesc (Superbet le retrage repede), deschide meciul și caută secțiunea <b>Cote mărite</b> sau <b>Super Cota</b>. „Super Cota 1” = câștigă gazdele, „2” = câștigă oaspeții, la cota mărită.</p>
        )}
        <p className="text-[13px]" aria-live="polite"><b className="num">{put}</b> din <span className="num">{todo.length}</span> puse{put > 0 && put < todo.length ? `, mai ${todo.length - put === 1 ? 'e una' : `sunt ${todo.length - put}`}` : ''}{put > 0 && <button type="button" className="ml-2 font-semibold text-primary" onClick={() => todo.forEach((l) => tick(l, false))}>Șterge bifele</button>}</p>
        <ol className="divide-y rounded-2xl border">
          {legs.map((l, i) => (
            <li key={`${l.match_id}-${i}`} className="flex items-stretch">
              <button type="button" role="checkbox" aria-checked={done.has(key(l))} aria-label={`Pusă la Superbet: ${l.home} – ${l.away}`} disabled={started(i)} className="flex w-12 shrink-0 items-center justify-center disabled:opacity-40" onClick={() => tick(l)}>
                {done.has(key(l)) ? <CheckCircle2 className="h-6 w-6 text-win" /> : <Circle className="h-6 w-6 text-muted-foreground" />}
              </button>
              <a href={l.sb_event_id && !started(i) && !inApp ? legWebUrl(l) : undefined} role={inApp ? 'button' : undefined} tabIndex={0} target={l.sb_event_id && !inApp ? `sb_${l.sb_event_id}` : undefined} rel="noopener noreferrer"
                aria-disabled={!l.sb_event_id || started(i)}
                className={cn('flex min-w-0 flex-1 items-center gap-3 py-2.5 pr-3 text-left hover:bg-accent/40', done.has(key(l)) && 'opacity-60', (!l.sb_event_id || started(i)) && 'pointer-events-none opacity-50')} onClick={(e) => openLeg(e, i)}>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{i + 1}. {plainPick(l.market, l.line, l.selection, l.label)}</span>
                  {l.market === '1x2' && /^(HOME|DRAW|AWAY|1|X|2)$/.test(l.selection) && <span className="block text-[11.5px] font-semibold text-info">La Superbet: Final, {({ HOME: '1', DRAW: 'X', AWAY: '2' } as Record<string, string>)[l.selection] ?? l.selection}</span>}
                  <span className="block break-words text-xs text-muted-foreground">{l.home} – {l.away} · {roKickoff(l.kickoff_utc)}</span>
                  {l.bb_steps?.length ? <span className="block text-[11px] font-semibold text-info">În meci › Bet Builder: {l.bb_steps.join(' + ')}</span> : null}
                  {l.market === 'boost' && <span className="block text-[11px] font-semibold text-info">În meci: {/super cota/i.test(l.selection) ? `Super Cota › ${/\b2\b/.test(l.selection) ? '2 (oaspeții câștigă)' : /\bX\b/.test(l.selection) ? 'X (egal)' : '1 (gazdele câștigă)'}` : `Cote mărite › ${l.selection}`}</span>}
                </span>
                <span className="text-right">
                  <span className="num block text-sm font-extrabold">{fo(res[i]?.price || l.odds)}</span>
                  <span className={'block text-[10px] text-muted-foreground'}>{started(i) ? 'început' : !l.sb_event_id ? 'nu e în Superbet' : res[i] ? 'la Superbet acum' : l.market === 'boost' ? 'cotă mărită' : bb[i] ? 'Bet Builder' : l.bb_steps?.length ? 'Bet Builder manual' : loading ? '…' : 'nu e acum în ofertă'}</span>
                </span>
              </a>
            </li>
          ))}
        </ol>
      </div>
    </Sheet>
  );
}
