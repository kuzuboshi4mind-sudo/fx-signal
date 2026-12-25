const test = require('node:test'), assert = require('node:assert');
const V = require('../research/volume-check.js');
test('米ドル換算：円の通貨ペアは数量×値段÷ドル円、新規と決済で2倍', () => {
  assert.strictEqual(Math.round(V.usdVolume({ symbol: 'EUR/JPY', units: 10000, price: 172 }, 160)), 21500);
  assert.strictEqual(V.usdVolume({ symbol: 'USD/JPY', units: 10000, price: 160 }, 160), 20000);
});
test('月の取引量と月末の見込み', () => {
  const t = Date.UTC(2026, 11, 7, 1); // 12/7(月) 10時 JST
  const book = { closed: [{ symbol: 'USD/JPY', units: 50000, price: 160, openT: t }], open: [] };
  const r = V.check(book, '2026-12', Date.UTC(2026, 11, 8, 3)); // 12/1〜12/8 正午 JST：平日6日経過
  assert.strictEqual(r.volume, 100000);
  assert.strictEqual(r.weekdaysDone, 6);
  assert.ok(r.projected > r.volume && r.short >= 0);
});
