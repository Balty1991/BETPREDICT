import { NavLink, Outlet, Link, useLocation } from 'react-router';
import { RotateCw, Settings, Moon, Sun, Home, List, Ticket, Layers, BarChart3, Calculator, Menu, Search, Trophy, Wallet, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { useMeta, useNow } from '@/lib/hooks';
import { useStore, actions } from '@/lib/store';
import { dayLabel, longDay, roDay, todayRo, roDateTime, roTime } from '@/lib/format';
import { SlipBar } from './Slip';
import { WinWatcher } from './WinWatcher';
import { WeakAskSheet } from './WeakAsk';
import { usePullToRefresh } from '@/lib/gestures';
import { clearCache, refreshIfNew } from '@/lib/fetcher';
import { toast } from 'sonner';
import { ErrorBoundary } from './ErrorBoundary';
import { Suspense } from 'react';
import { Loading, Sheet } from './kit';
import { NavRow } from './nova/ui';
import { SearchSheet } from './nova/SearchSheet';

/** Navigarea principală: doar produsele de bază. */
const NAV = [
  { to: '/', label: 'Acasă', icon: Home, end: true },
  { to: '/predictii', label: 'Predicții', icon: List },
  { to: '/bilete', label: 'Bilete', icon: Ticket },
  { to: '/piramida', label: 'Piramidă', icon: Layers },
  { to: '/statistici', label: 'Statistici', icon: BarChart3 },
];

/** Meniul din colț: tot ce nu e în bara de jos, pe grupe. */
const MENU = [
  { title: 'Unelte', items: [
    { to: '/generator', label: 'Generator', hint: 'Fă-ți propriul bilet', icon: Calculator },
    { to: '/statistici?rubrica=castigate', label: 'Bilete câștigate', hint: 'Toate, cu selecțiile lor', icon: Trophy },
  ] },
  { title: 'Aplicația', items: [
    { to: '/setari?grup=buget', label: 'Buget și mize', hint: 'Plafonul pe zi și pe săptămână', icon: Wallet },
    { to: '/setari?grup=bilete', label: 'Câte bilete vrei', hint: 'Pe fiecare rubrică și cotă', icon: SlidersHorizontal },
    { to: '/setari', label: 'Setări', hint: 'Notificări, sincronizare, copie', icon: Settings },
  ] },
];
const ORDER = [...NAV.map((n) => n.to), '/generator', '/setari'];

function MenuSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const theme = useStore((s) => s.settings.theme);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet open={open} onClose={onClose} title="Meniu">
      {MENU.map((g) => (
        <section key={g.title} className="mb-4">
          <h3 className="nv-label">{g.title}</h3>
          <div className="nv-list">
            {g.items.map((m) => <NavRow key={m.to} to={m.to} onClick={onClose} mark={<span className="nv-ico"><m.icon /></span>} name={m.label} hint={m.hint} />)}
          </div>
        </section>
      ))}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="nv-btn2" onClick={() => actions.setSettings({ theme: theme === 'dark' ? 'light' : 'dark' })}>{theme === 'dark' ? <Sun /> : <Moon />}{theme === 'dark' ? 'Temă deschisă' : 'Temă închisă'}</button>
        <button type="button" className="nv-btn2" disabled={busy} title="Ca închis și redeschis" onClick={() => { setBusy(true); void hardRefresh(); }}><RotateCw className={cn(busy && 'animate-spin')} />Reîmprospătează</button>
      </div>
      <p className="more-foot">Estimări, nu garanții. Marja casei e reală. Joacă doar ce îți permiți să pierzi. 18+</p>
    </Sheet>
  );
}

