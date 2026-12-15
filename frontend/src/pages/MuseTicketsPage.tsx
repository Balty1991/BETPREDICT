import { MuseTab } from '@/components/tickets/MuseTab';

/** Ruta #/bilete-muse: aceeași componentă ca fila „Muse” din pagina Bilete, cu un titlu de pagină. */
export default function MuseTicketsPage() {
  return (
    <div className="space-y-4">
      <h1 className="font-display px-0.5 text-[28px] font-black leading-none tracking-tight">Bilete Muse</h1>
      <MuseTab />
    </div>
  );
}
