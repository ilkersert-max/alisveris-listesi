'use strict';

process.env.DATA_FILE = require('node:path').join(
  require('node:os').tmpdir(),
  `alisveris-unit-${process.pid}.json`,
);

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  freshState,
  purgeExpired,
  recordPrice,
  removePriceEntry,
  priceKeyFor,
  hashPin,
  verifyPin,
  sortFrequent,
  applyMonthlyBuy,
  reverseMonthlyBuy,
  adjustMonthlyPrice,
  monthKeyOf,
  initializeState,
  saveState,
  flushPersistence,
} = require('../server.js');

// ---------- Birim testler ----------

test('PIN hash doğrulanır, yanlış PIN reddedilir', () => {
  const hash = hashPin('1234');
  assert.equal(verifyPin('1234', hash), true);
  assert.equal(verifyPin('9999', hash), false);
  assert.equal(verifyPin('1234', null), false);
});

test('purgeExpired yalnızca süresi dolan alınmış ürünleri siler', () => {
  const s = freshState();
  s.family = { name: 'Test', inviteCode: 'ev-1', pinRequired: false };
  s.settings = { boughtRetentionDays: 7 };
  const tenDaysAgo = new Date(Date.now() - 10 * 86400000).toISOString();
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  s.items = [
    { id: 'old-bought', status: 'bought', boughtAt: tenDaysAgo },
    { id: 'recent-bought', status: 'bought', boughtAt: yesterday },
    { id: 'old-active', status: 'active', boughtAt: null },
  ];
  const removed = purgeExpired(s, new Date(), false);
  assert.equal(removed, 1);
  assert.deepEqual(s.items.map((i) => i.id), ['recent-bought', 'old-active']);
});

test('purgeExpired: retention null ise silmez, force hepsini siler', () => {
  const s = freshState();
  s.family = { name: 'Test', inviteCode: 'ev-1', pinRequired: false };
  s.settings = { boughtRetentionDays: null };
  s.items = [{ id: 'b1', status: 'bought', boughtAt: new Date(Date.now() - 365 * 86400000).toISOString() }];
  assert.equal(purgeExpired(s, new Date(), false), 0);
  assert.equal(purgeExpired(s, new Date(), true), 1);
  assert.equal(s.items.length, 0);
});

test('fiyat kaydı: birim fiyat hesaplanır, geri alınca kayıt silinir', () => {
  const s = freshState();
  s.markets = [{ id: 'mk-bim', name: 'BİM' }];
  const item = {
    id: 'i1',
    name: 'Süt',
    marketId: 'mk-bim',
    quantityValue: 2,
    quantityUnit: 'litre',
    priceCents: 8590,
    boughtBy: 'm1',
    boughtAt: new Date().toISOString(),
  };
  recordPrice(s, item);
  const key = priceKeyFor('Süt', 'mk-bim', 'litre');
  assert.equal(key, 'süt|mk-bim|litre');
  const rec = s.prices[key];
  assert.ok(rec);
  assert.equal(rec.entries.length, 1);
  assert.equal(rec.entries[0].unitPriceCents, 4295); // 8590 / 2
  // Aynı ürün tekrar fiyatlanırsa tek giriş kalır (güncelleme)
  item.priceCents = 7990;
  recordPrice(s, item);
  assert.equal(s.prices[key].entries.length, 1);
  assert.equal(s.prices[key].entries[0].totalCents, 7990);
  removePriceEntry(s, 'i1');
  assert.equal(Object.keys(s.prices).length, 0);
});

test('sortFrequent: ekleme sırası korunur; hiç kullanılmayan kayıt geriye düşmez/silinmez', () => {
  const sorted = sortFrequent([
    { id: 'a', useCount: 99, sort: 2, createdAt: '2026-01-03T00:00:00Z' },
    { id: 'b', useCount: 0, sort: 0, createdAt: '2026-01-01T00:00:00Z' }, // örn. uğranmayan marketin ürünü
    { id: 'c', useCount: 0, sort: 1, createdAt: '2026-01-02T00:00:00Z' },
  ]);
  assert.deepEqual(sorted.map((e) => e.id), ['b', 'c', 'a']);
});

