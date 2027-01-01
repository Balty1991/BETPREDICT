import { lazy, Suspense } from 'react';
import { HashRouter, Routes, Route, Navigate } from 'react-router';
import { Toaster } from 'sonner';
import { Layout } from '@/components/Layout';
import { Loading } from '@/components/kit';
import { useStore } from '@/lib/store';

const HomePage = lazy(() => import('@/pages/HomePage'));
const PredictionsPage = lazy(() => import('@/pages/PredictionsPage'));
const MatchPage = lazy(() => import('@/pages/MatchPage'));
const PyramidPage = lazy(() => import('@/pages/PyramidPage'));
const TicketsPage = lazy(() => import('@/pages/TicketsPage'));
const StatsPage = lazy(() => import('@/pages/StatsPage'));
const SettingsPage = lazy(() => import('@/pages/SettingsPage'));
const GeneratorPage = lazy(() => import('@/pages/GeneratorPage'));
const MuseTicketsPage = lazy(() => import('@/pages/MuseTicketsPage'));

export default function App() {
  const theme = useStore((s) => s.settings.theme);
  return (
    <HashRouter>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<HomePage />} />
            <Route path="predictii" element={<PredictionsPage />} />
            <Route path="meci/:id" element={<MatchPage />} />
            <Route path="piramida" element={<PyramidPage />} />
            <Route path="bilete" element={<TicketsPage />} />
            <Route path="generator" element={<GeneratorPage />} />
            <Route path="bilete-muse" element={<MuseTicketsPage />} />
            <Route path="statistici" element={<StatsPage />} />
            <Route path="setari" element={<SettingsPage />} />
            <Route path="istoric" element={<Navigate to="/statistici" replace />} />
            {/* aplicația Android taie „?” și „=” din adresa anunțurilor (până la 1.0.55) */}
            <Route path="biletefilatop" element={<Navigate to="/bilete?fila=top" replace />} />
            <Route path="biletefilaistoric" element={<Navigate to="/bilete?fila=istoric" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
      <Toaster theme={theme} position="top-center" richColors />
    </HashRouter>
  );
}
