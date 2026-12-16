'use strict';

/* Aile Alışveriş Listesi — ön yüz (framework'süz, tek sayfa) */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const trLower = (s) => String(s || '').toLocaleLowerCase('tr-TR').trim();

const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const moneyFmt = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' });
const fmtMoney = (cents) => (cents === null || cents === undefined ? '—' : moneyFmt.format(Number(cents) / 100));

function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return `Bugün ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `Dün ${time}`;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${time}`;
}

const ICONS = {
  check: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/></svg>',
  repeat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>',
  tag: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/></svg>',
  star: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 2l2.94 6.36 6.96.8-5.16 4.73 1.38 6.86L12 17.3l-6.12 3.45 1.38-6.86L2.1 9.16l6.96-.8z"/></svg>',
};

// ---------- Durum ----------

let state = null;
let eventSource = null;
let serverInitialized = false;
let refetchTimer = null;
let confirmResolver = null;
let modalItemId = null;
let lastFocused = null;

const ui = { view: 'list', filter: 'active', marketId: 'all', query: '', priceQuery: '' };
const loginCtx = { members: [], selectedId: null, pinRequired: false, familyName: '' };

const me = () => (state ? state.members.find((m) => m.id === state.currentMemberId) || null : null);
const isOwner = () => me()?.role === 'owner';
const memberById = (id) => state?.members.find((m) => m.id === id) || null;
const marketById = (id) => state?.markets.find((m) => m.id === id) || null;
const memberName = (id) => memberById(id)?.name || 'Eski üye';
const listById = (id) => state?.lists?.find((l) => l.id === id) || null;
const activeListId = () => state?.family?.activeListId || state?.lists?.[0]?.id || null;
const itemListId = (i) => i?.listId || state?.lists?.[0]?.id || null;
const canManageList = (list) => Boolean(list && (isOwner() || list.createdBy === me()?.id));

function avatarHTML(member, cls = '') {
  if (!member) return `<span class="avatar ${cls}" style="background:#64748b">?</span>`;
  const initial = String(member.name || '?').trim().charAt(0).toLocaleUpperCase('tr-TR');
  return `<span class="avatar ${cls}" style="background:${esc(member.color)}">${esc(initial)}</span>`;
}

// ---------- API ----------

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    credentials: 'same-origin',
    headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* boş yanıt */ }
  if (!res.ok) {
    const err = new Error(data?.error || `İstek başarısız (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- Bildirimler ----------

function toast(message, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('#toastRoot').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

async function refetchState() {
  if (!state) return;
  try {
    state = await api('/api/state');
    renderAll();
  } catch (err) {
    if (err.status === 401) showLoggedOut();
  }
}

function scheduleRefetch() {
  clearTimeout(refetchTimer);
  refetchTimer = setTimeout(refetchState, 150);
}

function connectSSE() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource('/api/events');
  eventSource.addEventListener('change', scheduleRefetch);
  // Tarayıcı koptuğunda otomatik yeniden bağlanır; hata durumunda bir kez tazele
  eventSource.onerror = () => { if (eventSource?.readyState === 2) scheduleRefetch(); };
}

// ---------- Modal ----------

function openModal(html) {
  lastFocused = document.activeElement;
  $('#modalRoot').innerHTML = `
    <div class="modal-overlay" id="modalOverlay">
      <div class="modal-sheet" role="dialog" aria-modal="true">${html}</div>
    </div>`;
  const overlay = $('#modalOverlay');
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeModal(); });
  const focusable = overlay.querySelector('input, select, textarea, button:not([disabled])');
  setTimeout(() => focusable?.focus(), 30);
}

function closeModal() {
  $('#modalRoot').innerHTML = '';
  modalItemId = null;
  if (confirmResolver) { const r = confirmResolver; confirmResolver = null; r(false); }
  lastFocused?.focus?.();
}

function modalHead(title) {
  return `<div class="modal-head"><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-action="close-modal" aria-label="Kapat">${ICONS.x}</button></div>`;
}

function confirmModal({ title, text, confirmText = 'Evet', danger = false }) {
  return new Promise((resolve) => {
    confirmResolver = resolve;
    openModal(`
      ${modalHead(title)}
      <p>${esc(text)}</p>
      <div class="modal-actions">
        <button type="button" class="btn" id="confirmNo">Vazgeç</button>
        <button type="button" class="btn ${danger ? 'danger' : 'primary'}" id="confirmYes">${esc(confirmText)}</button>
      </div>`);
    $('#confirmNo').addEventListener('click', () => { confirmResolver = resolve; closeModal(); });
    $('#confirmYes').addEventListener('click', () => { if (confirmResolver) { const r = confirmResolver; confirmResolver = null; r(true); } $('#modalRoot').innerHTML = ''; lastFocused?.focus?.(); });
  });
}

function modalError(message) {
  let el = $('.modal-sheet .form-error');
  if (!el) {
    el = document.createElement('div');
    el.className = 'form-error';
    $('.modal-sheet').prepend(el);
  }
  el.textContent = message;
}

// ---------- Fiyat yardımcıları ----------

function parsePriceInput(value) {
  const raw = String(value ?? '').trim().replace(/\s/g, '');
  if (raw === '') return null;
  if (!/^\d+([.,]\d{1,2})?$/.test(raw)) throw new Error('Fiyat "42,90" biçiminde olmalıdır.');
  const [intPart, decPart = ''] = raw.split(/[.,]/);
  return Number(intPart) * 100 + Number(decPart.padEnd(2, '0'));
}

function latestEntry(rec) {
  return rec.entries && rec.entries.length ? rec.entries[rec.entries.length - 1] : null;
}

function cheapestKey(rows) {
  const withUnit = rows.filter((r) => latestEntry(r)?.unitPriceCents !== null && latestEntry(r)?.unitPriceCents !== undefined);
  const pool = withUnit.length === rows.length && rows.length > 0 ? withUnit : rows;
  let best = null;
  for (const rec of pool) {
    const e = latestEntry(rec);
    if (!e) continue;
    const value = withUnit.length === rows.length && rows.length > 0 ? e.unitPriceCents : e.totalCents;
    if (!best || value < best.value) best = { key: rec.key, value };
  }
  return best?.key || null;
}

function comparisonGroups({ productName = null, unit = undefined, query = '' } = {}, recordsSource) {
  const records = (recordsSource || state?.prices || []).filter((r) => latestEntry(r));
  const groups = new Map();
  for (const rec of records) {
    if (productName !== null && rec.productKey !== trLower(productName)) continue;
    if (unit !== undefined && (rec.unit || null) !== (unit || null)) continue;
    if (query && !trLower(rec.product).includes(trLower(query))) continue;
    const gk = `${rec.productKey}|${rec.unit || ''}`;
    if (!groups.has(gk)) groups.set(gk, { product: rec.product, unit: rec.unit, rows: [] });
    groups.get(gk).rows.push(rec);
  }
  return [...groups.values()].sort((a, b) => a.product.localeCompare(b.product, 'tr'));
}

function comparisonHTML(groups) {
  if (!groups.length) return '<p class="muted">Henüz fiyat kaydı yok. Alırken fiyat girerseniz burada karşılaştırabilirsiniz.</p>';
  return groups
    .map((group) => {
      const cheap = cheapestKey(group.rows);
      const byUnit = group.rows.every((r) => latestEntry(r)?.unitPriceCents != null);
      const rows = group.rows
        .slice()
        .sort((a, b) => {
          const va = byUnit ? latestEntry(a).unitPriceCents : latestEntry(a).totalCents;
          const vb = byUnit ? latestEntry(b).unitPriceCents : latestEntry(b).totalCents;
          return va - vb;
        })
        .map((rec) => {
          const e = latestEntry(rec);
          const isCheap = rec.key === cheap;
          return `
            <div class="price-row ${isCheap ? 'is-cheapest' : ''}">
              <span class="mname">${esc(rec.marketName)}</span>
              <span class="p-total">${fmtMoney(e.totalCents)}</span>
              ${e.unitPriceCents !== null && e.unitPriceCents !== undefined
                ? `<span class="p-unit">(${fmtMoney(e.unitPriceCents)} / ${esc(e.quantityUnit || group.unit || '')})</span>`
                : `<span class="p-unit">${e.quantityValue ? `(${esc(e.quantityValue)} ${esc(e.quantityUnit || '')} için)` : ''}</span>`}
              ${isCheap ? '<span class="tag cheapest">En ucuz</span>' : ''}
              <span class="p-date">${esc(fmtDateTime(e.boughtAt))}</span>
            </div>`;
        })
        .join('');
      const unitNote = group.unit ? ` · birim: ${esc(group.unit)}` : '';
      const sortNote = byUnit ? 'Birim fiyata göre sıralı' : 'Toplam fiyata göre sıralı (miktarlar farklı olabilir)';
      return `
        <div class="price-group">
          <h4>${esc(group.product)} <span class="muted small">${unitNote} — ${sortNote}</span></h4>
          ${rows}
        </div>`;
    })
    .join('');
}

// ---------- Giriş ekranı ----------

function setAuthTab(tab) {
  $('#tabCreate').classList.toggle('active', tab === 'create');
  $('#tabLogin').classList.toggle('active', tab === 'login');
  $('#tabJoin').classList.toggle('active', tab === 'join');
  $('#createForm').hidden = tab !== 'create';
  $('#loginPanel').hidden = tab !== 'login';
  $('#joinForm').hidden = tab !== 'join';
}

function showAuth() {
  $('#appView').hidden = true;
  $('#authView').hidden = false;
  $('#tabCreate').style.display = serverInitialized ? 'none' : '';
  setAuthTab(serverInitialized ? 'login' : 'create');
  window.scrollTo({ top: 0 });
}

function showLoggedOut() {
  if (eventSource) { eventSource.close(); eventSource = null; }
  state = null;
  localStorage.removeItem('al_member_id');
  $('#memberPickWrap').hidden = true;
  loginCtx.members = [];
  loginCtx.selectedId = null;
  showAuth();
}

function updateLoginPinUI() {
  const member = loginCtx.members.find((m) => m.id === loginCtx.selectedId) || null;
  const hasPin = Boolean(member?.hasPin);
  $('#selectedMemberText').hidden = !member;
  if (member) $('#selectedMemberText').textContent = `Seçili üye: ${member.name}`;
  $('#loginPinWrap').hidden = !(loginCtx.pinRequired && member && hasPin);
  $('#loginSetPinWrap').hidden = !(loginCtx.pinRequired && member && !hasPin);
  $('#loginPin').required = Boolean(loginCtx.pinRequired && member && hasPin);
  $('#loginSetPin').required = Boolean(loginCtx.pinRequired && member && !hasPin);
}

function renderMemberGrid() {
  $('#loginFamilyName').textContent = loginCtx.familyName || '';
  $('#memberGrid').innerHTML = loginCtx.members
    .map(
      (m) => `
        <button type="button" class="member-pick ${m.id === loginCtx.selectedId ? 'selected' : ''}" data-member-id="${esc(m.id)}">
          ${avatarHTML(m)}
          <span>${esc(m.name)}</span>
          ${m.hasPin ? '<span class="tag">PIN\'li</span>' : ''}
        </button>`,
    )
    .join('');
  updateLoginPinUI();
}

function enterApp(dataState) {
  state = dataState;
  if (state.currentMemberId) localStorage.setItem('al_member_id', state.currentMemberId);
  $('#authView').hidden = true;
  $('#appView').hidden = false;
  buildSelects();
  renderAll();
  connectSSE();
  window.scrollTo({ top: 0 });
}

function onAuthSuccess(data) {
  enterApp(data.state);
  toast(`Hoş geldiniz, ${data.member?.name || ''}!`);
}

// ---------- Ana görünüm ----------

function setView(view) {
  ui.view = view;
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  ['list', 'markets', 'history', 'settings'].forEach((v) => {
    $(`#view-${v}`).hidden = v !== view;
  });
  window.scrollTo({ top: 0 });
  renderAll();
}