test('aylık kayıt: alım işlenir, fiyat düzeltme/geri alma düzeltir, boşalınca kova silinir', () => {
  const s = freshState();
  s.markets = [{ id: 'bim', name: 'BİM' }];
  s.lists = [{ id: 'l1', name: 'Davet' }];
  const item = { id: 'i1', listId: 'l1', marketId: 'bim', priceCents: 4290, boughtAt: '2026-12-10T10:00:00' };

  applyMonthlyBuy(s, item);
  assert.equal(s.monthly['2026-12'].totalCents, 4290);
  assert.equal(s.monthly['2026-12'].pricedCount, 1);
  assert.equal(s.monthly['2026-12'].byMarket['BİM'], 4290);
  assert.deepEqual(s.monthly['2026-12'].byList['l1'], { name: 'Davet', cents: 4290 });

  // Fiyatı kaldır: toplam sıfırlanır, fiyatsız sayacı artar
  item.priceCents = null;
  adjustMonthlyPrice(s, item, 4290);
  assert.equal(s.monthly['2026-12'].totalCents, 0);
  assert.equal(s.monthly['2026-12'].pricedCount, 0);
  assert.equal(s.monthly['2026-12'].unpricedCount, 1);

  // Fiyat ekle
  item.priceCents = 5000;
  adjustMonthlyPrice(s, item, null);
  assert.equal(s.monthly['2026-12'].totalCents, 5000);
  assert.equal(s.monthly['2026-12'].unpricedCount, 0);

  reverseMonthlyBuy(s, item);
  assert.deepEqual(s.monthly, {});
  assert.equal(monthKeyOf('bozuk'), null);
});

test('Redis kalıcılığı: açılışta Redis’ten yükler, kayıt SET ile gider', async () => {
  const originalFetch = global.fetch;
  const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const calls = [];

  const base = freshState();
  base.family = { name: 'Redis Test', inviteCode: 'ev-9999', pinRequired: false, activeListId: 'l1', createdAt: '2026-01-01T00:00:00.000Z' };
  base.lists = [{ id: 'l1', name: 'Haftalık Alışveriş', createdBy: null, createdAt: '2026-01-01T00:00:00.000Z', sort: 0 }];
  base.members = [{ id: 'm1', name: 'Anne', color: '#0f766e', pinHash: null, role: 'owner', createdAt: '2026-01-01T00:00:00.000Z' }];
  const rawState = JSON.stringify(base);
  const rawFreq = JSON.stringify({
    version: 1,
    items: [{ id: 'f1', name: 'Ekmek', quantityText: '1 adet', quantityValue: 1, quantityUnit: 'adet', marketId: null, note: '', useCount: 0, lastUsedAt: null, createdBy: null, createdAt: '2026-01-01T00:00:00.000Z', sort: 0 }],
  });

  process.env.UPSTASH_REDIS_REST_URL = 'https://mock.upstash.test';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (u.includes('/get/')) {
      const result = u.includes('alisveris%3Astate') ? rawState : rawFreq;
      return { ok: true, json: async () => ({ result }) };
    }
    return { ok: true, json: async () => ({ result: 'OK' }) };
  };

  try {
    const loaded = await initializeState();
    assert.equal(loaded.state.family.name, 'Redis Test');
    assert.equal(loaded.frequentState.items[0].name, 'Ekmek');

    saveState();
    await flushPersistence();
    const setCall = calls.find((c) => c.opts.method === 'POST');
    assert.ok(setCall, 'SET çağrısı olmalı');
    const payload = JSON.parse(setCall.opts.body);
    assert.equal(payload[0], 'SET');
    assert.equal(payload[1], 'alisveris:state');
    assert.equal(JSON.parse(payload[2]).family.name, 'Redis Test');
  } finally {
    global.fetch = originalFetch;
    if (prevUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = prevUrl;
    if (prevToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = prevToken;
  }
});

// ---------- Entegrasyon testleri (gerçek sunucu) ----------

function waitForHealth(port, tries = 60) {
  return new Promise((resolve, reject) => {
    const attempt = (n) => {
      fetch(`http://127.0.0.1:${port}/api/health`)
        .then((r) => (r.ok ? resolve() : Promise.reject(new Error(`status ${r.status}`))))
        .catch((err) => {
          if (n <= 0) return reject(err);
          setTimeout(() => attempt(n - 1), 100);
        });
    };
    attempt(tries);
  });
}

// node --test her dosyayı ayrı süreçte koşar; sunucuyu bu dosyada bir kez ayağa kaldıralım.
let serverProc;
let base;
let ownerCookie;
let memberCookie; // Baba
let inviteCode;
let bimId;
let migrosId;
let milkBimId;
let milkMigrosId;
let babaId;
let anneId;

async function req(pathname, { method = 'GET', body, cookie } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* boş */ }
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const pair = setCookies.length ? setCookies[0].split(';')[0] : null;
  return { status: res.status, json, cookie: pair };
}

