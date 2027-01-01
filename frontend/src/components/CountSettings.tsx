import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { isNativeApp, nativeNotify } from '@/lib/native';
import { useStore, actions } from '@/lib/store';
import { WEEK_BUDGET, dailyCapLei } from '@/lib/stake';
import { COUNT_GROUPS, FEW, countSummary, wanted, type Counts } from '@/lib/counts';
import { SecMark, acc } from '@/components/nova/ui';
import { cn } from '@/lib/utils';

const same = (a: Counts | undefined, b: Counts) => COUNT_GROUPS.every((g) => g.tiers.every((t) => wanted(a, t.key) === wanted(b, t.key)));
const word = (n: number, one: string, many: string) => (n === 1 ? one : (n > 0 && n % 100 === 0) || n % 100 > 19 ? `de ${many}` : many);

/** Setări → „Câte bilete vrei”: pe fiecare rubrică și cotă, de la 0 la câte face Robotul. */
export function CountSettings() {
  const counts = useStore((s) => s.settings.ticketCounts);
  const budget = useStore((s) => s.settings.weeklyBudget ?? WEEK_BUDGET);
  const cap = useStore((s) => dailyCapLei(s.settings));
  const set = (c: Counts) => actions.setSettings({ ticketCounts: c });
  const sum = countSummary(counts, budget);
  // aplicația Android veche nu știe să țină cont de alegere la notificări
  const [old, setOld] = useState(false);
  useEffect(() => { if (isNativeApp()) nativeNotify.status().then((s) => setOld(!s.prefs.ticket_counts), () => {}); }, []);
  const over = cap > 0 && sum.lei > cap;
  return (
    <div className="space-y-4">
      <div className="nv-count-sum" aria-live="polite">
        <p>Cel mult <b className="num">{sum.day}</b> {word(sum.day, 'bilet nou', 'bilete noi')} pe zi și <b className="num">{sum.live}</b> {word(sum.live, 'lung', 'lungi')} în joc.</p>
        {sum.day > 0 && <p className={over ? 'text-warn' : 'text-muted-foreground'}>Dacă le joci pe toate cele zilnice, la miza sugerată: <b className="num">{sum.lei} lei</b> pe zi{over ? <>, peste plafonul tău de <b className="num">{cap} lei</b>.</> : '.'}</p>}
      </div>
      <div className="flex gap-2">
        <button type="button" className={cn('chip', same(counts, {}) && 'chip-on')} aria-pressed={same(counts, {})} onClick={() => set({})}>Toate</button>
        <button type="button" className={cn('chip', same(counts, FEW) && 'chip-on')} aria-pressed={same(counts, FEW)} onClick={() => set(FEW)}>Puține</button>
      </div>
      {COUNT_GROUPS.map((g) => (
        <section key={g.id} className="nv-count" style={acc(g.id === 'r2' ? 'sec-test' : `sec-${g.id}`)} aria-label={g.name}>
          <h3><SecMark id={g.id === 'r2' ? 'test' : g.id} size="sm" />{g.name}</h3>
          {g.tiers.map((t) => {
            const n = wanted(counts, t.key);
            return (
              <div key={t.key} className="nv-count-row">
                <span className="min-w-0 flex-1"><span>{t.label}</span><small>{t.daily ? 'pe zi' : 'în joc deodată'}</small></span>
                <span className="nv-count-pick" role="group" aria-label={`${g.name}, ${t.label}: câte bilete`}>
                  {Array.from({ length: t.max + 1 }, (_, k) => (
                    <button key={k} type="button" className="num" aria-pressed={n === k} onClick={() => set({ ...counts, [t.key]: k })}>{k}</button>
                  ))}
                </span>
              </div>
            );
          })}
        </section>
      ))}
      <p className="text-[13px] leading-snug text-muted-foreground">Cel mai mare număr e cât face Robotul acum. Unele zile au mai puține meciuri bune, deci pot fi și mai puține bilete. 0 ascunde treapta. Biletele marcate „L-am pus” se văd mereu, iar statisticile numără în continuare toate biletele. Notificările din aplicația Android urmează aceeași alegere.</p>
      {old && <p className="text-[14px] text-warn">Notificările tale încă vin pentru toate biletele. <Link to="/setari?grup=notificari" className="font-semibold underline">Actualizează aplicația</Link> ca să țină cont de alegere.</p>}
    </div>
  );
}
