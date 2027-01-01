import { useEffect, useRef, useState } from 'react';
import { Download, Upload, History, Save } from 'lucide-react';
import { toast } from 'sonner';
import { Card, Notice } from '@/components/kit';
import { autoSaveNow, autoStatus, downloadBackup, listSnapshots, onAutoStatus, restoreBackup, restoreSnapshot, setAutoBackup, type AutoStatus } from '@/lib/backup';
import { isNativeApp } from '@/lib/native';
import { useStore } from '@/lib/store';

const dRo = (d: string) => d.split('-').reverse().join('.');
const when = (ms: number) => (ms ? new Date(ms).toLocaleString('ro-RO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'niciodată');

function afterImport(extras: number, what: string) {
  if (extras > 0) {
    toast.success(`${what} — se reîncarcă pentru piramidele și presetările tale`);
    setTimeout(() => location.reload(), 1200);
  } else toast.success(what);
}

/** Export / import ca fișier + salvarea automată (ultimele 7 zile, plus fișier în telefon în aplicația Android). */
export function BackupCard() {
  const nTickets = useStore((x) => x.myTickets.length);
  const nArchive = useStore((x) => x.robotArchive.length);
  const file = useRef<HTMLInputElement>(null);
  const [st, setSt] = useState<AutoStatus>(autoStatus());
  const [now] = useState(() => Date.now());
  const [snaps, setSnaps] = useState<Awaited<ReturnType<typeof listSnapshots>>>([]);
  const native = isNativeApp();
  useEffect(() => onAutoStatus(setSt), []);
  useEffect(() => { void listSnapshots().then(setSnaps); }, [st.lastAuto]);

  const imp = async (f: File) => {
    try { const r = restoreBackup(await f.text()); afterImport(r.extras, 'Date importate (îmbinate)'); }
    catch { toast.error('Fișier invalid'); }
  };
  const restore = async (day: string) => {
    if (!window.confirm(`Restaurezi copia din ${dRo(day)}? Se îmbină cu datele de acum (nu se șterge nimic).`)) return;
    try { const r = await restoreSnapshot(day); afterImport(r.extras, `Copia din ${dRo(day)} restaurată`); }
    catch (e) { toast.error(String((e as Error)?.message ?? e)); }
  };
  // WebView-ul aplicației Android ignoră descărcările: acolo fișierul îl scrie codul nativ
  const exp = async () => {
    if (!native) { downloadBackup(); return; }
    await autoSaveNow(true);
    const s = autoStatus();
    if (s.error) toast.error(s.error); else toast.success('Salvat în Descărcări › BetPredict');
  };
  const stale = !native && now - st.lastFile > 7 * 86400_000;

  return (
    <Card className="space-y-3 p-4">
      <h2 className="flex items-center gap-2 font-semibold"><Save className="h-4 w-4 text-primary" />Copie de rezervă</h2>
      <p className="text-sm text-muted-foreground">
        Biletele tale ({nTickets}), arhiva biletelor generate ({nArchive}), piramidele tale (bancă, cicluri, retrageri), presetările generatorului și setările.
        Importul <b>îmbină</b> datele, nu șterge nimic.
      </p>
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary" onClick={() => void exp()}><Download className="h-4 w-4" />Export fișier</button>
        <button className="btn btn-outline" onClick={() => file.current?.click()}><Upload className="h-4 w-4" />Import fișier</button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void imp(f); }} />
      </div>

      <div className="rounded-lg border border-border p-3 space-y-2">
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1" checked={st.enabled} onChange={(e) => setAutoBackup(e.target.checked)} />
          <span>Salvare automată<br />
            <span className="text-xs text-muted-foreground">
              La fiecare schimbare, o copie pe zi, ultimele 7 zile, pe acest dispozitiv.
              {native ? ' În aplicație, copia se scrie și ca fișier în Descărcări › BetPredict (betpredict-auto.json): rămâne și dacă dezinstalezi aplicația și o poți importa oriunde.' : ''}
            </span>
          </span>
        </label>
        <div className="text-xs text-muted-foreground">
          Ultima salvare automată: <b className="text-foreground">{when(st.lastAuto)}</b>
          {native && st.nativePath ? <> · fișier în <b className="text-foreground">{st.nativePath}</b></> : null}
        </div>
        {st.error ? <div className="text-xs text-destructive">{st.error}</div> : null}
        <button className="btn btn-outline" onClick={() => autoSaveNow(true).then(() => toast.success('Salvat'))}><Save className="h-4 w-4" />Salvează acum</button>
        {snaps.length > 0 && (
          <div className="space-y-1 pt-1">
            <div className="flex items-center gap-1 text-xs font-medium"><History className="h-3.5 w-3.5" />Copii automate</div>
            {snaps.map((s) => (
              <div key={s.day} className="flex items-center justify-between gap-2 text-xs">
                <span>{dRo(s.day)} · {new Date(s.at).toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' })} · <span className="num">{s.tickets}</span> bilete</span>
                <button className="btn btn-ghost min-h-0 px-2 py-1 text-xs" onClick={() => restore(s.day)}>Restaurează</button>
              </div>
            ))}
          </div>
        )}
      </div>
      {stale && st.enabled && (
        <Notice tone="warn">În browser, copiile automate se șterg odată cu datele site-ului. Exportă din când în când un fișier (ultimul: {when(st.lastFile)}) sau pornește sincronizarea prin GitHub de mai sus.</Notice>
      )}
    </Card>
  );
}
