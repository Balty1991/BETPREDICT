import { useState } from 'react';
import { CheckCircle2, Circle, ExternalLink } from 'lucide-react';
import { getSbMode, setSbMode, type SbMode } from '@/lib/native';
import { betslipAppLink, openSuperbet, pickRef, resolveOdd, type SbBetRef } from '@/lib/superbet';
import { toast } from 'sonner';

/** Buton „Superbet”: cu id-urile selecției o pune pe biletul din aplicația Superbet; fără ele, meciul pe superbet.ro. */
export function SuperbetLink({ url, eventId, className, bets }: { url: string; eventId?: string | null; className?: string; bets?: SbBetRef[] }) {
  const eid = eventId ?? /-(\d+)(?:\?|$)/.exec(url)?.[1];
  // cu id-urile selecției: direct pe biletul din aplicație (linkul spre meci deschide aplicația doar pe Acasă); altfel site-ul
  const app = bets?.length && eid ? betslipAppLink(bets) : null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={className}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); openSuperbet(app ?? url, url, app ? undefined : 'web'); }}>
      Superbet <ExternalLink className="h-3 w-3" />
    </a>
  );
}

const MODES: { v: SbMode; name: string; text: string }[] = [
  { v: 'app', name: 'Aplicația Superbet', text: 'Selecția ajunge direct pe biletul tău. Ai nevoie de aplicație instalată, cu contul logat.' },
  { v: 'web', name: 'Browser', text: 'Se deschide pagina meciului pe superbet.ro, iar selecția o alegi tu.' },
];
/** Setări → „Deschide la Superbet”: unde se deschid evenimentele atinse. */
export function SuperbetModeSetting() {
  const [m, setM] = useState<SbMode>(getSbMode());
  const pick = (v: SbMode) => { setSbMode(v); setM(v); };
  return (
    <div className="space-y-3">
      <p className="text-sm">Când atingi un eveniment de pe bilet sau „Pe Superbet”, se deschide:</p>
      <div role="radiogroup" aria-label="Unde se deschid evenimentele" className="divide-y rounded-2xl border">
        {MODES.map((x) => (
          <button key={x.v} type="button" role="radio" aria-checked={m === x.v} onClick={() => pick(x.v)} className="flex w-full items-center gap-3 px-3 py-3 text-left">
            {m === x.v ? <CheckCircle2 className="h-6 w-6 shrink-0 text-win" aria-hidden /> : <Circle className="h-6 w-6 shrink-0 text-muted-foreground" aria-hidden />}
            <span className="min-w-0"><span className="block text-sm font-semibold">{x.name}</span><span className="block text-xs text-muted-foreground">{x.text}</span></span>
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Biletul întreg, gata completat, se deschide mereu în aplicație: site-ul nu primește bilete prin link.</p>
    </div>
  );
}

type Pick = { market: string; outcome: string; ref?: string };

/** „Pe Superbet” pe o predicție: o pune direct pe biletul din aplicația Superbet (Bet Builder: picioarele lui).
 *  Cu id-urile publicate de Robot merge fără să citim oferta; altfel le căutăm în oferta meciului. */
export function SbPickButton({ eventId, picks, webUrl, className }: { eventId?: string | null; picks?: Pick[] | null; webUrl?: string | null; className?: string }) {
  const [busy, setBusy] = useState(false);
  if (!eventId || !picks?.length) return null;
  const go = async () => {
    if (webUrl && getSbMode() === 'web') { openSuperbet(webUrl, webUrl, 'web'); return; }
    setBusy(true);
    let bets = picks.map((p) => pickRef(eventId, p));
    if (bets.some((b) => !b)) {
      const rs = await Promise.all(picks.map((p) => resolveOdd({ eventId, market: 'ss', selection: '', pick: p })));
      bets = rs.map((r) => (r ? { eventId, outcomeId: r.outcomeId, sbv: r.sbv, uuid: r.uuid } : null));
    }
    setBusy(false);
    if (bets.some((b) => !b)) {
      toast.error('Selecția nu mai e în oferta Superbet');
      if (webUrl) openSuperbet(webUrl, webUrl, 'web');
      return;
    }
    openSuperbet(betslipAppLink(bets as SbBetRef[]), webUrl ?? 'https://superbet.ro/pariuri-sportive/fotbal', 'app');
  };
  return (
    <button type="button" disabled={busy} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void go(); }}
      className={className ?? 'inline-flex min-h-8 items-center gap-1 text-[11px] font-semibold text-[hsl(0_75%_55%)]'}>
      {busy ? 'Se deschide…' : picks.length > 1 ? 'Bet Builder pe Superbet' : 'Pe Superbet'} <ExternalLink className="h-3 w-3" />
    </button>
  );
}
