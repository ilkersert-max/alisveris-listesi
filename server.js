'use strict';

/*
 * Aile Ortak Alışveriş Listesi — küçük, bağımlılıksız Node sunucusu.
 * Tüm veri tek JSON dosyasında (data.json) tutulur; veritabanı yoktur.
 * Canlı senkron: Server-Sent Events (SSE).
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Web Push (VAPID) — paket kurulu değilse bildirim özellikleri zarifçe kapanır
let webpush = null;
try { webpush = require('web-push'); } catch { webpush = null; }

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const FREQUENT_FILE = process.env.FREQUENT_FILE || path.join(path.dirname(DATA_FILE), 'frequent.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const TOKEN_TTL_SECONDS = 180 * 24 * 3600; // 180 gün
const DAY_MS = 24 * 3600 * 1000;

const MEMBER_COLORS = ['#0f766e', '#2563eb', '#dc2626', '#d97706', '#7c3aed', '#059669', '#db2777', '#4f46e5', '#0891b2', '#65a30d'];
const DEFAULT_MARKETS = [
  { name: 'Migros', color: '#e11d48' },
  { name: 'BİM', color: '#f59e0b' },
  { name: 'A101', color: '#dc2626' },
  { name: 'ŞOK', color: '#7c3aed' },
  { name: 'CarrefourSA', color: '#2563eb' },
  { name: 'Metro', color: '#0891b2' },
];
const UNITS = new Set(['adet', 'tane', 'paket', 'kutu', 'koli', 'kg', 'g', 'litre', 'ml', 'şişe', 'kavanoz', 'demet']);
const INVITE_WORDS = ['ev', 'aile', 'liste', 'pazar', 'market', 'mutfak', 'sepet', 'gida'];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- Veri ----------

function freshState() {
  return {
    version: 1,
    family: null,
    members: [],
    lists: [],
    markets: [],
    items: [],
    prices: {},
    monthly: {},
    pushSubscriptions: [],
    _vapid: null,
    settings: { boughtRetentionDays: 7 },
    _secret: crypto.randomBytes(32).toString('hex'),
  };
}

function normalizeLoaded(raw) {
  const base = freshState();
  const s = { ...base, ...raw };
  s.members = Array.isArray(raw.members) ? raw.members : [];
  s.lists = Array.isArray(raw.lists) ? raw.lists.filter((l) => l && l.id && l.name) : [];
  s.markets = Array.isArray(raw.markets) ? raw.markets : [];
  s.items = Array.isArray(raw.items) ? raw.items : [];
  s.prices = raw.prices && typeof raw.prices === 'object' ? raw.prices : {};
  s.pushSubscriptions = Array.isArray(raw.pushSubscriptions) ? raw.pushSubscriptions : [];
  // Çoklu liste geçişi: liste yoksa varsayılan liste oluşur, ürünler ona atanır
  if (s.family && !s.lists.length) {
    s.lists = [{
      id: crypto.randomUUID(),
      name: 'Haftalık Alışveriş',
      createdBy: s.members[0]?.id || null,
      createdAt: s.family.createdAt || new Date().toISOString(),
      sort: 0,
    }];
  }
  if (s.family) {
    if (!s.lists.some((l) => l.id === s.family.activeListId)) s.family.activeListId = s.lists[0]?.id || null;
    const listIds = new Set(s.lists.map((l) => l.id));
    for (const item of s.items) {
      if (!item.listId || !listIds.has(item.listId)) item.listId = s.family.activeListId;
    }
  }
  s.settings = { boughtRetentionDays: 7, ...(raw.settings || {}) };
  if (raw.monthly && typeof raw.monthly === 'object' && !Array.isArray(raw.monthly)) {
    s.monthly = raw.monthly;
    for (const bucket of Object.values(s.monthly)) {
      if (bucket && typeof bucket === 'object' && !bucket.byList) bucket.byList = {};
    }
  } else {
    // Eski dosyadan geçiş: hâlâ listede olan alınmış ürünlerden aylık kayıt türetilir
    s.monthly = {};
    for (const item of s.items) {
      if (item.status === 'bought') applyMonthlyBuy(s, item);
    }
  }
  if (!s._secret) s._secret = base._secret;
  return s;
}

function loadState() {
  for (const file of [DATA_FILE, `${DATA_FILE}.bak`]) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return normalizeLoaded(raw);
    } catch {
      // dosya yoksa / bozuksa sıradakini dene
    }
  }
  return freshState();
}

let state = freshState();

function saveJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
  } catch { /* yedek alınamazsa yazmaya devam et */ }
  fs.renameSync(tmp, file);
}

function redisConfig() {
  return {
    url: String(process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, ''),
    token: String(process.env.UPSTASH_REDIS_REST_TOKEN || ''),
  };
}

let persistChain = Promise.resolve();
function flushPersistence() {
  return persistChain;
}

function persistToRedis(key, data) {
  const { url, token } = redisConfig();
  const value = JSON.stringify(data); // anlık görüntü yazma anında alınır
  persistChain = persistChain
    .catch(() => {})
    .then(async () => {
      const res = await fetch(url + '/', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(['SET', key, value]),
      });
      if (!res.ok) throw new Error(`Redis SET ${key} ${res.status}`);
    })
    .catch((err) => console.error('Redis kayıt hatası:', err.message));
  return persistChain;
}

function saveState() {
  const { url, token } = redisConfig();
  if (url && token) {
    void persistToRedis('alisveris:state', state);
    return;
  }
  saveJsonFile(DATA_FILE, state);
}

// ---------- Sık alınanlar (ayrı JSON dosyası) ----------

function seedFrequentItems() {
  const at = new Date().toISOString();
  const tpl = [
    { name: 'Ekmek', quantityText: '1 adet', quantityValue: 1, quantityUnit: 'adet' },
    { name: 'Süt', quantityText: '1 litre', quantityValue: 1, quantityUnit: 'litre' },
    { name: 'Kahve', quantityText: '1 paket', quantityValue: 1, quantityUnit: 'paket' },
  ];
  return tpl.map((t, i) => ({
    id: crypto.randomUUID(),
    ...t,
    marketId: null,
    note: '',
    useCount: 0,
    lastUsedAt: null,
    createdBy: null,
    createdAt: at,
    sort: i,
  }));
}

