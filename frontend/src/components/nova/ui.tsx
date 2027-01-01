import { useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CalendarRange, ArrowLeft, Bot, ChevronDown, ChevronRight, CircleCheckBig, Flag, FlaskConical, Goal, HelpCircle, Layers, Plus, Sparkles, Ticket as TicketIcon, Brain, Zap, type LucideIcon } from 'lucide-react';
import { Sheet } from '@/components/kit';
import { early, oneDay, type SectionId, type Tally } from '@/lib/sections';
import { cn } from '@/lib/utils';

/** Piesele „Nova”: aceleași pe toate paginile, ca fiecare lucru să arate și să se poarte la fel oriunde. */

export const SEC_ICON: Record<SectionId, LucideIcon> = { robot: Bot, cornere: Flag, sa: Goal, zile: CalendarRange, claude: Brain, muse: Sparkles, piramida: Layers, boost: Zap, test: FlaskConical, extra: Plus, plasate: CircleCheckBig, mele: TicketIcon };
export const acc = (tone: string) => ({ '--acc': `var(--${tone})` }) as CSSProperties;

export function SecMark({ id, size = 'md' }: { id: SectionId; size?: 'sm' | 'md' | 'lg' }) {
  const I = SEC_ICON[id];
  return <span className={cn('nv-mark', `nv-mark-${size}`)} style={acc(`sec-${id}`)} aria-hidden><I /></span>;
}

/** „?” — explicațiile stau aici, nu pe ecran. */
export function Help({ title, children, label }: { title: string; children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="nv-help" aria-label={label ?? `Explicații: ${title}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(true); }}><HelpCircle className="h-[18px] w-[18px]" /></button>
      <Sheet open={open} onClose={() => setOpen(false)} title={title}><div className="nv-prose">{children}</div></Sheet>
    </>
  );
}

/** Antetul de pagină: titlu, un rând scurt, explicațiile la „?”. Fără panou. */
export function PageTop({ title, sub, help, right, back, mark }: { title: string; sub?: ReactNode; help?: ReactNode; right?: ReactNode; back?: { to: string; label: string }; mark?: ReactNode }) {
  return (
    <header className="nv-top">
      {back && <Link to={back.to} className="nv-back"><ArrowLeft className="h-4 w-4" />{back.label}</Link>}
      <div className="flex items-center gap-3">
        {mark}
        <div className="min-w-0 flex-1">
          <h1>{title}</h1>
          {sub && <p className="nv-sub">{sub}</p>}
        </div>
        {right}
        {help && <Help title={title}>{help}</Help>}
      </div>
    </header>
  );
}

/** Comutatorul mare al paginii: 2–4 opțiuni pe toată lățimea, toate vizibile. */
export function Switcher<T extends string>({ value, onChange, options, label, soft }: { soft?: boolean; value: T; onChange: (v: T) => void; options: { value: T; label: string; n?: ReactNode }[]; label: string }) {
  return (
    <div className={cn('nv-switch', soft && 'nv-soft')} role="group" aria-label={label} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          <span className="truncate">{o.label}</span>{o.n != null && <span className="nv-n num">{o.n}</span>}
        </button>
      ))}
    </div>
  );
}

/** Titlu de bloc, cu un singur link sau „?” în dreapta. */
export function Head({ title, n, help, to, link, icon }: { title: ReactNode; n?: ReactNode; help?: ReactNode; to?: string; link?: string; icon?: ReactNode }) {
  return (
    <div className="nv-head">
      {icon}
      <h2>{title}{n != null && <span className="nv-n num">{n}</span>}</h2>
      {help && <Help title={typeof title === 'string' ? title : 'Explicații'}>{help}</Help>}
      {to && <Link to={to} className="nv-link">{link}<ChevronRight className="h-4 w-4" /></Link>}
    </div>
  );
}

/** Cifre pe un rând, fără casete. */
export function Figures({ items }: { items: { k: string; v: ReactNode; tone?: 'win' | 'loss' | ''; sub?: ReactNode }[] }) {
  return (
    <dl className="nv-figs" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      {items.map((x) => (
        <div key={x.k}>
          <dt>{x.k}</dt>
          <dd className={cn('num', x.tone === 'win' && 'text-win', x.tone === 'loss' && 'text-loss')}>{x.v}</dd>
          {x.sub && <span>{x.sub}</span>}
        </div>
      ))}
    </dl>
  );
}

/** Rând dintr-o listă de navigare: semn, nume, un rând scurt, valoare, săgeată. */
export function NavRow({ to, onClick, mark, name, hint, right }: { to?: string; onClick?: () => void; mark: ReactNode; name: ReactNode; hint?: ReactNode; right?: ReactNode }) {
  const body = (
    <>
      {mark}
      <span className="min-w-0 flex-1"><span className="nv-row-name">{name}</span>{hint && <span className="nv-row-hint">{hint}</span>}</span>
      {right}
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </>
  );
  return to ? <Link to={to} onClick={onClick} className="nv-row">{body}</Link> : <button type="button" onClick={onClick} className="nv-row">{body}</button>;
}

/** Bloc pliat: titlul spune ce e înăuntru, conținutul se montează abia la deschidere. */
export function More({ title, hint, icon, open: initial = false, children, id }: { title: ReactNode; hint?: ReactNode; icon?: ReactNode; open?: boolean; children: ReactNode; id?: string }) {
  const [open, setOpen] = useState(initial);
  return (
    <section className={cn('nv-more', open && 'is-open')} id={id}>
      <button type="button" className="nv-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        {icon && <span className="nv-ico" aria-hidden>{icon}</span>}
        <span className="min-w-0 flex-1"><span className="nv-row-name">{title}</span>{hint && <span className="nv-row-hint">{hint}</span>}</span>
        <ChevronDown className="nv-chev h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open && <div className="nv-more-body">{children}</div>}
    </section>
  );
}

export const roiTxt = (x: number | null | undefined) => (x == null ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(Math.round(x * 100)).toLocaleString('ro-RO')}%`);
/** Rezultatul unei rubrici: gri cât sunt prea puține bilete sau câștigurile vin dintr-o singură zi, „prea devreme” în loc de −100% dacă încă n-avea cum să iasă vreunul. */
export const resTxt = (t: Tally) => (early(t) && !t.won ? 'prea devreme' : roiTxt(t.roi));
export const resTone = (t: Tally) => (early(t) || oneDay(t) ? '' : roiTone(t.roi));
export const roiTone = (x: number | null | undefined): 'win' | 'loss' | '' => (x == null || x === 0 ? '' : x > 0 ? 'win' : 'loss');
export const oddTxt = (n: number | null | undefined) => (n == null ? '—' : n >= 100 ? Math.round(n).toLocaleString('ro-RO') : n.toFixed(2));
