import { SuperbetModeSetting } from '@/components/SuperbetLink';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Bell, Copy, Palette, RefreshCcw, Share2, ShieldCheck, SlidersHorizontal, Ticket, Trash2, Upload, Wallet, ExternalLink } from 'lucide-react';
import { More, PageTop } from '@/components/nova/ui';
import { WEEK_BUDGET } from '@/lib/stake';
import { useStore, actions, exportSyncCode, importSyncCode, DEFAULT_SETTINGS } from '@/lib/store';
import { Card, Notice } from '@/components/kit';
import { NotificationSettings } from '@/components/NotificationSettings';
import { BudgetBar } from '@/components/BudgetBar';
import { CloudSyncCard } from '@/components/CloudSyncCard';
import { CountSettings } from '@/components/CountSettings';
import { BackupCard } from '@/components/BackupCard';
import { clearCache } from '@/lib/fetcher';
import { toast } from 'sonner';

const ro2 = (v: number) => v.toFixed(2).replace('.', ',');

export default function SettingsPage() {
  const s = useStore((x) => x.settings);
  const nTickets = useStore((x) => x.myTickets.length);
  const nArchive = useStore((x) => x.robotArchive.length);
  const [code, setCode] = useState('');
  const [sp, setSp] = useSearchParams();
  const grup = sp.get('grup'); // din căutare și meniu se deschide direct grupa cerută
  // link de sincronizare: #/setari?sync=COD → import (îmbinare) după confirmare
  useEffect(() => {
    const c = sp.get('sync');
    if (!c) return;
    sp.delete('sync'); setSp(sp, { replace: true });
    if (window.confirm('Importi datele din linkul de sincronizare? Se îmbină cu cele de pe acest dispozitiv (nu se șterge nimic).')) {
      importSyncCode(c).then(() => toast.success('Date sincronizate'), () => toast.error('Cod de sincronizare invalid'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const makeCode = async () => { const c = await exportSyncCode(); setCode(c); return c; };
  const copyCode = async () => { const c = await makeCode(); await Promise.resolve(navigator.clipboard?.writeText(c)).then(() => toast.success(`Cod copiat (${c.length.toLocaleString('ro-RO')} caractere)`), () => toast.error('Copiază manual din câmp')); };
  const shareLink = async () => {
    const c = await makeCode();
    const url = `${location.origin}${location.pathname}#/setari?sync=${c}`;
    if (url.length > 60000) { toast.error('Prea multe date pentru un link — folosește codul sau fișierul de backup.'); return; }
    if (navigator.share) { await navigator.share({ title: 'BETPREDICT — sincronizare', url }).catch(() => {}); }
    else { try { await navigator.clipboard?.writeText(url); toast.success('Link copiat — deschide-l pe celălalt dispozitiv'); } catch { toast.error('Copiază manual linkul din bara de adrese'); } }
  };
  const importCode = async () => { try { await importSyncCode(code); toast.success('Date sincronizate (îmbinate)'); setCode(''); } catch { toast.error('Cod invalid'); } };
  return (
    <div className="nv-page mx-auto max-w-2xl">
      <PageTop title="Setări" sub="Se salvează pe acest telefon" />
      <div className="nv-list" key={grup ?? 'toate'}>
      <More title="Buget și mize" hint={`${s.weeklyBudget ?? WEEK_BUDGET} lei pe săptămână`} icon={<Wallet />} open={grup === 'buget'}><div className="space-y-3">
        <BudgetBar />
        <div className="flex flex-wrap gap-2">{[20, WEEK_BUDGET, 100, 200].map((v) => <button key={v} type="button" className={`chip ${(s.weeklyBudget ?? WEEK_BUDGET) === v ? 'chip-on' : ''}`} onClick={() => actions.setSettings({ weeklyBudget: v })}>{v} lei</button>)}</div>
        <label className="block text-sm">Buget săptămânal (lei)<input type="number" min={0} className="input mt-1 w-32" value={s.weeklyBudget ?? WEEK_BUDGET} onChange={(e) => actions.setSettings({ weeklyBudget: Math.max(0, Number(e.target.value) || 0) })} /></label>
        <label className="block text-sm">Plafon pe zi (lei, pe toate biletele)<input type="number" min={0} className="input mt-1 w-32" placeholder={String(Math.max(1, Math.round((s.weeklyBudget ?? WEEK_BUDGET) * 0.3)))} value={s.dailyCap ?? ''} onChange={(e) => { const v = Math.max(0, Number(e.target.value) || 0); actions.setSettings({ dailyCap: v > 0 ? v : undefined }); }} /></label>
        <Notice>Un singur plafon, pe toată banca: Robot, cornere, piramidă și biletele tale. Gol = 30% din bugetul săptămânii. Când marchezi un bilet care trece peste, aplicația te întreabă.</Notice>
        <Notice>Mizele sugerate vin din buget: la 65 de lei, 3 lei pe biletele de ~10 și câte 2 lei pe cele mai mari, ca în „Ce joc azi”. Săptămâna e de luni până duminică. 0 = mizele se fac din banca ta.</Notice>
        <label className="block text-sm">Miză implicită bilet manual (lei)<input type="number" min={1} className="input mt-1 w-32" value={s.defaultStake} onChange={(e) => actions.setSettings({ defaultStake: Number(e.target.value) || 1 })} /></label>
        <label className="block text-sm">Banca ta (lei), pentru miza sugerată<input type="number" min={0} className="input mt-1 w-32" value={s.bank ?? ''} placeholder="ex. 500" onChange={(e) => actions.setSettings({ bank: Number(e.target.value) || 0 })} /></label>
        <p className="text-xs text-muted-foreground">Miza sugerată pe bilet: 0,25% din bancă la cote 80–200, 0,5% la 20–40, 1% la egaluri și biletele de 3–8, 2% sub cota 3. Biletele rare primesc miză mică, ca o serie de pierderi să nu golească banca.</p>
      </div></More>
      <More title="Câte bilete vrei" hint="Pe fiecare rubrică și cotă" icon={<SlidersHorizontal />} open={grup === 'bilete'}><CountSettings /></More>
      <More title="Deschide la Superbet" hint="În aplicație sau în browser" icon={<ExternalLink />} open={grup === 'superbet'}><SuperbetModeSetting /></More>
      <More title="Predicții și bilete" hint={`Cotă minimă ${ro2(s.minOdds)}`} icon={<Ticket />} open={grup === 'predictii'}><div className="space-y-4">
        <div className="space-y-2 text-sm">
          <p id="cota-min">Cotă minimă pe selecție: <b>{ro2(s.minOdds)}</b></p>
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby="cota-min">{[...new Set([1.15, 1.3, 1.4, 1.5, 1.6, 1.8, 2, s.minOdds])].sort((a, b) => a - b).map((v) => <button key={v} type="button" aria-pressed={s.minOdds === v} className={`chip ${s.minOdds === v ? 'chip-on' : ''}`} onClick={() => { actions.setSettings({ minOdds: v, minOddsSet: true }); clearCache(); }}>{ro2(v)}</button>)}</div>
          <p className="text-xs text-muted-foreground">Sub această cotă selecțiile nu se afișează. Cu 1,15 vezi toate meciurile; de la 1,80 în sus nu mai rămâne aproape niciunul.</p>
        </div>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1" checked={s.allowEstimatedOdds} onChange={(e) => actions.setSettings({ allowEstimatedOdds: e.target.checked })} />
          <span>Permite cote estimate în Generator<br /><span className="text-xs text-muted-foreground">Doar pentru biletele pe care le faci tu în Generator. Când lipsește cota reală, se folosește cota corectă minus o marjă de ~6%, iar selecția e marcată „cotă estimată”. Biletele Robotului vin de pe server și folosesc doar cote Superbet reale. Recomandat: dezactivat.</span></span>
        </label>
      </div></More>
      <More title="Notificări și aplicația Android" hint="Anunțuri la bilete noi și câștigate" icon={<Bell />} open={grup === 'notificari'}><NotificationSettings /></More>
      <More title="Aspect" hint={s.theme === 'dark' ? 'Temă închisă' : 'Temă deschisă'} icon={<Palette />} open={grup === 'aspect'}>
        <div className="flex gap-2">{(['dark', 'light'] as const).map((t) => <button key={t} className={`btn ${s.theme === t ? 'btn-primary' : 'btn-outline'}`} onClick={() => actions.setSettings({ theme: t })}>{t === 'dark' ? 'Întunecat' : 'Luminos'}</button>)}</div>
      </More>
      <More title="Sincronizare și copie de rezervă" hint="Telefon, PC și fișier" icon={<RefreshCcw />} open={grup === 'sincronizare' || !!sp.get('sync')}><div className="space-y-4">
      <CloudSyncCard />
      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Mută cu un cod sau un link</h2>
        <p className="text-sm text-muted-foreground">Biletele tale ({nTickets}), biletele „L-am pus”, arhiva biletelor generate în aplicație ({nArchive}), piramida și setările se mută cu un <b>cod</b> sau un <b>link</b>. Fără cont și fără server: datele merg direct de la tine la tine, iar la import se <b>îmbină</b> (nu se șterge nimic). Biletele și piramida Robotului din pipeline sunt deja pe server, vizibile pe orice dispozitiv.</p>
        <div className="grid grid-cols-2 gap-2">
          <button className="btn btn-primary" onClick={shareLink}><Share2 className="h-4 w-4" />Trimite link</button>
          <button className="btn btn-outline" onClick={copyCode}><Copy className="h-4 w-4" />Copiază codul</button>
        </div>
        <textarea className="input h-24 font-mono text-xs" placeholder="Lipește aici codul (începe cu BP1…) de pe celălalt dispozitiv" value={code} onChange={(e) => setCode(e.target.value)} />
        <button className="btn btn-outline w-full" disabled={!code.trim().startsWith('BP')} onClick={importCode}><Upload className="h-4 w-4" />Importă codul</button>
        <p className="text-[11px] text-muted-foreground">Atenție: oricine are codul/linkul îți poate vedea biletele locale. Nu conține parole sau chei.</p>
      </Card>
      <BackupCard />
      </div></More>
      <More title="Resetare și siguranță" hint="Valorile inițiale, joc responsabil" icon={<ShieldCheck />} open={grup === 'siguranta'}><div className="space-y-3">
        <button className="btn btn-outline" onClick={() => { if (!window.confirm('Resetezi toate setările (buget, bancă, mize)?')) return; actions.setSettings(DEFAULT_SETTINGS); toast.success('Setări resetate'); }}><Trash2 className="h-4 w-4" />Resetează setările</button>
      <Notice>Securitate: aplicația citește doar fișiere JSON publice, generate în GitHub Actions. Cheia API BSD nu ajunge niciodată în browser.</Notice>
      <Notice tone="warn">Joc responsabil: stabilește-ți o limită de pierdere lunară și respect-o. Niciun model nu garantează profit.</Notice>
      </div></More>
      </div>
    </div>
  );
}
