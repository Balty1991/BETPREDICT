/** Etichete pe înțelesul tuturor (fără jargon): „Șansă estimată”, „Date”, „Scor de selecție”. */
export type Tone = 'win' | 'info' | 'warn' | 'muted' | 'loss';

export function confidence(grade?: string | null): { label: string; short: string; tone: Tone } | null {
  if (!grade) return null;
  if (grade === 'A') return { label: 'Date solide', short: 'solide', tone: 'win' };
  if (grade === 'B') return { label: 'Date bune', short: 'bune', tone: 'info' };
  if (grade === 'C') return { label: 'Date medii', short: 'medii', tone: 'warn' };
  return { label: 'Date puține', short: 'puține', tone: 'muted' };
}

/** Valoarea (EV) cu o zecimală; sub ±0,05% se afișează „corectă” (cota ≈ șansa). */
export function valueInfo(ev?: number | null): { text: string; tone: Tone } | null {
  if (ev == null || Number.isNaN(ev)) return null;
  const v = ev * 100;
  if (Math.abs(v) < 0.05) return { text: 'corectă', tone: 'muted' };
  return { text: `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`, tone: v > 0 ? 'win' : 'loss' };
}

export const HELP = {
  chance: 'Șansa estimată de Robot ca selecția să iasă (probabilitate).',
  value: 'Diferența dintre șansa Robotului și cea din cotă. Nu e afișată ca etichetă de calitate: măsurat pe fereastra curată, selecțiile cu diferență pozitivă au avut rezultate mai slabe (EV anti-predictiv, 15.12.2026).',
  confidence: 'Etichetele de date arată calitatea datelor și acordul cu piața, nu șansa de câștig. Șansa este probabilitatea calibrată.',
  stake: 'Miza sugerată în unități: 1u = 1% din banca ta. Calculată prudent (¼ Kelly), plafonată.',
  safety: 'Scor de selecție (0–100): combină șansa estimată cu calitatea datelor. E mare doar când AMBELE sunt mari: o șansă mare cu date slabe primește scor mic. ≥ 70 mare · 55–69 medie · sub 55 scăzută. Nu e o probabilitate și nu înseamnă câștig sigur.',
  prudent: 'Șansa prudentă locală este un blend logit (implicit 50% model). Nu include corecțiile învățate și nu este Monte Carlo. Biletele publicate de server rămân sursa de adevăr.',
};

const GRADE_CONF: Record<string, number> = { A: 82, B: 70, C: 60, D: 45 };
/** Scorul de selecție publicat de pipeline; calcul identic ca rezervă (date vechi). */
export function safetyOf(p: { p: number; confidence?: number | null; grade?: string | null; safety?: number | null }): number {
  if (p.safety != null) return p.safety;
  const c = Math.min(1, Math.max(0, (p.confidence ?? GRADE_CONF[p.grade ?? ''] ?? 50) / 100));
  const q = Math.min(1, Math.max(0, p.p));
  return Math.round(100 * (0.7 * Math.min(q, c) + 0.3 * Math.sqrt(q * c)));
}
export function isHighSafety(p: { p: number; grade?: string | null; safety_high?: boolean; odds?: number | null }): boolean {
  if (p.odds == null) return false;
  return p.safety_high ?? (p.p >= 0.6 && (p.grade === 'A' || p.grade === 'B'));
}
export function safetyTone(s: number): Tone { return s >= 70 ? 'win' : s >= 55 ? 'warn' : 'loss'; }
