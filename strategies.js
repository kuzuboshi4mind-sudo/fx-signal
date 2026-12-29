// 最新型口座の手法ライブラリ：トレーダー業界で広く知られた手法を、検証できるルールに書き直したもの
// 各手法は signal(c, d, x, i) で i 本目の確定時に 'long' / 'short' / null を返す。
// exit は {type:'atr', tp, sl, maxBars}（ATRの倍数で利確・損切り）か {type:'time', bars, sl}（決まった本数で手じまい）。
// 新しい手法はここに追加し、research/validate.js の審査（3周＋シャッフル比較）に合格したものだけを
// research/approved.json に登録すると、ボットの「最新型口座」が使う。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.FXStrategies = factory(root.FXEngine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';
  const JST = 9 * 3600e3;
  const jst = (t) => new Date(t + JST);

  // ---------- 追加の指標（手法が使うもの） ----------
  function extras(c, d) {
    const n = c.length, close = d.close;
    const hh = (len) => { const o = new Array(n).fill(NaN); for (let i = len; i < n; i++) { let m = -Infinity; for (let j = i - len; j < i; j++) m = Math.max(m, c[j].h); o[i] = m; } return o; };
    const ll = (len) => { const o = new Array(n).fill(NaN); for (let i = len; i < n; i++) { let m = Infinity; for (let j = i - len; j < i; j++) m = Math.min(m, c[j].l); o[i] = m; } return o; };
    const stoch = new Array(n).fill(NaN);
    for (let i = 13; i < n; i++) {
      let h = -Infinity, l = Infinity;
      for (let j = i - 13; j <= i; j++) { h = Math.max(h, c[j].h); l = Math.min(l, c[j].l); }
      stoch[i] = h === l ? 50 : 100 * (c[i].c - l) / (h - l);
    }
    const bbW = d.bbUp.map((u, i) => u - d.bbLo[i]);
    const bbWMin120 = new Array(n).fill(NaN);
    for (let i = 140; i < n; i++) { let m = Infinity; for (let j = i - 120; j < i; j++) m = Math.min(m, bbW[j]); bbWMin120[i] = m; }
    // 24本（約1日）の値動きの荒さと、その長期平均（約120日）
    const lr = close.map((v, i) => (i ? Math.log(v / close[i - 1]) : 0));
    const rv24 = new Array(n).fill(NaN);
    let acc = 0;
    for (let i = 0; i < n; i++) { acc += lr[i] * lr[i]; if (i >= 24) acc -= lr[i - 24] * lr[i - 24]; if (i >= 24) rv24[i] = Math.sqrt(acc / 24); }
    const rvMean = E.sma(rv24.map(v => (isNaN(v) ? 0 : v)), 2880);
    // FXの1日（日本時間7時始まり）ごとの始値・前日の値幅
    const dayKey = c.map(b => Math.floor((b.t + 2 * 3600e3) / 86400e3));
    const dayOpen = new Array(n).fill(NaN), prevRange = new Array(n).fill(NaN);
    let curKey = null, curOpen = NaN, curH = -Infinity, curL = Infinity, lastRange = NaN;
    for (let i = 0; i < n; i++) {
      if (dayKey[i] !== curKey) { if (curKey !== null) lastRange = curH - curL; curKey = dayKey[i]; curOpen = c[i].o; curH = -Infinity; curL = Infinity; }
      curH = Math.max(curH, c[i].h); curL = Math.min(curL, c[i].l);
      dayOpen[i] = curOpen; prevRange[i] = lastRange;
    }
    // 一目均衡表（4時間足相当：標準の 9/26/52 を1時間足で4倍にする）
    const mid = (len) => { const H = hh(len), L = ll(len); return H.map((v, i) => (v + L[i]) / 2); };
    const tenkan = mid(36), kijun = mid(104), spanB0 = mid(208), K = 104;
    const cloudTop = new Array(n).fill(NaN), cloudBot = new Array(n).fill(NaN);
    for (let i = K; i < n; i++) {
      const a = (tenkan[i - K] + kijun[i - K]) / 2, b = spanB0[i - K];
      cloudTop[i] = Math.max(a, b); cloudBot[i] = Math.min(a, b);
    }
    // カウフマンの効率レシオ（24本）：0に近いほどもみ合い、1に近いほど一方向の流れ
    const er24 = new Array(n).fill(NaN);
    for (let i = 24; i < n; i++) {
      let path = 0; for (let j = i - 23; j <= i; j++) path += Math.abs(close[j] - close[j - 1]);
      er24[i] = path ? Math.abs(close[i] - close[i - 24]) / path : 0;
    }
    // 前日の高値・安値と、前日が「直近7日で最も値幅の狭い日（NR7）」か
    const prevHigh = new Array(n).fill(NaN), prevLow = new Array(n).fill(NaN), prevClose = new Array(n).fill(NaN), prevNR7 = new Array(n).fill(false);
    { const days = []; let cur = null;
      for (let i = 0; i < n; i++) {
        if (!cur || cur.key !== dayKey[i]) { if (cur) { cur.c = c[i - 1].c; days.push(cur); } cur = { key: dayKey[i], h: -Infinity, l: Infinity }; }
        const last = days[days.length - 1];
        if (last) {
          prevHigh[i] = last.h; prevLow[i] = last.l; prevClose[i] = last.c;
          if (days.length >= 7) { const r = last.h - last.l; prevNR7[i] = days.slice(-7, -1).every(dd => dd.h - dd.l > r); }
        }
        cur.h = Math.max(cur.h, c[i].h); cur.l = Math.min(cur.l, c[i].l);
      } }
    // 4時間足相当のストキャスティクス（56本）と、日足13本相当のEMA（312本）
    const stoch56 = new Array(n).fill(NaN);
    for (let i = 55; i < n; i++) {
      let h = -Infinity, l = Infinity;
      for (let j = i - 55; j <= i; j++) { h = Math.max(h, c[j].h); l = Math.min(l, c[j].l); }
      stoch56[i] = h === l ? 50 : 100 * (c[i].c - l) / (h - l);
    }
    const ema312 = E.ema(close, 312);
    // 終値の直近7本（今の足を含む）の最安・最高（コナーズの Double 7 用）
    const cmin7 = new Array(n).fill(NaN), cmax7 = new Array(n).fill(NaN);
    for (let i = 6; i < n; i++) { let a = Infinity, b = -Infinity; for (let j = i - 6; j <= i; j++) { a = Math.min(a, close[j]); b = Math.max(b, close[j]); } cmin7[i] = a; cmax7[i] = b; }
    // 平均足（ヘイキンアシ）：haC＝(始+高+安+終)/4、haO＝前の (haO+haC)/2。陽線なら +1、陰線なら −1
    const haDir = new Array(n).fill(0);
    { let hO = c[0].o, hC = (c[0].o + c[0].h + c[0].l + c[0].c) / 4;
      for (let i = 1; i < n; i++) { hO = (hO + hC) / 2; hC = (c[i].o + c[i].h + c[i].l + c[i].c) / 4; haDir[i] = hC > hO ? 1 : hC < hO ? -1 : 0; } }
    // 2026-11-24：スーパートレンド（ATR14×3、高安の中心から）の向き +1/−1
    const stDir = new Array(n).fill(0);
    { let up = NaN, dn = NaN, dir = 1;
      for (let i = 1; i < n; i++) {
        const a = d.atr[i]; if (isNaN(a)) continue;
        const m = (c[i].h + c[i].l) / 2, bu = m - 3 * a, bd = m + 3 * a;
        up = isNaN(up) || c[i - 1].c < up ? bu : Math.max(bu, up);
        dn = isNaN(dn) || c[i - 1].c > dn ? bd : Math.min(bd, dn);
        if (dir === 1 && c[i].c < up) dir = -1; else if (dir === -1 && c[i].c > dn) dir = 1;
        stDir[i] = dir;
      } }
    // 2026-11-24：前の週（FXの週＝日本時間 月曜7時ごろ始まり）の高値・安値
    const prevWkHigh = new Array(n).fill(NaN), prevWkLow = new Array(n).fill(NaN);
    { let key = null, h = -Infinity, l = Infinity, ph = NaN, pl = NaN;
      for (let i = 0; i < n; i++) {
        const k = Math.floor((c[i].t + 2 * 3600e3 + 3 * 86400e3) / (7 * 86400e3));
        if (k !== key) { if (key !== null) { ph = h; pl = l; } key = k; h = -Infinity; l = Infinity; }
        prevWkHigh[i] = ph; prevWkLow[i] = pl; h = Math.max(h, c[i].h); l = Math.min(l, c[i].l);
      } }
    // 2026-12-15：カウフマンの適応型移動平均（KAMA 10・速2・遅30）
    const kama = new Array(n).fill(NaN);
    { const fast = 2 / 3, slow = 2 / 31;
      for (let i = 10; i < n; i++) {
        let path = 0; for (let j = i - 9; j <= i; j++) path += Math.abs(close[j] - close[j - 1]);
        const er = path ? Math.abs(close[i] - close[i - 10]) / path : 0, sc = Math.pow(er * (fast - slow) + slow, 2);
        kama[i] = isNaN(kama[i - 1]) ? close[i] : kama[i - 1] + sc * (close[i] - kama[i - 1]);
      } }
    // 週の最後の足か（次の足まで1.5日以上あく＝週末をはさむ）と、その週の始値
    const wkLast = c.map((b, i) => i + 1 < n && c[i + 1].t - b.t > 1.5 * 86400e3);
    const wkOpen = new Array(n).fill(NaN);
    { let o = NaN; for (let i = 0; i < n; i++) { if (i === 0 || c[i].t - c[i - 1].t > 1.5 * 86400e3) o = c[i].o; wkOpen[i] = o; } }
    // 2026-12-22 追加：パラボリックSAR（0.02・0.2）の向き、アルーン（25本）、ハル移動平均（20本）、デュアル・スラスト（4本）の幅
    const psarDir = new Array(n).fill(0);
    { let dir = 1, af = 0.02, ep = n ? c[0].h : 0, sar = n ? c[0].l : 0;
      for (let i = 1; i < n; i++) {
        sar = sar + af * (ep - sar);
        if (dir > 0) { sar = Math.min(sar, c[i - 1].l, i > 1 ? c[i - 2].l : c[i - 1].l);
          if (c[i].l < sar) { dir = -1; sar = ep; ep = c[i].l; af = 0.02; } else if (c[i].h > ep) { ep = c[i].h; af = Math.min(0.2, af + 0.02); } }
        else { sar = Math.max(sar, c[i - 1].h, i > 1 ? c[i - 2].h : c[i - 1].h);
          if (c[i].h > sar) { dir = 1; sar = ep; ep = c[i].h; af = 0.02; } else if (c[i].l < ep) { ep = c[i].l; af = Math.min(0.2, af + 0.02); } }
        psarDir[i] = i < 10 ? 0 : dir;
      } }
    const aroonUp = new Array(n).fill(NaN), aroonDn = new Array(n).fill(NaN);
    for (let i = 25; i < n; i++) { let hi = i, lo = i; for (let j = i - 25; j <= i; j++) { if (c[j].h >= c[hi].h) hi = j; if (c[j].l <= c[lo].l) lo = j; }
      aroonUp[i] = 100 * (25 - (i - hi)) / 25; aroonDn[i] = 100 * (25 - (i - lo)) / 25; }
    const wma = (arr, k) => arr.map((v, i) => { if (i < k - 1) return NaN; let a = 0, w = 0; for (let j = 0; j < k; j++) { const x = arr[i - j]; if (isNaN(x)) return NaN; a += x * (k - j); w += k - j; } return a / w; });
    const w10 = wma(close, 10), w20 = wma(close, 20), hmaRaw = w10.map((v, i) => 2 * v - w20[i]);
    const hma = wma(hmaRaw, 4);
    // 渦（ボルテックス、14本）・CCI（20本）・TRIX（15本＋シグナル9本）
    const viP = new Array(n).fill(NaN), viM = new Array(n).fill(NaN);
    for (let i = 15; i < n; i++) { let vp = 0, vm = 0, tr = 0;
      for (let j = i - 13; j <= i; j++) { vp += Math.abs(c[j].h - c[j - 1].l); vm += Math.abs(c[j].l - c[j - 1].h); tr += Math.max(c[j].h - c[j].l, Math.abs(c[j].h - c[j - 1].c), Math.abs(c[j].l - c[j - 1].c)); }
      viP[i] = tr ? vp / tr : NaN; viM[i] = tr ? vm / tr : NaN; }
    const tp = c.map((b) => (b.h + b.l + b.c) / 3), tpS = E.sma(tp, 20);
    const cci20 = new Array(n).fill(NaN);
    for (let i = 20; i < n; i++) { let md = 0; for (let j = i - 19; j <= i; j++) md += Math.abs(tp[j] - tpS[i]); md /= 20; cci20[i] = md ? (tp[i] - tpS[i]) / (0.015 * md) : 0; }
    const emaN = (arr, k) => { const a = 2 / (k + 1); let p = NaN; return arr.map((v) => { if (isNaN(v)) return NaN; p = isNaN(p) ? v : v * a + p * (1 - a); return p; }); };
    const e3 = emaN(emaN(emaN(close, 15), 15), 15);
    const trix = e3.map((v, i) => (i && e3[i - 1] ? 1e4 * (v / e3[i - 1] - 1) : NaN));
    const trixSig = emaN(trix, 9);
    const dtRange = c.map((b, i) => { if (i < 4) return NaN; let HH = -Infinity, LL = Infinity, HC = -Infinity, LC = Infinity;
      for (let j = i - 4; j < i; j++) { HH = Math.max(HH, c[j].h); LL = Math.min(LL, c[j].l); HC = Math.max(HC, c[j].c); LC = Math.min(LC, c[j].c); }
      return Math.max(HH - LC, HC - LL); });
    return { viP, viM, cci20, trix, trixSig, psarDir, aroonUp, aroonDn, hma, dtRange, kama, wkLast, wkOpen, stDir, prevWkHigh, prevWkLow, cmin7, cmax7, haDir, stoch56, ema312, er24, prevClose, prevHigh, prevLow, prevNR7, hh20: hh(20), ll20: ll(20), hh10: hh(10), ll10: ll(10), sma50: E.sma(close, 50), sma210: E.sma(close, 210), hh24: hh(24), ll24: ll(24), hh80: hh(80), ll80: ll(80), tenkan, kijun, cloudTop, cloudBot, hh55: hh(55), ll55: ll(55), sma200: E.sma(close, 200), sma480: E.sma(close, 480), rsi2: E.rsi(close, 2), stoch, bbW, bbWMin120, rv24, rvMean, dayKey, dayOpen, prevRange };
  }

  // 五十日（ごとおび）：5・10・15・20・25日と月末。土日なら直前の金曜
  function isGotobi(t) {
    const d = jst(t), y = d.getUTCFullYear(), m = d.getUTCMonth();
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const targets = [5, 10, 15, 20, 25, last].map(day => {
      let dt = new Date(Date.UTC(y, m, day));
      while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) dt = new Date(dt.getTime() - 86400e3);
      return dt.getUTCDate();
    });
    return targets.includes(d.getUTCDate()) && d.getUTCDay() >= 1 && d.getUTCDay() <= 5;
  }

  // ロンドン時間（夏時間：3月最終日曜〜10月最終日曜）
  function londonHour(t) {
    const d = new Date(t), y = d.getUTCFullYear();
    const lastSun = (m) => { const x = new Date(Date.UTC(y, m + 1, 0)); return x.getUTCDate() - x.getUTCDay(); };
    const start = Date.UTC(y, 2, lastSun(2), 1), end = Date.UTC(y, 9, lastSun(9), 1);
    return (d.getUTCHours() + (t >= start && t < end ? 1 : 0)) % 24;
  }

  const STRATEGIES = [
    { id: 'turtle55', name: 'タートル式 55本ブレイク', source: 'タートルズ（R.デニス）の順張りルール',
      exit: { type: 'atr', tp: 3, sl: 2, maxBars: 48 },
      signal: (c, d, x, i) => (c[i].c > x.hh55[i] && c[i - 1].c <= x.hh55[i - 1] ? 'long' : c[i].c < x.ll55[i] && c[i - 1].c >= x.ll55[i - 1] ? 'short' : null) },
    { id: 'london_bo', name: 'ロンドン・ブレイクアウト', source: '東京時間の値幅をロンドン勢が抜けた方向に乗る定番手法',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 8 },
      signal: (c, d, x, i) => {
        const h = jst(c[i].t).getUTCHours();
        if (h < 16 || h > 19) return null;
        const day = jst(c[i].t).toISOString().slice(0, 10);
        let hi = -Infinity, lo = Infinity, seen = 0, brokeBefore = false;
        for (let k = i - 1; k >= 0 && k > i - 16; k--) {
          const dk = jst(c[k].t), hk = dk.getUTCHours();
          if (dk.toISOString().slice(0, 10) !== day) break;
          if (hk >= 9 && hk <= 15) { hi = Math.max(hi, c[k].h); lo = Math.min(lo, c[k].l); seen++; }
        }
        if (seen < 5) return null;
        for (let k = i - 1; k > i - 5; k--) { const hk = jst(c[k].t).getUTCHours(); if (hk >= 16 && (c[k].c > hi || c[k].c < lo)) brokeBefore = true; }
        if (brokeBefore) return null; // その日の最初のブレイクだけ
        return c[i].c > hi ? 'long' : c[i].c < lo ? 'short' : null;
      } },
    { id: 'rsi2', name: 'RSI(2)逆張り（コナーズ式）', source: 'L.コナーズの短期逆張り：長期の流れの方向に、行き過ぎた戻しで入る',
      exit: { type: 'time', bars: 6, sl: 2 },
      signal: (c, d, x, i) => (c[i].c > x.sma200[i] && x.rsi2[i] < 10 ? 'long' : c[i].c < x.sma200[i] && x.rsi2[i] > 90 ? 'short' : null) },
    { id: 'bb_squeeze', name: 'ボリンジャー・スクイーズ', source: 'J.ボリンジャー：値幅が極端に縮んだ後の放れに乗る',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 24 },
      signal: (c, d, x, i) => {
        let sq = false; for (let j = i - 5; j < i; j++) if (x.bbW[j] <= x.bbWMin120[j] * 1.05) sq = true;
        if (!sq) return null;
        return c[i].c > d.bbUp[i] && c[i - 1].c <= d.bbUp[i - 1] ? 'long' : c[i].c < d.bbLo[i] && c[i - 1].c >= d.bbLo[i - 1] ? 'short' : null;
      } },
    { id: 'trend_stoch', name: '順張り押し目（ストキャス）', source: '200EMAの流れの方向に、ストキャスティクスの売られすぎからの回復で入る',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 24 },
      signal: (c, d, x, i) => {
        if (d.ema50[i] > d.ema200[i] && c[i].c > d.ema200[i] && x.stoch[i - 1] < 20 && x.stoch[i] >= 20) return 'long';
        if (d.ema50[i] < d.ema200[i] && c[i].c < d.ema200[i] && x.stoch[i - 1] > 80 && x.stoch[i] <= 80) return 'short';
        return null;
      } },
    { id: 'gotobi', jpyOnly: true, name: '五十日の仲値前の円売り', source: '日本の実需（輸入企業のドル買い）で、五十日の9:55の仲値に向けて円安になりやすいアノマリー',
      exit: { type: 'time', bars: 2, sl: 1.5 },
      signal: (c, d, x, i) => (jst(c[i].t).getUTCHours() === 7 && isGotobi(c[i].t + 3600e3) ? 'long' : null) },
    { id: 'inside_bar', name: 'インサイドバー・ブレイク', source: 'プライスアクション：はらみ足の後の放れに、長期の流れの方向だけ乗る',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 24 },
      signal: (c, d, x, i) => {
        const m = c[i - 2], ib = c[i - 1];
        if (!(ib.h < m.h && ib.l > m.l)) return null;
        if (c[i].c > m.h && c[i].c > d.ema200[i]) return 'long';
        if (c[i].c < m.l && c[i].c < d.ema200[i]) return 'short';
        return null;
      } },
    { id: 'ma_adx', name: '50/200EMAクロス＋ADX', source: '移動平均の大きなクロスを、トレンドの強さ（ADX）で確認してから乗る',
      exit: { type: 'atr', tp: 3, sl: 1.5, maxBars: 72 },
      signal: (c, d, x, i) => (d.adx[i] <= 20 ? null
        : d.ema50[i - 1] <= d.ema200[i - 1] && d.ema50[i] > d.ema200[i] ? 'long'
        : d.ema50[i - 1] >= d.ema200[i - 1] && d.ema50[i] < d.ema200[i] ? 'short' : null) },
    { id: 'tokyo_fade', name: '東京時間の行き過ぎ逆張り', source: '値動きの小さい東京時間は、行き過ぎが戻りやすいという定説',
      exit: { type: 'atr', tp: 1, sl: 1, maxBars: 6 },
      signal: (c, d, x, i) => {
        const h = jst(c[i].t).getUTCHours();
        if (h < 9 || h > 14 || d.adx[i] >= 20) return null;
        return d.rsi[i] > 70 ? 'short' : d.rsi[i] < 30 ? 'long' : null;
      } },
    { id: 'ny_momentum', name: 'NY時間の勢い追随', source: 'ロンドン時間に大きく動いた方向へ、NY勢が追随しやすいという定説',
      exit: { type: 'atr', tp: 1.5, sl: 1, maxBars: 6 },
      signal: (c, d, x, i) => {
        if (jst(c[i].t).getUTCHours() !== 21) return null;
        const j = i - 5; if (j < 0) return null;
        const mv = c[i].c - c[j].o;
        return mv > d.atr[i] * 1.5 ? 'long' : mv < -d.atr[i] * 1.5 ? 'short' : null;
      } },
    { id: 'monday_gap', name: '週明けの窓埋め', source: '週明けに開いた窓（前週末の終値との差）は埋まりやすいという定説',
      exit: { type: 'time', bars: 12, sl: 1.5 },
      signal: (c, d, x, i) => {
        if (c[i].t - c[i - 1].t < 40 * 3600e3) return null; // 週末をまたいだ最初の足
        const gap = c[i].o - c[i - 1].c;
        return gap > d.atr[i] * 0.5 ? 'short' : gap < -d.atr[i] * 0.5 ? 'long' : null;
      } },
    { id: 'macd_zero', name: 'MACDゼロライン越え＋200EMA', source: 'MACDが0を越えた勢いの転換に、長期の流れの方向だけ乗る',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 24 },
      signal: (c, d, x, i) => (d.macd[i - 1] <= 0 && d.macd[i] > 0 && c[i].c > d.ema200[i] ? 'long'
        : d.macd[i - 1] >= 0 && d.macd[i] < 0 && c[i].c < d.ema200[i] ? 'short' : null) },
    // ---------- 第2弾（2026-10-16）研究・実務の知見から ----------
    { id: 'tsmom20', name: '時系列モメンタム（20日）', source: 'Moskowitz・Ooi・Pedersen「Time Series Momentum」(2012)：過去の自分の値動きの方向が続きやすい。20日と60日の方向が一致したら、その方向に1日持つ',
      exit: { type: 'time', bars: 24, sl: 3 },
      signal: (c, d, x, i) => {
        if (jst(c[i].t).getUTCHours() !== 6 || i < 1440) return null; // 日本時間7時（NYクローズ）に1日1回判断
        const r20 = c[i].c - c[i - 480].c, r60 = c[i].c - c[i - 1440].c;
        return r20 > 0 && r60 > 0 ? 'long' : r20 < 0 && r60 < 0 ? 'short' : null;
      } },
    { id: 'carry_lowvol', jpyOnly: true, name: '低ボラ時のキャリー（円売り）', source: 'Brunnermeier・Nagel・Pedersen「Carry Trades and Currency Crashes」ほか：円を売るキャリー取引は、値動きが落ち着いている時に勝ちやすく、荒れると急落しやすい',
      exit: { type: 'time', bars: 24, sl: 3 },
      signal: (c, d, x, i) => {
        if (jst(c[i].t).getUTCHours() !== 6 || isNaN(x.sma480[i]) || !x.rvMean[i]) return null;
        return x.rv24[i] < x.rvMean[i] * 0.8 && c[i].c > x.sma480[i] ? 'long' : null;
      } },
    { id: 'fix_reversal', name: 'ロンドン16時フィキシング後の反転', source: 'Marsh・Panagiotou・Payne、英FCA（2018）など：16時の基準レート決定の前に動いた分が、決定後に戻りやすい（2015年の方式変更後は弱まったとの報告もある）',
      exit: { type: 'time', bars: 3, sl: 1.5 },
      signal: (c, d, x, i) => {
        if (londonHour(c[i].t) !== 15 || i < 2) return null; // ロンドン15時台の足（16時に確定）
        const mv = c[i].c - c[i - 1].o;
        return mv > d.atr[i] * 0.7 ? 'short' : mv < -d.atr[i] * 0.7 ? 'long' : null;
      } },
    { id: 'vol_breakout', name: 'ボラティリティ・ブレイクアウト', source: 'L.ウィリアムズ：その日の始値から前日の値幅の一定割合（ここでは60%）を抜けた方向に、その日のうちだけ乗る',
      exit: { type: 'time', bars: 8, sl: 1.5 },
      signal: (c, d, x, i) => {
        if (isNaN(x.prevRange[i]) || x.dayKey[i - 1] !== x.dayKey[i]) return null;
        const up = x.dayOpen[i] + x.prevRange[i] * 0.6, dn = x.dayOpen[i] - x.prevRange[i] * 0.6;
        for (let k = i - 1; k >= 0 && x.dayKey[k] === x.dayKey[i]; k--) if (c[k].c > up || c[k].c < dn) return null; // その日の最初の抜けだけ
        return c[i].c > up ? 'long' : c[i].c < dn ? 'short' : null;
      } },
    { id: 'overreaction', name: '急変動の行き過ぎ戻り', source: '行動ファイナンスの「過剰反応」：1時間で値幅の3倍以上動いた足は、その後いくらか戻りやすい',
      exit: { type: 'time', bars: 6, sl: 1.5 },
      signal: (c, d, x, i) => {
        const a = d.atr[i - 1], b = c[i];
        if (isNaN(a) || b.h - b.l < a * 3) return null;
        return b.c > b.o ? 'short' : 'long';
      } },
    // ---- 2026-10-20 追加（第3弾）----
    { id: 'tokyo_yen_weak', jpyOnly: true, name: '東京時間の円安（自国通貨安）', source: 'Breedon・Ranaldo「Intraday Patterns in FX Returns and Order Flow」(2013)：通貨は自国の市場時間に売られやすい。円は東京時間に安くなりやすいとして、日本時間9時に円売り、16時に手じまい',
      exit: { type: 'time', bars: 7, sl: 2 },
      signal: (c, d, x, i) => (new Date(c[i].t).getUTCHours() === 23 && new Date(c[i].t).getUTCDay() !== 5 ? 'long' : null) },
    { id: 'ichimoku_4h', name: '一目均衡表の雲抜け（4時間足相当）', source: '細田悟一の一目均衡表。雲を抜け、転換線が基準線の上（下）なら順張り。学術検証（Deng ほか 2021）では為替で安定した成果は確認されていない',
      exit: { type: 'atr', tp: 4, sl: 2, maxBars: 120 },
      signal: (c, d, x, i) => {
        if (isNaN(x.cloudTop[i - 1]) || isNaN(x.kijun[i])) return null;
        const p = c[i - 1].c, q = c[i].c;
        if (p <= x.cloudTop[i - 1] && q > x.cloudTop[i] && x.tenkan[i] > x.kijun[i]) return 'long';
        if (p >= x.cloudBot[i - 1] && q < x.cloudBot[i] && x.tenkan[i] < x.kijun[i]) return 'short';
        return null;
      } },
    { id: 'round_number', jpyOnly: true, name: 'キリ番（50銭）抜けの加速', source: 'C.Osler「Currency Orders and Exchange-Rate Dynamics」(NY連銀 2003)：損切り注文はキリの良い価格のすぐ外側に集まるため、抜けると値動きが加速しやすい',
      exit: { type: 'time', bars: 4, sl: 1 },
      signal: (c, d, x, i) => {
        const step = 0.5, p = c[i - 1].c, q = c[i].c;
        const lv = Math.floor(q / step) * step;
        if (p < lv && q >= lv + 0.02) return 'long';
        const lv2 = Math.ceil(q / step) * step;
        if (p > lv2 && q <= lv2 - 0.02) return 'short';
        return null;
      } },
    { id: 'swing_donchian', name: 'スイング：4時間足20本ブレイク', source: 'R.ドンチャンの価格チャネル（タートルズのシステム1）を4時間足相当（80時間）に当て、20日線の向きに数日持つスイング型',
      exit: { type: 'atr', tp: 4, sl: 2, maxBars: 120 },
      signal: (c, d, x, i) => {
        if (isNaN(x.hh80[i]) || isNaN(x.sma480[i])) return null;
        if (c[i].c > x.hh80[i] && c[i - 1].c <= x.hh80[i - 1] && c[i].c > x.sma480[i]) return 'long';
        if (c[i].c < x.ll80[i] && c[i - 1].c >= x.ll80[i - 1] && c[i].c < x.sma480[i]) return 'short';
        return null;
      } },
    // ---- 2026-10-23 追加（第4弾：流れの強さで使い分ける）----
    { id: 'er_breakout', name: '効率レシオが高い時だけブレイク', source: 'P.カウフマン『Trading Systems and Methods』の効率レシオ（値動きの「まっすぐさ」）：流れが素直な時だけ順張りの抜けに乗る',
      exit: { type: 'atr', tp: 3, sl: 1.5, maxBars: 24 },
      signal: (c, d, x, i) => {
        if (!(x.er24[i] > 0.4) || isNaN(x.hh24[i])) return null;
        if (c[i].c > x.hh24[i] && c[i - 1].c <= x.hh24[i - 1]) return 'long';
        if (c[i].c < x.ll24[i] && c[i - 1].c >= x.ll24[i - 1]) return 'short';
        return null;
      } },
    { id: 'er_revert', name: '効率レシオが低い時だけ逆張り', source: 'カウフマンの効率レシオ：もみ合い（低い時）は行き過ぎが戻りやすいとして、ボリンジャーバンドの外から内へ戻った所で逆張り',
      exit: { type: 'atr', tp: 1.5, sl: 1.5, maxBars: 12 },
      signal: (c, d, x, i) => {
        if (!(x.er24[i] < 0.2) || isNaN(d.bbUp[i - 1])) return null;
        if (c[i - 1].c > d.bbUp[i - 1] && c[i].c < d.bbUp[i]) return 'short';
        if (c[i - 1].c < d.bbLo[i - 1] && c[i].c > d.bbLo[i]) return 'long';
        return null;
      } },
    { id: 'holy_grail', name: 'ホーリーグレイル（ADX30超の押し目）', source: 'L.ラシュキ／L.コナーズ『Street Smarts』(1995)：ADXが30を超える強い流れで、20EMAまでの最初の押し・戻りに流れの方向で入る',
      exit: { type: 'atr', tp: 2, sl: 1.5, maxBars: 24 },
      signal: (c, d, x, i) => {
        if (!(d.adx[i] > 30) || isNaN(d.ema50[i])) return null;
        if (c[i].c > d.ema50[i] && c[i].l <= d.ema20[i] && c[i - 1].l > d.ema20[i - 1] && c[i].c > d.ema20[i]) return 'long';
        if (c[i].c < d.ema50[i] && c[i].h >= d.ema20[i] && c[i - 1].h < d.ema20[i - 1] && c[i].c < d.ema20[i]) return 'short';
        return null;
      } },
    { id: 'nr7_breakout', name: 'NR7（値幅の縮んだ翌日）の抜け', source: 'T.クラベル『Day Trading with Short Term Price Patterns and Opening Range Breakout』(1990)：直近7日で最も値幅の狭い日の翌日は、前日の高値・安値を抜けた方向に動きやすい',
      exit: { type: 'time', bars: 12, sl: 1.5 },
      signal: (c, d, x, i) => {
        if (!x.prevNR7[i] || x.dayKey[i - 1] !== x.dayKey[i]) return null;
        for (let k = i - 1; k >= 0 && x.dayKey[k] === x.dayKey[i]; k--) if (c[k].c > x.prevHigh[i] || c[k].c < x.prevLow[i]) return null; // その日の最初の抜けだけ
        return c[i].c > x.prevHigh[i] ? 'long' : c[i].c < x.prevLow[i] ? 'short' : null;
      } },
    // ---- 2026-10-27 追加（第5弾：長い流れ＋短い足での入り方）----
    { id: 'elder_triple', name: 'エルダーのトリプルスクリーン', source: 'A.エルダー『Trading for a Living』(1993)：長い足の流れ（日足13EMAの向き）の方向だけ、中くらいの足の押し・戻り（4時間足ストキャス）の後、前の足の高値・安値を抜けたら入る',
      exit: { type: 'atr', tp: 3, sl: 1.5, maxBars: 48 },
      signal: (c, d, x, i) => {
        if (isNaN(x.ema312[i - 24]) || isNaN(x.stoch56[i - 1])) return null;
        const up = x.ema312[i] > x.ema312[i - 24], dn = x.ema312[i] < x.ema312[i - 24];
        if (up && x.stoch56[i - 1] < 30 && c[i].c > c[i - 1].h) return 'long';
        if (dn && x.stoch56[i - 1] > 70 && c[i].c < c[i - 1].l) return 'short';
        return null;
      } },
    { id: 'volman_tsmom', name: '値動きの落ち着いた時だけのモメンタム', source: 'Moreira・Muir「Volatility-Managed Portfolios」(2017)：直近の値動きが荒い時は持ち高を減らすと成績が安定する。時系列モメンタム（20日・60日の向きが一致）を、値動きが平均より小さい時だけ行う',
      exit: { type: 'time', bars: 24, sl: 3 },
      signal: (c, d, x, i) => {
        if (jst(c[i].t).getUTCHours() !== 6 || i < 1440 || !(x.rv24[i] < x.rvMean[i])) return null;
        const r20 = c[i].c - c[i - 480].c, r60 = c[i].c - c[i - 1440].c;
        return r20 > 0 && r60 > 0 ? 'long' : r20 < 0 && r60 < 0 ? 'short' : null;
      } },
    { id: 'week_pullback', name: '5日の流れ＋1時間足の押し目', source: '週次レビュー（2026-10-24）の仮説「24時間より長い流れの向き」を検証するため：直近5日（120本）の向きに、1時間足RSIが35（65）から戻った所で入る。長い足の方向に短い足の押し目で入る定番の考え方',
      exit: { type: 'atr', tp: 2, sl: 1.5, maxBars: 24 },
      signal: (c, d, x, i) => {
        if (i < 121 || isNaN(d.rsi[i - 1])) return null;
        const w = Math.sign(c[i].c - c[i - 120].c);
        if (w > 0 && d.rsi[i - 1] < 35 && d.rsi[i] >= 35) return 'long';
        if (w < 0 && d.rsi[i - 1] > 65 && d.rsi[i] <= 65) return 'short';
        return null;
      } },
    { id: 'keltner_bo', name: 'ケルトナーチャネル抜け', source: 'C.ケルトナー（1960）を L.ラシュキが EMA＋ATR 幅に改良したチャネル：20EMA±2ATR を終値で抜けた方向に乗る（勢いの強い流れで有効とされる）',
      exit: { type: 'atr', tp: 3, sl: 1.5, maxBars: 48 },
      signal: (c, d, x, i) => {
        if (isNaN(d.atr[i - 1]) || isNaN(d.ema20[i - 1])) return null;
        const up = (k) => d.ema20[k] + 2 * d.atr[k], dn = (k) => d.ema20[k] - 2 * d.atr[k];
        if (c[i - 1].c <= up(i - 1) && c[i].c > up(i)) return 'long';
        if (c[i - 1].c >= dn(i - 1) && c[i].c < dn(i)) return 'short';
        return null;
      } },
    // ---- 2026-10-30 追加（第6弾：東京仲値・カマリラ）----
    { id: 'nakane_daily', jpyOnly: true, name: '毎日の仲値前の円売り', source: 'Ito・Yamada「Puzzles in the Tokyo Fixing in the Forex Market」(2017)：9:55の仲値（銀行の基準レート）の前は輸入企業などのドル買い・円売りが多く、値動きが予測しやすい。五十日に限らず毎営業日、日本時間8時に円売り、10時に手じまい',
      exit: { type: 'time', bars: 2, sl: 1.5 },
      signal: (c, d, x, i) => { const t = jst(c[i].t); return t.getUTCHours() === 7 && t.getUTCDay() >= 1 && t.getUTCDay() <= 5 ? 'long' : null; } },
    { id: 'nakane_fade', jpyOnly: true, name: '仲値後の反落（円の買い戻し）', source: 'Ito・Yamada (2017) ほか：仲値に向けた一方的な注文が終わると、値動きが戻りやすい。日本時間10時に円買い、15時に手じまい',
      exit: { type: 'time', bars: 5, sl: 1.5 },
      signal: (c, d, x, i) => { const t = jst(c[i].t); return t.getUTCHours() === 9 && t.getUTCDay() >= 1 && t.getUTCDay() <= 5 ? 'short' : null; } },
    { id: 'camarilla_rev', name: 'カマリラ・ピボットの反転（H3/L3）', source: 'N.スコット考案とされるカマリラ式（前日の高値・安値・終値から計算）：その日の値が H3（終値＋前日値幅×1.1/4）まで上がって押し戻されたら売り、L3 で買い。個人トレーダーに人気の日中の逆張り',
      exit: { type: 'atr', tp: 1.5, sl: 1.5, maxBars: 12 },
      signal: (c, d, x, i) => {
        if (isNaN(x.prevClose[i])) return null;
        const r = x.prevHigh[i] - x.prevLow[i], h3 = x.prevClose[i] + r * 1.1 / 4, l3 = x.prevClose[i] - r * 1.1 / 4;
        if (c[i].h >= h3 && c[i].c < h3 && c[i - 1].h < h3) return 'short';
        if (c[i].l <= l3 && c[i].c > l3 && c[i - 1].l > l3) return 'long';
        return null;
      } },
    { id: 'camarilla_bo', name: 'カマリラ・ピボットの抜け（H4/L4）', source: 'カマリラ式：H4（終値＋前日値幅×1.1/2）を終値で上に抜けたら勢いがあるとして順張り、L4 は売り',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 12 },
      signal: (c, d, x, i) => {
        if (isNaN(x.prevClose[i])) return null;
        const r = x.prevHigh[i] - x.prevLow[i], h4 = x.prevClose[i] + r * 1.1 / 2, l4 = x.prevClose[i] - r * 1.1 / 2;
        if (c[i].c > h4 && c[i - 1].c <= h4 && x.dayKey[i - 1] === x.dayKey[i]) return 'long';
        if (c[i].c < l4 && c[i - 1].c >= l4 && x.dayKey[i - 1] === x.dayKey[i]) return 'short';
        return null;
      } },
    // ---- 2026-11-03 追加（第7弾：日足の順張りを「流れが続く限り持つ」出口で）----
    { id: 'turtle1_trail', name: 'タートル・システム1（20日抜け・10日で手じまい）', source: 'R.デニスのタートルズ（C.フェイス『Way of the Turtle』2007）：20本の高値（安値）を抜けたら順張り、10本の安値（高値）を割ったら手じまい、最初の損切りは ATR×2。直前の勝ちトレード後は見送る規則は省略',
      exit: { type: 'rule', sl: 2, maxBars: 250, when: (c, d, x, j, dir) => (dir === 'long' ? c[j].c < x.ll10[j] : c[j].c > x.hh10[j]) },
      signal: (c, d, x, i) => (isNaN(x.hh20[i]) ? null : c[i].c > x.hh20[i] && c[i - 1].c <= x.hh20[i - 1] ? 'long' : c[i].c < x.ll20[i] && c[i - 1].c >= x.ll20[i - 1] ? 'short' : null) },
    { id: 'turtle2_trail', name: 'タートル・システム2（55日抜け・20日で手じまい）', source: 'タートルズのシステム2：55本の高値（安値）抜けで順張り、20本の反対側を割ったら手じまい、最初の損切りは ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 500, when: (c, d, x, j, dir) => (dir === 'long' ? c[j].c < x.ll20[j] : c[j].c > x.hh20[j]) },
      signal: (c, d, x, i) => (isNaN(x.hh55[i]) ? null : c[i].c > x.hh55[i] && c[i - 1].c <= x.hh55[i - 1] ? 'long' : c[i].c < x.ll55[i] && c[i - 1].c >= x.ll55[i - 1] ? 'short' : null) },
    { id: 'faber_sma', name: 'フェイバーの10か月線（月末判定）', source: 'M.フェイバー「A Quantitative Approach to Tactical Asset Allocation」(2007)：月末の終値が10か月移動平均（約210日）より上なら買い、下なら売り。判定は月末だけ',
      exit: { type: 'rule', sl: 3, maxBars: 400, when: (c, d, x, j, dir) => isMonthEnd(c, j) && (dir === 'long' ? c[j].c < x.sma210[j] : c[j].c > x.sma210[j]) },
      signal: (c, d, x, i) => (!isMonthEnd(c, i) || isNaN(x.sma210[i]) ? null : c[i].c > x.sma210[i] ? 'long' : 'short') },
    { id: 'tsmom12', name: '12か月の時系列モメンタム（月替わり）', source: 'Moskowitz・Ooi・Pedersen「Time Series Momentum」(2012)：過去12か月（約252日）の値動きの向きに1か月持ち、月末ごとに見直す',
      exit: { type: 'rule', sl: 3, maxBars: 30, when: (c, d, x, j, dir) => isMonthEnd(c, j) },
      signal: (c, d, x, i) => (!isMonthEnd(c, i) || i < 253 ? null : c[i].c > c[i - 252].c ? 'long' : 'short') },
    { id: 'ma_cross_trail', name: '50日・200日線のクロス（反対のクロスまで持つ）', source: '古典的なゴールデンクロス／デッドクロス：50本の移動平均が200本を上抜けたら買い、下抜けで売りに転じるまで持つ',
      exit: { type: 'rule', sl: 3, maxBars: 1000, when: (c, d, x, j, dir) => (dir === 'long' ? x.sma50[j] < x.sma200[j] : x.sma50[j] > x.sma200[j]) },
      signal: (c, d, x, i) => (isNaN(x.sma200[i - 1]) ? null : x.sma50[i - 1] <= x.sma200[i - 1] && x.sma50[i] > x.sma200[i] ? 'long' : x.sma50[i - 1] >= x.sma200[i - 1] && x.sma50[i] < x.sma200[i] ? 'short' : null) },
    // 2026-11-10 追加（火曜リサーチ第8弾）
    { id: 'double7', name: 'ダブル7（コナーズ）', source: 'L.コナーズ『Short Term Trading Strategies That Work』：長期線より上で終値が直近7本の最安になったら買い、直近7本の最高で手じまう（売りは逆）。1時間足に当てはめ、長期線は210本、最初の損切り ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 72, when: (c, d, x, j, dir) => (dir === 'long' ? c[j].c >= x.cmax7[j] : c[j].c <= x.cmin7[j]) },
      signal: (c, d, x, i) => (isNaN(x.sma210[i]) || isNaN(x.cmin7[i]) ? null : c[i].c > x.sma210[i] && c[i].c <= x.cmin7[i] && c[i - 1].c > x.cmin7[i - 1] ? 'long' : c[i].c < x.sma210[i] && c[i].c >= x.cmax7[i] && c[i - 1].c < x.cmax7[i - 1] ? 'short' : null) },
    { id: 'ha_flip', name: '平均足の色変わり（流れの方向だけ）', source: '平均足（ヘイキンアシ）の定番：3本以上続いた逆向きの色が、長期線（210本）の方向に変わったら入り、色が戻ったら手じまう。最初の損切り ATR×1.5',
      exit: { type: 'rule', sl: 1.5, maxBars: 48, when: (c, d, x, j, dir) => x.haDir[j] === (dir === 'long' ? -1 : 1) },
      signal: (c, d, x, i) => {
        if (isNaN(x.sma210[i])) return null;
        const prev3 = (v) => x.haDir[i - 1] === v && x.haDir[i - 2] === v && x.haDir[i - 3] === v;
        if (x.haDir[i] === 1 && prev3(-1) && c[i].c > x.sma210[i]) return 'long';
        if (x.haDir[i] === -1 && prev3(1) && c[i].c < x.sma210[i]) return 'short';
        return null;
      } },
    { id: 'pinbar_extreme', name: 'ピンバー（20本の安値・高値で）', source: 'プライスアクションの定番（ピンバー）：直近20本の安値を下に抜けたあと長い下ひげ（足の2/3以上）を残して上の方で終わったら買い（高値側は売り）。足の値幅は ATR 以上に限る',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 24 },
      signal: (c, d, x, i) => {
        const b = c[i], r = b.h - b.l, a = d.atr[i - 1];
        if (isNaN(x.ll20[i]) || isNaN(a) || r < a) return null;
        const lowWick = Math.min(b.o, b.c) - b.l, upWick = b.h - Math.max(b.o, b.c);
        if (b.l < x.ll20[i] && lowWick >= r * 2 / 3 && b.c > b.l + r * 2 / 3) return 'long';
        if (b.h > x.hh20[i] && upWick >= r * 2 / 3 && b.c < b.h - r * 2 / 3) return 'short';
        return null;
      } },
    // 2026-11-17 追加（火曜リサーチ第9弾）：Osler（NY連銀 2000/2003）「利確注文はキリ番に集まり、そこで値動きが止まりやすい」
    { id: 'rn_fade1', jpyOnly: true, name: 'キリ番（1円）手前の反落', source: 'C.Osler「Support for Resistance」(NY連銀 2000)・「Currency Orders and Exchange Rate Dynamics」(Journal of Finance 2003)：利確注文が1円刻みに集まり、上昇はその手前で止まりやすい。直近24本で上げてきて1円刻みの手前5銭以内で終えたら売り（下げは逆）',
      exit: { type: 'time', bars: 4, sl: 1 },
      signal: (c, d, x, i) => {
        const q = c[i].c, up = Math.ceil(q) - q, dn = q - Math.floor(q);
        if (up > 0 && up <= 0.05 && q > c[i - 24].c) return 'short';
        if (dn > 0 && dn <= 0.05 && q < c[i - 24].c) return 'long';
        return null;
      } },
    { id: 'rn_fade5', jpyOnly: true, name: 'キリ番（5円）手前の反落', source: '同上。大きな節目（5円刻み：150・155・160円など）の手前20銭以内まで上げてきたら売り（下げは逆）。大きな節目ほど注文が厚いという考え',
      exit: { type: 'time', bars: 8, sl: 1 },
      signal: (c, d, x, i) => {
        const q = c[i].c, up = Math.ceil(q / 5) * 5 - q, dn = q - Math.floor(q / 5) * 5;
        if (up > 0 && up <= 0.2 && q > c[i - 24].c && c[i - 1].c < q) return 'short';
        if (dn > 0 && dn <= 0.2 && q < c[i - 24].c && c[i - 1].c > q) return 'long';
        return null;
      } },
    // 2026-11-24 追加（火曜リサーチ第10弾）
    { id: 'supertrend', name: 'スーパートレンドの向き変わり（反対に変わるまで持つ）', source: 'O.Seban 考案の「Supertrend」（ATR×3 の追いかけ線）。TradingView 等で広く使われる。公開の検証は株・暗号資産中心で、FXの短い足では弱いとの報告もある（Quantified Strategies、TrendSpider の検証記事）。向きが変わったら入り、反対に変わったら手じまう。最初の損切り ATR×3',
      exit: { type: 'rule', sl: 3, maxBars: 240, when: (c, d, x, j, dir) => x.stDir[j] === (dir === 'long' ? -1 : 1) },
      signal: (c, d, x, i) => (x.stDir[i - 1] === -1 && x.stDir[i] === 1 ? 'long' : x.stDir[i - 1] === 1 && x.stDir[i] === -1 ? 'short' : null) },
    { id: 'pdhl_bo', name: '前日高値・安値の抜け（ロンドン〜NY）', source: 'C.Osler「Stop-loss orders and price cascades in currency markets」(J. of International Money and Finance 2005)：損切り注文は直近の高値・安値のすぐ外に集まり、抜けると値動きが加速しやすい。日本時間16〜24時に、その日初めて前日の高値（安値）を終値で抜けたら順張り。利確 ATR×2・損切り ATR×1・24本',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 24 },
      signal: (c, d, x, i) => {
        const h = jst(c[i].t).getUTCHours();
        if (h < 16 || isNaN(x.prevHigh[i]) || x.dayKey[i] !== x.dayKey[i - 1]) return null;
        if (c[i].c > x.prevHigh[i] && c[i - 1].c <= x.prevHigh[i]) return 'long';
        if (c[i].c < x.prevLow[i] && c[i - 1].c >= x.prevLow[i]) return 'short';
        return null;
      } },
    { id: 'pwhl_bo', name: '前週高値・安値の抜け', source: '同じく Osler（2005）の考えを週の節目に当てはめる：前の週の高値（安値）を終値で初めて抜けたら順張り。利確 ATR×3・損切り ATR×1.5・120本',
      exit: { type: 'atr', tp: 3, sl: 1.5, maxBars: 120 },
      signal: (c, d, x, i) => (isNaN(x.prevWkHigh[i]) ? null : c[i].c > x.prevWkHigh[i] && c[i - 1].c <= x.prevWkHigh[i] ? 'long' : c[i].c < x.prevWkLow[i] && c[i - 1].c >= x.prevWkLow[i] ? 'short' : null) },
    // 2026-12-01 追加（火曜リサーチ第11弾）
    { id: 'tokyo_orb', jpyOnly: true, name: '東京の最初の2時間の値幅抜け', source: 'オープニング・レンジ・ブレイクアウトを東京時間に当てはめる：日本時間9〜11時の高値・安値を、11〜16時に終値で初めて抜けたら順張り。公開されている検証は TradingView のスクリプトや QuantConnect の簡易テスト程度で、ドル円ではマイナスの例が多い（https://www.quantconnect.com/terminal/cache/embedded_backtest_a1983a1bea1d3147ba06e76184791eef.html）。利確 ATR×2・損切り ATR×1・12本',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 12 },
      signal: (c, d, x, i) => {
        const h = jst(c[i].t).getUTCHours();
        if (h < 11 || h > 15) return null;
        let hi = -Infinity, lo = Infinity, n = 0;
        for (let k = i - 1; k >= Math.max(0, i - 8); k--) {
          const hk = jst(c[k].t).getUTCHours();
          if (x.dayKey[k] !== x.dayKey[i]) break;
          if (hk >= 9 && hk <= 10) { hi = Math.max(hi, c[k].h); lo = Math.min(lo, c[k].l); n++; }
          if (hk >= 11 && (c[k].c > hi || c[k].c < lo) && n) return null; // すでに抜けた日は入らない（後で計算するので近似）
        }
        if (n < 2) return null;
        if (c[i].c > hi && c[i - 1].c <= hi) return 'long';
        if (c[i].c < lo && c[i - 1].c >= lo) return 'short';
        return null;
      } },
    { id: 'rsi_div', name: 'RSIの逆行（ダイバージェンス）', source: '値は24本の安値を更新したのに RSI(14) は直前の安値時より高い（売りの勢いが弱っている）→ 買い。高値側は逆。ブログ・業者の手作業の検証では好成績の報告もあるが、費用込み・期間外の検証は見当たらない（https://www.tradingheroes.com/?p=1019182 ほか）。利確 ATR×2・損切り ATR×1・24本',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 24 },
      signal: (c, d, x, i) => {
        if (i < 50 || isNaN(d.rsi[i])) return null;
        if (c[i].l < x.ll24[i] && d.rsi[i] < 40) {
          let k = -1, m = Infinity; for (let j = i - 24; j < i - 3; j++) if (c[j].l < m) { m = c[j].l; k = j; }
          if (k > 0 && d.rsi[i] > d.rsi[k] + 3) return 'long';
        }
        if (c[i].h > x.hh24[i] && d.rsi[i] > 60) {
          let k = -1, m = -Infinity; for (let j = i - 24; j < i - 3; j++) if (c[j].h > m) { m = c[j].h; k = j; }
          if (k > 0 && d.rsi[i] < d.rsi[k] - 3) return 'short';
        }
        return null;
      } },
    { id: 'kelt_revert', name: 'ケルトナーチャネルの外からの戻り', source: 'ケルトナーチャネル（20EMA±2.5ATR）の外で終えたあと、内側へ戻った足で逆張りし、20EMAに届いたら手じまう（行き過ぎの戻りを狙う。抜けに乗る keltner_bo は不合格済み）。最初の損切り ATR×1.5',
      exit: { type: 'rule', sl: 1.5, maxBars: 24, when: (c, d, x, j, dir) => (dir === 'long' ? c[j].c >= d.ema20[j] : c[j].c <= d.ema20[j]) },
      signal: (c, d, x, i) => {
        if (isNaN(d.atr[i - 1]) || isNaN(d.ema20[i - 1])) return null;
        const up = (k) => d.ema20[k] + 2.5 * d.atr[k], dn = (k) => d.ema20[k] - 2.5 * d.atr[k];
        if (c[i - 1].c > up(i - 1) && c[i].c <= up(i)) return 'short';
        if (c[i - 1].c < dn(i - 1) && c[i].c >= dn(i)) return 'long';
        return null;
      } },
    // 2026-12-08 追加（火曜リサーチ第12弾）
    { id: 'asia_fake', name: '東京の値幅のだまし抜け（ロンドン）', source: '東京時間（日本時間9〜15時）の高値・安値の外に損切り注文がたまり、ロンドン勢の最初の抜けは戻されやすいという説：16〜19時に一度終値で抜けたあと、次の足で値幅の内側へ戻ったら逆張り。公開の検証は少なく、Trader\'s Second Brain の検証では12市場中1市場（豪ドル円）だけプラス（https://traderssecondbrain.com/strategies/london-breakout-false-break-reversal）。抜けに乗る london_bo は不合格済み。利確 ATR×2・損切り ATR×1・8本',
      exit: { type: 'atr', tp: 2, sl: 1, maxBars: 8 },
      signal: (c, d, x, i) => {
        const h = jst(c[i].t).getUTCHours();
        if (h < 17 || h > 20) return null;
        const day = jst(c[i].t).toISOString().slice(0, 10);
        let hi = -Infinity, lo = Infinity, seen = 0;
        for (let k = i - 1; k >= 0 && k > i - 16; k--) {
          const dk = jst(c[k].t), hk = dk.getUTCHours();
          if (dk.toISOString().slice(0, 10) !== day) break;
          if (hk >= 9 && hk <= 15) { hi = Math.max(hi, c[k].h); lo = Math.min(lo, c[k].l); seen++; }
        }
        if (seen < 5) return null;
        const hp = jst(c[i - 1].t).getUTCHours();
        if (hp < 16) return null;
        if (c[i - 1].c > hi && c[i].c <= hi) return 'short';
        if (c[i - 1].c < lo && c[i].c >= lo) return 'long';
        return null;
      } },
    { id: 'bb_trend_pb', name: '200EMAの流れの中のボリバン下限（上限）からの戻り', source: 'ボリンジャーバンドの逆張りを、長期の流れ（200EMA）の方向だけに絞る：200EMAより上で、下限（20本・2σ）の外で終えた足のあと内側へ戻ったら買い（下なら逆）、中心線（20本平均）に届いたら手じまう。Backtrex の10年のドル円以外の検証では、流れの絞り込みなしは費用負けで、200EMAでの絞り込みを次の課題としていた（https://backtrex.com/en/backtests/bollinger-stochastic-usd-cad）。最初の損切り ATR×1.5・24本',
      exit: { type: 'rule', sl: 1.5, maxBars: 24, when: (c, d, x, j, dir) => { const m = (d.bbUp[j] + d.bbLo[j]) / 2; return dir === 'long' ? c[j].c >= m : c[j].c <= m; } },
      signal: (c, d, x, i) => {
        if (isNaN(d.ema200[i]) || isNaN(d.bbLo[i - 1])) return null;
        if (c[i].c > d.ema200[i] && c[i - 1].c < d.bbLo[i - 1] && c[i].c >= d.bbLo[i]) return 'long';
        if (c[i].c < d.ema200[i] && c[i - 1].c > d.bbUp[i - 1] && c[i].c <= d.bbUp[i]) return 'short';
        return null;
      } },
    // 2026-12-15 追加（火曜リサーチ第13弾：4時間足・日足向け）
    { id: 'kama_flip', name: 'カウフマン適応型移動平均（KAMA）の向き変わり', source: 'P.カウフマン『Trading Systems and Methods』：値動きの効率に応じて速さが変わる移動平均。もみ合いではほぼ止まり、流れが出ると素早く追う。KAMA(10,2,30)の向きが上に変わり終値がKAMAより上なら買い（逆は売り）、向きが反対に変わったら手じまう。最初の損切り ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 120, when: (c, d, x, j, dir) => (dir === 'long' ? x.kama[j] < x.kama[j - 1] : x.kama[j] > x.kama[j - 1]) },
      signal: (c, d, x, i) => {
        if (isNaN(x.kama[i - 2])) return null;
        const up = x.kama[i] > x.kama[i - 1], upPrev = x.kama[i - 1] > x.kama[i - 2];
        const dn = x.kama[i] < x.kama[i - 1], dnPrev = x.kama[i - 1] < x.kama[i - 2];
        if (up && !upPrev && c[i].c > x.kama[i]) return 'long';
        if (dn && !dnPrev && c[i].c < x.kama[i]) return 'short';
        return null;
      } },
    { id: 'tsmom_blend', name: '1・3・12か月の時系列モメンタムの多数決（月替わり）', source: 'Hurst・Ooi・Pedersen「A Century of Evidence on Trend-Following Investing」(2017)：1・3・12か月の値動きの向きを等しく合わせる。ここでは日足で約21・63・252本前との比較の多数決の向きに1か月持ち、月末ごとに見直す',
      exit: { type: 'rule', sl: 3, maxBars: 30, when: (c, d, x, j, dir) => isMonthEnd(c, j) },
      signal: (c, d, x, i) => {
        if (!isMonthEnd(c, i) || i < 253) return null;
        const v = [21, 63, 252].reduce((a, k) => a + Math.sign(c[i].c - c[i - k].c), 0);
        return v > 0 ? 'long' : v < 0 ? 'short' : null;
      } },
    { id: 'week_reversal', name: '大きく動いた週の翌週の戻り', source: 'Dao ほか（Nottingham Trent 大学の研究、https://irep.ntu.ac.uk/id/eprint/35555/）：為替は1週間の大きな動きのあと、翌週に戻りやすい（16ペア中15ペアで有意）。週の値幅（始値→終値）がATR×3以上なら、週の最後の足で逆向きに入り、約1週間（日足5本）持つ。損切り ATR×2',
      exit: { type: 'time', bars: 5, sl: 2 },
      signal: (c, d, x, i) => {
        if (!x.wkLast[i] || isNaN(d.atr[i]) || isNaN(x.wkOpen[i])) return null;
        const mv = c[i].c - x.wkOpen[i];
        return mv > 3 * d.atr[i] ? 'short' : mv < -3 * d.atr[i] ? 'long' : null;
      } },
    { id: 'bigday_follow', name: '大きく動いた日の続き（4〜20日）', source: '同じ Dao ほかの研究：日々の大きな下げのあとは、戻りではなく4〜20日の続き（モメンタム）が見られる。1本の値幅（始値→終値）がATR×2以上の向きに次の足で入り、20本持つ。損切り ATR×2.5',
      exit: { type: 'time', bars: 20, sl: 2.5 },
      signal: (c, d, x, i) => {
        if (isNaN(d.atr[i - 1])) return null;
        const mv = c[i].c - c[i].o;
        return mv > 2 * d.atr[i - 1] ? 'long' : mv < -2 * d.atr[i - 1] ? 'short' : null;
      } },
    // 2026-12-22 追加（火曜リサーチ第14弾）
    { id: 'dual_thrust', name: 'デュアル・スラスト（直近4本の幅の0.5倍を足の始値から抜けたら入る）', source: 'M.チャレックのデュアル・スラスト（https://www.quantconnect.com/tutorials/strategy-library/dual-thrust-trading-algorithm）：直近N本の「最高値−最安終値」と「最高終値−最安値」の大きい方を幅とし、その足の始値±K×幅を終値で抜けたら順張り。反対側を抜けたら手じまう。N=4・K=0.5。最初の損切り ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 60, when: (c, d, x, j, dir) => (dir === 'long' ? c[j].c < c[j].o - 0.5 * x.dtRange[j] : c[j].c > c[j].o + 0.5 * x.dtRange[j]) },
      signal: (c, d, x, i) => {
        if (isNaN(x.dtRange[i]) || isNaN(d.ema200[i])) return null;
        if (c[i].c > c[i].o + 0.5 * x.dtRange[i] && c[i].c > d.ema200[i]) return 'long';
        if (c[i].c < c[i].o - 0.5 * x.dtRange[i] && c[i].c < d.ema200[i]) return 'short';
        return null;
      } },
    { id: 'psar_flip', name: 'パラボリックSARの向き変わり（200EMAの方向だけ）', source: 'J.W.ワイルダー『New Concepts in Technical Trading Systems』(1978)：SAR（0.02・最大0.2）が価格の下に回ったら買い、上に回ったら売り。もみ合いでの往復を減らすため200EMAの向きだけに絞り、SARが反対に変わったら手じまう。最初の損切り ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 80, when: (c, d, x, j, dir) => (dir === 'long' ? x.psarDir[j] < 0 : x.psarDir[j] > 0) },
      signal: (c, d, x, i) => {
        if (isNaN(d.ema200[i]) || !x.psarDir[i - 1]) return null;
        if (x.psarDir[i] > 0 && x.psarDir[i - 1] < 0 && c[i].c > d.ema200[i]) return 'long';
        if (x.psarDir[i] < 0 && x.psarDir[i - 1] > 0 && c[i].c < d.ema200[i]) return 'short';
        return null;
      } },
    { id: 'aroon_cross', name: 'アルーン（25本）の交差', source: 'T.チャンデ（1995）のアルーン：直近25本の中で最高値・最安値が何本前かで流れの新しさを測る。アップがダウンを上抜けし、アップが70以上なら買い（逆は売り）。反対の交差で手じまう。最初の損切り ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 80, when: (c, d, x, j, dir) => (dir === 'long' ? x.aroonDn[j] > x.aroonUp[j] : x.aroonUp[j] > x.aroonDn[j]) },
      signal: (c, d, x, i) => {
        if (isNaN(x.aroonUp[i - 1])) return null;
        if (x.aroonUp[i] > x.aroonDn[i] && x.aroonUp[i - 1] <= x.aroonDn[i - 1] && x.aroonUp[i] >= 70) return 'long';
        if (x.aroonDn[i] > x.aroonUp[i] && x.aroonDn[i - 1] <= x.aroonUp[i - 1] && x.aroonDn[i] >= 70) return 'short';
        return null;
      } },
    { id: 'vortex_cross', name: '渦（ボルテックス14本）の交差（200EMAの方向だけ）', source: 'E.ボッツとD.シーモア（2010）のボルテックス指標：上向きの動き（今の高値−前の安値）と下向きの動きの比で流れの向きを測る。VI+がVI−を上抜けし、200EMAより上なら買い（逆は売り）。反対の交差で手じまう。最初の損切り ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 60, when: (c, d, x, j, dir) => (dir === 'long' ? x.viM[j] > x.viP[j] : x.viP[j] > x.viM[j]) },
      signal: (c, d, x, i) => {
        if (isNaN(x.viP[i - 1]) || isNaN(d.ema200[i])) return null;
        if (x.viP[i] > x.viM[i] && x.viP[i - 1] <= x.viM[i - 1] && c[i].c > d.ema200[i]) return 'long';
        if (x.viM[i] > x.viP[i] && x.viM[i - 1] <= x.viP[i - 1] && c[i].c < d.ema200[i]) return 'short';
        return null;
      } },
    { id: 'cci_follow', name: 'CCI（20本）の±100抜けに乗る（200EMAの方向だけ）', source: 'D.ランバート（1980）のCCIを「行き過ぎ」ではなく「勢いの始まり」と読む使い方（DailyFX の検証記事など）。CCIが+100を上抜け、200EMAより上なら買い（逆は売り）。CCIが0を割ったら手じまう。最初の損切り ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 48, when: (c, d, x, j, dir) => (dir === 'long' ? x.cci20[j] < 0 : x.cci20[j] > 0) },
      signal: (c, d, x, i) => {
        if (isNaN(x.cci20[i - 1]) || isNaN(d.ema200[i])) return null;
        if (x.cci20[i] > 100 && x.cci20[i - 1] <= 100 && c[i].c > d.ema200[i]) return 'long';
        if (x.cci20[i] < -100 && x.cci20[i - 1] >= -100 && c[i].c < d.ema200[i]) return 'short';
        return null;
      } },
    { id: 'trix_cross', name: 'TRIX（15本）とシグナルの交差（200EMAの方向だけ）', source: 'J.ハトソン（1980年代）のTRIX：3回なめらかにした移動平均の変化率で、細かい揺れを消した勢いを見る。TRIXがシグナル線（9本）を上抜け、200EMAより上なら買い（逆は売り）。反対の交差で手じまう。最初の損切り ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 80, when: (c, d, x, j, dir) => (dir === 'long' ? x.trix[j] < x.trixSig[j] : x.trix[j] > x.trixSig[j]) },
      signal: (c, d, x, i) => {
        if (i < 80 || isNaN(x.trix[i - 1]) || isNaN(d.ema200[i])) return null;
        if (x.trix[i] > x.trixSig[i] && x.trix[i - 1] <= x.trixSig[i - 1] && c[i].c > d.ema200[i]) return 'long';
        if (x.trix[i] < x.trixSig[i] && x.trix[i - 1] >= x.trixSig[i - 1] && c[i].c < d.ema200[i]) return 'short';
        return null;
      } },
    { id: 'hma_turn', name: 'ハル移動平均（20本）の向き変わり（200EMAの方向だけ）', source: 'A.ハル（2005）のハル移動平均：加重平均を組み合わせて遅れを小さくした移動平均。HMA(20)の向きが上に変わり、200EMAより上なら買い（逆は売り）、HMAの向きが反対に変わったら手じまう。最初の損切り ATR×2',
      exit: { type: 'rule', sl: 2, maxBars: 60, when: (c, d, x, j, dir) => (dir === 'long' ? x.hma[j] < x.hma[j - 1] : x.hma[j] > x.hma[j - 1]) },
      signal: (c, d, x, i) => {
        if (isNaN(x.hma[i - 2]) || isNaN(d.ema200[i])) return null;
        const up = x.hma[i] > x.hma[i - 1], upPrev = x.hma[i - 1] > x.hma[i - 2];
        if (up && !upPrev && c[i].c > d.ema200[i]) return 'long';
        if (!up && upPrev && x.hma[i] < x.hma[i - 1] && c[i].c < d.ema200[i]) return 'short';
        return null;
      } },
  ];

  // 月の最後の足か（次の足が別の月）。最後の足は判定しない
  function isMonthEnd(c, i) { return i + 1 < c.length && new Date(c[i + 1].t).getUTCMonth() !== new Date(c[i].t).getUTCMonth(); }

  // 手法ごとの出口ルールで1回分の取引を模擬（i 本目確定でシグナル → 次の足の始値で入る）
  function simulateStrategy(c, d, i, dir, exit, o, x) {
    // 'rule'：流れが崩れたら手じまう（例：10日安値割れ）。最初の損切りは ATR×sl。損切りは足の途中で判定し、窓を開けたら始値で決済
    if (exit.type === 'rule') {
      if (i + 1 >= c.length || isNaN(d.atr[i])) return null;
      const s = dir === 'long' ? 1 : -1, cost = o.spreadPips * E.pipSize(o.symbol);
      const entry = c[i + 1].o + s * cost / 2, slDist = d.atr[i] * exit.sl, sl = entry - s * slDist;
      for (let j = i + 1; j < c.length && j <= i + exit.maxBars; j++) {
        if (s > 0 ? c[j].o <= sl : c[j].o >= sl) return { r: s * (c[j].o - s * cost / 2 - entry) / slDist, outcome: 'loss', bars: j - i };
        if (s > 0 ? c[j].l <= sl : c[j].h >= sl) return { r: -1 - cost / 2 / slDist, outcome: 'loss', bars: j - i };
        if (exit.when(c, d, x, j, dir) || j === i + exit.maxBars) {
          const r = s * (c[j].c - s * cost / 2 - entry) / slDist;
          return { r, outcome: r > 0 ? 'win' : 'loss', bars: j - i };
        }
      }
      return null; // まだ決着していない
    }
    if (exit.type === 'atr') return E.simulate(c, d, i, dir, { tpAtr: exit.tp, slAtr: exit.sl, maxBars: exit.maxBars, spreadPips: o.spreadPips, symbol: o.symbol });
    if (i + exit.bars >= c.length || isNaN(d.atr[i])) return null;
    const s = dir === 'long' ? 1 : -1, cost = o.spreadPips * E.pipSize(o.symbol);
    const entry = c[i + 1].o + s * cost / 2, slDist = d.atr[i] * exit.sl, sl = entry - s * slDist;
    for (let j = i + 1; j <= i + exit.bars; j++) {
      if (s > 0 ? c[j].l <= sl : c[j].h >= sl) return { r: -1 - cost / 2 / slDist, outcome: 'loss', bars: j - i };
    }
    const r = s * (c[i + exit.bars].c - s * cost / 2 - entry) / slDist;
    return { r, outcome: r > 0 ? 'win' : 'loss', bars: exit.bars };
  }

  // 時刻・日付に依存する手法か（1時間足専用。4時間足・日足の審査では除く）
  function isIntraday(st) {
    return /jst\(|getUTCHours|londonHour|dayKey|isGotobi|getUTCDay|dayOpen|prevRange|prevHigh|prevClose|prevNR7/.test(st.signal.toString());
  }

  // engine の基本パターンを手法の形にする（id は 'pat_' + パターンid。出口は通常口座と同じ 利確2・損切り1 ATR・24本）
  function patternStrategy(p) {
    return { id: 'pat_' + p.id, name: 'パターン:' + p.name, exit: { type: 'atr', tp: 2, sl: 1, maxBars: 24 },
      signal: (c, d, x, i) => (p.test(c, d, i) ? p.dir : null) };
  }
  function getStrategy(id) {
    if (id.startsWith('pat_')) { const p = E.PATTERNS.find(q => 'pat_' + q.id === id); return p ? patternStrategy(p) : null; }
    return STRATEGIES.find(s => s.id === id) || null;
  }

  return { STRATEGIES, extras, simulateStrategy, isGotobi, londonHour, isIntraday, patternStrategy, getStrategy };
});
