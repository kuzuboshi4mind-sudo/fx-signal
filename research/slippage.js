// 本番の約定のずれを、入った時刻（日本時間の時）ごとに集計する（2027-01-01）
// ずれは「計画の値段より不利なら＋」（銭）。取引の薄い時間（朝7時台など）の不利なずれを見張るため
// 使い方：node research/slippage.js live.json
'use strict';
const JST = 9 * 3600e3;

function slipSen(t) {
  if (t.plannedEntry == null || t.price == null) return null;
  const d = t.dir === 'long' ? t.price - t.plannedEntry : t.plannedEntry - t.price;
  return d * 100;
}

function byHour(book) {
  const all = [...(book.closed || []), ...(book.open || [])];
  const out = {};
  for (const t of all) {
    const s = slipSen(t);
    if (s == null || !t.openT) continue;
    const h = new Date(t.openT + JST).getUTCHours();
    const o = (out[h] ||= { n: 0, sum: 0, worst: -Infinity });
    o.n++; o.sum += s; o.worst = Math.max(o.worst, s);
  }
  for (const h in out) out[h].avg = out[h].sum / out[h].n;
  return out;
}

module.exports = { slipSen, byHour };

if (require.main === module) {
  const book = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
  const r = byHour(book);
  for (const h of Object.keys(r).sort((a, b) => a - b))
    console.log(`${String(h).padStart(2)}時  ${r[h].n}回  平均 ${r[h].avg.toFixed(2)}銭  最悪 ${r[h].worst.toFixed(1)}銭（＋は不利）`);
}