test.before(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alisveris-test-'));
  const dataFile = path.join(tmpDir, 'data.json');
  serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_FILE: dataFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Sunucu başlangıç çıktısı zaman aşımı')), 10000);
    serverProc.stdout.on('data', (chunk) => {
      const m = String(chunk).match(/http:\/\/localhost:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${m[1]}`);
      }
    });
    serverProc.on('error', reject);
  });
  await waitForHealth(Number(new URL(base).port));
});

test.after(() => {
  if (serverProc) serverProc.kill();
});

test('statik sayfa ve API sağlık kontrolü', async () => {
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Aile Alışveriş Listesi/);
  const css = await fetch(`${base}/styles.css`);
  assert.equal(css.status, 200);
  const noAuth = await req('/api/state');
  assert.equal(noAuth.status, 401);
});

test('aile kurulumu (PIN kapalı) + varsayılan marketler + davet kodu', async () => {
  const setup = await req('/api/setup', {
    method: 'POST',
    body: { familyName: 'Test Ailesi', name: 'Anne', pinRequired: false },
  });
  assert.equal(setup.status, 201, JSON.stringify(setup.json));
  assert.ok(setup.cookie, 'oturum çerezi dönmeli');
  ownerCookie = setup.cookie;
  anneId = setup.json.member.id;
  inviteCode = setup.json.state.family.inviteCode;
  assert.match(inviteCode, /^\S+-\d{4}$/);
  assert.equal(setup.json.state.family.pinRequired, false);
  assert.equal(setup.json.state.lists.length, 1);
  assert.equal(setup.json.state.lists[0].name, 'Haftalık Alışveriş');
  assert.equal(setup.json.state.family.activeListId, setup.json.state.lists[0].id);
  assert.ok(setup.json.state.markets.length >= 6, 'varsayılan marketler gelmeli');
  const seededNames = (setup.json.state.frequent || []).map((f) => f.name);
  assert.deepEqual(seededNames, ['Ekmek', 'Süt', 'Kahve'], 'sık alınanlar hazır örneklerle gelmeli');
});

test('davet koduyla ikinci üye katılır, yanlış kod reddedilir', async () => {
  const bad = await req('/api/join', { method: 'POST', body: { inviteCode: 'yanlis-0000', name: 'Baba' } });
  assert.equal(bad.status, 401);

  const joined = await req('/api/join', { method: 'POST', body: { inviteCode: inviteCode, name: 'Baba' } });
  assert.equal(joined.status, 201, JSON.stringify(joined.json));
  memberCookie = joined.cookie;
  babaId = joined.json.member.id;

  const dup = await req('/api/join', { method: 'POST', body: { inviteCode: inviteCode, name: 'baba' } });
  assert.equal(dup.status, 409);
});

test('aylık toplamlar: fiyatlı/fiyatsız alım, fiyat düzeltme ve geri alma kaydı günceller', async () => {
  const st0 = await req('/api/state', { cookie: ownerCookie });
  const bimLocal = st0.json.markets.find((m) => m.name === 'BİM').id;
  const migLocal = st0.json.markets.find((m) => m.name === 'Migros').id;
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const bucketOf = (stateJson) => stateJson.monthly[monthKey];

  const tea = await req('/api/items', { method: 'POST', cookie: ownerCookie, body: { name: 'Çay', marketId: bimLocal } });
  assert.equal(tea.status, 201);
  await req(`/api/items/${tea.json.item.id}/buy`, { method: 'POST', cookie: ownerCookie, body: { priceCents: 10000 } });

  const sugar = await req('/api/items', { method: 'POST', cookie: ownerCookie, body: { name: 'Şeker', marketId: migLocal } });
  await req(`/api/items/${sugar.json.item.id}/buy`, { method: 'POST', cookie: ownerCookie, body: {} });

  let st = await req('/api/state', { cookie: ownerCookie });
  let bucket = bucketOf(st.json);
  assert.equal(bucket.totalCents, 10000);
  assert.equal(bucket.pricedCount, 1);
  assert.equal(bucket.unpricedCount, 1);
  assert.deepEqual(bucket.byMarket, { 'BİM': 10000 });

  // Fiyat düzeltme: fiyatsız -> fiyatlı
  await req(`/api/items/${sugar.json.item.id}/price`, { method: 'POST', cookie: ownerCookie, body: { priceCents: 2500 } });
  st = await req('/api/state', { cookie: ownerCookie });
  bucket = bucketOf(st.json);
  assert.equal(bucket.totalCents, 12500);
  assert.equal(bucket.pricedCount, 2);
  assert.equal(bucket.unpricedCount, 0);
  assert.equal(bucket.byMarket['Migros'], 2500);

  // Geri alma aylık kaydı da düzeltir
  await req(`/api/items/${sugar.json.item.id}/unbuy`, { method: 'POST', cookie: ownerCookie, body: {} });
  st = await req('/api/state', { cookie: ownerCookie });
  bucket = bucketOf(st.json);
  assert.equal(bucket.totalCents, 10000);
  assert.equal(bucket.pricedCount, 1);
  assert.equal(bucket.byMarket['Migros'], undefined);
});

test('çoklu liste: hemen aktif olma, listeye ait ürün, yönetme yetkisi, silme ve aylık liste kırılımı', async () => {
  const st0 = await req('/api/state', { cookie: ownerCookie });
  const defaultListId = st0.json.family.activeListId;
  const bimLocal = st0.json.markets.find((m) => m.name === 'BİM').id;
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const genc = await req('/api/join', { method: 'POST', body: { inviteCode, name: 'Genç' } });
  assert.equal(genc.status, 201);

  // Baba "Davet" listesi oluşturur: hemen aktif olur (ortak durum)
  const created = await req('/api/lists', { method: 'POST', cookie: memberCookie, body: { name: 'Davet' } });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const davetId = created.json.list.id;
  assert.equal(created.json.activeListId, davetId);
  assert.equal(created.json.list.createdBy, babaId);

  // Ürün, aktif listeye (Davet) eklenir; fiyatlı alınır
  const pasta = await req('/api/items', { method: 'POST', cookie: memberCookie, body: { name: 'Pasta', marketId: bimLocal } });
  assert.equal(pasta.json.item.listId, davetId);
  await req(`/api/items/${pasta.json.item.id}/buy`, { method: 'POST', cookie: memberCookie, body: { priceCents: 7500 } });

  // Açık listId ile varsayılan listeye ürün eklenebilir (aktif değişmez)
  const weekly = await req('/api/items', { method: 'POST', cookie: ownerCookie, body: { name: 'Haftalık Süt', marketId: bimLocal, listId: defaultListId } });
  assert.equal(weekly.json.item.listId, defaultListId);

  let st = await req('/api/state', { cookie: ownerCookie });
  assert.equal(st.json.family.activeListId, davetId);
  assert.equal(st.json.monthly[monthKey].byList[davetId].cents, 7500);
  assert.equal(st.json.monthly[monthKey].byList[davetId].name, 'Davet');

  // Yönetme: oluşturmayan üye yeniden adlandıramaz; oluşturan ve kurucu yapabilir
  const forbidden = await req(`/api/lists/${davetId}`, { method: 'PATCH', cookie: genc.cookie, body: { name: 'İzinsiz' } });
  assert.equal(forbidden.status, 403);
  const renamed = await req(`/api/lists/${davetId}`, { method: 'PATCH', cookie: memberCookie, body: { name: 'Akşam Daveti' } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.list.name, 'Akşam Daveti');
  const renamedBack = await req(`/api/lists/${davetId}`, { method: 'PATCH', cookie: ownerCookie, body: { name: 'Davet' } });
  assert.equal(renamedBack.status, 200);

  // Aynı isimde ikinci liste yok
  const dup = await req('/api/lists', { method: 'POST', cookie: ownerCookie, body: { name: 'davet' } });
  assert.equal(dup.status, 409);

  // Aktif liste silinemez
  const delActive = await req(`/api/lists/${davetId}`, { method: 'DELETE', cookie: memberCookie });
  assert.equal(delActive.status, 400);

  // Varsayılan aktif yapılır, oluşturan Davet'i siler; ürünleri gider ama aylık liste kaydı kalır
  const activated = await req(`/api/lists/${defaultListId}/activate`, { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(activated.status, 200);
  const deleted = await req(`/api/lists/${davetId}`, { method: 'DELETE', cookie: memberCookie });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.json));

  st = await req('/api/state', { cookie: ownerCookie });
  assert.equal(st.json.lists.length, 1);
  assert.equal(st.json.family.activeListId, defaultListId);
  assert.ok(!st.json.items.some((i) => i.name === 'Pasta'));
  assert.ok(st.json.items.some((i) => i.name === 'Haftalık Süt'));
  assert.equal(st.json.monthly[monthKey].byList[davetId].cents, 7500);
});

test('market + ürün ekleme, iki markette aynı ürün, fiyatlı alma ve karşılaştırma kaydı', async () => {
  const marketRes = await req('/api/markets', { method: 'POST', cookie: memberCookie, body: { name: 'Yerel Market' } });
  assert.equal(marketRes.status, 201);

  const st = await req('/api/state', { cookie: memberCookie });
  bimId = st.json.markets.find((m) => m.name === 'BİM').id;
  migrosId = st.json.markets.find((m) => m.name === 'Migros').id;

  const addBim = await req('/api/items', {
    method: 'POST', cookie: ownerCookie,
    body: { name: 'Süt', quantityText: '2 litre', quantityValue: 2, quantityUnit: 'litre', marketId: bimId },
  });
  assert.equal(addBim.status, 201, JSON.stringify(addBim.json));
  milkBimId = addBim.json.item.id;
  assert.equal(addBim.json.item.addedBy, anneId);

  const addMig = await req('/api/items', {
    method: 'POST', cookie: memberCookie,
    body: { name: 'Süt', quantityText: '2 litre', quantityValue: 2, quantityUnit: 'litre', marketId: migrosId },
  });
  milkMigrosId = addMig.json.item.id;

  // Geçersiz fiyat (tam sayı değil) reddedilmeli
  const badPrice = await req(`/api/items/${milkBimId}/buy`, { method: 'POST', cookie: ownerCookie, body: { priceCents: 42.9 } });
  assert.equal(badPrice.status, 400);

  const buyBim = await req(`/api/items/${milkBimId}/buy`, { method: 'POST', cookie: ownerCookie, body: { priceCents: 8590 } });
  assert.equal(buyBim.status, 200);
  assert.equal(buyBim.json.item.boughtBy, anneId);

  const buyMig = await req(`/api/items/${milkMigrosId}/buy`, { method: 'POST', cookie: memberCookie, body: { priceCents: 9190 } });
  assert.equal(buyMig.status, 200);

  const after = await req('/api/state', { cookie: ownerCookie });
  const sütRecords = after.json.prices.filter((p) => p.productKey === 'süt');
  assert.equal(sütRecords.length, 2, 'iki market için fiyat kaydı olmalı');
  const totals = sütRecords.map((r) => r.entries[r.entries.length - 1].totalCents).sort((a, b) => a - b);
  assert.deepEqual(totals, [8590, 9190]);
});

test('geri alma fiyat kaydını da siler; tekrar alım yeniden kaydeder', async () => {
  const unbuy = await req(`/api/items/${milkMigrosId}/unbuy`, { method: 'POST', cookie: memberCookie, body: {} });
  assert.equal(unbuy.status, 200);
  assert.equal(unbuy.json.item.status, 'active');

  let st = await req('/api/state', { cookie: ownerCookie });
  assert.equal(st.json.prices.filter((p) => p.productKey === 'süt').length, 1);

  const rebuy = await req(`/api/items/${milkMigrosId}/buy`, { method: 'POST', cookie: memberCookie, body: { priceCents: 8990 } });
  assert.equal(rebuy.status, 200);
  st = await req('/api/state', { cookie: ownerCookie });
  assert.equal(st.json.prices.filter((p) => p.productKey === 'süt').length, 2);
});

test('PIN koruması açılınca PIN zorunluluğu uygulanır', async () => {
  const toggle = await req('/api/settings', { method: 'POST', cookie: ownerCookie, body: { pinRequired: true } });
  assert.equal(toggle.status, 200);
  assert.equal(toggle.json.state.family.pinRequired, true);

  // Üye olmayan yetkisiz ayar değişikliği denemesi (Baba owner değil)
  const forbidden = await req('/api/settings', { method: 'POST', cookie: memberCookie, body: { pinRequired: false } });
  assert.equal(forbidden.status, 403);

  // Baba'nın PIN'i yok: PIN'siz giriş reddedilmeli
  const noPin = await req('/api/login', { method: 'POST', body: { memberId: babaId } });
  assert.equal(noPin.status, 401);

  // İlk girişte PIN belirlenir
  const setPin = await req('/api/login', { method: 'POST', body: { memberId: babaId, setPin: '1234' } });
  assert.equal(setPin.status, 200, JSON.stringify(setPin.json));
  memberCookie = setPin.cookie;

  // Yanlış PIN reddedilir, doğru PIN kabul edilir
  const wrong = await req('/api/login', { method: 'POST', body: { memberId: babaId, pin: '9999' } });
  assert.equal(wrong.status, 401);
  const right = await req('/api/login', { method: 'POST', body: { memberId: babaId, pin: '1234' } });
  assert.equal(right.status, 200);
});

test('canlı senkron (SSE) hazır ve değişim bildirimi gönderir', async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${base}/api/events`, { headers: { Cookie: ownerCookie }, signal: controller.signal });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const readUntil = async (needle) => {
      const deadline = Date.now() + 5000;
      while (!buffer.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`SSE zaman aşımı; beklenen: ${needle}, gelen: ${buffer}`);
        const { value, done } = await reader.read();
        if (done) throw new Error('SSE bağlantısı kapandı');
        buffer += decoder.decode(value, { stream: true });
      }
    };
    await readUntil('ready');

    const added = await req('/api/items', {
      method: 'POST', cookie: memberCookie,
      body: { name: 'Ekmek', quantityText: '1 adet', marketId: bimId },
    });
    assert.equal(added.status, 201);
    await readUntil('change');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
});

