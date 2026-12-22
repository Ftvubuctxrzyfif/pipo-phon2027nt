import React, { useCallback, useEffect, useState } from 'react';
import { Barcode, Edit, Plus, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner.ts';
import { formatDateTime, formatMoney } from '../i18n/index.ts';
import { Modal } from '../components/Modal.tsx';
import { BarcodeSvg } from '../components/BarcodeView.tsx';

export const InventoryPage: React.FC = () => {
  const { api, settings, lang, t, toast, can, openLabelPrint } = useApp();
  const [tab, setTab] = useState<'products' | 'devices' | 'movements' | 'meta'>('products');
  const [q, setQ] = useState('');
  const [products, setProducts] = useState<any[]>([]);
  const [devices, setDevices] = useState<any[]>([]);
  const [movements, setMovements] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [brands, setBrands] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);

  // Product modal
  const [showProdModal, setShowProdModal] = useState(false);
  const [editingProd, setEditingProd] = useState<any | null>(null);
  const [pForm, setPForm] = useState<any>({
    name: '',
    sku: '',
    barcode: '',
    barcode_format: settings.default_barcode_format || 'CODE128',
    product_type: 'general',
    category_id: '',
    brand: '',
    model: '',
    purchase_price: 0,
    selling_price: 0,
    quantity: 0,
    min_stock: settings.low_stock_threshold || 3,
    max_stock: 0,
    supplier_id: '',
    shelf_location: '',
    warranty_months: settings.default_warranty_months || 0,
    description: '',
    image_url: '',
  });

  // Adjust modal
  const [adjProd, setAdjProd] = useState<any | null>(null);
  const [adjForm, setAdjForm] = useState({ movement_type: 'adjustment_in', quantity: 1, new_quantity: 0, reason: '' });

  // IMEI modal
  const [showImeiModal, setShowImeiModal] = useState(false);
  const [dForm, setDForm] = useState<any>({
    product_id: '',
    imei: '',
    serial_number: '',
    color: '',
    storage: '',
    ram: '',
    purchase_price: 0,
    selling_price: 0,
    supplier_id: '',
    warranty_months: 12,
  });

  const [newCat, setNewCat] = useState({ name: '', type: 'product' });
  const [newBrand, setNewBrand] = useState('');

  const loadAll = useCallback(async (query = q) => {
    try {
      const [p, c, b, s] = await Promise.all([
        api(`/api/products?q=${encodeURIComponent(query)}`),
        api('/api/categories'),
        api('/api/brands'),
        api('/api/suppliers').catch(() => []),
      ]);
      setProducts(p);
      setCategories(c);
      setBrands(b);
      setSuppliers(s);
    } catch {
      // ignore
    }
  }, [api, q]);

  const loadDevices = useCallback(async (query = q) => {
    try {
      setDevices(await api(`/api/devices?q=${encodeURIComponent(query)}`));
    } catch {
      // ignore
    }
  }, [api, q]);

  const loadMovements = useCallback(async () => {
    try {
      setMovements(await api('/api/inventory/movements'));
    } catch {
      // ignore
    }
  }, [api]);

  useEffect(() => {
    loadAll('');
  }, []);

  useEffect(() => {
    if (tab === 'devices') loadDevices(q);
    if (tab === 'movements') loadMovements();
  }, [tab]);

  // USB scanner filters inventory immediately
  useBarcodeScanner((code) => {
    setQ(code);
    if (tab === 'devices') loadDevices(code);
    else loadAll(code);
    toast(`Scanned: ${code}`, 'info');
  }, !showProdModal && !showImeiModal);

  const openNewProduct = async () => {
    setEditingProd(null);
    let gen = { sku: '', barcode: '', format: settings.default_barcode_format || 'CODE128' };
    try {
      gen = await api('/api/barcode/generate', {
        method: 'POST',
        body: JSON.stringify({ format: settings.default_barcode_format || 'CODE128', prefix: 'PRD' }),
      });
    } catch {
      // fallback empty
    }
    setPForm({
      name: '',
      sku: gen.sku,
      barcode: gen.barcode,
      barcode_format: gen.format,
      product_type: 'general',
      category_id: '',
      brand: '',
      model: '',
      purchase_price: 0,
      selling_price: 0,
      quantity: 0,
      min_stock: settings.low_stock_threshold || 3,
      max_stock: 0,
      supplier_id: '',
      shelf_location: '',
      warranty_months: settings.default_warranty_months || 0,
      description: '',
      image_url: '',
    });
    setShowProdModal(true);
  };

  const openEditProduct = (p: any) => {
    setEditingProd(p);
    setPForm({ ...p, category_id: p.category_id || '', supplier_id: p.supplier_id || '' });
    setShowProdModal(true);
  };

  const handleGenBarcode = async () => {
    const res = await api('/api/barcode/generate', {
      method: 'POST',
      body: JSON.stringify({ format: pForm.barcode_format || 'EAN13', prefix: pForm.product_type === 'phone' ? 'PHN' : 'PRD' }),
    });
    setPForm((f: any) => ({ ...f, barcode: res.barcode, sku: f.sku || res.sku }));
  };

  const saveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingProd) {
        await api(`/api/products/${editingProd.id}`, {
          method: 'PUT',
          body: JSON.stringify(pForm),
        });
      } else {
        await api('/api/products', {
          method: 'POST',
          body: JSON.stringify(pForm),
        });
      }
      toast(t('save') + ' ✓', 'success');
      setShowProdModal(false);
      loadAll(q);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    }
  };

  const submitAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjProd) return;
    try {
      await api(`/api/products/${adjProd.id}/adjust`, {
        method: 'POST',
        body: JSON.stringify(adjForm),
      });
      toast('Stock adjusted.', 'success');
      setAdjProd(null);
      loadAll(q);
      loadMovements();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Adjustment failed', 'error');
    }
  };

  const saveDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/api/devices', { method: 'POST', body: JSON.stringify(dForm) });
      toast('IMEI registered.', 'success');
      setShowImeiModal(false);
      loadDevices(q);
      loadAll(q);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'IMEI error', 'error');
    }
  };

  const productCats = categories.filter((c) => c.type === 'product');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-slate-900">{t('nav_inventory')}</h2>
        <div className="flex items-center gap-2">
          {can('inventory.manage') && tab === 'products' && (
            <button
              onClick={openNewProduct}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg"
            >
              <Plus className="w-4 h-4" />
              <span>{t('addProduct')}</span>
            </button>
          )}
          {can('inventory.manage') && tab === 'devices' && (
            <button
              onClick={() => {
                setDForm({
                  product_id: products.find((p) => p.product_type === 'phone')?.id || products[0]?.id || '',
                  imei: '',
                  serial_number: '',
                  color: '',
                  storage: '',
                  ram: '',
                  purchase_price: 0,
                  selling_price: 0,
                  supplier_id: '',
                  warranty_months: 12,
                });
                setShowImeiModal(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg"
            >
              <Plus className="w-4 h-4" />
              <span>{t('registerImei')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Tabs + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg text-sm">
          {(['products', 'devices', 'movements', 'meta'] as const).map((k) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap ${
                tab === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              {k === 'products'
                ? t('products')
                : k === 'devices'
                  ? t('phoneDevices')
                  : k === 'movements'
                    ? t('stockMovements')
                    : t('categoriesBrands')}
            </button>
          ))}
        </div>

        {(tab === 'products' || tab === 'devices') && (
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
            <input
              type="text"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                if (tab === 'devices') loadDevices(e.target.value);
                else loadAll(e.target.value);
              }}
              placeholder={t('search')}
              className="w-full ps-9 pe-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
            />
          </div>
        )}
      </div>

      {/* Products Table */}
      {tab === 'products' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-start">{t('name')}</th>
                  <th className="px-4 py-2.5 text-start">{t('sku')} / {t('barcode')}</th>
                  <th className="px-4 py-2.5 text-start">{t('category')}</th>
                  <th className="px-4 py-2.5 text-end">{t('purchasePrice')}</th>
                  <th className="px-4 py-2.5 text-end">{t('sellingPrice')}</th>
                  <th className="px-4 py-2.5 text-end">{t('qty')}</th>
                  <th className="px-4 py-2.5 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {products.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">{t('noData')}</td>
                  </tr>
                ) : (
                  products.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{p.name}</div>
                        <div className="text-xs text-slate-500">
                          {[p.brand, p.model, p.product_type === 'phone' ? `${p.available_imeis} IMEI` : ''].filter(Boolean).join(' · ')}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono-num text-xs">
                        <div>{p.sku}</div>
                        <div className="text-slate-500">{p.barcode}</div>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{p.category_name || '-'}</td>
                      <td className="px-4 py-2.5 text-end font-mono-num text-xs">
                        {formatMoney(p.purchase_price, settings.currency, lang)}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono-num font-semibold">
                        {formatMoney(p.selling_price, settings.currency, lang)}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-end font-mono-num font-bold ${
                          p.quantity <= 0 ? 'text-red-700' : p.quantity <= p.min_stock ? 'text-amber-700' : 'text-slate-900'
                        }`}
                      >
                        {p.quantity}
                      </td>
                      <td className="px-4 py-2.5 text-end">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() =>
                              openLabelPrint([
                                {
                                  name: p.name,
                                  sku: p.sku,
                                  barcode: p.barcode,
                                  format: p.barcode_format || 'CODE128',
                                  price: p.selling_price,
                                  copies: 1,
                                },
                              ])
                            }
                            title={t('printLabels')}
                            className="p-1.5 rounded hover:bg-slate-200 text-slate-700"
                          >
                            <Barcode className="w-4 h-4" />
                          </button>
                          {can('inventory.adjust_stock') && (
                            <button
                              onClick={() => {
                                setAdjProd(p);
                                setAdjForm({ movement_type: 'adjustment_in', quantity: 1, new_quantity: p.quantity, reason: '' });
                              }}
                              title={t('adjustStock')}
                              className="p-1.5 rounded hover:bg-slate-200 text-slate-700"
                            >
                              <SlidersHorizontal className="w-4 h-4" />
                            </button>
                          )}
                          {can('inventory.manage') && (
                            <>
                              <button
                                onClick={() => openEditProduct(p)}
                                title={t('edit')}
                                className="p-1.5 rounded hover:bg-slate-200 text-slate-700"
                              >
                                <Edit className="w-4 h-4" />
                              </button>
                              <button
                                onClick={async () => {
                                  await api(`/api/products/${p.id}`, { method: 'DELETE' });
                                  loadAll(q);
                                }}
                                title={t('delete')}
                                className="p-1.5 rounded hover:bg-red-100 text-red-600"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Phone IMEI Devices */}
      {tab === 'devices' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-start">{t('imei')}</th>
                  <th className="px-4 py-2.5 text-start">{t('name')}</th>
                  <th className="px-4 py-2.5 text-start">{t('color')} / {t('storage')}</th>
                  <th className="px-4 py-2.5 text-start">{t('status')}</th>
                  <th className="px-4 py-2.5 text-start">{t('customer')}</th>
                  <th className="px-4 py-2.5 text-end">{t('sellingPrice')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {devices.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">{t('noData')}</td>
                  </tr>
                ) : (
                  devices.map((d) => (
                    <tr key={d.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono-num font-semibold">{d.imei}</td>
                      <td className="px-4 py-2.5">
                        <div>{d.product_name}</div>
                        {d.serial_number && <div className="text-xs text-slate-500 font-mono-num">SN: {d.serial_number}</div>}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">
                        {[d.color, d.storage, d.ram].filter(Boolean).join(' · ') || '-'}
                      </td>
                      <td className="px-4 py-2.5 text-xs font-medium">{d.status}</td>
                      <td className="px-4 py-2.5 text-xs">
                        {d.customer_name || '-'} {d.sale_invoice_no ? `(${d.sale_invoice_no})` : ''}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono-num font-semibold">
                        {formatMoney(d.selling_price, settings.currency, lang)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Stock Movements History */}
      {tab === 'movements' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-start">{t('date')}</th>
                  <th className="px-4 py-2.5 text-start">{t('name')}</th>
                  <th className="px-4 py-2.5 text-start">{t('productType')}</th>
                  <th className="px-4 py-2.5 text-end">{t('qty')}</th>
                  <th className="px-4 py-2.5 text-start">{t('reason')}</th>
                  <th className="px-4 py-2.5 text-start">{t('responsible')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {movements.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">{t('noData')}</td>
                  </tr>
                ) : (
                  movements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2 font-mono-num text-slate-600">
                        {formatDateTime(m.created_at, lang).date} {formatDateTime(m.created_at, lang).time}
                      </td>
                      <td className="px-4 py-2 font-medium text-slate-900">{m.item_name}</td>
                      <td className="px-4 py-2 font-mono-num">{m.movement_type}</td>
                      <td className={`px-4 py-2 text-end font-mono-num font-bold ${m.quantity_change > 0 ? 'text-emerald-700' : m.quantity_change < 0 ? 'text-red-700' : 'text-slate-500'}`}>
                        {m.quantity_change > 0 ? `+${m.quantity_change}` : m.quantity_change} ({m.previous_qty}→{m.new_qty})
                      </td>
                      <td className="px-4 py-2 text-slate-600">{m.reason}</td>
                      <td className="px-4 py-2 text-slate-600">{m.user_name}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Categories & Brands */}
      {tab === 'meta' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="font-semibold text-sm">{t('category')}</h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await api('/api/categories', { method: 'POST', body: JSON.stringify(newCat) });
                setNewCat({ ...newCat, name: '' });
                loadAll(q);
              }}
              className="flex gap-2"
            >
              <input
                required
                value={newCat.name}
                onChange={(e) => setNewCat({ ...newCat, name: e.target.value })}
                placeholder={t('name')}
                className="flex-1 px-3 py-1.5 border border-slate-300 rounded-lg text-sm"
              />
              <select
                value={newCat.type}
                onChange={(e) => setNewCat({ ...newCat, type: e.target.value })}
                className="px-2 py-1.5 border border-slate-300 rounded-lg text-sm bg-white"
              >
                <option value="product">{t('products')}</option>
                <option value="spare_part">{t('nav_spare_parts')}</option>
                <option value="expense">{t('nav_expenses')}</option>
              </select>
              <button className="px-3 py-1.5 bg-blue-700 text-white rounded-lg text-sm font-medium">{t('add')}</button>
            </form>
            <div className="divide-y divide-slate-100 text-sm">
              {categories.map((c) => (
                <div key={c.id} className="py-1.5 flex items-center justify-between">
                  <span>{c.name} <span className="text-xs text-slate-400">· {c.type}</span></span>
                  <button
                    onClick={async () => {
                      await api(`/api/categories/${c.id}`, { method: 'DELETE' });
                      loadAll(q);
                    }}
                    className="text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="font-semibold text-sm">{t('brand')}</h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await api('/api/brands', { method: 'POST', body: JSON.stringify({ name: newBrand }) });
                setNewBrand('');
                loadAll(q);
              }}
              className="flex gap-2"
            >
              <input
                required
                value={newBrand}
                onChange={(e) => setNewBrand(e.target.value)}
                placeholder={t('brand')}
                className="flex-1 px-3 py-1.5 border border-slate-300 rounded-lg text-sm"
              />
              <button className="px-3 py-1.5 bg-blue-700 text-white rounded-lg text-sm font-medium">{t('add')}</button>
            </form>
            <div className="flex flex-wrap gap-2 text-xs text-slate-700">
              {brands.map((b) => (
                <span key={b.id} className="px-2 py-1 bg-slate-100 rounded">{b.name}</span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Product Create/Edit Modal */}
      <Modal
        open={showProdModal}
        onClose={() => setShowProdModal(false)}
        title={editingProd ? t('editProduct') : t('addProduct')}
        size="lg"
      >
        <form onSubmit={saveProduct} className="space-y-4 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('name')} *</label>
              <input required value={pForm.name} onChange={(e) => setPForm({ ...pForm, name: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('productType')}</label>
              <select value={pForm.product_type} onChange={(e) => setPForm({ ...pForm, product_type: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="phone">{t('typePhone')}</option>
                <option value="accessory">{t('typeAccessory')}</option>
                <option value="general">{t('typeGeneral')}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('category')}</label>
              <select value={pForm.category_id} onChange={(e) => setPForm({ ...pForm, category_id: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="">—</option>
                {productCats.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('sku')}</label>
              <input value={pForm.sku} onChange={(e) => setPForm({ ...pForm, sku: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('barcode')}</label>
              <div className="flex gap-1.5">
                <input value={pForm.barcode} onChange={(e) => setPForm({ ...pForm, barcode: e.target.value })} className="flex-1 px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
                <select value={pForm.barcode_format} onChange={(e) => setPForm({ ...pForm, barcode_format: e.target.value })} className="px-2 py-2 border border-slate-300 rounded-lg bg-white text-xs">
                  <option value="CODE128">128</option>
                  <option value="EAN13">EAN-13</option>
                  <option value="EAN8">EAN-8</option>
                </select>
                <button type="button" onClick={handleGenBarcode} className="px-2.5 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-xs font-medium">
                  {t('generateBarcode')}
                </button>
              </div>
            </div>
            {pForm.barcode && (
              <div className="sm:col-span-2 flex justify-center py-2 bg-slate-50 border border-slate-200 rounded-lg">
                <BarcodeSvg value={pForm.barcode} format={pForm.barcode_format} height={36} />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('brand')}</label>
              <input value={pForm.brand} onChange={(e) => setPForm({ ...pForm, brand: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('model')}</label>
              <input value={pForm.model} onChange={(e) => setPForm({ ...pForm, model: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('purchasePrice')}</label>
              <input type="number" step="0.01" min={0} value={pForm.purchase_price} onChange={(e) => setPForm({ ...pForm, purchase_price: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('sellingPrice')}</label>
              <input type="number" step="0.01" min={0} value={pForm.selling_price} onChange={(e) => setPForm({ ...pForm, selling_price: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            {!editingProd && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">{t('qty')}</label>
                <input type="number" min={0} value={pForm.quantity} onChange={(e) => setPForm({ ...pForm, quantity: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('minStock')}</label>
              <input type="number" min={0} value={pForm.min_stock} onChange={(e) => setPForm({ ...pForm, min_stock: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('shelfLocation')}</label>
              <input value={pForm.shelf_location} onChange={(e) => setPForm({ ...pForm, shelf_location: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('warrantyMonths')}</label>
              <input type="number" min={0} value={pForm.warranty_months} onChange={(e) => setPForm({ ...pForm, warranty_months: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('supplier')}</label>
              <select value={pForm.supplier_id} onChange={(e) => setPForm({ ...pForm, supplier_id: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="">—</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setShowProdModal(false)} className="px-4 py-2 bg-slate-100 rounded-lg font-medium">{t('cancel')}</button>
            <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg font-medium">{t('save')}</button>
          </div>
        </form>
      </Modal>

      {/* Stock Adjustment Modal */}
      <Modal open={Boolean(adjProd)} onClose={() => setAdjProd(null)} title={`${t('adjustStock')} — ${adjProd?.name || ''}`}>
        <form onSubmit={submitAdjust} className="space-y-3 text-sm">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">{t('productType')}</label>
            <select value={adjForm.movement_type} onChange={(e) => setAdjForm({ ...adjForm, movement_type: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
              <option value="adjustment_in">{t('stockIn')}</option>
              <option value="adjustment_out">{t('stockOut')}</option>
              <option value="damaged">{t('damaged')}</option>
              <option value="lost">{t('lost')}</option>
              <option value="stocktake">{t('stocktake')}</option>
            </select>
          </div>
          {adjForm.movement_type === 'stocktake' ? (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('qty')}</label>
              <input type="number" min={0} required value={adjForm.new_quantity} onChange={(e) => setAdjForm({ ...adjForm, new_quantity: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('qty')}</label>
              <input type="number" min={1} required value={adjForm.quantity} onChange={(e) => setAdjForm({ ...adjForm, quantity: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">{t('reason')} *</label>
            <input required value={adjForm.reason} onChange={(e) => setAdjForm({ ...adjForm, reason: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setAdjProd(null)} className="px-4 py-2 bg-slate-100 rounded-lg">{t('cancel')}</button>
            <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg font-medium">{t('confirm')}</button>
          </div>
        </form>
      </Modal>

      {/* Register Phone IMEI Modal */}
      <Modal open={showImeiModal} onClose={() => setShowImeiModal(false)} title={t('registerImei')}>
        <form onSubmit={saveDevice} className="space-y-3 text-sm">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">{t('products')} *</label>
            <select required value={dForm.product_id} onChange={(e) => setDForm({ ...dForm, product_id: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
              <option value="">—</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('imei')} *</label>
              <input required value={dForm.imei} onChange={(e) => setDForm({ ...dForm, imei: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('serialNumber')}</label>
              <input value={dForm.serial_number} onChange={(e) => setDForm({ ...dForm, serial_number: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('color')}</label>
              <input value={dForm.color} onChange={(e) => setDForm({ ...dForm, color: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('storage')}</label>
              <input value={dForm.storage} onChange={(e) => setDForm({ ...dForm, storage: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" placeholder="128GB" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('ram')}</label>
              <input value={dForm.ram} onChange={(e) => setDForm({ ...dForm, ram: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" placeholder="8GB" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('warrantyMonths')}</label>
              <input type="number" min={0} value={dForm.warranty_months} onChange={(e) => setDForm({ ...dForm, warranty_months: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowImeiModal(false)} className="px-4 py-2 bg-slate-100 rounded-lg">{t('cancel')}</button>
            <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg font-medium">{t('save')}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
