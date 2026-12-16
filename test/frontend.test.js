'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parsePriceInput, cheapestKey, comparisonGroups } = require('../public/app.js');

test('parsePriceInput: virgüllü/noktalı fiyat kuruşa çevrilir', () => {
  assert.equal(parsePriceInput(''), null);
  assert.equal(parsePriceInput('42,90'), 4290);
  assert.equal(parsePriceInput('42.90'), 4290);
  assert.equal(parsePriceInput('42,9'), 4290);
  assert.equal(parsePriceInput('7'), 700);
  assert.equal(parsePriceInput('0,05'), 5);
  assert.equal(parsePriceInput(' 12 ,5 '), 1250);
});

test('parsePriceInput: geçersiz biçimler reddedilir', () => {
  for (const bad of ['abc', '1,234', '-5', '4a2', '1.2.3']) {
    assert.throws(() => parsePriceInput(bad), undefined, bad);
  }
});

const rec = (key, totalCents, unitPriceCents) => ({
  key,
  entries: [{ totalCents, unitPriceCents }],
});

test('cheapestKey: hepsinde birim fiyat varsa birime göre en ucuzu seçer', () => {
  const rows = [rec('a', 1000, 500), rec('b', 900, 300), rec('c', 2000, 900)];
  assert.equal(cheapestKey(rows), 'b');
});

test('cheapestKey: birim fiyat eksikse toplam fiyata düşer', () => {
  // a'nın birimi ucuz görünse de b'nin birimi bilinmediği için toplam karşılaştırılır
  const rows = [rec('a', 1000, 100), rec('b', 900, null)];
  assert.equal(cheapestKey(rows), 'b');
});

test('comparisonGroups: ürün/birim filtresi ve arama', () => {
  const records = [
    { key: 'k1', product: 'Süt', productKey: 'süt', marketName: 'BİM', unit: 'litre', entries: [{ totalCents: 8590, unitPriceCents: 4295 }] },
    { key: 'k2', product: 'Süt', productKey: 'süt', marketName: 'Migros', unit: 'litre', entries: [{ totalCents: 9190, unitPriceCents: 4595 }] },
    { key: 'k3', product: 'Süt', productKey: 'süt', marketName: 'BİM', unit: 'adet', entries: [{ totalCents: 3000, unitPriceCents: 3000 }] },
    { key: 'k4', product: 'Ekmek', productKey: 'ekmek', marketName: 'Genel', unit: 'adet', entries: [{ totalCents: 1500, unitPriceCents: 1500 }] },
    { key: 'k5', product: 'Kahve', productKey: 'kahve', marketName: 'Genel', unit: 'paket', entries: [] },
  ];

  const milk = comparisonGroups({ productName: 'süt', unit: 'litre' }, records);
  assert.equal(milk.length, 1);
  assert.equal(milk[0].rows.length, 2);

  const bread = comparisonGroups({ query: 'ekm' }, records);
  assert.equal(bread.length, 1);
  assert.equal(bread[0].product, 'Ekmek');

  const all = comparisonGroups({}, records);
  assert.equal(all.length, 3); // süt/litre, süt/adet, ekmek/adet (boş kayıtlı kahve elenir)
});
