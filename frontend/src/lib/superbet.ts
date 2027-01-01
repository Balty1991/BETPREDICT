/**
 * Integrare Superbet (doar linkuri; nu plasăm pariuri și nu folosim contul utilizatorului).
 *
 * Formatul verificat în aplicația oficială ro.superbet.sport 8.4.0 (manifest + parserul de deep link):
 *  - aplicația NU revendică linkurile https://superbet.ro/cote/… (doar /activare-cont, /deblocare-cont etc.),
 *    deci un link https deschide mereu site-ul, nu aplicația;
 *  - aplicația înregistrează schema proprie `rosuperbetsport://` (LinkHandlingActivity → DeepLinkDataExtensions):
 *      rosuperbetsport://event?id=<eventId>[&platform_id=sr:match:<betradarId>]   → pagina meciului
 *        `id` = id-ul de ofertă Superbet (Long, „axilisMatchId”); calea (/odds) e ignorată;
 *        `platform_id` NU e id-ul Superbet, ci id-ul BetRadar în formatul „sr:match:N” (se ia partea a 3-a
 *        după „:”). Un număr simplu în platform_id → 0 → aplicația rămâne pe Acasă (bug-ul din #98).
 *      rosuperbetsport://betslip?bets[]=<eventId>,<outcomeId>,<specialBetValue>,0,<oddUuid>&…
 *        eventId și outcomeId sunt parsate cu Long.parseLong → outcomeId gol = selecție ignorată.
 *    eventId / outcomeId / uuid / betradarId vin din oferta publică Superbet (aceeași pe care o citește Robotul).
 */
import { isNativeApp, nativeOpenUrl, getSbMode } from './native';

const OFFER = 'https://production-superbet-offer-ro.freetls.fastly.net/v2/ro-RO/events/';
const M = { x12: 547, dc: 531, dnb: 555, btts: 539, total: 200734 };

export interface SbLegRef { eventId: string; market: string; line?: number | null; selection: string; pick?: { market: string; outcome: string; ref?: string } | null }
interface SbOdd { uuid?: string; outcomeId?: number; marketId?: number; marketName?: string; name?: string; price?: number; status?: string; specialBetValue?: string }

const cache = new Map<string, Promise<SbOdd[]>>();
function offer(eventId: string): Promise<SbOdd[]> {
  if (!cache.has(eventId)) {
    const p = fetch(OFFER + encodeURIComponent(eventId)).then((r) => (r.ok ? r.json() : null)).then((j) => {
      const e = (j?.data?.[0] ?? j) as { odds?: SbOdd[] } | null;
      if (!e?.odds) cache.delete(eventId); // un eșec nu rămâne ținut minte: la următoarea deschidere se încearcă din nou
      return e?.odds ?? [];
    }).catch(() => { cache.delete(eventId); return [] as SbOdd[]; });
    cache.set(eventId, p);
  }
  return cache.get(eventId)!;
}

/** Găsește cota Superbet (uuid + preț) pentru selecția noastră (aceeași mapare ca ingestia din backend). */
export interface SbResolved { uuid: string; price: number; outcomeId: number; sbv: string; fromRef?: boolean }
export async function resolveOdd(l: SbLegRef): Promise<SbResolved | null> {
  const all = await offer(l.eventId);
  const odds = all.filter((o) => (o.status ?? 'active') === 'active' && o.uuid);
  const pick = (mid: number, name: string) => odds.find((o) => o.marketId === mid && (o.name ?? '').trim() === name);
  let o: SbOdd | undefined;
  const s = l.selection;
  // Bet Builder-ul e salvat „piață|selecție”, exact cum scrie Superbet. Fără id-ul ăsta biletul se deschide gol (0/8).
  let named = l.pick ?? null;
  if (!named && l.market === 'bb') {
    const bar = s.indexOf('|');
    if (bar > 0) named = { market: s.slice(0, bar), outcome: s.slice(bar + 1) };
  }
  if (!named && l.market === 'interval') named = { market: 'Interval goluri', outcome: s };
  // Selecțiile Stil: Robotul publică piața și selecția exact cum le scrie Superbet; „R:1x2:0:HOME” = piață a Robotului principal.
  if (named) o = odds.find((x) => (x.marketName ?? '').trim() === named!.market.trim() && (x.name ?? '').trim() === named!.outcome.trim());
  else if (l.market === 'ss' && s.startsWith('R:')) {
    const [, market, line, sel] = s.split(':');
    return resolveOdd({ eventId: l.eventId, market, line: Number(line) || null, selection: sel });
  }
  else if (l.market === '1x2') o = pick(M.x12, ({ HOME: '1', DRAW: 'X', AWAY: '2' } as Record<string, string>)[s] ?? '');
  else if (l.market === 'double_chance') o = pick(M.dc, s);
  else if (l.market === 'btts') o = pick(M.btts, s === 'YES' ? 'Da' : 'Nu');
  else if (l.market === 'over_under' && l.line != null) o = pick(M.total, `${s === 'OVER' ? 'Peste' : 'Sub'} ${l.line}`);
  else if (l.market === 'draw_no_bet') { const d = odds.filter((x) => x.marketId === M.dnb); o = d[s === 'HOME' ? 0 : 1]; }
  if (o?.uuid && o.price && o.outcomeId != null) return { uuid: o.uuid, price: o.price, outcomeId: o.outcomeId, sbv: o.specialBetValue ?? '' };
  const ref = (l.pick?.ref ?? named?.ref)?.split(',');
  const refOk = !!ref && ref.length >= 3 && /^\d+$/.test(ref[0]) && !!ref[ref.length - 1];
  if (refOk && all.length) {
    // oferta s-a citit: id-ul Robotului contează doar dacă selecția e încă ACTIVĂ (11.12: o linie suspendată sau mutată,
    // ex. Sub 3.75 → Sub 3.5, era trimisă oricum, iar Superbet o arunca în tăcere: 10 din 12 pe bilet)
    const live = odds.find((x) => x.uuid === ref![ref!.length - 1]);
    if (live?.price && live.outcomeId != null) return { uuid: live.uuid!, price: live.price, outcomeId: live.outcomeId, sbv: live.specialBetValue ?? '' };
    return null;
  }
  // oferta nu s-a putut citi din telefon: id-urile publicate de Robot („outcomeId,sbv,uuid”) ajung pentru bilet
  if (refOk) return { outcomeId: Number(ref![0]), sbv: ref!.slice(1, -1).join(','), uuid: ref![ref!.length - 1], price: 0, fromRef: true };
  return null;
}