function buildSelects() {
  if (!state) return;
  const activeMarkets = state.markets.filter((m) => m.active);
  const currentNew = $('#newItemMarket').value || '';
  $('#newItemMarket').innerHTML =
    '<option value="">Genel</option>' +
    activeMarkets.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  if (activeMarkets.some((m) => m.id === currentNew)) $('#newItemMarket').value = currentNew;

  const currentFilter = $('#marketFilter').value || 'all';
  $('#marketFilter').innerHTML =
    '<option value="all">Tüm marketler</option>' +
    activeMarkets.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('') +
    state.markets.filter((m) => !m.active).map((m) => `<option value="${esc(m.id)}">${esc(m.name)} (pasif)</option>`).join('');
  const keep = ui.marketId !== 'all' && state.markets.some((m) => m.id === ui.marketId) ? ui.marketId : currentFilter;
  $('#marketFilter').value = keep === 'all' || state.markets.some((m) => m.id === keep) ? keep : 'all';
  ui.marketId = $('#marketFilter').value;
}

function renderHeader() {
  if (!state) return;
  $('#familyNameSub').textContent = state.family?.name || '';
  const m = me();
  $('#currentMemberChip').innerHTML = m ? `${avatarHTML(m)}<span>${esc(m.name)}</span>` : '';
  const activeCount = state.items.filter((i) => i.status === 'active' && itemListId(i) === activeListId()).length;
  const badge = $('#navActiveCount');
  badge.hidden = activeCount === 0;
  badge.textContent = activeCount;
  const days = state.settings?.boughtRetentionDays;
  $('#retentionNote').textContent =
    days === null || days === undefined
      ? 'Alınan ürünler otomatik silinmez; dilediğinizde Ayarlar\u2019dan elle temizleyebilirsiniz. Fiyat özetleri korunur.'
      : `Alınan ürünler ${days} gün sonra otomatik silinir; fiyat karşılaştırma özetleri korunur.`;
}

function renderListSwitcher() {
  if (!state) return;
  const wrap = $('#listChips');
  if (!wrap) return;
  const act = activeListId();
  const ordered = [...(state.lists || [])].sort(
    (a, b) => (b.id === act ? 1 : 0) - (a.id === act ? 1 : 0) || (a.sort ?? 0) - (b.sort ?? 0),
  );
  wrap.innerHTML = ordered
    .map((list) => {
      const items = state.items.filter((i) => itemListId(i) === list.id);
      const done = items.length > 0 && items.every((i) => i.status === 'bought');
      const dotCls = done ? 'done' : items.length ? '' : 'empty';
      const statusTxt = done ? 'Tamamlandı' : items.length ? 'Aktif' : 'Boş';
      const sel = list.id === act;
      return `
        <span class="list-chip ${sel ? 'selected' : ''}" title="${esc(statusTxt)}">
          <button type="button" class="list-chip-main" data-action="activate-list" data-id="${esc(list.id)}" aria-label="${esc(list.name)} listesini ${sel ? 'görüntüle' : 'aktif yap'}">
            <span class="list-dot ${dotCls}"></span>${esc(list.name)}
          </button>
          <button type="button" class="list-chip-menu" data-action="manage-list" data-id="${esc(list.id)}" aria-label="${esc(list.name)} liste ayarları">•••</button>
        </span>`;
    })
    .join('');
}

function isFrequentName(name) {
  return (state?.frequent || []).some((e) => trLower(e.name) === trLower(name));
}

function renderFrequent() {
  if (!state) return;
  const list = state.frequent || [];
  $('#frequentCount').textContent = list.length ? `${list.length} ürün` : '';
  $('#frequentEmpty').hidden = list.length > 0;
  $('#frequentChips').innerHTML = list
    .map((entry) => {
      const market = entry.marketId ? marketById(entry.marketId) : null;
      const sub = [entry.quantityText, market?.name].filter(Boolean).join(' · ');
      return `
        <span class="freq-chip" title="${esc(entry.name)}">
          <button type="button" class="freq-main" data-action="add-frequent" data-id="${esc(entry.id)}" aria-label="${esc(entry.name)} listeye ekle">
            <span class="freq-star">${ICONS.star}</span><span class="freq-name">${esc(entry.name)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}
          </button>
          <button type="button" class="freq-del" data-action="delete-frequent" data-id="${esc(entry.id)}" aria-label="${esc(entry.name)} sık alınanlardan çıkar" title="Sık alınanlardan çıkar">×</button>
        </span>`;
    })
    .join('');
}

function marketTagHTML(item) {
  if (!item.marketId) return '<span class="tag">Genel</span>';
  const m = marketById(item.marketId);
  if (!m) return '<span class="tag">Silinmiş market</span>';
  return `<span class="tag"><span class="dot" style="background:${esc(m.color)}"></span>${esc(m.name)}</span>`;
}

function itemRowHTML(item) {
  const bought = item.status === 'bought';
  const adder = memberById(item.addedBy);
  const buyer = memberById(item.boughtBy);
  const qtyBit = item.quantityText ? `<span class="tag">${esc(item.quantityText)}</span>` : '';
  const priceBit = bought
    ? item.priceCents !== null && item.priceCents !== undefined
      ? `<button type="button" class="btn ghost small-btn item-price" data-action="price-item" data-id="${esc(item.id)}" aria-label="Fiyatı düzenle">${fmtMoney(item.priceCents)}</button>`
      : `<button type="button" class="btn ghost small-btn" data-action="price-item" data-id="${esc(item.id)}">+ fiyat</button>`
    : '';
  return `
    <article class="item-row ${bought ? 'is-bought' : ''}">
      <button type="button" class="buy-check ${bought ? 'done' : ''}" data-action="${bought ? 'undo-item' : 'toggle-buy'}" data-id="${esc(item.id)}"
        aria-label="${bought ? 'Alındıyı geri al' : 'Alındı olarak işaretle'}" title="${bought ? 'Geri al' : 'Aldım'}">${bought ? ICONS.check : ''}</button>
      <div class="item-main">
        <button type="button" class="item-name" data-action="open-item" data-id="${esc(item.id)}">${esc(item.name)}</button>
        <div class="item-meta">
          ${qtyBit}
          ${marketTagHTML(item)}
          <span>${adder ? avatarHTML(adder) : ''} ${esc(adder?.name || 'Eski üye')} · ${esc(fmtDateTime(item.addedAt))} ekledi</span>
          ${bought ? `<span>· ${esc(buyer?.name || 'Eski üye')} aldı (${esc(fmtDateTime(item.boughtAt))})</span>` : ''}
          ${priceBit}
        </div>
        ${item.note ? `<p class="item-note">${esc(item.note)}</p>` : ''}
      </div>
      <div class="item-actions">
        ${bought ? '' : `<button type="button" class="icon-btn" data-action="edit-item" data-id="${esc(item.id)}" aria-label="Düzenle">${ICONS.edit}</button>`}
        <button type="button" class="icon-btn danger" data-action="delete-item" data-id="${esc(item.id)}" aria-label="Sil">${ICONS.trash}</button>
      </div>
    </article>`;
}

