import { refreshIfNew } from './fetcher';

/** Verifică date noi la deschidere, la revenirea în aplicație, când revine rețeaua și la 2 minute cât e deschisă. */
export function startAutoRefresh() {
  let last = 0;
  const check = async (tries = 3) => {
    if (document.visibilityState === 'hidden') return;
    last = Date.now();
    if (!(await refreshIfNew()) && tries > 0) setTimeout(() => void check(tries - 1), 3000);
  };
  setTimeout(() => void check(), 5000);
  setInterval(() => void check(0), 2 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void check(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) void check(); });
  window.addEventListener('online', () => void check());
  window.addEventListener('hashchange', () => { if (Date.now() - last > 30_000) void check(0); });
}
