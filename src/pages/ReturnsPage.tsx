import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Printer } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatDateTime, formatMoney } from '../i18n/index.ts';
import { Modal } from '../components/Modal.tsx';

export const ReturnsPage: React.FC = () => {
  const { api, settings, lang, t, toast, openPrint } = useApp();
  const [returns, setReturns] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [showModal, setShowModal] = useState(false);

  const [selectedSaleId, setSelectedSaleId] = useState('');
  const [saleItems, setSaleItems] = useState<any[]>([]);
  const [selection, setSelection] = useState<Record<number, { qty: number; condition: 'good' | 'damaged' }>>({});
  const [reason, setReason] = useState('');
  const [refundMethod, setRefundMethod] = useState('cash');
  const [retType, setRetType] = useState<'sale_return' | 'exchange'>('sale_return');

  const load = useCallback(async () => {
    const [r, s] = await Promise.all([api('/api/returns'), api('/api/sales')]);
    setReturns(r);
    setSales(s.filter((x: any) => x.status !== 'cancelled'));
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  const loadSaleDetail = async (id: string) => {
    setSelectedSaleId(id);
    if (!id) {
      setSaleItems([]);
      return;
    }
    const res = await api(`/api/sales/${id}`);
    setSaleItems(res.items);
    const sel: Record<number, { qty: number; condition: 'good' | 'damaged' }> = {};
    res.items.forEach((it: any) => {
      sel[it.id] = { qty: 0, condition: 'good' };
    });
    setSelection(sel);
  };

  const submitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    const items = Object.entries(selection)
      .filter(([, v]) => v.qty > 0)
      .map(([saleItemId, v]) => ({
        sale_item_id: Number(saleItemId),
        quantity: v.qty,
        condition: v.condition,
      }));
    if (items.length === 0) {
      toast('Select at least one item quantity to return.', 'error');
      return;
    }
    try {
      const created = await api('/api/returns', {
        method: 'POST',
        body: JSON.stringify({
          original_sale_id: Number(selectedSaleId),
          type: retType,
          reason,
          refund_method: refundMethod,
          items,
        }),
      });
      toast(`Return ${created.return_no} processed.`, 'success');
      setShowModal(false);
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Return failed', 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-slate-900">{t('nav_returns')}</h2>
        <button
          onClick={() => setShowModal(true)}
          className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg"
        >
          <Plus className="w-4 h-4" />
          <span>{t('newReturn')}</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
            <tr>
              <th className="px-4 py-2.5 text-start">{t('invoiceNo')}</th>
              <th className="px-4 py-2.5 text-start">{t('originalInvoice')}</th>
              <th className="px-4 py-2.5 text-start">{t('customer')}</th>
              <th className="px-4 py-2.5 text-start">{t('reason')}</th>
              <th className="px-4 py-2.5 text-end">{t('amount')}</th>
              <th className="px-4 py-2.5 text-end">{t('actions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {returns.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">{t('noData')}</td>
              </tr>
            ) : (
              returns.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-mono-num text-xs">
                    <div className="font-semibold">{r.return_no}</div>
                    <div className="text-slate-500">{formatDateTime(r.created_at, lang).date}</div>
                  </td>
                  <td className="px-4 py-2.5 font-mono-num text-xs">{r.original_invoice_no}</td>
                  <td className="px-4 py-2.5">{r.party_name}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">
                    {r.reason}
                    <div className="text-[11px] text-slate-400">
                      {(r.items || []).map((i: any) => `${i.item_name} ×${i.quantity} (${i.condition})`).join(' · ')}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-end font-mono-num font-bold text-red-700">
                    {formatMoney(r.total_refund, settings.currency, lang)}
                  </td>
                  <td className="px-4 py-2.5 text-end">
                    <button
                      onClick={() =>
                        openPrint({
                          docType: 'return',
                          title: t('nav_returns'),
                          docNo: r.return_no,
                          date: r.created_at,
                          partyLabel: t('customer'),
                          partyName: r.party_name,
                          metaFields: [
                            { label: t('originalInvoice'), value: r.original_invoice_no },
                            { label: t('refundMethod'), value: r.refund_method },
                          ],
                          items: (r.items || []).map((i: any) => ({
                            name: i.item_name,
                            meta: i.condition === 'good' ? t('conditionGood') : t('conditionDamaged'),
                            qty: i.quantity,
                            unitPrice: i.unit_price,
                            total: i.quantity * i.unit_price,
                          })),
                          totals: [{ label: t('total'), value: formatMoney(r.total_refund, settings.currency, lang), bold: true }],
                        })
                      }
                      className="p-1.5 rounded hover:bg-slate-200"
                    >
                      <Printer className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Modal open={showModal} onClose={() => setShowModal(false)} title={t('newReturn')} size="lg">
        <form onSubmit={submitReturn} className="space-y-3 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('originalInvoice')} *</label>
              <select required value={selectedSaleId} onChange={(e) => loadSaleDetail(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="">—</option>
                {sales.map((s) => (
                  <option key={s.id} value={s.id}>{s.invoice_no} — {s.customer_name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('productType')}</label>
              <select value={retType} onChange={(e) => setRetType(e.target.value as any)} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="sale_return">{t('nav_returns')}</option>
                <option value="exchange">Exchange</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('refundMethod')}</label>
              <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="cash">{t('cash')}</option>
                <option value="card">{t('card')}</option>
                <option value="store_credit">{t('storeCredit')}</option>
                <option value="debt_adjust">{t('debtAdjust')}</option>
              </select>
            </div>
          </div>

          {saleItems.length > 0 && (
            <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
              {saleItems.map((it) => {
                const maxRet = Math.max(0, it.quantity - it.returned_qty);
                return (
                  <div key={it.id} className="p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-semibold text-slate-900">{it.product_name}</div>
                      <div className="text-slate-500">Sold: {it.quantity} · Already returned: {it.returned_qty} · Max: {maxRet}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        max={maxRet}
                        disabled={maxRet === 0}
                        value={selection[it.id]?.qty ?? 0}
                        onChange={(e) =>
                          setSelection((prev) => ({
                            ...prev,
                            [it.id]: { ...prev[it.id], qty: Math.min(maxRet, Math.max(0, Number(e.target.value) || 0)) },
                          }))
                        }
                        className="w-16 px-2 py-1 border border-slate-300 rounded font-mono-num text-center"
                      />
                      <select
                        value={selection[it.id]?.condition || 'good'}
                        onChange={(e) =>
                          setSelection((prev) => ({
                            ...prev,
                            [it.id]: { ...prev[it.id], condition: e.target.value as 'good' | 'damaged' },
                          }))
                        }
                        className="px-2 py-1 border border-slate-300 rounded bg-white"
                      >
                        <option value="good">{t('conditionGood')}</option>
                        <option value="damaged">{t('conditionDamaged')}</option>
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">{t('reason')} *</label>
            <input required value={reason} onChange={(e) => setReason(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 bg-slate-100 rounded-lg">{t('cancel')}</button>
            <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg font-medium">{t('confirm')}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
