// penny — 零依賴：Node 內建 http + node:sqlite
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'expense.db');
const APP_PASSWORD = process.env.APP_PASSWORD || ''; // 設定後啟用 Basic Auth（帳號任意）
const PUBLIC_DIR = path.join(__dirname, 'public');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);

// ---------- schema ----------
// 版本 0：最初的資料表。之後的變更一律寫成 MIGRATIONS，靠 PRAGMA user_version 記錄目前版本。
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS categories (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL UNIQUE,
    color      TEXT NOT NULL DEFAULT '#888888',
    sort_order INTEGER NOT NULL DEFAULT 0,
    archived   INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS recurring (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    amount       INTEGER NOT NULL,
    category_id  INTEGER NOT NULL REFERENCES categories(id),
    day_of_month INTEGER NOT NULL DEFAULT 1,
    active       INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS expenses (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    date         TEXT NOT NULL,              -- YYYY-MM-DD
    amount       INTEGER NOT NULL,           -- 整數金額（幣別見 settings.currency）；有細項時 = 細項加總
    category_id  INTEGER NOT NULL REFERENCES categories(id),  -- 一律是大項
    note         TEXT NOT NULL DEFAULT '',
    recurring_id INTEGER REFERENCES recurring(id) ON DELETE SET NULL,
    created_at   TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
`);

if (db.prepare('SELECT COUNT(*) AS n FROM categories').get().n === 0) {
  const ins = db.prepare('INSERT INTO categories (name, color, sort_order) VALUES (?, ?, ?)');
  [
    ['房租/房貸', '#8b9cf7'], ['水電瓦斯', '#6cc6e6'], ['電信網路', '#5ed3b4'],
    ['餐飲', '#ffb36b'], ['交通', '#9ad672'], ['日用品', '#c49af2'],
    ['保險', '#ff8f9c'], ['訂閱服務', '#f7a3d0'], ['醫療', '#ffd166'], ['其他', '#b0b8c4'],
  ].forEach(([n, c], i) => ins.run(n, c, i));
}

const DEFAULT_SUBCATEGORIES = {
  '房租/房貸': ['房租', '管理費', '水費', '電費', '瓦斯'],
  '水電瓦斯': ['水費', '電費', '瓦斯'],
  '電信網路': ['手機', '網路'],
  '餐飲': ['早餐', '午餐', '晚餐', '飲料', '外送'],
  '交通': ['捷運/公車', '加油', '停車', '計程車'],
  '日用品': ['超市', '藥妝'],
  '保險': ['壽險', '醫療險', '車險'],
  '訂閱服務': ['影音', '音樂', '雲端'],
  '醫療': ['看診', '藥品'],
};

const MIGRATIONS = [
  // v1：子分類（categories.parent_id）+ 支出 / 固定開銷的細項
  () => {
    db.exec(`
      CREATE TABLE categories_new (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        color      TEXT NOT NULL DEFAULT '#888888',
        sort_order INTEGER NOT NULL DEFAULT 0,
        archived   INTEGER NOT NULL DEFAULT 0,
        parent_id  INTEGER REFERENCES categories(id)
      );
      INSERT INTO categories_new (id, name, color, sort_order, archived)
        SELECT id, name, color, sort_order, archived FROM categories;
      DROP TABLE categories;
      ALTER TABLE categories_new RENAME TO categories;
      CREATE UNIQUE INDEX idx_categories_name ON categories(COALESCE(parent_id, 0), name);
      CREATE INDEX idx_categories_parent ON categories(parent_id);

      CREATE TABLE expense_items (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        expense_id  INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
        category_id INTEGER NOT NULL REFERENCES categories(id),
        amount      INTEGER NOT NULL
      );
      CREATE INDEX idx_expense_items_expense ON expense_items(expense_id);

      CREATE TABLE recurring_items (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        recurring_id INTEGER NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
        category_id  INTEGER NOT NULL REFERENCES categories(id),
        amount       INTEGER NOT NULL
      );
      CREATE INDEX idx_recurring_items_recurring ON recurring_items(recurring_id);
    `);
    const parent = db.prepare('SELECT id, color FROM categories WHERE name = ? AND parent_id IS NULL');
    const ins = db.prepare('INSERT OR IGNORE INTO categories (name, color, sort_order, parent_id) VALUES (?, ?, ?, ?)');
    for (const [pName, subs] of Object.entries(DEFAULT_SUBCATEGORIES)) {
      const p = parent.get(pName);
      if (p) subs.forEach((s, i) => ins.run(s, p.color, i, p.id));
    }
  },

  // v2：設定（幣別，預設日圓）+「寵物」大項 +「房租/房貸 › 手續費」
  () => {
    db.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO settings (key, value) VALUES ('currency', 'JPY');
    `);
    const parent = db.prepare('SELECT id, color, sort_order FROM categories WHERE name = ? AND parent_id IS NULL');
    const insSub = db.prepare(`INSERT OR IGNORE INTO categories (name, color, sort_order, parent_id)
      VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM categories WHERE parent_id = ?), ?)`);

    if (!parent.get('寵物')) {
      // 放在「其他」前面
      const other = parent.get('其他');
      const order = other ? other.sort_order : db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM categories WHERE parent_id IS NULL').get().n;
      if (other) db.prepare('UPDATE categories SET sort_order = sort_order + 1 WHERE parent_id IS NULL AND sort_order >= ?').run(order);
      db.prepare('INSERT INTO categories (name, color, sort_order) VALUES (?, ?, ?)').run('寵物', '#d4a373', order);
    }
    const pet = parent.get('寵物');
    ['飼料', '貓砂', '零食', '保健', '醫療', '用品'].forEach((s) => insSub.run(s, pet.color, pet.id, pet.id));

    const rent = parent.get('房租/房貸');
    if (rent) insSub.run('手續費', rent.color, rent.id, rent.id);
  },

  // v3：每筆支出 / 固定開銷各自記錄幣別（既有資料視為日圓）；拿掉韓元
  () => {
    db.exec(`
      ALTER TABLE expenses ADD COLUMN currency TEXT NOT NULL DEFAULT 'JPY';
      ALTER TABLE recurring ADD COLUMN currency TEXT NOT NULL DEFAULT 'JPY';
      CREATE INDEX idx_expenses_currency_date ON expenses(currency, date);
      UPDATE settings SET value = 'JPY' WHERE key = 'currency' AND value NOT IN ('JPY', 'TWD');
    `);
  },
];

