import { Router } from 'express';
import { type AuthedRequest, logActivity, requireAuth, requirePerm } from '../auth.ts';
import { getDb, withTransaction } from '../db.ts';
import { nextDocNo, recordCashMovement, round2, saveBase64Image } from '../helpers.ts';

export const financeReportsRouter = Router();

// ==================== WARRANTIES & CLAIMS ====================
financeReportsRouter.get('/warranties', requireAuth, requirePerm('warranties.view'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const statusFilter = String(req.query.status || '').trim();
  const today = new Date().toISOString().slice(0, 10);

  // Sync expired statuses accurately from end_date
  db.prepare(
    "UPDATE warranties SET status = 'expired' WHERE status = 'active' AND end_date < ?"
  ).run(today);

  const where: string[] = [];
  const params: Array<string> = [];
  if (q) {
    where.push(
      '(warranty_no LIKE ? OR source_no LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ? OR item_name LIKE ? OR imei LIKE ?)'
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like);
  }
  if (statusFilter) {
    where.push('status = ?');
    params.push(statusFilter);
  }

  const rows = db
    .prepare(
      `SELECT * FROM warranties ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`
    )
    .all(...params) as Array<Record<string, unknown>>;

  res.json(
    rows.map((w) => ({
      ...w,
      claims: db
        .prepare('SELECT * FROM warranty_claims WHERE warranty_id = ? ORDER BY id DESC')
        .all(Number(w.id)),
    }))
  );
});

financeReportsRouter.post('/warranties/:id/claims', requireAuth, requirePerm('warranties.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const warrantyId = Number(req.params.id);
  const issue = String(req.body?.issue_description || '').trim();
  if (!issue) {
    res.status(400).json({ error: 'Issue description is required.' });
    return;
  }
  const w = db.prepare('SELECT * FROM warranties WHERE id = ?').get(warrantyId);
  if (!w) {
    res.status(404).json({ error: 'Warranty not found.' });
    return;
  }
  const now = new Date().toISOString();
  const claimNo = nextDocNo('claim', 'CLM');
  const info = db
    .prepare(
      `INSERT INTO warranty_claims (warranty_id, claim_no, issue_description, resolution, status, user_id, user_name, created_at)
       VALUES (?, ?, ?, '', 'open', ?, ?, ?)`
    )
    .run(warrantyId, claimNo, issue, req.user?.id ?? null, req.user?.full_name || '', now);
  db.prepare("UPDATE warranties SET status = 'claimed' WHERE id = ?").run(warrantyId);
  logActivity(req.user, 'warranties.claim', 'warranty', warrantyId, claimNo);
  res.status(201).json(db.prepare('SELECT * FROM warranty_claims WHERE id = ?').get(Number(info.lastInsertRowid)));
});

financeReportsRouter.put('/warranty-claims/:id', requireAuth, requirePerm('warranties.manage'), (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const status = ['open', 'in_progress', 'resolved', 'rejected'].includes(req.body?.status)
    ? req.body.status
    : 'open';
  const resolution = String(req.body?.resolution || '').trim();
  const resolvedAt = ['resolved', 'rejected'].includes(status) ? new Date().toISOString() : null;
  db.prepare('UPDATE warranty_claims SET status = ?, resolution = ?, resolved_at = ? WHERE id = ?').run(
    status,
    resolution,
    resolvedAt,
    id
  );
  res.json(db.prepare('SELECT * FROM warranty_claims WHERE id = ?').get(id));
});

// ==================== CASH REGISTER ====================
financeReportsRouter.get('/cash/status', requireAuth, requirePerm('cash.manage'), (_req, res) => {
  const db = getDb();
  const activeSession = db
    .prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1")
    .get() as { id: number } | undefined;
  const sessions = db.prepare('SELECT * FROM cash_sessions ORDER BY id DESC LIMIT 50').all();
  const movements = activeSession
    ? db
        .prepare('SELECT * FROM cash_movements WHERE session_id = ? ORDER BY id DESC LIMIT 200')
        .all(activeSession.id)
    : db.prepare('SELECT * FROM cash_movements ORDER BY id DESC LIMIT 50').all();
  res.json({ activeSession: activeSession || null, sessions, movements });
});

