import { Link } from 'react-router';
import { useStore } from '@/lib/store';
import { dailyCapLei, daySpent, weekSpent } from '@/lib/stake';
import { cn } from '@/lib/utils';

function Bar({ label, spent, cap }: { label: string; spent: number; cap: number }) {
  const left = Math.max(0, cap - spent);
  const used = cap > 0 ? Math.min(100, (spent / cap) * 100) : 0;
  return (
    <div>
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span>{label}</span>
        <span><b className="num text-foreground">{left.toLocaleString('ro-RO')}</b> rămași din {cap.toLocaleString('ro-RO')} lei</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full', used >= 100 ? 'bg-destructive' : used >= 80 ? 'bg-warn' : 'bg-primary')} style={{ width: `${used}%` }} />
      </div>
    </div>
  );
}

/** Un singur plafon pe toată banca: cât mai poți juca azi și săptămâna asta (toate biletele marcate „Îl joc”). */
export function BudgetBar({ compact = false }: { compact?: boolean }) {
  const budget = useStore((s) => s.settings.weeklyBudget ?? 50);
  const cap = useStore((s) => dailyCapLei(s.settings));
  const week = useStore((s) => weekSpent(s.myTickets, new Date(), s.settings.weeklyBudget ?? 50));
  const day = useStore((s) => daySpent(s.myTickets, new Date(), s.settings.weeklyBudget ?? 50));
  if (!budget) return null;
  const dayCap = Math.min(cap, Math.max(0, budget - week + day));
  return (
    <Link to="/setari" className={cn('block space-y-2', compact ? '' : 'px-1')} aria-label={`Expunere: azi ${day} din ${dayCap} lei, săptămâna ${week} din ${budget} lei`}>
      <Bar label="Azi · toate biletele" spent={day} cap={dayCap} />
      <Bar label="Săptămâna asta" spent={week} cap={budget} />
    </Link>
  );
}

/** Bugetul pe un singur rând: cât mai poți juca azi și săptămâna asta. */
export function BudgetLine() {
  const budget = useStore((s) => s.settings.weeklyBudget ?? 50);
  const cap = useStore((s) => dailyCapLei(s.settings));
  const week = useStore((s) => weekSpent(s.myTickets, new Date(), s.settings.weeklyBudget ?? 50));
  const day = useStore((s) => daySpent(s.myTickets, new Date(), s.settings.weeklyBudget ?? 50));
  if (!budget) return null;
  const dayCap = Math.min(cap, Math.max(0, budget - week + day));
  const left = Math.max(0, dayCap - day);
  return (
    <Link to="/setari" className="nv-budget-in" aria-label={`Bugetul tău: azi ${left} lei, săptămâna ${Math.max(0, budget - week)} din ${budget} lei. Deschide Setări`}>
      mai poți juca azi <b className="num">{left.toLocaleString('ro-RO')} lei</b>
    </Link>
  );
}