test('sık alınanlar: üründen ekleme (yinelenmez), şablondan listeye ekleme ve çıkarma', async () => {
  // Listeye bir ürün girip "Sık'a Ekle" akışı (from-item)
  const add = await req('/api/items', {
    method: 'POST', cookie: memberCookie,
    body: { name: 'Yumurta', quantityText: '15 adet', quantityValue: 15, quantityUnit: 'adet', marketId: bimId },
  });
  assert.equal(add.status, 201);
  const yumurtaItemId = add.json.item.id;

  const first = await req(`/api/frequent/from-item/${yumurtaItemId}`, { method: 'POST', cookie: memberCookie, body: {} });
  assert.equal(first.status, 201, JSON.stringify(first.json));
  assert.equal(first.json.alreadyExisted, false);
  const yumurtaEntryId = first.json.entry.id;

  const again = await req(`/api/frequent/from-item/${yumurtaItemId}`, { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(again.status, 200);
  assert.equal(again.json.alreadyExisted, true);
  assert.equal(again.json.entry.id, yumurtaEntryId);

  // Şablondan doğrudan listeye ekleme: yeni alışveriş kalemi oluşur, kullanım sayacı artar
  const used = await req(`/api/frequent/${yumurtaEntryId}/add`, { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(used.status, 201, JSON.stringify(used.json));
  assert.equal(used.json.item.name, 'Yumurta');
  assert.equal(used.json.item.status, 'active');
  assert.equal(used.json.entry.useCount, 1);

  // Şablonla doğrudan sık alınan oluşturma + geçersiz kayıt reddi
  const created = await req('/api/frequent', { method: 'POST', cookie: ownerCookie, body: { name: 'Peynir', quantityText: '500 g', quantityValue: 500, quantityUnit: 'g' } });
  assert.equal(created.status, 201);
  const bad = await req('/api/frequent', { method: 'POST', cookie: ownerCookie, body: { name: '  ' } });
  assert.equal(bad.status, 400);

  // Sık alınanlardan çıkarma; listeye eklenmiş ürün etkilenmez
  const del = await req(`/api/frequent/${created.json.entry.id}`, { method: 'DELETE', cookie: ownerCookie });
  assert.equal(del.status, 200);
  const st = await req('/api/state', { cookie: ownerCookie });
  assert.ok(!st.json.frequent.some((f) => f.name === 'Peynir'));
  assert.ok(st.json.frequent.some((f) => f.name === 'Yumurta'));
  assert.ok(st.json.items.filter((i) => i.name === 'Yumurta' && i.status === 'active').length >= 2);
});

test('davet kodu tahminleri hız sınırına takılır (sorgu değişse bile aynı kova)', async () => {
  const statuses = [];
  for (let i = 0; i < 35; i++) {
    const r = await req(`/api/members?inviteCode=guess-${1000 + i}`);
    statuses.push(r.status);
  }
  assert.ok(statuses.includes(429), `429 bekleniyordu, gelenler: ${statuses.join(',')}`);
  assert.equal(statuses[statuses.length - 1], 429);
});

test('büyük gövde bağlantıyı koparmadan 413 döner ve sunucu ayakta kalır', async () => {
  const res = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ memberId: 'x'.repeat(200000) }),
  });
  assert.equal(res.status, 413);
  const health = await req('/api/health');
  assert.equal(health.status, 200);
});