financeReportsRouter.post('/cash/open', requireAuth, requirePerm('cash.manage'), (req: AuthedRequest, res) => {
  const openingBalance = Math.max(0, round2(req.body?.opening_balance || 0));
  try {
    const session = withTransaction((tx) => {
      const open = tx.prepare("SELECT id FROM cash_sessions WHERE status = 'open'").get();
      if (open) throw new Error('A cash register session is already open.');
      const now = new Date().toISOString();
      const sessionNo = nextDocNo('cash', 'CSH');
      const info = tx
        .prepare(
          `INSERT INTO cash_sessions
           (session_no, opened_by, opened_by_name, opening_balance, expected_cash, status, notes, opened_at)
           VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`
        )
        .run(
          sessionNo,
          req.user?.id ?? null,
          req.user?.full_name || '',
          openingBalance,
          openingBalance,
          String(req.body?.notes || '').trim(),
          now
        );
      const id = Number(info.lastInsertRowid);
      if (openingBalance > 0) {
        tx.prepare(
          `INSERT INTO cash_movements
           (session_id, type, amount, direction, description, reference_type, reference_id, user_id, user_name, created_at)
           VALUES (?, 'opening', ?, 'in', 'Opening cash balance', 'cash_session', ?, ?, ?, ?)`
        ).run(id, openingBalance, id, req.user?.id ?? null, req.user?.full_name || '', now);
      }
      return tx.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(id);
    });
    logActivity(req.user, 'cash.open', 'cash_session', (session as { session_no: string }).session_no);
    res.status(201).json(session);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to open session' });
  }
});

financeReportsRouter.post('/cash/movement', requireAuth, requirePerm('cash.manage'), (req: AuthedRequest, res) => {
  const type = req.body?.type === 'withdrawal' ? 'withdrawal' : 'addition';
  const amount = round2(Number(req.body?.amount) || 0);
  const description = String(req.body?.description || '').trim();
  if (amount <= 0 || !description) {
    res.status(400).json({ error: 'Amount and description are required.' });
    return;
  }
  recordCashMovement({
    type,
    amount,
    direction: type === 'addition' ? 'in' : 'out',
    description,
    referenceType: 'manual',
    userId: req.user?.id,
    userName: req.user?.full_name || '',
  });
  res.status(201).json({ ok: true });
});

financeReportsRouter.post('/cash/close', requireAuth, requirePerm('cash.manage'), (req: AuthedRequest, res) => {
  const actualCash = Math.max(0, round2(req.body?.actual_cash || 0));
  const notes = String(req.body?.notes || '').trim();
  try {
    const closed = withTransaction((tx) => {
      const s = tx
        .prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1")
        .get() as { id: number; expected_cash: number; session_no: string } | undefined;
      if (!s) throw new Error('No open cash register session found.');
      const variance = round2(actualCash - s.expected_cash);
      const now = new Date().toISOString();
      tx.prepare(
        `UPDATE cash_sessions
         SET closed_by = ?, closed_by_name = ?, actual_cash = ?, variance = ?, status = 'closed', notes = notes || ?, closed_at = ?
         WHERE id = ?`
      ).run(
        req.user?.id ?? null,
        req.user?.full_name || '',
        actualCash,
        variance,
        notes ? `\n${notes}` : '',
        now,
        s.id
      );
      return tx.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(s.id);
    });
    logActivity(req.user, 'cash.close', 'cash_session', (closed as { session_no: string }).session_no);
    res.json(closed);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to close session' });
  }
});

// ==================== EXPENSES ====================
financeReportsRouter.get('/expenses', requireAuth, requirePerm('expenses.view'), (req, res) => {
  const db = getDb();
  const from = String(req.query.from || '');
  const to = String(req.query.to || '');
  const category = String(req.query.category || '');
  const where: string[] = [];
  const params: string[] = [];
  if (from) {
    where.push('expense_date >= ?');
    params.push(from);
  }
  if (to) {
    where.push('expense_date <= ?');
    params.push(to);
  }
  if (category) {
    where.push('category = ?');
    params.push(category);
  }
  const rows = db
    .prepare(`SELECT * FROM expenses ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY expense_date DESC, id DESC LIMIT 300`)
    .all(...params);
  res.json(rows);
});

