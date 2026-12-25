// 今月の本番の取引量（米ドル換算）を live.json から概算し、月末の見込みとゴールド会員の条件（月50万ドル）を比べる（2026-12-25）
// OANDA は新規と決済の両方を数える。円の通貨ペアは 数量×値段（円）÷ドル円 で米ドルに直す（12月は12/21までで $342,354 と出て、OANDA の表示 $341,878 とほぼ一致）
// 使い方：node research/volume-check.js <live.json> [YYYY-MM]
'use strict';
const GOLD = 500000;
function usdVolume(x, usdjpy) {
  const base = x.symbol.split('/')[0], quote = x.symbol.split('/')[1];
  const perUnitUsd = base === 'USD' ? 1 : quote === 'JPY' ? x.price / usdjpy : quote === 'USD' ? x.price : NaN;
  return 2 * x.units * perUnitUsd;
}
// 平日の数（土日を除く。祝日・年末年始は数えない＝見込みはやや多めに出る）
function weekdays(from, to) { let n = 0; for (let t = from; t < to; t += 864e5) { const g = new Date(t).getUTCDay(); if (g !== 0 && g !== 6) n++; } return n; }
function check(book, month, now = Date.now()) {
  const [y, m] = month.split('-').map(Number);
  const start = Date.UTC(y, m - 1, 1) - 9 * 3600e3, end = Date.UTC(y, m, 1) - 9 * 3600e3; // 日本時間の月初〜月末
  const trades = (book.closed || []).concat(book.open || []).filter(x => x.openT >= start && x.openT < end);
  const uj = [...(book.closed || [])].reverse().find(x => x.symbol === 'USD/JPY');
  const usdjpy = uj ? uj.price : 155;
  const vol = trades.reduce((a, x) => a + usdVolume(x, usdjpy), 0);
  const t = Math.min(now, end), done = weekdays(start, t), left = weekdays(t, end);
  const projected = done ? vol + vol / done * left : vol;
  return { month, trades: trades.length, volume: Math.round(vol), projected: Math.round(projected), short: Math.max(0, Math.round(GOLD - projected)), weekdaysDone: done, weekdaysLeft: left };
}
module.exports = { usdVolume, weekdays, check };
if (require.main === module) {
  const book = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
  const month = process.argv[3] || new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
  const r = check(book, month);
  console.log(`${r.month}：${r.trades}回・$${r.volume.toLocaleString()}（平日 ${r.weekdaysDone}日経過・残り ${r.weekdaysLeft}日）→ 月末見込み $${r.projected.toLocaleString()}${r.short ? `、ゴールドに $${r.short.toLocaleString()} 不足の見込み（取引量の反映は約2日遅れ）` : '、ゴールドの条件を満たす見込み'}`);
}
