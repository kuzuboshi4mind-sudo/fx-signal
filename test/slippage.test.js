'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { slipSen, byHour } = require('../research/slippage.js');

test('約定のずれは不利な向きを＋で数える', () => {
  assert.ok(Math.abs(slipSen({ dir: 'long', price: 172.195, plannedEntry: 172.098 }) - 9.7) < 1e-6);
  assert.ok(Math.abs(slipSen({ dir: 'short', price: 173.372, plannedEntry: 173.313 }) + 5.9) < 1e-6);
  assert.strictEqual(slipSen({ dir: 'long', price: 1 }), null);
});

test('入った時刻（日本時間）ごとに集計する', () => {
  const t7 = Date.UTC(2026, 11, 30, 22, 7); // 日本時間 7:07
  const r = byHour({ closed: [{ dir: 'long', price: 100.1, plannedEntry: 100, openT: t7 }], open: [{ dir: 'short', price: 100, plannedEntry: 100.02, openT: t7 }] });
  assert.strictEqual(r[7].n, 2);
  assert.ok(Math.abs(r[7].avg - 6) < 1e-6);
  assert.ok(Math.abs(r[7].worst - 10) < 1e-6);
});