function loadFrequent() {
  for (const file of [FREQUENT_FILE, `${FREQUENT_FILE}.bak`]) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && Array.isArray(raw.items)) return { version: 1, items: raw.items };
    } catch { /* sıradakini dene */ }
  }
  return { version: 1, items: seedFrequentItems() };
}

let frequentState = { version: 1, items: seedFrequentItems() };

function saveFrequentState() {
  const { url, token } = redisConfig();
  if (url && token) {
    void persistToRedis('alisveris:frequent', frequentState);
    return;
  }
  saveJsonFile(FREQUENT_FILE, frequentState);
}

async function redisGet(key) {
  const { url, token } = redisConfig();
  const res = await fetch(`${url}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Redis GET ${key} ${res.status}`);
  const json = await res.json();
  return json.result || null;
}

/** Açılışta veriyi yükler: UPSTASH_* tanımlıysa Redis'ten, değilse JSON dosyalarından. */
async function initializeState() {
  const { url, token } = redisConfig();
  if (url && token) {
    try {
      const [rawState, rawFrequent] = await Promise.all([
        redisGet('alisveris:state'),
        redisGet('alisveris:frequent'),
      ]);
      const parsedState = rawState ? JSON.parse(rawState) : null;
      const parsedFrequent = rawFrequent ? JSON.parse(rawFrequent) : null;
      state = parsedState ? normalizeLoaded(parsedState) : loadState();
      frequentState =
        parsedFrequent && Array.isArray(parsedFrequent.items)
          ? { version: 1, items: parsedFrequent.items }
          : loadFrequent();
      if (!rawState) saveState();
      if (!rawFrequent) saveFrequentState();
      return { state, frequentState };
    } catch (err) {
      console.error('Redis yüklenemedi, dosya verisine düşülüyor:', err.message);
    }
  }
  state = loadState();
  frequentState = loadFrequent();
  return { state, frequentState };
}

function sortFrequent(items) {
  // Ekleme sırası korunur: uzun süre alınmayan (örn. markete uğranmayan) sık alınan
  // geriye düşmez ve asla otomatik silinmez; yalnızca elle × ile çıkarılır.
  return [...items].sort(
    (a, b) =>
      (a.sort ?? 0) - (b.sort ?? 0) ||
      new Date(a.createdAt || 0) - new Date(b.createdAt || 0),
  );
}

function commitFrequent() {
  saveFrequentState();
  broadcast('changed');
}

// ---------- Yardımcılar ----------

const nowISO = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const trLower = (s) => String(s || '').toLocaleLowerCase('tr-TR').trim();
const isColor = (s) => typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s);

function cleanName(value, label, max = 40) {
  const v = String(value ?? '').trim();
  if (!v) throw new HttpError(400, `${label} boş olamaz.`);
  if (v.length > max) throw new HttpError(400, `${label} en fazla ${max} karakter olabilir.`);
  return v;
}

function cleanPin(value) {
  const v = String(value ?? '').trim();
  if (!/^\d{4,8}$/.test(v)) throw new HttpError(400, 'PIN 4–8 haneli rakam olmalıdır.');
  return v;
}

function cleanColor(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!isColor(value)) throw new HttpError(400, 'Geçersiz renk.');
  return value.toLowerCase();
}

function cleanPriceCents(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!Number.isInteger(value) || value < 0 || value > 100000000) {
    throw new HttpError(400, 'Fiyat geçersiz (kuruş cinsinden tam sayı girin).');
  }
  return value;
}

