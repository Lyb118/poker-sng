/**
 * 零依赖冒烟测试：直接 import 源码模块做纯逻辑校验，并起本地 HTTP 服务器
 * 校验 sw.js 预缓存文件全部存在且可访问（HTTP 200）。
 *
 * 用法：node tests/smoke.test.mjs
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import {
  BLIND_LEVELS,
  LEVEL_COUNT,
  DEFAULT_BUY_IN,
  DEFAULT_SEATS,
  DEFAULT_MAX_REBUYS,
  DEFAULT_PRIZE_SPLIT,
  STARTING_CHIPS,
  REBUY_CHIPS,
  chipValueTotal,
  chipCountTotal,
} from '../js/config.js';
import {
  settleModeA,
  settleModeB,
  canRebuy,
  toCents,
} from '../js/settlement.js';
import { createStore } from '../js/store.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${msg}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${msg}`);
  }
}

function assertEq(actual, expected, msg) {
  assert(actual === expected, `${msg}（期望 ${expected}，实际 ${actual}）`);
}

/* ------------------------------------------------------------------ */
console.log('\n[1] 默认配置与升盲表：无前注 + 15 级');
/* ------------------------------------------------------------------ */
assertEq(DEFAULT_BUY_IN, 100, '每手买入默认 100 元');
assertEq(DEFAULT_SEATS, 6, '默认 6 人局');
assertEq(DEFAULT_MAX_REBUYS, 2, '默认每人最多重买 2 次');
assertEq(DEFAULT_PRIZE_SPLIT.first, 50, '冠军默认 50%');
assertEq(DEFAULT_PRIZE_SPLIT.second, 20, '亚军默认 20%');
assertEq(DEFAULT_PRIZE_SPLIT.fund, 30, '聚餐基金默认 30%');

const levels = BLIND_LEVELS.filter((e) => !e.isBreak);
assertEq(LEVEL_COUNT, 15, '共 15 个盲注级别');
assertEq(levels.length, 15, 'BLIND_LEVELS 含 15 个级别');

const expectedLevels = [
  [1, 12, 100, 200],
  [2, 12, 200, 400],
  [3, 12, 300, 600],
  [4, 12, 400, 800],
  [5, 12, 500, 1000],
  [6, 12, 1000, 1500],
  [7, 12, 1000, 2000],
  [8, 12, 1500, 3000],
  [9, 12, 2000, 4000],
  [10, 12, 3000, 6000],
  [11, 12, 5000, 10000],
  [12, 12, 8000, 16000],
  [13, 10, 12000, 24000],
  [14, 10, 20000, 40000],
  [15, 10, 30000, 60000],
];
levels.forEach((lvl, i) => {
  const [level, minutes, sb, bb] = expectedLevels[i];
  assert(
    lvl.level === level && lvl.minutes === minutes && lvl.sb === sb && lvl.bb === bb,
    `L${level} ${sb}/${bb} ${minutes} 分钟`,
  );
});

const breaks = BLIND_LEVELS.filter((e) => e.isBreak);
assertEq(breaks.length, 2, '2 个休息段');
assert(breaks[0].afterLevel === 4 && breaks[0].minutes === 8, '休息1 在 L4 后，8 分钟（截止重买 + 回收100换500）');
assert(breaks[1].afterLevel === 8 && breaks[1].minutes === 5, '休息2 在 L8 后，5 分钟（回收500换1000）');

// 结构体中不存在任何前注字段
const anteFields = BLIND_LEVELS.some((e) =>
  ['ante', 'Ante', 'BBA', 'bba', 'bigBlindAnte'].some((k) => Object.prototype.hasOwnProperty.call(e, k)),
);
assert(!anteFields, '升盲表结构不含任何 ante / BBA 字段');

/* ------------------------------------------------------------------ */
console.log('\n[2] 发码：起始 4 色 29 片 = 20,000；重买 = 20,000');
/* ------------------------------------------------------------------ */
assertEq(chipValueTotal(STARTING_CHIPS), 20000, '起始筹码总值 20,000');
assertEq(chipCountTotal(STARTING_CHIPS), 29, '起始筹码 29 片');
assertEq(STARTING_CHIPS.length, 4, '起始筹码 4 种颜色');
assertEq(chipValueTotal(REBUY_CHIPS), 20000, '重买筹码总值 20,000');
assertEq(chipCountTotal(REBUY_CHIPS), 8, '重买筹码 8 片（5,000×3 + 1,000×5）');

/* ------------------------------------------------------------------ */
console.log('\n[3] 模式 A：6/8/9 人标准结算总账守恒');
/* ------------------------------------------------------------------ */
for (const N of [6, 8, 9]) {
  const players = Array.from({ length: N }, (_, i) => ({
    id: `p${i + 1}`,
    name: `玩家${i + 1}`,
    place: i + 1,
    rebuys: i % 3,
  }));
  const r = settleModeA({
    players,
    buyIn: 100,
    prizeSplit: { first: 50, second: 20, fund: 30 },
    rebuyToFund: false,
    hostId: 'p1',
  });
  const total = r.totalPoolCents;
  assertEq(r.netSumCents + r.fundCents, 0, `${N}人：净盈亏合计 + 聚餐基金 = 0`);
  assertEq(r.championCents + r.secondCents + r.fundCents, total, `${N}人：冠军+亚军+基金 = 总池`);
  assertEq(r.championCents, Math.round(total * 0.5), `${N}人：冠军 = 50%`);
  assertEq(r.secondCents, Math.round(total * 0.2), `${N}人：亚军 = 20%`);
  assertEq(r.fundCents, Math.round(total * 0.3), `${N}人：基金 = 30%`);
  assertEq(r.transfers.host.retainedFundCents, r.fundCents, `${N}人：局主留存款 = 30% 聚餐基金`);
}

