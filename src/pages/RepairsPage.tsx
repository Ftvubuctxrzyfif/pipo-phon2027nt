import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Printer, Search, Wrench } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner.ts';
import { formatDateTime, formatMoney } from '../i18n/index.ts';
import { Modal } from '../components/Modal.tsx';

const REPAIR_STATUSES = [
  'received',
  'waiting_diagnosis',
  'diagnosed',
  'waiting_approval',
  'waiting_parts',
  'in_progress',
  'ready',
  'delivered',
  'cancelled',
] as const;

export const RepairsPage: React.FC = () => {
  const { api, settings, lang, t, toast, can, openPrint } = useApp();
  const [repairs, setRepairs] = useState<any[]>([]);
  const [techs, setTechs] = useState<any[]>([]);
  const [spareParts, setSpareParts] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState<any>({
    customer_name: '',
    customer_phone: '',
    customer_address: '',
    brand: '',
    model: '',
    imei: '',
    color: '',
    device_condition: '',
    accessories_received: '',
    visible_damage: '',
    reported_problem: '',
    diagnosis: '',
    repair_description: '',
    internal_notes: '',
    customer_notes: '',
    technician_id: '',
    labor_cost: 0,
    estimated_date: '',
    warranty_days: settings.default_repair_warranty_days || 30,
  });

  const [detail, setDetail] = useState<{ repair: any; parts: any[]; payments: any[] } | null>(null);
  const [editDetail, setEditDetail] = useState<any>({});
  const [partSearch, setPartSearch] = useState('');
  const [partQty, setPartQty] = useState(1);
  const [payAmount, setPayAmount] = useState(0);
  const [payMethod, setPayMethod] = useState<'cash' | 'card' | 'transfer'>('cash');

  const load = useCallback(async (query = q, st = statusFilter) => {
    try {
      const [r, u, sp] = await Promise.all([
        api(`/api/repairs?q=${encodeURIComponent(query)}&status=${encodeURIComponent(st)}`),
        api('/api/users/options').catch(() => []),
        api('/api/spare-parts').catch(() => []),
      ]);
      setRepairs(r);
      setTechs(u);
      setSpareParts(sp);
    } catch {
      // ignore
    }
  }, [api, q, statusFilter]);

  useEffect(() => {
    load('', '');
  }, []);

  const openDetail = async (id: number) => {
    const res = await api(`/api/repairs/${id}`);
    setDetail(res);
    setEditDetail({ ...res.repair, technician_id: res.repair.technician_id || '' });
    setPayAmount(res.repair.remaining_balance || 0);
  };

  // USB scanner inside Repair detail reserves scanned spare part automatically
  useBarcodeScanner(async (code) => {
    if (detail) {
      try {
        const res = await api(`/api/barcode/lookup?code=${encodeURIComponent(code)}`);
        if (res.matchType === 'spare_part') {
          await api(`/api/repairs/${detail.repair.id}/parts`, {
            method: 'POST',
            body: JSON.stringify({ spare_part_id: res.item.id, quantity: 1 }),
          });
          toast(`Reserved part: ${res.item.name}`, 'success');
          openDetail(detail.repair.id);
          load();
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Barcode not found', 'error');
      }
    } else {
      setQ(code);
      load(code, statusFilter);
    }
  }, !showNew);

  const createRepair = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const created = await api('/api/repairs', { method: 'POST', body: JSON.stringify(form) });
      toast(`Ticket ${created.ticket_no} created`, 'success');
      setShowNew(false);
      load();
      printRepair(created, [], 'repair_intake');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Create failed', 'error');
    }
  };

  const updateRepair = async () => {
    if (!detail) return;
    try {
      await api(`/api/repairs/${detail.repair.id}`, {
        method: 'PUT',
        body: JSON.stringify(editDetail),
      });
      toast(t('save') + ' ✓', 'success');
      openDetail(detail.repair.id);
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Update failed', 'error');
    }
  };

  const reservePart = async (spId: number) => {
    if (!detail) return;
    try {
      await api(`/api/repairs/${detail.repair.id}/parts`, {
        method: 'POST',
        body: JSON.stringify({ spare_part_id: spId, quantity: Math.max(1, partQty) }),
      });
      toast('Part reserved.', 'success');
      openDetail(detail.repair.id);
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Cannot reserve part', 'error');
    }
  };

  const consumePart = async (lineId: number) => {
    if (!detail) return;
    try {
      await api(`/api/repairs/${detail.repair.id}/parts/${lineId}/consume`, { method: 'POST' });
      toast('Part marked consumed (no double deduction).', 'success');
      openDetail(detail.repair.id);
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
  };

  const releasePart = async (lineId: number) => {
    if (!detail) return;
    try {
      await api(`/api/repairs/${detail.repair.id}/parts/${lineId}/release`, { method: 'POST' });
      toast('Reserved part released back to stock.', 'success');
      openDetail(detail.repair.id);
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
  };

  const recordRepairPayment = async () => {
    if (!detail || payAmount <= 0) return;
    try {
      await api(`/api/repairs/${detail.repair.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amount: payAmount,
          method: payMethod,
          idempotency_key: `rep-${detail.repair.id}-${Date.now()}`,
        }),
      });
      toast('Payment recorded.', 'success');
      openDetail(detail.repair.id);
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Payment failed', 'error');
    }
  };

  const printRepair = (
    r: any,
    parts: any[],
    kind: 'repair_intake' | 'repair_estimate' | 'repair_completion' | 'repair_warranty'
  ) => {
    const titleKey =
      kind === 'repair_intake'
        ? 'intakeReceipt'
        : kind === 'repair_estimate'
          ? 'estimateDoc'
          : kind === 'repair_completion'
            ? 'completionReceipt'
            : 'warrantyDoc';
    openPrint({
      docType: kind,
      title: t(titleKey),
      docNo: r.ticket_no,
      date: r.created_at,
      partyLabel: t('customer'),
      partyName: r.customer_name,
      partyPhone: r.customer_phone,
      partyAddress: r.customer_address,
      staffName: r.technician_name || r.user_name,
      metaFields: [
        { label: `${t('brand')} / ${t('model')}`, value: `${r.brand || ''} ${r.model || ''}`.trim() || '-' },
        { label: t('imei'), value: r.imei || '-' },
        { label: t('status'), value: t(`st_${r.status}`) },
        { label: t('reportedProblem'), value: r.reported_problem || '-' },
        ...(r.diagnosis ? [{ label: t('diagnosis'), value: r.diagnosis }] : []),
        ...(r.accessories_received ? [{ label: t('accessoriesReceived'), value: r.accessories_received }] : []),
        ...(r.visible_damage ? [{ label: t('visibleDamage'), value: r.visible_damage }] : []),
      ],
      items: [
        ...(r.labor_cost > 0
          ? [{ name: t('laborCost'), qty: 1, unitPrice: r.labor_cost, total: r.labor_cost }]
          : []),
        ...parts
          .filter((p) => p.state !== 'released')
          .map((p) => ({
            name: p.part_name,
            meta: `${t(`q_${p.quality}`)} · ${t(`part${p.state.charAt(0).toUpperCase() + p.state.slice(1)}`)}`,
            qty: p.quantity,
            unitPrice: p.unit_price,
            total: p.quantity * p.unit_price,
          })),
      ],
      totals: [
        { label: t('laborCost'), value: formatMoney(r.labor_cost, settings.currency, lang) },
        { label: t('partsCharge'), value: formatMoney(r.parts_charge, settings.currency, lang) },
        { label: t('total'), value: formatMoney(r.total_price, settings.currency, lang), bold: true },
        { label: t('paid'), value: formatMoney(r.paid_amount, settings.currency, lang) },
        { label: t('remaining'), value: formatMoney(r.remaining_balance, settings.currency, lang) },
      ],
      warrantyText: r.warranty_days > 0 ? `${r.warranty_days} ${t('warrantyDays')}` : undefined,
      notes: r.customer_notes || undefined,
    });
  };

  const filteredParts = spareParts.filter(
    (sp) =>
      sp.available_qty > 0 &&
      (!partSearch.trim() ||
        sp.name.toLowerCase().includes(partSearch.toLowerCase()) ||
        sp.sku.toLowerCase().includes(partSearch.toLowerCase()) ||
        sp.barcode.toLowerCase().includes(partSearch.toLowerCase()) ||
        (sp.compatible_model || '').toLowerCase().includes(partSearch.toLowerCase()))
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-slate-900">{t('nav_repairs')}</h2>
        {can('repairs.manage') && (
          <button
            onClick={() => {
              setForm({
                customer_name: '',
                customer_phone: '',
                customer_address: '',
                brand: '',
                model: '',
                imei: '',
                color: '',
                device_condition: '',
                accessories_received: '',
                visible_damage: '',
                reported_problem: '',
                diagnosis: '',
                repair_description: '',
                internal_notes: '',
                customer_notes: '',
                technician_id: '',
                labor_cost: 0,
                estimated_date: '',
                warranty_days: settings.default_repair_warranty_days || 30,
              });
              setShowNew(true);
            }}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg"
          >
            <Plus className="w-4 h-4" />
            <span>{t('newRepair')}</span>
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              load(e.target.value, statusFilter);
            }}
            placeholder={t('search')}
            className="w-full ps-9 pe-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            load(q, e.target.value);
          }}
          className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
        >
          <option value="">{t('status')}: {t('all')}</option>
          {REPAIR_STATUSES.map((st) => (
            <option key={st} value={st}>{t(`st_${st}`)}</option>
          ))}
        </select>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="px-4 py-2.5 text-start">{t('ticketNo')}</th>
                <th className="px-4 py-2.5 text-start">{t('customer')}</th>
                <th className="px-4 py-2.5 text-start">{t('brand')} / {t('model')}</th>
                <th className="px-4 py-2.5 text-start">{t('status')}</th>
                <th className="px-4 py-2.5 text-start">{t('technician')}</th>
                <th className="px-4 py-2.5 text-end">{t('total')}</th>
                <th className="px-4 py-2.5 text-end">{t('remaining')}</th>
                <th className="px-4 py-2.5 text-end">{t('actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {repairs.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">{t('noData')}</td>
                </tr>
              ) : (
                repairs.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50 cursor-pointer" onClick={() => openDetail(r.id)}>
                    <td className="px-4 py-2.5 font-mono-num font-semibold text-blue-700">
                      {r.ticket_no}
                      <div className="text-[11px] font-normal text-slate-500">{formatDateTime(r.created_at, lang).date}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{r.customer_name}</div>
                      <div className="text-xs text-slate-500 font-mono-num">{r.customer_phone}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium">{r.brand} {r.model}</div>
                      {r.imei && <div className="text-xs text-slate-500 font-mono-num">{r.imei}</div>}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-medium">{t(`st_${r.status}`)}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{r.technician_name || '-'}</td>
                    <td className="px-4 py-2.5 text-end font-mono-num font-semibold">
                      {formatMoney(r.total_price, settings.currency, lang)}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono-num text-amber-700">
                      {formatMoney(r.remaining_balance, settings.currency, lang)}
                    </td>
                    <td className="px-4 py-2.5 text-end" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => openDetail(r.id)}
                        className="p-1.5 rounded hover:bg-slate-200 text-slate-700"
                      >
                        <Wrench className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Repair Modal */}
      <Modal open={showNew} onClose={() => setShowNew(false)} title={t('newRepair')} size="lg">
        <form onSubmit={createRepair} className="space-y-3 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('customer')} *</label>
              <input required value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('phone')}</label>
              <input value={form.customer_phone} onChange={(e) => setForm({ ...form, customer_phone: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('address')}</label>
              <input value={form.customer_address} onChange={(e) => setForm({ ...form, customer_address: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('brand')}</label>
              <input value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('model')}</label>
              <input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('imei')}</label>
              <input value={form.imei} onChange={(e) => setForm({ ...form, imei: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('color')}</label>
              <input value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('accessoriesReceived')}</label>
              <input value={form.accessories_received} onChange={(e) => setForm({ ...form, accessories_received: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('visibleDamage')}</label>
              <input value={form.visible_damage} onChange={(e) => setForm({ ...form, visible_damage: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('reportedProblem')} *</label>
              <textarea required rows={2} value={form.reported_problem} onChange={(e) => setForm({ ...form, reported_problem: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('technician')}</label>
              <select value={form.technician_id} onChange={(e) => setForm({ ...form, technician_id: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="">—</option>
                {techs.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('laborCost')}</label>
              <input type="number" min={0} value={form.labor_cost} onChange={(e) => setForm({ ...form, labor_cost: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('warrantyDays')}</label>
              <input type="number" min={0} value={form.warranty_days} onChange={(e) => setForm({ ...form, warranty_days: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setShowNew(false)} className="px-4 py-2 bg-slate-100 rounded-lg">{t('cancel')}</button>
            <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg font-medium">{t('create')}</button>
          </div>
        </form>
      </Modal>

      {/* Repair Detail & Spare Parts State Machine Modal */}
      <Modal
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={`${detail?.repair.ticket_no || ''} — ${detail?.repair.brand || ''} ${detail?.repair.model || ''}`}
        size="xl"
      >
        {detail && (
          <div className="space-y-5 text-sm">
            {/* Quick print docs */}
            <div className="flex flex-wrap items-center gap-2 pb-3 border-b border-slate-200">
              {(['repair_intake', 'repair_estimate', 'repair_completion', 'repair_warranty'] as const).map((k) => (
                <button
                  key={k}
                  onClick={() => printRepair(detail.repair, detail.parts, k)}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>
                    {k === 'repair_intake'
                      ? t('intakeReceipt')
                      : k === 'repair_estimate'
                        ? t('estimateDoc')
                        : k === 'repair_completion'
                          ? t('completionReceipt')
                          : t('warrantyDoc')}
                  </span>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Left: Ticket Details */}
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">{t('status')}</label>
                    <select
                      value={editDetail.status || ''}
                      onChange={(e) => setEditDetail({ ...editDetail, status: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      {REPAIR_STATUSES.map((st) => (
                        <option key={st} value={st}>{t(`st_${st}`)}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">{t('technician')}</label>
                    <select
                      value={editDetail.technician_id || ''}
                      onChange={(e) => setEditDetail({ ...editDetail, technician_id: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="">—</option>
                      {techs.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">{t('laborCost')}</label>
                    <input type="number" min={0} value={editDetail.labor_cost ?? 0} onChange={(e) => setEditDetail({ ...editDetail, labor_cost: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">{t('warrantyDays')}</label>
                    <input type="number" min={0} value={editDetail.warranty_days ?? 0} onChange={(e) => setEditDetail({ ...editDetail, warranty_days: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">{t('diagnosis')}</label>
                  <textarea rows={2} value={editDetail.diagnosis || ''} onChange={(e) => setEditDetail({ ...editDetail, diagnosis: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">{t('repairDescription')}</label>
                  <textarea rows={2} value={editDetail.repair_description || ''} onChange={(e) => setEditDetail({ ...editDetail, repair_description: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">{t('internalNotes')}</label>
                    <textarea rows={2} value={editDetail.internal_notes || ''} onChange={(e) => setEditDetail({ ...editDetail, internal_notes: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">{t('customerNotes')}</label>
                    <textarea rows={2} value={editDetail.customer_notes || ''} onChange={(e) => setEditDetail({ ...editDetail, customer_notes: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                  </div>
                </div>
                {can('repairs.manage') && (
                  <button
                    onClick={updateRepair}
                    className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-lg font-medium"
                  >
                    {t('save')}
                  </button>
                )}
              </div>

              {/* Right: Spare Parts + Payments */}
              <div className="space-y-4">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span>{t('partsCost')} (internal):</span>
                    <span className="font-mono-num">{formatMoney(detail.repair.parts_cost, settings.currency, lang)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>{t('partsCharge')}:</span>
                    <span className="font-mono-num">{formatMoney(detail.repair.parts_charge, settings.currency, lang)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-sm border-t border-slate-200 pt-1.5">
                    <span>{t('total')}:</span>
                    <span className="font-mono-num text-blue-700">{formatMoney(detail.repair.total_price, settings.currency, lang)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>{t('paid')} / {t('remaining')}:</span>
                    <span className="font-mono-num">
                      {formatMoney(detail.repair.paid_amount, settings.currency, lang)} /{' '}
                      <strong className="text-amber-700">{formatMoney(detail.repair.remaining_balance, settings.currency, lang)}</strong>
                    </span>
                  </div>
                  <div className="flex justify-between text-emerald-700 font-medium">
                    <span>{t('totalProfit')}:</span>
                    <span className="font-mono-num">
                      {formatMoney(detail.repair.total_price - detail.repair.parts_cost, settings.currency, lang)}
                    </span>
                  </div>
                </div>

                {/* Attached Spare Parts (Reserved -> Consumed / Released) */}
                <div>
                  <h4 className="font-semibold text-xs text-slate-700 mb-2">{t('nav_spare_parts')}</h4>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg mb-2">
                    {detail.parts.length === 0 ? (
                      <div className="p-3 text-xs text-slate-400 text-center">{t('noData')}</div>
                    ) : (
                      detail.parts.map((line) => (
                        <div key={line.id} className="p-2.5 flex items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-medium text-slate-900">{line.part_name} × {line.quantity}</div>
                            <div className="text-slate-500">
                              {t(`q_${line.quality}`)} · {t(`part${line.state.charAt(0).toUpperCase() + line.state.slice(1)}`)} · {formatMoney(line.unit_price * line.quantity, settings.currency, lang)}
                            </div>
                          </div>
                          {line.state === 'reserved' && (
                            <div className="flex items-center gap-1">
                              {can('repairs.consume_parts') && (
                                <button onClick={() => consumePart(line.id)} className="px-2 py-1 bg-emerald-600 text-white rounded hover:bg-emerald-700 font-medium">
                                  {t('consumePart')}
                                </button>
                              )}
                              <button onClick={() => releasePart(line.id)} className="px-2 py-1 bg-slate-200 text-slate-800 rounded hover:bg-slate-300">
                                {t('releasePart')}
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  {detail.repair.status !== 'cancelled' && can('repairs.manage') && (
                    <div className="space-y-1.5">
                      <div className="flex gap-2">
                        <input
                          value={partSearch}
                          onChange={(e) => setPartSearch(e.target.value)}
                          placeholder={t('search') + ' ' + t('nav_spare_parts')}
                          className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                        />
                        <input
                          type="number"
                          min={1}
                          value={partQty}
                          onChange={(e) => setPartQty(Math.max(1, Number(e.target.value) || 1))}
                          className="w-16 px-2 py-1.5 border border-slate-300 rounded-lg text-xs font-mono-num text-center"
                        />
                      </div>
                      <div className="max-h-32 overflow-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                        {filteredParts.slice(0, 12).map((sp) => (
                          <button
                            key={sp.id}
                            onClick={() => reservePart(sp.id)}
                            className="w-full px-2.5 py-1.5 text-xs flex items-center justify-between hover:bg-blue-50 text-start"
                          >
                            <span>
                              {sp.name} <span className="text-slate-400">({sp.compatible_model} · {t('availableQty')}: {sp.available_qty})</span>
                            </span>
                            <span className="font-semibold text-blue-700">{t('reservePart')}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Payment Recording */}
                {detail.repair.remaining_balance > 0 && can('debts.manage') && (
                  <div className="border-t border-slate-200 pt-3 flex items-center gap-2">
                    <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as any)} className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white">
                      <option value="cash">{t('cash')}</option>
                      <option value="card">{t('card')}</option>
                      <option value="transfer">{t('transfer')}</option>
                    </select>
                    <input
                      type="number"
                      min={0.01}
                      step="0.01"
                      value={payAmount}
                      onChange={(e) => setPayAmount(Number(e.target.value))}
                      className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono-num"
                    />
                    <button onClick={recordRepairPayment} className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-medium">
                      {t('recordPayment')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