function cleanQuantity(value, unit) {
  let v = null;
  if (value !== null && value !== undefined && value !== '') {
    v = Number(value);
    if (!Number.isFinite(v) || v <= 0 || v > 100000) throw new HttpError(400, 'Miktar geçersiz.');
  }
  let u = unit ? trLower(unit) : null;
  if (u && !UNITS.has(u)) throw new HttpError(400, 'Birim desteklenmiyor.');
  if (v !== null && !u) u = 'adet';
  if (v === null) u = u || null;
  return { quantityValue: v, quantityUnit: v !== null || u ? u : null };
}

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function verifyPin(pin, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const [, salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  try {
    const candidate = crypto.scryptSync(String(pin ?? ''), salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

// ---------- Token ----------

function makeToken(memberId) {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const payload = Buffer.from(`${memberId}.${exp}`, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', state._secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  try {
    const [payload, sig] = String(token || '').split('.');
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', state._secret).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const [memberId, exp] = Buffer.from(payload, 'base64url').toString('utf8').split('.');
    if (!memberId || Number(exp) <= Math.floor(Date.now() / 1000)) return null;
    return getMember(memberId);
  } catch {
    return null;
  }
}

function tokenFromRequest(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  const cookie = req.headers.cookie || '';
  for (const part of cookie.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === 'al_token') return decodeURIComponent(rest.join('='));
  }
  return null;
}

function setAuthCookie(req, res, token) {
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader(
    'Set-Cookie',
    `al_token=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${TOKEN_TTL_SECONDS}${secure ? '; Secure' : ''}`,
  );
}

function clearAuthCookie(res) {
  res.setHeader('Set-Cookie', 'al_token=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
}

// ---------- Model ----------

function getMember(id) {
  return state.members.find((m) => m.id === id) || null;
}

function getMarket(id) {
  return state.markets.find((m) => m.id === id) || null;
}

function getList(id) {
  return (state.lists || []).find((l) => l.id === id) || null;
}

function activeListIdOf(target) {
  const t = target || state;
  if (t.family?.activeListId && (t.lists || []).some((l) => l.id === t.family.activeListId)) return t.family.activeListId;
  return (t.lists && t.lists[0]?.id) || null;
}

function canManageList(member, list) {
  return Boolean(member && list && (member.role === 'owner' || list.createdBy === member.id));
}

function publicMember(m) {
  return {
    id: m.id,
    name: m.name,
    color: m.color,
    role: m.role,
    hasPin: Boolean(m.pinHash),
    createdAt: m.createdAt,
  };
}

function sanitizeState(current) {
  return {
    version: state.version,
    initialized: Boolean(state.family),
    family: state.family
      ? { name: state.family.name, inviteCode: state.family.inviteCode, pinRequired: state.family.pinRequired, activeListId: state.family.activeListId || null, createdAt: state.family.createdAt }
      : null,
    lists: state.lists || [],
    members: state.members.map(publicMember),
    markets: state.markets,
    items: state.items,
    frequent: sortFrequent(frequentState.items),
    monthly: state.monthly || {},
    prices: Object.values(state.prices),
    settings: state.settings,
    currentMemberId: current ? current.id : null,
  };
}

function priceKeyFor(productName, marketId, unit) {
  return `${trLower(productName)}|${marketId || 'genel'}|${trLower(unit || '')}`;
}

function recordPrice(target, item) {
  if (item.priceCents === null || item.priceCents === undefined) return;
  const market = (target.markets || []).find((m) => m.id === item.marketId) || null;
  const key = priceKeyFor(item.name, item.marketId, item.quantityUnit);
  const productKey = trLower(item.name);
  let rec = target.prices[key];
  if (!rec) {
    rec = {
      key,
      product: item.name,
      productKey,
      marketId: item.marketId || null,
      marketName: market ? market.name : 'Genel',
      unit: item.quantityUnit || null,
      entries: [],
    };
    target.prices[key] = rec;
  }
  rec.product = item.name;
  rec.marketName = market ? market.name : rec.marketName;
  const qty = item.quantityValue;
  rec.entries = rec.entries.filter((e) => e.itemId !== item.id);
  rec.entries.push({
    itemId: item.id,
    totalCents: item.priceCents,
    quantityValue: qty ?? null,
    quantityUnit: item.quantityUnit || null,
    unitPriceCents: qty && Number(qty) > 0 ? Math.round(item.priceCents / Number(qty)) : null,
    boughtBy: item.boughtBy,
    boughtAt: item.boughtAt,
  });
  rec.entries = rec.entries.slice(-10); // ürün+market başına en son 10 alım
}

function removePriceEntry(target, itemId) {
  for (const [key, rec] of Object.entries(target.prices)) {
    rec.entries = (rec.entries || []).filter((e) => e.itemId !== itemId);
    if (!rec.entries.length) delete target.prices[key];
  }
}

/** Süresi dolan "alındı" ürünleri siler. force=true ise hepsini siler. Silinen adedini döner. */
function purgeExpired(target, now = new Date(), force = false) {
  if (!target.family) return 0;
  const retention = target.settings ? target.settings.boughtRetentionDays : 7;
  if (!force && retention === null) return 0;
  const cutoff = force ? Infinity : now.getTime() - Number(retention || 0) * DAY_MS;
  const before = target.items.length;
  target.items = target.items.filter((item) => {
    if (item.status !== 'bought') return true;
    if (force) return false;
    const t = new Date(item.boughtAt || '').getTime();
    if (Number.isNaN(t)) return true;
    return t >= cutoff;
  });
  return before - target.items.length;
}

// ---------- Aylık toplamlar (ürün silinse de kalır; düzeltmelerde güncellenir) ----------

function monthKeyOf(iso) {
  const d = new Date(iso || '');
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthlyMarketName(target, item) {
  const market = (target.markets || []).find((m) => m.id === item.marketId) || null;
  return market ? market.name : 'Genel';
}

function monthlyBucket(target, item, create) {
  const key = monthKeyOf(item.boughtAt);
  if (!key) return null;
  if (!target.monthly || typeof target.monthly !== 'object') target.monthly = {};
  if (!target.monthly[key]) {
    if (!create) return null;
    target.monthly[key] = { totalCents: 0, pricedCount: 0, unpricedCount: 0, byMarket: {}, byList: {} };
  }
  return { key, bucket: target.monthly[key] };
}

function monthlyContrib(target, item, priceCents, delta) {
  const found = monthlyBucket(target, item, delta > 0);
  if (!found) return;
  const { key, bucket } = found;
  bucket.byMarket = bucket.byMarket || {};
  bucket.byList = bucket.byList || {};
  if (priceCents === null || priceCents === undefined) {
    bucket.unpricedCount = Math.max(0, (bucket.unpricedCount || 0) + delta);
  } else {
    bucket.totalCents = Math.max(0, (bucket.totalCents || 0) + priceCents * delta);
    bucket.pricedCount = Math.max(0, (bucket.pricedCount || 0) + delta);
    const name = monthlyMarketName(target, item);
    const next = (bucket.byMarket[name] || 0) + priceCents * delta;
    if (next > 0) bucket.byMarket[name] = next;
    else delete bucket.byMarket[name];
    // Liste kırılımı: liste kimliğiyle tutulur (adı değişse de geçmiş bozulmaz), ad anlık görüntüden alınır
    const listId = item.listId || activeListIdOf(target) || 'liste';
    const listName = (target.lists || []).find((l) => l.id === listId)?.name || 'Liste';
    const cur = bucket.byList[listId] || { name: listName, cents: 0 };
    cur.name = listName;
    cur.cents += priceCents * delta;
    if (cur.cents > 0) bucket.byList[listId] = cur;
    else delete bucket.byList[listId];
  }
  if (!bucket.totalCents && !bucket.pricedCount && !bucket.unpricedCount) delete target.monthly[key];
}

function applyMonthlyBuy(target, item) {
  monthlyContrib(target, item, item.priceCents ?? null, 1);
}

function reverseMonthlyBuy(target, item) {
  monthlyContrib(target, item, item.priceCents ?? null, -1);
}

function adjustMonthlyPrice(target, item, oldPriceCents) {
  const newPrice = item.priceCents ?? null;
  if (oldPriceCents === newPrice) return;
  monthlyContrib(target, item, oldPriceCents ?? null, -1);
  monthlyContrib(target, item, newPrice, 1);
}

function maybePurgeAndBroadcast() {
  const removed = purgeExpired(state, new Date(), false);
  if (removed > 0) {
    saveState();
    broadcast('changed');
  }
}

function generateInviteCode() {
  const word = INVITE_WORDS[Math.floor(Math.random() * INVITE_WORDS.length)];
  const num = String(Math.floor(1000 + Math.random() * 9000));
  return `${word}-${num}`;
}

// ---------- Canlı senkron (SSE) ----------

const sseClients = new Set();

function broadcast(type) {
  const payload = `event: change\ndata: ${JSON.stringify({ type, at: nowISO() })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function commit() {
  saveState();
  broadcast('changed');
}

// ---------- Push bildirimleri (Web Push / VAPID, ücretsiz) ----------

function ensureVapidKeys() {
  if (!webpush) return null;
  if (!state._vapid?.publicKey || !state._vapid?.privateKey) {
    const keys = webpush.generateVAPIDKeys();
    state._vapid = { publicKey: keys.publicKey, privateKey: keys.privateKey };
    saveState();
  }
  webpush.setVapidDetails('mailto:alisveris@example.com', state._vapid.publicKey, state._vapid.privateKey);
  return state._vapid;
}

async function sendPushOne(sub, payload) {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payload, { TTL: 3600 });
    return true;
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      state.pushSubscriptions = (state.pushSubscriptions || []).filter((s) => s.endpoint !== sub.endpoint);
      saveState();
    } else {
      console.warn('Push gönderilemedi:', err.statusCode || err.message);
    }
    return false;
  }
}

function notifyPush(actorMemberId, title, body, url = '/') {
  if (!webpush || !(state.pushSubscriptions || []).length) return;
  if (!ensureVapidKeys()) return;
  const payload = JSON.stringify({ title, body, url });
  for (const sub of state.pushSubscriptions.filter((s) => s.memberId !== actorMemberId)) {
    void sendPushOne(sub, payload); // ateşle-unut: hata asıl işlemi etkilemez
  }
}

function notifyItemAdded(item, actorMemberId) {
  const market = getMarket(item.marketId);
  notifyPush(actorMemberId, 'Yeni ürün eklendi', `${item.name}${market ? ` · ${market.name}` : ''} listeye eklendi.`);
}

function notifyItemBought(item, actorMemberId) {
  const scope = state.items.filter((i) => (i.listId || activeListIdOf(state)) === item.listId);
  const done = scope.length > 0 && scope.every((i) => i.status === 'bought');
  if (done) {
    const list = getList(item.listId);
    notifyPush(actorMemberId, 'Liste tamamlandı', `${list?.name || 'Liste'} listesindeki tüm ürünler alındı.`);
  } else {
    notifyPush(actorMemberId, 'Ürün alındı', `${item.name} alındı.`);
  }
}

function notifyListActivated(list, actorMemberId, title = 'Aktif liste değişti') {
  notifyPush(actorMemberId, title, `"${list.name}" artık aktif liste.`);
}

// ---------- HTTP yardımcıları ----------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendError(res, err) {
  if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
  console.error(err);
  return sendJson(res, 500, { error: 'Sunucu hatası oluştu.' });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 100000) {
        // Bağlantıyı koparmadan gövdeyi atlamaya devam et; yanıt bitişte gitsin
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return reject(new HttpError(413, 'İstek çok büyük.'));
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Geçersiz JSON.'));
      }
    });
    req.on('error', reject);
  });
}

// Basit hız sınırı (giriş denemeleri için): IP başına dakikada 30 deneme
const attempts = new Map();
function checkRateLimit(req) {
  const key = `${req.socket.remoteAddress || '?'}:${String(req.url || '').split('?')[0]}`;
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 60000);
  if (list.length >= 30) throw new HttpError(429, 'Çok fazla deneme. Lütfen bir dakika sonra tekrar deneyin.');
  list.push(now);
  attempts.set(key, list);
}

function requireAuth(req) {
  const member = verifyToken(tokenFromRequest(req));
  if (!member) throw new HttpError(401, 'Oturum bulunamadı. Lütfen tekrar giriş yapın.');
  return member;
}

function requireOwner(member) {
  if (member.role !== 'owner') throw new HttpError(403, 'Bu işlem yalnızca aile kurucusu tarafından yapılabilir.');
}

function parseEntryTemplate(body) {
  const name = cleanName(body.name, 'Ürün adı', 60);
  const marketId = body.marketId || null;
  if (marketId && !getMarket(marketId)) throw new HttpError(400, 'Seçilen market bulunamadı.');
  const { quantityValue, quantityUnit } = cleanQuantity(body.quantityValue, body.quantityUnit);
  return {
    name,
    quantityText: String(body.quantityText || '').trim().slice(0, 60),
    note: String(body.note || '').trim().slice(0, 200),
    quantityValue,
    quantityUnit,
    marketId,
  };
}

/** Aynı isimli sık alınan varsa yeni kayıt açmaz, mevcut kaydı döner. */
function addFrequentFromTemplate(tpl, createdBy) {
  const existing = frequentState.items.find((e) => trLower(e.name) === trLower(tpl.name));
  if (existing) return { entry: existing, created: false };
  const maxSort = frequentState.items.reduce((m, e) => Math.max(m, e.sort ?? -1), -1);
  const entry = {
    id: uid(),
    ...tpl,
    useCount: 0,
    lastUsedAt: null,
    createdBy: createdBy || null,
    createdAt: nowISO(),
    sort: maxSort + 1,
  };
  frequentState.items.push(entry);
  commitFrequent();
  return { entry, created: true };
}

// ---------- API ----------

async function handleApi(req, res, url) {
  const method = req.method;
  const pathName = url.pathname;

  // --- Genel ---
  if (method === 'GET' && pathName === '/api/health') {
    return sendJson(res, 200, { ok: true, initialized: Boolean(state.family), version: state.version });
  }

  if (method === 'POST' && pathName === '/api/setup') {
    checkRateLimit(req);
    const body = await readBody(req);
    if (state.family) throw new HttpError(409, 'Aile zaten kurulmuş.');
    const familyName = cleanName(body.familyName, 'Aile adı');
    const ownerName = cleanName(body.name, 'İsminiz', 30);
    const pinRequired = Boolean(body.pinRequired);
    let pinHash = null;
    if (body.pin) pinHash = hashPin(cleanPin(body.pin));
    if (pinRequired && !pinHash) throw new HttpError(400, 'PIN koruması açıksa PIN belirlemelisiniz.');

    const owner = {
      id: uid(),
      name: ownerName,
      color: cleanColor(body.color, MEMBER_COLORS[0]),
      pinHash,
      role: 'owner',
      createdAt: nowISO(),
    };
    const defaultList = { id: uid(), name: 'Haftalık Alışveriş', createdBy: owner.id, createdAt: nowISO(), sort: 0 };
    state.family = { name: familyName, inviteCode: generateInviteCode(), pinRequired, activeListId: defaultList.id, createdAt: nowISO() };
    state.lists = [defaultList];
    state.members = [owner];
    state.markets = DEFAULT_MARKETS.map((m, i) => ({ id: uid(), name: m.name, color: m.color, active: true, sort: i }));
    state.items = [];
    state.prices = {};
    state.settings = { boughtRetentionDays: 7 };
    commit();
    setAuthCookie(req, res, makeToken(owner.id));
    return sendJson(res, 201, { member: publicMember(owner), state: sanitizeState(owner) });
  }

  if (method === 'GET' && pathName === '/api/members') {
    checkRateLimit(req);
    if (!state.family) throw new HttpError(404, 'Henüz aile kurulmamış.');
    const code = trLower(url.searchParams.get('inviteCode') || '');
    if (!code || code !== trLower(state.family.inviteCode)) throw new HttpError(401, 'Davet kodu hatalı.');
    return sendJson(res, 200, {
      familyName: state.family.name,
      pinRequired: state.family.pinRequired,
      members: state.members.map(publicMember),
    });
  }

  if (method === 'POST' && pathName === '/api/join') {
    checkRateLimit(req);
    const body = await readBody(req);
    if (!state.family) throw new HttpError(404, 'Henüz aile kurulmamış.');
    const code = trLower(body.inviteCode || '');
    if (!code || code !== trLower(state.family.inviteCode)) throw new HttpError(401, 'Davet kodu hatalı.');
    const name = cleanName(body.name, 'İsim', 30);
    if (state.members.some((m) => trLower(m.name) === trLower(name))) {
      throw new HttpError(409, 'Bu isim ailede zaten kullanılıyor. Başka bir isim seçin.');
    }
    let pinHash = null;
    if (state.family.pinRequired) {
      if (!body.pin) throw new HttpError(400, 'Bu ailede PIN zorunludur. Lütfen PIN belirleyin.');
      pinHash = hashPin(cleanPin(body.pin));
    } else if (body.pin) {
      pinHash = hashPin(cleanPin(body.pin));
    }
    const member = {
      id: uid(),
      name,
      color: cleanColor(body.color, MEMBER_COLORS[state.members.length % MEMBER_COLORS.length]),
      pinHash,
      role: 'member',
      createdAt: nowISO(),
    };
    state.members.push(member);
    commit();
    setAuthCookie(req, res, makeToken(member.id));
    return sendJson(res, 201, { member: publicMember(member), state: sanitizeState(member) });
  }

  if (method === 'POST' && pathName === '/api/login') {
    checkRateLimit(req);
    const body = await readBody(req);
    const member = getMember(body.memberId);
    if (!member || !state.family) throw new HttpError(401, 'Giriş yapılamadı.');

    if (!state.family.pinRequired) {
      if (body.setPin) {
        member.pinHash = hashPin(cleanPin(body.setPin));
        saveState();
      }
    } else if (member.pinHash) {
      if (!body.pin || !verifyPin(body.pin, member.pinHash)) throw new HttpError(401, 'PIN hatalı.');
    } else {
      // PIN koruması açık ama üyede PIN yok: ilk girişte PIN belirlenir
      const pin = body.setPin || body.pin;
      if (!pin) throw new HttpError(401, 'Bu ailede PIN zorunludur. Lütfen PIN belirleyin.');
      member.pinHash = hashPin(cleanPin(pin));
      saveState();
    }
    setAuthCookie(req, res, makeToken(member.id));
    return sendJson(res, 200, { member: publicMember(member), state: sanitizeState(member) });
  }

  if (method === 'POST' && pathName === '/api/logout') {
    await readBody(req).catch(() => ({}));
    clearAuthCookie(res);
    return sendJson(res, 200, { ok: true });
  }

  // --- Canlı senkron ---
  if (method === 'GET' && pathName === '/api/events') {
    requireAuth(req);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`event: ready\ndata: ${JSON.stringify({ type: 'ready' })}\n\n`);
    sseClients.add(res);
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* kopmuş */ }
    }, 25000);
    heartbeat.unref?.();
    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
    return;
  }

  // --- Geri kalanı giriş ister ---
  const me = requireAuth(req);

  // Push abonelikleri
  if (method === 'GET' && pathName === '/api/push/vapid-public-key') {
    if (!webpush) throw new HttpError(503, 'Bildirim servisi kurulu değil. Sunucuda "npm install" çalıştırın.');
    const keys = ensureVapidKeys();
    return sendJson(res, 200, { publicKey: keys.publicKey });
  }

  if (method === 'POST' && pathName === '/api/push/subscribe') {
    const body = await readBody(req);
    const endpoint = String(body.endpoint || '');
    const p256dh = String(body.keys?.p256dh || '');
    const auth = String(body.keys?.auth || '');
    if (!endpoint.startsWith('https://') || endpoint.length > 2048 || p256dh.length < 10 || auth.length < 10) {
      throw new HttpError(400, 'Geçersiz push aboneliği.');
    }
    if (!Array.isArray(state.pushSubscriptions)) state.pushSubscriptions = [];
    const existing = state.pushSubscriptions.find((s) => s.endpoint === endpoint);
    if (existing) {
      existing.memberId = me.id;
      existing.keys = { p256dh, auth };
    } else {
      state.pushSubscriptions.push({
        id: uid(),
        memberId: me.id,
        endpoint,
        keys: { p256dh, auth },
        createdAt: nowISO(),
      });
    }
    saveState();
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathName === '/api/push/unsubscribe') {
    const body = await readBody(req);
    const endpoint = String(body.endpoint || '');
    const before = (state.pushSubscriptions || []).length;
    state.pushSubscriptions = (state.pushSubscriptions || []).filter((s) => !(s.endpoint === endpoint && s.memberId === me.id));
    if (state.pushSubscriptions.length !== before) saveState();
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathName === '/api/push/test') {
    await readBody(req).catch(() => ({}));
    if (!webpush) throw new HttpError(503, 'Bildirim servisi kurulu değil. Sunucuda "npm install" çalıştırın.');
    ensureVapidKeys();
    const mine = (state.pushSubscriptions || []).filter((s) => s.memberId === me.id);
    const payload = JSON.stringify({ title: 'Test bildirimi', body: 'Bildirimler çalışıyor ✓', url: '/' });
    const results = await Promise.all(mine.map((s) => sendPushOne(s, payload)));
    return sendJson(res, 200, { sent: results.filter(Boolean).length, failed: results.length - results.filter(Boolean).length });
  }

  if (method === 'GET' && pathName === '/api/state') {
    maybePurgeAndBroadcast();
    return sendJson(res, 200, sanitizeState(me));
  }

  // Listeler (çoklu liste; biri aktif, diğerleri isimli bekler)
  if (method === 'POST' && pathName === '/api/lists') {
    const body = await readBody(req);
    const name = cleanName(body.name, 'Liste adı');
    if ((state.lists || []).some((l) => trLower(l.name) === trLower(name))) throw new HttpError(409, 'Bu isimde bir liste zaten var.');
    const list = {
      id: uid(),
      name,
      createdBy: me.id,
      createdAt: nowISO(),
      sort: (state.lists || []).reduce((m, l) => Math.max(m, l.sort ?? -1), -1) + 1,
    };
    state.lists.push(list);
    state.family.activeListId = list.id; // yeni liste hemen aktif olur
    commit();
    notifyListActivated(list, me.id, 'Yeni liste aktif');
    return sendJson(res, 201, { list, activeListId: list.id });
  }

  const listMatch = pathName.match(/^\/api\/lists\/([^/]+)(?:\/(activate))?$/);
  if (listMatch) {
    const list = getList(listMatch[1]);
    if (!list) throw new HttpError(404, 'Liste bulunamadı.');
    const action = listMatch[2];

    if (method === 'POST' && action === 'activate') {
      await readBody(req).catch(() => ({}));
      state.family.activeListId = list.id;
      commit();
      notifyListActivated(list, me.id);
      return sendJson(res, 200, { list, activeListId: list.id });
    }

    if (method === 'PATCH' && !action) {
      if (!canManageList(me, list)) throw new HttpError(403, 'Yalnızca listeyi oluşturan veya kurucu bu listeyi yönetebilir.');
      const body = await readBody(req);
      if (body.name !== undefined) {
        const name = cleanName(body.name, 'Liste adı');
        if ((state.lists || []).some((l) => l.id !== list.id && trLower(l.name) === trLower(name))) throw new HttpError(409, 'Bu isimde bir liste zaten var.');
        list.name = name;
      }
      commit();
      return sendJson(res, 200, { list });
    }

    if (method === 'DELETE' && !action) {
      if (!canManageList(me, list)) throw new HttpError(403, 'Yalnızca listeyi oluşturan veya kurucu bu listeyi silebilir.');
      if (state.family.activeListId === list.id) throw new HttpError(400, 'Aktif liste silinemez. Önce başka bir listeyi aktif yapın.');
      state.lists = state.lists.filter((l) => l.id !== list.id);
      state.items = state.items.filter((i) => i.listId !== list.id);
      commit();
      return sendJson(res, 200, { ok: true });
    }
  }

  // Sık alınanlar (ayrı frequent.json dosyasında yaşar)
  if (method === 'POST' && pathName === '/api/frequent') {
    const body = await readBody(req);
    const tpl = parseEntryTemplate(body);
    const { entry, created } = addFrequentFromTemplate(tpl, me.id);
    return sendJson(res, created ? 201 : 200, { entry, alreadyExisted: !created });
  }

  const frequentFromItemMatch = pathName.match(/^\/api\/frequent\/from-item\/([^/]+)$/);
  if (method === 'POST' && frequentFromItemMatch) {
    const src = state.items.find((i) => i.id === frequentFromItemMatch[1]);
    if (!src) throw new HttpError(404, 'Ürün bulunamadı.');
    await readBody(req).catch(() => ({}));
    const { entry, created } = addFrequentFromTemplate(
      {
        name: src.name,
        quantityText: src.quantityText || '',
        note: src.note || '',
        quantityValue: src.quantityValue ?? null,
        quantityUnit: src.quantityUnit || null,
        marketId: src.marketId || null,
      },
      me.id,
    );
    return sendJson(res, created ? 201 : 200, { entry, alreadyExisted: !created });
  }

  const frequentAddMatch = pathName.match(/^\/api\/frequent\/([^/]+)\/add$/);
  if (method === 'POST' && frequentAddMatch) {
    const entry = frequentState.items.find((e) => e.id === frequentAddMatch[1]);
    if (!entry) throw new HttpError(404, 'Sık alınan bulunamadı.');
    await readBody(req).catch(() => ({}));
    const item = {
      id: uid(),
      listId: activeListIdOf(state),
      name: entry.name,
      quantityText: entry.quantityText || '',
      note: entry.note || '',
      quantityValue: entry.quantityValue ?? null,
      quantityUnit: entry.quantityUnit || null,
      marketId: entry.marketId || null,
      status: 'active',
      addedBy: me.id,
      addedAt: nowISO(),
      boughtBy: null,
      boughtAt: null,
      priceCents: null,
    };
    state.items.push(item);
    entry.useCount = (entry.useCount || 0) + 1;
    entry.lastUsedAt = item.addedAt;
    saveState();
    saveFrequentState();
    broadcast('changed');
    notifyItemAdded(item, me.id);
    return sendJson(res, 201, { item, entry });
  }

  const frequentMatch = pathName.match(/^\/api\/frequent\/([^/]+)$/);
  if (method === 'DELETE' && frequentMatch) {
    const before = frequentState.items.length;
    frequentState.items = frequentState.items.filter((e) => e.id !== frequentMatch[1]);
    if (frequentState.items.length === before) throw new HttpError(404, 'Sık alınan bulunamadı.');
    commitFrequent();
    return sendJson(res, 200, { ok: true });
  }

  // Marketler
  if (method === 'POST' && pathName === '/api/markets') {
    const body = await readBody(req);
    const name = cleanName(body.name, 'Market adı');
    if (state.markets.some((m) => trLower(m.name) === trLower(name))) throw new HttpError(409, 'Bu market zaten var.');
    const market = {
      id: uid(),
      name,
      color: cleanColor(body.color, MEMBER_COLORS[state.markets.length % MEMBER_COLORS.length]),
      active: true,
      sort: state.markets.length,
    };
    state.markets.push(market);
    commit();
    return sendJson(res, 201, { market });
  }

  const marketMatch = pathName.match(/^\/api\/markets\/([^/]+)$/);
  if (method === 'PATCH' && marketMatch) {
    const market = getMarket(marketMatch[1]);
    if (!market) throw new HttpError(404, 'Market bulunamadı.');
    const body = await readBody(req);
    if (body.name !== undefined) {
      const name = cleanName(body.name, 'Market adı');
      if (state.markets.some((m) => m.id !== market.id && trLower(m.name) === trLower(name))) throw new HttpError(409, 'Bu market zaten var.');
      market.name = name;
    }
    if (body.color !== undefined) market.color = cleanColor(body.color, market.color);
    if (body.active !== undefined) market.active = Boolean(body.active);
    commit();
    return sendJson(res, 200, { market });
  }

  // Ürünler
  if (method === 'POST' && pathName === '/api/items') {
    const body = await readBody(req);
    const name = cleanName(body.name, 'Ürün adı', 60);
    const marketId = body.marketId || null;
    if (marketId && !getMarket(marketId)) throw new HttpError(400, 'Seçilen market bulunamadı.');
    const listId = body.listId || activeListIdOf(state);
    if (body.listId && !getList(body.listId)) throw new HttpError(400, 'Seçilen liste bulunamadı.');
    const { quantityValue, quantityUnit } = cleanQuantity(body.quantityValue, body.quantityUnit);
    const item = {
      id: uid(),
      listId,
      name,
      quantityText: String(body.quantityText || '').trim().slice(0, 60),
      note: String(body.note || '').trim().slice(0, 200),
      quantityValue,
      quantityUnit,
      marketId,
      status: 'active',
      addedBy: me.id,
      addedAt: nowISO(),
      boughtBy: null,
      boughtAt: null,
      priceCents: null,
    };
    state.items.push(item);
    commit();
    notifyItemAdded(item, me.id);
    return sendJson(res, 201, { item });
  }

  const itemMatch = pathName.match(/^\/api\/items\/([^/]+)(?:\/(buy|unbuy|price))?$/);
  if (itemMatch) {
    const item = state.items.find((i) => i.id === itemMatch[1]);
    if (!item) throw new HttpError(404, 'Ürün bulunamadı.');
    const action = itemMatch[2];

    if (method === 'PATCH' && !action) {
      if (item.status === 'bought') throw new HttpError(409, 'Alınmış ürünü düzenlemek için önce geri alın (bekliyor durumuna) veya fiyatını fiyat alanından değiştirin.');
      const body = await readBody(req);
      if (body.name !== undefined) item.name = cleanName(body.name, 'Ürün adı', 60);
      if (body.quantityText !== undefined) item.quantityText = String(body.quantityText || '').trim().slice(0, 60);
      if (body.note !== undefined) item.note = String(body.note || '').trim().slice(0, 200);
      if (body.marketId !== undefined) {
        const marketId = body.marketId || null;
        if (marketId && !getMarket(marketId)) throw new HttpError(400, 'Seçilen market bulunamadı.');
        item.marketId = marketId;
      }
      if (body.listId !== undefined) {
        if (!body.listId || !getList(body.listId)) throw new HttpError(400, 'Seçilen liste bulunamadı.');
        item.listId = body.listId;
      }
      if (body.quantityValue !== undefined || body.quantityUnit !== undefined) {
        const q = cleanQuantity(
          body.quantityValue !== undefined ? body.quantityValue : item.quantityValue,
          body.quantityUnit !== undefined ? body.quantityUnit : item.quantityUnit,
        );
        item.quantityValue = q.quantityValue;
        item.quantityUnit = q.quantityUnit;
      }
      commit();
      return sendJson(res, 200, { item });
    }

    if (method === 'DELETE' && !action) {
      state.items = state.items.filter((i) => i.id !== item.id);
      commit();
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && action === 'buy') {
      if (item.status === 'bought') throw new HttpError(409, 'Bu ürün zaten alınmış olarak işaretli.');
      const body = await readBody(req);
      item.priceCents = cleanPriceCents(body.priceCents);
      item.status = 'bought';
      item.boughtBy = me.id;
      item.boughtAt = nowISO();
      recordPrice(state, item);
      applyMonthlyBuy(state, item);
      commit();
      notifyItemBought(item, me.id);
      return sendJson(res, 200, { item });
    }

    if (method === 'POST' && action === 'unbuy') {
      if (item.status !== 'bought') throw new HttpError(409, 'Bu ürün alınmış olarak işaretli değil.');
      await readBody(req).catch(() => ({}));
      reverseMonthlyBuy(state, item);
      item.status = 'active';
      item.boughtBy = null;
      item.boughtAt = null;
      item.priceCents = null;
      removePriceEntry(state, item.id);
      commit();
      return sendJson(res, 200, { item });
    }

    if (method === 'POST' && action === 'price') {
      if (item.status !== 'bought') throw new HttpError(409, 'Fiyat yalnızca alınmış ürünler için girilebilir.');
      const body = await readBody(req);
      const oldPriceCents = item.priceCents ?? null;
      item.priceCents = cleanPriceCents(body.priceCents);
      removePriceEntry(state, item.id);
      recordPrice(state, item);
      adjustMonthlyPrice(state, item, oldPriceCents);
      commit();
      return sendJson(res, 200, { item });
    }
  }

  // Ayarlar (yalnızca kurucu)
  if (method === 'POST' && pathName === '/api/settings') {
    requireOwner(me);
    const body = await readBody(req);
    if (body.pinRequired !== undefined) state.family.pinRequired = Boolean(body.pinRequired);
    if (body.boughtRetentionDays !== undefined) {
      const v = body.boughtRetentionDays;
      if (v !== null && (!Number.isInteger(v) || v < 0 || v > 365)) throw new HttpError(400, 'Silme süresi 0–365 gün arası veya boş olmalıdır.');
      state.settings.boughtRetentionDays = v;
    }
    commit();
    maybePurgeAndBroadcast();
    return sendJson(res, 200, { state: sanitizeState(me) });
  }

  if (method === 'POST' && pathName === '/api/cleanup') {
    requireOwner(me);
    await readBody(req).catch(() => ({}));
    const removed = purgeExpired(state, new Date(), true);
    if (removed > 0) commit();
    return sendJson(res, 200, { removed, state: sanitizeState(me) });
  }

  // Üyeler
  if (method === 'POST' && pathName === '/api/members') {
    requireOwner(me);
    const body = await readBody(req);
    const name = cleanName(body.name, 'İsim', 30);
    if (state.members.some((m) => trLower(m.name) === trLower(name))) throw new HttpError(409, 'Bu isim ailede zaten kullanılıyor.');
    const member = {
      id: uid(),
      name,
      color: cleanColor(body.color, MEMBER_COLORS[state.members.length % MEMBER_COLORS.length]),
      pinHash: body.pin ? hashPin(cleanPin(body.pin)) : null,
      role: 'member',
      createdAt: nowISO(),
    };
    state.members.push(member);
    commit();
    return sendJson(res, 201, { member: publicMember(member) });
  }

  if (method === 'POST' && pathName === '/api/me/pin') {
    const body = await readBody(req);
    if (me.pinHash && !verifyPin(body.currentPin, me.pinHash)) throw new HttpError(401, 'Mevcut PIN hatalı.');
    if (body.newPin === null || body.newPin === '') {
      if (state.family.pinRequired) throw new HttpError(400, 'Ailede PIN zorunluyken PIN kaldırılamaz.');
      me.pinHash = null;
    } else {
      me.pinHash = hashPin(cleanPin(body.newPin));
    }
    commit();
    return sendJson(res, 200, { member: publicMember(me) });
  }

  const memberMatch = pathName.match(/^\/api\/members\/([^/]+)(?:\/(reset-pin))?$/);
  if (memberMatch) {
    const target = getMember(memberMatch[1]);
    if (!target) throw new HttpError(404, 'Üye bulunamadı.');
    const action = memberMatch[2];

    if (method === 'PATCH' && !action) {
      if (me.id !== target.id) requireOwner(me);
      const body = await readBody(req);
      if (body.name !== undefined) {
        const name = cleanName(body.name, 'İsim', 30);
        if (state.members.some((m) => m.id !== target.id && trLower(m.name) === trLower(name))) throw new HttpError(409, 'Bu isim ailede zaten kullanılıyor.');
        target.name = name;
      }
      if (body.color !== undefined) target.color = cleanColor(body.color, target.color);
      commit();
      return sendJson(res, 200, { member: publicMember(target) });
    }

    if (method === 'POST' && action === 'reset-pin') {
      requireOwner(me);
      const body = await readBody(req);
      target.pinHash = body.pin ? hashPin(cleanPin(body.pin)) : null;
      commit();
      return sendJson(res, 200, { member: publicMember(target) });
    }

    if (method === 'DELETE' && !action) {
      requireOwner(me);
      if (me.id === target.id) throw new HttpError(400, 'Kendinizi silemezsiniz.');
      state.members = state.members.filter((m) => m.id !== target.id);
      commit();
      return sendJson(res, 200, { ok: true });
    }
  }

  throw new HttpError(404, 'Bulunamadı.');
}

// ---------- Statik dosyalar ----------

function serveStatic(req, res, url) {
  let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
  try {
    filePath = decodeURIComponent(filePath);
  } catch {
    return sendJson(res, 400, { error: 'Geçersiz yol.' });
  }
  // SPA için bilinmeyen sayfa yollarında index.html sun (derin bağlantı yok ama zararsız)
  const root = path.resolve(PUBLIC_DIR);
  const resolved = path.resolve(root, `.${filePath}`);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return sendJson(res, 404, { error: 'Bulunamadı.' });
  }
  fs.readFile(resolved, (err, data) => {
    if (err) {
      if (!path.extname(resolved)) {
        return serveStatic(req, res, new URL('/index.html', url.origin || 'http://localhost'));
      }
      return sendJson(res, 404, { error: 'Bulunamadı.' });
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Length': data.length,
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

// ---------- Sunucu ----------

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'");
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  } catch (err) {
    if (!res.headersSent) sendError(res, err);
    else res.destroy();
  }
});

if (require.main === module) {
  initializeState()
    .then(() => {
      const { url, token } = redisConfig();
      if (!(url && token) && !fs.existsSync(FREQUENT_FILE)) {
        try { saveFrequentState(); } catch { /* yazılamazsa ilk değişiklikte yazılır */ }
      }
      maybePurgeAndBroadcast();
      const hourly = setInterval(maybePurgeAndBroadcast, 3600 * 1000);
      hourly.unref?.();
      server.listen(PORT, HOST, () => {
        console.log(`Aile Alışveriş Listesi çalışıyor: http://localhost:${server.address().port}`);
        console.log(redisConfig().url ? 'Veri deposu: Upstash Redis' : `Veri dosyası: ${DATA_FILE}`);
      });
      const shutdown = async () => {
        for (const res of sseClients) { try { res.end(); } catch { /* yoksay */ } }
        try { await Promise.race([persistChain, new Promise((r) => setTimeout(r, 3000))]); } catch { /* yoksay */ }
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 2000).unref?.();
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Başlangıç hatası:', err);
      process.exit(1);
    });
}

module.exports = {
  freshState,
  purgeExpired,
  recordPrice,
  removePriceEntry,
  applyMonthlyBuy,
  reverseMonthlyBuy,
  adjustMonthlyPrice,
  monthKeyOf,
  priceKeyFor,
  hashPin,
  verifyPin,
  sortFrequent,
  initializeState,
  saveState,
  saveFrequentState,
  flushPersistence,
};
