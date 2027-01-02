import { useStore, actions } from '@/lib/store';
import { Help } from '@/components/nova/ui';

const STEPS: [number, string][] = [[0, 'Toate'], [75, '75+'], [85, '85+']];

/** „Doar cele care merită”: ascunde biletele la care se întorc prea puțini lei din 100. Alegerea e ținută minte. */
export function WorthBar({ hidden }: { /** câte sunt ascunse în rubrica asta */ hidden: number }) {
  const min = useStore((s) => s.settings.minBack ?? 0);
  return (
    <div className="nv-worth">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1" id="worth-l">Se întorc din 100</span>
        <span className="nv-worth-s" role="group" aria-labelledby="worth-l">
          {STEPS.map(([v, l]) => <button key={v} type="button" className="num" aria-pressed={min === v} onClick={() => actions.setSettings({ minBack: v })}>{l}</button>)}
        </span>
        <Help title="Doar cele care merită">
          <p>Arată numai biletele la care, în medie, se întorc cel puțin 75 sau 85 de lei la 100 jucați, cu tot cu SuperBonus.</p>
          <p>E o estimare făcută din sute de mii de selecții Superbet, nu o garanție. Un bilet de 95 poate pierde, iar unul de 60 poate ieși.</p>
          <p>Biletele marcate „L-am pus” se văd mereu. Notificările și „Ce joc azi” nu se schimbă.</p>
        </Help>
      </div>
      {min > 0 && hidden > 0 && <p><b className="num">{hidden}</b> {hidden === 1 ? 'bilet mai slab ascuns' : 'bilete mai slabe ascunse'} aici</p>}
    </div>
  );
}