financeReportsRouter.post('/expenses', requireAuth, requirePerm('expenses.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const amount = round2(Number(b.amount) || 0);
  const category = String(b.category || '').trim();
  const description = String(b.description || '').trim();
  if (amount <= 0 || !category || !description) {
    res.status(400).json({ error: 'Category, description, and positive amount are required.' });
    return;
  }

  let receiptUrl = '';
  if (b.receipt_url) {
    try {
      receiptUrl = saveBase64Image(String(b.receipt_url), 'exp');
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid receipt image' });
      return;
    }
  }

  const method = ['cash', 'card', 'transfer', 'other'].includes(b.payment_method)
    ? b.payment_method
    : 'cash';
  const now = new Date().toISOString();
  const expenseNo = nextDocNo('expense', 'EXP');

  const created = withTransaction((tx) => {
    const info = tx
      .prepare(
        `INSERT INTO expenses
         (expense_no, category, description, amount, payment_method, expense_date, responsible_name, notes, receipt_url, user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        expenseNo,
        category,
        description,
        amount,
        method,
        String(b.expense_date || now.slice(0, 10)),
        String(b.responsible_name || req.user?.full_name || '').trim(),
        String(b.notes || '').trim(),
        receiptUrl,
        req.user?.id ?? null,
        now
      );
    const id = Number(info.lastInsertRowid);
    if (method === 'cash') {
      recordCashMovement({
        type: 'expense',
        amount,
        direction: 'out',
        description: `Expense ${expenseNo}: ${description}`,
        referenceType: 'expense',
        referenceId: id,
        userId: req.user?.id,
        userName: req.user?.full_name || '',
      });
    }
    return tx.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
  });

  logActivity(req.user, 'expenses.create', 'expense', expenseNo, `${amount} (${category})`);
  res.status(201).json(created);
});

financeReportsRouter.delete('/expenses/:id', requireAuth, requirePerm('expenses.manage'), (req, res) => {
  getDb().prepare('DELETE FROM expenses WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ==================== DASHBOARD (100% REAL SQL DATA) ====================
financeReportsRouter.get('/dashboard', requireAuth, (_req, res) => {
  const db = getDb();
  const today = new Date().toISOString().slice(0, 10);
  const monthPrefix = today.slice(0, 7);

  const totalSales = (
    db.prepare("SELECT COALESCE(SUM(total), 0) AS v FROM sales WHERE status != 'cancelled'").get() as { v: number }
  ).v;
  const todaySales = (
    db
      .prepare("SELECT COALESCE(SUM(total), 0) AS v FROM sales WHERE status != 'cancelled' AND substr(created_at, 1, 10) = ?")
      .get(today) as { v: number }
  ).v;
  const monthlySales = (
    db
      .prepare("SELECT COALESCE(SUM(total), 0) AS v FROM sales WHERE status != 'cancelled' AND substr(created_at, 1, 7) = ?")
      .get(monthPrefix) as { v: number }
  ).v;

  // Gross profit from sales = (net sold revenue - COGS) + repair revenue - repair parts cost
  const salesProfitRow = db
    .prepare(
      `SELECT COALESCE(SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0) - si.cost_price)), 0) AS gp
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.status != 'cancelled'`
    )
    .get() as { gp: number };
  const repairProfitRow = db
    .prepare(
      "SELECT COALESCE(SUM(total_price), 0) AS rev, COALESCE(SUM(parts_cost), 0) AS cost FROM repairs WHERE status != 'cancelled'"
    )
    .get() as { rev: number; cost: number };
  const totalExpenses = (
    db.prepare('SELECT COALESCE(SUM(amount), 0) AS v FROM expenses').get() as { v: number }
  ).v;

  const totalProfit = round2((salesProfitRow.gp || 0) + (repairProfitRow.rev || 0) - (repairProfitRow.cost || 0));
  const netProfit = round2(totalProfit - totalExpenses);

  const openCash = db
    .prepare("SELECT expected_cash FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1")
    .get() as { expected_cash: number } | undefined;
  const cashBalance = openCash ? round2(openCash.expected_cash) : 0;

  const customerDebts = round2(
    ((
      db.prepare("SELECT COALESCE(SUM(remaining_balance), 0) AS v FROM sales WHERE status != 'cancelled'").get() as { v: number }
    ).v || 0) +
      ((
        db.prepare("SELECT COALESCE(SUM(remaining_balance), 0) AS v FROM repairs WHERE status != 'cancelled'").get() as { v: number }
      ).v || 0)
  );
  const supplierDebts = round2(
    (
      db.prepare("SELECT COALESCE(SUM(remaining_balance), 0) AS v FROM purchases WHERE status != 'cancelled'").get() as { v: number }
    ).v || 0
  );

  const prodVal = (
    db.prepare("SELECT COALESCE(SUM(quantity * purchase_price), 0) AS v FROM products WHERE status = 'active'").get() as { v: number }
  ).v;
  const partVal = (
    db.prepare('SELECT COALESCE(SUM((available_qty + reserved_qty) * purchase_price), 0) AS v FROM spare_parts').get() as { v: number }
  ).v;
  const inventoryValue = round2((prodVal || 0) + (partVal || 0));

  const lowStockProducts = db
    .prepare("SELECT id, name, sku, quantity, min_stock FROM products WHERE status = 'active' AND quantity > 0 AND quantity <= min_stock ORDER BY quantity ASC LIMIT 10")
    .all();
  const outOfStockProducts = db
    .prepare("SELECT id, name, sku, quantity, min_stock FROM products WHERE status = 'active' AND quantity <= 0 ORDER BY id DESC LIMIT 10")
    .all();
  const lowStockParts = db
    .prepare('SELECT id, name, sku, available_qty, min_stock FROM spare_parts WHERE available_qty <= min_stock ORDER BY available_qty ASC LIMIT 10')
    .all();

  const pendingRepairs = (
    db.prepare("SELECT COUNT(*) AS c FROM repairs WHERE status NOT IN ('delivered','cancelled')").get() as { c: number }
  ).c;
  const completedRepairs = (
    db.prepare("SELECT COUNT(*) AS c FROM repairs WHERE status IN ('ready','delivered')").get() as { c: number }
  ).c;

  // Last 14 days sales & profit chart
  const chartDays: Array<{ date: string; sales: number; repairs: number; expenses: number; profit: number }> = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const ds = (
      db
        .prepare("SELECT COALESCE(SUM(total), 0) AS v FROM sales WHERE status != 'cancelled' AND substr(created_at, 1, 10) = ?")
        .get(key) as { v: number }
    ).v;
    const dgp = (
      db
        .prepare(
          `SELECT COALESCE(SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0) - si.cost_price)), 0) AS v
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
           WHERE s.status != 'cancelled' AND substr(s.created_at, 1, 10) = ?`
        )
        .get(key) as { v: number }
    ).v;
    const dr = (
      db
        .prepare("SELECT COALESCE(SUM(total_price), 0) AS rev, COALESCE(SUM(parts_cost), 0) AS cost FROM repairs WHERE status != 'cancelled' AND substr(created_at, 1, 10) = ?")
        .get(key) as { rev: number; cost: number }
    );
    const de = (
      db.prepare('SELECT COALESCE(SUM(amount), 0) AS v FROM expenses WHERE expense_date = ?').get(key) as { v: number }
    ).v;
    chartDays.push({
      date: key.slice(5),
      sales: round2(ds),
      repairs: round2(dr.rev),
      expenses: round2(de),
      profit: round2(dgp + dr.rev - dr.cost - de),
    });
  }

  res.json({
    kpis: {
      totalSales: round2(totalSales),
      todaySales: round2(todaySales),
      monthlySales: round2(monthlySales),
      totalProfit,
      netProfit,
      totalExpenses: round2(totalExpenses),
      cashBalance,
      hasOpenCashSession: Boolean(openCash),
      customerDebts,
      supplierDebts,
      inventoryValue,
      lowStockCount: (db.prepare("SELECT COUNT(*) AS c FROM products WHERE status='active' AND quantity > 0 AND quantity <= min_stock").get() as { c: number }).c,
      outOfStockCount: (db.prepare("SELECT COUNT(*) AS c FROM products WHERE status='active' AND quantity <= 0").get() as { c: number }).c,
      lowPartsCount: (db.prepare('SELECT COUNT(*) AS c FROM spare_parts WHERE available_qty <= min_stock').get() as { c: number }).c,
      pendingRepairs,
      completedRepairs,
    },
    chart: chartDays,
    recentSales: db.prepare('SELECT id, invoice_no, customer_name, total, paid_amount, remaining_balance, payment_status, status, created_at FROM sales ORDER BY id DESC LIMIT 6').all(),
    recentPurchases: db.prepare('SELECT id, invoice_no, supplier_name, total, payment_status, purchase_date FROM purchases ORDER BY id DESC LIMIT 6').all(),
    recentRepairs: db.prepare('SELECT id, ticket_no, customer_name, brand, model, status, total_price, created_at FROM repairs ORDER BY id DESC LIMIT 6').all(),
    alerts: {
      lowStockProducts,
      outOfStockProducts,
      lowStockParts,
    },
  });
});

// ==================== COMPREHENSIVE REPORTS ====================
financeReportsRouter.get('/reports', requireAuth, requirePerm('reports.view'), (req, res) => {
  const db = getDb();
  const from = String(req.query.from || '2000-01-01');
  const to = String(req.query.to || '2099-12-31');

  const salesSummary = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS revenue, COALESCE(SUM(paid_amount), 0) AS collected,
              COALESCE(SUM(remaining_balance), 0) AS credit, COALESCE(SUM(sale_discount + item_discount_total), 0) AS discounts,
              COALESCE(SUM(tax_amount), 0) AS taxes
       FROM sales WHERE status != 'cancelled' AND substr(created_at, 1, 10) BETWEEN ? AND ?`
    )
    .get(from, to) as Record<string, number>;

  const cogsRow = db
    .prepare(
      `SELECT COALESCE(SUM((si.quantity - si.returned_qty) * si.cost_price), 0) AS cogs,
              COALESCE(SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0))), 0) AS net_sales
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.status != 'cancelled' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?`
    )
    .get(from, to) as { cogs: number; net_sales: number };

  const repairSummary = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(total_price), 0) AS revenue, COALESCE(SUM(parts_cost), 0) AS parts_cost,
              COALESCE(SUM(labor_cost), 0) AS labor_revenue, COALESCE(SUM(paid_amount), 0) AS collected
       FROM repairs WHERE status != 'cancelled' AND substr(created_at, 1, 10) BETWEEN ? AND ?`
    )
    .get(from, to) as Record<string, number>;

  const returnsTotal = (
    db
      .prepare("SELECT COALESCE(SUM(total_refund), 0) AS v FROM returns WHERE substr(created_at, 1, 10) BETWEEN ? AND ?")
      .get(from, to) as { v: number }
  ).v;

  const expensesTotal = (
    db
      .prepare('SELECT COALESCE(SUM(amount), 0) AS v FROM expenses WHERE expense_date BETWEEN ? AND ?')
      .get(from, to) as { v: number }
  ).v;

  const purchasesSummary = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(paid_amount), 0) AS paid,
              COALESCE(SUM(remaining_balance), 0) AS remaining
       FROM purchases WHERE status != 'cancelled' AND purchase_date BETWEEN ? AND ?`
    )
    .get(from, to) as Record<string, number>;

  const bestSellers = db
    .prepare(
      `SELECT si.product_id, si.product_name, si.sku,
              SUM(si.quantity - si.returned_qty) AS qty_sold,
              ROUND(SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0))), 2) AS revenue,
              ROUND(SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0) - si.cost_price)), 2) AS profit
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.status != 'cancelled' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?
       GROUP BY si.product_id
       ORDER BY qty_sold DESC LIMIT 20`
    )
    .all(from, to);

  const slowMovers = db
    .prepare(
      `SELECT p.id, p.name, p.sku, p.quantity, p.purchase_price, p.selling_price,
              COALESCE((SELECT SUM(si.quantity - si.returned_qty) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.product_id = p.id AND s.status != 'cancelled' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?), 0) AS qty_sold
       FROM products p WHERE p.status = 'active' AND p.quantity > 0
       ORDER BY qty_sold ASC, p.quantity DESC LIMIT 20`
    )
    .all(from, to);

  const techPerformance = db
    .prepare(
      `SELECT COALESCE(NULLIF(technician_name, ''), 'Unassigned') AS technician,
              COUNT(*) AS tickets,
              SUM(CASE WHEN status IN ('ready','delivered') THEN 1 ELSE 0 END) AS completed,
              ROUND(SUM(total_price), 2) AS revenue,
              ROUND(SUM(total_price - parts_cost), 2) AS profit
       FROM repairs WHERE status != 'cancelled' AND substr(created_at, 1, 10) BETWEEN ? AND ?
       GROUP BY technician ORDER BY revenue DESC`
    )
    .all(from, to);

  const employeeSales = db
    .prepare(
      `SELECT COALESCE(NULLIF(cashier_name, ''), 'Unknown') AS employee,
              COUNT(*) AS sales_count, ROUND(SUM(total), 2) AS revenue
       FROM sales WHERE status != 'cancelled' AND substr(created_at, 1, 10) BETWEEN ? AND ?
       GROUP BY employee ORDER BY revenue DESC`
    )
    .all(from, to);

  const expensesByCategory = db
    .prepare(
      'SELECT category, COUNT(*) AS count, ROUND(SUM(amount), 2) AS total FROM expenses WHERE expense_date BETWEEN ? AND ? GROUP BY category ORDER BY total DESC'
    )
    .all(from, to);

  const dailyBreakdown = db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS count, ROUND(SUM(total), 2) AS total
       FROM sales WHERE status != 'cancelled' AND substr(created_at, 1, 10) BETWEEN ? AND ?
       GROUP BY day ORDER BY day DESC LIMIT 60`
    )
    .all(from, to);

  const grossProfit = round2((cogsRow.net_sales - cogsRow.cogs) + (repairSummary.revenue - repairSummary.parts_cost));
  const netProfit = round2(grossProfit - expensesTotal);

  const inventoryValuation = {
    productsQty: (db.prepare("SELECT COALESCE(SUM(quantity), 0) AS v FROM products WHERE status='active'").get() as { v: number }).v,
    productsCostValue: round2((db.prepare("SELECT COALESCE(SUM(quantity * purchase_price), 0) AS v FROM products WHERE status='active'").get() as { v: number }).v),
    productsRetailValue: round2((db.prepare("SELECT COALESCE(SUM(quantity * selling_price), 0) AS v FROM products WHERE status='active'").get() as { v: number }).v),
    sparePartsCostValue: round2((db.prepare('SELECT COALESCE(SUM((available_qty + reserved_qty) * purchase_price), 0) AS v FROM spare_parts').get() as { v: number }).v),
  };

  res.json({
    range: { from, to },
    salesSummary,
    repairSummary,
    purchasesSummary,
    profit: {
      netSales: round2(cogsRow.net_sales),
      cogs: round2(cogsRow.cogs),
      returnsTotal: round2(returnsTotal),
      repairRevenue: round2(repairSummary.revenue),
      repairPartsCost: round2(repairSummary.parts_cost),
      grossProfit,
      expensesTotal: round2(expensesTotal),
      netProfit,
    },
    inventoryValuation,
    bestSellers,
    slowMovers,
    techPerformance,
    employeeSales,
    expensesByCategory,
    dailyBreakdown,
  });
});
