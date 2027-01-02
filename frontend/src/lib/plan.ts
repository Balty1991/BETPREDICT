import type { Ticket } from './types';
import { getJSON, useAsync } from './fetcher';

/** „Ce joc azi”: lista o face serverul (betpredict/publish/day_plan.py), ca să fie aceeași pe telefon, în notificări și în bilanț. */
export type PlanRole = 'big' | 'big1' | 'big2' | 'zece' | 'zece2' | 'cincizeci' | 'suta' | 'tun' | 'tun2';
export const ROLE_NAME: Record<PlanRole, string> = { big: 'Big win 4.000+', big1: 'Big win 1.000+', big2: 'Big win SuperAvantaj', zece: 'Cotă ~10', zece2: 'Cotă ~10, al doilea', cincizeci: 'Cotă ~50', suta: 'Cotă ~100', tun: 'Cotă ~300–500', tun2: 'Cotă ~300–500, al doilea' };

export type PlanSum = { made: number; n: number; won: number; pending: number; /** pus pe biletele terminate */ lei: number; back: number; hits: number };
export type PlanRow = Pick<Ticket, 'id' | 'kind' | 'variant' | 'target_odds' | 'variant_label'> & { role: PlanRole; odds: number; lei: number; back: number | null; status: 'won' | 'lost' | 'partial' | 'pending' | 'void' };
export type PlanLive = { day: string; role: PlanRole; lei: number; ticket: Ticket };
export type PlanDoc = {
  schema: string; since: string; budget: number; day: string; today: PlanRow[] | null; live: PlanLive[]; /** următorul bun din fiecare categorie, în afara listei și a bugetului */ more?: PlanLive[]; week_lei: number;
  total: PlanSum & { days: number; won_exp: number; back_exp: number };
  old: PlanSum & { stake: number };
  roles: (PlanSum & { role: PlanRole; won_exp: number })[];
  chart: { day: string; list: number; old: number }[];
  days: { day: string; tickets: PlanRow[] }[];
  /** toate biletele intrate vreodată în listă */
  ids?: number[];
};

export const loadPlan = () => getJSON<PlanDoc>('api/stats/plan.json').then((d) => (d?.schema === 'betpredict.plan.v2' ? d : null)).catch(() => null);

export const usePlan = () => useAsync(loadPlan, []);
