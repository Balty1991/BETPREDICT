import { getJSON, useAsync } from './fetcher';
import { legKey } from './lastLeg';
import type { Ticket, TicketLeg } from './types';

/** Cine a mai ales aceeași selecție (`api/agree.json`, betpredict/publish/agree.py). Doar selecțiile din joc alese de cel puțin doi. */
export type AgreeSource = 'app' | 'claude' | 'muse';
type Stat = { n: number; avg: number | null; se: number | null };
export type AgreeGroup = { n: number; won: number; /** cât valora 1 leu la startul meciului */ start: Stat; /** cât s-a întors */ back: Stat };
export type AgreeDoc = { schema: string; since: string; min: number; full: number; who: Record<string, AgreeSource[]>;
  groups: Record<'sa' | 'rest', Record<'app' | 'claude' | 'muse' | 'app_claude' | 'app_muse', AgreeGroup>> };

const load = () => getJSON<AgreeDoc>('api/agree.json').then((d) => (d?.schema === 'betpredict.agree.v1' ? d : null)).catch(() => null);
export const useAgree = () => useAsync(load, []).data;

const NAME: Record<AgreeSource, string> = { app: 'aplicație', claude: 'Claude', muse: 'Muse' };
/** „Ales și de Claude”, pe o selecție din joc; fără biletul meu de mână. */
export function alsoBy(d: AgreeDoc | null | undefined, t: Ticket, l: TicketLeg): string | null {
  if (!d || l.result || t.created_by === 'user') return null;
  const own: AgreeSource = t.kind === 'claude' || t.kind === 'muse' ? t.kind : 'app';
  const who = (d.who[legKey(l)] ?? []).filter((x) => x !== own);
  return who.length ? `Ales și de ${who.map((x) => NAME[x]).join(' și ')}` : null;
}
