import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Activity, Archive, BarChart3, Bell, Calculator, FileText, Flag, Layers, LibraryBig, LineChart, Palette, RefreshCcw, Search, Settings, Star, Ticket, Trophy, Wallet, type LucideIcon, SlidersHorizontal } from 'lucide-react';
import { Sheet } from '@/components/kit';
import { useDays } from '@/lib/hooks';
import { addDays, dayLabel, roDay, roTime, todayRo } from '@/lib/format';
import { SECTIONS } from '@/lib/sections';
import { SecMark } from './ui';

type Item = { to: string; name: string; hint: string; words?: string; icon: LucideIcon };
const PLACES: Item[] = [
  { to: '/bilete?fila=top', name: 'Ce joc azi', hint: 'Lista scurtă de azi și progresul ei', words: 'top azi primele cele mai bune recomandate', icon: Ticket },
  { to: '/statistici?rubrica=castigate', name: 'Bilete câștigate', hint: 'Toate, cu selecțiile lor', words: 'castigatoare iesite reusite', icon: Trophy },
  { to: '/bilete?fila=limita', name: 'Pierdute la limită', hint: 'Au lipsit unul sau două meciuri', words: 'aproape ratate pierdute', icon: Archive },
  { to: '/bilete?fila=istoric', name: 'Bilete terminate', hint: 'Câștigate și pierdute, pe zile', words: 'istoric pierdute', icon: Archive },
  { to: '/predictii', name: 'Predicții recomandate', hint: 'Selecțiile din care se fac biletele', words: 'ponturi selectii top', icon: Star },
  { to: '/predictii?sa=1&zi=toate', name: 'Victorii SuperAvantaj', hint: 'Câștigă și la 2 goluri avans', words: 'superavantaj 1x2 favorit victorie', icon: Star },
  { to: '/predictii?mod=ss', name: 'Piețe speciale', hint: 'Cornere, reprize, cartonașe', words: 'cornere masurat stil supersocial', icon: Flag },
  { to: '/predictii?mod=all', name: 'Toate meciurile', hint: 'Predicția fiecărui meci, cu filtre', words: 'meciuri filtre liga cote', icon: LibraryBig },
  { to: '/predictii?mod=exp', name: 'Experimente', hint: 'Se testează, nu intră pe bilete', words: 'experimental hartie', icon: FileText },
  { to: '/piramida?pista=sa', name: 'Piramida SuperAvantaj', hint: 'Un favorit pe zi', words: 'pas treapta serie', icon: Layers },
  { to: '/piramida?pista=145', name: 'Piramida 1,45', hint: 'Jumătate din bancă pe pas', words: 'pas treapta serie', icon: Layers },
  { to: '/piramida?pista=alte', name: 'Piramida ta', hint: 'Alegi tu biletele și treptele', words: 'manuala alte piramide', icon: Layers },
  { to: '/generator', name: 'Generator', hint: 'Fă-ți propriul bilet', words: 'bilet manual bet builder', icon: Calculator },
  { to: '/statistici', name: 'Statistici', hint: 'Pe rubrici', words: 'cifre roi rezultate', icon: BarChart3 },
  { to: '/statistici?rubrica=bani', name: 'Banii mei', hint: 'Cât am pus și cât am luat', words: 'bilant profit castig depus retras cont miza', icon: Wallet },
  { to: '/statistici?rubrica=banca', name: 'Banca și simulare', hint: 'Profit pe zile', words: 'bani profit simulator', icon: LineChart },
  { to: '/statistici?rubrica=sanatate', name: 'Sănătatea predicțiilor', hint: 'Estimat față de ieșit', words: 'calibrare', icon: Activity },
  { to: '/setari?grup=buget', name: 'Buget și mize', hint: 'Plafon pe zi și pe săptămână', words: 'bani limita banca miza', icon: Wallet },
  { to: '/setari?grup=bilete', name: 'Câte bilete vrei', hint: 'Pe fiecare rubrică și cotă', words: 'numar bilete limita cate setari cota', icon: SlidersHorizontal },
  { to: '/setari?grup=notificari', name: 'Notificări și aplicația Android', hint: 'Anunțuri pe telefon', words: 'alerte apk telefon', icon: Bell },
  { to: '/setari?grup=sincronizare', name: 'Sincronizare și copie', hint: 'Telefon și PC', words: 'backup gist cod', icon: RefreshCcw },
  { to: '/setari?grup=aspect', name: 'Aspect', hint: 'Temă închisă sau deschisă', words: 'tema dark light culoare', icon: Palette },
  { to: '/setari', name: 'Setări', hint: 'Toate', icon: Settings },
];
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Caută orice: o pagină, o rubrică sau un meci din următoarele zile. */
export function SearchSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <Body onClose={onClose} /> : null;
}