function ageLabel(iso: string, now: number): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'acum mai puțin de un minut';
  if (min < 60) return `acum ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `acum ${h} h`;
  return `acum ${Math.floor(h / 24)} zile`;
}

function statusCopy(m: { status?: string } | null | undefined): { dot: string; short: string } {
  if (!m?.status) return { dot: 'bg-muted-foreground', short: 'stare necunoscută' };
  if (m.status === 'ok') return { dot: 'bg-emerald-500', short: 'date la zi' };
  if (m.status === 'stale') return { dot: 'bg-rose-500', short: 'date vechi' };
  return { dot: 'bg-amber-500', short: 'date parțiale' };
}

/** Un singur anunț, pe orice pagină: nu se pot citi datele sau sunt vechi. */
function DataNotice() {
  const meta = useMeta();
  const now = useNow();
  const at = meta.data?.generated_at;
  if (meta.loading && !meta.data) return null;
  const h = at ? (now - Date.parse(at)) / 3600_000 : 0;
  if (at && h < 12) return null;
  return <p role="status" className="nv-notice">{at ? <><b>Date vechi.</b> Ultima actualizare: {dayLabel(roDay(at)).toLowerCase()}, {roTime(at)}. Biletele și cotele pot fi schimbate.</> : <><b>Nu pot citi datele.</b> Verifică internetul, apoi trage pagina în jos.</>}</p>;
}

function StatusDot() {
  const meta = useMeta();
  const m = meta.data;
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const box = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!m?.generated_at) return;
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [m?.generated_at]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || pop.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const copy = statusCopy(m);
  const when = m?.generated_at ? `Actualizat ${roDateTime(m.generated_at)}, ora României` : 'Fără timestamp. Nu știu când s-au actualizat datele.';
  const age = m?.generated_at ? ageLabel(m.generated_at, now) : '';
  const summary = `${copy.short}. ${when}${m?._source === 'legacy' ? ' Sursă veche, fișierele din data/.' : ''}`;
  const q = m?.quota?.effective_remaining;
  return (
    <div ref={box} className="relative">
      <button type="button" className="casa-tool" aria-expanded={open} aria-haspopup="dialog" aria-label={summary} onClick={() => setOpen((v) => !v)}>
        <span className={cn('h-2 w-2 shrink-0 rounded-full', copy.dot)} aria-hidden />
        {m?.generated_at ? <time dateTime={m.generated_at}>{roTime(m.generated_at)}</time> : <span>fără oră</span>}
        <span className="hidden lg:inline">{copy.short}</span>
        {q != null && <span className="hidden md:inline">API {q.toLocaleString('ro-RO')}</span>}
      </button>
      {open && createPortal(
        <div ref={pop} role="dialog" aria-label="Prospețimea datelor" className="fresh-pop fixed right-3 z-[80] w-[min(18rem,calc(100vw-1.5rem))] border bg-card p-3 text-left text-xs shadow-lg" style={{ top: 'calc(3.25rem + var(--safe-top))' }}>
          <div className="flex items-center gap-2 font-bold text-foreground"><span className={cn('h-2 w-2 rounded-full', copy.dot)} aria-hidden />{copy.short}</div>
          {m?.generated_at ? <time dateTime={m.generated_at} className="mt-1 block text-muted-foreground">{roDateTime(m.generated_at)}, ora României{age ? ` · ${age}` : ''}</time> : <p className="mt-1 text-muted-foreground">Nu există timestamp de publicare.</p>}
          {m?._source === 'legacy' && <p className="mt-2 text-muted-foreground">Sursă veche: se folosesc fișierele din data/, nu contractul api/.</p>}
          {m?.status === 'degraded' && <p className="mt-2 text-muted-foreground">Date parțiale: o parte din surse nu s-a actualizat.</p>}
          {m?.status === 'stale' && <p className="mt-2 text-muted-foreground">Datele sunt marcate vechi. Nu sunt un semnal nou.</p>}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** „Reîmprospătează”: la fel ca închis + deschis aplicația — cere versiunea nouă a aplicației, golește
 *  cache-urile (date și fișiere) și reîncarcă de la zero. Fără internet doar reîncarcă (ca să nu pierdem varianta offline). */
async function hardRefresh() {
  try {
    if (navigator.onLine && 'serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(async (r) => {
        await r.update().catch(() => {});
        r.waiting?.postMessage({ type: 'SKIP_WAITING' });
      }));
    }
    if (navigator.onLine && 'caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch { /* oricum reîncărcăm */ }
  try { sessionStorage.removeItem('bp-chunk-reload'); } catch { /* fără stocare */ }
  window.location.reload();
}

export function Layout() {
  const theme = useStore((s) => s.settings.theme);
  const loc = useLocation();
  useEffect(() => { document.documentElement.classList.toggle('dark', theme === 'dark'); }, [theme]);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = document.documentElement; el.classList.add('bp-shell');
    return () => el.classList.remove('bp-shell');
  }, []);
  const sub = new URLSearchParams(loc.search).get('rubrica');
  useEffect(() => { scroller.current?.scrollTo(0, 0); window.scrollTo(0, 0); }, [loc.pathname, sub]);
  const rank = (p: string) => { const i = ORDER.findIndex((to) => (to === '/' ? p === '/' : p.startsWith(to))); return i < 0 ? 10 : i; };
  const [more, setMore] = useState(false);
  const closeMore = useCallback(() => setMore(false), []);
  const [find, setFind] = useState(false);
  const closeFind = useCallback(() => setFind(false), []);
  useEffect(() => {
    const on = () => setFind(true);
    window.addEventListener('bp:search', on);
    return () => window.removeEventListener('bp:search', on);
  }, []);
  const [navState, setNavState] = useState<{ path: string; dir: 'fwd' | 'back' }>(() => ({ path: loc.pathname, dir: 'fwd' }));
  if (navState.path !== loc.pathname) setNavState({ path: loc.pathname, dir: rank(loc.pathname) >= rank(navState.path) ? 'fwd' : 'back' });
  const dir = navState.dir;
  const [gen, setGen] = useState(0);
  useEffect(() => {
    const on = (e: PointerEvent) => { if (e.pointerType === 'touch' && (e.target as HTMLElement)?.closest?.('button, a, [role=button]')) navigator.vibrate?.(6); };
    window.addEventListener('pointerdown', on, { passive: true });
    return () => window.removeEventListener('pointerdown', on);
  }, []);
  const pull = usePullToRefresh(scroller, () => { clearCache(); setGen((g) => g + 1); void refreshIfNew().then((ok) => (ok ? toast.success('Date reîmprospătate') : toast.error('Nu pot citi datele. Verifică internetul.'))); });
  return (
    <div className="app-shell casa-shell flex flex-col overflow-hidden">
      <header className="casa-top relative z-30 shrink-0 pt-[var(--safe-top)]">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 md:px-6">
          <Link to="/" className="casa-brand" aria-label="BetPredict, acasă">
            <span className="brand-dot" aria-hidden>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 19V14" /><path d="M10 19V10" /><path d="M15 19v-6" /><path d="M4 9.5 10 5l4 3.5L20 4" /><path d="M16.5 4H20v3.5" /></svg>
            </span>
            <span className="flex flex-col leading-none">
              <span className="casa-name">Bet<b>Predict</b></span>
              <span className="casa-tag">{longDay(todayRo())}</span>
            </span>
          </Link>
          <nav className="ml-4 hidden items-center gap-1 md:flex" aria-label="Navigare">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cn('casa-tab casa-tab-desk', isActive && 'is-on')}>
                <n.icon className="h-4 w-4" />{n.label}
              </NavLink>
            ))}
          </nav>
          <div className="casa-tools ml-auto">
            <StatusDot />
            <button type="button" className="casa-tool" aria-label="Caută în aplicație" onClick={() => setFind(true)}><Search className="h-[18px] w-[18px]" /></button>
            <button type="button" className="casa-tool" aria-label="Meniu" aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(true)}><Menu className="h-[18px] w-[18px]" /></button>
          </div>
        </div>
      </header>
      <div id="bp-scroll" ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-y-contain">
      {pull > 0 && <div aria-hidden className="ptr" style={{ height: pull }}><span className={cn('ptr-ring', pull >= 70 && 'ptr-ready')} style={{ ['--ptr' as string]: `${Math.min(100, pull / 0.7)}%`, transform: `rotate(${pull * 2}deg) scale(${0.6 + Math.min(1, pull / 70) * 0.4})` }} /></div>}
      <main className="mx-auto max-w-6xl px-4 pb-8 pt-4 md:px-6 md:py-6">
        <DataNotice key={gen} />
        <div className="min-h-[60vh]"><ErrorBoundary key={loc.pathname}><Suspense fallback={<Loading />}><div key={`${loc.pathname}-${gen}`} className={`page-enter page-${dir}`}><Outlet /></div></Suspense></ErrorBoundary></div>
        <footer className="casa-foot">
          Estimări, nu garanții. 18+
        </footer>
      </main>
      </div>
      <SlipBar />
      <nav className="casa-nav md:hidden" aria-label="Navigare principală">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end}
            onClick={(e) => {
              if (loc.pathname === n.to && !loc.search) { e.preventDefault(); document.getElementById('bp-scroll')?.scrollTo({ top: 0, behavior: 'smooth' }); }
            }}
            className={({ isActive }) => cn('casa-tab', isActive && 'is-on')}>
            {({ isActive }) => (
              <>
                <span className="casa-tab-ico"><n.icon className="h-[20px] w-[20px]" strokeWidth={isActive ? 2.3 : 1.8} /></span>
                <span>{n.label}</span>
              </>
            )}
          </NavLink>
        ))}
      </nav>
      <MenuSheet open={more} onClose={closeMore} />
      <SearchSheet open={find} onClose={closeFind} />
      <WinWatcher /><WeakAskSheet />
    </div>
  );
}