function filteredItems() {
  let items = state.items.filter((i) => itemListId(i) === activeListId());
  if (ui.filter === 'active') items = items.filter((i) => i.status === 'active');
  else if (ui.filter === 'bought') items = items.filter((i) => i.status === 'bought');
  if (ui.marketId !== 'all') items = items.filter((i) => i.marketId === ui.marketId);
  if (ui.query) {
    items = items.filter((i) => trLower(`${i.name} ${i.quantityText} ${i.note}`).includes(ui.query));
  }
  return items;
}

function renderReceipt(scopeItems) {
  const el = $('#listReceipt');
  if (!el) return;
  if (!scopeItems.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const bought = scopeItems.filter((i) => i.status === 'bought');
  const priced = bought.filter((i) => i.priceCents !== null && i.priceCents !== undefined);
  const total = priced.reduce((s, i) => s + i.priceCents, 0);
  const unpriced = bought.length - priced.length;
  const activeCount = scopeItems.length - bought.length;
  const scopeName =
    ui.marketId === 'all' ? listById(activeListId())?.name || 'Genel liste' : marketById(ui.marketId)?.name || 'Market';
  const label = bought.length === 0 ? 'Fiş henüz boş' : unpriced > 0 ? 'Kabaca toplam' : 'Net toplam';
  el.hidden = false;
  el.innerHTML = `
    <div class="receipt-head"><span>FİŞ</span><span>${esc(scopeName)}</span></div>
    <div class="receipt-row"><span>Alınan ürün</span><strong>${bought.length}</strong></div>
    <div class="receipt-row"><span>Bekleyen ürün</span><strong>${activeCount}</strong></div>
    ${unpriced ? `<div class="receipt-row"><span>Fiyatsız ürün</span><strong>${unpriced}</strong></div>` : ''}
    <div class="receipt-total"><span>${esc(label)}</span><span class="amt">${priced.length ? fmtMoney(total) : '—'}</span></div>
    ${unpriced ? `<p class="receipt-note">${unpriced} ürünün fiyatı yok; toplam eksik olabilir.</p>` : ''}
    ${bought.length === 0 ? '<p class="receipt-note">Ürünler alındıkça fiş toplamı burada belirir.</p>' : ''}`;
}

function renderItems() {
  if (!state) return;
  const market = ui.marketId !== 'all' ? marketById(ui.marketId) : null;
  const activeList = listById(activeListId());
  $('#listTitle').textContent = market ? market.name : activeList?.name || 'Genel Liste';
  $('#listSubtitle').textContent = market
    ? `${activeList?.name || 'Genel'} listesi · ${market.name} marketi`
    : 'Ailenin ortak alışveriş listesi';
  $('#clearMarketFilter').hidden = !market;

  // Kapsam durumu (genel veya seçili market): ürünler silinene kadar görünür kalır
  const scopeItems = state.items.filter(
    (i) => itemListId(i) === activeListId() && (ui.marketId === 'all' || i.marketId === ui.marketId),
  );
  const statusTag = $('#listStatusTag');
  if (statusTag) {
    if (!scopeItems.length) {
      statusTag.hidden = true;
    } else {
      const done = scopeItems.every((i) => i.status === 'bought');
      statusTag.hidden = false;
      statusTag.textContent = done ? 'Tamamlandı' : 'Aktif';
      statusTag.classList.toggle('is-done', done);
    }
  }

  $$('.chip[data-filter]').forEach((c) => c.classList.toggle('active', c.dataset.filter === ui.filter));

  const items = filteredItems();
  const active = items.filter((i) => i.status === 'active').sort((a, b) => new Date(a.addedAt) - new Date(b.addedAt));
  const bought = items.filter((i) => i.status === 'bought').sort((a, b) => new Date(b.boughtAt) - new Date(a.boughtAt));

  let html = '';
  const showActive = ui.filter !== 'bought';
  const showBought = ui.filter !== 'active';
  if (showActive) {
    html += `<h3 class="group-title">Bekleyenler <span class="count">${active.length} ürün</span></h3>`;
    html += active.length ? active.map(itemRowHTML).join('') : '<div class="empty-state">Bekleyen ürün yok. Yukarıdan ilk ürünü ekleyin.</div>';
  }
  if (showBought) {
    html += `<h3 class="group-title">Alınanlar <span class="count">${bought.length} ürün</span></h3>`;
    html += bought.length ? bought.map(itemRowHTML).join('') : '<div class="empty-state">Henüz alınan ürün yok.</div>';
  }
  if (!items.length && ui.filter === 'all') html = '<div class="empty-state">Liste boş. İlk ürünü ekleyin!</div>';
  $('#itemsContainer').innerHTML = html;
  renderReceipt(scopeItems);
}

function renderMarkets() {
  if (!state) return;
  const active = state.markets.filter((m) => m.active).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  const inactive = state.markets.filter((m) => !m.active);
  const todayStr = new Date().toDateString();

  const cardHTML = (m) => {
    const actId = activeListId();
    const activeCount = state.items.filter((i) => i.marketId === m.id && i.status === 'active' && itemListId(i) === actId).length;
    const todayTotal = state.items
      .filter((i) => i.marketId === m.id && i.status === 'bought' && itemListId(i) === actId && new Date(i.boughtAt).toDateString() === todayStr)
      .reduce((sum, i) => sum + (i.priceCents || 0), 0);
    const marketItems = state.items.filter((i) => i.marketId === m.id && itemListId(i) === actId);
    const isDone = marketItems.length > 0 && activeCount === 0;
    const statusTag = isDone
      ? '<span class="tag market-done">Tamamlandı</span>'
      : marketItems.length
        ? '<span class="tag market-active">Aktif</span>'
        : '<span class="tag">Boş</span>';
    return `
      <article class="market-card ${isDone ? 'is-done' : ''}" style="--mcolor:${esc(m.color)}">
        <h3>${esc(m.name)}</h3>
        <p>${statusTag}</p>
        <div class="market-stats">
          <div><span class="num">${activeCount}</span><span class="lbl">bekleyen</span></div>
          <div><span class="num">${fmtMoney(todayTotal)}</span><span class="lbl">bugün</span></div>
        </div>
        <button type="button" class="btn primary" data-action="open-market" data-id="${esc(m.id)}">Listeyi Aç</button>
        <div class="market-edit-row">
          <button type="button" class="btn small-btn" data-action="edit-market" data-id="${esc(m.id)}">Düzenle</button>
        </div>
      </article>`;
  };

  $('#marketsGrid').innerHTML = active.length
    ? active.map(cardHTML).join('')
    : '<div class="empty-state">Aktif market yok. Yeni market ekleyin.</div>';
  $('#inactiveMarkets').innerHTML = inactive.length
    ? `<h3 class="section-title">Pasif marketler</h3><div class="cards-grid">${inactive.map(cardHTML).join('')}</div>`
    : '';
}

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function renderHistory() {
  if (!state) return;
  const bought = state.items.filter((i) => i.status === 'bought');
  const now = new Date();
  const today = startOfDay(now).getTime();
  const weekAgo = today - 6 * 24 * 3600 * 1000;
  const sum = (list) => list.reduce((s, i) => s + (i.priceCents || 0), 0);
  const todayItems = bought.filter((i) => new Date(i.boughtAt).getTime() >= today);
  const weekItems = bought.filter((i) => new Date(i.boughtAt).getTime() >= weekAgo);

  const fmtTotal = (list) =>
    list.some((i) => i.priceCents !== null && i.priceCents !== undefined) ? fmtMoney(sum(list)) : '—';
  $('#historyStats').innerHTML = `
    <div class="stat-card"><div class="num">${fmtTotal(todayItems)}</div><div class="lbl">Bugün harcanan</div></div>
    <div class="stat-card"><div class="num">${fmtTotal(weekItems)}</div><div class="lbl">Son 7 gün</div></div>
    <div class="stat-card"><div class="num">${state.items.filter((i) => i.status === 'active').length}</div><div class="lbl">Bekleyen ürün</div></div>`;

  const byMarket = new Map();
  for (const i of bought) {
    const key = i.marketId || 'genel';
    const name = i.marketId ? marketById(i.marketId)?.name || 'Silinmiş market' : 'Genel';
    const cur = byMarket.get(key) || { name, total: 0, count: 0, priced: 0 };
    cur.count += 1;
    if (i.priceCents !== null && i.priceCents !== undefined) { cur.total += i.priceCents; cur.priced += 1; }
    byMarket.set(key, cur);
  }
  $('#marketTotals').innerHTML = byMarket.size
    ? [...byMarket.values()].sort((a, b) => b.total - a.total).map((r) => `
        <div class="total-row"><span class="who">${esc(r.name)} <span class="sub">${r.count} alım${r.count - r.priced ? ` · ${r.count - r.priced} fiyatsız` : ''}</span></span><span class="amt">${fmtMoney(r.total)}</span></div>`).join('')
    : '<p class="muted">Kayıt yok.</p>';

  const byMember = new Map();
  for (const i of bought) {
    const m = memberById(i.boughtBy);
    const key = i.boughtBy || 'eski';
    const cur = byMember.get(key) || { member: m, total: 0, count: 0 };
    cur.count += 1;
    cur.total += i.priceCents || 0;
    byMember.set(key, cur);
  }
  $('#memberTotals').innerHTML = byMember.size
    ? [...byMember.values()].sort((a, b) => b.total - a.total).map((r) => `
        <div class="total-row"><span class="who">${avatarHTML(r.member)} ${esc(r.member?.name || 'Eski üye')} <span class="sub">${r.count} alım</span></span><span class="amt">${fmtMoney(r.total)}</span></div>`).join('')
    : '<p class="muted">Kayıt yok.</p>';

  const sorted = bought.slice().sort((a, b) => new Date(b.boughtAt) - new Date(a.boughtAt));
  $('#historyItems').innerHTML = sorted.length
    ? sorted.map((item) => `
        <article class="item-row is-bought">
          <div class="item-main">
            <span class="item-name" style="cursor:default">${esc(item.name)}</span>
            <div class="item-meta">
              ${item.quantityText ? `<span class="tag">${esc(item.quantityText)}</span>` : ''}
              ${marketTagHTML(item)}
              ${itemListId(item) !== activeListId() && listById(itemListId(item)) ? `<span class="tag">${esc(listById(itemListId(item)).name)}</span>` : ''}
              <span>${esc(memberName(item.boughtBy))} aldı · ${esc(fmtDateTime(item.boughtAt))}</span>
              ${item.priceCents !== null && item.priceCents !== undefined ? `<span class="item-price">${fmtMoney(item.priceCents)}</span>` : '<span>fiyatsız</span>'}
            </div>
          </div>
          <div class="item-actions">
            <button type="button" class="icon-btn" data-action="repeat-item" data-id="${esc(item.id)}" title="Tekrar listeye ekle" aria-label="Tekrar listeye ekle">${ICONS.repeat}</button>
          </div>
        </article>`).join('')
    : '<div class="empty-state">Henüz alınan ürün kaydı yok.</div>';

  renderMonthly();
  renderPriceComparisons();
}

function renderPriceComparisons() {
  if (!state) return;
  const groups = comparisonGroups({ query: ui.priceQuery });
  $('#priceComparisons').innerHTML = comparisonHTML(groups);
}

function renderMonthly() {
  if (!state) return;
  const wrap = $('#monthlyTotals');
  if (!wrap) return;
  const monthly = state.monthly || {};
  const keys = Object.keys(monthly).sort().reverse();
  if (!keys.length) {
    wrap.innerHTML = '<p class="muted">Henüz aylık kayıt yok. Ürün alınca aylık toplam burada birikir.</p>';
    return;
  }
  const now = new Date();
  const nowKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  wrap.innerHTML = keys
    .map((key, idx) => {
      const m = monthly[key] || {};
      const total = m.totalCents || 0;
      const priced = m.pricedCount || 0;
      const unpriced = m.unpricedCount || 0;
      const d = new Date(`${key}-02T12:00:00`);
      const monthName = Number.isNaN(d.getTime())
        ? key
        : d.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' });
      const label = priced === 0 ? 'Fiyat girilmedi' : unpriced > 0 ? 'Kabaca toplam' : 'Net toplam';
      const prev = idx + 1 < keys.length ? monthly[keys[idx + 1]] : null;
      let diffHTML = '';
      if (prev && prev.totalCents > 0 && total > 0) {
        const pct = ((total - prev.totalCents) / prev.totalCents) * 100;
        const sign = pct > 0 ? '+' : '';
        const cls = pct > 0 ? 'up' : pct < 0 ? 'down' : '';
        diffHTML = `<span class="month-diff ${cls}">önceki kayda göre ${sign}${pct.toFixed(1).replace('.', ',')}%</span>`;
      }
      const byEntries = Object.entries(m.byMarket || {}).sort((a, b) => b[1] - a[1]);
      const byListEntries = Object.values(m.byList || {})
        .filter((v) => v && v.cents > 0)
        .sort((a, b) => b.cents - a.cents);
      return `
        <article class="month-card ${key === nowKey ? 'current' : ''}">
          <div class="month-top">
            <h4>${esc(monthName)} ${key === nowKey ? '<span class="tag cheapest">Bu ay</span>' : ''}</h4>
            <div class="month-amount">${priced ? fmtMoney(total) : '—'}</div>
          </div>
          <div class="month-meta">
            <span class="tag">${esc(label)}</span>
            <span>${priced} fiyatlı alım</span>
            ${unpriced ? `<span>${unpriced} fiyatsız</span>` : ''}
            ${diffHTML}
          </div>
          ${byEntries.length ? `<div class="month-markets"><span class="month-break-label">Market</span>${byEntries.map(([name, cents]) => `<span class="tag">${esc(name)} · ${fmtMoney(cents)}</span>`).join('')}</div>` : ''}
          ${byListEntries.length ? `<div class="month-markets"><span class="month-break-label">Liste</span>${byListEntries.map((v) => `<span class="tag">${esc(v.name)} · ${fmtMoney(v.cents)}</span>`).join('')}</div>` : ''}
        </article>`;
    })
    .join('');
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

async function renderPushSettings() {
  const wrap = $('#pushSettings');
  if (!wrap || !state) return;
  if (wrap.contains(document.activeElement)) return;

  const supported = 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;
  if (!supported || !window.isSecureContext) {
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
    wrap.innerHTML = `<p class="muted">Bu cihazda push bildirimi kullanılamıyor.${!window.isSecureContext ? ' Bildirimler için uygulamanın <strong>https://</strong> adresinden veya <strong>localhost</strong> üzerinden açılması gerekir.' : ''}${isIOS ? " iPhone/iPad'de önce uygulamayı ana ekrana ekleyin." : ''}</p>`;
    return;
  }

  let existing = null;
  try {
    const registration = await navigator.serviceWorker.ready;
    existing = await registration.pushManager.getSubscription().catch(() => null);
  } catch { /* abonelik kontrol edilemedi */ }
  if (wrap.contains(document.activeElement)) return;

  if (Notification.permission === 'denied') {
    wrap.innerHTML = '<p class="muted">Bildirim izni reddedilmiş. Tarayıcı site ayarlarından izin verip sayfayı yenileyin.</p>';
    return;
  }

  wrap.innerHTML = `
    <p class="muted">Başkasının eklediği/alığı ürünler, tamamlanan listeler ve aktif liste değişiklikleri için anında bildirim alın.</p>
    <div class="push-actions">
      ${existing
        ? '<button type="button" class="btn" id="pushTestBtn">Test Bildirimi</button><button type="button" class="btn danger" id="pushDisableBtn">Bildirimleri Kapat</button>'
        : '<button type="button" class="btn primary" id="pushEnableBtn">Bildirimleri Aç</button>'}
    </div>
    ${existing ? '<p class="hint">Bu cihazda bildirimler açık.</p>' : ''}`;

  const enableBtn = $('#pushEnableBtn');
  if (enableBtn) {
    enableBtn.addEventListener('click', async () => {
      try {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          toast('Bildirim izni verilmedi.', 'error');
          await renderPushSettings();
          return;
        }
        const { publicKey } = await api('/api/push/vapid-public-key');
        const registration = await navigator.serviceWorker.ready;
        const sub = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
        await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
        toast('Bildirimler açıldı.');
      } catch (err) {
        toast(err.message || 'Bildirimler açılamadı.', 'error');
      }
      await renderPushSettings();
    });
  }

  const testBtn = $('#pushTestBtn');
  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      try {
        const res = await api('/api/push/test', { method: 'POST', body: {} });
        toast(
          res.sent ? `Test bildirimi gönderildi (${res.sent} cihaza).` : 'Test bildirimi gönderilemedi. İzni ve cihazı kontrol edin.',
          res.sent ? '' : 'error',
        );
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  const disableBtn = $('#pushDisableBtn');
  if (disableBtn) {
    disableBtn.addEventListener('click', async () => {
      try {
        const registration = await navigator.serviceWorker.ready;
        const sub = await registration.pushManager.getSubscription();
        if (sub) {
          await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
          await sub.unsubscribe();
        }
        toast('Bildirimler kapatıldı.');
      } catch (err) { toast(err.message, 'error'); }
      await renderPushSettings();
    });
  }
}

function renderSettings() {
  if (!state) return;
  void renderPushSettings();
  const m = me();
  const family = state.family;

  $('#familySettings').innerHTML = `
    <div class="setting-row">
      <div class="desc"><strong>${esc(family?.name || '')}</strong><span class="muted small">Aile adı</span></div>
    </div>
    <div class="setting-row">
      <div class="desc"><strong>Davet kodu</strong><span class="muted small">Bu kodu aile bireyleriyle paylaşın; yeni üyeler bununla katılabilir.</span></div>
      <span class="invite-code">${esc(family?.inviteCode || '')}</span>
      <button type="button" class="btn small-btn" data-action="copy-invite">Kopyala</button>
    </div>
    <div class="setting-row">
      <div class="desc"><strong>PIN koruması</strong><span class="muted small">${family?.pinRequired ? 'Açık: girişte PIN istenir.' : 'Kapalı: yalnızca isimle giriş yapılır.'}</span></div>
    </div>`;

  if (document.activeElement?.id !== 'profileName' && document.activeElement?.id !== 'profileColor') {
    if (m) {
      $('#profileName').value = m.name;
      $('#profileColor').value = m.color || '#0f766e';
    }
  }

  // PIN kartı (odak bu alandaysa yeniden çizme: canlı senkron yazılan PIN'i silmesin)
  const pinFocused = $('#pinSettings').contains(document.activeElement);
  if (!pinFocused && m?.hasPin) {
    $('#pinSettings').innerHTML = `
      <form id="pinForm">
        <label>Mevcut PIN <input id="pinCurrent" type="password" inputmode="numeric" maxlength="8" placeholder="Mevcut PIN" required></label>
        <label>Yeni PIN <input id="pinNew" type="password" inputmode="numeric" maxlength="8" placeholder="Yeni PIN (4–8 hane)" required></label>
        <div class="modal-actions" style="margin-top:.4rem">
          <button type="button" class="btn" id="pinRemoveBtn" ${family?.pinRequired ? 'disabled title="Ailede PIN zorunluyken kaldırılamaz"' : ''}>PIN'i Kaldır</button>
          <button type="submit" class="btn primary">PIN'i Değiştir</button>
        </div>
        ${family?.pinRequired ? '<p class="hint">Bu ailede PIN zorunlu olduğu için PIN kaldırılamaz; yalnızca değiştirilebilir.</p>' : ''}
      </form>`;
    $('#pinForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/me/pin', { method: 'POST', body: { currentPin: $('#pinCurrent').value, newPin: $('#pinNew').value } });
        toast('PIN güncellendi.');
        document.activeElement?.blur();
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
    });
    const removeBtn = $('#pinRemoveBtn');
    if (removeBtn && !removeBtn.disabled) {
      removeBtn.addEventListener('click', async () => {
        const cur = $('#pinCurrent').value;
        if (!cur) { toast('Kaldırmak için mevcut PIN\'i girin.', 'error'); $('#pinCurrent').focus(); return; }
        try {
          await api('/api/me/pin', { method: 'POST', body: { currentPin: cur, newPin: null } });
          toast('PIN kaldırıldı. Artık yalnızca isimle giriş yapacaksınız.');
          document.activeElement?.blur();
          await refetchState();
        } catch (err) { toast(err.message, 'error'); }
      });
    }
  } else if (!pinFocused) {
    $('#pinSettings').innerHTML = `
      <p class="muted">${family?.pinRequired ? 'Henüz PIN belirlemediniz. Belirlerseniz giriş PIN ile yapılır.' : 'Şu an PIN yok; giriş yalnızca isimle yapılıyor. İsterseniz kendinize PIN koyabilirsiniz.'}</p>
      <form id="pinForm">
        <label>PIN belirle <input id="pinNew2" type="password" inputmode="numeric" maxlength="8" placeholder="4–8 hane" required></label>
        <button type="submit" class="btn primary">PIN Belirle</button>
      </form>`;
    $('#pinForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/me/pin', { method: 'POST', body: { newPin: $('#pinNew2').value } });
        toast('PIN belirlendi.');
        document.activeElement?.blur();
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // Kurucu ayarları
  $('#ownerSettingsCard').style.display = isOwner() ? '' : 'none';
  $('#addMemberForm').style.display = isOwner() ? '' : 'none';
  const ownerFocused = $('#ownerSettings').contains(document.activeElement);
  if (isOwner() && !ownerFocused) {
    const days = state.settings?.boughtRetentionDays;
    $('#ownerSettings').innerHTML = `
      <div class="setting-row">
        <div class="desc"><strong>PIN korumasını aç/kapat</strong><span class="muted small">Açıkken PIN'li üyelerden giriş PIN'i istenir; PIN'siz üyeler ilk girişte belirler.</span></div>
        <label class="switch" aria-label="PIN koruması">
          <input type="checkbox" id="pinToggle" ${family?.pinRequired ? 'checked' : ''}>
          <span class="track"></span>
        </label>
      </div>
      <div class="setting-row">
        <div class="desc"><strong>Alınan ürünleri otomatik silme</strong><span class="muted small">Süre dolan alınan ürünler listeden silinir; fiyat özetleri kalır.</span></div>
        <select id="retentionSelect" aria-label="Otomatik silme süresi">
          <option value="" ${days === null ? 'selected' : ''}>Otomatik silme yok</option>
          <option value="0" ${days === 0 ? 'selected' : ''}>Hemen (temizlikte)</option>
          <option value="1" ${days === 1 ? 'selected' : ''}>1 gün sonra</option>
          <option value="3" ${days === 3 ? 'selected' : ''}>3 gün sonra</option>
          <option value="7" ${days === 7 ? 'selected' : ''}>7 gün sonra</option>
          <option value="14" ${days === 14 ? 'selected' : ''}>14 gün sonra</option>
          <option value="30" ${days === 30 ? 'selected' : ''}>30 gün sonra</option>
        </select>
      </div>
      <div class="setting-row">
        <div class="desc"><strong>Şimdi temizle</strong><span class="muted small">Tüm alınmış ürünleri beklemeden siler (fiyat özetleri korunur).</span></div>
        <button type="button" class="btn small-btn" data-action="cleanup">Alınanları Şimdi Temizle</button>
      </div>`;
    $('#pinToggle').addEventListener('change', async (e) => {
      try {
        await api('/api/settings', { method: 'POST', body: { pinRequired: e.target.checked } });
        toast(e.target.checked ? 'PIN koruması açıldı.' : 'PIN koruması kapatıldı.');
        e.target.blur();
        await refetchState();
      } catch (err) { toast(err.message, 'error'); e.target.checked = !e.target.checked; }
    });
    $('#retentionSelect').addEventListener('change', async (e) => {
      const v = e.target.value === '' ? null : Number(e.target.value);
      try {
        await api('/api/settings', { method: 'POST', body: { boughtRetentionDays: v } });
        toast('Silme süresi güncellendi.');
        e.target.blur();
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  $('#membersList').innerHTML = state.members
    .map((member) => `
      <div class="member-row">
        <span class="who">${avatarHTML(member)} ${esc(member.name)}
          ${member.role === 'owner' ? '<span class="tag">Kurucu</span>' : ''}
          ${member.id === state.currentMemberId ? '<span class="tag">siz</span>' : ''}
          <span class="muted small">${member.hasPin ? 'PIN\'li' : 'PIN\'siz'}</span>
        </span>
        <span class="spacer"></span>
        ${isOwner() && member.id !== state.currentMemberId ? `
          <button type="button" class="btn small-btn" data-action="reset-member-pin" data-id="${esc(member.id)}">PIN Sıfırla</button>
          <button type="button" class="btn small-btn" data-action="delete-member" data-id="${esc(member.id)}">Sil</button>` : ''}
      </div>`)
    .join('');
}

function renderAll() {
  if (!state) return;
  buildSelects();
  renderHeader();
  renderListSwitcher();
  renderFrequent();
  renderItems();
  renderMarkets();
  renderHistory();
  renderSettings();
}

// ---------- Modallar: ürün ----------

function unitOptions(selected) {
  const units = ['', 'adet', 'tane', 'paket', 'kutu', 'koli', 'kg', 'g', 'litre', 'ml', 'şişe', 'kavanoz', 'demet'];
  return units
    .map((u) => `<option value="${esc(u)}" ${u === (selected || '') ? 'selected' : ''}>${u === '' ? '— seç —' : esc(u)}</option>`)
    .join('');
}

function marketOptions(selectedId) {
  const active = state.markets.filter((m) => m.active);
  return (
    `<option value="" ${!selectedId ? 'selected' : ''}>Genel</option>` +
    active.map((m) => `<option value="${esc(m.id)}" ${m.id === selectedId ? 'selected' : ''}>${esc(m.name)}</option>`).join('')
  );
}

function listOptions(selectedId) {
  return (state?.lists || [])
    .map((l) => `<option value="${esc(l.id)}" ${l.id === selectedId ? 'selected' : ''}>${esc(l.name)}</option>`)
    .join('');
}

function openItemModal(item = null) {
  const isNew = !item;
  openModal(`
    ${modalHead(isNew ? 'Ürün Ekle' : 'Ürünü Düzenle')}
    <form id="itemModalForm">
      <label>Ürün adı <input id="imName" required maxlength="60" value="${esc(item?.name || '')}" placeholder="örn. Süt"></label>
      <label>Miktar (serbest metin) <input id="imQtyText" maxlength="60" value="${esc(item?.quantityText || '')}" placeholder="örn. 2 adet"></label>
      <div class="more-grid">
        <label>Sayı <input id="imQtyValue" type="number" min="0" step="any" inputmode="decimal" value="${item?.quantityValue ?? ''}" placeholder="2"></label>
        <label>Birim <select id="imUnit">${unitOptions(item?.quantityUnit)}</select></label>
      </div>
      <label>Liste <select id="imList">${listOptions(itemListId(item) || activeListId())}</select></label>
      <label>Market <select id="imMarket">${marketOptions(item?.marketId)}</select></label>
      <label>Not <input id="imNote" maxlength="200" value="${esc(item?.note || '')}" placeholder="Not (opsiyonel)"></label>
      <p class="hint">Miktar/birim girerseniz bu ürünün fiyatı marketler arasında birim fiyat olarak karşılaştırılır.</p>
      <div class="modal-actions">
        <button type="button" class="btn" data-action="close-modal">Vazgeç</button>
        <button type="submit" class="btn primary">${isNew ? 'Ekle' : 'Kaydet'}</button>
      </div>
    </form>`);
  $('#itemModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      name: $('#imName').value.trim(),
      quantityText: $('#imQtyText').value.trim(),
      quantityValue: $('#imQtyValue').value === '' ? null : Number($('#imQtyValue').value),
      quantityUnit: $('#imUnit').value || null,
      marketId: $('#imMarket').value || null,
      listId: $('#imList').value || null,
      note: $('#imNote').value.trim(),
    };
    try {
      if (isNew) await api('/api/items', { method: 'POST', body });
      else await api(`/api/items/${encodeURIComponent(item.id)}`, { method: 'PATCH', body });
      closeModal();
      toast(isNew ? 'Ürün eklendi.' : 'Ürün güncellendi.');
      await refetchState();
    } catch (err) { modalError(err.message); }
  });
}

function pricePreviewText(item, cents) {
  if (cents === null || !item.quantityValue) return '';
  const unitPrice = Math.round(cents / Number(item.quantityValue));
  return `Birim fiyat: ${fmtMoney(unitPrice)} / ${item.quantityUnit || ''}`;
}

function openBuyModal(item, mode = 'buy') {
  modalItemId = item.id;
  const isPriceMode = mode === 'price';
  const market = marketById(item.marketId);
  openModal(`
    ${modalHead(isPriceMode ? 'Fiyatı Düzenle' : 'Alındı Olarak İşaretle')}
    <p><strong>${esc(item.name)}</strong>${item.quantityText ? ` · ${esc(item.quantityText)}` : ''} · ${esc(market?.name || 'Genel')}</p>
    <p class="muted small">
      ${isPriceMode ? 'Fiyat bu ürünün market karşılaştırmasına da yazılır.' : 'İsterseniz fiyatı şimdi girin; boş geçerseniz sonra da ekleyebilirsiniz.'}
    </p>
    <form id="buyForm">
      <label>Toplam fiyat (₺) <span class="small muted">(opsiyonel)</span>
        <span class="price-input-wrap">
          <input id="buyPrice" inputmode="decimal" placeholder="0,00" value="${isPriceMode && item.priceCents !== null && item.priceCents !== undefined ? esc((item.priceCents / 100).toFixed(2).replace('.', ',')) : ''}">
          <span class="tl">₺</span>
        </span>
      </label>
      <p class="hint" id="buyPreview">${item.quantityValue ? pricePreviewText(item, item.priceCents ?? null) : ''}</p>
      <div class="modal-actions">
        ${isPriceMode && item.priceCents !== null && item.priceCents !== undefined
          ? '<button type="button" class="btn danger" data-action="clear-price">Fiyatı Kaldır</button>' : ''}
        <button type="button" class="btn" data-action="close-modal">Vazgeç</button>
        <button type="submit" class="btn primary">${isPriceMode ? 'Kaydet' : 'Aldım'}</button>
      </div>
    </form>`);
  const priceInput = $('#buyPrice');
  priceInput.addEventListener('input', () => {
    try {
      const preview = $('#buyPreview');
      if (preview) preview.textContent = pricePreviewText(item, parsePriceInput(priceInput.value));
    } catch { /* yazarken hata gösterme */ }
  });
  $('#buyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    let cents;
    try { cents = parsePriceInput(priceInput.value); } catch (err) { modalError(err.message); return; }
    try {
      if (isPriceMode) await api(`/api/items/${encodeURIComponent(item.id)}/price`, { method: 'POST', body: { priceCents: cents } });
      else await api(`/api/items/${encodeURIComponent(item.id)}/buy`, { method: 'POST', body: { priceCents: cents } });
      closeModal();
      toast(isPriceMode ? 'Fiyat güncellendi.' : 'Alındı olarak işaretlendi.');
      await refetchState();
    } catch (err) { modalError(err.message); }
  });
}

function openDetailModal(item) {
  const market = marketById(item.marketId);
  const bought = item.status === 'bought';
  const groups = comparisonGroups({ productName: item.name, unit: item.quantityValue || item.quantityUnit ? item.quantityUnit : undefined });
  const frequentBit = isFrequentName(item.name)
    ? '<button type="button" class="btn" disabled>Sık Alınanlarda ✓</button>'
    : `<button type="button" class="btn" data-action="add-to-frequent" data-id="${esc(item.id)}"><span class="freq-star">${ICONS.star}</span> Sık'a Ekle</button>`;
  openModal(`
    ${modalHead('Ürün Detayı')}
    <p style="font-size:1.15rem;margin-bottom:.2rem"><strong>${esc(item.name)}</strong></p>
    <div class="detail-grid">
      <div><div class="k">Miktar</div><div class="v">${esc(item.quantityText || '—')}</div></div>
      <div><div class="k">Market</div><div class="v">${esc(market?.name || 'Genel')}</div></div>
      <div><div class="k">Ekleyen</div><div class="v">${esc(memberName(item.addedBy))} · ${esc(fmtDateTime(item.addedAt))}</div></div>
      <div><div class="k">Durum</div><div class="v">${bought ? `${esc(memberName(item.boughtBy))} aldı · ${esc(fmtDateTime(item.boughtAt))}` : 'Bekliyor'}</div></div>
      ${bought ? `<div><div class="k">Fiyat</div><div class="v">${item.priceCents !== null && item.priceCents !== undefined ? fmtMoney(item.priceCents) : 'Girilmedi'}</div></div>` : ''}
    </div>
    ${item.note ? `<p class="hint">Not: ${esc(item.note)}</p>` : ''}
    <h3 style="margin-top:1rem">Market fiyatları</h3>
    <p class="muted small">Bu ürünün kaydedilmiş son fiyatları:</p>
    ${comparisonHTML(groups)}
    <div class="modal-actions">
      <button type="button" class="btn" data-action="close-modal">Kapat</button>
      ${frequentBit}
      ${bought
        ? `<button type="button" class="btn" data-action="price-item" data-id="${esc(item.id)}">Fiyatı Düzenle</button>
           <button type="button" class="btn primary" data-action="undo-item" data-id="${esc(item.id)}">Geri Al</button>`
        : `<button type="button" class="btn" data-action="edit-item" data-id="${esc(item.id)}">Düzenle</button>
           <button type="button" class="btn primary" data-action="toggle-buy" data-id="${esc(item.id)}">Aldım</button>`}
    </div>`);
}

function openMarketModal(market = null) {
  openModal(`
    ${modalHead(market ? 'Market Düzenle' : 'Market Ekle')}
    <form id="marketModalForm">
      <label>Market adı <input id="mmName" required maxlength="40" value="${esc(market?.name || '')}" placeholder="örn. Yerel Market"></label>
      <label>Rengi <input id="mmColor" type="color" value="${esc(market?.color || '#0f766e')}"></label>
      ${market ? `<label class="check-row"><input type="checkbox" id="mmActive" ${market.active ? 'checked' : ''}><span>Aktif <small>(pasif market yeni ürünlerde görünmez)</small></span></label>` : ''}
      <div class="modal-actions">
        <button type="button" class="btn" data-action="close-modal">Vazgeç</button>
        <button type="submit" class="btn primary">${market ? 'Kaydet' : 'Ekle'}</button>
      </div>
    </form>`);
  $('#marketModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { name: $('#mmName').value.trim(), color: $('#mmColor').value };
    if (market) body.active = $('#mmActive').checked;
    try {
      if (market) await api(`/api/markets/${encodeURIComponent(market.id)}`, { method: 'PATCH', body });
      else await api('/api/markets', { method: 'POST', body });
      closeModal();
      toast('Market kaydedildi.');
      await refetchState();
    } catch (err) { modalError(err.message); }
  });
}

function openNewListModal() {
  openModal(`
    ${modalHead('Yeni Liste Oluştur')}
    <form id="newListForm">
      <label>Liste adı <input id="nlName" required maxlength="40" placeholder="örn. Davet"></label>
      <p class="hint">Yeni liste hemen aktif olur ve herkes görür. Sık alınanlar ve fiyat geçmişi tüm listelerle ortak kalır.</p>
      <div class="modal-actions">
        <button type="button" class="btn" data-action="close-modal">Vazgeç</button>
        <button type="submit" class="btn primary">Oluştur ve Aktif Yap</button>
      </div>
    </form>`);
  $('#newListForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/lists', { method: 'POST', body: { name: $('#nlName').value.trim() } });
      closeModal();
      toast(`"${res.list.name}" oluşturuldu ve aktif yapıldı.`);
      await refetchState();
    } catch (err) { modalError(err.message); }
  });
}

