// FXシグナル 自動運用ボット（GitHub Actions で15分ごとに実行）
// - Twelve Data から最新レートを取得 → 学習し直し → 最新の確定足を判定
// - 仮想口座で自動売買（実際のお金は動かない）
// - 状態は data/state.json に保存（bot-data ブランチ）。Webアプリの「サーバー運用」に表示される
// - NTFY_TOPIC があれば売買のたびにスマホへ通知
// 実行: TWELVEDATA_KEY=... node bot/run.js [--reset]
'use strict';
const fs = require('fs');
const path = require('path');
const E = require('../engine.js');

const ROOT = path.join(__dirname, '..');
const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
// 通貨ペアは環境変数 SYMBOL で切り替える（ペアごとに別の仮想口座・別の状態ファイル）
if (process.env.SYMBOL) CONFIG.symbol = process.env.SYMBOL;
const PAIR = (CONFIG.pairs || []).find(p => p.symbol === CONFIG.symbol);
if (PAIR && PAIR.spreadPips != null) CONFIG.spreadPips = PAIR.spreadPips;
const STATE_FILE = process.env.STATE_FILE || path.join(ROOT, 'data', 'state.json');
const KEY = process.env.TWELVEDATA_KEY;
const TOPIC = process.env.NTFY_TOPIC;
const RESET = process.argv.includes('--reset') || process.env.RESET === 'true';
const IV_MS = { '5min': 5, '15min': 15, '30min': 30, '1h': 60, '4h': 240 }[CONFIG.interval] * 60000;
const LEVERAGE = 25;
const REASON = { tp: '利確', sl: '損切り', time: '時間切れ', rule: '流れの終わり' };

const yen = (v) => Math.round(v).toLocaleString('ja-JP') + '円';
const signedYen = (v) => (v >= 0 ? '+' : '−') + Math.abs(Math.round(v)).toLocaleString('ja-JP') + '円';
const fmt = (v) => v.toFixed(CONFIG.symbol.includes('JPY') ? 3 : 5);
const jst = (t) => new Date(t).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const jstDay = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);

const notes = [];
function note(title, message) {
  if (CONFIG.symbol !== 'USD/JPY') title = title.replace(/^FX/, `FX ${CONFIG.symbol}`);
  notes.push({ title, message }); console.log(`[${title}] ${message}`);
}

async function fetchBars(interval = CONFIG.interval, outputsize = 5000) {
  const u = new URL('https://api.twelvedata.com/time_series');
  u.search = new URLSearchParams({ symbol: CONFIG.symbol, interval, outputsize, timezone: 'UTC', apikey: KEY });
  let res, j;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(u);
      j = await res.json();
    } catch (e) {
      // 通信が一時的に切れたら（接続リセットなど）5秒待ってやり直す（2回まで）
      if (attempt < 2) { await new Promise(r => setTimeout(r, 5000)); continue; }
      throw e;
    }
    // 無料プランの「1分8回まで」に当たったら、1分待ってやり直す（2回まで）
    if (j.status !== 'ok' && attempt < 2 && /current minute/i.test(j.message || '')) { await new Promise(r => setTimeout(r, 61000)); continue; }
    break;
  }
  if (j.status !== 'ok') throw new Error('Twelve Data: ' + (j.message || res.status));
  return j.values.map(v => ({
    t: Date.parse(v.datetime.replace(' ', 'T') + (v.datetime.length > 10 ? 'Z' : 'T00:00:00Z')),
    o: +v.open, h: +v.high, l: +v.low, c: +v.close,
  })).reverse().filter(b => E.isMarketOpen(b.t)); // 休場中の足（週末）は使わない
}

async function push() {
  if (!TOPIC) return;
  for (const n of notes) {
    try {
      await fetch('https://ntfy.sh/', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ topic: TOPIC, title: n.title, message: n.message, tags: ['chart_with_upwards_trend'] }),
      });
    } catch (e) { console.error('通知に失敗:', e.message); }
  }
}

