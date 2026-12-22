import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Printer, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatMoney } from '../i18n/index.ts';
import { Modal } from '../components/Modal.tsx';

export const PurchasesPage: React.FC = () => {
  const { api, settings, lang, t, toast, can, openPrint } = useApp();
  const [purchases, setPurchases] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [spareParts, setSpareParts] = useState<any[]>([]);
  const [showModal, setShowModal] = useState(false);

  const [supplierId, setSupplierId] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(new Date().toISOString().slice(0, 10));
  const [discount, setDiscount] = useState(0);
  const [paidAmount, setPaidAmount] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<
    Array<{ item_type: 'product' | 'spare_part'; item_id: string; quantity: number; unit_cost: number; imeis: string }>
  >([{ item_type: 'product', item_id: '', quantity: 1, unit_cost: 0, imeis: '' }]);

  const load = useCallback(async () => {
    try {
      const [pu, su, pr, sp] = await Promise.all([
        api('/api/purchases'),
        api('/api/suppliers').catch(() => []),
        api('/api/products').catch(() => []),
        api('/api/spare-parts').catch(() => []),
      ]);
      setPurchases(pu);
      setSuppliers(su);
      setProducts(pr);
      setSpareParts(sp);
    } catch {
      // ignore
    }
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  const subtotal = lines.reduce((acc, l) => acc + (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0), 0);
  const total = Math.max(0, subtotal - (Number(discount) || 0));

  useEffect(() => {
    setPaidAmount(total);
  }, [total]);

  const savePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const validLines = lines
        .filter((l) => l.item_id)
        .map((l) => ({
          item_type: l.item_type,
          item_id: Number(l.item_id),
          quantity: Number(l.quantity) || 1,
          unit_cost: Number(l.unit_cost) || 0,
          imei_list: l.imeis
            .split(/[\n,;]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        }));
      if (validLines.length === 0) {
        toast('Select at least one item.', 'error');
        return;
      }
      await api('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: supplierId ? Number(supplierId) : null,
          invoice_no: invoiceNo,
          purchase_date: purchaseDate,
          discount: Number(discount) || 0,
          paid_amount: Number(paidAmount) || 0,
          payment_method: paymentMethod,
          notes,
          items: validLines,
        }),
      });
      toast('Purchase confirmed and stock updated.', 'success');
      setShowModal(false);
      setLines([{ item_type: 'product', item_id: '', quantity: 1, unit_cost: 0, imeis: '' }]);
      setInvoiceNo('');
      setDiscount(0);
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Purchase failed', 'error');
    }
  };

  const printPurchase = async (id: number) => {
    const res = await api(`/api/purchases/${id}`);
    openPrint({
      docType: 'purchase',
      title: t('nav_purchases'),
      docNo: res.purchase.invoice_no,
      date: res.purchase.created_at,
      partyLabel: t('supplier'),
      partyName: res.purchase.supplier_name,
      staffName: res.purchase.user_name,
      items: res.items.map((i: any) => ({
        name: i.item_name,
        meta: `${i.item_type} · ${i.sku}`,
        qty: i.quantity,
        unitPrice: i.unit_cost,
        total: i.total,
      })),
      totals: [
        { label: t('subtotal'), value: formatMoney(res.purchase.subtotal, settings.currency, lang) },
        { label: t('total'), value: formatMoney(res.purchase.total, settings.currency, lang), bold: true },
        { label: t('paid'), value: formatMoney(res.purchase.paid_amount, settings.currency, lang) },
        { label: t('remaining'), value: formatMoney(res.purchase.remaining_balance, settings.currency, lang) },
      ],
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-slate-900">{t('nav_purchases')}</h2>
        {can('purchases.manage') && (
          <button
            onClick={() => setShowModal(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg"
          >
            <Plus className="w-4 h-4" />
            <span>{t('newPurchase')}</span>
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
            <tr>
              <th className="px-4 py-2.5 text-start">{t('invoiceNo')}</th>
              <th className="px-4 py-2.5 text-start">{t('date')}</th>
              <th className="px-4 py-2.5 text-start">{t('supplier')}</th>
              <th className="px-4 py-2.5 text-end">{t('total')}</th>
              <th className="px-4 py-2.5 text-end">{t('paid')}</th>
              <th className="px-4 py-2.5 text-end">{t('remaining')}</th>
              <th className="px-4 py-2.5 text-start">{t('status')}</th>
              <th className="px-4 py-2.5 text-end">{t('actions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {purchases.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">{t('noData')}</td>
              </tr>
            ) : (
              purchases.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-mono-num font-semibold">{p.invoice_no}</td>
                  <td className="px-4 py-2.5 font-mono-num text-xs text-slate-600">{p.purchase_date}</td>
                  <td className="px-4 py-2.5">{p.supplier_name}</td>
                  <td className="px-4 py-2.5 text-end font-mono-num font-semibold">{formatMoney(p.total, settings.currency, lang)}</td>
                  <td className="px-4 py-2.5 text-end font-mono-num">{formatMoney(p.paid_amount, settings.currency, lang)}</td>
                  <td className="px-4 py-2.5 text-end font-mono-num text-amber-700">{formatMoney(p.remaining_balance, settings.currency, lang)}</td>
                  <td className="px-4 py-2.5 text-xs">{t(`pay_${p.payment_status}`)}</td>
                  <td className="px-4 py-2.5 text-end">
                    <button onClick={() => printPurchase(p.id)} className="p-1.5 rounded hover:bg-slate-200 text-slate-700">
                      <Printer className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Modal open={showModal} onClose={() => setShowModal(false)} title={t('newPurchase')} size="xl">
        <form onSubmit={savePurchase} className="space-y-4 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('supplier')}</label>
              <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="">—</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('invoiceNo')}</label>
              <input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="Auto" className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('date')}</label>
              <input type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
          </div>

          <div className="space-y-2 border border-slate-200 rounded-lg p-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-xs">{t('products')} / {t('nav_spare_parts')}</span>
              <button
                type="button"
                onClick={() =>
                  setLines((p) => [...p, { item_type: 'product', item_id: '', quantity: 1, unit_cost: 0, imeis: '' }])
                }
                className="text-xs font-medium text-blue-700 hover:underline"
              >
                + {t('addLine')}
              </button>
            </div>
            {lines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-start">
                <select
                  value={line.item_type}
                  onChange={(e) =>
                    setLines((p) =>
                      p.map((x, i) => (i === idx ? { ...x, item_type: e.target.value as any, item_id: '' } : x))
                    )
                  }
                  className="col-span-2 px-2 py-1.5 border border-slate-300 rounded bg-white text-xs"
                >
                  <option value="product">{t('products')}</option>
                  <option value="spare_part">{t('nav_spare_parts')}</option>
                </select>
                <select
                  required
                  value={line.item_id}
                  onChange={(e) => {
                    const id = e.target.value;
                    const list = line.item_type === 'spare_part' ? spareParts : products;
                    const found = list.find((it) => String(it.id) === id);
                    setLines((p) =>
                      p.map((x, i) =>
                        i === idx ? { ...x, item_id: id, unit_cost: found ? Number(found.purchase_price) || 0 : 0 } : x
                      )
                    );
                  }}
                  className="col-span-4 px-2 py-1.5 border border-slate-300 rounded bg-white text-xs"
                >
                  <option value="">—</option>
                  {(line.item_type === 'spare_part' ? spareParts : products).map((it) => (
                    <option key={it.id} value={it.id}>{it.name} ({it.sku})</option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  value={line.quantity}
                  onChange={(e) =>
                    setLines((p) => p.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) } : x)))
                  }
                  className="col-span-2 px-2 py-1.5 border border-slate-300 rounded font-mono-num text-xs"
                />
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={line.unit_cost}
                  onChange={(e) =>
                    setLines((p) => p.map((x, i) => (i === idx ? { ...x, unit_cost: Number(e.target.value) } : x)))
                  }
                  className="col-span-3 px-2 py-1.5 border border-slate-300 rounded font-mono-num text-xs"
                />
                <button
                  type="button"
                  onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}
                  className="col-span-1 p-1.5 text-slate-400 hover:text-red-600"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                {line.item_type === 'product' && (
                  <input
                    value={line.imeis}
                    onChange={(e) =>
                      setLines((p) => p.map((x, i) => (i === idx ? { ...x, imeis: e.target.value } : x)))
                    }
                    placeholder={t('imeiListHint')}
                    className="col-span-12 px-2 py-1 border border-slate-200 rounded text-xs font-mono-num bg-slate-50"
                  />
                )}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">{t('discount')}</label>
              <input type="number" min={0} value={discount} onChange={(e) => setDiscount(Number(e.target.value))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">{t('total')}</label>
              <div className="px-3 py-1.5 bg-slate-100 rounded-lg font-mono-num font-bold">{formatMoney(total, settings.currency, lang)}</div>
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">{t('paid')}</label>
              <input type="number" min={0} value={paidAmount} onChange={(e) => setPaidAmount(Number(e.target.value))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">{t('method')}</label>
              <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white">
                <option value="cash">{t('cash')}</option>
                <option value="card">{t('card')}</option>
                <option value="transfer">{t('transfer')}</option>
                <option value="other">{t('other')}</option>
              </select>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 bg-slate-100 rounded-lg">{t('cancel')}</button>
            <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg font-medium">{t('confirm')}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
