import { Router } from 'express';
import { type AuthedRequest, hasPerm, logActivity, requireAuth, requirePerm } from '../auth.ts';
import { getDb, withTransaction } from '../db.ts';
import { generateBarcode, generateSku, round2, saveBase64Image } from '../helpers.ts';

export const catalogRouter = Router();

// Categories
catalogRouter.get('/categories', requireAuth, (req, res) => {
  const db = getDb();
  const type = String(req.query.type || '');
  const rows = type
    ? db.prepare('SELECT * FROM categories WHERE type = ? ORDER BY name ASC').all(type)
    : db.prepare('SELECT * FROM categories ORDER BY type ASC, name ASC').all();
  res.json(rows);
});

catalogRouter.post('/categories', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const name = String(req.body?.name || '').trim();
  const type = String(req.body?.type || 'product');
  if (!name || !['product', 'spare_part', 'expense'].includes(type)) {
    res.status(400).json({ error: 'Valid category name and type are required.' });
    return;
  }
  try {
    const info = db
      .prepare('INSERT INTO categories (name, type, created_at) VALUES (?, ?, ?)')
      .run(name, type, new Date().toISOString());
    res.status(201).json({ id: Number(info.lastInsertRowid), name, type });
  } catch {
    res.status(409).json({ error: 'Category already exists.' });
  }
});

