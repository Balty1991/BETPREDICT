import { Suspense, lazy, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Loading } from '@/components/kit';
import { PyrSelector, type PyrId } from '@/components/PyrSelector';
import { NavRow, PageTop, Switcher } from '@/components/nova/ui';
import { Trophy } from 'lucide-react';

const Pyramid140View = lazy(() => import('@/components/Pyramid140View'));
const ManualPyramid = lazy(() => import('@/components/ManualPyramid'));

type Track = 'sa' | '145' | 'alte';

/** Piramida: o singură pistă pe ecran, aleasă sus. */
export default function PyramidPage() {
  const [sp, setSp] = useSearchParams();
  const raw = sp.get('pista');
  const track: Track = raw === '145' || raw === 'alte' ? raw : 'sa';
  const [other, setOther] = useState<PyrId>('2.00');
  return (
    <div className="nv-page product-pyr">
      <PageTop title="Piramidă" sub="Un pas pe zi, la cote mici" help={<>
        <p>Pornești cu miza de start. Dacă intră, la pasul următor pui <b>tot ce ai câștigat</b>: 10 lei × 1,42 = 14,20 lei, apoi pui 14,20.</p>
        <p>Miza de start și cota le schimbi atingând câmpurile punctate. După orice pas câștigat poți retrage o parte sau tot.</p>
        <p>O pierdere ia tot ce e în joc, iar seria pornește din nou cu miza de start. Ce ai retras rămâne al tău.</p>
        <p>Cu cât urci mai mult, cu atât șansa să ajungi acolo e mai mică: procentele de pe trepte arată cât.</p>
      </>} />
      <Switcher<Track> label="Pista" value={track} onChange={(t) => setSp({ pista: t }, { replace: true })}
        options={[{ value: 'sa', label: 'SuperAvantaj' }, { value: '145', label: 'Cotă 1,45' }, { value: 'alte', label: 'Altele' }]} />
      <Suspense fallback={<Loading />}>
        {track === 'sa' ? <Pyramid140View key="sa" track="sa" /> : track === '145' ? <Pyramid140View key="145" track="1.20" /> : (
          <div className="space-y-4">
            <PyrSelector value={other} onChange={setOther} exclude={['1.20']} />
            {other === 'manual' ? <ManualPyramid /> : <Pyramid140View key={other} track={other} />}
          </div>
        )}
      </Suspense>
      <div className="nv-list"><NavRow to="/statistici?rubrica=piramida" mark={<span className="nv-ico nv-ico-win"><Trophy /></span>} name="Pași câștigați și statistici" hint="Biletele ieșite, pe piste" /></div>
    </div>
  );
}
