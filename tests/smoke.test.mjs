/**
 * 零依赖冒烟测试：直接 import 源码模块做纯逻辑校验，并起本地 HTTP 服务器
 * 校验 sw.js 预缓存文件全部存在且可访问（HTTP 200）。
 *
 * 用法：node tests/smoke.test.mjs
 */
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, extname } from 'node:path';

import {
  BLIND_LEVELS,
  LEVEL_COUNT,
  DEFAULT_BUY_IN,
  DEFAULT_SEATS,
  DEFAULT_MAX_REBUYS,
  DEFAULT_PRIZE_SPLIT,
  STARTING_CHIPS,
  REBUY_CHIPS,
  HAND_RANKINGS,
  describeStructureEntry,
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
console.log('\n[6] 回归：store 订阅通知、drawButton 撤销栈与 randomizeSeats 静默调用');
/* ------------------------------------------------------------------ */
const subStore = createStore({ persist: false });
subStore.setPlayers(['A', 'B', 'C', 'D', 'E', 'F']);
let notifications = 0;
const unsubscribe = subStore.subscribe(() => { notifications += 1; });
const depthBeforeDraw = subStore.undoDepth;
const drawRes = subStore.drawButton();
assert(drawRes.ok, 'drawButton 成功重抽庄位');
assertEq(notifications, 1, 'drawButton 触发一次订阅通知');
assertEq(subStore.undoDepth, depthBeforeDraw + 1, 'drawButton 压入一条撤销快照');
assert(
  Boolean(subStore.getState().log[0]?.message) && subStore.getState().log[0].message.includes('重抽庄位'),
  'drawButton 写入操作日志',
);

const depthBeforeShuffle = subStore.undoDepth;
notifications = 0;
const shuffleRes = subStore.randomizeSeats();
assert(shuffleRes.ok, 'randomizeSeats 成功排座并抽庄');
assertEq(subStore.undoDepth, depthBeforeShuffle + 1, 'randomizeSeats 只压一条撤销快照（内部 drawButton 静默）');
assertEq(notifications, 1, 'randomizeSeats 只触发一次订阅通知');
const shuffleUndo = subStore.undo();
assertEq(shuffleUndo.label, '随机排座', 'randomizeSeats 的撤销标签为随机排座');
const drawUndo = subStore.undo();
assertEq(drawUndo.label, '重抽庄位', 'drawButton 单独压入的撤销标签为重抽庄位');
unsubscribe();

/* ------------------------------------------------------------------ */
console.log('\n[6b] 回归：撤销玩家/重买/排座不覆盖实时盲注计时器');
/* ------------------------------------------------------------------ */
const timerStore = createStore({ persist: false });
timerStore.setPlayers(['A', 'B', 'C', 'D', 'E', 'F']);
timerStore.setTimerState({
  index: 3,
  remainingMs: 123456,
  running: true,
  targetEndTime: 1700000000000,
});
const liveTimerRef = timerStore.getState().timer;
const liveTimerExpected = { index: 3, remainingMs: 123456, running: true, targetEndTime: 1700000000000 };

function assertLiveTimer(label) {
  const current = timerStore.getState().timer;
  assert(
    current === liveTimerRef
      && current.index === liveTimerExpected.index
      && current.remainingMs === liveTimerExpected.remainingMs
      && current.running === liveTimerExpected.running
      && current.targetEndTime === liveTimerExpected.targetEndTime,
    `${label}：撤销不覆盖或重置实时 state.timer`,
  );
}

const addedPlayer = timerStore.addPlayer('G');
assert(addedPlayer.ok, '添加玩家成功');
assert(timerStore.undo().ok, '撤销添加玩家成功');
assertLiveTimer('玩家操作');

const rebuyTarget = timerStore.getState().players[0];
assert(timerStore.rebuy(rebuyTarget.id).ok, '重买成功');
assert(timerStore.undo().ok, '撤销重买成功');
assertLiveTimer('重买操作');

assert(timerStore.randomizeSeats().ok, '随机排座成功');
assert(timerStore.undo().ok, '撤销随机排座成功');
assertLiveTimer('排座操作');

/* ------------------------------------------------------------------ */
console.log('\n[7] 回归：app.js 订阅状态 + init() 中 makeTimer() 先于 renderAll()');
/* ------------------------------------------------------------------ */
const appSource = readFileSync(join(ROOT, 'js/app.js'), 'utf8');
assert(/store\.subscribe\s*\(/.test(appSource), 'js/app.js 调用 store.subscribe 订阅状态变化');
const initMatch = appSource.match(/function\s+init\s*\(\s*\)\s*\{([\s\S]*?)\n\}/);
assert(Boolean(initMatch), 'js/app.js 中可定位 init()');
if (initMatch) {
  const initBody = initMatch[1];
  const makeIdx = initBody.indexOf('makeTimer()');
  const renderIdx = initBody.indexOf('renderAll()');
  assert(makeIdx >= 0 && renderIdx >= 0 && makeIdx < renderIdx, 'init() 中 makeTimer() 先于 renderAll()');
}

/* ------------------------------------------------------------------ */
console.log('\n[8] 回归：#timerPanel 不被 .panel 误伤，#panelsShell .panel 与 activateTab');
/* ------------------------------------------------------------------ */
const htmlSource = readFileSync(join(ROOT, 'index.html'), 'utf8');
const cssSource = readFileSync(join(ROOT, 'css/style.css'), 'utf8');
const timerTagMatch = htmlSource.match(/<section[^>]*id="timerPanel"[^>]*>/);
assert(Boolean(timerTagMatch), 'index.html 含 #timerPanel');
if (timerTagMatch) {
  const classMatch = timerTagMatch[0].match(/class="([^"]*)"/);
  const classList = classMatch ? classMatch[1].trim().split(/\s+/).filter(Boolean) : [];
  assert(!classList.includes('panel'), '#timerPanel 不含 panel 类');
  assert(classList.includes('timer-panel'), '#timerPanel 保留 timer-panel 类');
}
assert(cssSource.includes('#panelsShell .panel'), 'css/style.css 使用 #panelsShell .panel 限定抽屉面板');

function findUnqualifiedPanelSelectors(css) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const bad = [];
  const ruleRe = /([^{}]+)\{/g;
  let match;
  while ((match = ruleRe.exec(stripped))) {
    for (const raw of match[1].split(',')) {
      const selector = raw.trim();
      const hasPanelClass = /(^|[^-\w])\.panel(?![-\w])/.test(selector);
      const scoped = /(?:#panelsShell|\.panels-shell)\s+\.panel/.test(selector);
      if (hasPanelClass && !scoped) bad.push(selector);
    }
  }
  return bad;
}
const badPanelSelectors = findUnqualifiedPanelSelectors(cssSource);
assertEq(badPanelSelectors.length, 0, `css/style.css 无未限定的 .panel 选择器${badPanelSelectors.length ? `（${badPanelSelectors.join(' | ')}）` : ''}`);
assert(
  (appSource.match(/querySelectorAll\('#panelsShell \.panel'\)/g) || []).length >= 2,
  'app.js 的 openPanel / activateTab 均限定 #panelsShell .panel',
);
assert(!/querySelector(?:All)?\(\s*['"]\.panel(?:['"]|\.)/.test(appSource), 'app.js 无未限定的 .panel 查询');
const activateMatch = appSource.match(/function\s+activateTab\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/);
assert(Boolean(activateMatch), 'app.js 中可定位 activateTab()');
if (activateMatch) {
  assert(
    activateMatch[1].includes('#panelsShell .panel') && /classList\.toggle\(\s*['"]is-active['"]/.test(activateMatch[1]),
    'activateTab 同步切换 #panelsShell .panel 的 .is-active',
  );
}
assert(
  /body\[data-tab="timer"\]\s+#panelsShell\s+\.panel/.test(cssSource),
  '手机端 body[data-tab=timer] 只隐藏 #panelsShell .panel',
);

/* ------------------------------------------------------------------ */
console.log('\n[9] 回归：HAND_RANKINGS 10 级牌型示例合法且文案花色一致');
/* ------------------------------------------------------------------ */
const VALID_SUITS = ['♠', '♥', '♦', '♣'];
const SUIT_WORDS = { 黑桃: '♠', 红桃: '♥', 红心: '♥', 方块: '♦', 方片: '♦', 梅花: '♣', 草花: '♣' };
const FLUSH_KEYS = new Set(['royal', 'straight-flush', 'flush']);
assertEq(HAND_RANKINGS.length, 10, 'HAND_RANKINGS 共 10 级');
for (const hand of HAND_RANKINGS) {
  const shapeOk = Array.isArray(hand.ranks) && hand.ranks.length === 5
    && Array.isArray(hand.suits) && hand.suits.length === 5;
  assert(shapeOk, `${hand.name}：5 张牌 ranks/suits 一一对应`);
  if (!shapeOk) continue;
  assert(hand.suits.every((suit) => VALID_SUITS.includes(suit)), `${hand.name}：5 张牌花色合法`);
  const cards = hand.ranks.map((rank, i) => `${rank}${hand.suits[i]}`);
  assertEq(new Set(cards).size, 5, `${hand.name}：5 张牌无重复（${cards.join(' ')}）`);
  const sameSuit = new Set(hand.suits).size === 1;
  if (FLUSH_KEYS.has(hand.key)) assert(sameSuit, `${hand.name}：5 张同花`);
  else assert(!sameSuit, `${hand.name}：非合花牌型不出现 5 张同花`);

  const suitsByRank = new Map();
  hand.ranks.forEach((rank, i) => {
    if (!suitsByRank.has(rank)) suitsByRank.set(rank, []);
    suitsByRank.get(rank).push(hand.suits[i]);
  });
  for (const [rank, suits] of suitsByRank) {
    if (suits.length > 1) {
      assert(new Set(suits).size === suits.length, `${hand.name}：同点数 ${rank} 的花色各不相同`);
    }
  }
  for (const [word, symbol] of Object.entries(SUIT_WORDS)) {
    if (hand.desc.includes(word)) {
      assert(hand.suits.every((suit) => suit === symbol), `${hand.name}：文案花色「${word}」与渲染花色一致`);
    }
  }
}

/* ------------------------------------------------------------------ */
console.log('\n[10] 回归：模式 B 提前收摊拦截「仅 1 人筹码 > 0」');
/* ------------------------------------------------------------------ */
let oneLeftError = null;
try {
  settleModeB({
    players: makeFieldPlayers(),
    buyIn: 100,
    prizeSplit: { first: 50, second: 20, fund: 30 },
    rebuyToFund: false,
    hostId: 'p1',
    chips: [
      { id: 'p1', name: '玩家1', stack: 140000 },
      { id: 'p2', name: '玩家2', stack: 0 },
      { id: 'p3', name: '玩家3', stack: 0 },
      { id: 'p4', name: '玩家4', stack: 0 },
      { id: 'p5', name: '玩家5', stack: 0 },
      { id: 'p6', name: '玩家6', stack: 0 },
    ],
    startingStack: 20000,
    method: 'chip',
  });
} catch (e) {
  oneLeftError = e;
}
assert(
  Boolean(oneLeftError)
    && oneLeftError.message.includes('至少需要 2 名玩家剩余筹码大于 0')
    && oneLeftError.message.includes('模式 A'),
  `仅 1 人筹码 > 0 被明确拦截：${oneLeftError?.message ?? '未抛错'}`,
);

/* ------------------------------------------------------------------ */
console.log('\n[11] 回归：休息 1/2 文案区分、单位筹码、比例动态渲染与 step=0.01');
/* ------------------------------------------------------------------ */
const break1 = describeStructureEntry(BLIND_LEVELS.find((entry) => entry.isBreak && entry.afterLevel === 4));
const break2 = describeStructureEntry(BLIND_LEVELS.find((entry) => entry.isBreak && entry.afterLevel === 8));
assert(break1.subtitle.includes('换码（回收 100 换 500）· 重买截止'), '休息 1 文案含换码（回收 100 换 500）与重买截止');
assert(
  break2.subtitle.includes('换码（回收 500 换 1000）') && !break2.subtitle.includes('重买截止'),
  '休息 2 文案只含换码（回收 500 换 1000），不再提重买截止',
);
assert(appSource.includes('单位：筹码 · 全程无前注'), 'app.js 盲注单位改为筹码');
assert(htmlSource.includes('单位：筹码 · 全程无前注'), 'index.html 盲注单位改为筹码');
assert(!htmlSource.includes('冠军 50%') && !htmlSource.includes('亚军 20%') && !htmlSource.includes('聚餐基金 30%'),
  'index.html 奖金比例标签不再写死 50% / 20% / 30%');
assert(
  /renderPrizeCopy/.test(appSource)
    && /formatSplitPercent/.test(appSource)
    && /settings\.rebuyToFund|rebuyToFund/.test(appSource)
    && appSource.includes('modeADesc')
    && appSource.includes('modeBDesc'),
  'app.js 按当前 prizeSplit 与 rebuyToFund 动态渲染奖金文案',
);
const splitSteps = htmlSource.match(/id="setSplit(?:First|Second|Fund)"[^>]*step="0\.01"/g) || [];
assertEq(splitSteps.length, 3, '设置弹窗三项比例输入框 step 为 0.01');

/* ------------------------------------------------------------------ */
console.log('\n[12] 回归：离线单文件普通 IIFE + 全仓无旧单位文案残留');
/* ------------------------------------------------------------------ */
const offlinePath = join(ROOT, 'poker-sng-offline.html');
assert(existsSync(offlinePath), '根目录存在 poker-sng-offline.html');
const offlineHtml = existsSync(offlinePath) ? readFileSync(offlinePath, 'utf8') : '';
assert(offlineHtml && !offlineHtml.includes('<script type="module"'), '离线单文件不含 <script type="module">');
assert(!/type=["']module["']/.test(offlineHtml), '离线单文件没有任何 type=module 脚本');
assert(
  /<script>\s*\(function\(\)\{\s*'use strict';/.test(offlineHtml),
  '离线单文件使用普通 <script> IIFE（含 use strict）',
);
assert(/window\.__OFFLINE_SINGLE__\s*=\s*true/.test(offlineHtml), '离线单文件设置 __OFFLINE_SINGLE__ 标记');
assert(/\}\)\(\);\r?\n<\/script>/.test(offlineHtml), '离线单文件 IIFE 正确收尾');

const RESIDUAL = ['单位：元', '·', '全程无前注'].join(' ');
const TEXT_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.md', '.webmanifest', '.svg']);
const residualHits = [];
function scanResidual(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) scanResidual(abs);
    else if (TEXT_EXTS.has(extname(entry.name))) {
      if (readFileSync(abs, 'utf8').includes(RESIDUAL)) residualHits.push(abs.slice(ROOT.length + 1));
    }
  }
}
scanResidual(ROOT);
assertEq(residualHits.length, 0, `全仓无「${RESIDUAL}」残留${residualHits.length ? `（${residualHits.join(', ')}）` : ''}`);

/* ------------------------------------------------------------------ */
console.log('\n[13] sw.js 预缓存文件全部存在 + 本地 HTTP 200 OK');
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
