'use strict';

const $ = (s, el = document) => el.querySelector(s);
const fmt = (n) => 'NT$ ' + Number(n).toLocaleString('zh-TW');
const pad = (n) => String(n).padStart(2, '0');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const today = new Date();
const state = {
  month: `${today.getFullYear()}-${pad(today.getMonth() + 1)}`,
  categories: [],
  tab: 'ledger',
};

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2000);
}

function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function monthLabel(month) {
  const [y, m] = month.split('-');
  return `${y} 年 ${Number(m)} 月`;
}

function defaultDateFor(month) {
  const cur = `${today.getFullYear()}-${pad(today.getMonth() + 1)}`;
  return month === cur ? `${cur}-${pad(today.getDate())}` : `${month}-01`;
}

// ---------- 分類 ----------
async function loadCategories() {
  state.categories = await api('/api/categories');
  const opts = state.categories
    .filter((c) => !c.archived)
    .map((c) => `<option value="${c.id}">${esc(c.name)}</option>`)
    .join('');
  document.querySelectorAll('select[name=category_id]').forEach((sel) => {
    const v = sel.value;
    sel.innerHTML = opts;
    if (v) sel.value = v;
  });
}

function renderCategoryList() {
  $('#categoryList').innerHTML = state.categories.map((c) => `
    <li class="${c.archived ? 'inactive' : ''}" data-id="${c.id}">
      <input type="color" value="${c.color}" data-act="color" aria-label="顏色" />
      <div class="main"><div class="title">${esc(c.name)}${c.archived ? '<span class="tag">已封存</span>' : ''}</div></div>
      <div class="tools">
        <button data-act="up" title="上移">↑</button>
        <button data-act="down" title="下移">↓</button>
        <button data-act="rename">改名</button>
        ${c.archived
          ? '<button data-act="restore">恢復</button>'
          : '<button data-act="delete" class="del">刪除</button>'}
      </div>
    </li>`).join('');
}

$('#categoryForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    await api('/api/categories', { method: 'POST', body: { name: f.name.value, color: f.color.value } });
    f.name.value = '';
    await loadCategories();
    renderCategoryList();
  } catch (err) { toast(err.message); }
});

$('#categoryList').addEventListener('change', async (e) => {
  if (e.target.dataset.act !== 'color') return;
  const id = e.target.closest('li').dataset.id;
  await api(`/api/categories/${id}`, { method: 'PUT', body: { color: e.target.value } });
  await loadCategories();
});

$('#categoryList').addEventListener('click', async (e) => {
  const act = e.target.dataset.act;
  if (!act || act === 'color') return;
  const id = Number(e.target.closest('li').dataset.id);
  const cat = state.categories.find((c) => c.id === id);
  try {
    if (act === 'rename') {
      const name = prompt('新名稱', cat.name);
      if (!name) return;
      await api(`/api/categories/${id}`, { method: 'PUT', body: { name } });
    } else if (act === 'delete') {
      if (!confirm(`刪除「${cat.name}」？（已有資料的分類會改為封存）`)) return;
      const r = await api(`/api/categories/${id}`, { method: 'DELETE' });
      if (r.archived) toast('此分類已有資料，已改為封存');
    } else if (act === 'restore') {
      await api(`/api/categories/${id}`, { method: 'PUT', body: { archived: false } });
    } else if (act === 'up' || act === 'down') {
      const list = state.categories.filter((c) => !!c.archived === !!cat.archived);
      const i = list.indexOf(cat);
      const j = act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      await Promise.all(list.map((c, idx) =>
        api(`/api/categories/${c.id}`, { method: 'PUT', body: { sort_order: idx } })));
    }
    await loadCategories();
    renderCategoryList();
  } catch (err) { toast(err.message); }
});

