import { Link } from 'react-router';
import { SlidersHorizontal } from 'lucide-react';
import { COUNT_GROUPS, useTicketLimit } from '@/lib/counts';
import type { SectionId } from '@/lib/sections';

/** Spune câte bilete sunt ascunse de alegerea din Setări, ca o listă scurtă să nu pară o eroare. */
export function LimitNote({ section, shown }: { section: SectionId; shown: number }) {
  const limit = useTicketLimit();
  const groups = COUNT_GROUPS.filter((g) => g.id === section || (section === 'robot' && g.id === 'r2'));
  if (!limit.on || !groups.some((g) => g.tiers.some((t) => limit.want(t.key) < t.max))) return null;
  const hid = groups.reduce((a, g) => a + limit.hiddenIn(g.kind), 0);
  return (
    <Link to="/setari?grup=bilete" className="nv-limit">
      <SlidersHorizontal aria-hidden />
      <span className="min-w-0 flex-1">{hid ? <>Vezi <b className="num">{shown}</b> din <b className="num">{shown + hid}</b>, cât ai ales tu</> : 'Vezi câte bilete ai ales tu'}</span>
      <b>Schimbă</b>
    </Link>
  );
}