function newPaper(now) {
  return { start: CONFIG.paper.start, balance: CONFIG.paper.start, riskPct: CONFIG.paper.riskPct, startT: now, pos: null, trades: [] };
}

function liveResults(log) {
  const by = {};
  // 見送ったシグナル（skipped）は答え合わせ用なので、パターンの停止判定には使わない
  for (const L of log) if (L.status !== 'open' && L.status !== 'expired' && !L.skipped) (by[L.pattern] ||= []).push(L.status);
  return by;
}

async function main() {
  if (!KEY) throw new Error('TWELVEDATA_KEY が設定されていません');
  const now = Date.now();
  let state = {};
  try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {}
  const sameMarket = state.symbol === CONFIG.symbol && state.interval === CONFIG.interval;
  if (RESET || !state.paper || !sameMarket) {
    state = { symbol: CONFIG.symbol, interval: CONFIG.interval, paper: newPaper(now), log: [], lastEvalT: null };
    note('FX 仮想口座', `運用を開始しました（${CONFIG.symbol}・元手 ${yen(CONFIG.paper.start)}）`);
  }
  const P = state.paper;

  const c = await fetchBars();
  const price = c[c.length - 1].c;
  const opts = { symbol: CONFIG.symbol, tpAtr: CONFIG.tpAtr, slAtr: CONFIG.slAtr, maxBars: CONFIG.maxBars, spreadPips: CONFIG.spreadPips, minSamples: CONFIG.minSamples };
  const model = E.learn(c, opts);

  // 1) 通知済みシグナルの結果を追う（自己学習の材料）
  for (const L of state.log) {
    if (L.status !== 'open') continue;
    const s = L.dir === 'long' ? 1 : -1;
    for (const b of c) {
      if (b.t <= L.t) continue;
      if (s > 0 ? b.l <= L.sl : b.h >= L.sl) { L.status = 'loss'; break; }
      if (s > 0 ? b.h >= L.tp : b.l <= L.tp) { L.status = 'win'; break; }
    }
    if (L.status === 'open' && now - L.t > CONFIG.maxBars * IV_MS * 2) L.status = 'expired';
  }

  // 2) 保有ポジションの決済
  if (P.pos) {
    const x = E.checkExit(P.pos, c, now, price);
    if (x) {
      const pnl = E.positionPnl(P.pos, x.price);
      P.balance += pnl;
      P.trades.unshift({ ...P.pos, exit: x.price, closeT: x.t, reason: x.reason, pnl });
      note(`FX 決済 ${REASON[x.reason]} ${signedYen(pnl)}`, `${P.pos.dir === 'long' ? '買い' : '売り'} ${fmt(P.pos.entry)} → ${fmt(x.price)}（${P.pos.name}）\n残高 ${yen(P.balance)}`);
      P.pos = null;
    }
  }

  // 3) 最新の確定足を判定（最後の足は形成中なので1本前）
  const idx = c.length - 2;
  let signals = [];
  const signalsChecked = c[idx].t !== state.lastEvalT;
  if (signalsChecked) {
    state.lastEvalT = c[idx].t;
    const by = liveResults(state.log);
    const suspended = new Set(Object.keys(by).filter(id => E.liveReview(by[id]).suspended));
    const events = E.scheduledEvents(now, 3).concat((CONFIG.events || []).map(e => ({ ...e, t: Date.parse(e.time) })));
    signals = E.applyFilters(E.evaluate(c, model, idx), {
      symbol: CONFIG.symbol, bias: CONFIG.bias || {}, events, now, blackoutMin: CONFIG.blackoutMin, minWinRate: CONFIG.minWinRate / 100, suspended,
    });
    // 入ったもの・様子見に加えて、見送ったシグナルも記録して「入っていたらどうなったか」を答え合わせする
    for (const s of signals) {
      const skipped = s.blocked && !s.shadow;
      state.log.unshift({ t: s.t, pattern: s.pattern, name: s.name, dir: s.dir, entry: s.entry, sl: s.sl, tp: s.tp, status: 'open', shadow: !!s.shadow, skipped, reasons: skipped ? s.reasons : undefined });
    }
    const go = signals.filter(x => !x.blocked).sort((a, b) => b.stat.all.shrunkR - a.stat.all.shrunkR);
    if (go.length && !P.pos) {
      const s = go[0], dir = s.dir === 'long' ? 1 : -1;
      const entry = s.entry + dir * CONFIG.spreadPips * E.pipSize(CONFIG.symbol);
      const units = E.positionUnits({ balance: P.balance, riskPct: P.riskPct, entry, sl: s.sl, leverage: LEVERAGE });
      if (units) {
        P.pos = { dir: s.dir, pattern: s.pattern, name: s.name, units, entry, sl: s.sl, tp: s.tp, barT: c[c.length - 1].t, openT: now, deadline: E.addMarketTime(now, CONFIG.maxBars * IV_MS) };
        note(`FX ${s.dir === 'long' ? '買い' : '売り'}エントリー`, `${CONFIG.symbol} ${units.toLocaleString()}通貨 @${fmt(entry)}\n利確 ${fmt(s.tp)} / 損切り ${fmt(s.sl)}\n${s.name}（過去勝率 ${(s.stat.all.winRate * 100).toFixed(0)}%・${s.stat.all.n}回）`);
      }
    }
  }

  // 3a') 通常＋発表停止の仮想口座（比較用）：通常口座と同じシグナルで売買するが、FOMC・日銀会合・米雇用統計の
  //      前後（既定 前2時間〜後2時間）は新しく入らない。通常口座と並べて、発表前後の停止が効くかを実相場で確かめる
  const NF = CONFIG.newsfree;
  if (NF && NF.enabled) {
    const N = (state.newsfree ||= { start: NF.start, balance: NF.start, riskPct: NF.riskPct, startT: now, pos: null, trades: [] });
    if (N.pos) {
      const x = E.checkExit(N.pos, c, now, price);
      if (x) {
        const pnl = E.positionPnl(N.pos, x.price);
        N.balance += pnl;
        N.trades.unshift({ ...N.pos, exit: x.price, closeT: x.t, reason: x.reason, pnl });
        note(`FX 発表停止 決済 ${REASON[x.reason]} ${signedYen(pnl)}`, `${N.pos.dir === 'long' ? '買い' : '売り'} ${fmt(N.pos.entry)} → ${fmt(x.price)}（${N.pos.name}）\n残高 ${yen(N.balance)}`);
        N.pos = null;
      }
    }
    if (signalsChecked && !N.pos) {
      // 2026-11-13 の検証（3周とも改善）で、米CPIを加え、そのペアに含まれる通貨の発表だけで止める形に更新（NF.cpi・NF.ccyOnly）
      const ccys = CONFIG.symbol.split('/');
      const keep = (e) => !NF.ccyOnly || !e.ccy || ccys.includes(e.ccy);
      let evs = [];
      try { evs = JSON.parse(fs.readFileSync(path.join(ROOT, 'research', 'events.json'), 'utf8')).events.filter(keep).map(e => e.t); } catch {}
      // ECB理事会：2026-12-11 の検証で3周とも改善（ユーロ円）。2026-12-11 ユーザー了承で有効化（config.newsfree.ecb）
      if (NF.ecb) try { evs = evs.concat(JSON.parse(fs.readFileSync(path.join(ROOT, 'research', 'events-ecb.json'), 'utf8')).events.filter(keep).map(e => e.t)); } catch {}
      if (NF.cpi) try { evs = evs.concat(JSON.parse(fs.readFileSync(path.join(ROOT, 'research', 'events-cpi.json'), 'utf8')).events.filter(keep).map(e => e.t)); } catch {}
      evs = evs.concat(E.scheduledEvents(now, 1).filter(keep).map(e => e.t), (CONFIG.events || []).filter(keep).map(e => Date.parse(e.time)));
      const near = evs.some(t => now >= t - NF.beforeH * 3600e3 && now <= t + NF.afterH * 3600e3);
      // 2027-01-01 の検証（3周とも改善・シャッフルでは出ない）とユーザー了承：日本時間のこの時台（7時＝NY引け直後でスプレッドが広い）は新しく入らない
      const offHour = (NF.skipJstHours || []).includes(new Date(now + 9 * 3600e3).getUTCHours());
      const go = signals.filter(x => !x.blocked).sort((a, b) => b.stat.all.shrunkR - a.stat.all.shrunkR);
      if (go.length && (near || offHour)) N.lastSkip = { t: now, name: go[0].name, why: near ? 'event' : 'hour' };
      if (go.length && !near && !offHour) {
        const s = go[0], dir = s.dir === 'long' ? 1 : -1;
        const entry = s.entry + dir * CONFIG.spreadPips * E.pipSize(CONFIG.symbol);
        const units = E.positionUnits({ balance: N.balance, riskPct: N.riskPct, entry, sl: s.sl, leverage: LEVERAGE });
        if (units) {
          N.pos = { dir: s.dir, pattern: s.pattern, name: s.name, units, entry, sl: s.sl, tp: s.tp, barT: c[c.length - 1].t, openT: now, deadline: E.addMarketTime(now, CONFIG.maxBars * IV_MS) };
          note(`FX 発表停止 ${s.dir === 'long' ? '買い' : '売り'}エントリー`, `${CONFIG.symbol} ${units.toLocaleString()}通貨 @${fmt(entry)}\n${s.name}`);
        }
      }
    }
    N.trades = N.trades.slice(0, 300);
    N.equity = N.balance + (N.pos ? E.positionPnl(N.pos, price) : 0);
  }

  // 3b) 適応型の仮想口座：毎月、直近6か月で成績のよい戦略（最大3つ）に入れ替えて売買する
  const AD = CONFIG.adaptive;
  if (AD && AD.enabled) {
    const A = (state.adaptive ||= { start: AD.start, balance: AD.start, startT: now, positions: [], trades: [], picks: [], pickMonth: null });
    if (RESET) Object.assign(A, { start: AD.start, balance: AD.start, startT: now, positions: [], trades: [], picks: [], pickMonth: null });
    const month = jstDay(now).slice(0, 7);
    if (A.pickMonth !== month || !A.picks.length && A.pickTried !== jstDay(now)) {
      A.picks = E.adaptiveSelect(c, { lookMonths: AD.lookMonths, top: AD.top, maxBars: CONFIG.maxBars, spreadPips: CONFIG.spreadPips, symbol: CONFIG.symbol })
        .map(x => ({ pattern: x.pattern, name: x.name, dir: x.dir, flip: x.flip, tp: x.tp, sl: x.sl, n: x.n, sumR: x.sumR, winRate: x.winRate }));
      A.pickMonth = month; A.pickTried = jstDay(now);
      note('FX 適応型：今月の戦略', A.picks.length ? A.picks.map(x => `${x.dir === 'long' ? '買' : '売'} ${x.name}${x.flip ? '（逆向き）' : ''} 利確${x.tp}/損切り${x.sl}・直近${x.n}回 ${x.sumR >= 0 ? '+' : ''}${x.sumR.toFixed(1)}R`).join('\n') : '直近で成績のよい戦略がないため、今月は様子見します');
    }
    // 決済
    for (const pos of [...A.positions]) {
      const x = E.checkExit(pos, c, now, price);
      if (!x) continue;
      const pnl = E.positionPnl(pos, x.price);
      A.balance += pnl;
      A.trades.unshift({ ...pos, exit: x.price, closeT: x.t, reason: x.reason, pnl });
      A.positions = A.positions.filter(p => p !== pos);
      note(`FX 適応型 決済 ${REASON[x.reason]} ${signedYen(pnl)}`, `${pos.dir === 'long' ? '買い' : '売り'} ${fmt(pos.entry)} → ${fmt(x.price)}（${pos.name}）\n残高 ${yen(A.balance)}`);
    }
    // エントリー（新しい確定足のときだけ。選んだ戦略ごとに1つまで、リスクは戦略数で割る）
    if (signalsChecked) {
      const d = E.computeIndicators(c);
      const blocked = E.scheduledEvents(now, 3).concat((CONFIG.events || []).map(e => ({ ...e, t: Date.parse(e.time) })))
        .some(ev => Math.abs(ev.t - now) <= CONFIG.blackoutMin * 60000);
      for (const pk of A.picks) {
        const key = `${pk.pattern}|${pk.dir}|${pk.tp}|${pk.sl}`;
        if (blocked || A.positions.some(p => p.key === key)) continue;
        const pat = E.PATTERNS.find(p => p.id === pk.pattern);
        if (!pat || !pat.test(c, d, idx) || isNaN(d.atr[idx])) continue;
        const s = pk.dir === 'long' ? 1 : -1;
        const entry = price + s * CONFIG.spreadPips * E.pipSize(CONFIG.symbol);
        const sl = entry - s * d.atr[idx] * pk.sl, tp = entry + s * d.atr[idx] * pk.tp;
        const units = E.positionUnits({ balance: A.balance, riskPct: AD.riskPct / Math.max(1, A.picks.length), entry, sl, leverage: LEVERAGE });
        if (!units) continue;
        A.positions.push({ key, dir: pk.dir, pattern: pk.pattern, name: pk.name + (pk.flip ? '（逆向き）' : ''), units, entry, sl, tp, barT: c[c.length - 1].t, openT: now, deadline: E.addMarketTime(now, CONFIG.maxBars * IV_MS) });
        note(`FX 適応型 ${pk.dir === 'long' ? '買い' : '売り'}エントリー`, `${CONFIG.symbol} ${units.toLocaleString()}通貨 @${fmt(entry)}\n利確 ${fmt(tp)} / 損切り ${fmt(sl)}\n${pk.name}${pk.flip ? '（逆向き）' : ''}`);
      }
    }
    A.trades = A.trades.slice(0, 300);
    A.equity = A.balance + A.positions.reduce((a, p) => a + E.positionPnl(p, price), 0);
  }

  // 3c) 最新型の仮想口座：業界の手法のうち、審査（3周＋シャッフル比較）に合格したものだけで売買する
  const LT = CONFIG.latest;
  if (LT && LT.enabled) {
    const S = require('../strategies.js');
    let approved = [];
    try { approved = JSON.parse(fs.readFileSync(path.join(ROOT, 'research', 'approved.json'), 'utf8')).approved.filter(a => a.symbol === CONFIG.symbol); } catch {}
    const L = (state.latest ||= { start: LT.start, balance: LT.start, startT: now, positions: [], trades: [] });
    L.strategies = approved.map(a => a.strategy);
    // 出口が「流れの終わり」（exit.type 'rule'）の手法は、新しい足が確定したときに手じまい条件を確かめる（2026-12-22）
    const dL = signalsChecked || L.positions.length ? E.computeIndicators(c) : null, xL = dL ? S.extras(c, dL) : null;
    for (const pos of [...L.positions]) {
      let x = E.checkExit(pos, c, now, price);
      const stp = S.STRATEGIES.find(s => s.id === pos.key);
      if (!x && signalsChecked && stp && stp.exit.type === 'rule' && dL && stp.exit.when(c, dL, xL, idx, pos.dir)) x = { price, t: now, reason: 'rule' };
      if (!x) continue;
      const pnl = E.positionPnl(pos, x.price);
      L.balance += pnl;
      L.trades.unshift({ ...pos, exit: x.price, closeT: x.t, reason: x.reason, pnl });
      L.positions = L.positions.filter(p => p !== pos);
      note(`FX 最新型 決済 ${REASON[x.reason]} ${signedYen(pnl)}`, `${pos.dir === 'long' ? '買い' : '売り'} ${fmt(pos.entry)} → ${fmt(x.price)}（${pos.name}）\n残高 ${yen(L.balance)}`);
    }
    if (signalsChecked && approved.length) {
      const d = dL, xx = xL;
      for (const a of approved) {
        const st = S.STRATEGIES.find(s => s.id === a.strategy);
        if (!st || L.positions.some(p => p.key === st.id)) continue;
        const dir = st.signal(c, d, xx, idx);
        if (!dir || isNaN(d.atr[idx])) continue;
        const s = dir === 'long' ? 1 : -1, ex = st.exit;
        const entry = price + s * CONFIG.spreadPips * E.pipSize(CONFIG.symbol);
        const sl = entry - s * d.atr[idx] * ex.sl;
        const tp = ex.type === 'atr' ? entry + s * d.atr[idx] * ex.tp : entry + s * d.atr[idx] * 100; // 時間決済の手法は利確なし
        const bars = ex.type === 'atr' || ex.type === 'rule' ? ex.maxBars : ex.bars;
        const units = E.positionUnits({ balance: L.balance, riskPct: LT.riskPct / approved.length, entry, sl, leverage: LEVERAGE });
        if (!units) continue;
        L.positions.push({ key: st.id, dir, pattern: st.id, name: st.name, units, entry, sl, tp, barT: c[c.length - 1].t, openT: now, deadline: E.addMarketTime(now, bars * IV_MS) });
        note(`FX 最新型 ${dir === 'long' ? '買い' : '売り'}エントリー`, `${CONFIG.symbol} ${units.toLocaleString()}通貨 @${fmt(entry)}\n損切り ${fmt(sl)}\n${st.name}`);
      }
    }
    L.trades = L.trades.slice(0, 300);
    L.equity = L.balance + L.positions.reduce((a, p) => a + E.positionPnl(p, price), 0);
  }

  // 3d) スイング口座（日足）：日足の審査（5年×3周＋シャッフル比較）に合格した手法だけで売買する。1日1回（UTC 0時の後の最初の実行）判定し、
  //     決済は1時間足で確認する。保有期限は日足の本数 × 24時間（市場が開いている時間で数える）
  const SW = CONFIG.swing;
  if (SW && SW.enabled) {
    const S = require('../strategies.js');
    let list = [];
    try { list = (JSON.parse(fs.readFileSync(path.join(ROOT, 'research', 'approved.json'), 'utf8')).swing || []).filter(a => a.symbol === CONFIG.symbol); } catch {}
    if (list.length || state.swing) {
      const W = (state.swing ||= { start: SW.start, balance: SW.start, startT: now, positions: [], trades: [], lastDay: null });
      W.strategies = list.map(a => a.strategy);
      for (const pos of [...W.positions]) {
        const x = E.checkExit(pos, c, now, price);
        if (!x) continue;
        const pnl = E.positionPnl(pos, x.price);
        W.balance += pnl;
        W.trades.unshift({ ...pos, exit: x.price, closeT: x.t, reason: x.reason, pnl });
        W.positions = W.positions.filter(p => p !== pos);
        note(`FX スイング 決済 ${REASON[x.reason]} ${signedYen(pnl)}`, `${pos.dir === 'long' ? '買い' : '売り'} ${fmt(pos.entry)} → ${fmt(x.price)}（${pos.name}）\n残高 ${yen(W.balance)}`);
      }
      const today = new Date(now).toISOString().slice(0, 10);
      if (list.length && W.lastDay !== today && E.isMarketOpen(now)) {
        const dc = await fetchBars('1day', 800);
        W.lastDay = today;
        const dd = E.computeIndicators(dc), dx = S.extras(dc, dd);
        const di = dc[dc.length - 1].t >= Date.parse(today) ? dc.length - 2 : dc.length - 1; // 前日の確定した日足
        for (const a of list) {
          const st = S.getStrategy(a.strategy);
          if (!st || W.positions.some(p => p.key === st.id)) continue;
          const dir = st.signal(dc, dd, dx, di);
          if (!dir || isNaN(dd.atr[di])) continue;
          const s = dir === 'long' ? 1 : -1, ex = st.exit;
          const entry = price + s * CONFIG.spreadPips * E.pipSize(CONFIG.symbol);
          const sl = entry - s * dd.atr[di] * ex.sl;
          const tp = ex.type === 'atr' ? entry + s * dd.atr[di] * ex.tp : entry + s * dd.atr[di] * 100;
          const bars = ex.type === 'atr' ? ex.maxBars : ex.bars;
          const units = E.positionUnits({ balance: W.balance, riskPct: SW.riskPct / list.length, entry, sl, leverage: LEVERAGE });
          if (!units) continue;
          W.positions.push({ key: st.id, dir, pattern: st.id, name: st.name + '（日足）', units, entry, sl, tp, barT: c[c.length - 1].t, openT: now, deadline: E.addMarketTime(now, bars * 24 * 3600e3) });
          note(`FX スイング ${dir === 'long' ? '買い' : '売り'}エントリー`, `${CONFIG.symbol} ${units.toLocaleString()}通貨 @${fmt(entry)}\n利確 ${fmt(tp)} / 損切り ${fmt(sl)}\n${st.name}（日足）`);
        }
      }
      W.trades = W.trades.slice(0, 300);
      W.equity = W.balance + W.positions.reduce((a, p) => a + E.positionPnl(p, price), 0);
    }
  }

  // 4) 日次レポート（日本時間で日付が変わって最初の実行）
  const day = jstDay(now);
  if (state.reportDay && state.reportDay !== day) {
    const since = now - 24 * 3600e3, recent = P.trades.filter(x => x.closeT >= since);
    const d = recent.reduce((a, x) => a + x.pnl, 0), r = P.balance - P.start;
    const A = state.adaptive;
    const ad = A ? `\n適応型：累計 ${signedYen(A.equity - A.start)}（${((A.equity - A.start) / A.start * 100).toFixed(1)}%）評価額 ${yen(A.equity)}` : '';
    note('FX 日次レポート', `直近24時間：${recent.length}回 ${signedYen(d)}\n累計：${signedYen(r)}（${(r / P.start * 100).toFixed(1)}%）残高 ${yen(P.balance)}${ad}`);
  }
  state.reportDay = day;

  // 5) 保存
  const unreal = P.pos ? E.positionPnl(P.pos, price) : 0;
  P.trades = P.trades.slice(0, 300);
  state.log = state.log.slice(0, 1500);
  // 見送りの答え合わせ：決着した見送りシグナルのうち、入っていたら負けだった割合
  const sk = state.log.filter(L => L.skipped && (L.status === 'win' || L.status === 'loss'));
  state.skipReview = { n: sk.length, wouldLose: sk.filter(L => L.status === 'loss').length, wouldWin: sk.filter(L => L.status === 'win').length };
  const by = liveResults(state.log);
  Object.assign(state, {
    version: 1, lastRun: now, lastBarT: c[c.length - 1].t, price, equity: P.balance + unreal, unreal,
    config: CONFIG,
    learned: {
      bars: c.length, events: model.events.length,
      win: model.rows.filter(r => r.verdict === 'win').slice(0, 10).map(r => ({ name: r.name, dir: r.dir, key: r.key, n: r.all.n, winRate: r.all.winRate, avgR: r.all.avgR })),
    },
    review: Object.fromEntries(Object.entries(by).map(([id, res]) => [id, E.liveReview(res)])),
    lastSignals: signals.map(s => ({ name: s.name, dir: s.dir, blocked: s.blocked, reasons: s.reasons })),
  });
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1));
  console.log(`${jst(now)} 価格 ${fmt(price)} 評価額 ${yen(state.equity)} 保有 ${P.pos ? P.pos.dir : 'なし'} シグナル ${signals.length}件`);
  await push();
}

main().catch(async (e) => {
  console.error(e);
  note('FX ボット エラー', e.message);
  await push();
  process.exit(1);
});