// ---------- 記帳 ----------
async function loadLedger() {
  const [summary, expenses] = await Promise.all([
    api(`/api/summary?month=${state.month}`),
    api(`/api/expenses?month=${state.month}`),
  ]);

  $('#statTotal').textContent = fmt(summary.total);
  $('#statCount').textContent = summary.count;

  const cmp = $('#statCompare');
  if (summary.prevTotal > 0) {
    const diff = summary.total - summary.prevTotal;
    const pct = Math.round((diff / summary.prevTotal) * 100);
    cmp.className = 'sub ' + (diff > 0 ? 'up' : diff < 0 ? 'down' : '');
    cmp.textContent = `較上月 ${diff >= 0 ? '+' : ''}${fmt(diff).replace('NT$ ', '')}（${pct >= 0 ? '+' : ''}${pct}%）`;
  } else {
    cmp.className = 'sub';
    cmp.textContent = '上月無資料';
  }

  const [y, m] = state.month.split('-').map(Number);
  const isCur = y === today.getFullYear() && m === today.getMonth() + 1;
  const days = isCur ? today.getDate() : new Date(y, m, 0).getDate();
  $('#statDaily').textContent = `日均 ${fmt(Math.round(summary.total / days))}`;

  $('#recurringBanner').hidden = summary.pendingRecurring === 0;
  $('#pendingCount').textContent = summary.pendingRecurring;

  const bd = $('#breakdown');
  if (!summary.byCategory.length) {
    bd.innerHTML = '<p class="muted">本月尚無支出</p>';
  } else {
    const max = summary.byCategory[0].total;
    bd.innerHTML = summary.byCategory.map((c) => `
      <div class="bar-row">
        <span>${esc(c.name)}</span>
        <div class="track"><div class="fill" style="width:${(c.total / max) * 100}%;background:${c.color}"></div></div>
        <span class="num">${fmt(c.total)}<small>${Math.round((c.total / summary.total) * 100)}%</small></span>
      </div>`).join('');
  }

  const list = $('#expenseList');
  if (!expenses.length) {
    list.innerHTML = '<li class="empty">還沒有任何紀錄</li>';
    return;
  }
  let lastDate = '';
  list.innerHTML = expenses.map((e) => {
    let head = '';
    if (e.date !== lastDate) {
      lastDate = e.date;
      const d = new Date(e.date + 'T00:00:00');
      head = `<li class="date-head">${Number(e.date.slice(5, 7))}/${Number(e.date.slice(8))}（${'日一二三四五六'[d.getDay()]}）</li>`;
    }
    return head + `
      <li data-id="${e.id}">
        <span class="dot" style="background:${e.category_color}"></span>
        <div class="main">
          <div class="title">${esc(e.note || e.category_name)}${e.recurring_id ? '<span class="tag">固定</span>' : ''}</div>
          <div class="meta">${esc(e.category_name)}</div>
        </div>
        <span class="amount">${fmt(e.amount)}</span>
        <div class="tools">
          <button data-act="edit">編輯</button>
          <button data-act="delete" class="del">刪除</button>
        </div>
      </li>`;
  }).join('');
  list._data = Object.fromEntries(expenses.map((e) => [e.id, e]));
}

function resetExpenseForm() {
  const f = $('#expenseForm');
  f.reset();
  f.id.value = '';
  f.date.value = defaultDateFor(state.month);
  $('#formTitle').textContent = '新增支出';
  $('#cancelEdit').hidden = true;
}

$('#expenseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = { date: f.date.value, amount: f.amount.value, category_id: f.category_id.value, note: f.note.value };
  try {
    if (f.id.value) await api(`/api/expenses/${f.id.value}`, { method: 'PUT', body });
    else await api('/api/expenses', { method: 'POST', body });
    toast('已儲存');
    const keepCat = f.category_id.value;
    const keepDate = f.date.value;
    resetExpenseForm();
    if (body.date.startsWith(state.month)) {
      f.date.value = keepDate;
      f.category_id.value = keepCat;
    }
    await loadLedger();
    f.amount.focus();
  } catch (err) { toast(err.message); }
});

$('#cancelEdit').addEventListener('click', resetExpenseForm);