const CURRENCIES = ['JPY', 'TWD'];
function parseCurrency(v) {
  const c = v === undefined || v === null || v === '' ? 'JPY' : String(v);
  if (!CURRENCIES.includes(c)) bad('不支援的幣別');
  return c;
}

function migrate() {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  if (current >= MIGRATIONS.length) return;
  // 升級前先備份（有資料才需要）
  if (db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n > 0) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const backup = `${DB_PATH}.bak-v${current}-${stamp}`;
    db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
    console.log(`資料庫備份：${backup}`);
  }
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    for (let v = current; v < MIGRATIONS.length; v++) {
      db.exec('BEGIN');
      try {
        MIGRATIONS[v]();
        db.exec(`PRAGMA user_version = ${v + 1}`);
        db.exec('COMMIT');
        console.log(`資料庫已升級到 v${v + 1}`);
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
    const bad = db.prepare('PRAGMA foreign_key_check').all();
    if (bad.length) throw new Error('foreign key check failed: ' + JSON.stringify(bad));
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}
migrate();

// ---------- helpers ----------
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}
const bad = (msg) => { throw new HttpError(400, msg); };
const notFound = () => { throw new HttpError(404, 'not found'); };

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function monthRange(month) {
  if (!MONTH_RE.test(month)) bad('month 格式需為 YYYY-MM');
  return [`${month}-01`, `${month}-31`];
}
function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}
function parseAmount(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) bad('金額需為正數');
  return Math.round(n);
}
const getCategory = db.prepare('SELECT * FROM categories WHERE id = ?');

// 支出 / 固定開銷的分類一律是大項
function parseTopCategory(v) {
  const c = getCategory.get(Number(v));
  if (!c) bad('分類不存在');
  if (c.parent_id !== null) bad('請選擇大項分類');
  return c.id;
}

// 細項：分類必須是該大項底下的子分類
function parseItems(items, parentId) {
  if (items === undefined || items === null) return [];
  if (!Array.isArray(items)) bad('items 格式錯誤');
  return items.map((it) => {
    const c = getCategory.get(Number(it.category_id));
    if (!c || c.parent_id !== parentId) bad('細項必須是所選大項底下的子分類');
    return { category_id: c.id, amount: parseAmount(it.amount) };
  });
}

