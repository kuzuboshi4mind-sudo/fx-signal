// 本番まわりのエラーを LINE で知らせる（2026-12-10 ユーザー了承）。
// 同じ種類のエラーは1時間に1回まで（data/alerts.json に最後に送った時刻を残す）。
// 本文にはエラーの内容だけを書き、金額・口座番号・鍵は入れない。
'use strict';
const fs = require('fs');
const path = require('path');

const HOUR = 3600e3;
const FILE = path.join(__dirname, '..', 'data', 'alerts.json');

// book: { last: { [key]: 送った時刻 } }。送るべきなら true を返し、時刻を記録する
function shouldAlert(book, key, now, gapMs = HOUR) {
  book.last ||= {};
  const prev = book.last[key];
  if (prev && now - prev < gapMs) return false;
  book.last[key] = now;
  return true;
}

// 鍵らしい長い英数字を伏せる（エラー文に紛れ込んでも LINE に出さない）
function scrub(text) {
  return String(text).replace(/[A-Za-z0-9_\-]{24,}/g, '***').slice(0, 300);
}

async function alertError(key, label, err) {
  const { LINE_TOKEN, LINE_USER_ID } = process.env;
  if (!LINE_TOKEN || !LINE_USER_ID) return false;
  let book = {}; try { book = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
  if (!shouldAlert(book, key, Date.now())) return false;
  try { fs.writeFileSync(FILE, JSON.stringify(book)); } catch {}
  const msg = /401|403/.test(String(err && err.message))
    ? '→ APIトークンが無効の可能性があります（GitHub の OANDA_TOKEN を確認）'
    : '→ 次の回（15分後）で自動的にやり直します。続く場合は確認が必要です';
  const text = `【FXボット：${label}でエラー】\n${scrub(err && err.message || err)}\n${msg}\n（同じエラーは1時間に1回だけ知らせます）`;
  try {
    const res = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${LINE_TOKEN}` },
      body: JSON.stringify({ to: LINE_USER_ID, messages: [{ type: 'text', text }] }),
    });
    return res.ok;
  } catch { return false; }
}

module.exports = { shouldAlert, scrub, alertError };