/* ------------------------------------------------------------------ */
console.log('\n[4] 模式 B：提前收摊 Chip Chop 与 ICM 守恒 + 筹码误差校验');
/* ------------------------------------------------------------------ */
function makeFieldPlayers() {
  return Array.from({ length: 6 }, (_, i) => ({
    id: `p${i + 1}`,
    name: `玩家${i + 1}`,
    rebuys: i === 0 ? 1 : 0,
  }));
}
// 6 人，p1 重买 1 次 → 场上总筹码 = (6+1)*20,000 = 140,000；总池 = 7*100 = 700 元
const fieldChipsOk = [
  { id: 'p1', name: '玩家1', stack: 50000 },
  { id: 'p2', name: '玩家2', stack: 40000 },
  { id: 'p3', name: '玩家3', stack: 20000 },
  { id: 'p4', name: '玩家4', stack: 20000 },
  { id: 'p5', name: '玩家5', stack: 10000 },
];

for (const method of ['chip', 'icm']) {
  const r = settleModeB({
    players: makeFieldPlayers(),
    buyIn: 100,
    prizeSplit: { first: 50, second: 20, fund: 30 },
    rebuyToFund: false,
    hostId: 'p1',
    chips: fieldChipsOk,
    startingStack: 20000,
    method,
  });
  const label = method === 'chip' ? 'Chip Chop' : 'ICM';
  assertEq(r.stackSum, 140000, `${label}：场上筹码合计 140,000`);
  assertEq(r.netSumCents + r.fundCents, 0, `${label}：净盈亏合计 + 聚餐基金 = 0`);
  const shareSum = r.players.reduce((s, p) => s + p.prizeCents, 0);
  assertEq(shareSum, r.distributableCents, `${label}：奖金分配合计 = 可分配 70%`);
  assertEq(r.fundCents, Math.round(r.totalPoolCents * 0.3), `${label}：基金锁定 30%`);
}

// 筹码误差校验：少填 10,000 → 必须报 STACK_MISMATCH
let mismatch = null;
try {
  settleModeB({
    players: makeFieldPlayers(),
    buyIn: 100,
    prizeSplit: { first: 50, second: 20, fund: 30 },
    rebuyToFund: false,
    hostId: 'p1',
    chips: fieldChipsOk.map((c) => (c.id === 'p1' ? { ...c, stack: 40000 } : c)),
    startingStack: 20000,
    method: 'chip',
  });
} catch (e) {
  mismatch = e;
}
assert(mismatch && mismatch.code === 'STACK_MISMATCH', `筹码误差被拦截：STACK_MISMATCH（差额 ${mismatch?.difference ?? '?'}）`);

/* ------------------------------------------------------------------ */
console.log('\n[5] 重买门禁与 Undo');
/* ------------------------------------------------------------------ */
const store = createStore({ persist: false });
store.setPlayers(['A', 'B', 'C', 'D', 'E', 'F']);
const p1 = store.getState().players[0];

let gate = canRebuy(store.getState(), p1.id);
assert(gate.allowed, 'L1 内筹码归零可重买');
let res = store.rebuy(p1.id);
assert(res.ok && store.getState().players[0].rebuys === 1, '第 1 次重买成功');
res = store.rebuy(p1.id);
assert(res.ok && store.getState().players[0].rebuys === 2, '第 2 次重买成功');
res = store.rebuy(p1.id);
assert(!res.ok, '第 3 次重买被拒（每人上限 2 次）');

res = store.undo();
assert(res.ok && store.getState().players[0].rebuys === 1, 'Undo 后重买次数回到 1');

store.eliminate(p1.id);
gate = canRebuy(store.getState(), p1.id);
assert(!gate.allowed, '被淘汰后不能重买');

store.setTimerState({ index: 4 }); // 休息 1
const p2 = store.getState().players[1];
gate = canRebuy(store.getState(), p2.id);
assert(!gate.allowed, '进入休息 1 后重买锁死');

/* ------------------------------------------------------------------ */
console.log('\n[6] sw.js 预缓存文件全部存在 + 本地 HTTP 200 OK');
/* ------------------------------------------------------------------ */
const swSource = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const urlsMatch = swSource.match(/PRECACHE_URLS\s*=\s*\[([\s\S]*?)\]/);
if (!urlsMatch) {
  assert(false, 'sw.js 中找到 PRECACHE_URLS 列表');
} else {
  const urls = [...urlsMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert(urls.length >= 11, `预缓存列表非空（${urls.length} 项）`);

  for (const u of urls) {
    const rel = u === './' ? 'index.html' : u.replace(/^\.\//, '');
    assert(existsSync(join(ROOT, rel)), `文件存在：${u}`);
  }

  const server = createServer((req, res) => {
    let pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (pathname === '/') pathname = '/index.html';
    const abs = join(ROOT, pathname.replace(/^\//, ''));
    if (existsSync(abs) && statSync(abs).isFile()) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(readFileSync(abs));
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const port = server.address().port;
  for (const u of urls) {
    const path = u === './' ? '/' : `/${u.replace(/^\.\//, '')}`;
    const resp = await fetch(`http://127.0.0.1:${port}${path}`);
    assert(resp.status === 200, `HTTP 200 OK：${u}`);
  }
  await new Promise((resolveClose) => server.close(resolveClose));
}

/* ------------------------------------------------------------------ */
console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