// 共用：主檔欄位 + 細項 → 總額
function withItems(body) {
  const category_id = parseTopCategory(body.category_id);
  const items = parseItems(body.items, category_id);
  const amount = items.length ? items.reduce((s, i) => s + i.amount, 0) : parseAmount(body.amount);
  return { category_id, items, amount };
}

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1e6) throw new HttpError(413, 'payload too large');
  }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { bad('JSON 格式錯誤'); }
}

function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': typeof data === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '(\\d+)')) + '$');
  routes.push({ method, re, keys, handler });
};

// 分類（大項 + 子分類，parent_id 區分）
route('GET', '/api/categories', () =>
  db.prepare('SELECT * FROM categories ORDER BY archived, sort_order, id').all());

route('POST', '/api/categories', ({ body }) => {
  const name = String(body.name || '').trim() || bad('請輸入分類名稱');
  let parentId = null;
  let color = body.color || '#888888';
  if (body.parent_id) {
    const p = getCategory.get(Number(body.parent_id));
    if (!p || p.parent_id !== null) bad('只能在大項底下新增子分類');
    parentId = p.id;
    color = p.color;
  }
  const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM categories WHERE parent_id IS ?').get(parentId).m;
  try {
    const r = db.prepare('INSERT INTO categories (name, color, sort_order, parent_id) VALUES (?, ?, ?, ?)')
      .run(name, color, max + 1, parentId);
    return { id: Number(r.lastInsertRowid) };
  } catch { bad('分類名稱重複'); }
});

