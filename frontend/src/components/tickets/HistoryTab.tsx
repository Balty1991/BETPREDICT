import type { Ticket } from '@/lib/types';

/** Fila „Istoric” din pagina Bilete (în lucru: redesign). Primește toate biletele încheiate deja filtrate
 *  de reset; filtrele (produs, rezultat, perioadă) și gruparea pe zile sunt treaba componentei. */
export interface HistoryTabProps {
  done: Ticket[];          // biletele încheiate (Robot, Cornere, Test, Ale mele), cele mai noi primele
  busy: boolean;
  focusId?: string;        // ?bilet=<id> — biletul de evidențiat și derulat
}

export function HistoryTab(_props: HistoryTabProps) {
  return null;
}