const NONE: string[] = [];
function Body({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const needle = plain(q.trim());
  const today = todayRo();
  const searching = needle.length >= 2;
  const dates = useMemo(() => [today, addDays(today, 1), addDays(today, 2)], [today]);
  const days = useDays(searching ? dates : NONE);
  const words = needle.split(/\s+/).filter(Boolean);
  const hit = (txt: string) => { const p = plain(txt); return words.every((w) => p.includes(w)); };
  const secs = SECTIONS.filter((s) => !needle || hit(`${s.name} ${s.hint} bilete`));
  const places = PLACES.filter((p) => !needle || hit(`${p.name} ${p.hint} ${p.words ?? ''}`));
  const matches = !searching ? [] : (days.data ?? []).flatMap((d) => d?.matches ?? [])
    .filter((m) => hit(`${m.home.name} ${m.away.name} ${m.league.name}`))
    .sort((a, b) => a.kickoff_utc.localeCompare(b.kickoff_utc)).slice(0, 12);
  return (
    <Sheet open onClose={onClose} title="Caută în aplicație">
      <label className="nv-search nv-search-lg">
        <Search className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Echipă, rubrică sau setare" aria-label="Caută" enterKeyHint="search" />
      </label>
      {searching && (matches.length > 0 || days.loading) && (
        <section className="mt-4">
          <h3 className="nv-label">Meciuri</h3>
          {days.loading && !matches.length ? <p className="nv-none">Se caută meciurile…</p> : (
            <div className="nv-list">
              {matches.map((m) => (
                <Link key={m.id} to={`/meci/${m.id}?zi=${roDay(m.kickoff_utc)}`} onClick={onClose} className="nv-row">
                  <span className="min-w-0 flex-1"><span className="nv-row-name">{m.home.name} – {m.away.name}</span><span className="nv-row-hint">{dayLabel(roDay(m.kickoff_utc))}, {roTime(m.kickoff_utc)} · {m.league.name}</span></span>
                </Link>
              ))}
            </div>
          )}
        </section>
      )}
      {secs.length > 0 && (
        <section className="mt-4">
          <h3 className="nv-label">Rubrici de bilete</h3>
          <div className="nv-tiles">
            {secs.map((s) => <Link key={s.id} to={`/statistici?rubrica=${s.id}`} onClick={onClose}><SecMark id={s.id} size="sm" /><span className="truncate">{s.name}</span></Link>)}
          </div>
        </section>
      )}
      {places.length > 0 && (
        <section className="mt-4">
          <h3 className="nv-label">Pagini</h3>
          <div className="nv-list">
            {places.map((p) => (
              <Link key={p.to} to={p.to} onClick={onClose} className="nv-row">
                <span className="nv-ico" aria-hidden><p.icon /></span>
                <span className="min-w-0 flex-1"><span className="nv-row-name">{p.name}</span><span className="nv-row-hint">{p.hint}</span></span>
              </Link>
            ))}
          </div>
        </section>
      )}
      {needle && !secs.length && !places.length && !matches.length && !days.loading && <p className="nv-none mt-4">Nimic pentru „{q.trim()}”. Meciurile se caută în următoarele 3 zile.</p>}
    </Sheet>
  );
}

/** Deschide căutarea de oriunde. */
export const openSearch = () => window.dispatchEvent(new Event('bp:search'));