function openListManage(list) {
  if (!list) return;
  const canManage = canManageList(list);
  const items = state.items.filter((i) => itemListId(i) === list.id);
  const done = items.length > 0 && items.every((i) => i.status === 'bought');
  const isActive = list.id === activeListId();
  const statusTxt = done ? 'Tamamlandı' : items.length ? 'Aktif' : 'Boş';
  openModal(`
    ${modalHead('Liste Yönetimi')}
    <p><strong>${esc(list.name)}</strong> · ${esc(statusTxt)} · ${items.length} ürün</p>
    <p class="muted small">Oluşturan: ${esc(memberName(list.createdBy))}${canManage ? '' : ' (yönetim yalnızca oluşturana ve kurulucuya aittir)'}</p>
    <form id="listRenameForm">
      <label>Liste adı <input id="lmName" required maxlength="40" value="${esc(list.name)}" ${canManage ? '' : 'disabled'}></label>
      <div class="modal-actions">
        ${isActive ? '' : '<button type="button" class="btn" id="lmActivate">Aktif Yap</button>'}
        <button type="submit" class="btn primary" ${canManage ? '' : 'disabled'}>Yeni Adı Kaydet</button>
      </div>
    </form>
    ${canManage ? `<div class="modal-actions"><button type="button" class="btn danger" id="lmDelete" ${isActive ? 'disabled' : ''}>${isActive ? 'Aktif liste silinemez' : 'Listeyi Sil'}</button></div>` : ''}
    ${isActive ? '<p class="hint">Aktif listeyi silmek için önce başka bir listeyi aktif yapın.</p>' : ''}
    <div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Kapat</button></div>`);

  const activateBtn = $('#lmActivate');
  if (activateBtn) {
    activateBtn.addEventListener('click', async () => {
      try {
        await api(`/api/lists/${encodeURIComponent(list.id)}/activate`, { method: 'POST', body: {} });
        closeModal();
        toast(`"${list.name}" aktif liste yapıldı.`);
        await refetchState();
      } catch (err) { modalError(err.message); }
    });
  }
  $('#listRenameForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/lists/${encodeURIComponent(list.id)}`, { method: 'PATCH', body: { name: $('#lmName').value.trim() } });
      closeModal();
      toast('Liste adı güncellendi.');
      await refetchState();
    } catch (err) { modalError(err.message); }
  });
  const deleteBtn = $('#lmDelete');
  if (deleteBtn && !deleteBtn.disabled) {
    deleteBtn.addEventListener('click', async () => {
      if (!deleteBtn.dataset.armed) {
        deleteBtn.dataset.armed = '1';
        deleteBtn.textContent = `Emin misiniz? "${list.name}" ve içindeki ${items.length} ürün silinecek — tekrar basın`;
        return;
      }
      try {
        await api(`/api/lists/${encodeURIComponent(list.id)}`, { method: 'DELETE' });
        closeModal();
        toast(`"${list.name}" listesi silindi.`);
        await refetchState();
      } catch (err) { modalError(err.message); }
    });
  }
}

