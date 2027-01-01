import { Link } from 'react-router';
import { useStore } from '@/lib/store';
import { WEEK_BUDGET, dailyCapLei, daySpent, weekSpent } from '@/lib/stake';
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

/** Un singur plafon pe toată banca: cât mai poți juca azi și săptămâna asta (toate biletele marcate „L-am pus”). */
export function BudgetBar({ compact = false }: { compact?: boolean }) {
  const budget = useStore((s) => s.settings.weeklyBudget ?? WEEK_BUDGET);
  const cap = useStore((s) => dailyCapLei(s.settings));
  const week = useStore((s) => weekSpent(s.myTickets, new Date(), s.settings.weeklyBudget ?? WEEK_BUDGET));
  const day = useStore((s) => daySpent(s.myTickets, new Date(), s.settings.weeklyBudget ?? WEEK_BUDGET));
  if (!budget) return null;
  const dayCap = Math.min(cap, Math.max(0, budget - week + day));
  return (
    <Link to="/setari" className={cn('block space-y-2', compact ? '' : 'px-1')} aria-label={`Expunere: azi ${day} din ${dayCap} lei, săptămâna ${week} din ${budget} lei`}>
      <Bar label="Azi · toate biletele" spent={day} cap={dayCap} />
      <Bar label="Săptămâna asta" spent={week} cap={budget} />
    </Link>
  );
}

/** Bugetul pe un singur rând: cât ai pus săptămâna asta. */
export function BudgetLine() {
  const budget = useStore((s) => s.settings.weeklyBudget ?? WEEK_BUDGET);
  const week = useStore((s) => weekSpent(s.myTickets, new Date(), s.settings.weeklyBudget ?? WEEK_BUDGET));
  if (!budget) return null;
  return (
    <Link to="/setari?grup=buget" className="nv-budget-in" aria-label={`Ai pus ${week} din ${budget} lei săptămâna asta. Deschide Setări`}>
      <b className="num">{week.toLocaleString('ro-RO')}</b> din {budget.toLocaleString('ro-RO')} lei pe săptămână
    </Link>
  );
}
