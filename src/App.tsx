/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { useState } from 'react';
import {
  BarChart3,
  Boxes,
  Cpu,
  LayoutDashboard,
  LogOut,
  Menu,
  Receipt,
  RotateCcw,
  Settings,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Truck,
  UserCog,
  Users,
  Wallet,
  Wrench,
  X,
  Banknote,
} from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext.tsx';
import { type Lang } from './i18n/index.ts';
import { LoginPage } from './pages/LoginPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { POSPage } from './pages/POSPage.tsx';
import { InventoryPage } from './pages/InventoryPage.tsx';
import { SparePartsPage } from './pages/SparePartsPage.tsx';
import { RepairsPage } from './pages/RepairsPage.tsx';
import { PurchasesPage } from './pages/PurchasesPage.tsx';
import { CustomersPage } from './pages/CustomersPage.tsx';
import { SuppliersPage } from './pages/SuppliersPage.tsx';
import { DebtsPage } from './pages/DebtsPage.tsx';
import { ReturnsPage } from './pages/ReturnsPage.tsx';
import { WarrantyPage } from './pages/WarrantyPage.tsx';
import { CashRegisterPage } from './pages/CashRegisterPage.tsx';
import { ExpensesPage } from './pages/ExpensesPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { UsersPage } from './pages/UsersPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { DocumentPrintModal } from './components/DocumentPrintModal.tsx';
import { LabelPrintModal } from './components/BarcodeView.tsx';

const APP_ICON_SRC = '/src/assets/images/ar_mobile_shop_icon_1797961856729.jpg';

const NAV_ITEMS = [
  { id: 'dashboard', labelKey: 'nav_dashboard', icon: LayoutDashboard, perm: 'dashboard.view' },
  { id: 'pos', labelKey: 'nav_pos', icon: ShoppingCart, perm: 'pos.use' },
  { id: 'inventory', labelKey: 'nav_inventory', icon: Boxes, perm: 'inventory.view' },
  { id: 'spare_parts', labelKey: 'nav_spare_parts', icon: Cpu, perm: 'spare_parts.view' },
  { id: 'repairs', labelKey: 'nav_repairs', icon: Wrench, perm: 'repairs.view' },
  { id: 'purchases', labelKey: 'nav_purchases', icon: ShoppingBag, perm: 'purchases.view' },
  { id: 'customers', labelKey: 'nav_customers', icon: Users, perm: 'customers.view' },
  { id: 'suppliers', labelKey: 'nav_suppliers', icon: Truck, perm: 'suppliers.view' },
  { id: 'debts', labelKey: 'nav_debts', icon: Banknote, perm: 'debts.view' },
  { id: 'returns', labelKey: 'nav_returns', icon: RotateCcw, perm: 'returns.manage' },
  { id: 'warranties', labelKey: 'nav_warranties', icon: ShieldCheck, perm: 'warranties.view' },
  { id: 'cash', labelKey: 'nav_cash', icon: Wallet, perm: 'cash.manage' },
  { id: 'expenses', labelKey: 'nav_expenses', icon: Receipt, perm: 'expenses.view' },
  { id: 'reports', labelKey: 'nav_reports', icon: BarChart3, perm: 'reports.view' },
  { id: 'users', labelKey: 'nav_users', icon: UserCog, perm: 'users.manage' },
  { id: 'settings', labelKey: 'nav_settings', icon: Settings, perm: 'settings.manage' },
];

const Shell: React.FC = () => {
  const { user, settings, lang, setLanguage, t, can, clearSession, activePage, setActivePage } = useApp();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  if (!user) return <LoginPage />;

  const visibleNav = NAV_ITEMS.filter((item) => can(item.perm) || item.id === 'settings');

  const renderPage = () => {
    switch (activePage) {
      case 'pos':
        return <POSPage />;
      case 'inventory':
        return <InventoryPage />;
      case 'spare_parts':
        return <SparePartsPage />;
      case 'repairs':
        return <RepairsPage />;
      case 'purchases':
        return <PurchasesPage />;
      case 'customers':
        return <CustomersPage />;
      case 'suppliers':
        return <SuppliersPage />;
      case 'debts':
        return <DebtsPage />;
      case 'returns':
        return <ReturnsPage />;
      case 'warranties':
        return <WarrantyPage />;
      case 'cash':
        return <CashRegisterPage />;
      case 'expenses':
        return <ExpensesPage />;
      case 'reports':
        return <ReportsPage />;
      case 'users':
        return <UsersPage />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <DashboardPage />;
    }
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-slate-900/50 z-40 lg:hidden no-print"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Persistent Left/Right (RTL-aware) Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 start-0 z-50 h-screen w-60 bg-slate-950 text-slate-100 flex flex-col shrink-0 transition-transform duration-200 no-print ${
          sidebarOpen ? 'translate-x-0' : 'ltr:-translate-x-full rtl:translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={settings.store_logo || APP_ICON_SRC}
              alt={settings.store_name || 'AR Mobile Shop'}
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-lg object-cover shrink-0"
            />
            <span className="font-bold text-sm truncate whitespace-nowrap">
              {settings.store_name || 'AR Mobile Shop'}
            </span>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-3 px-2.5 space-y-0.5">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActivePage(item.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{t(item.labelKey)}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-800 text-xs shrink-0 space-y-2">
          <div className="px-1">
            <div className="font-semibold text-white truncate">{user.full_name}</div>
            <div className="text-slate-400">{t(`role_${user.role}`)}</div>
          </div>
          <button
            onClick={clearSession}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{t('signOut')}</span>
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 sticky top-0 z-30 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-1.5 rounded-lg text-slate-600 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="text-sm font-semibold text-slate-800 truncate">
              {t(`nav_${activePage}`)}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-lg text-xs">
              {(['en', 'fr', 'ar'] as Lang[]).map((l) => (
                <button
                  key={l}
                  onClick={() => setLanguage(l)}
                  className={`px-2 py-1 rounded font-medium transition-colors whitespace-nowrap ${
                    lang === l ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {l === 'ar' ? 'عربي' : l.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 overflow-x-hidden">
          {renderPage()}
        </main>
      </div>

      {/* Global Print Preview & Barcode Label Print Modals */}
      <DocumentPrintModal />
      <LabelPrintModal />
    </div>
  );
};

export default function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
