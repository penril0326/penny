// 簡易記帳 App — 零依賴：Node 內建 http + node:sqlite
import http from 'node:http';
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
    amount       INTEGER NOT NULL,           -- 新台幣，整數元
    category_id  INTEGER NOT NULL REFERENCES categories(id),
    note         TEXT NOT NULL DEFAULT '',
    recurring_id INTEGER REFERENCES recurring(id) ON DELETE SET NULL,
    created_at   TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
`);

// 第一次啟動時建立預設分類
if (db.prepare('SELECT COUNT(*) AS n FROM categories').get().n === 0) {
  const ins = db.prepare('INSERT INTO categories (name, color, sort_order) VALUES (?, ?, ?)');
  [
    ['房租/房貸', '#6366f1'], ['水電瓦斯', '#0ea5e9'], ['電信網路', '#14b8a6'],
    ['餐飲', '#f59e0b'], ['交通', '#22c55e'], ['日用品', '#a855f7'],
    ['保險', '#ef4444'], ['訂閱服務', '#ec4899'], ['醫療', '#f97316'], ['其他', '#64748b'],
  ].forEach(([n, c], i) => ins.run(n, c, i));
}

// ---------- helpers ----------
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}
const bad = (msg) => { throw new HttpError(400, msg); };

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
function parseCategory(v) {
  const id = Number(v);
  if (!db.prepare('SELECT 1 FROM categories WHERE id = ?').get(id)) bad('分類不存在');
  return id;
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

// 分類
route('GET', '/api/categories', () =>
  db.prepare('SELECT * FROM categories ORDER BY archived, sort_order, id').all());

route('POST', '/api/categories', ({ body }) => {
  const name = String(body.name || '').trim() || bad('請輸入分類名稱');
  const max = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories').get().m;
  try {
    const r = db.prepare('INSERT INTO categories (name, color, sort_order) VALUES (?, ?, ?)')
      .run(name, body.color || '#888888', max + 1);
    return { id: Number(r.lastInsertRowid) };
  } catch { bad('分類名稱重複'); }
});

route('PUT', '/api/categories/:id', ({ params, body }) => {
  const cur = db.prepare('SELECT * FROM categories WHERE id = ?').get(params.id)
    || (() => { throw new HttpError(404, 'not found'); })();
  try {
    db.prepare('UPDATE categories SET name = ?, color = ?, sort_order = ?, archived = ? WHERE id = ?').run(
      String(body.name ?? cur.name).trim() || cur.name,
      body.color ?? cur.color,
      Number(body.sort_order ?? cur.sort_order),
      body.archived === undefined ? cur.archived : (body.archived ? 1 : 0),
      params.id,
    );
  } catch { bad('分類名稱重複'); }
  return { ok: true };
});

route('DELETE', '/api/categories/:id', ({ params }) => {
  const used = db.prepare(`SELECT
      (SELECT COUNT(*) FROM expenses WHERE category_id = ?) +
      (SELECT COUNT(*) FROM recurring WHERE category_id = ?) AS n`).get(params.id, params.id).n;
  if (used > 0) {
    db.prepare('UPDATE categories SET archived = 1 WHERE id = ?').run(params.id);
    return { ok: true, archived: true };
  }
  db.prepare('DELETE FROM categories WHERE id = ?').run(params.id);
  return { ok: true };
});

// 支出
route('GET', '/api/expenses', ({ query }) => {
  const [from, to] = monthRange(query.get('month') || currentMonth());
  return db.prepare(`
    SELECT e.*, c.name AS category_name, c.color AS category_color
    FROM expenses e JOIN categories c ON c.id = e.category_id
    WHERE e.date BETWEEN ? AND ?
    ORDER BY e.date DESC, e.id DESC`).all(from, to);
});

function expenseFields(body) {
  const date = String(body.date || '');
  if (!DATE_RE.test(date)) bad('日期格式需為 YYYY-MM-DD');
  return [date, parseAmount(body.amount), parseCategory(body.category_id), String(body.note || '').trim()];
}

route('POST', '/api/expenses', ({ body }) => {
  const r = db.prepare('INSERT INTO expenses (date, amount, category_id, note) VALUES (?, ?, ?, ?)')
    .run(...expenseFields(body));
  return { id: Number(r.lastInsertRowid) };
});

route('PUT', '/api/expenses/:id', ({ params, body }) => {
  const r = db.prepare('UPDATE expenses SET date = ?, amount = ?, category_id = ?, note = ? WHERE id = ?')
    .run(...expenseFields(body), params.id);
  if (r.changes === 0) throw new HttpError(404, 'not found');
  return { ok: true };
});

route('DELETE', '/api/expenses/:id', ({ params }) => {
  db.prepare('DELETE FROM expenses WHERE id = ?').run(params.id);
  return { ok: true };
});

// 月統計
route('GET', '/api/summary', ({ query }) => {
  const month = query.get('month') || currentMonth();
  const [from, to] = monthRange(month);
  const [pFrom, pTo] = monthRange(shiftMonth(month, -1));
  const total = db.prepare('SELECT COALESCE(SUM(amount),0) AS t, COUNT(*) AS n FROM expenses WHERE date BETWEEN ? AND ?').get(from, to);
  const prev = db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM expenses WHERE date BETWEEN ? AND ?').get(pFrom, pTo);
  const byCategory = db.prepare(`
    SELECT c.id, c.name, c.color, SUM(e.amount) AS total, COUNT(*) AS count
    FROM expenses e JOIN categories c ON c.id = e.category_id
    WHERE e.date BETWEEN ? AND ?
    GROUP BY c.id ORDER BY total DESC`).all(from, to);
  const pending = db.prepare(`
    SELECT COUNT(*) AS n FROM recurring r WHERE r.active = 1 AND NOT EXISTS (
      SELECT 1 FROM expenses e WHERE e.recurring_id = r.id AND e.date BETWEEN ? AND ?)`).get(from, to).n;
  return { month, total: total.t, count: total.n, prevTotal: prev.t, byCategory, pendingRecurring: pending };
});

// 近 N 個月趨勢
route('GET', '/api/trend', ({ query }) => {
  const end = query.get('month') || currentMonth();
  const n = Math.min(Math.max(Number(query.get('months')) || 12, 1), 60);
  const start = shiftMonth(end, -(n - 1));
  const rows = db.prepare(`
    SELECT substr(date,1,7) AS month, SUM(amount) AS total
    FROM expenses WHERE date BETWEEN ? AND ?
    GROUP BY month`).all(`${start}-01`, `${end}-31`);
  const map = Object.fromEntries(rows.map((r) => [r.month, r.total]));
  return Array.from({ length: n }, (_, i) => {
    const m = shiftMonth(start, i);
    return { month: m, total: map[m] || 0 };
  });
});

// 固定開銷
route('GET', '/api/recurring', () => db.prepare(`
  SELECT r.*, c.name AS category_name, c.color AS category_color
  FROM recurring r JOIN categories c ON c.id = r.category_id
  ORDER BY r.active DESC, r.day_of_month, r.id`).all());

function recurringFields(body) {
  const name = String(body.name || '').trim() || bad('請輸入名稱');
  const day = Number(body.day_of_month || 1);
  if (!Number.isInteger(day) || day < 1 || day > 31) bad('扣款日需為 1–31');
  return [name, parseAmount(body.amount), parseCategory(body.category_id), day, body.active === false ? 0 : 1];
}

route('POST', '/api/recurring', ({ body }) => {
  const r = db.prepare('INSERT INTO recurring (name, amount, category_id, day_of_month, active) VALUES (?, ?, ?, ?, ?)')
    .run(...recurringFields(body));
  return { id: Number(r.lastInsertRowid) };
});

route('PUT', '/api/recurring/:id', ({ params, body }) => {
  db.prepare('UPDATE recurring SET name = ?, amount = ?, category_id = ?, day_of_month = ?, active = ? WHERE id = ?')
    .run(...recurringFields(body), params.id);
  return { ok: true };
});

route('DELETE', '/api/recurring/:id', ({ params }) => {
  db.prepare('DELETE FROM recurring WHERE id = ?').run(params.id);
  return { ok: true };
});

// 把啟用中的固定開銷套用到指定月份（已套用過的會略過）
route('POST', '/api/recurring/apply', ({ body }) => {
  const month = body.month || currentMonth();
  const [from, to] = monthRange(month);
  const items = db.prepare(`
    SELECT * FROM recurring r WHERE r.active = 1 AND NOT EXISTS (
      SELECT 1 FROM expenses e WHERE e.recurring_id = r.id AND e.date BETWEEN ? AND ?)`).all(from, to);
  const ins = db.prepare('INSERT INTO expenses (date, amount, category_id, note, recurring_id) VALUES (?, ?, ?, ?, ?)');
  const last = daysInMonth(month);
  db.exec('BEGIN');
  try {
    for (const r of items) {
      const day = String(Math.min(r.day_of_month, last)).padStart(2, '0');
      ins.run(`${month}-${day}`, r.amount, r.category_id, r.name, r.id);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { added: items.length };
});

// CSV 匯出（全部資料）
route('GET', '/api/export.csv', ({ res }) => {
  const rows = db.prepare(`
    SELECT e.date, c.name AS category, e.amount, e.note
    FROM expenses e JOIN categories c ON c.id = e.category_id ORDER BY e.date, e.id`).all();
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const csv = '﻿日期,分類,金額,備註\n' + rows.map((r) => [r.date, r.category, r.amount, r.note].map(esc).join(',')).join('\n');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="expenses-${new Date().toISOString().slice(0, 10)}.csv"`,
  });
  res.end(csv);
  return undefined;
});

// ---------- static files ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function serveStatic(pathname, res) {
  const file = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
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
    if (!authorized(req)) {
      return send(res, 401, 'unauthorized', { 'WWW-Authenticate': 'Basic realm="expense"' });
    }
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return serveStatic(decodeURIComponent(url.pathname), res);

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
}).listen(PORT, () => console.log(`記帳 App running on http://0.0.0.0:${PORT}  (db: ${DB_PATH})`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { db.close(); process.exit(0); });
