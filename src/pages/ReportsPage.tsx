import React, { useCallback, useEffect, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatMoney } from '../i18n/index.ts';

export const ReportsPage: React.FC = () => {
  const { api, settings, lang, t, openPrint } = useApp();
  const [from, setFrom] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().slice(0, 10);
  });
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [data, setData] = useState<any>(null);

  const load = useCallback(async () => {
    const res = await api(`/api/reports?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    setData(res);
  }, [api, from, to]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = () => {
    if (!data) return;
    const rows = [
      ['Metric', 'Value'],
      ['From', from],
      ['To', to],
      ['Net Sales', data.profit.netSales],
      ['COGS', data.profit.cogs],
      ['Repair Revenue', data.profit.repairRevenue],
      ['Repair Parts Cost', data.profit.repairPartsCost],
      ['Gross Profit', data.profit.grossProfit],
      ['Expenses', data.profit.expensesTotal],
      ['Net Profit', data.profit.netProfit],
      ['Returns', data.profit.returnsTotal],
      ['Purchases Total', data.purchasesSummary.total],
      ['Products Valuation (Cost)', data.inventoryValuation.productsCostValue],
      ['Spare Parts Valuation (Cost)', data.inventoryValuation.sparePartsCostValue],
    ];
    const csv = rows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ar-mobile-report-${from}-to-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!data) return <div className="p-6 text-sm text-slate-500">{t('loading')}</div>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-slate-900">{t('nav_reports')}</h2>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono-num" />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono-num" />
          <button onClick={exportCsv} className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-lg font-medium">
            <Download className="w-4 h-4" />
            <span>{t('exportCsv')}</span>
          </button>
          <button
            onClick={() =>
              openPrint({
                docType: 'statement',
                title: `${t('nav_reports')} (${from} → ${to})`,
                docNo: `RPT-${to.replace(/-/g, '')}`,
                date: new Date().toISOString(),
                paperSize: 'A4',
                totals: [
                  { label: t('totalSales'), value: formatMoney(data.profit.netSales, settings.currency, lang) },
                  { label: t('nav_repairs'), value: formatMoney(data.profit.repairRevenue, settings.currency, lang) },
                  { label: t('totalProfit'), value: formatMoney(data.profit.grossProfit, settings.currency, lang) },
                  { label: t('totalExpenses'), value: formatMoney(data.profit.expensesTotal, settings.currency, lang) },
                  { label: t('netProfit'), value: formatMoney(data.profit.netProfit, settings.currency, lang), bold: true },
                ],
              })
            }
            className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-lg font-medium"
          >
            <Printer className="w-4 h-4" />
            <span>{t('print')} / PDF</span>
          </button>
        </div>
      </div>

      {/* Profit & Loss Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">{t('totalSales')} ({data.salesSummary.count})</div>
          <div className="text-lg font-bold font-mono-num mt-1">{formatMoney(data.profit.netSales, settings.currency, lang)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">{t('totalProfit')}</div>
          <div className="text-lg font-bold font-mono-num text-blue-700 mt-1">{formatMoney(data.profit.grossProfit, settings.currency, lang)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">{t('totalExpenses')}</div>
          <div className="text-lg font-bold font-mono-num text-red-700 mt-1">{formatMoney(data.profit.expensesTotal, settings.currency, lang)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">{t('netProfit')}</div>
          <div className={`text-lg font-bold font-mono-num mt-1 ${data.profit.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
            {formatMoney(data.profit.netProfit, settings.currency, lang)}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Best Sellers */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm">{t('bestSellers')}</div>
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2 text-start">{t('name')}</th>
                <th className="px-4 py-2 text-end">{t('qty')}</th>
                <th className="px-4 py-2 text-end">{t('total')}</th>
                <th className="px-4 py-2 text-end">{t('totalProfit')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.bestSellers.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-5 text-center text-slate-400">{t('noData')}</td></tr>
              ) : (
                data.bestSellers.map((b: any) => (
                  <tr key={b.product_id}>
                    <td className="px-4 py-2 font-medium">{b.product_name}</td>
                    <td className="px-4 py-2 text-end font-mono-num">{b.qty_sold}</td>
                    <td className="px-4 py-2 text-end font-mono-num">{formatMoney(b.revenue, settings.currency, lang)}</td>
                    <td className="px-4 py-2 text-end font-mono-num text-emerald-700 font-semibold">{formatMoney(b.profit, settings.currency, lang)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Technician Performance */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm">{t('techPerformance')}</div>
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2 text-start">{t('technician')}</th>
                <th className="px-4 py-2 text-end">Tickets</th>
                <th className="px-4 py-2 text-end">{t('completedRepairs')}</th>
                <th className="px-4 py-2 text-end">{t('totalProfit')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.techPerformance.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-5 text-center text-slate-400">{t('noData')}</td></tr>
              ) : (
                data.techPerformance.map((tp: any) => (
                  <tr key={tp.technician}>
                    <td className="px-4 py-2 font-medium">{tp.technician}</td>
                    <td className="px-4 py-2 text-end font-mono-num">{tp.tickets}</td>
                    <td className="px-4 py-2 text-end font-mono-num">{tp.completed}</td>
                    <td className="px-4 py-2 text-end font-mono-num text-emerald-700 font-semibold">{formatMoney(tp.profit, settings.currency, lang)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Inventory Valuation */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2 text-sm">
          <h3 className="font-semibold">{t('inventoryValuation')}</h3>
          <div className="flex justify-between"><span>{t('products')} ({data.inventoryValuation.productsQty})</span><span className="font-mono-num font-semibold">{formatMoney(data.inventoryValuation.productsCostValue, settings.currency, lang)}</span></div>
          <div className="flex justify-between"><span>Retail Value</span><span className="font-mono-num">{formatMoney(data.inventoryValuation.productsRetailValue, settings.currency, lang)}</span></div>
          <div className="flex justify-between"><span>{t('nav_spare_parts')}</span><span className="font-mono-num font-semibold">{formatMoney(data.inventoryValuation.sparePartsCostValue, settings.currency, lang)}</span></div>
        </div>

        {/* Expenses by Category */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2 text-sm">
          <h3 className="font-semibold">{t('expensesByCategory')}</h3>
          {data.expensesByCategory.length === 0 ? (
            <div className="text-xs text-slate-400">{t('noData')}</div>
          ) : (
            data.expensesByCategory.map((e: any) => (
              <div key={e.category} className="flex justify-between text-xs">
                <span>{e.category} ({e.count})</span>
                <span className="font-mono-num font-semibold text-red-700">{formatMoney(e.total, settings.currency, lang)}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
