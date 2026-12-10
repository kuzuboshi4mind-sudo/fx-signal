'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { shouldAlert, scrub } = require('../bot/alert.js');

test('同じ種類のエラーは1時間に1回だけ', () => {
  const book = {}, t = Date.UTC(2026, 11, 10, 6);
  assert.strictEqual(shouldAlert(book, 'live', t), true);
  assert.strictEqual(shouldAlert(book, 'live', t + 15 * 60e3), false);
  assert.strictEqual(shouldAlert(book, 'nav', t + 15 * 60e3), true);   // 種類が違えば送る
  assert.strictEqual(shouldAlert(book, 'live', t + 60 * 60e3), true);  // 1時間たてば再び送る
});

test('鍵らしい長い文字列は伏せる', () => {
  const s = scrub('OANDA API の読み取りに失敗しました（accounts：401） token=abcdef0123456789abcdef0123456789-abcdef');
  assert.ok(s.includes('401'));
  assert.ok(!s.includes('abcdef0123456789abcdef0123456789'));
});
