import { Router } from 'express';
import { type AuthedRequest, logActivity, requireAuth, requirePerm } from '../auth.ts';
import { getAllSettings, getDb, withTransaction } from '../db.ts';
import {
  addDays,
  addMonths,
  nextDocNo,
  recomputeCustomerDebt,
  recomputeSupplierDebt,
  recordCashMovement,
  round2,
  saveBase64Image,
} from '../helpers.ts';

export const operationsRouter = Router();

// ==================== CUSTOMERS ====================
operationsRouter.get('/customers', requireAuth, requirePerm('customers.view'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const where = q ? 'WHERE c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?' : '';
  const params = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
  const rows = db
    .prepare(
      `SELECT c.*,
        (SELECT COALESCE(SUM(s.total), 0) FROM sales s WHERE s.customer_id = c.id AND s.status != 'cancelled') AS total_sales,
        (SELECT COALESCE(SUM(s.remaining_balance), 0) FROM sales s WHERE s.customer_id = c.id AND s.status != 'cancelled') +
        (SELECT COALESCE(SUM(r.remaining_balance), 0) FROM repairs r WHERE r.customer_id = c.id AND r.status != 'cancelled') AS debt_balance,
        (SELECT COUNT(*) FROM repairs r WHERE r.customer_id = c.id) AS repair_count
       FROM customers c
       ${where}
       ORDER BY c.updated_at DESC, c.id DESC
       LIMIT 500`
    )
    .all(...params);
  res.json(rows);
});

operationsRouter.get('/customers/:id/profile', requireAuth, requirePerm('customers.view'), (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
  if (!customer) {
    res.status(404).json({ error: 'Customer not found.' });
    return;
  }
  res.json({
    customer,
    debtBalance: recomputeCustomerDebt(id),
    sales: db.prepare('SELECT * FROM sales WHERE customer_id = ? ORDER BY id DESC').all(id),
    repairs: db.prepare('SELECT * FROM repairs WHERE customer_id = ? ORDER BY id DESC').all(id),
    warranties: db.prepare('SELECT * FROM warranties WHERE customer_id = ? ORDER BY id DESC').all(id),
    returns: db.prepare('SELECT * FROM returns WHERE customer_id = ? ORDER BY id DESC').all(id),
    payments: db
      .prepare("SELECT * FROM payments WHERE party_type = 'customer' AND party_id = ? ORDER BY id DESC")
      .all(id),
  });
});

operationsRouter.post('/customers', requireAuth, requirePerm('customers.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Customer name is required.' });
    return;
  }
  const now = new Date().toISOString();
  const db = getDb();
  const info = db
    .prepare(
      'INSERT INTO customers (name, phone, address, email, notes, store_credit, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
    )
    .run(
      name,
      String(b.phone || '').trim(),
      String(b.address || '').trim(),
      String(b.email || '').trim(),
      String(b.notes || '').trim(),
      now,
      now
    );
  logActivity(req.user, 'customers.create', 'customer', Number(info.lastInsertRowid), name);
  res.status(201).json(db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(info.lastInsertRowid)));
});

operationsRouter.put('/customers/:id', requireAuth, requirePerm('customers.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Customer not found.' });
    return;
  }
  const b = req.body || {};
  db.prepare(
    'UPDATE customers SET name = ?, phone = ?, address = ?, email = ?, notes = ?, updated_at = ? WHERE id = ?'
  ).run(
    String(b.name ?? existing.name).trim(),
    String(b.phone ?? existing.phone).trim(),
    String(b.address ?? existing.address).trim(),
    String(b.email ?? existing.email).trim(),
    String(b.notes ?? existing.notes).trim(),
    new Date().toISOString(),
    id
  );
  res.json(db.prepare('SELECT * FROM customers WHERE id = ?').get(id));
});

operationsRouter.delete('/customers/:id', requireAuth, requirePerm('customers.manage'), (req, res) => {
  getDb().prepare('DELETE FROM customers WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ==================== SUPPLIERS ====================
operationsRouter.get('/suppliers', requireAuth, requirePerm('suppliers.view'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const where = q ? 'WHERE s.name LIKE ? OR s.company LIKE ? OR s.phone LIKE ?' : '';
  const params = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
  const rows = db
    .prepare(
      `SELECT s.*,
        (SELECT COALESCE(SUM(p.total), 0) FROM purchases p WHERE p.supplier_id = s.id AND p.status != 'cancelled') AS total_purchases,
        (SELECT COALESCE(SUM(p.remaining_balance), 0) FROM purchases p WHERE p.supplier_id = s.id AND p.status != 'cancelled') AS debt_balance
       FROM suppliers s
       ${where}
       ORDER BY s.updated_at DESC, s.id DESC
       LIMIT 500`
    )
    .all(...params);
  res.json(rows);
});

operationsRouter.get('/suppliers/:id/profile', requireAuth, requirePerm('suppliers.view'), (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
  if (!supplier) {
    res.status(404).json({ error: 'Supplier not found.' });
    return;
  }
  res.json({
    supplier,
    debtBalance: recomputeSupplierDebt(id),
    purchases: db.prepare('SELECT * FROM purchases WHERE supplier_id = ? ORDER BY id DESC').all(id),
    payments: db
      .prepare("SELECT * FROM payments WHERE party_type = 'supplier' AND party_id = ? ORDER BY id DESC")
      .all(id),
  });
});

operationsRouter.post('/suppliers', requireAuth, requirePerm('suppliers.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Supplier name is required.' });
    return;
  }
  const now = new Date().toISOString();
  const db = getDb();
  const info = db
    .prepare(
      'INSERT INTO suppliers (name, company, phone, address, email, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      name,
      String(b.company || '').trim(),
      String(b.phone || '').trim(),
      String(b.address || '').trim(),
      String(b.email || '').trim(),
      String(b.notes || '').trim(),
      now,
      now
    );
  logActivity(req.user, 'suppliers.create', 'supplier', Number(info.lastInsertRowid), name);
  res.status(201).json(db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(info.lastInsertRowid)));
});

operationsRouter.put('/suppliers/:id', requireAuth, requirePerm('suppliers.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Supplier not found.' });
    return;
  }
  const b = req.body || {};
  db.prepare(
    'UPDATE suppliers SET name = ?, company = ?, phone = ?, address = ?, email = ?, notes = ?, updated_at = ? WHERE id = ?'
  ).run(
    String(b.name ?? existing.name).trim(),
    String(b.company ?? existing.company).trim(),
    String(b.phone ?? existing.phone).trim(),
    String(b.address ?? existing.address).trim(),
    String(b.email ?? existing.email).trim(),
    String(b.notes ?? existing.notes).trim(),
    new Date().toISOString(),
    id
  );
  res.json(db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id));
});

