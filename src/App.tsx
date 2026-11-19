import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import Layout from './components/Layout';
import { Alert, Spinner } from './components/ui';
import { useAuth } from './lib/auth';
import { configMissing } from './lib/supabase';
import type { Role } from './lib/types';
import Login from './pages/Login';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Pos = lazy(() => import('./pages/Pos'));
const Products = lazy(() => import('./pages/Products'));
const Categories = lazy(() => import('./pages/Categories'));
const ImportProducts = lazy(() => import('./pages/ImportProducts'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Movements = lazy(() => import('./pages/Movements'));
const Sales = lazy(() => import('./pages/Sales'));
const Purchases = lazy(() => import('./pages/Purchases'));
const NewPurchase = lazy(() => import('./pages/NewPurchase'));
const PurchaseDetail = lazy(() => import('./pages/PurchaseDetail'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const SaleDetail = lazy(() => import('./pages/SaleDetail'));
const Reports = lazy(() => import('./pages/Reports'));
const Users = lazy(() => import('./pages/Users'));
const Backups = lazy(() => import('./pages/Backups'));
const Settings = lazy(() => import('./pages/Settings'));
const AuditLog = lazy(() => import('./pages/AuditLog'));

function Only({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { can, profile } = useAuth();
  if (!can(...roles)) return <Navigate to={profile?.role === 'cashier' ? '/pos' : '/'} replace />;
  return <>{children}</>;
}

const MANAGERS: Role[] = ['admin', 'manager'];
const ADMIN: Role[] = ['admin'];

export default function App() {
  const { session, profile, loading } = useAuth();

  if (configMissing) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <Alert>
          The app is not connected to a database yet. Set <code>V_SUPABASE_URL</code> and <code>V_SUPABASE_KEY</code> (or the same names starting with <code>VITE_</code>), then redeploy.
        </Alert>
      </div>
    );
  }
  if (loading) return <Spinner />;
  if (!session || !profile) return <Login />;

  return (
    <BrowserRouter>
      <Suspense fallback={<Spinner />}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={profile.role === 'cashier' ? <Navigate to="/pos" replace /> : <Dashboard />} />
            <Route path="pos" element={<Pos />} />
            <Route path="sales" element={<Sales />} />
            <Route path="sales/:id" element={<SaleDetail />} />
            <Route path="products" element={<Only roles={MANAGERS}><Products /></Only>} />
            <Route path="products/categories" element={<Only roles={MANAGERS}><Categories /></Only>} />
            <Route path="products/import" element={<Only roles={MANAGERS}><ImportProducts /></Only>} />
            <Route path="inventory" element={<Only roles={MANAGERS}><Inventory /></Only>} />
            <Route path="inventory/movements" element={<Only roles={MANAGERS}><Movements /></Only>} />
            <Route path="purchases" element={<Only roles={MANAGERS}><Purchases /></Only>} />
            <Route path="purchases/new" element={<Only roles={MANAGERS}><NewPurchase /></Only>} />
            <Route path="purchases/suppliers" element={<Only roles={MANAGERS}><Suppliers /></Only>} />
            <Route path="purchases/:id" element={<Only roles={MANAGERS}><PurchaseDetail /></Only>} />
            <Route path="reports" element={<Only roles={MANAGERS}><Reports /></Only>} />
            <Route path="users" element={<Only roles={ADMIN}><Users /></Only>} />
            <Route path="backups" element={<Only roles={ADMIN}><Backups /></Only>} />
            <Route path="settings" element={<Only roles={ADMIN}><Settings /></Only>} />
            <Route path="settings/audit-log" element={<Only roles={ADMIN}><AuditLog /></Only>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