/** Pagina meciului în aplicație. `betradarId` (opțional) adaugă și platform_id=sr:match:N (statistici). */
export function eventAppLink(eventId: string | number, betradarId?: string | number | null) {
  const id = String(eventId).replace(/\D/g, '');
  let u = `rosuperbetsport://event?id=${id}`;
  if (betradarId != null && /^\d+$/.test(String(betradarId))) u += `&platform_id=${encodeURIComponent(`sr:match:${betradarId}`)}`;
  return u;
}
export interface SbBetRef { eventId: string | number; outcomeId: number; sbv?: string; uuid: string }
/** Pariul din id-urile publicate de Robot („outcomeId,sbv,uuid”), fără să citim oferta. */
export function pickRef(eventId: string, p?: { ref?: string } | null): (SbBetRef & { eventId: string }) | null {
  const r = p?.ref?.split(',');
  return r && r.length >= 3 && /^\d+$/.test(r[0]) && r[r.length - 1] ? { eventId, outcomeId: Number(r[0]), sbv: r.slice(1, -1).join(','), uuid: r[r.length - 1] } : null;
}
export function betslipAppLink(bets: SbBetRef[]) {
  return 'rosuperbetsport://betslip?' + bets.map((b) => `bets[]=${encodeURIComponent(`${String(b.eventId).replace(/\D/g, '')},${b.outcomeId},${b.sbv ?? ''},0,${b.uuid}`)}`).join('&');
}

/** Variante pentru pagina de test din Setări (temporar): Alin le încearcă pe telefon. */
export function eventLinkVariants(eventId: string | number, betradarId?: string | number | null) {
  const v: Array<{ key: string; label: string; link: string }> = [
    { key: 'A', label: 'id (recomandat)', link: eventAppLink(eventId) },
  ];
  if (betradarId) {
    v.push({ key: 'B', label: 'id + platform_id BetRadar', link: eventAppLink(eventId, betradarId) });
    v.push({ key: 'C', label: 'doar platform_id BetRadar', link: `rosuperbetsport://event?platform_id=${encodeURIComponent(`sr:match:${betradarId}`)}` });
  }
  v.push({ key: 'D', label: 'id + /odds (cale)', link: `rosuperbetsport://event/odds?id=${eventId}` });
  v.push({ key: 'X', label: 'vechi (#98, greșit)', link: `rosuperbetsport://event/odds?platform_id=${eventId}` });
  return v;
}

/**
 * Deschide un link al aplicației Superbet; dacă aplicația lipsește (sau utilizatorul a ales browserul) → `webUrl`.
 * Fără package forțat: Android alege handlerul implicit al schemei (inclusiv „dual app” pe Xiaomi).
 */
export function openSuperbet(appLink: string, webUrl: string, mode = getSbMode()) {
  if (mode === 'web') { if (isNativeApp()) void nativeOpenUrl(webUrl); else window.open(webUrl, '_blank', 'noopener'); return; }
  if (isNativeApp()) { void nativeOpenUrl(appLink, webUrl); return; }
  if (/Android/i.test(navigator.userAgent)) {
    const rest = appLink.replace(/^rosuperbetsport:\/\//, '');
    window.location.href = `intent://${rest}#Intent;scheme=rosuperbetsport;S.browser_fallback_url=${encodeURIComponent(webUrl)};end`;
    return;
  }
  window.open(webUrl, '_blank', 'noopener');
}
