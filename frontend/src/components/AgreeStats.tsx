import { Handshake } from 'lucide-react';
import { alsoBy, useAgree, type AgreeDoc, type AgreeGroup } from '@/lib/agree';
import { dayLabel } from '@/lib/format';
import type { Ticket, TicketLeg } from '@/lib/types';

/** Semnul de pe o selecție aleasă și de altă analiză. */
export function AlsoBy({ t, l }: { t: Ticket; l: TicketLeg }) {
  const s = alsoBy(useAgree(), t, l);
  return s ? <div className="nv-also"><Handshake aria-hidden />{s}</div> : null;
}

const both = (d: AgreeDoc) => (['sa', 'rest'] as const).reduce((a, g) => a + d.groups[g].app_claude.start.n + d.groups[g].app_muse.start.n, 0);
const now = (d: AgreeDoc) => Object.keys(d.who).length;
export const agreeLine = (d: AgreeDoc) => (both(d) < d.min ? `${now(d)} în joc, ${both(d)} terminate` : `${both(d)} selecții terminate`);

const ROWS = [['app_claude', 'Aplicația și Claude'], ['app_muse', 'Aplicația și Muse'], ['app', 'Doar aplicația'], ['claude', 'Doar Claude'], ['muse', 'Doar Muse']] as const;
const cell = (g: AgreeGroup) => (g.start.n >= 10 ? Math.round(100 * (g.start.avg ?? 0)) : '–');

function verdict(g: AgreeDoc['groups']['sa'], full: number): string {
  const a = g.app_claude.start, b = g.app.start;
  if (a.n < 30 || b.n < 30) return 'Încă prea puține ca să spună ceva.';
  const gap = (a.avg ?? 0) - (b.avg ?? 0), err = 2 * Math.hypot(a.se ?? 0, b.se ?? 0);
  if (Math.abs(gap) <= err) return 'Aplicația cu Claude față de aplicația singură: diferența poate fi doar noroc.';
  if (gap < 0) return 'Cele alese împreună nu merg mai bine.';
  return a.n < full ? 'Cele alese împreună merg mai bine până acum. Mai strângem.' : 'Cele alese împreună merg mai bine. Merită preferate în listă.';
}

/** Ajută potrivirea analizelor? Cât valorau selecțiile la startul meciului, pe cine le-a ales. */
export function AgreePage() {
  const d = useAgree();
  if (!d) return <p className="nv-none">Urmărirea pornește la următoarea actualizare.</p>;
  return (
    <div className="space-y-5">
      <div className="nv-panel nv-prose">
        <p>Când aplicația și Claude sau Muse aleg același pariu, selecția primește semnul „Ales și de…”. Aici vedem dacă potrivirea ajută. <b>Biletele se fac la fel ca înainte.</b></p>
        <p>Acum au semnul {now(d)} selecții din joc. Numărăm meciurile din {dayLabel(d.since).toLowerCase()} încolo; concluzia, pe la {d.full} de selecții potrivite.</p>
      </div>
      {([['sa', 'Victorii SuperAvantaj'], ['rest', 'Celelalte pariuri']] as const).map(([k, title]) => (
        <section key={k}>
          <h2 className="nv-label">{title}</h2>
          <table className="nv-agree">
            <thead><tr><th>Cine a ales</th><th>Terminate</th><th>Câștigate</th><th>La 100 de lei</th></tr></thead>
            <tbody>{ROWS.map(([r, name]) => { const g = d.groups[k][r]; return <tr key={r} className={r.startsWith('app_') ? 'is-both' : undefined}><th scope="row">{name}</th><td className="num">{g.n}</td><td className="num">{g.won}</td><td className="num">{cell(g)}</td></tr>; })}</tbody>
          </table>
          <p className="nv-agree-v">{verdict(d.groups[k], d.full)}</p>
        </section>
      ))}
      <p className="nv-prose">„La 100 de lei” = cât valorau selecțiile la startul meciului, socotit după cotele Pinnacle, nu după rezultat. Așa norocul nu încurcă. Apare de la 10 selecții.</p>
    </div>
  );
}