operationsRouter.delete('/suppliers/:id', requireAuth, requirePerm('suppliers.manage'), (req, res) => {
  getDb().prepare('DELETE FROM suppliers WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ==================== POS & SALES ====================
operationsRouter.get('/sales', requireAuth, requirePerm('sales.view'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '').trim();
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (q) {
    where.push('(invoice_no LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  if (status) {
    where.push('payment_status = ?');
    params.push(status);
  }
  const rows = db
    .prepare(
      `SELECT * FROM sales ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`
    )
    .all(...params);
  res.json(rows);
});

operationsRouter.get('/sales/:id', requireAuth, requirePerm('sales.view'), (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
  if (!sale) {
    res.status(404).json({ error: 'Sale not found.' });
    return;
  }
  const items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(id);
  const payments = db
    .prepare("SELECT * FROM payments WHERE reference_type = 'sale' AND reference_id = ? ORDER BY id ASC")
    .all(id);
  res.json({ sale, items, payments });
});

operationsRouter.post('/sales', requireAuth, requirePerm('pos.use'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const items = Array.isArray(b.items) ? b.items : [];
  if (items.length === 0) {
    res.status(400).json({ error: 'At least one item is required for a sale.' });
    return;
  }

  const settings = getAllSettings();
  const allowNegative = Boolean(settings.allow_negative_stock);
  const configuredTaxRate = settings.tax_enabled ? Number(settings.tax_rate) || 0 : 0;
  const taxRate = b.tax_rate !== undefined ? Math.max(0, Number(b.tax_rate) || 0) : configuredTaxRate;
  const saleDiscount = Math.max(0, round2(b.sale_discount || 0));
  const rawPayments = Array.isArray(b.payments) ? b.payments : [];

  try {
    const result = withTransaction((tx) => {
      const now = new Date().toISOString();
      const invoiceNo = nextDocNo('sale', String(settings.invoice_prefix || 'INV'));

      let customerId: number | null = b.customer_id ? Number(b.customer_id) : null;
      let customerName = 'Walk-in Customer';
      let customerPhone = '';
      if (customerId) {
        const cust = tx.prepare('SELECT * FROM customers WHERE id = ?').get(customerId) as
          | { id: number; name: string; phone: string; store_credit: number }
          | undefined;
        if (!cust) throw new Error('Selected customer not found.');
        customerName = cust.name;
        customerPhone = cust.phone;
      }

      let subtotal = 0;
      let itemDiscountTotal = 0;
      const preparedItems: Array<{
        product_id: number;
        device_id: number | null;
        imei: string;
        sku: string;
        barcode: string;
        product_name: string;
        quantity: number;
        unit_price: number;
        cost_price: number;
        discount: number;
        line_total: number;
        warranty_months: number;
        prev_qty: number;
        new_qty: number;
      }> = [];

      for (const raw of items) {
        const qty = round2(Number(raw.quantity) || 0);
        if (qty <= 0) throw new Error('Item quantity must be greater than zero.');
        const product = tx
          .prepare('SELECT * FROM products WHERE id = ?')
          .get(Number(raw.product_id)) as
          | {
              id: number;
              sku: string;
              barcode: string;
              name: string;
              quantity: number;
              purchase_price: number;
              selling_price: number;
              warranty_months: number;
            }
          | undefined;
        if (!product) throw new Error('Product not found in inventory.');

        let deviceId: number | null = raw.device_id ? Number(raw.device_id) : null;
        let imei = String(raw.imei || '').trim();
        let unitCost = product.purchase_price;
        let warrantyMonths = Number(raw.warranty_months ?? product.warranty_months) || 0;

        if (deviceId) {
          const device = tx
            .prepare("SELECT * FROM phone_devices WHERE id = ? AND product_id = ?")
            .get(deviceId, product.id) as
            | { id: number; imei: string; status: string; purchase_price: number; warranty_months: number }
            | undefined;
          if (!device || device.status !== 'in_stock') {
            throw new Error(`Device IMEI is not available in stock.`);
          }
          if (qty !== 1) throw new Error('IMEI-tracked phone line must have quantity 1.');
          imei = device.imei;
          unitCost = device.purchase_price || product.purchase_price;
          warrantyMonths = device.warranty_months || warrantyMonths;
        }

        if (!allowNegative && product.quantity < qty) {
          throw new Error(`Insufficient stock for "${product.name}". Available: ${product.quantity}`);
        }

        const unitPrice = Math.max(0, round2(raw.unit_price ?? product.selling_price));
        const itemDiscount = Math.max(0, round2(raw.discount || 0));
        const lineGross = round2(unitPrice * qty);
        if (itemDiscount > lineGross) {
          throw new Error(`Discount exceeds line total for "${product.name}".`);
        }
        const lineTotal = round2(lineGross - itemDiscount);
        subtotal = round2(subtotal + lineGross);
        itemDiscountTotal = round2(itemDiscountTotal + itemDiscount);

        const newQty = round2(product.quantity - qty);
        preparedItems.push({
          product_id: product.id,
          device_id: deviceId,
          imei,
          sku: product.sku,
          barcode: product.barcode,
          product_name: product.name,
          quantity: qty,
          unit_price: unitPrice,
          cost_price: unitCost,
          discount: itemDiscount,
          line_total: lineTotal,
          warranty_months: warrantyMonths,
          prev_qty: product.quantity,
          new_qty: newQty,
        });
      }

      const taxableBase = Math.max(0, round2(subtotal - itemDiscountTotal - saleDiscount));
      const taxAmount = round2((taxableBase * taxRate) / 100);
      const total = round2(taxableBase + taxAmount);

      let paidAmount = 0;
      const validPayments = rawPayments
        .map((p: { amount?: number; method?: string; notes?: string }) => ({
          amount: Math.max(0, round2(p.amount || 0)),
          method: ['cash', 'card', 'transfer', 'store_credit', 'other'].includes(String(p.method))
            ? String(p.method)
            : 'cash',
          notes: String(p.notes || '').trim(),
        }))
        .filter((p: { amount: number }) => p.amount > 0);

      for (const p of validPayments) {
        paidAmount = round2(paidAmount + p.amount);
      }
      if (paidAmount > total && !b.allow_overpay) {
        // cap recorded payment to invoice total (change is given back on frontend)
        const excess = round2(paidAmount - total);
        if (validPayments.length > 0) {
          const last = validPayments[validPayments.length - 1];
          last.amount = Math.max(0, round2(last.amount - excess));
        }
        paidAmount = total;
      }

      const remainingBalance = Math.max(0, round2(total - paidAmount));
      if (remainingBalance > 0 && !customerId) {
        throw new Error('Select a customer for partial or credit sales.');
      }

      const paymentStatus =
        remainingBalance === 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'credit';

      const saleInfo = tx
        .prepare(
          `INSERT INTO sales
           (invoice_no, customer_id, customer_name, customer_phone, subtotal, item_discount_total, sale_discount,
            tax_rate, tax_amount, total, paid_amount, remaining_balance, payment_status, status, notes, user_id, cashier_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?)`
        )
        .run(
          invoiceNo,
          customerId,
          customerName,
          customerPhone,
          subtotal,
          itemDiscountTotal,
          saleDiscount,
          taxRate,
          taxAmount,
          total,
          paidAmount,
          remainingBalance,
          paymentStatus,
          String(b.notes || '').trim(),
          req.user?.id ?? null,
          req.user?.full_name || req.user?.username || '',
          now
        );
      const saleId = Number(saleInfo.lastInsertRowid);

      // Insert sale items, deduct stock EXACTLY ONCE, mark phone IMEIs sold, create warranties
      for (const item of preparedItems) {
        tx.prepare(
          `INSERT INTO sale_items
           (sale_id, product_id, device_id, imei, sku, barcode, product_name, quantity, unit_price, cost_price, discount, tax_amount, total, warranty_months, returned_qty)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0)`
        ).run(
          saleId,
          item.product_id,
          item.device_id,
          item.imei,
          item.sku,
          item.barcode,
          item.product_name,
          item.quantity,
          item.unit_price,
          item.cost_price,
          item.discount,
          item.line_total,
          item.warranty_months
        );

        // Read fresh quantity inside transaction to avoid double-deduction across duplicate product lines
        const currentP = tx
          .prepare('SELECT quantity FROM products WHERE id = ?')
          .get(item.product_id) as { quantity: number };
        const freshNewQty = round2(currentP.quantity - item.quantity);
        if (!allowNegative && freshNewQty < 0) {
          throw new Error(`Insufficient stock for "${item.product_name}".`);
        }

        tx.prepare('UPDATE products SET quantity = ?, updated_at = ? WHERE id = ?').run(
          freshNewQty,
          now,
          item.product_id
        );
        tx.prepare(
          `INSERT INTO inventory_movements
           (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
           VALUES ('product', ?, ?, 'sale', ?, ?, ?, ?, 'sale', ?, ?, ?, ?)`
        ).run(
          item.product_id,
          item.product_name,
          -item.quantity,
          currentP.quantity,
          freshNewQty,
          `POS Sale ${invoiceNo}`,
          saleId,
          req.user?.id ?? null,
          req.user?.full_name || '',
          now
        );

        if (item.device_id) {
          tx.prepare(
            "UPDATE phone_devices SET status = 'sold', sale_id = ?, customer_id = ?, sale_date = ? WHERE id = ?"
          ).run(saleId, customerId, now.slice(0, 10), item.device_id);
        }

        if (item.warranty_months > 0) {
          const endDate = addMonths(now, item.warranty_months);
          const durationDays = Math.round(
            (new Date(endDate).getTime() - new Date(now).getTime()) / (1000 * 60 * 60 * 24)
          );
          tx.prepare(
            `INSERT INTO warranties
             (warranty_no, type, source_type, source_id, source_no, customer_id, customer_name, customer_phone,
              item_name, imei, start_date, end_date, duration_days, status, notes, created_at)
             VALUES (?, 'product', 'sale', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?)`
          ).run(
            nextDocNo('warranty', 'WRN'),
            saleId,
            invoiceNo,
            customerId,
            customerName,
            customerPhone,
            item.product_name,
            item.imei,
            now.slice(0, 10),
            endDate.slice(0, 10),
            durationDays,
            now
          );
        }
      }

      // Record payments & cash drawer entries
      const splitGroup = validPayments.length > 1 ? `SPL-${invoiceNo}` : '';
      for (const p of validPayments) {
        if (p.amount <= 0) continue;
        if (p.method === 'store_credit') {
          if (!customerId) throw new Error('Customer required for store credit payment.');
          const c = tx.prepare('SELECT store_credit FROM customers WHERE id = ?').get(customerId) as {
            store_credit: number;
          };
          if (c.store_credit < p.amount) {
            throw new Error(`Insufficient store credit. Available: ${c.store_credit}`);
          }
          tx.prepare('UPDATE customers SET store_credit = ROUND(store_credit - ?, 2) WHERE id = ?').run(
            p.amount,
            customerId
          );
        }
        const payNo = nextDocNo('payment', 'PAY');
        tx.prepare(
          `INSERT INTO payments
           (payment_no, party_type, party_id, party_name, reference_type, reference_id, reference_no,
            amount, method, split_group, notes, user_id, user_name, created_at)
           VALUES (?, 'customer', ?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          payNo,
          customerId,
          customerName,
          saleId,
          invoiceNo,
          p.amount,
          p.method,
          splitGroup,
          p.notes,
          req.user?.id ?? null,
          req.user?.full_name || '',
          now
        );

        if (p.method === 'cash') {
          recordCashMovement({
            type: 'sale',
            amount: p.amount,
            direction: 'in',
            description: `Cash Sale ${invoiceNo} (${customerName})`,
            referenceType: 'sale',
            referenceId: saleId,
            userId: req.user?.id,
            userName: req.user?.full_name || '',
          });
        }
      }

      return {
        sale: tx.prepare('SELECT * FROM sales WHERE id = ?').get(saleId),
        items: tx.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId),
        payments: tx
          .prepare("SELECT * FROM payments WHERE reference_type = 'sale' AND reference_id = ?")
          .all(saleId),
      };
    });

    logActivity(req.user, 'sales.create', 'sale', (result.sale as { invoice_no: string }).invoice_no);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout failed' });
  }
});

operationsRouter.post('/sales/:id/cancel', requireAuth, requirePerm('sales.cancel'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason || 'Cancelled by authorized user').trim();
  try {
    withTransaction((tx) => {
      const sale = tx.prepare('SELECT * FROM sales WHERE id = ?').get(id) as
        | { id: number; invoice_no: string; status: string; paid_amount: number; customer_name: string }
        | undefined;
      if (!sale) throw new Error('Sale not found.');
      if (sale.status === 'cancelled') throw new Error('Sale is already cancelled.');

      const now = new Date().toISOString();
      const items = tx.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(id) as Array<{
        product_id: number;
        device_id: number | null;
        product_name: string;
        quantity: number;
        returned_qty: number;
      }>;

      for (const item of items) {
        const remainingToRestore = round2(item.quantity - item.returned_qty);
        if (remainingToRestore > 0) {
          const p = tx.prepare('SELECT quantity FROM products WHERE id = ?').get(item.product_id) as {
            quantity: number;
          };
          const newQty = round2(p.quantity + remainingToRestore);
          tx.prepare('UPDATE products SET quantity = ?, updated_at = ? WHERE id = ?').run(
            newQty,
            now,
            item.product_id
          );
          tx.prepare(
            `INSERT INTO inventory_movements
             (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
             VALUES ('product', ?, ?, 'sale_cancel', ?, ?, ?, ?, 'sale', ?, ?, ?, ?)`
          ).run(
            item.product_id,
            item.product_name,
            remainingToRestore,
            p.quantity,
            newQty,
            `Cancelled ${sale.invoice_no}: ${reason}`,
            id,
            req.user?.id ?? null,
            req.user?.full_name || '',
            now
          );
        }
        if (item.device_id) {
          tx.prepare(
            "UPDATE phone_devices SET status = 'in_stock', sale_id = NULL, customer_id = NULL, sale_date = '' WHERE id = ?"
          ).run(item.device_id);
        }
      }

      // Refund cash paid if any
      const cashPaid = tx
        .prepare(
          "SELECT COALESCE(SUM(amount), 0) AS amt FROM payments WHERE reference_type = 'sale' AND reference_id = ? AND method = 'cash'"
        )
        .get(id) as { amt: number };
      if (cashPaid.amt > 0) {
        recordCashMovement({
          type: 'refund',
          amount: cashPaid.amt,
          direction: 'out',
          description: `Sale Cancellation Refund ${sale.invoice_no}`,
          referenceType: 'sale',
          referenceId: id,
          userId: req.user?.id,
          userName: req.user?.full_name || '',
        });
      }

      tx.prepare(
        "UPDATE sales SET status = 'cancelled', payment_status = 'cancelled', remaining_balance = 0, notes = notes || ? WHERE id = ?"
      ).run(`\n[CANCELLED] ${reason}`, id);
      tx.prepare("UPDATE warranties SET status = 'void' WHERE source_type = 'sale' AND source_id = ?").run(id);
    });
    logActivity(req.user, 'sales.cancel', 'sale', id, reason);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Cancellation failed' });
  }
});

// ==================== PURCHASES ====================
operationsRouter.get('/purchases', requireAuth, requirePerm('purchases.view'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const where = q ? 'WHERE invoice_no LIKE ? OR supplier_name LIKE ?' : '';
  const params = q ? [`%${q}%`, `%${q}%`] : [];
  const rows = db
    .prepare(`SELECT * FROM purchases ${where} ORDER BY id DESC LIMIT 300`)
    .all(...params);
  res.json(rows);
});

operationsRouter.get('/purchases/:id', requireAuth, requirePerm('purchases.view'), (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const purchase = db.prepare('SELECT * FROM purchases WHERE id = ?').get(id);
  if (!purchase) {
    res.status(404).json({ error: 'Purchase not found.' });
    return;
  }
  res.json({
    purchase,
    items: db.prepare('SELECT * FROM purchase_items WHERE purchase_id = ?').all(id),
    payments: db
      .prepare("SELECT * FROM payments WHERE reference_type = 'purchase' AND reference_id = ?")
      .all(id),
  });
});

operationsRouter.post('/purchases', requireAuth, requirePerm('purchases.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const items = Array.isArray(b.items) ? b.items : [];
  if (items.length === 0) {
    res.status(400).json({ error: 'At least one purchase item is required.' });
    return;
  }

  try {
    const result = withTransaction((tx) => {
      const settings = getAllSettings();
      const now = new Date().toISOString();
      const invoiceNo =
        String(b.invoice_no || '').trim() ||
        nextDocNo('purchase', String(settings.purchase_prefix || 'PUR'));

      const supplierId = b.supplier_id ? Number(b.supplier_id) : null;
      let supplierName = String(b.supplier_name || '').trim();
      if (supplierId) {
        const s = tx.prepare('SELECT name FROM suppliers WHERE id = ?').get(supplierId) as
          | { name: string }
          | undefined;
        if (s) supplierName = s.name;
      }

      let subtotal = 0;
      const prepared: Array<{
        item_type: 'product' | 'spare_part';
        item_id: number;
        sku: string;
        barcode: string;
        item_name: string;
        quantity: number;
        unit_cost: number;
        total: number;
        imei_list: string[];
      }> = [];

      for (const raw of items) {
        const itemType = raw.item_type === 'spare_part' ? 'spare_part' : 'product';
        const qty = round2(Number(raw.quantity) || 0);
        const unitCost = Math.max(0, round2(Number(raw.unit_cost) || 0));
        if (qty <= 0) throw new Error('Quantity must be positive.');
        const table = itemType === 'spare_part' ? 'spare_parts' : 'products';
        const record = tx
          .prepare(`SELECT id, sku, barcode, name FROM ${table} WHERE id = ?`)
          .get(Number(raw.item_id)) as
          | { id: number; sku: string; barcode: string; name: string }
          | undefined;
        if (!record) throw new Error(`Referenced ${itemType} not found.`);
        const lineTotal = round2(qty * unitCost);
        subtotal = round2(subtotal + lineTotal);
        const imeis = Array.isArray(raw.imei_list)
          ? raw.imei_list.map((s: string) => String(s).trim()).filter(Boolean)
          : [];
        prepared.push({
          item_type: itemType,
          item_id: record.id,
          sku: record.sku,
          barcode: record.barcode,
          item_name: record.name,
          quantity: qty,
          unit_cost: unitCost,
          total: lineTotal,
          imei_list: imeis,
        });
      }

      const discount = Math.max(0, round2(b.discount || 0));
      const taxRate = Math.max(0, Number(b.tax_rate) || 0);
      const taxable = Math.max(0, round2(subtotal - discount));
      const taxAmount = round2((taxable * taxRate) / 100);
      const total = round2(taxable + taxAmount);
      const paidAmount = Math.min(total, Math.max(0, round2(b.paid_amount ?? total)));
      const remaining = Math.max(0, round2(total - paidAmount));
      const paymentStatus = remaining === 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'credit';
      const paymentMethod = ['cash', 'card', 'transfer', 'other'].includes(b.payment_method)
        ? b.payment_method
        : 'cash';

      const info = tx
        .prepare(
          `INSERT INTO purchases
           (invoice_no, supplier_id, supplier_name, subtotal, discount, tax_rate, tax_amount, total,
            paid_amount, remaining_balance, payment_status, status, payment_method, notes, user_id, user_name, purchase_date, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          invoiceNo,
          supplierId,
          supplierName || 'Direct Purchase',
          subtotal,
          discount,
          taxRate,
          taxAmount,
          total,
          paidAmount,
          remaining,
          paymentStatus,
          paymentMethod,
          String(b.notes || '').trim(),
          req.user?.id ?? null,
          req.user?.full_name || '',
          String(b.purchase_date || now.slice(0, 10)),
          now
        );
      const purchaseId = Number(info.lastInsertRowid);

      for (const item of prepared) {
        tx.prepare(
          `INSERT INTO purchase_items
           (purchase_id, item_type, item_id, sku, barcode, item_name, quantity, unit_cost, total, imei_list_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          purchaseId,
          item.item_type,
          item.item_id,
          item.sku,
          item.barcode,
          item.item_name,
          item.quantity,
          item.unit_cost,
          item.total,
          JSON.stringify(item.imei_list)
        );

        if (item.item_type === 'product') {
          const p = tx.prepare('SELECT quantity, warranty_months, selling_price FROM products WHERE id = ?').get(
            item.item_id
          ) as { quantity: number; warranty_months: number; selling_price: number };
          const newQty = round2(p.quantity + item.quantity);
          tx.prepare(
            'UPDATE products SET quantity = ?, purchase_price = ?, updated_at = ? WHERE id = ?'
          ).run(newQty, item.unit_cost, now, item.item_id);
          tx.prepare(
            `INSERT INTO inventory_movements
             (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
             VALUES ('product', ?, ?, 'purchase', ?, ?, ?, ?, 'purchase', ?, ?, ?, ?)`
          ).run(
            item.item_id,
            item.item_name,
            item.quantity,
            p.quantity,
            newQty,
            `Purchase ${invoiceNo}`,
            purchaseId,
            req.user?.id ?? null,
            req.user?.full_name || '',
            now
          );

          for (const imei of item.imei_list) {
            const dup = tx.prepare('SELECT 1 FROM phone_devices WHERE imei = ? COLLATE NOCASE').get(imei);
            if (dup) throw new Error(`Duplicate IMEI in purchase: ${imei}`);
            tx.prepare(
              `INSERT INTO phone_devices
               (product_id, imei, purchase_price, selling_price, supplier_id, purchase_id, warranty_months, purchase_date, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?)`
            ).run(
              item.item_id,
              imei,
              item.unit_cost,
              p.selling_price,
              supplierId,
              purchaseId,
              p.warranty_months,
              String(b.purchase_date || now.slice(0, 10)),
              now
            );
          }
        } else {
          const sp = tx
            .prepare('SELECT available_qty FROM spare_parts WHERE id = ?')
            .get(item.item_id) as { available_qty: number };
          const newQty = round2(sp.available_qty + item.quantity);
          tx.prepare(
            'UPDATE spare_parts SET available_qty = ?, purchase_price = ?, updated_at = ? WHERE id = ?'
          ).run(newQty, item.unit_cost, now, item.item_id);
          tx.prepare(
            `INSERT INTO inventory_movements
             (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
             VALUES ('spare_part', ?, ?, 'purchase', ?, ?, ?, ?, 'purchase', ?, ?, ?, ?)`
          ).run(
            item.item_id,
            item.item_name,
            item.quantity,
            sp.available_qty,
            newQty,
            `Purchase ${invoiceNo}`,
            purchaseId,
            req.user?.id ?? null,
            req.user?.full_name || '',
            now
          );
        }
      }

      if (paidAmount > 0) {
        tx.prepare(
          `INSERT INTO payments
           (payment_no, party_type, party_id, party_name, reference_type, reference_id, reference_no,
            amount, method, notes, user_id, user_name, created_at)
           VALUES (?, 'supplier', ?, ?, 'purchase', ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          nextDocNo('payment', 'PAY'),
          supplierId,
          supplierName || 'Direct Supplier',
          purchaseId,
          invoiceNo,
          paidAmount,
          paymentMethod,
          `Initial payment for ${invoiceNo}`,
          req.user?.id ?? null,
          req.user?.full_name || '',
          now
        );
        if (paymentMethod === 'cash') {
          recordCashMovement({
            type: 'purchase',
            amount: paidAmount,
            direction: 'out',
            description: `Purchase ${invoiceNo} (${supplierName})`,
            referenceType: 'purchase',
            referenceId: purchaseId,
            userId: req.user?.id,
            userName: req.user?.full_name || '',
          });
        }
      }

      return tx.prepare('SELECT * FROM purchases WHERE id = ?').get(purchaseId);
    });

    logActivity(req.user, 'purchases.create', 'purchase', (result as { invoice_no: string }).invoice_no);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Purchase creation failed' });
  }
});

// ==================== REPAIRS & SPARE PART STATE MACHINE ====================
function recomputeRepairTotals(tx: ReturnType<typeof getDb>, repairId: number): void {
  const parts = tx
    .prepare(
      "SELECT COALESCE(SUM(quantity * unit_cost), 0) AS cost, COALESCE(SUM(quantity * unit_price), 0) AS charge FROM repair_parts WHERE repair_id = ? AND state IN ('reserved','consumed')"
    )
    .get(repairId) as { cost: number; charge: number };
  const repair = tx
    .prepare('SELECT labor_cost, paid_amount FROM repairs WHERE id = ?')
    .get(repairId) as { labor_cost: number; paid_amount: number };
  const total = round2((repair.labor_cost || 0) + (parts.charge || 0));
  const remaining = Math.max(0, round2(total - (repair.paid_amount || 0)));
  const payStatus = remaining === 0 && total >= 0 ? (repair.paid_amount > 0 || total === 0 ? 'paid' : 'unpaid') : repair.paid_amount > 0 ? 'partial' : 'unpaid';
  tx.prepare(
    'UPDATE repairs SET parts_cost = ?, parts_charge = ?, total_price = ?, remaining_balance = ?, payment_status = ?, updated_at = ? WHERE id = ?'
  ).run(round2(parts.cost), round2(parts.charge), total, remaining, payStatus, new Date().toISOString(), repairId);
}

operationsRouter.get('/repairs', requireAuth, requirePerm('repairs.view'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '').trim();
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (q) {
    where.push(
      '(ticket_no LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ? OR imei LIKE ? OR brand LIKE ? OR model LIKE ?)'
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  const rows = db
    .prepare(
      `SELECT * FROM repairs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`
    )
    .all(...params);
  res.json(rows);
});

operationsRouter.get('/repairs/:id', requireAuth, requirePerm('repairs.view'), (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const repair = db.prepare('SELECT * FROM repairs WHERE id = ?').get(id);
  if (!repair) {
    res.status(404).json({ error: 'Repair ticket not found.' });
    return;
  }
  res.json({
    repair,
    parts: db.prepare('SELECT * FROM repair_parts WHERE repair_id = ? ORDER BY id ASC').all(id),
    payments: db
      .prepare("SELECT * FROM payments WHERE reference_type = 'repair' AND reference_id = ? ORDER BY id ASC")
      .all(id),
  });
});

operationsRouter.post('/repairs', requireAuth, requirePerm('repairs.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const customerName = String(b.customer_name || '').trim();
  if (!customerName) {
    res.status(400).json({ error: 'Customer name is required.' });
    return;
  }
  const db = getDb();
  const settings = getAllSettings();
  const now = new Date().toISOString();
  const ticketNo = nextDocNo('repair', String(settings.repair_prefix || 'REP'));

  let photos: string[] = [];
  if (Array.isArray(b.photos)) {
    try {
      photos = b.photos
        .filter((x: unknown) => typeof x === 'string' && x)
        .slice(0, 5)
        .map((x: string) => saveBase64Image(x, 'rep'));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid photo' });
      return;
    }
  }

  let techName = '';
  if (b.technician_id) {
    const t = db.prepare('SELECT full_name FROM users WHERE id = ?').get(Number(b.technician_id)) as
      | { full_name: string }
      | undefined;
    techName = t?.full_name || '';
  }

  const laborCost = Math.max(0, round2(b.labor_cost || 0));
  const warrantyDays = Math.max(0, Number(b.warranty_days ?? settings.default_repair_warranty_days) || 0);

  const info = db
    .prepare(
      `INSERT INTO repairs
       (ticket_no, customer_id, customer_name, customer_phone, customer_address, brand, model, imei, color,
        device_condition, accessories_received, visible_damage, reported_problem, diagnosis, repair_description,
        internal_notes, customer_notes, photos_json, technician_id, technician_name, labor_cost, parts_cost,
        parts_charge, total_price, paid_amount, remaining_balance, payment_status, status, estimated_date,
        warranty_days, user_id, user_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?, 'unpaid', 'received', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      ticketNo,
      b.customer_id ? Number(b.customer_id) : null,
      customerName,
      String(b.customer_phone || '').trim(),
      String(b.customer_address || '').trim(),
      String(b.brand || '').trim(),
      String(b.model || '').trim(),
      String(b.imei || '').trim(),
      String(b.color || '').trim(),
      String(b.device_condition || '').trim(),
      String(b.accessories_received || '').trim(),
      String(b.visible_damage || '').trim(),
      String(b.reported_problem || '').trim(),
      String(b.diagnosis || '').trim(),
      String(b.repair_description || '').trim(),
      String(b.internal_notes || '').trim(),
      String(b.customer_notes || '').trim(),
      JSON.stringify(photos),
      b.technician_id ? Number(b.technician_id) : null,
      techName,
      laborCost,
      laborCost,
      laborCost,
      String(b.estimated_date || '').trim(),
      warrantyDays,
      req.user?.id ?? null,
      req.user?.full_name || '',
      now,
      now
    );

  const repairId = Number(info.lastInsertRowid);
  logActivity(req.user, 'repairs.create', 'repair', ticketNo, `${b.brand || ''} ${b.model || ''}`);
  res.status(201).json(db.prepare('SELECT * FROM repairs WHERE id = ?').get(repairId));
});

operationsRouter.put('/repairs/:id', requireAuth, requirePerm('repairs.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};

  try {
    const updated = withTransaction((tx) => {
      const existing = tx.prepare('SELECT * FROM repairs WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) throw new Error('Repair ticket not found.');

      const validStatuses = [
        'received',
        'waiting_diagnosis',
        'diagnosed',
        'waiting_approval',
        'waiting_parts',
        'in_progress',
        'ready',
        'delivered',
        'cancelled',
      ];
      const newStatus = validStatuses.includes(b.status) ? String(b.status) : String(existing.status);
      const now = new Date().toISOString();

      let techName = String(existing.technician_name || '');
      const techId = b.technician_id !== undefined ? (b.technician_id ? Number(b.technician_id) : null) : (existing.technician_id as number | null);
      if (techId) {
        const t = tx.prepare('SELECT full_name FROM users WHERE id = ?').get(techId) as { full_name: string } | undefined;
        techName = t?.full_name || '';
      } else {
        techName = '';
      }

      // If cancelling, AUTOMATICALLY release all RESERVED spare parts back to available_qty!
      if (newStatus === 'cancelled' && existing.status !== 'cancelled') {
        const reservedParts = tx
          .prepare("SELECT * FROM repair_parts WHERE repair_id = ? AND state = 'reserved'")
          .all(id) as Array<{ id: number; spare_part_id: number; part_name: string; quantity: number }>;
        for (const rp of reservedParts) {
          const sp = tx
            .prepare('SELECT available_qty, reserved_qty FROM spare_parts WHERE id = ?')
            .get(rp.spare_part_id) as { available_qty: number; reserved_qty: number };
          const newAvail = round2(sp.available_qty + rp.quantity);
          const newRes = Math.max(0, round2(sp.reserved_qty - rp.quantity));
          tx.prepare(
            'UPDATE spare_parts SET available_qty = ?, reserved_qty = ?, updated_at = ? WHERE id = ?'
          ).run(newAvail, newRes, now, rp.spare_part_id);
          tx.prepare(
            "UPDATE repair_parts SET state = 'released', released_at = ? WHERE id = ?"
          ).run(now, rp.id);
          tx.prepare(
            `INSERT INTO inventory_movements
             (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
             VALUES ('spare_part', ?, ?, 'repair_release', ?, ?, ?, ?, 'repair', ?, ?, ?, ?)`
          ).run(
            rp.spare_part_id,
            rp.part_name,
            rp.quantity,
            sp.available_qty,
            newAvail,
            `Repair ${existing.ticket_no} cancelled — released reserved part`,
            id,
            req.user?.id ?? null,
            req.user?.full_name || '',
            now
          );
        }
      }

      const completedDate =
        ['ready', 'delivered'].includes(newStatus) && !existing.completed_date
          ? now.slice(0, 10)
          : String(existing.completed_date || '');
      const deliveredDate =
        newStatus === 'delivered' && !existing.delivered_date
          ? now.slice(0, 10)
          : String(existing.delivered_date || '');

      const warrantyDays = Math.max(0, Number(b.warranty_days ?? existing.warranty_days) || 0);

      tx.prepare(
        `UPDATE repairs SET
          customer_name = ?, customer_phone = ?, customer_address = ?, brand = ?, model = ?, imei = ?,
          color = ?, device_condition = ?, accessories_received = ?, visible_damage = ?, reported_problem = ?,
          diagnosis = ?, repair_description = ?, internal_notes = ?, customer_notes = ?,
          technician_id = ?, technician_name = ?, labor_cost = ?, status = ?, estimated_date = ?,
          completed_date = ?, delivered_date = ?, warranty_days = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        String(b.customer_name ?? existing.customer_name).trim(),
        String(b.customer_phone ?? existing.customer_phone).trim(),
        String(b.customer_address ?? existing.customer_address).trim(),
        String(b.brand ?? existing.brand).trim(),
        String(b.model ?? existing.model).trim(),
        String(b.imei ?? existing.imei).trim(),
        String(b.color ?? existing.color).trim(),
        String(b.device_condition ?? existing.device_condition).trim(),
        String(b.accessories_received ?? existing.accessories_received).trim(),
        String(b.visible_damage ?? existing.visible_damage).trim(),
        String(b.reported_problem ?? existing.reported_problem).trim(),
        String(b.diagnosis ?? existing.diagnosis).trim(),
        String(b.repair_description ?? existing.repair_description).trim(),
        String(b.internal_notes ?? existing.internal_notes).trim(),
        String(b.customer_notes ?? existing.customer_notes).trim(),
        techId,
        techName,
        Math.max(0, round2(b.labor_cost ?? existing.labor_cost)),
        newStatus,
        String(b.estimated_date ?? existing.estimated_date).trim(),
        completedDate,
        deliveredDate,
        warrantyDays,
        now,
        id
      );

      recomputeRepairTotals(tx, id);

      // Auto-create repair warranty upon delivery if not already created
      if (newStatus === 'delivered' && warrantyDays > 0) {
        const existsW = tx
          .prepare("SELECT 1 FROM warranties WHERE source_type = 'repair' AND source_id = ?")
          .get(id);
        if (!existsW) {
          const end = addDays(now, warrantyDays);
          tx.prepare(
            `INSERT INTO warranties
             (warranty_no, type, source_type, source_id, source_no, customer_id, customer_name, customer_phone,
              item_name, imei, start_date, end_date, duration_days, status, notes, created_at)
             VALUES (?, 'repair', 'repair', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
          ).run(
            nextDocNo('warranty', 'WRN'),
            id,
            String(existing.ticket_no),
            existing.customer_id as number | null,
            String(b.customer_name ?? existing.customer_name),
            String(b.customer_phone ?? existing.customer_phone),
            `${String(b.brand ?? existing.brand)} ${String(b.model ?? existing.model)} — ${String(b.repair_description ?? existing.reported_problem)}`.trim(),
            String(b.imei ?? existing.imei),
            now.slice(0, 10),
            end.slice(0, 10),
            warrantyDays,
            `Repair warranty for ticket ${existing.ticket_no}`,
            now
          );
        }
      }

      return tx.prepare('SELECT * FROM repairs WHERE id = ?').get(id);
    });

    logActivity(req.user, 'repairs.update', 'repair', id, `Status: ${(updated as { status: string }).status}`);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed' });
  }
});

// Reserve a spare part for a repair (moves available_qty -> reserved_qty)
operationsRouter.post(
  '/repairs/:id/parts',
  requireAuth,
  requirePerm('repairs.manage'),
  (req: AuthedRequest, res) => {
    const repairId = Number(req.params.id);
    const sparePartId = Number(req.body?.spare_part_id);
    const qty = round2(Number(req.body?.quantity) || 1);
    if (!sparePartId || qty <= 0) {
      res.status(400).json({ error: 'Valid spare part and positive quantity are required.' });
      return;
    }

    try {
      const result = withTransaction((tx) => {
        const repair = tx.prepare('SELECT id, ticket_no, status FROM repairs WHERE id = ?').get(repairId) as
          | { id: number; ticket_no: string; status: string }
          | undefined;
        if (!repair) throw new Error('Repair ticket not found.');
        if (repair.status === 'cancelled') throw new Error('Cannot add parts to a cancelled repair.');

        const sp = tx.prepare('SELECT * FROM spare_parts WHERE id = ?').get(sparePartId) as
          | {
              id: number;
              name: string;
              sku: string;
              barcode: string;
              quality: string;
              available_qty: number;
              reserved_qty: number;
              purchase_price: number;
              selling_price: number;
            }
          | undefined;
        if (!sp) throw new Error('Spare part not found.');
        if (sp.available_qty < qty) {
          throw new Error(`Insufficient available stock for "${sp.name}". Available: ${sp.available_qty}`);
        }

        const now = new Date().toISOString();
        const unitPrice = round2(req.body?.unit_price ?? sp.selling_price);
        const newAvail = round2(sp.available_qty - qty);
        const newRes = round2(sp.reserved_qty + qty);

        tx.prepare(
          'UPDATE spare_parts SET available_qty = ?, reserved_qty = ?, updated_at = ? WHERE id = ?'
        ).run(newAvail, newRes, now, sp.id);

        const info = tx
          .prepare(
            `INSERT INTO repair_parts
             (repair_id, spare_part_id, part_name, sku, barcode, quality, quantity, unit_cost, unit_price, state, reserved_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?)`
          )
          .run(repairId, sp.id, sp.name, sp.sku, sp.barcode, sp.quality, qty, sp.purchase_price, unitPrice, now);

        tx.prepare(
          `INSERT INTO inventory_movements
           (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
           VALUES ('spare_part', ?, ?, 'repair_reserve', ?, ?, ?, ?, 'repair', ?, ?, ?, ?)`
        ).run(
          sp.id,
          sp.name,
          -qty,
          sp.available_qty,
          newAvail,
          `Reserved for repair ${repair.ticket_no}`,
          repairId,
          req.user?.id ?? null,
          req.user?.full_name || '',
          now
        );

        recomputeRepairTotals(tx, repairId);
        return tx.prepare('SELECT * FROM repair_parts WHERE id = ?').get(Number(info.lastInsertRowid));
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Reserve failed' });
    }
  }
);

// Consume a RESERVED spare part (strictly idempotent: only transitions reserved -> consumed ONCE!)
operationsRouter.post(
  '/repairs/:id/parts/:partLineId/consume',
  requireAuth,
  requirePerm('repairs.consume_parts'),
  (req: AuthedRequest, res) => {
    const repairId = Number(req.params.id);
    const lineId = Number(req.params.partLineId);

    try {
      withTransaction((tx) => {
        const line = tx
          .prepare('SELECT * FROM repair_parts WHERE id = ? AND repair_id = ?')
          .get(lineId, repairId) as
          | { id: number; spare_part_id: number; part_name: string; quantity: number; state: string }
          | undefined;
        if (!line) throw new Error('Repair part line not found.');
        if (line.state === 'consumed') throw new Error('This part has already been consumed (prevented double deduction).');
        if (line.state !== 'reserved') throw new Error('Only reserved parts can be consumed.');

        const repair = tx.prepare('SELECT ticket_no FROM repairs WHERE id = ?').get(repairId) as {
          ticket_no: string;
        };
        const sp = tx
          .prepare('SELECT reserved_qty, available_qty FROM spare_parts WHERE id = ?')
          .get(line.spare_part_id) as { reserved_qty: number; available_qty: number };

        const now = new Date().toISOString();
        const newRes = Math.max(0, round2(sp.reserved_qty - line.quantity));
        // NOTE: available_qty was already reduced when reserved! So here we ONLY clear reserved_qty — NEVER deduct available_qty twice!
        tx.prepare('UPDATE spare_parts SET reserved_qty = ?, updated_at = ? WHERE id = ?').run(
          newRes,
          now,
          line.spare_part_id
        );
        tx.prepare(
          "UPDATE repair_parts SET state = 'consumed', consumed_at = ? WHERE id = ? AND state = 'reserved'"
        ).run(now, lineId);
        tx.prepare(
          `INSERT INTO inventory_movements
           (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
           VALUES ('spare_part', ?, ?, 'repair_consume', 0, ?, ?, ?, 'repair', ?, ?, ?, ?)`
        ).run(
          line.spare_part_id,
          line.part_name,
          sp.available_qty,
          sp.available_qty,
          `Consumed in repair ${repair.ticket_no} (reserved → consumed, no double deduction)`,
          repairId,
          req.user?.id ?? null,
          req.user?.full_name || '',
          now
        );
        recomputeRepairTotals(tx, repairId);
      });
      logActivity(req.user, 'repairs.consume_part', 'repair', repairId, `Line ${lineId}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Consume failed' });
    }
  }
);

// Release a RESERVED spare part back to available_qty
operationsRouter.post(
  '/repairs/:id/parts/:partLineId/release',
  requireAuth,
  requirePerm('repairs.manage'),
  (req: AuthedRequest, res) => {
    const repairId = Number(req.params.id);
    const lineId = Number(req.params.partLineId);

    try {
      withTransaction((tx) => {
        const line = tx
          .prepare('SELECT * FROM repair_parts WHERE id = ? AND repair_id = ?')
          .get(lineId, repairId) as
          | { id: number; spare_part_id: number; part_name: string; quantity: number; state: string }
          | undefined;
        if (!line) throw new Error('Repair part line not found.');
        if (line.state !== 'reserved') throw new Error('Only reserved parts can be released.');

        const repair = tx.prepare('SELECT ticket_no FROM repairs WHERE id = ?').get(repairId) as {
          ticket_no: string;
        };
        const sp = tx
          .prepare('SELECT available_qty, reserved_qty FROM spare_parts WHERE id = ?')
          .get(line.spare_part_id) as { available_qty: number; reserved_qty: number };

        const now = new Date().toISOString();
        const newAvail = round2(sp.available_qty + line.quantity);
        const newRes = Math.max(0, round2(sp.reserved_qty - line.quantity));
        tx.prepare(
          'UPDATE spare_parts SET available_qty = ?, reserved_qty = ?, updated_at = ? WHERE id = ?'
        ).run(newAvail, newRes, now, line.spare_part_id);
        tx.prepare(
          "UPDATE repair_parts SET state = 'released', released_at = ? WHERE id = ? AND state = 'reserved'"
        ).run(now, lineId);
        tx.prepare(
          `INSERT INTO inventory_movements
           (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
           VALUES ('spare_part', ?, ?, 'repair_release', ?, ?, ?, ?, 'repair', ?, ?, ?, ?)`
        ).run(
          line.spare_part_id,
          line.part_name,
          line.quantity,
          sp.available_qty,
          newAvail,
          `Released from repair ${repair.ticket_no}`,
          repairId,
          req.user?.id ?? null,
          req.user?.full_name || '',
          now
        );
        recomputeRepairTotals(tx, repairId);
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Release failed' });
    }
  }
);

// Record payment on a repair ticket
operationsRouter.post('/repairs/:id/payments', requireAuth, requirePerm('debts.manage'), (req: AuthedRequest, res) => {
  const repairId = Number(req.params.id);
  const amount = round2(Number(req.body?.amount) || 0);
  const method = ['cash', 'card', 'transfer', 'other'].includes(req.body?.method) ? req.body.method : 'cash';
  const idempotencyKey = req.body?.idempotency_key ? String(req.body.idempotency_key) : null;
  if (amount <= 0) {
    res.status(400).json({ error: 'Payment amount must be greater than zero.' });
    return;
  }

  try {
    const payment = withTransaction((tx) => {
      if (idempotencyKey) {
        const dup = tx.prepare('SELECT id FROM payments WHERE idempotency_key = ?').get(idempotencyKey);
        if (dup) throw new Error('Duplicate payment detected.');
      }
      const repair = tx.prepare('SELECT * FROM repairs WHERE id = ?').get(repairId) as
        | { id: number; ticket_no: string; customer_id: number | null; customer_name: string; paid_amount: number; remaining_balance: number }
        | undefined;
      if (!repair) throw new Error('Repair ticket not found.');
      const applied = Math.min(amount, repair.remaining_balance > 0 ? repair.remaining_balance : amount);
      const now = new Date().toISOString();
      const payNo = nextDocNo('payment', 'PAY');

      const info = tx
        .prepare(
          `INSERT INTO payments
           (payment_no, party_type, party_id, party_name, reference_type, reference_id, reference_no,
            amount, method, notes, user_id, user_name, idempotency_key, created_at)
           VALUES (?, 'customer', ?, ?, 'repair', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          payNo,
          repair.customer_id,
          repair.customer_name,
          repairId,
          repair.ticket_no,
          applied,
          method,
          String(req.body?.notes || '').trim(),
          req.user?.id ?? null,
          req.user?.full_name || '',
          idempotencyKey,
          now
        );

      tx.prepare('UPDATE repairs SET paid_amount = ROUND(paid_amount + ?, 2), updated_at = ? WHERE id = ?').run(
        applied,
        now,
        repairId
      );
      recomputeRepairTotals(tx, repairId);

      if (method === 'cash') {
        recordCashMovement({
          type: 'repair_payment',
          amount: applied,
          direction: 'in',
          description: `Repair Payment ${repair.ticket_no} (${repair.customer_name})`,
          referenceType: 'repair',
          referenceId: repairId,
          userId: req.user?.id,
          userName: req.user?.full_name || '',
        });
      }

      return tx.prepare('SELECT * FROM payments WHERE id = ?').get(Number(info.lastInsertRowid));
    });
    res.status(201).json(payment);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Payment failed' });
  }
});

// ==================== DEBTS & PAYMENTS ====================
operationsRouter.get('/debts/summary', requireAuth, requirePerm('debts.view'), (_req, res) => {
  const db = getDb();
  const customerDebts = db
    .prepare(
      `SELECT 'sale' AS source_type, id AS source_id, invoice_no AS doc_no, customer_id, customer_name, customer_phone, total, paid_amount, remaining_balance, created_at
       FROM sales WHERE remaining_balance > 0 AND status != 'cancelled'
       UNION ALL
       SELECT 'repair' AS source_type, id AS source_id, ticket_no AS doc_no, customer_id, customer_name, customer_phone, total_price AS total, paid_amount, remaining_balance, created_at
       FROM repairs WHERE remaining_balance > 0 AND status != 'cancelled'
       ORDER BY created_at DESC`
    )
    .all();

  const supplierDebts = db
    .prepare(
      `SELECT 'purchase' AS source_type, id AS source_id, invoice_no AS doc_no, supplier_id, supplier_name, total, paid_amount, remaining_balance, purchase_date AS created_at
       FROM purchases WHERE remaining_balance > 0 AND status != 'cancelled'
       ORDER BY created_at DESC`
    )
    .all();

  const recentPayments = db.prepare('SELECT * FROM payments ORDER BY id DESC LIMIT 100').all();
  res.json({ customerDebts, supplierDebts, recentPayments });
});

operationsRouter.post('/debts/pay', requireAuth, requirePerm('debts.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const sourceType = String(b.source_type || '');
  const sourceId = Number(b.source_id);
  const amount = round2(Number(b.amount) || 0);
  const method = ['cash', 'card', 'transfer', 'other'].includes(b.method) ? b.method : 'cash';
  const idempotencyKey = b.idempotency_key ? String(b.idempotency_key) : null;

  if (!['sale', 'repair', 'purchase'].includes(sourceType) || !sourceId || amount <= 0) {
    res.status(400).json({ error: 'Valid invoice/ticket and positive payment amount are required.' });
    return;
  }

  try {
    const payment = withTransaction((tx) => {
      if (idempotencyKey) {
        const dup = tx.prepare('SELECT id FROM payments WHERE idempotency_key = ?').get(idempotencyKey);
        if (dup) throw new Error('Duplicate payment prevented.');
      }

      const now = new Date().toISOString();
      const payNo = nextDocNo('payment', 'PAY');

      if (sourceType === 'sale') {
        const s = tx.prepare('SELECT * FROM sales WHERE id = ?').get(sourceId) as {
          id: number;
          invoice_no: string;
          customer_id: number | null;
          customer_name: string;
          remaining_balance: number;
        };
        if (!s) throw new Error('Sale not found.');
        if (s.remaining_balance <= 0) throw new Error('Sale is already fully paid.');
        const applied = Math.min(amount, s.remaining_balance);
        const newRem = round2(s.remaining_balance - applied);
        tx.prepare(
          'UPDATE sales SET paid_amount = ROUND(paid_amount + ?, 2), remaining_balance = ?, payment_status = ? WHERE id = ?'
        ).run(applied, newRem, newRem === 0 ? 'paid' : 'partial', sourceId);

        const info = tx
          .prepare(
            `INSERT INTO payments
             (payment_no, party_type, party_id, party_name, reference_type, reference_id, reference_no,
              amount, method, notes, user_id, user_name, idempotency_key, created_at)
             VALUES (?, 'customer', ?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(payNo, s.customer_id, s.customer_name, sourceId, s.invoice_no, applied, method, String(b.notes || ''), req.user?.id ?? null, req.user?.full_name || '', idempotencyKey, now);
        if (method === 'cash') {
          recordCashMovement({
            type: 'customer_payment',
            amount: applied,
            direction: 'in',
            description: `Customer Payment ${s.invoice_no} (${s.customer_name})`,
            referenceType: 'sale',
            referenceId: sourceId,
            userId: req.user?.id,
            userName: req.user?.full_name || '',
          });
        }
        return tx.prepare('SELECT * FROM payments WHERE id = ?').get(Number(info.lastInsertRowid));
      }

      if (sourceType === 'repair') {
        const r = tx.prepare('SELECT * FROM repairs WHERE id = ?').get(sourceId) as {
          id: number;
          ticket_no: string;
          customer_id: number | null;
          customer_name: string;
          remaining_balance: number;
        };
        if (!r) throw new Error('Repair ticket not found.');
        if (r.remaining_balance <= 0) throw new Error('Repair is already fully paid.');
        const applied = Math.min(amount, r.remaining_balance);
        tx.prepare('UPDATE repairs SET paid_amount = ROUND(paid_amount + ?, 2), updated_at = ? WHERE id = ?').run(applied, now, sourceId);
        recomputeRepairTotals(tx, sourceId);

        const info = tx
          .prepare(
            `INSERT INTO payments
             (payment_no, party_type, party_id, party_name, reference_type, reference_id, reference_no,
              amount, method, notes, user_id, user_name, idempotency_key, created_at)
             VALUES (?, 'customer', ?, ?, 'repair', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(payNo, r.customer_id, r.customer_name, sourceId, r.ticket_no, applied, method, String(b.notes || ''), req.user?.id ?? null, req.user?.full_name || '', idempotencyKey, now);
        if (method === 'cash') {
          recordCashMovement({
            type: 'repair_payment',
            amount: applied,
            direction: 'in',
            description: `Repair Payment ${r.ticket_no} (${r.customer_name})`,
            referenceType: 'repair',
            referenceId: sourceId,
            userId: req.user?.id,
            userName: req.user?.full_name || '',
          });
        }
        return tx.prepare('SELECT * FROM payments WHERE id = ?').get(Number(info.lastInsertRowid));
      }

      // purchase
      const p = tx.prepare('SELECT * FROM purchases WHERE id = ?').get(sourceId) as {
        id: number;
        invoice_no: string;
        supplier_id: number | null;
        supplier_name: string;
        remaining_balance: number;
      };
      if (!p) throw new Error('Purchase not found.');
      if (p.remaining_balance <= 0) throw new Error('Purchase is already fully paid.');
      const applied = Math.min(amount, p.remaining_balance);
      const newRem = round2(p.remaining_balance - applied);
      tx.prepare(
        'UPDATE purchases SET paid_amount = ROUND(paid_amount + ?, 2), remaining_balance = ?, payment_status = ? WHERE id = ?'
      ).run(applied, newRem, newRem === 0 ? 'paid' : 'partial', sourceId);

      const info = tx
        .prepare(
          `INSERT INTO payments
           (payment_no, party_type, party_id, party_name, reference_type, reference_id, reference_no,
            amount, method, notes, user_id, user_name, idempotency_key, created_at)
           VALUES (?, 'supplier', ?, ?, 'purchase', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(payNo, p.supplier_id, p.supplier_name, sourceId, p.invoice_no, applied, method, String(b.notes || ''), req.user?.id ?? null, req.user?.full_name || '', idempotencyKey, now);
      if (method === 'cash') {
        recordCashMovement({
          type: 'supplier_payment',
          amount: applied,
          direction: 'out',
          description: `Supplier Payment ${p.invoice_no} (${p.supplier_name})`,
          referenceType: 'purchase',
          referenceId: sourceId,
          userId: req.user?.id,
          userName: req.user?.full_name || '',
        });
      }
      return tx.prepare('SELECT * FROM payments WHERE id = ?').get(Number(info.lastInsertRowid));
    });
    res.status(201).json(payment);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Payment failed' });
  }
});

// ==================== RETURNS & EXCHANGES ====================
operationsRouter.get('/returns', requireAuth, requirePerm('returns.manage'), (_req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM returns ORDER BY id DESC LIMIT 300').all() as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      ...r,
      items: db.prepare('SELECT * FROM return_items WHERE return_id = ?').all(Number(r.id)),
    }))
  );
});

operationsRouter.post('/returns', requireAuth, requirePerm('returns.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const originalSaleId = Number(b.original_sale_id);
  const returnItems = Array.isArray(b.items) ? b.items : [];
  if (!originalSaleId || returnItems.length === 0) {
    res.status(400).json({ error: 'Original sale and at least one returned item are required.' });
    return;
  }

  try {
    const created = withTransaction((tx) => {
      const sale = tx.prepare('SELECT * FROM sales WHERE id = ?').get(originalSaleId) as
        | { id: number; invoice_no: string; customer_id: number | null; customer_name: string; status: string; remaining_balance: number }
        | undefined;
      if (!sale) throw new Error('Original sale not found.');
      if (sale.status === 'cancelled') throw new Error('Cannot return a cancelled sale.');

      const now = new Date().toISOString();
      const returnNo = nextDocNo('return', 'RET');
      const refundMethod = ['cash', 'card', 'store_credit', 'debt_adjust'].includes(b.refund_method)
        ? b.refund_method
        : 'cash';

      let totalRefund = 0;
      const lines: Array<{
        sale_item_id: number;
        product_id: number;
        device_id: number | null;
        product_name: string;
        qty: number;
        unit_price: number;
        cost_price: number;
        condition: 'good' | 'damaged';
      }> = [];

      for (const raw of returnItems) {
        const si = tx
          .prepare('SELECT * FROM sale_items WHERE id = ? AND sale_id = ?')
          .get(Number(raw.sale_item_id), originalSaleId) as
          | {
              id: number;
              product_id: number;
              device_id: number | null;
              product_name: string;
              quantity: number;
              returned_qty: number;
              unit_price: number;
              cost_price: number;
              discount: number;
            }
          | undefined;
        if (!si) throw new Error('Sale item not found.');
        const qty = round2(Number(raw.quantity) || 0);
        const maxReturn = round2(si.quantity - si.returned_qty);
        if (qty <= 0 || qty > maxReturn) {
          throw new Error(`Invalid return quantity for "${si.product_name}". Max: ${maxReturn}`);
        }
        const netUnit = round2((si.unit_price * si.quantity - si.discount) / si.quantity);
        const condition = raw.condition === 'damaged' ? 'damaged' : 'good';
        totalRefund = round2(totalRefund + qty * netUnit);
        lines.push({
          sale_item_id: si.id,
          product_id: si.product_id,
          device_id: si.device_id,
          product_name: si.product_name,
          qty,
          unit_price: netUnit,
          cost_price: si.cost_price,
          condition,
        });
      }

      const info = tx
        .prepare(
          `INSERT INTO returns
           (return_no, type, original_sale_id, original_invoice_no, customer_id, party_name,
            reason, total_refund, refund_method, notes, user_id, user_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          returnNo,
          b.type === 'exchange' ? 'exchange' : 'sale_return',
          originalSaleId,
          sale.invoice_no,
          sale.customer_id,
          sale.customer_name,
          String(b.reason || '').trim(),
          totalRefund,
          refundMethod,
          String(b.notes || '').trim(),
          req.user?.id ?? null,
          req.user?.full_name || '',
          now
        );
      const returnId = Number(info.lastInsertRowid);

      for (const line of lines) {
        tx.prepare(
          'UPDATE sale_items SET returned_qty = ROUND(returned_qty + ?, 2) WHERE id = ?'
        ).run(line.qty, line.sale_item_id);

        // CRITICAL: Only restock AVAILABLE stock if condition === 'good'
        const restocked = line.condition === 'good' ? 1 : 0;
        tx.prepare(
          `INSERT INTO return_items
           (return_id, item_type, item_id, sale_item_id, device_id, item_name, quantity, unit_price, cost_price, condition, restocked)
           VALUES (?, 'product', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          returnId,
          line.product_id,
          line.sale_item_id,
          line.device_id,
          line.product_name,
          line.qty,
          line.unit_price,
          line.cost_price,
          line.condition,
          restocked
        );

        const p = tx.prepare('SELECT quantity FROM products WHERE id = ?').get(line.product_id) as {
          quantity: number;
        };
        if (line.condition === 'good') {
          const newQty = round2(p.quantity + line.qty);
          tx.prepare('UPDATE products SET quantity = ?, updated_at = ? WHERE id = ?').run(
            newQty,
            now,
            line.product_id
          );
          tx.prepare(
            `INSERT INTO inventory_movements
             (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
             VALUES ('product', ?, ?, 'return_good', ?, ?, ?, ?, 'return', ?, ?, ?, ?)`
          ).run(
            line.product_id,
            line.product_name,
            line.qty,
            p.quantity,
            newQty,
            `Good return ${returnNo} (${sale.invoice_no})`,
            returnId,
            req.user?.id ?? null,
            req.user?.full_name || '',
            now
          );
          if (line.device_id) {
            tx.prepare("UPDATE phone_devices SET status = 'in_stock', sale_id = NULL, customer_id = NULL WHERE id = ?").run(
              line.device_id
            );
          }
        } else {
          // Damaged returned item — log movement without adding to available stock!
          tx.prepare(
            `INSERT INTO inventory_movements
             (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
             VALUES ('product', ?, ?, 'return_damaged', 0, ?, ?, ?, 'return', ?, ?, ?, ?)`
          ).run(
            line.product_id,
            line.product_name,
            p.quantity,
            p.quantity,
            `Damaged return ${returnNo} — NOT restocked`,
            returnId,
            req.user?.id ?? null,
            req.user?.full_name || '',
            now
          );
          if (line.device_id) {
            tx.prepare("UPDATE phone_devices SET status = 'damaged' WHERE id = ?").run(line.device_id);
          }
        }
      }

      // Check if full sale returned
      const remCheck = tx
        .prepare('SELECT COALESCE(SUM(quantity - returned_qty), 0) AS left_qty FROM sale_items WHERE sale_id = ?')
        .get(originalSaleId) as { left_qty: number };
      tx.prepare('UPDATE sales SET status = ? WHERE id = ?').run(
        remCheck.left_qty <= 0 ? 'returned' : 'partially_returned',
        originalSaleId
      );

      // Handle refund method
      if (refundMethod === 'cash') {
        recordCashMovement({
          type: 'refund',
          amount: totalRefund,
          direction: 'out',
          description: `Return Refund ${returnNo} (${sale.invoice_no})`,
          referenceType: 'return',
          referenceId: returnId,
          userId: req.user?.id,
          userName: req.user?.full_name || '',
        });
      } else if (refundMethod === 'store_credit' && sale.customer_id) {
        tx.prepare('UPDATE customers SET store_credit = ROUND(store_credit + ?, 2) WHERE id = ?').run(
          totalRefund,
          sale.customer_id
        );
      } else if (refundMethod === 'debt_adjust' && sale.remaining_balance > 0) {
        const deduct = Math.min(totalRefund, sale.remaining_balance);
        const newBal = round2(sale.remaining_balance - deduct);
        tx.prepare('UPDATE sales SET remaining_balance = ?, payment_status = ? WHERE id = ?').run(
          newBal,
          newBal === 0 ? 'paid' : 'partial',
          originalSaleId
        );
      }

      return tx.prepare('SELECT * FROM returns WHERE id = ?').get(returnId);
    });

    logActivity(req.user, 'returns.create', 'return', (created as { return_no: string }).return_no);
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Return failed' });
  }
});
