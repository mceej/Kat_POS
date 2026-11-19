import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { BarChart3, Boxes, Truck, DatabaseBackup, LayoutDashboard, LogOut, Package, Receipt, Settings as SettingsIcon, ShoppingCart, Users, WifiOff, type LucideIcon } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { ROLE_LABELS, type Role } from '../lib/types';
import { cx } from './ui';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  roles: Role[];
  mobile?: boolean; // shown in the phone's bottom bar
}

export const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, roles: ['admin', 'manager'], mobile: true },
  { to: '/pos', label: 'Point of Sale', icon: ShoppingCart, roles: ['admin', 'manager', 'cashier'], mobile: true },
  { to: '/products', label: 'Products', icon: Package, roles: ['admin', 'manager'] },
  { to: '/inventory', label: 'Inventory', icon: Boxes, roles: ['admin', 'manager'], mobile: true },
  { to: '/purchases', label: 'Purchases', icon: Truck, roles: ['admin', 'manager'] },
  { to: '/sales', label: 'Sales', icon: Receipt, roles: ['admin', 'manager', 'cashier'], mobile: true },
  { to: '/reports', label: 'Reports', icon: BarChart3, roles: ['admin', 'manager'] },
  { to: '/users', label: 'Users', icon: Users, roles: ['admin'] },
  { to: '/backups', label: 'Backup & Restore', icon: DatabaseBackup, roles: ['admin'] },
  { to: '/settings', label: 'Settings', icon: SettingsIcon, roles: ['admin'] },
];

export function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export default function Layout() {
  const { profile, settings, signOut } = useAuth();
  const online = useOnline();
  const [moreOpen, setMoreOpen] = useState(false);
  if (!profile) return null;
  const items = NAV.filter((n) => n.roles.includes(profile.role));
  const mobileItems = items.filter((n) => n.mobile || profile.role === 'cashier');
  const extraItems = items.filter((n) => !mobileItems.includes(n));

  const link = (n: NavItem, compact = false) => (
    <NavLink
      key={n.to}
      to={n.to}
      end={n.to === '/'}
      onClick={() => setMoreOpen(false)}
      className={({ isActive }) =>
        cx(
          compact
            ? 'flex flex-1 flex-col items-center gap-0.5 px-1 py-2 text-[11px] font-medium'
            : 'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium',
          isActive ? 'text-brand-700' + (compact ? '' : ' bg-brand-50') : 'text-slate-600 hover:text-slate-900' + (compact ? '' : ' hover:bg-slate-100'),
        )
      }
    >
      <n.icon className={compact ? 'size-6' : 'size-5'} aria-hidden />
      <span className="truncate">{n.label}</span>
    </NavLink>
  );

  return (
    <div className="min-h-dvh md:flex">
      {/* Sidebar: tablets and computers */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:sticky md:top-0 md:flex md:h-dvh print:hidden">
        <div className="px-5 py-5">
          <p className="truncate text-base font-semibold text-slate-900">{settings.store_name}</p>
          <p className="text-xs text-slate-500">Kat POS</p>
        </div>
        <nav className="flex flex-1 flex-col gap-1 px-3" aria-label="Main">
          {items.map((n) => link(n))}
        </nav>
        <div className="border-t border-slate-200 p-3">
          <p className="truncate px-3 text-sm font-medium text-slate-800">{profile.full_name}</p>
          <p className="px-3 text-xs text-slate-500">{ROLE_LABELS[profile.role]}</p>
          <button onClick={() => void signOut()} className="mt-2 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-100">
            <LogOut className="size-5" aria-hidden /> Sign out
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phone header */}
        <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 md:hidden">
          <p className="truncate font-semibold">{settings.store_name}</p>
          <button onClick={() => void signOut()} className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-100">
            <LogOut className="size-4" aria-hidden /> Sign out
          </button>
        </header>

        {!online && (
          <div className="flex items-center gap-2 bg-amber-100 px-4 py-2 text-sm font-medium text-amber-900" role="alert">
            <WifiOff className="size-4" aria-hidden /> You are offline. Selling is paused until the connection returns; the cart is kept.
          </div>
        )}

        <main className="flex-1 px-4 pb-24 pt-5 md:px-8 md:pb-8">
          <Outlet />
        </main>
      </div>

      {/* Bottom bar: phones */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden print:hidden" aria-label="Main">
        {mobileItems.map((n) => link(n, true))}
        {extraItems.length > 0 && (
          <button onClick={() => setMoreOpen((v) => !v)} className="flex flex-1 flex-col items-center gap-0.5 px-1 py-2 text-[11px] font-medium text-slate-600">
            <span className="text-xl leading-6" aria-hidden>⋯</span> More
          </button>
        )}
      </nav>
      {moreOpen && (
        <div className="fixed inset-x-0 bottom-16 z-40 mx-3 mb-[env(safe-area-inset-bottom)] rounded-xl bg-white p-2 shadow-xl ring-1 ring-slate-200 md:hidden">
          {extraItems.map((n) => link(n))}
        </div>
      )}
    </div>
  );
}