route('PUT', '/api/categories/:id', ({ params, body }) => {
  const cur = getCategory.get(params.id) || notFound();
  const color = body.color ?? cur.color;
  try {
    tx(() => {
      db.prepare('UPDATE categories SET name = ?, color = ?, sort_order = ?, archived = ? WHERE id = ?').run(
        String(body.name ?? cur.name).trim() || cur.name,
        color,
        Number(body.sort_order ?? cur.sort_order),
        body.archived === undefined ? cur.archived : (body.archived ? 1 : 0),
        params.id,
      );
      // 子分類跟著大項的顏色
      if (cur.parent_id === null) db.prepare('UPDATE categories SET color = ? WHERE parent_id = ?').run(color, params.id);
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    bad('分類名稱重複');
  }
  return { ok: true };
});

route('DELETE', '/api/categories/:id', ({ params }) => {
  const cur = getCategory.get(params.id) || notFound();
  const ids = [cur.id, ...db.prepare('SELECT id FROM categories WHERE parent_id = ?').all(cur.id).map((r) => r.id)];
  const marks = ids.map(() => '?').join(',');
  const used = db.prepare(`SELECT
      (SELECT COUNT(*) FROM expenses WHERE category_id IN (${marks})) +
      (SELECT COUNT(*) FROM expense_items WHERE category_id IN (${marks})) +
      (SELECT COUNT(*) FROM recurring WHERE category_id IN (${marks})) +
      (SELECT COUNT(*) FROM recurring_items WHERE category_id IN (${marks})) AS n`).get(...ids, ...ids, ...ids, ...ids).n;
  if (used > 0) {
    db.prepare('UPDATE categories SET archived = 1 WHERE id = ?').run(cur.id);
    return { ok: true, archived: true };
  }
  tx(() => {
    db.prepare('DELETE FROM categories WHERE parent_id = ?').run(cur.id);
    db.prepare('DELETE FROM categories WHERE id = ?').run(cur.id);
  });
  return { ok: true };
});

// 設定
const getSetting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
route('GET', '/api/settings', () => ({ currency: getSetting('currency') || 'JPY', currencies: CURRENCIES }));
route('PUT', '/api/settings', ({ body }) => {
  if (body.currency !== undefined) {
    if (!CURRENCIES.includes(body.currency)) bad('不支援的幣別');
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('currency', body.currency);
  }
  return { ok: true };
});

// 支出
function attachItems(rows, table, fk) {
  if (!rows.length) return rows;
  const items = db.prepare(`
    SELECT i.${fk} AS owner, i.category_id, i.amount, c.name AS category_name
    FROM ${table} i JOIN categories c ON c.id = i.category_id
    WHERE i.${fk} IN (${rows.map(() => '?').join(',')})
    ORDER BY i.id`).all(...rows.map((r) => r.id));
  const by = {};
  for (const it of items) (by[it.owner] ||= []).push({ category_id: it.category_id, category_name: it.category_name, amount: it.amount });
  return rows.map((r) => ({ ...r, items: by[r.id] || [] }));
}

route('GET', '/api/expenses', ({ query }) => {
  const [from, to] = monthRange(query.get('month') || currentMonth());
  const rows = db.prepare(`
    SELECT e.*, c.name AS category_name, c.color AS category_color
    FROM expenses e JOIN categories c ON c.id = e.category_id
    WHERE e.date BETWEEN ? AND ?
    ORDER BY e.date DESC, e.id DESC`).all(from, to);
  return attachItems(rows, 'expense_items', 'expense_id');
});

function expenseFields(body) {
  const date = String(body.date || '');
  if (!DATE_RE.test(date)) bad('日期格式需為 YYYY-MM-DD');
  return { date, note: String(body.note || '').trim(), currency: parseCurrency(body.currency), ...withItems(body) };
}
const insItem = db.prepare('INSERT INTO expense_items (expense_id, category_id, amount) VALUES (?, ?, ?)');

route('POST', '/api/expenses', ({ body }) => {
  const f = expenseFields(body);
  return tx(() => {
    const r = db.prepare('INSERT INTO expenses (date, amount, currency, category_id, note) VALUES (?, ?, ?, ?, ?)')
      .run(f.date, f.amount, f.currency, f.category_id, f.note);
    const id = Number(r.lastInsertRowid);
    f.items.forEach((it) => insItem.run(id, it.category_id, it.amount));
    return { id };
  });
});

route('PUT', '/api/expenses/:id', ({ params, body }) => {
  const f = expenseFields(body);
  tx(() => {
    const r = db.prepare('UPDATE expenses SET date = ?, amount = ?, currency = ?, category_id = ?, note = ? WHERE id = ?')
      .run(f.date, f.amount, f.currency, f.category_id, f.note, params.id);
    if (r.changes === 0) notFound();
    db.prepare('DELETE FROM expense_items WHERE expense_id = ?').run(params.id);
    f.items.forEach((it) => insItem.run(params.id, it.category_id, it.amount));
  });
  return { ok: true };
});

route('DELETE', '/api/expenses/:id', ({ params }) => {
  db.prepare('DELETE FROM expenses WHERE id = ?').run(params.id);
  return { ok: true };
});

// 月統計：大項各自統計（整筆金額算在大項），children 是大項底下的細項拆分
// 不同幣別不相加：total / byCategory 只算 currency 參數指定的幣別，currencies 是當月各幣別的合計
route('GET', '/api/summary', ({ query }) => {
  const month = query.get('month') || currentMonth();
  const cur = parseCurrency(query.get('currency'));
  const [from, to] = monthRange(month);
  const [pFrom, pTo] = monthRange(shiftMonth(month, -1));
  const currencies = Object.fromEntries(CURRENCIES.map((c) => [c, { total: 0, count: 0 }]));
  for (const r of db.prepare(`SELECT currency, SUM(amount) AS t, COUNT(*) AS n FROM expenses
      WHERE date BETWEEN ? AND ? GROUP BY currency`).all(from, to)) {
    if (currencies[r.currency]) currencies[r.currency] = { total: r.t, count: r.n };
  }
  const total = { t: currencies[cur].total, n: currencies[cur].count };
  const prev = db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM expenses WHERE currency = ? AND date BETWEEN ? AND ?').get(cur, pFrom, pTo);
  const byCategory = db.prepare(`
    SELECT c.id, c.name, c.color, SUM(e.amount) AS total, COUNT(*) AS count
    FROM expenses e JOIN categories c ON c.id = e.category_id
    WHERE e.currency = ? AND e.date BETWEEN ? AND ?
    GROUP BY c.id ORDER BY total DESC`).all(cur, from, to);
  const subs = db.prepare(`
    SELECT e.category_id AS parent, c.id, c.name, SUM(i.amount) AS total
    FROM expense_items i
    JOIN expenses e ON e.id = i.expense_id
    JOIN categories c ON c.id = i.category_id
    WHERE e.currency = ? AND e.date BETWEEN ? AND ?
    GROUP BY e.category_id, c.id ORDER BY total DESC`).all(cur, from, to);
  const unsplit = db.prepare(`
    SELECT e.category_id AS parent, SUM(e.amount) AS total
    FROM expenses e
    WHERE e.currency = ? AND e.date BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM expense_items i WHERE i.expense_id = e.id)
    GROUP BY e.category_id`).all(cur, from, to);
  for (const c of byCategory) {
    c.children = subs.filter((s) => s.parent === c.id).map(({ id, name, total: t }) => ({ id, name, total: t }));
    const rest = unsplit.find((u) => u.parent === c.id);
    if (rest && c.children.length) c.children.push({ id: null, name: '未分細項', total: rest.total });
  }
  const pending = db.prepare(`
    SELECT COUNT(*) AS n FROM recurring r WHERE r.active = 1 AND NOT EXISTS (
      SELECT 1 FROM expenses e WHERE e.recurring_id = r.id AND e.date BETWEEN ? AND ?)`).get(from, to).n;
  return { month, currency: cur, currencies, total: total.t, count: total.n, prevTotal: prev.t, byCategory, pendingRecurring: pending };
});

// 近 N 個月趨勢
route('GET', '/api/trend', ({ query }) => {
  const end = query.get('month') || currentMonth();
  monthRange(end);
  const n = Math.min(Math.max(Number(query.get('months')) || 12, 1), 60);
  const cur = parseCurrency(query.get('currency'));
  const start = shiftMonth(end, -(n - 1));
  const rows = db.prepare(`
    SELECT substr(date,1,7) AS month, SUM(amount) AS total
    FROM expenses WHERE currency = ? AND date BETWEEN ? AND ?
    GROUP BY month`).all(cur, `${start}-01`, `${end}-31`);
  const map = Object.fromEntries(rows.map((r) => [r.month, r.total]));
  return Array.from({ length: n }, (_, i) => {
    const m = shiftMonth(start, i);
    return { month: m, total: map[m] || 0 };
  });
});

// 固定開銷（也可以有細項，例如房租繳費單 = 房租 + 管理費 + 水電）
route('GET', '/api/recurring', () => attachItems(db.prepare(`
  SELECT r.*, c.name AS category_name, c.color AS category_color
  FROM recurring r JOIN categories c ON c.id = r.category_id
  ORDER BY r.active DESC, r.day_of_month, r.id`).all(), 'recurring_items', 'recurring_id'));

function recurringFields(body) {
  const name = String(body.name || '').trim() || bad('請輸入名稱');
  const day = Number(body.day_of_month || 1);
  if (!Number.isInteger(day) || day < 1 || day > 31) bad('扣款日需為 1–31');
  return { name, day, active: body.active === false ? 0 : 1, currency: parseCurrency(body.currency), ...withItems(body) };
}
const insRecItem = db.prepare('INSERT INTO recurring_items (recurring_id, category_id, amount) VALUES (?, ?, ?)');

route('POST', '/api/recurring', ({ body }) => {
  const f = recurringFields(body);
  return tx(() => {
    const r = db.prepare('INSERT INTO recurring (name, amount, currency, category_id, day_of_month, active) VALUES (?, ?, ?, ?, ?, ?)')
      .run(f.name, f.amount, f.currency, f.category_id, f.day, f.active);
    const id = Number(r.lastInsertRowid);
    f.items.forEach((it) => insRecItem.run(id, it.category_id, it.amount));
    return { id };
  });
});

route('PUT', '/api/recurring/:id', ({ params, body }) => {
  const f = recurringFields(body);
  tx(() => {
    const r = db.prepare('UPDATE recurring SET name = ?, amount = ?, currency = ?, category_id = ?, day_of_month = ?, active = ? WHERE id = ?')
      .run(f.name, f.amount, f.currency, f.category_id, f.day, f.active, params.id);
    if (r.changes === 0) notFound();
    db.prepare('DELETE FROM recurring_items WHERE recurring_id = ?').run(params.id);
    f.items.forEach((it) => insRecItem.run(params.id, it.category_id, it.amount));
  });
  return { ok: true };
});

route('DELETE', '/api/recurring/:id', ({ params }) => {
  db.prepare('DELETE FROM recurring WHERE id = ?').run(params.id);
  return { ok: true };
});

// 把啟用中的固定開銷套用到指定月份（已套用過的會略過），細項一起複製
route('POST', '/api/recurring/apply', ({ body }) => {
  const month = body.month || currentMonth();
  const [from, to] = monthRange(month);
  const items = attachItems(db.prepare(`
    SELECT * FROM recurring r WHERE r.active = 1 AND NOT EXISTS (
      SELECT 1 FROM expenses e WHERE e.recurring_id = r.id AND e.date BETWEEN ? AND ?)`).all(from, to),
  'recurring_items', 'recurring_id');
  const ins = db.prepare('INSERT INTO expenses (date, amount, currency, category_id, note, recurring_id) VALUES (?, ?, ?, ?, ?, ?)');
  const last = daysInMonth(month);
  tx(() => {
    for (const r of items) {
      const day = String(Math.min(r.day_of_month, last)).padStart(2, '0');
      const id = Number(ins.run(`${month}-${day}`, r.amount, r.currency, r.category_id, r.name, r.id).lastInsertRowid);
      r.items.forEach((it) => insItem.run(id, it.category_id, it.amount));
    }
  });
  return { added: items.length };
});

// CSV 匯出（全部資料）
route('GET', '/api/export.csv', ({ res }) => {
  const rows = attachItems(db.prepare(`
    SELECT e.id, e.date, c.name AS category, e.amount, e.currency, e.note
    FROM expenses e JOIN categories c ON c.id = e.category_id ORDER BY e.date, e.id`).all(), 'expense_items', 'expense_id');
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const csv = '﻿日期,分類,金額,幣別,細項,備註\n' + rows.map((r) => [
    r.date, r.category, r.amount, r.currency,
    r.items.map((i) => `${i.category_name} ${i.amount}`).join('; '),
    r.note,
  ].map(esc).join(',')).join('\n');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="penny-${new Date().toISOString().slice(0, 10)}.csv"`,
  });
  res.end(csv);
  return undefined;
});

// ---------- static files ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

// 快取策略：
// - index.html 裡的 /app.js、/style.css 會被換成帶版本號的網址（內容雜湊），檔案一改網址就變，
//   瀏覽器、手機主畫面 app、Cloudflare 都不會拿到舊檔。
// - HTML / JS / CSS / manifest 一律 no-cache（每次向伺服器確認，沒變就回 304）。
// - 圖示很少變，快取一天。
const ASSET_VERSION = crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(PUBLIC_DIR, 'app.js')))
  .update(fs.readFileSync(path.join(PUBLIC_DIR, 'style.css')))
  .digest('hex').slice(0, 10);
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
  .replace('href="/style.css"', `href="/style.css?v=${ASSET_VERSION}"`)
  .replace('src="/app.js"', `src="/app.js?v=${ASSET_VERSION}"`);

function cacheControl(ext) {
  if (['.png', '.svg'].includes(ext)) return 'public, max-age=86400';
  return 'no-cache';
}

function serveStatic(req, pathname, res) {
  const file = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'forbidden');
  const ext = path.extname(file);
  const respond = (data) => {
    const etag = '"' + crypto.createHash('sha1').update(data).digest('base64url') + '"';
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cacheControl(ext), ETag: etag };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    res.writeHead(200, headers);
    res.end(data);
  };
  if (file === path.join(PUBLIC_DIR, 'index.html')) return respond(Buffer.from(INDEX_HTML));
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found');
    respond(data);
  });
}

// ---------- server ----------
function authorized(req) {
  if (!APP_PASSWORD) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const decoded = Buffer.from(h.slice(6), 'base64').toString();
  return decoded.slice(decoded.indexOf(':') + 1) === APP_PASSWORD;
}

http.createServer(async (req, res) => {
  try {
    if (req.url === '/healthz') return send(res, 200, 'ok'); // 給 Docker healthcheck 用，不需驗證
    if (!authorized(req)) {
      return send(res, 401, 'unauthorized', { 'WWW-Authenticate': 'Basic realm="penny"' });
    }
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return serveStatic(req, decodeURIComponent(url.pathname), res);

    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, Number(m[i + 1])]));
      const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
      const result = await r.handler({ req, res, params, query: url.searchParams, body });
      if (result !== undefined) send(res, 200, result);
      return;
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    send(res, e.status || 500, { error: e.status ? e.message : 'server error' });
  }
}).listen(PORT, () => console.log(`penny running on http://0.0.0.0:${PORT}  (db: ${DB_PATH})`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { db.close(); process.exit(0); });
