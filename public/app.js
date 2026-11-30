'use strict';
{
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const pad = (n) => String(n).padStart(2, '0');
  const num = (n) => Number(n).toLocaleString('zh-TW');
  // 幣別：每筆支出各自記幣別；統計時不同幣別分開算，不會相加
  const CURRENCIES = { JPY: { sym: '¥', label: '日圓' }, TWD: { sym: 'NT$', label: '台幣' } };
  const CUR_KEYS = Object.keys(CURRENCIES);
  const symOf = (c) => (CURRENCIES[c] || CURRENCIES.JPY).sym;
  // c 省略時用目前統計的幣別
  const fmt = (n, c = state.view) => {
    const s = symOf(c);
    return (n < 0 ? '-' : '') + s + (s.length > 1 ? ' ' : '') + num(Math.abs(n));
  };
  const stored = (k, fallback) => {
    const v = localStorage.getItem(k);
    return CUR_KEYS.includes(v) ? v : fallback;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeColor = (c) => (/^#[0-9a-f]{3,8}$/i.test(c) ? c : '#888888');
  const WEEK = '日一二三四五六';

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const thisMonth = todayStr.slice(0, 7);

  const state = {
    month: thisMonth,
    tab: 'ledger',
    day: null,           // 選取的日期（篩選明細）
    categories: [],
    expenses: {},        // id -> expense
    expanded: new Set(), // 分類佔比中展開的大項
    open: new Set(),     // 明細中展開的那幾筆
    list: [],            // 目前月份的明細（照日期排序）
    view: stored('penny.view', 'JPY'),         // 統計（總額 / 月曆 / 分類 / 趨勢）用哪個幣別
    entryCur: stored('penny.currency', 'JPY'), // 記帳表單預設幣別：記住這台裝置上次用的
  };

  // ---------- utils ----------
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
    toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
  }

  function shiftMonth(month, delta) {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  }
  const monthLabel = (month) => `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`;
  const shortDate = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
  const weekday = (date) => WEEK[new Date(date + 'T00:00:00').getDay()];
  const defaultDate = () => state.day || (state.month === thisMonth ? todayStr : `${state.month}-01`);
  const compact = (n) => (n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + '萬' : num(n));

  const parents = () => state.categories.filter((c) => !c.parent_id);
  const childrenOf = (pid) => state.categories
    .filter((c) => c.parent_id === pid)
    .sort((a, b) => a.archived - b.archived || a.sort_order - b.sort_order || a.id - b.id);
  const catById = (id) => state.categories.find((c) => c.id === Number(id));

  // ---------- 確認視窗 ----------
  function confirmDialog({ title, body, ok = '確認', danger = false }) {
    const d = $('#confirmDialog');
    $('#confirmTitle').textContent = title;
    $('#confirmBody').innerHTML = body;
    const okBtn = $('#confirmOk');
    okBtn.textContent = ok;
    okBtn.classList.toggle('danger-fill', danger);
    okBtn.classList.toggle('primary', !danger);
    return new Promise((resolve) => {
      d.returnValue = '';
      d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true });
      d.showModal();
    });
  }

  // 把一筆支出整理成要給人看的欄位（用來比對修改前後）
  function describe(x) {
    const cat = catById(x.category_id)?.name || '';
    const items = x.items || [];
    const subName = (i) => catById(i.category_id)?.name || i.category_name || '';
    return {
      日期: x.date,
      分類: items.length === 1 ? `${cat} › ${subName(items[0])}` : cat,
      金額: fmt(Number(x.amount), x.currency),
      拆分: items.length > 1 ? items.map((i) => `${subName(i)} ${fmt(Number(i.amount), x.currency)}`).join('、') : '',
      備註: String(x.note || '').trim(),
    };
  }
  function diffHtml(before, after) {
    const a = describe(before);
    const b = describe(after);
    const rows = Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => `
      <div class="diff-row"><span class="k">${k}</span>
        <span class="v"><span class="old">${esc(a[k]) || '（無）'}</span><span class="arrow">→</span><span class="new">${esc(b[k]) || '（無）'}</span></span>
      </div>`);
    return rows.join('');
  }
  function summaryHtml(x) {
    const d = describe(x);
    return Object.entries(d).filter(([, v]) => v).map(([k, v]) => `
      <div class="diff-row"><span class="k">${k}</span><span class="v">${esc(v)}</span></div>`).join('');
  }

  // ---------- 幣別按鈕（記帳表單） ----------
  function makeCurToggle(root, onChange = () => {}) {
    let value = 'JPY';
    function render() {
      root.innerHTML = CUR_KEYS.map((c) => `
        <button type="button" role="radio" aria-checked="${c === value}" data-cur="${c}" title="${CURRENCIES[c].label}">${symOf(c)}</button>`).join('');
    }
    root.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.dataset.cur === value) return;
      value = b.dataset.cur;
      render();
      onChange(value);
    });
    render();
    return {
      get value() { return value; },
      set(c) { value = CUR_KEYS.includes(c) ? c : 'JPY'; render(); },
    };
  }

  // ---------- 統計幣別切換（總額旁 / 趨勢頁） ----------
  function renderViewCur(el, totals) {
    el.innerHTML = CUR_KEYS.map((c) => `
      <button type="button" role="tab" aria-selected="${c === state.view}" data-cur="${c}">
        ${CURRENCIES[c].label}${totals ? ` <b>${fmt(totals[c]?.total || 0, c)}</b>` : ''}
      </button>`).join('');
  }
  function bindViewCur(el) {
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.dataset.cur === state.view) return;
      state.view = b.dataset.cur;
      localStorage.setItem('penny.view', state.view);
      refresh();
    });
  }

  // ---------- 分類選擇器：大項 → 細項（選填）→ 拆成多項 ----------
  function makePicker(root, amountInput, onModeChange = () => {}, getCur = () => state.view) {
    const st = { parent: null, mode: 'single', sub: null, rows: [], keep: new Set() };

    const visibleChildren = () => childrenOf(st.parent).filter((c) => !c.archived || st.keep.has(c.id));

    function sum() { return st.rows.reduce((s, r) => s + (Number(r.amount) || 0), 0); }
    function syncAmount() {
      const split = st.mode === 'split';
      amountInput.readOnly = split;
      amountInput.classList.toggle('locked', split);
      if (split) amountInput.value = sum() || '';
      const tot = $('.split-total', root);
      if (tot) tot.textContent = fmt(sum(), getCur());
    }

    function render() {
      const ps = parents().filter((c) => !c.archived || c.id === st.parent);
      if (!ps.some((c) => c.id === st.parent)) { st.parent = ps[0]?.id ?? null; st.sub = null; st.mode = 'single'; st.rows = []; }
      const kids = visibleChildren();
      if (!kids.length && st.mode === 'split') st.mode = 'single';

      let html = `<div class="chips" role="radiogroup" aria-label="大項">${ps.map((c) => `
        <button type="button" class="chip" role="radio" aria-checked="${c.id === st.parent}" data-parent="${c.id}" style="--c:${safeColor(c.color)}">
          <span class="dot"></span>${esc(c.name)}</button>`).join('')}</div>`;

      if (kids.length) {
        const color = safeColor(catById(st.parent)?.color);
        html += `<div class="sub" style="--c:${color}">
          <div class="sub-head">
            <span>${st.mode === 'split' ? '拆成多項，總額自動加總' : '細項（選填）'}</span>
            <button type="button" class="link" data-act="mode">${st.mode === 'split' ? '不拆分' : '拆成多項'}</button>
          </div>`;
        if (st.mode === 'single') {
          html += `<div class="chips small" role="radiogroup" aria-label="細項">${kids.map((c) => `
            <button type="button" class="chip" role="radio" aria-checked="${c.id === st.sub}" data-sub="${c.id}">${esc(c.name)}</button>`).join('')}</div>`;
        } else {
          html += `<div class="split">${st.rows.map((r, i) => `
            <div class="split-row" data-i="${i}">
              <select aria-label="細項">${kids.map((c) => `<option value="${c.id}" ${c.id === r.cat ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
              <input type="number" inputmode="numeric" min="1" step="1" placeholder="金額" aria-label="金額" value="${r.amount || ''}" />
              <button type="button" class="x" data-act="remove" aria-label="移除這項" ${st.rows.length < 2 ? 'disabled' : ''}>×</button>
            </div>`).join('')}
            <div class="split-foot">
              <button type="button" class="link" data-act="add">＋ 新增一項</button>
              <span>合計 <b class="split-total">${fmt(sum(), getCur())}</b></span>
            </div>
          </div>`;
        }
        html += '</div>';
      }
      root.innerHTML = html;
      syncAmount();
      onModeChange(st.mode);
    }

    function nextUnused() {
      const used = new Set(st.rows.map((r) => r.cat));
      const kids = visibleChildren();
      return (kids.find((c) => !used.has(c.id)) || kids[0])?.id;
    }

    root.addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.parent) {
        const id = Number(t.dataset.parent);
        if (id !== st.parent) { st.parent = id; st.sub = null; st.mode = 'single'; st.rows = []; st.keep.clear(); }
        render();
      } else if (t.dataset.sub) {
        const id = Number(t.dataset.sub);
        st.sub = st.sub === id ? null : id;
        render();
      } else if (t.dataset.act === 'mode') {
        if (st.mode === 'single') {
          st.mode = 'split';
          st.rows = [{ cat: st.sub || visibleChildren()[0]?.id, amount: Number(amountInput.value) || '' }];
          st.rows.push({ cat: nextUnused(), amount: '' });
        } else {
          st.mode = 'single';
          st.sub = st.rows.length === 1 ? st.rows[0].cat : null;
          st.rows = [];
        }
        render();
        if (st.mode === 'split') $$('.split-row input', root).at(-1)?.focus();
      } else if (t.dataset.act === 'add') {
        st.rows.push({ cat: nextUnused(), amount: '' });
        render();
        $$('.split-row input', root).at(-1)?.focus();
      } else if (t.dataset.act === 'remove') {
        st.rows.splice(Number(t.closest('.split-row').dataset.i), 1);
        render();
      }
    });
    root.addEventListener('input', (e) => {
      const row = e.target.closest('.split-row');
      if (!row) return;
      const r = st.rows[Number(row.dataset.i)];
      if (e.target.tagName === 'SELECT') r.cat = Number(e.target.value);
      else r.amount = e.target.value;
      syncAmount();
    });

    return {
      render,
      // 回傳送給 API 的 { category_id, items, amount }
      value() {
        if (!st.parent) throw new Error('請先到「分類」新增分類');
        if (st.mode === 'split') {
          const items = st.rows.filter((r) => r.cat && Number(r.amount) > 0).map((r) => ({ category_id: r.cat, amount: Number(r.amount) }));
          if (!items.length) throw new Error('請輸入細項金額');
          if (items.length !== st.rows.length) throw new Error('有細項沒填金額，請填寫或移除');
          return { category_id: st.parent, items, amount: sum() };
        }
        const amount = Number(amountInput.value);
        return { category_id: st.parent, items: st.sub ? [{ category_id: st.sub, amount }] : [], amount };
      },
      set(parentId, items = []) {
        st.parent = Number(parentId);
        st.keep = new Set(items.map((i) => i.category_id));
        if (items.length > 1) {
          st.mode = 'split';
          st.sub = null;
          st.rows = items.map((i) => ({ cat: i.category_id, amount: i.amount }));
        } else {
          st.mode = 'single';
          st.sub = items[0]?.category_id ?? null;
          st.rows = [];
        }
        render();
      },
      reset() {
        st.mode = 'single'; st.sub = null; st.rows = []; st.keep.clear();
        render();
      },
    };
  }

  const expCur = makeCurToggle($('#expCur'), (c) => {
    if (!$('#expId').value) { state.entryCur = c; localStorage.setItem('penny.currency', c); }
    expPicker.render();
  });
  const expPicker = makePicker($('#expPicker'), $('#expAmount'), undefined, () => expCur.value);
  bindViewCur($('#viewCur'));
  bindViewCur($('#trendCur'));

  // ---------- 分類設定 ----------
  async function loadCategories() {
    state.categories = await api('/api/categories');
    expPicker.render();
  }

  function catRow(c, child) {
    const tools = [
      '<button type="button" data-act="up" aria-label="上移">↑</button>',
      '<button type="button" data-act="down" aria-label="下移">↓</button>',
      !child && !c.archived ? '<button type="button" data-act="addsub">＋細項</button>' : '',
      '<button type="button" data-act="rename">改名</button>',
      c.archived ? '<button type="button" data-act="restore">恢復</button>' : '<button type="button" data-act="delete" class="del">刪除</button>',
    ].join('');
    const lead = child
      ? `<span class="sub-dot" style="--c:${safeColor(c.color)}"></span>`
      : `<input type="color" value="${safeColor(c.color)}" data-act="color" aria-label="${esc(c.name)} 的顏色" />`;
    return `<li class="cat-row ${child ? 'child' : ''} ${c.archived ? 'inactive' : ''}" data-id="${c.id}">
      ${lead}
      <div class="title">${esc(c.name)}${c.archived ? '<span class="tag">已封存</span>' : ''}</div>
      <div class="tools">${tools}</div>
    </li>`;
  }

  function renderCategoryList() {
    const ps = parents().sort((a, b) => a.archived - b.archived || a.sort_order - b.sort_order || a.id - b.id);
    $('#categoryList').innerHTML = ps.map((p) =>
      catRow(p, false) + (p.archived ? '' : childrenOf(p.id).map((c) => catRow(c, true)).join(''))).join('');
  }

  $('#categoryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/categories', { method: 'POST', body: { name: $('#catName').value, color: $('#catColor').value } });
      $('#catName').value = '';
      await loadCategories();
      renderCategoryList();
      toast('已新增分類');
    } catch (err) { toast(err.message); }
  });

  $('#categoryList').addEventListener('change', async (e) => {
    if (e.target.dataset.act !== 'color') return;
    await api(`/api/categories/${e.target.closest('li').dataset.id}`, { method: 'PUT', body: { color: e.target.value } });
    await loadCategories();
    renderCategoryList();
  });

  $('#categoryList').addEventListener('click', async (e) => {
    const act = e.target.dataset.act;
    if (!act || act === 'color') return;
    const cat = catById(e.target.closest('li').dataset.id);
    try {
      if (act === 'addsub') {
        const name = prompt(`在「${cat.name}」底下新增細項`, '');
        if (!name) return;
        await api('/api/categories', { method: 'POST', body: { name, parent_id: cat.id } });
      } else if (act === 'rename') {
        const name = prompt('新名稱', cat.name);
        if (!name) return;
        await api(`/api/categories/${cat.id}`, { method: 'PUT', body: { name } });
      } else if (act === 'delete') {
        const what = cat.parent_id ? '細項' : '分類（連同底下的細項）';
        if (!confirm(`刪除${what}「${cat.name}」？已經有紀錄的會改成封存。`)) return;
        const r = await api(`/api/categories/${cat.id}`, { method: 'DELETE' });
        if (r.archived) toast('已經有紀錄，改為封存');
      } else if (act === 'restore') {
        await api(`/api/categories/${cat.id}`, { method: 'PUT', body: { archived: false } });
      } else if (act === 'up' || act === 'down') {
        const list = (cat.parent_id ? childrenOf(cat.parent_id) : parents().sort((a, b) => a.sort_order - b.sort_order || a.id - b.id))
          .filter((c) => !!c.archived === !!cat.archived);
        const i = list.indexOf(cat);
        const j = act === 'up' ? i - 1 : i + 1;
        if (j < 0 || j >= list.length) return;
        [list[i], list[j]] = [list[j], list[i]];
        await Promise.all(list.map((c, idx) => api(`/api/categories/${c.id}`, { method: 'PUT', body: { sort_order: idx } })));
      }
      await loadCategories();
      renderCategoryList();
    } catch (err) { toast(err.message); }
  });

  // ---------- 記帳 ----------
  async function loadLedger() {
    const [summary, expenses] = await Promise.all([
      api(`/api/summary?month=${state.month}&currency=${state.view}`),
      api(`/api/expenses?month=${state.month}`),
    ]);
    state.expenses = Object.fromEntries(expenses.map((e) => [e.id, e]));
    state.list = expenses;
    if (state.day && !state.day.startsWith(state.month)) state.day = null;
    renderHero(summary);
    renderCalendar(expenses.filter((e) => e.currency === state.view));
    renderBreakdown(summary);
    renderList(expenses);
  }

  function renderHero(s) {
    $('#heroLabel').textContent = `${Number(state.month.slice(5))} 月支出`;
    renderViewCur($('#viewCur'), s.currencies);
    $('#heroSym').textContent = symOf(state.view);
    $('#statTotal').textContent = num(s.total);
    $('#statCount').textContent = `${s.count} 筆`;
    const cmp = $('#statCompare');
    if (s.prevTotal > 0) {
      const diff = s.total - s.prevTotal;
      const pct = Math.round((Math.abs(diff) / s.prevTotal) * 100);
      cmp.textContent = diff === 0 ? '持平' : `${diff > 0 ? '▲' : '▼'} ${pct}%`;
      cmp.title = `${diff > 0 ? '多' : '少'}了 ${fmt(Math.abs(diff))}（上月 ${fmt(s.prevTotal)}）`;
    } else {
      cmp.textContent = '—';
      cmp.title = '上個月沒有紀錄';
    }
    const [y, m] = state.month.split('-').map(Number);
    const days = state.month === thisMonth ? now.getDate() : new Date(y, m, 0).getDate();
    $('#statDaily').textContent = fmt(state.month > thisMonth ? 0 : Math.round(s.total / days));
  }

  function renderCalendar(expenses) {
    const [y, m] = state.month.split('-').map(Number);
    const first = new Date(y, m - 1, 1).getDay();
    const count = new Date(y, m, 0).getDate();
    const byDay = {};
    expenses.forEach((e) => { byDay[e.date] = (byDay[e.date] || 0) + e.amount; });
    const max = Math.max(1, ...Object.values(byDay));
    let html = '<span class="cal-blank"></span>'.repeat(first);
    for (let d = 1; d <= count; d++) {
      const date = `${state.month}-${pad(d)}`;
      const v = byDay[date] || 0;
      const k = v ? 0.14 + 0.86 * Math.sqrt(v / max) : 0;
      const cls = ['cal-day', k > 0.55 && 'hot', date === todayStr && 'today', date === state.day && 'selected', date > todayStr && 'future'].filter(Boolean).join(' ');
      const style = v ? ` style="background:color-mix(in srgb, var(--heat) ${Math.round(k * 100)}%, var(--surface))"` : '';
      html += `<button type="button" class="${cls}" data-date="${date}"${style} aria-label="${m} 月 ${d} 日 ${v ? fmt(v) : '沒有支出'}">
        <span class="d">${d}</span><span class="v">${v ? compact(v) : ''}</span></button>`;
    }
    $('#calendar').innerHTML = html;
    $('#clearDay').hidden = !state.day;
  }

  function renderBreakdown(s) {
    if (!s.byCategory.length) {
      $('#shareBar').hidden = true;
      $('#breakdown').innerHTML = '<p class="empty-note">這個月還沒有支出。</p>';
      return;
    }
    $('#shareBar').hidden = false;
    $('#shareBar').innerHTML = s.byCategory.map((c) =>
      `<span style="flex:${c.total};background:${safeColor(c.color)}" title="${esc(c.name)} ${fmt(c.total)}"></span>`).join('');
    const max = s.byCategory[0].total;
    $('#breakdown').innerHTML = s.byCategory.map((c) => {
      const has = c.children.length > 0;
      const open = has && state.expanded.has(c.id);
      const row = `
        <div class="bar-row ${has ? 'expandable' : ''} ${open ? 'open' : ''}" data-id="${c.id}" style="--c:${safeColor(c.color)}" ${has ? `role="button" tabindex="0" aria-expanded="${open}"` : ''}>
          <span class="name"><span class="dot"></span>${esc(c.name)}${has ? '<span class="caret" aria-hidden="true">›</span>' : ''}</span>
          <div class="track"><div class="fill" style="width:${(c.total / max) * 100}%;background:var(--c)"></div></div>
          <span class="num">${fmt(c.total)}</span>
          <span class="pct">${Math.round((c.total / s.total) * 100)}%</span>
        </div>`;
      const kids = open ? c.children.map((k) => `
        <div class="bar-row child" style="--c:${safeColor(c.color)}">
          <span class="name">${esc(k.name)}</span>
          <div class="track"><div class="fill" style="width:${(k.total / max) * 100}%;background:var(--c)"></div></div>
          <span class="num">${fmt(k.total)}</span>
          <span class="pct">${Math.round((k.total / c.total) * 100)}%</span>
        </div>`).join('') : '';
      return row + kids;
    }).join('');
  }

  function toggleBreakdown(row) {
    const id = Number(row.dataset.id);
    if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
    loadLedger();
  }
  $('#breakdown').addEventListener('click', (e) => {
    const row = e.target.closest('.bar-row.expandable');
    if (row) toggleBreakdown(row);
  });
  $('#breakdown').addEventListener('keydown', (e) => {
    const row = e.target.closest('.bar-row.expandable');
    if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleBreakdown(row); }
  });

  function renderList(expenses) {
    const items = state.day ? expenses.filter((e) => e.date === state.day) : expenses;
    $('#listTitle').textContent = state.day ? `${shortDate(state.day)}（${weekday(state.day)}）明細` : '明細';
    if (!items.length) {
      $('#expenseList').innerHTML = `<li class="empty">${state.day ? '這天沒有支出' : '還沒有任何紀錄，從上面記第一筆吧'}</li>`;
      return;
    }
    // 當天小計：不同幣別分開寫
    const totals = {};
    items.forEach((e) => {
      const t = (totals[e.date] ||= {});
      t[e.currency] = (t[e.currency] || 0) + e.amount;
    });
    const dayTotal = (d) => CUR_KEYS.filter((c) => totals[d][c]).map((c) => fmt(totals[d][c], c)).join(' · ');
    const editing = $('#expId').value;
    let last = '';
    $('#expenseList').innerHTML = items.map((e) => {
      let head = '';
      if (e.date !== last) {
        last = e.date;
        head = `<li class="date-head"><span>${shortDate(e.date)}（${weekday(e.date)}）</span><b>${dayTotal(e.date)}</b></li>`;
      }
      const hasItems = e.items.length > 0;
      const open = state.open.has(e.id);
      // 沒有細項：備註直接用小字放在大項下面
      const rowNote = !hasItems && e.note ? `<span class="row-note">${esc(e.note)}</span>` : '';
      // 展開：細項 + 金額，備註放在細項下面
      const detail = !open ? '' : `
        <div class="detail">
          ${hasItems ? `<ul class="subs">${e.items.map((i) => `
            <li><span class="sub-name">${esc(i.category_name)}</span><span class="sub-amt">${fmt(i.amount, e.currency)}</span></li>`).join('')}
          </ul>` : ''}
          ${hasItems && e.note ? `<p class="detail-note">${esc(e.note)}</p>` : ''}
          <div class="detail-actions"><button type="button" class="btn small" data-act="edit">編輯這筆</button></div>
        </div>`;
      return head + `
        <li class="item ${String(e.id) === editing ? 'editing' : ''} ${open ? 'open' : ''}" data-id="${e.id}" style="--c:${safeColor(e.category_color)}">
          <button type="button" class="row" aria-expanded="${open}">
            <span class="ico"><span class="dot"></span></span>
            <span class="main">
              <span class="title">${esc(e.category_name)}${e.recurring_id ? '<span class="tag">固定</span>' : ''}</span>
              ${rowNote}
            </span>
            <span class="amount">${fmt(e.amount, e.currency)}</span>
            <span class="chev" aria-hidden="true">›</span>
          </button>
          ${detail}
        </li>`;
    }).join('');
  }

  function resetExpenseForm() {
    $('#expId').value = '';
    $('#expAmount').value = '';
    $('#expNote').value = '';
    $('#expDate').value = defaultDate();
    expCur.set(state.entryCur);
    expPicker.reset();
    $('#formTitle').textContent = '記一筆';
    $('#saveExpense').textContent = '記下來';
    $('#cancelEdit').hidden = true;
    $('#deleteExpense').hidden = true;
    $$('#expenseList .editing').forEach((li) => li.classList.remove('editing'));
  }

  function editExpense(id) {
    const e = state.expenses[id];
    if (!e) return;
    $('#expId').value = e.id;
    $('#expAmount').value = e.amount;
    $('#expDate').value = e.date;
    $('#expNote').value = e.note;
    expCur.set(e.currency);
    expPicker.set(e.category_id, e.items);
    $('#formTitle').textContent = '編輯這筆';
    $('#saveExpense').textContent = '儲存';
    $('#cancelEdit').hidden = false;
    $('#deleteExpense').hidden = false;
    $$('#expenseList .item').forEach((li) => li.classList.toggle('editing', li.dataset.id === String(id)));
    $('#expenseForm').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  $('#expenseForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('#expId').value;
    try {
      const v = expPicker.value();
      if (!(v.amount > 0)) throw new Error('請輸入金額');
      const body = { date: $('#expDate').value, note: $('#expNote').value, currency: expCur.value, ...v };
      if (id) {
        const changes = diffHtml(state.expenses[id], body);
        if (!changes) { toast('沒有任何變更'); return; }
        const ok = await confirmDialog({ title: '確認修改這筆紀錄？', body: changes, ok: '確認修改' });
        if (!ok) return;
        await api(`/api/expenses/${id}`, { method: 'PUT', body });
      } else {
        await api('/api/expenses', { method: 'POST', body });
      }
      toast(id ? '已更新' : `已記下 ${fmt(Math.round(v.amount), body.currency)}`);
      const keepDate = body.date;
      resetExpenseForm();
      if (keepDate.startsWith(state.month)) $('#expDate').value = keepDate;
      await loadLedger();
      $('#expAmount').focus({ preventScroll: true });
    } catch (err) { toast(err.message); }
  });

  $('#cancelEdit').addEventListener('click', resetExpenseForm);

  $('#deleteExpense').addEventListener('click', async () => {
    const e = state.expenses[$('#expId').value];
    if (!e) return;
    const ok = await confirmDialog({ title: '確定刪除這筆紀錄？', body: summaryHtml(e), ok: '刪除', danger: true });
    if (!ok) return;
    await api(`/api/expenses/${e.id}`, { method: 'DELETE' });
    toast('已刪除');
    resetExpenseForm();
    await loadLedger();
  });

  $('#expenseList').addEventListener('click', (e) => {
    const li = e.target.closest('.item');
    if (!li) return;
    const id = Number(li.dataset.id);
    if (e.target.closest('[data-act="edit"]')) return editExpense(id);
    if (!e.target.closest('.row')) return;
    if (state.open.has(id)) state.open.delete(id); else state.open.add(id);
    renderList(state.list);
  });

  $('#calendar').addEventListener('click', (e) => {
    const cell = e.target.closest('.cal-day');
    if (!cell) return;
    state.day = state.day === cell.dataset.date ? null : cell.dataset.date;
    if ($('#expId').value) resetExpenseForm(); else $('#expDate').value = defaultDate();
    loadLedger();
  });
  $('#clearDay').addEventListener('click', () => {
    state.day = null;
    if ($('#expId').value) resetExpenseForm(); else $('#expDate').value = defaultDate();
    loadLedger();
  });

  // ---------- 趨勢 ----------
  let trendData = [];
  const trendAvg = () => {
    const withData = trendData.filter((d) => d.total > 0);
    return withData.length ? Math.round(withData.reduce((s, d) => s + d.total, 0) / withData.length) : 0;
  };

  async function loadTrend() {
    trendData = await api(`/api/trend?month=${state.month}&months=12&currency=${state.view}`);
    renderViewCur($('#trendCur'));
    const data = trendData;
    const withData = data.filter((d) => d.total > 0);
    const sum = data.reduce((s, d) => s + d.total, 0);
    const avg = trendAvg();
    const top = withData.reduce((a, d) => (d.total > (a?.total || 0) ? d : a), null);
    const cur = data[data.length - 1];
    const ml = (m) => `${Number(m.slice(5))} 月`;

    $('#trendTitle').textContent = `${monthLabel(data[0].month)} – ${monthLabel(cur.month)}`;
    $('#trendStats').innerHTML = `
      <div class="lead"><dt>${ml(cur.month)}</dt><dd>${fmt(cur.total)}</dd></div>
      <div><dt><i class="avg-key"></i>月平均</dt><dd>${fmt(avg)}</dd></div>
      <div><dt>最高${top ? `（${ml(top.month)}）` : ''}</dt><dd>${top ? fmt(top.total) : '—'}</dd></div>
      <div><dt>12 個月合計</dt><dd>${fmt(sum)}</dd></div>`;

    const max = Math.max(1, ...data.map((d) => d.total));
    $('#trendChart').innerHTML = data.map((d) => `
      <div class="col-bar ${d.month === state.month ? 'current' : ''}" data-month="${d.month}" title="${monthLabel(d.month)}：${fmt(d.total)}">
        <div class="stack">
          <span class="val">${d.total ? compact(d.total) : ''}</span>
          <div class="bar" style="height:${(d.total / max) * 86}%"></div>
        </div>
        <span class="lbl">${Number(d.month.slice(5))}<span class="u">月</span></span>
      </div>`).join('') + (avg ? '<div class="avg" id="avgLine"></div>' : '');
    placeAvg();
  }

  function placeAvg() {
    const line = $('#avgLine');
    const stack = $('#trendChart .stack');
    if (!line || !stack) return;
    const max = Math.max(1, ...trendData.map((d) => d.total));
    line.style.top = `${stack.offsetTop + stack.clientHeight * (1 - (trendAvg() / max) * 0.86)}px`;
  }
  const trendObserver = new ResizeObserver(() => { if (state.tab === 'trend') placeAvg(); });
  trendObserver.observe($('#trendChart'));

  $('#trendChart').addEventListener('click', (e) => {
    const col = e.target.closest('.col-bar');
    if (!col) return;
    state.month = col.dataset.month;
    state.day = null;
    switchTab('ledger');
  });

  // ---------- 導覽 ----------
  async function refresh() {
    $('#monthLabel').textContent = monthLabel(state.month);
    $('#hero').hidden = state.tab !== 'ledger';
    $('#monthNav').style.visibility = ['ledger', 'trend'].includes(state.tab) ? 'visible' : 'hidden';
    try {
      if (state.tab === 'ledger') await loadLedger();
      else if (state.tab === 'trend') await loadTrend();
      else if (state.tab === 'settings') renderCategoryList();
    } catch (err) { toast('載入失敗：' + err.message); }
  }

  function switchTab(tab) {
    state.tab = tab;
    $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $$('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${tab}`));
    if (tab === 'ledger' && !$('#expId').value) $('#expDate').value = defaultDate();
    refresh();
  }

  $$('.tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  function changeMonth(delta) {
    state.month = shiftMonth(state.month, delta);
    state.day = null;
    if ($('#expId').value) resetExpenseForm(); else $('#expDate').value = defaultDate();
    refresh();
  }
  $('#prevMonth').addEventListener('click', () => changeMonth(-1));
  $('#nextMonth').addEventListener('click', () => changeMonth(1));

  (async function init() {
    try {
      await loadCategories();
    } catch (err) { toast('載入失敗：' + err.message); }
    resetExpenseForm();
    const tab = new URLSearchParams(location.search).get('tab');
    switchTab(['ledger', 'trend', 'settings'].includes(tab) ? tab : 'ledger');
  })();
}