catalogRouter.delete('/categories/:id', requireAuth, requirePerm('inventory.manage'), (req, res) => {
  getDb().prepare('DELETE FROM categories WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// Brands
catalogRouter.get('/brands', requireAuth, (_req, res) => {
  res.json(getDb().prepare('SELECT * FROM brands ORDER BY name ASC').all());
});

catalogRouter.post('/brands', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Brand name is required.' });
    return;
  }
  try {
    const info = getDb()
      .prepare('INSERT INTO brands (name, created_at) VALUES (?, ?)')
      .run(name, new Date().toISOString());
    res.status(201).json({ id: Number(info.lastInsertRowid), name });
  } catch {
    res.status(409).json({ error: 'Brand already exists.' });
  }
});

// Barcode & SKU generator
catalogRouter.post('/barcode/generate', requireAuth, (req, res) => {
  const format = String(req.body?.format || 'EAN13').toUpperCase();
  const prefix = String(req.body?.prefix || 'PRD').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'PRD';
  res.json({
    barcode: generateBarcode(format),
    sku: generateSku(prefix),
    format,
  });
});

// Unified barcode / IMEI / SKU lookup across the entire system
catalogRouter.get('/barcode/lookup', requireAuth, (req, res) => {
  const code = String(req.query.code || '').trim();
  if (!code) {
    res.status(400).json({ error: 'Barcode or IMEI is required.' });
    return;
  }
  const db = getDb();

  // 1. Check phone IMEI
  const device = db
    .prepare(
      `SELECT d.*, p.name AS product_name, p.sku, p.barcode, p.brand, p.model, p.selling_price AS product_selling_price, p.purchase_price AS product_purchase_price, p.product_type
       FROM phone_devices d
       JOIN products p ON p.id = d.product_id
       WHERE d.imei = ? COLLATE NOCASE OR (d.serial_number != '' AND d.serial_number = ? COLLATE NOCASE)`
    )
    .get(code, code);
  if (device) {
    res.json({ matchType: 'phone_device', item: device });
    return;
  }

  // 2. Check products barcode/SKU
  const product = db
    .prepare(
      `SELECT p.*, c.name AS category_name, s.name AS supplier_name
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.barcode = ? COLLATE NOCASE OR p.sku = ? COLLATE NOCASE`
    )
    .get(code, code);
  if (product) {
    res.json({ matchType: 'product', item: product });
    return;
  }

  // 3. Check spare parts barcode/SKU
  const part = db
    .prepare(
      `SELECT sp.*, c.name AS category_name, s.name AS supplier_name
       FROM spare_parts sp
       LEFT JOIN categories c ON c.id = sp.category_id
       LEFT JOIN suppliers s ON s.id = sp.supplier_id
       WHERE sp.barcode = ? COLLATE NOCASE OR sp.sku = ? COLLATE NOCASE`
    )
    .get(code, code);
  if (part) {
    res.json({ matchType: 'spare_part', item: part });
    return;
  }

  res.status(404).json({ error: 'No product, IMEI, or spare part found for this barcode.' });
});

// Products CRUD
catalogRouter.get('/products', requireAuth, requirePerm('inventory.view'), (req: AuthedRequest, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
  const type = String(req.query.product_type || '').trim();
  const stockFilter = String(req.query.stock_filter || '').trim();
  const activeOnly = req.query.active_only === '1';

  const where: string[] = [];
  const params: Array<string | number> = [];

  if (q) {
    where.push(
      '(p.name LIKE ? OR p.sku LIKE ? OR p.barcode LIKE ? OR p.brand LIKE ? OR p.model LIKE ?)'
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  if (categoryId) {
    where.push('p.category_id = ?');
    params.push(categoryId);
  }
  if (type && ['phone', 'accessory', 'general'].includes(type)) {
    where.push('p.product_type = ?');
    params.push(type);
  }
  if (activeOnly) {
    where.push("p.status = 'active'");
  }
  if (stockFilter === 'low') {
    where.push('p.quantity > 0 AND p.quantity <= p.min_stock');
  } else if (stockFilter === 'out') {
    where.push('p.quantity <= 0');
  }

  const sql = `
    SELECT p.*, c.name AS category_name, s.name AS supplier_name,
      (SELECT COUNT(*) FROM phone_devices d WHERE d.product_id = p.id AND d.status = 'in_stock') AS available_imeis
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN suppliers s ON s.id = p.supplier_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY p.updated_at DESC, p.id DESC
    LIMIT 500
  `;
  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  const canSeeCost = hasPerm(req.user, 'inventory.edit_cost') || hasPerm(req.user, 'reports.profit') || req.user?.role === 'admin' || req.user?.role === 'manager';
  res.json(
    canSeeCost ? rows : rows.map((r) => ({ ...r, purchase_price: 0 }))
  );
});

catalogRouter.post('/products', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Product name is required.' });
    return;
  }

  const barcodeFormat = ['EAN13', 'EAN8', 'CODE128'].includes(String(b.barcode_format || '').toUpperCase())
    ? String(b.barcode_format).toUpperCase()
    : 'CODE128';
  const sku = String(b.sku || '').trim() || generateSku(b.product_type === 'phone' ? 'PHN' : 'PRD');
  const barcode = String(b.barcode || '').trim() || generateBarcode(barcodeFormat);

  const db = getDb();
  const dupSku =
    db.prepare('SELECT 1 FROM products WHERE sku = ? COLLATE NOCASE').get(sku) ||
    db.prepare('SELECT 1 FROM spare_parts WHERE sku = ? COLLATE NOCASE').get(sku);
  if (dupSku) {
    res.status(409).json({ error: 'SKU already exists in inventory.' });
    return;
  }
  const dupBarcode =
    db.prepare('SELECT 1 FROM products WHERE barcode = ? COLLATE NOCASE').get(barcode) ||
    db.prepare('SELECT 1 FROM spare_parts WHERE barcode = ? COLLATE NOCASE').get(barcode);
  if (dupBarcode) {
    res.status(409).json({ error: 'Barcode already assigned to another item.' });
    return;
  }

  let imageUrl = '';
  if (b.image_url) {
    try {
      imageUrl = saveBase64Image(String(b.image_url), 'prd');
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid image' });
      return;
    }
  }

  const now = new Date().toISOString();
  const initQty = Math.max(0, round2(b.quantity || 0));

  const created = withTransaction((tx) => {
    const info = tx
      .prepare(
        `INSERT INTO products
         (sku, barcode, barcode_format, name, category_id, brand, model, description, product_type,
          purchase_price, selling_price, quantity, min_stock, max_stock, supplier_id, image_url,
          status, shelf_location, warranty_months, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sku,
        barcode,
        barcodeFormat,
        name,
        b.category_id ? Number(b.category_id) : null,
        String(b.brand || '').trim(),
        String(b.model || '').trim(),
        String(b.description || '').trim(),
        ['phone', 'accessory', 'general'].includes(b.product_type) ? b.product_type : 'general',
        round2(b.purchase_price || 0),
        round2(b.selling_price || 0),
        initQty,
        round2(b.min_stock || 0),
        round2(b.max_stock || 0),
        b.supplier_id ? Number(b.supplier_id) : null,
        imageUrl,
        b.status === 'inactive' ? 'inactive' : 'active',
        String(b.shelf_location || '').trim(),
        Math.max(0, Number(b.warranty_months) || 0),
        now,
        now
      );

    const id = Number(info.lastInsertRowid);
    if (initQty > 0) {
      tx.prepare(
        `INSERT INTO inventory_movements
         (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
         VALUES ('product', ?, ?, 'adjustment_in', ?, 0, ?, 'Initial stock', 'product', ?, ?, ?, ?)`
      ).run(
        id,
        name,
        initQty,
        initQty,
        id,
        req.user?.id ?? null,
        req.user?.full_name || '',
        now
      );
    }
    return id;
  });

  logActivity(req.user, 'products.create', 'product', created, `Created ${name} (${sku})`);
  res.status(201).json(db.prepare('SELECT * FROM products WHERE id = ?').get(created));
});

catalogRouter.put('/products/:id', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }

  const b = req.body || {};
  const sku = String(b.sku ?? existing.sku).trim();
  const barcode = String(b.barcode ?? existing.barcode).trim();

  if (sku.toLowerCase() !== String(existing.sku).toLowerCase()) {
    const dup =
      db.prepare('SELECT 1 FROM products WHERE sku = ? COLLATE NOCASE AND id != ?').get(sku, id) ||
      db.prepare('SELECT 1 FROM spare_parts WHERE sku = ? COLLATE NOCASE').get(sku);
    if (dup) {
      res.status(409).json({ error: 'SKU already exists.' });
      return;
    }
  }
  if (barcode.toLowerCase() !== String(existing.barcode).toLowerCase()) {
    const dup =
      db.prepare('SELECT 1 FROM products WHERE barcode = ? COLLATE NOCASE AND id != ?').get(barcode, id) ||
      db.prepare('SELECT 1 FROM spare_parts WHERE barcode = ? COLLATE NOCASE').get(barcode);
    if (dup) {
      res.status(409).json({ error: 'Barcode already assigned to another item.' });
      return;
    }
  }

  const canEditCost = hasPerm(req.user, 'inventory.edit_cost') || req.user?.role === 'admin';
  const purchasePrice = canEditCost
    ? round2(b.purchase_price ?? existing.purchase_price)
    : Number(existing.purchase_price);

  let imageUrl = String(existing.image_url || '');
  if (b.image_url !== undefined) {
    try {
      imageUrl = b.image_url ? saveBase64Image(String(b.image_url), 'prd') : '';
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid image' });
      return;
    }
  }

  db.prepare(
    `UPDATE products SET
      sku = ?, barcode = ?, barcode_format = ?, name = ?, category_id = ?, brand = ?, model = ?,
      description = ?, product_type = ?, purchase_price = ?, selling_price = ?, min_stock = ?,
      max_stock = ?, supplier_id = ?, image_url = ?, status = ?, shelf_location = ?,
      warranty_months = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    sku,
    barcode,
    ['EAN13', 'EAN8', 'CODE128'].includes(String(b.barcode_format || existing.barcode_format).toUpperCase())
      ? String(b.barcode_format || existing.barcode_format).toUpperCase()
      : 'CODE128',
    String(b.name ?? existing.name).trim(),
    b.category_id !== undefined ? (b.category_id ? Number(b.category_id) : null) : (existing.category_id as number | null),
    String(b.brand ?? existing.brand).trim(),
    String(b.model ?? existing.model).trim(),
    String(b.description ?? existing.description).trim(),
    ['phone', 'accessory', 'general'].includes(String(b.product_type ?? existing.product_type))
      ? String(b.product_type ?? existing.product_type)
      : 'general',
    purchasePrice,
    round2(b.selling_price ?? existing.selling_price),
    round2(b.min_stock ?? existing.min_stock),
    round2(b.max_stock ?? existing.max_stock),
    b.supplier_id !== undefined ? (b.supplier_id ? Number(b.supplier_id) : null) : (existing.supplier_id as number | null),
    imageUrl,
    b.status === 'inactive' ? 'inactive' : 'active',
    String(b.shelf_location ?? existing.shelf_location).trim(),
    Math.max(0, Number(b.warranty_months ?? existing.warranty_months) || 0),
    new Date().toISOString(),
    id
  );

  logActivity(req.user, 'products.update', 'product', id, `Updated ${b.name ?? existing.name}`);
  res.json(db.prepare('SELECT * FROM products WHERE id = ?').get(id));
});

catalogRouter.delete('/products/:id', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const usedInSales = db.prepare('SELECT 1 FROM sale_items WHERE product_id = ?').get(id);
  if (usedInSales) {
    db.prepare("UPDATE products SET status = 'inactive', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      id
    );
    res.json({ ok: true, deactivated: true });
    return;
  }
  db.prepare('DELETE FROM products WHERE id = ?').run(id);
  logActivity(req.user, 'products.delete', 'product', id);
  res.json({ ok: true });
});

// Stock Adjustment / Stocktaking / Damaged / Lost (for products)
catalogRouter.post(
  '/products/:id/adjust',
  requireAuth,
  requirePerm('inventory.adjust_stock'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const movementType = String(req.body?.movement_type || 'adjustment_in');
    const qty = round2(Math.abs(Number(req.body?.quantity) || 0));
    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
      res.status(400).json({ error: 'Reason is required for every stock adjustment.' });
      return;
    }

    const updated = withTransaction((tx) => {
      const p = tx.prepare('SELECT * FROM products WHERE id = ?').get(id) as
        | { id: number; name: string; quantity: number }
        | undefined;
      if (!p) throw new Error('Product not found.');

      let newQty = p.quantity;
      let delta = 0;
      if (movementType === 'stocktake') {
        newQty = Math.max(0, round2(Number(req.body?.new_quantity ?? p.quantity)));
        delta = round2(newQty - p.quantity);
      } else if (['adjustment_in', 'return_good'].includes(movementType)) {
        delta = qty;
        newQty = round2(p.quantity + qty);
      } else {
        delta = -qty;
        newQty = round2(p.quantity - qty);
        if (newQty < 0) throw new Error('Resulting stock cannot be negative.');
      }

      const now = new Date().toISOString();
      tx.prepare('UPDATE products SET quantity = ?, updated_at = ? WHERE id = ?').run(newQty, now, id);
      tx.prepare(
        `INSERT INTO inventory_movements
         (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
         VALUES ('product', ?, ?, ?, ?, ?, ?, ?, 'adjustment', ?, ?, ?, ?)`
      ).run(id, p.name, movementType, delta, p.quantity, newQty, reason, id, req.user?.id ?? null, req.user?.full_name || '', now);

      return tx.prepare('SELECT * FROM products WHERE id = ?').get(id);
    });

    logActivity(req.user, 'products.adjust', 'product', id, `${movementType}: ${reason}`);
    res.json(updated);
  }
);

// Phone Devices / IMEI tracking
catalogRouter.get('/devices', requireAuth, requirePerm('inventory.view'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '').trim();
  const productId = req.query.product_id ? Number(req.query.product_id) : null;

  const where: string[] = [];
  const params: Array<string | number> = [];
  if (q) {
    where.push('(d.imei LIKE ? OR d.serial_number LIKE ? OR p.name LIKE ? OR p.brand LIKE ? OR p.model LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  if (status) {
    where.push('d.status = ?');
    params.push(status);
  }
  if (productId) {
    where.push('d.product_id = ?');
    params.push(productId);
  }

  const rows = db
    .prepare(
      `SELECT d.*, p.name AS product_name, p.sku, p.barcode, p.brand, p.model,
              c.name AS customer_name, s.name AS supplier_name,
              sa.invoice_no AS sale_invoice_no
       FROM phone_devices d
       JOIN products p ON p.id = d.product_id
       LEFT JOIN customers c ON c.id = d.customer_id
       LEFT JOIN suppliers s ON s.id = d.supplier_id
       LEFT JOIN sales sa ON sa.id = d.sale_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY d.id DESC
       LIMIT 500`
    )
    .all(...params);
  res.json(rows);
});

catalogRouter.post('/devices', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const productId = Number(b.product_id);
  const imei = String(b.imei || '').trim();
  if (!productId || !imei) {
    res.status(400).json({ error: 'Product and IMEI are required.' });
    return;
  }

  try {
    const created = withTransaction((tx) => {
      const product = tx.prepare('SELECT * FROM products WHERE id = ?').get(productId) as
        | { id: number; name: string; quantity: number; purchase_price: number; selling_price: number; warranty_months: number }
        | undefined;
      if (!product) throw new Error('Product not found.');

      const dup = tx.prepare('SELECT 1 FROM phone_devices WHERE imei = ? COLLATE NOCASE').get(imei);
      if (dup) throw new Error('Duplicate IMEI: this device is already registered.');

      const now = new Date().toISOString();
      const info = tx
        .prepare(
          `INSERT INTO phone_devices
           (product_id, imei, serial_number, color, storage, ram, purchase_price, selling_price,
            supplier_id, warranty_months, purchase_date, status, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?, ?)`
        )
        .run(
          productId,
          imei,
          String(b.serial_number || '').trim(),
          String(b.color || '').trim(),
          String(b.storage || '').trim(),
          String(b.ram || '').trim(),
          round2(b.purchase_price ?? product.purchase_price),
          round2(b.selling_price ?? product.selling_price),
          b.supplier_id ? Number(b.supplier_id) : null,
          Number(b.warranty_months ?? product.warranty_months) || 0,
          String(b.purchase_date || now.slice(0, 10)),
          String(b.notes || '').trim(),
          now
        );

      const newQty = round2(product.quantity + 1);
      tx.prepare('UPDATE products SET quantity = ?, updated_at = ? WHERE id = ?').run(newQty, now, productId);
      tx.prepare(
        `INSERT INTO inventory_movements
         (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
         VALUES ('product', ?, ?, 'adjustment_in', 1, ?, ?, ?, 'device', ?, ?, ?, ?)`
      ).run(
        productId,
        product.name,
        product.quantity,
        newQty,
        `Added phone IMEI: ${imei}`,
        Number(info.lastInsertRowid),
        req.user?.id ?? null,
        req.user?.full_name || '',
        now
      );

      return tx.prepare('SELECT * FROM phone_devices WHERE id = ?').get(Number(info.lastInsertRowid));
    });

    logActivity(req.user, 'devices.create', 'device', imei, `Registered IMEI ${imei}`);
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register IMEI' });
  }
});

// Spare Parts CRUD
catalogRouter.get('/spare-parts', requireAuth, requirePerm('spare_parts.view'), (req: AuthedRequest, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const quality = String(req.query.quality || '').trim();
  const stockFilter = String(req.query.stock_filter || '').trim();

  const where: string[] = [];
  const params: Array<string | number> = [];
  if (q) {
    where.push(
      '(sp.name LIKE ? OR sp.sku LIKE ? OR sp.barcode LIKE ? OR sp.compatible_brand LIKE ? OR sp.compatible_model LIKE ?)'
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  if (quality && ['original', 'oem', 'compatible', 'refurbished', 'used'].includes(quality)) {
    where.push('sp.quality = ?');
    params.push(quality);
  }
  if (stockFilter === 'low') {
    where.push('sp.available_qty > 0 AND sp.available_qty <= sp.min_stock');
  } else if (stockFilter === 'out') {
    where.push('sp.available_qty <= 0');
  }

  const rows = db
    .prepare(
      `SELECT sp.*, c.name AS category_name, s.name AS supplier_name
       FROM spare_parts sp
       LEFT JOIN categories c ON c.id = sp.category_id
       LEFT JOIN suppliers s ON s.id = sp.supplier_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY sp.updated_at DESC, sp.id DESC
       LIMIT 500`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const canSeeCost =
    hasPerm(req.user, 'inventory.edit_cost') ||
    hasPerm(req.user, 'reports.profit') ||
    req.user?.role === 'admin' ||
    req.user?.role === 'manager' ||
    req.user?.role === 'technician';
  res.json(canSeeCost ? rows : rows.map((r) => ({ ...r, purchase_price: 0 })));
});

catalogRouter.post('/spare-parts', requireAuth, requirePerm('spare_parts.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Part name is required.' });
    return;
  }

  const barcodeFormat = ['EAN13', 'EAN8', 'CODE128'].includes(String(b.barcode_format || '').toUpperCase())
    ? String(b.barcode_format).toUpperCase()
    : 'CODE128';
  const sku = String(b.sku || '').trim() || generateSku('PRT');
  const barcode = String(b.barcode || '').trim() || generateBarcode(barcodeFormat);

  const db = getDb();
  if (
    db.prepare('SELECT 1 FROM products WHERE sku = ? COLLATE NOCASE').get(sku) ||
    db.prepare('SELECT 1 FROM spare_parts WHERE sku = ? COLLATE NOCASE').get(sku)
  ) {
    res.status(409).json({ error: 'SKU already exists.' });
    return;
  }
  if (
    db.prepare('SELECT 1 FROM products WHERE barcode = ? COLLATE NOCASE').get(barcode) ||
    db.prepare('SELECT 1 FROM spare_parts WHERE barcode = ? COLLATE NOCASE').get(barcode)
  ) {
    res.status(409).json({ error: 'Barcode already assigned to another item.' });
    return;
  }

  const now = new Date().toISOString();
  const avail = Math.max(0, round2(b.available_qty || 0));
  const damaged = Math.max(0, round2(b.damaged_qty || 0));

  const id = withTransaction((tx) => {
    const info = tx
      .prepare(
        `INSERT INTO spare_parts
         (sku, barcode, barcode_format, name, category_id, compatible_brand, compatible_model, quality,
          color, purchase_price, selling_price, available_qty, reserved_qty, damaged_qty, min_stock,
          supplier_id, shelf_location, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sku,
        barcode,
        barcodeFormat,
        name,
        b.category_id ? Number(b.category_id) : null,
        String(b.compatible_brand || '').trim(),
        String(b.compatible_model || '').trim(),
        ['original', 'oem', 'compatible', 'refurbished', 'used'].includes(b.quality) ? b.quality : 'original',
        String(b.color || '').trim(),
        round2(b.purchase_price || 0),
        round2(b.selling_price || 0),
        avail,
        damaged,
        round2(b.min_stock || 0),
        b.supplier_id ? Number(b.supplier_id) : null,
        String(b.shelf_location || '').trim(),
        String(b.notes || '').trim(),
        now,
        now
      );
    const partId = Number(info.lastInsertRowid);
    if (avail > 0) {
      tx.prepare(
        `INSERT INTO inventory_movements
         (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
         VALUES ('spare_part', ?, ?, 'adjustment_in', ?, 0, ?, 'Initial spare part stock', 'spare_part', ?, ?, ?, ?)`
      ).run(partId, name, avail, avail, partId, req.user?.id ?? null, req.user?.full_name || '', now);
    }
    return partId;
  });

  logActivity(req.user, 'spare_parts.create', 'spare_part', id, `Created ${name}`);
  res.status(201).json(db.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id));
});

catalogRouter.put('/spare-parts/:id', requireAuth, requirePerm('spare_parts.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Spare part not found.' });
    return;
  }

  const b = req.body || {};
  const sku = String(b.sku ?? existing.sku).trim();
  const barcode = String(b.barcode ?? existing.barcode).trim();

  if (sku.toLowerCase() !== String(existing.sku).toLowerCase()) {
    if (
      db.prepare('SELECT 1 FROM spare_parts WHERE sku = ? COLLATE NOCASE AND id != ?').get(sku, id) ||
      db.prepare('SELECT 1 FROM products WHERE sku = ? COLLATE NOCASE').get(sku)
    ) {
      res.status(409).json({ error: 'SKU already exists.' });
      return;
    }
  }
  if (barcode.toLowerCase() !== String(existing.barcode).toLowerCase()) {
    if (
      db.prepare('SELECT 1 FROM spare_parts WHERE barcode = ? COLLATE NOCASE AND id != ?').get(barcode, id) ||
      db.prepare('SELECT 1 FROM products WHERE barcode = ? COLLATE NOCASE').get(barcode)
    ) {
      res.status(409).json({ error: 'Barcode already assigned to another item.' });
      return;
    }
  }

  db.prepare(
    `UPDATE spare_parts SET
      sku = ?, barcode = ?, barcode_format = ?, name = ?, category_id = ?, compatible_brand = ?,
      compatible_model = ?, quality = ?, color = ?, purchase_price = ?, selling_price = ?,
      min_stock = ?, supplier_id = ?, shelf_location = ?, notes = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    sku,
    barcode,
    ['EAN13', 'EAN8', 'CODE128'].includes(String(b.barcode_format || existing.barcode_format).toUpperCase())
      ? String(b.barcode_format || existing.barcode_format).toUpperCase()
      : 'CODE128',
    String(b.name ?? existing.name).trim(),
    b.category_id !== undefined ? (b.category_id ? Number(b.category_id) : null) : (existing.category_id as number | null),
    String(b.compatible_brand ?? existing.compatible_brand).trim(),
    String(b.compatible_model ?? existing.compatible_model).trim(),
    ['original', 'oem', 'compatible', 'refurbished', 'used'].includes(String(b.quality ?? existing.quality))
      ? String(b.quality ?? existing.quality)
      : 'original',
    String(b.color ?? existing.color).trim(),
    round2(b.purchase_price ?? existing.purchase_price),
    round2(b.selling_price ?? existing.selling_price),
    round2(b.min_stock ?? existing.min_stock),
    b.supplier_id !== undefined ? (b.supplier_id ? Number(b.supplier_id) : null) : (existing.supplier_id as number | null),
    String(b.shelf_location ?? existing.shelf_location).trim(),
    String(b.notes ?? existing.notes).trim(),
    new Date().toISOString(),
    id
  );

  logActivity(req.user, 'spare_parts.update', 'spare_part', id);
  res.json(db.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id));
});

catalogRouter.post('/spare-parts/:id/adjust', requireAuth, requirePerm('spare_parts.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const movementType = String(req.body?.movement_type || 'adjustment_in');
  const qty = round2(Math.abs(Number(req.body?.quantity) || 0));
  const reason = String(req.body?.reason || '').trim();
  if (!reason || qty <= 0) {
    res.status(400).json({ error: 'Positive quantity and reason are required.' });
    return;
  }

  try {
    const updated = withTransaction((tx) => {
      const sp = tx.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id) as
        | { id: number; name: string; available_qty: number; damaged_qty: number }
        | undefined;
      if (!sp) throw new Error('Spare part not found.');

      const now = new Date().toISOString();
      let newAvail = sp.available_qty;
      let newDamaged = sp.damaged_qty;
      let delta = 0;

      if (movementType === 'adjustment_in') {
        newAvail = round2(sp.available_qty + qty);
        delta = qty;
      } else if (movementType === 'damaged') {
        if (sp.available_qty < qty) throw new Error('Not enough available stock.');
        newAvail = round2(sp.available_qty - qty);
        newDamaged = round2(sp.damaged_qty + qty);
        delta = -qty;
      } else if (movementType === 'lost' || movementType === 'adjustment_out') {
        if (sp.available_qty < qty) throw new Error('Not enough available stock.');
        newAvail = round2(sp.available_qty - qty);
        delta = -qty;
      } else {
        throw new Error('Invalid adjustment type.');
      }

      tx.prepare(
        'UPDATE spare_parts SET available_qty = ?, damaged_qty = ?, updated_at = ? WHERE id = ?'
      ).run(newAvail, newDamaged, now, id);
      tx.prepare(
        `INSERT INTO inventory_movements
         (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
         VALUES ('spare_part', ?, ?, ?, ?, ?, ?, ?, 'spare_part_adjust', ?, ?, ?, ?)`
      ).run(id, sp.name, movementType, delta, sp.available_qty, newAvail, reason, id, req.user?.id ?? null, req.user?.full_name || '', now);

      return tx.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id);
    });
    logActivity(req.user, 'spare_parts.adjust', 'spare_part', id, `${movementType}: ${reason}`);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Adjustment failed' });
  }
});

// Inventory Movements History
catalogRouter.get('/inventory/movements', requireAuth, (req, res) => {
  const db = getDb();
  const itemType = String(req.query.item_type || '');
  const itemId = req.query.item_id ? Number(req.query.item_id) : null;
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (itemType && ['product', 'spare_part'].includes(itemType)) {
    where.push('item_type = ?');
    params.push(itemType);
  }
  if (itemId) {
    where.push('item_id = ?');
    params.push(itemId);
  }
  const rows = db
    .prepare(
      `SELECT * FROM inventory_movements ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`
    )
    .all(...params);
  res.json(rows);
});