test('elle temizlik alınanları siler ama fiyat özetlerini korur', async () => {
  const cleanup = await req('/api/cleanup', { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(cleanup.status, 200);
  assert.ok(cleanup.json.removed >= 2);
  const st = await req('/api/state', { cookie: ownerCookie });
  assert.equal(st.json.items.filter((i) => i.status === 'bought').length, 0);
  assert.ok(st.json.prices.filter((p) => p.productKey === 'süt').length >= 2, 'fiyat özetleri korunmalı');
  // Bekleyen ürün (Ekmek) temizlikten etkilenmez
  assert.ok(st.json.items.some((i) => i.name === 'Ekmek' && i.status === 'active'));
  // Aylık kayıt, ürünler temizlense de kalır
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  assert.ok(st.json.monthly[monthKey] && st.json.monthly[monthKey].totalCents > 0, 'aylık toplam temizlikten sonra da durmalı');
});

test('push: VAPID anahtarı, abonelik kaydı durumu sızdırmaz, test bildirimi sayacı', async (t) => {
  const noAuth = await req('/api/push/vapid-public-key');
  assert.equal(noAuth.status, 401);

  const keyRes = await req('/api/push/vapid-public-key', { cookie: ownerCookie });
  if (keyRes.status === 503) {
    t.skip('web-push paketi kurulu değil (npm install gerekli); zarif düşüş doğrulandı');
    return;
  }
  assert.equal(keyRes.status, 200, JSON.stringify(keyRes.json));
  assert.ok(typeof keyRes.json.publicKey === 'string' && keyRes.json.publicKey.length >= 80);

  const bad = await req('/api/push/subscribe', {
    method: 'POST', cookie: ownerCookie,
    body: { endpoint: 'http://insecure.example.com/x', keys: { p256dh: 'x', auth: 'y' } },
  });
  assert.equal(bad.status, 400);

  const fake = {
    endpoint: 'https://push.example.com/sub/test1',
    keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
  };
  const sub = await req('/api/push/subscribe', { method: 'POST', cookie: ownerCookie, body: fake });
  assert.equal(sub.status, 200, JSON.stringify(sub.json));

  const st = await req('/api/state', { cookie: ownerCookie });
  assert.equal(st.json.pushSubscriptions, undefined, 'abonelikler /state yanıtına sızmamalı');

  const tested = await req('/api/push/test', { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(tested.status, 200);
  assert.equal(tested.json.sent + tested.json.failed, 1);

  const unsub = await req('/api/push/unsubscribe', { method: 'POST', cookie: ownerCookie, body: { endpoint: fake.endpoint } });
  assert.equal(unsub.status, 200);
  const tested2 = await req('/api/push/test', { method: 'POST', cookie: ownerCookie, body: {} });
  assert.equal(tested2.json.sent + tested2.json.failed, 0);
});
