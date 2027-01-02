import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './fonts.css'
import './index.css'
import './casa.css'
import './nova.css'
import App from './App.tsx'
import { startCloudSync } from './lib/cloudSync'
import { startAutoBackup } from './lib/backup'
import { focusNotifications, startCountSync } from './lib/counts'
import { startAutoRefresh } from './lib/autoRefresh'

// tema se aplică înainte de primul render (fără „flash” alb)
try {
  const st = JSON.parse(localStorage.getItem('betpredict.v3') || '{}');
  document.documentElement.classList.toggle('dark', (st.settings?.theme ?? 'dark') === 'dark');
} catch { document.documentElement.classList.add('dark'); }

// sincronizarea biletelor prin Gist (doar dacă utilizatorul a pus un token pe acest dispozitiv)
startCloudSync()
// copie de rezervă automată (IndexedDB + Descărcări/BetPredict în aplicația Android)
startAutoBackup()
focusNotifications(); startCountSync()
// date noi de la Robot: apar singure, fără „Reîmprospătează”
startAutoRefresh()

// splash animat: o dată pe sesiune (vezi index.html, plafon 1.1 s); dispare după primul frame randat,
// dar nu mai devreme de ~700 ms de la deschidere ca animația logo-ului să se termine. Nu blochează datele.
requestAnimationFrame(() => setTimeout(() => {
  const el = document.getElementById('bp-splash'); if (!el) return;
  el.classList.add('out'); setTimeout(() => el.remove(), 300);
}, Math.max(0, 700 - performance.now())));
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// ── Service worker: înregistrare + auto-update agresiv ───────────────────────
// Fără asta, un SW vechi (cache-first) rămânea „blocat" și servea la nesfârșit
// versiunea veche a aplicației, oricâte deploy-uri se făceau. Acum:
//  - verificăm sw.js mereu proaspăt (updateViaCache: 'none')
//  - forțăm update la fiecare încărcare + la interval
//  - când se activează o versiune nouă, reîncărcăm pagina o singură dată
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // curățenie: dezactivează orice service worker vechi (v2) care nu e sw.js-ul curent
    navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => {
      const url = r.active?.scriptURL ?? r.waiting?.scriptURL ?? r.installing?.scriptURL ?? '';
      if (url && !url.endsWith(`${import.meta.env.BASE_URL}sw.js`.replace(/^\.\//, '/')) && !url.endsWith('/sw.js')) r.unregister();
    })).catch(() => {});
    setTimeout(() => sessionStorage.removeItem('bp-chunk-reload'), 10000);
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' })
      .then((reg) => {
        reg.update();
        setInterval(() => reg.update().catch(() => {}), 60 * 1000);
        reg.addEventListener('updatefound', () => {
          const sw = reg.installing;
          if (!sw) return;
          sw.addEventListener('statechange', () => {
            if (sw.state === 'installed' && navigator.serviceWorker.controller) {
              sw.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });
      })
      .catch(() => {});

    // Versiune nouă activă: în primele secunde după deschidere reîncărcăm imediat (utilizatorul
    // n-a apucat să facă nimic); mai târziu arătăm un banner „Versiune nouă · Reîncarcă”, ca să
    // nu reîncărcăm pagina sub degetul lui (un reload în mijlocul unei atingeri pare „buton mort”).
    let reloaded = false;
    // prima instalare a service worker-ului (fără controller anterior) nu e o versiune nouă: nu reîncărcăm,
    // altfel un link direct (#/edge?tab=banca etc.) se reîncarcă de 1–2 ori la prima deschidere
    const hadController = !!navigator.serviceWorker.controller;
    const loadedAt = performance.now();
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded || !hadController) return;
      if (performance.now() - loadedAt < 10000 || document.visibilityState === 'hidden') {
        reloaded = true;
        window.location.reload();
        return;
      }
      showUpdateBanner(() => { reloaded = true; window.location.reload(); });
    });
    // Taburile ținute deschise (Brave/Chrome pe mobil le „înghețează” și le restaurează) nu reîncarcă
    // index.html, iar sw.js nu se schimbă la fiecare deploy => nu apare niciun controllerchange.
    // Verificăm direct dacă index.html publicat cere alt bundle decât cel rulat acum.
    const myBundle = [...document.scripts].map((x) => x.src).find((x) => /assets\/index-[^/]+\.js/.test(x))?.match(/index-[^/]+\.js/)?.[0];
    let lastCheck = 0;
    const checkBuild = async (fromHidden: boolean, tries = 3) => {
      if (!myBundle || reloaded) return;
      lastCheck = Date.now();
      try {
        const html = await (await fetch(`${import.meta.env.BASE_URL}index.html?t=${Date.now()}`, { cache: 'no-store' })).text();
        const live = html.match(/assets\/(index-[^"']+\.js)/)?.[1];
        if (!live || live === myBundle) return;
        if (fromHidden || performance.now() - loadedAt < 15000) { reloaded = true; window.location.reload(); }
        else showUpdateBanner(() => { reloaded = true; window.location.reload(); });
      } catch {
        // telefonul abia s-a trezit și rețeaua nu e gata: mai încercăm de câteva ori, altfel rămâne versiunea veche
        if (tries > 0) setTimeout(() => void checkBuild(fromHidden, tries - 1), 3000);
      }
    };
    void checkBuild(false);
    setInterval(() => void checkBuild(false), 2 * 60 * 1000);
    // la schimbarea paginii din aplicație: dacă a apărut o versiune nouă, o luăm chiar atunci (nu se pierde nimic)
    window.addEventListener('hashchange', () => {
      if (document.getElementById('bp-update-banner') && !reloaded) { reloaded = true; window.location.reload(); }
      else if (Date.now() - lastCheck > 30_000) void checkBuild(false);
    });
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') hiddenAt = performance.now();
      else if (hiddenAt) void checkBuild(true);
    });
    window.addEventListener('pageshow', (e) => { if (e.persisted) void checkBuild(true); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && document.getElementById('bp-update-banner') && !reloaded) {
        reloaded = true; window.location.reload();
      }
    });
  });
}

function showUpdateBanner(onReload: () => void) {
  if (document.getElementById('bp-update-banner')) return;
  const bar = document.createElement('div');
  bar.id = 'bp-update-banner';
  bar.setAttribute('role', 'status');
  bar.style.cssText = 'position:fixed;left:50%;top:calc(8px + var(--safe-top, 0px));transform:translateX(-50%);z-index:100;display:flex;gap:10px;align-items:center;padding:8px 8px 8px 14px;border-radius:999px;background:hsl(var(--card));color:hsl(var(--foreground));border:1px solid hsl(var(--glass-border));box-shadow:0 10px 30px -10px rgb(0 0 0/.5);font:600 13px system-ui,sans-serif;max-width:calc(100vw - 24px)';
  const txt = document.createElement('span');
  txt.textContent = 'Versiune nouă disponibilă';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Reîncarcă';
  btn.style.cssText = 'border:0;border-radius:999px;padding:8px 14px;background:hsl(var(--primary));color:hsl(var(--primary-foreground));font:700 13px system-ui,sans-serif;min-height:36px';
  btn.addEventListener('click', onReload);
  bar.append(txt, btn);
  document.body.appendChild(bar);
}