$('#expenseList').addEventListener('click', async (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  const item = $('#expenseList')._data[e.target.closest('li').dataset.id];
  if (act === 'edit') {
    const f = $('#expenseForm');
    f.id.value = item.id;
    f.date.value = item.date;
    f.amount.value = item.amount;
    f.category_id.value = item.category_id;
    f.note.value = item.note;
    $('#formTitle').textContent = '編輯支出';
    $('#cancelEdit').hidden = false;
    f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else if (act === 'delete') {
    if (!confirm(`刪除這筆 ${fmt(item.amount)}？`)) return;
    await api(`/api/expenses/${item.id}`, { method: 'DELETE' });
    await loadLedger();
  }
});

$('#applyRecurring').addEventListener('click', async () => {
  const r = await api('/api/recurring/apply', { method: 'POST', body: { month: state.month } });
  toast(`已帶入 ${r.added} 筆固定開銷`);
  await loadLedger();
});

// ---------- 固定開銷 ----------
async function loadRecurring() {
  const items = await api('/api/recurring');
  const active = items.filter((r) => r.active);
  $('#recurringTotal').textContent = active.length ? `· 每月合計 ${fmt(active.reduce((s, r) => s + r.amount, 0))}` : '';
  const list = $('#recurringList');
  list._data = Object.fromEntries(items.map((r) => [r.id, r]));
  list.innerHTML = items.length ? items.map((r) => `
    <li data-id="${r.id}" class="${r.active ? '' : 'inactive'}">
      <span class="dot" style="background:${r.category_color}"></span>
      <div class="main">
        <div class="title">${esc(r.name)}</div>
        <div class="meta">每月 ${r.day_of_month} 號 · ${esc(r.category_name)}${r.active ? '' : ' · 已停用'}</div>
      </div>
      <span class="amount">${fmt(r.amount)}</span>
      <div class="tools">
        <button data-act="edit">編輯</button>
        <button data-act="delete" class="del">刪除</button>
      </div>
    </li>`).join('') : '<li class="empty">尚未設定固定開銷</li>';
}

function resetRecurringForm() {
  const f = $('#recurringForm');
  f.reset();
  f.id.value = '';
  $('#recurringFormTitle').textContent = '新增固定開銷';
  $('#cancelRecurring').hidden = true;
}

$('#recurringForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {
    name: f.name.value, amount: f.amount.value, category_id: f.category_id.value,
    day_of_month: Number(f.day_of_month.value), active: f.active.checked,
  };
  try {
    if (f.id.value) await api(`/api/recurring/${f.id.value}`, { method: 'PUT', body });
    else await api('/api/recurring', { method: 'POST', body });
    toast('已儲存');
    resetRecurringForm();
    await loadRecurring();
  } catch (err) { toast(err.message); }
});

$('#cancelRecurring').addEventListener('click', resetRecurringForm);

$('#recurringList').addEventListener('click', async (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  const item = $('#recurringList')._data[e.target.closest('li').dataset.id];
  if (act === 'edit') {
    const f = $('#recurringForm');
    f.id.value = item.id;
    f.name.value = item.name;
    f.amount.value = item.amount;
    f.day_of_month.value = item.day_of_month;
    f.category_id.value = item.category_id;
    f.active.checked = !!item.active;
    $('#recurringFormTitle').textContent = '編輯固定開銷';
    $('#cancelRecurring').hidden = false;
    f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else if (act === 'delete') {
    if (!confirm(`刪除固定開銷「${item.name}」？（已記錄的支出不受影響）`)) return;
    await api(`/api/recurring/${item.id}`, { method: 'DELETE' });
    await loadRecurring();
  }
});

// ---------- 趨勢 ----------
async function loadTrend() {
  const data = await api(`/api/trend?month=${state.month}&months=12`);
  const max = Math.max(...data.map((d) => d.total), 1);
  $('#trendChart').innerHTML = data.map((d) => `
    <div class="col ${d.month === state.month ? 'current' : ''}" title="${d.month}：${fmt(d.total)}">
      <span class="val">${d.total ? (d.total >= 10000 ? (d.total / 10000).toFixed(1) + '萬' : d.total.toLocaleString()) : ''}</span>
      <div class="bar" style="height:${(d.total / max) * 100}%"></div>
      <span class="lbl">${Number(d.month.slice(5))}月</span>
    </div>`).join('');
  const nonZero = data.filter((d) => d.total > 0);
  $('#trendAvg').textContent = nonZero.length
    ? `有紀錄的 ${nonZero.length} 個月平均：${fmt(Math.round(nonZero.reduce((s, d) => s + d.total, 0) / nonZero.length))}`
    : '';
}

// ---------- 導覽 ----------
async function refresh() {
  $('#monthLabel').textContent = monthLabel(state.month);
  try {
    if (state.tab === 'ledger') await loadLedger();
    else if (state.tab === 'recurring') await loadRecurring();
    else if (state.tab === 'trend') await loadTrend();
    else if (state.tab === 'settings') renderCategoryList();
  } catch (err) { toast('載入失敗：' + err.message); }
}

document.querySelectorAll('.tabs button').forEach((btn) => btn.addEventListener('click', () => {
  state.tab = btn.dataset.tab;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b === btn));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${state.tab}`));
  refresh();
}));

function changeMonth(delta) {
  state.month = shiftMonth(state.month, delta);
  if (!$('#expenseForm').id.value) $('#expenseForm').date.value = defaultDateFor(state.month);
  refresh();
}
$('#prevMonth').addEventListener('click', () => changeMonth(-1));
$('#nextMonth').addEventListener('click', () => changeMonth(1));

(async function init() {
  await loadCategories();
  resetExpenseForm();
  refresh();
})();