function openResetPinModal(member) {
  openModal(`
    ${modalHead(`${member.name} — PIN Sıfırla`)}
    <form id="resetPinForm">
      <label>Yeni PIN <input id="rpPin" type="password" inputmode="numeric" maxlength="8" placeholder="Boş bırakırsanız PIN kaldırılır"></label>
      <p class="hint">Üye bir sonraki girişinde ${state.family?.pinRequired ? 'bu PIN ile girer (ya da ilk girişte kendine PIN belirler).' : 'PIN\'siz giriş yapabilir ya da kendine PIN koyabilir.'}</p>
      <div class="modal-actions">
        <button type="button" class="btn" data-action="close-modal">Vazgeç</button>
        <button type="submit" class="btn primary">Kaydet</button>
      </div>
    </form>`);
  $('#resetPinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = $('#rpPin').value.trim();
    try {
      await api(`/api/members/${encodeURIComponent(member.id)}/reset-pin`, { method: 'POST', body: { pin: pin || null } });
      closeModal();
      toast('Üye PIN\'i güncellendi.');
      await refetchState();
    } catch (err) { modalError(err.message); }
  });
}

// ---------- Olaylar ----------

function getItem(id) {
  return state?.items.find((i) => i.id === id) || null;
}

async function handleAction(action, el) {
  const id = el.dataset.id;

  if (action === 'close-modal') { closeModal(); return; }

  if (action === 'clear-price') {
    const item = getItem(modalItemId);
    if (!item) return;
    try {
      await api(`/api/items/${encodeURIComponent(item.id)}/price`, { method: 'POST', body: { priceCents: null } });
      closeModal();
      toast('Fiyat kaldırıldı.');
      await refetchState();
    } catch (err) { modalError(err.message); }
    return;
  }

  if (!state) return;
  const item = id ? getItem(id) : null;

  switch (action) {
    case 'open-item':
      if (item) openDetailModal(item);
      break;
    case 'toggle-buy':
      if (item) openBuyModal(item, 'buy');
      break;
    case 'price-item':
      if (item) openBuyModal(item, 'price');
      break;
    case 'edit-item':
      if (item) openItemModal(item);
      break;
    case 'undo-item': {
      if (!item) break;
      try {
        await api(`/api/items/${encodeURIComponent(item.id)}/unbuy`, { method: 'POST', body: {} });
        closeModal();
        toast('Ürün bekliyor durumuna alındı.');
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'delete-item': {
      if (!item) break;
      const ok = await confirmModal({ title: 'Ürünü Sil', text: `"${item.name}" kalıcı olarak silinsin mi?`, confirmText: 'Sil', danger: true });
      if (!ok) break;
      try {
        await api(`/api/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        toast('Ürün silindi.');
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'repeat-item': {
      if (!item) break;
      try {
        await api('/api/items', {
          method: 'POST',
          body: {
            name: item.name,
            quantityText: item.quantityText || '',
            quantityValue: item.quantityValue ?? null,
            quantityUnit: item.quantityUnit || null,
            marketId: item.marketId || null,
            note: item.note || '',
            listId: itemListId(item),
          },
        });
        toast(`"${item.name}" tekrar listeye eklendi.`);
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'add-frequent': {
      const entry = (state.frequent || []).find((e) => e.id === id);
      if (!entry) break;
      const existing = state.items.find(
        (i) => i.status === 'active' && itemListId(i) === activeListId() && trLower(i.name) === trLower(entry.name),
      );
      if (existing) {
        const ok = await confirmModal({
          title: 'Zaten Listede Var',
          text: `"${existing.name}" zaten bekleyenlerde var. Yine de bir tane daha eklensin mi?`,
          confirmText: 'Yine de Ekle',
        });
        if (!ok) break;
      }
      try {
        await api(`/api/frequent/${encodeURIComponent(entry.id)}/add`, { method: 'POST', body: {} });
        toast(`"${entry.name}" listeye eklendi.`);
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'delete-frequent': {
      const entry = (state.frequent || []).find((e) => e.id === id);
      if (!entry) break;
      const ok = await confirmModal({
        title: 'Sık Alınanlardan Çıkar',
        text: `"${entry.name}" sık alınanlardan çıkarılsın mı? Listede bekleyen ürün etkilenmez.`,
        confirmText: 'Çıkar',
        danger: true,
      });
      if (!ok) break;
      try {
        await api(`/api/frequent/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
        toast(`"${entry.name}" sık alınanlardan çıkarıldı.`);
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'add-to-frequent': {
      if (!item) break;
      try {
        const res = await api(`/api/frequent/from-item/${encodeURIComponent(item.id)}`, { method: 'POST', body: {} });
        closeModal();
        toast(res.alreadyExisted ? `"${item.name}" zaten sık alınanlarda var.` : `"${item.name}" sık alınanlara eklendi.`);
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'activate-list': {
      const list = listById(id);
      if (!list || list.id === activeListId()) break;
      try {
        await api(`/api/lists/${encodeURIComponent(list.id)}/activate`, { method: 'POST', body: {} });
        toast(`Aktif liste: ${list.name}`);
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'manage-list': {
      const list = listById(id);
      if (list) openListManage(list);
      break;
    }
    case 'open-market':
      ui.marketId = id;
      $('#marketFilter').value = id;
      setView('list');
      break;
    case 'edit-market': {
      const market = marketById(id);
      if (market) openMarketModal(market);
      break;
    }
    case 'copy-invite': {
      const code = state.family?.inviteCode || '';
      try {
        await navigator.clipboard.writeText(code);
        toast('Davet kodu kopyalandı.');
      } catch {
        toast(`Davet kodu: ${code}`);
      }
      break;
    }
    case 'cleanup': {
      const boughtCount = state.items.filter((i) => i.status === 'bought').length;
      if (!boughtCount) { toast('Temizlenecek alınmış ürün yok.'); break; }
      const ok = await confirmModal({ title: 'Alınanları Temizle', text: `${boughtCount} alınmış ürün şimdi silinsin mi? Fiyat özetleri korunur.`, confirmText: 'Temizle', danger: true });
      if (!ok) break;
      try {
        const res = await api('/api/cleanup', { method: 'POST', body: {} });
        toast(`${res.removed} ürün temizlendi.`);
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    case 'reset-member-pin': {
      const member = memberById(id);
      if (member) openResetPinModal(member);
      break;
    }
    case 'delete-member': {
      const member = memberById(id);
      if (!member) break;
      const ok = await confirmModal({ title: 'Üyeyi Sil', text: `${member.name} aileden silinsin mi? Bu üyenin eklediği/alığı ürünlerdeki adı "Eski üye" olarak görünür.`, confirmText: 'Sil', danger: true });
      if (!ok) break;
      try {
        await api(`/api/members/${encodeURIComponent(member.id)}`, { method: 'DELETE' });
        toast('Üye silindi.');
        await refetchState();
      } catch (err) { toast(err.message, 'error'); }
      break;
    }
    default:
      break;
  }
}

// ---------- Başlatma & bağlantılar ----------

function bindEvents() {
  document.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      handleAction(actionEl.dataset.action, actionEl);
      return;
    }
    const memberPick = e.target.closest('[data-member-id]');
    if (memberPick) {
      loginCtx.selectedId = memberPick.dataset.memberId;
      renderMemberGrid();
      return;
    }
    const navBtn = e.target.closest('.nav-btn');
    if (navBtn) setView(navBtn.dataset.view);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('#modalRoot').innerHTML) closeModal();
  });

  // Giriş sekmeleri
  $('#tabCreate').addEventListener('click', () => setAuthTab('create'));
  $('#tabLogin').addEventListener('click', () => setAuthTab('login'));
  $('#tabJoin').addEventListener('click', () => setAuthTab('join'));
  $('#showJoinBtn').addEventListener('click', () => {
    $('#joinCode').value = $('#inviteCode').value.trim();
    setAuthTab('join');
  });
  $('#backToLoginBtn').addEventListener('click', () => setAuthTab('login'));

  $('#createPinRequired').addEventListener('change', (e) => {
    $('#createPin').disabled = !e.target.checked;
    $('#createPin').required = e.target.checked;
  });

  $('#createForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pinRequired = $('#createPinRequired').checked;
    try {
      const data = await api('/api/setup', {
        method: 'POST',
        body: {
          familyName: $('#createFamilyName').value.trim(),
          name: $('#createOwnerName').value.trim(),
          pinRequired,
          pin: pinRequired ? $('#createPin').value.trim() : undefined,
        },
      });
      serverInitialized = true;
      onAuthSuccess(data);
    } catch (err) { toast(err.message, 'error'); }
  });

  $('#inviteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('#inviteCode').value.trim();
    try {
      const data = await api(`/api/members?inviteCode=${encodeURIComponent(code)}`);
      loginCtx.members = data.members;
      loginCtx.familyName = data.familyName;
      loginCtx.pinRequired = data.pinRequired;
      loginCtx.selectedId = null;
      $('#memberPickWrap').hidden = false;
      renderMemberGrid();
    } catch (err) { toast(err.message, 'error'); }
  });

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!loginCtx.selectedId) { toast('Önce isminizi seçin.', 'error'); return; }
    const member = loginCtx.members.find((m) => m.id === loginCtx.selectedId);
    const body = { memberId: loginCtx.selectedId };
    if (loginCtx.pinRequired && member && !member.hasPin) body.setPin = $('#loginSetPin').value.trim();
    else if (loginCtx.pinRequired) body.pin = $('#loginPin').value.trim();
    try {
      const data = await api('/api/login', { method: 'POST', body });
      onAuthSuccess(data);
    } catch (err) { toast(err.message, 'error'); }
  });

  $('#joinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/join', {
        method: 'POST',
        body: {
          inviteCode: $('#joinCode').value.trim(),
          name: $('#joinName').value.trim(),
          color: $('#joinColor').value,
          pin: $('#joinPin').value.trim() || undefined,
        },
      });
      onAuthSuccess(data);
    } catch (err) { toast(err.message, 'error'); }
  });

  $('#newListBtn').addEventListener('click', () => openNewListModal());

  $('#logoutBtn').addEventListener('click', async () => {
    try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* yoksay */ }
    showLoggedOut();
    toast('Çıkış yapıldı.');
  });

  // Hızlı ekleme
  $('#addItemForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#newItemName').value.trim();
    if (!name) return;
    const toFrequent = $('#newItemFrequent').checked;
    const existing = state?.items.find(
      (i) => i.status === 'active' && itemListId(i) === activeListId() && trLower(i.name) === trLower(name),
    );
    if (existing) {
      const ok = await confirmModal({
        title: 'Zaten Listede Var',
        text: `"${existing.name}" zaten bekleyenlerde var. Yine de yeni bir kayıt olarak eklensin mi?`,
        confirmText: 'Yine de Ekle',
      });
      if (!ok) return;
    }
    try {
      const created = await api('/api/items', {
        method: 'POST',
        body: {
          name,
          quantityText: $('#newItemQty').value.trim(),
          quantityValue: $('#newItemQtyValue').value === '' ? null : Number($('#newItemQtyValue').value),
          quantityUnit: $('#newItemUnit').value || null,
          marketId: $('#newItemMarket').value || null,
          note: $('#newItemNote').value.trim(),
        },
      });
      e.target.reset();
      buildSelects();
      if (toFrequent && created.item) {
        try {
          const freqRes = await api(`/api/frequent/from-item/${encodeURIComponent(created.item.id)}`, { method: 'POST', body: {} });
          toast(freqRes.alreadyExisted ? 'Ürün eklendi (zaten sık alınanlardaydı).' : 'Ürün eklendi ve sık alınanlara eklendi.');
        } catch (freqErr) {
          toast(`Ürün eklendi; sık alınanlara eklenemedi: ${freqErr.message}`, 'error');
        }
      } else {
        toast('Ürün eklendi.');
      }
      await refetchState();
    } catch (err) { toast(err.message, 'error'); }
  });

  // Filtreler
  $$('.chip[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      ui.filter = chip.dataset.filter;
      renderItems();
    });
  });
  $('#marketFilter').addEventListener('change', (e) => {
    ui.marketId = e.target.value;
    renderItems();
  });
  $('#searchInput').addEventListener('input', (e) => {
    ui.query = trLower(e.target.value);
    renderItems();
  });
  $('#clearMarketFilter').addEventListener('click', () => {
    ui.marketId = 'all';
    $('#marketFilter').value = 'all';
    renderItems();
  });
  $('#priceSearch').addEventListener('input', (e) => {
    ui.priceQuery = e.target.value.trim();
    renderPriceComparisons();
  });

  // Market ekleme
  $('#addMarketForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/markets', {
        method: 'POST',
        body: { name: $('#newMarketName').value.trim(), color: $('#newMarketColor').value },
      });
      e.target.reset();
      $('#newMarketColor').value = '#0f766e';
      toast('Market eklendi.');
      await refetchState();
    } catch (err) { toast(err.message, 'error'); }
  });

  // Profil
  $('#profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const m = me();
    if (!m) return;
    try {
      await api(`/api/members/${encodeURIComponent(m.id)}`, {
        method: 'PATCH',
        body: { name: $('#profileName').value.trim(), color: $('#profileColor').value },
      });
      toast('Profil güncellendi.');
      await refetchState();
    } catch (err) { toast(err.message, 'error'); }
  });

  // Üye ekleme (kurucu)
  $('#addMemberForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/members', {
        method: 'POST',
        body: {
          name: $('#newMemberName').value.trim(),
          color: $('#newMemberColor').value,
          pin: $('#newMemberPin').value.trim() || undefined,
        },
      });
      e.target.reset();
      $('#newMemberColor').value = '#d97706';
      toast('Üye eklendi.');
      await refetchState();
    } catch (err) { toast(err.message, 'error'); }
  });
}

async function bootstrap() {
  bindEvents();
  try {
    const health = await api('/api/health');
    serverInitialized = Boolean(health.initialized);
  } catch { /* çevrimdışıysa giriş ekranı açılır */ }

  if (serverInitialized) {
    try {
      const data = await api('/api/state');
      enterApp(data);
      return;
    } catch { /* oturum yok, giriş ekranı */ }
  }
  showAuth();
}

// Tarayıcı dışında (Node testleri) DOM'a dokunma; saf yardımcılar test edilebilir kalır
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', bootstrap);

  // PWA: service worker kaydı
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* yoksay */ });
    });
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parsePriceInput, cheapestKey, comparisonGroups, latestEntry };
}
