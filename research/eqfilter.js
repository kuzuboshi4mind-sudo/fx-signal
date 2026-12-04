// 資産曲線フィルター（2026-12-04）：手法そのものの直近成績が悪い間は「本番は休む」（試し運転は続ける）
// 入力：normal.js の TRADES_OUT（時刻・向き・R）。使い方: node research/eqfilter.js <trades.json> <PAIR,PAIR> [variant]
'use strict';
const T = require(require('path').resolve(process.argv[2]));
const pairs = process.argv[3].split(','), vk = process.argv[4] || 'ev_gap';
const all = []; for (const p of pairs) for (const [t, d, r] of (T[p] && T[p][vk]) || []) all.push({ p, t, d, r });
all.sort((a, b) => a.t - b.t);
const lastT = Math.max(...all.map(x => x.t)), Y = 365.25 * 86400e3;
const round = (t) => (t >= lastT - Y ? 2 : t >= lastT - 2 * Y ? 1 : t >= lastT - 3 * Y ? 0 : -1);
// 決済時刻が分からないので「直前 N 件（エントリー順で一つ前まで）」の合計で近似。保有中の取引は含めないよう1件ずらす（gap=1）
function run(rule) {
  const rs = [0, 0, 0]; let n = 0, eq = 0, pk = 0, dd = 0;
  all.forEach((x, i) => {
    const hist = all.slice(0, Math.max(0, i - 1)).map(y => y.r);
    if (!rule(hist)) return;
    const rd = round(x.t); if (rd < 0) return;
    rs[rd] += x.r; n++; eq += x.r; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq);
  });
  return { sum: rs.reduce((a, b) => a + b, 0), rs, n, dd };
}
const sumLast = (h, k) => h.slice(-k).reduce((a, b) => a + b, 0);
const rules = {
  'いつも入る': () => true,
  '直近10件の合計が0以上': (h) => h.length < 10 || sumLast(h, 10) >= 0,
  '直近20件の合計が0以上': (h) => h.length < 20 || sumLast(h, 20) >= 0,
  '直近30件の合計が0以上': (h) => h.length < 30 || sumLast(h, 30) >= 0,
  '資産曲線が20件平均より上': (h) => { if (h.length < 21) return true; let c = 0; const eq = h.map(v => (c += v)); const ma = eq.slice(-20).reduce((a, b) => a + b, 0) / 20; return eq.at(-1) >= ma; },
  '3連敗したら次の1件休む': (h) => !(h.length >= 3 && h.slice(-3).every(v => v < 0)),
};
const f = (o) => `${o.sum.toFixed(1)}R [${o.rs.map(v => v.toFixed(1)).join('/')}] 回数${o.n} 最大の落ち込み${o.dd.toFixed(1)}R`;
const base = run(rules['いつも入る']);
for (const [k, rule] of Object.entries(rules)) {
  const o = run(rule);
  // 運だけの比較：同じ割合を無作為に休んだとき（200回）の合計の分布
  let better = 0; const keep = o.n / base.n;
  if (k !== 'いつも入る') for (let s = 0; s < 200; s++) {
    let seed = 7 + s; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    let sum = 0; for (const x of all) if (round(x.t) >= 0 && rnd() < keep) sum += x.r;
    if (sum >= o.sum) better++;
  }
  const all3 = k === 'いつも入る' ? '' : (o.rs.every((v, i) => v > base.rs[i]) ? '　3年とも改善' : '　3年そろわず');
  console.log(`${k.padEnd(14)} ${f(o)}${k === 'いつも入る' ? '' : `　無作為に休んだ方が良かった割合 ${(better / 2).toFixed(0)}%`}${all3}`);
}
