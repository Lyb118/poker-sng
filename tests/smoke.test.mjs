/**
 * 零依赖冒烟测试：直接 import 源码模块做纯逻辑校验，并起本地 HTTP 服务器
 * 校验 sw.js 预缓存文件全部存在且可访问（HTTP 200）。
 *
 * 用法：node tests/smoke.test.mjs
 */
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { createContext, runInContext } from 'node:vm';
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
  ONLINE_APP_URL,
  SYNC_ENDPOINT,
  SYNC_API_KEY,
} from '../js/config.js';
import {
  settleModeA,
  settleModeB,
  canRebuy,
  toCents,
} from '../js/settlement.js';
import { createStore } from '../js/store.js';
import { encodeQrMatrix, renderQrSvg } from '../js/qrcode.js';
import {
  ROOM_CODE_ALPHABET,
  buildTournamentResetSyncMeta,
  buildJoinPrefixFilter,
  buildJoinRowId,
  buildRoomRowId,
  buildRoomSnapshot,
  computeClockSample,
  computeGuestRemainingMs,
  computeServerTargetEndMs,
  generateClientId,
  generateRoomCode,
  isValidRoomCode,
  mergeClockOffset,
  normalizeRoomCode,
  reconcileJoinRequests,
  sanitizeNickname,
  sanitizeRemoteRoomPayload,
  sanitizeSyncMeta,
} from '../js/sync.js';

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
console.log('\n[14] QR 编码器：ISO/IEC 18004 Byte 模式与静区渲染');
/* ------------------------------------------------------------------ */
const v2RoomLink = 'https://lyb118.github.io/poker-sng/?room=K7M9P2';
assertEq(Buffer.byteLength(v2RoomLink, 'utf8'), 47, '房间链接为 47 字节');
const v2QrRoom = encodeQrMatrix(v2RoomLink);
assertEq(v2QrRoom.version, 4, '47 字节房间链接自动命中 Version 4');
assertEq(v2QrRoom.size, 33, 'Version 4 矩阵为 33×33');
assertEq(v2QrRoom.ecLevel, 'M', '默认纠错级别为 Level M');
assert(v2QrRoom.mask >= 0 && v2QrRoom.mask <= 7, `掩码在 0..7 内（mask=${v2QrRoom.mask}）`);
assertEq(v2QrRoom.modules.length, 33, '模块矩阵行数 33');
assertEq(v2QrRoom.modules[0].length, 33, '模块矩阵列数 33');

const v2QrHome = encodeQrMatrix('https://lyb118.github.io/poker-sng/');
assertEq(Buffer.byteLength('https://lyb118.github.io/poker-sng/', 'utf8'), 35, '首页链接为 35 字节');
assertEq(v2QrHome.version, 3, '35 字节首页链接命中 Version 3');
assertEq(v2QrHome.size, 29, 'Version 3 矩阵为 29×29');
assertEq(v2QrHome.ecLevel, 'M', '首页链接默认 Level M');

function v2ExpectedFinderDark(dr, dc) {
  return dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
}
function v2CheckFinder(matrix, top, left) {
  const size = matrix.size;
  for (let dr = 0; dr < 7; dr += 1) {
    for (let dc = 0; dc < 7; dc += 1) {
      if (top + dr >= size || left + dc >= size) return false;
      if (matrix.modules[top + dr][left + dc] !== v2ExpectedFinderDark(dr, dc)) return false;
    }
  }
  return true;
}
for (const [label, matrix] of [['V4', v2QrRoom], ['V3', v2QrHome]]) {
  const size = matrix.size;
  assert(v2CheckFinder(matrix, 0, 0), `${label}：左上 7×7 定位符精确`);
  assert(v2CheckFinder(matrix, 0, size - 7), `${label}：右上 7×7 定位符精确`);
  assert(v2CheckFinder(matrix, size - 7, 0), `${label}：左下 7×7 定位符精确`);
  let sepOk = true;
  for (let i = 0; i <= 7; i += 1) {
    if (matrix.modules[7][i]) sepOk = false;
    if (matrix.modules[i][7]) sepOk = false;
    if (matrix.modules[7][size - 1 - i]) sepOk = false;
    if (matrix.modules[i][size - 8]) sepOk = false;
    if (matrix.modules[size - 8][i]) sepOk = false;
    if (matrix.modules[size - 1 - i][7]) sepOk = false;
  }
  assert(sepOk, `${label}：三处定位符分隔符全为浅色`);
  let timingOk = true;
  for (let i = 8; i < size - 8; i += 1) {
    if (matrix.modules[6][i] !== (i % 2 === 0)) timingOk = false;
    if (matrix.modules[i][6] !== (i % 2 === 0)) timingOk = false;
  }
  assert(timingOk, `${label}：第 6 行/列时序线黑白交替精确`);
  assertEq(matrix.modules[size - 8][8], true, `${label}：固定黑点（4*version+9, 8）为深色`);
  let fmtFirst = 0;
  let fmtSecond = 0;
  const bitAt = (r, c) => (matrix.modules[r][c] ? 1 : 0);
  for (let i = 0; i <= 5; i += 1) if (bitAt(i, 8)) fmtFirst |= 1 << i;
  if (bitAt(7, 8)) fmtFirst |= 1 << 6;
  if (bitAt(8, 8)) fmtFirst |= 1 << 7;
  if (bitAt(8, 7)) fmtFirst |= 1 << 8;
  for (let i = 9; i < 15; i += 1) if (bitAt(8, 14 - i)) fmtFirst |= 1 << i;
  for (let i = 0; i < 8; i += 1) if (bitAt(8, size - 1 - i)) fmtSecond |= 1 << i;
  for (let i = 8; i < 15; i += 1) if (bitAt(size - 15 + i, 8)) fmtSecond |= 1 << i;
  assertEq(fmtFirst, fmtSecond, `${label}：两处 15 位格式信息副本一致`);
  const unmaskedFormat = fmtFirst ^ 0x5412;
  let bchRem = unmaskedFormat;
  for (let i = 14; i >= 10; i -= 1) {
    if (bchRem & (1 << i)) bchRem ^= 0x537 << (i - 10);
  }
  assertEq(bchRem, 0, `${label}：格式信息通过 BCH(15,5) 校验`);
  assertEq((unmaskedFormat >> 13) & 0x3, 0, `${label}：格式信息纠错位为 Level M(00)`);
  assertEq((unmaskedFormat >> 10) & 0x7, matrix.mask, `${label}：格式信息掩码位与所选掩码一致`);
  let dark = 0;
  for (const row of matrix.modules) for (const cell of row) if (cell) dark += 1;
  const darkPct = (dark * 100) / (size * size);
  assert(darkPct > 35 && darkPct < 65, `${label}：深色模块占比健康（${darkPct.toFixed(1)}%）`);
}
assertEq(v2QrRoom.modules[26][26], true, 'V4 校正图案中心 (26,26) 为深色');
assertEq(v2QrRoom.modules[25][26], false, 'V4 校正图案内环为浅色');
assertEq(v2QrRoom.modules[24][26], true, 'V4 校正图案外框为深色');

const v2SvgRoom = renderQrSvg(v2RoomLink);
assert(v2SvgRoom.includes('viewBox="0 0 41 41"'), 'V4 SVG 含 4 模块静区后的 viewBox 0 0 41 41');
assert(v2SvgRoom.includes('fill="#ffffff"') && /<rect[^>]*width="41"/.test(v2SvgRoom), 'SVG 含纯白底板 #ffffff');
assert(v2SvgRoom.includes('fill="#000000"') && v2SvgRoom.includes('shape-rendering="crispEdges"'), 'SVG 含黑色模块 path 与 crispEdges');
assertEq((v2SvgRoom.match(/<path\b/g) || []).length, 1, 'SVG 仅使用单个 <path> 绘制模块');
const v2PathD = v2SvgRoom.match(/<path[^>]*d="([^"]*)"/)?.[1] || '';
const v2PathStarts = [...v2PathD.matchAll(/M(\d+) (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
assert(v2PathStarts.length > 0, 'SVG path 含模块坐标');
assert(
  v2PathStarts.length > 0 && v2PathStarts.every(([x, y]) => x >= 4 && y >= 4 && x <= 36 && y <= 36),
  '二维码模块整体位于 4 模块纯白静区内部',
);
const v2SvgHome = renderQrSvg('https://lyb118.github.io/poker-sng/');
assert(v2SvgHome.includes('viewBox="0 0 37 37"'), 'V3 首页二维码 SVG viewBox 0 0 37 37（29+8 静区）');
const v2QrLong = encodeQrMatrix('A'.repeat(120));
assertEq(v2QrLong.ecLevel, 'L', '120 字节长串自动兜底 Level L');
assertEq(v2QrLong.version, 6, '120 字节兜底命中 Version 6-L');
let v2QrOverflow = null;
try {
  encodeQrMatrix('A'.repeat(135));
} catch (e) {
  v2QrOverflow = e;
}
assert(Boolean(v2QrOverflow), '超出 Version 6-L 容量时明确抛错');

/* ------------------------------------------------------------------ */
console.log('\n[15] 房间码、客户端 ID、行键与昵称安全校验');
/* ------------------------------------------------------------------ */
const v2Allowed = new Set(ROOM_CODE_ALPHABET.split(''));
assertEq(ROOM_CODE_ALPHABET.length, 32, '房间码字符集 32 个');
assert(!/[01IO]/.test(ROOM_CODE_ALPHABET), '字符集剔除 0/O/1/I');
let v2CodesOk = true;
let v2ClientIdsOk = true;
let v2RowKeysOk = true;
let v2PrefixOk = true;
for (let i = 0; i < 200; i += 1) {
  const code = generateRoomCode();
  if (!/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/.test(code)) v2CodesOk = false;
  if ([...code].some((ch) => !v2Allowed.has(ch))) v2CodesOk = false;
  const cid = generateClientId();
  if (!/^c[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{9}$/.test(cid)) v2ClientIdsOk = false;
  const roomRow = buildRoomRowId(code);
  const joinRow = buildJoinRowId(code, cid);
  const prefix = buildJoinPrefixFilter(code);
  if (roomRow.includes('_') || roomRow.includes('%') || joinRow.includes('_') || joinRow.includes('%')) v2RowKeysOk = false;
  if (prefix.includes('_') || prefix.includes('%') || !prefix.startsWith(`psng:join:${code}:`)) v2PrefixOk = false;
}
assert(v2CodesOk, '200 次房间码生成均属 32 字符无歧义集（无 0/O/1/I）');
assert(v2ClientIdsOk, '200 次客户端 ID 均为 c + 9 位无歧义字符');
assert(v2RowKeysOk, '房间主行键与报名行键均不含 _ 或 % 通配符');
assert(v2PrefixOk, '报名前缀 LIKE 过滤器无 _ 或 % 通配符');
assert(isValidRoomCode('K7M9P2'), '合法房间码校验通过');
assert(!isValidRoomCode('K7M9P0') && !isValidRoomCode('K7M9P_') && !isValidRoomCode('K7M9P'), '非法房间码（含 0/下划线/长度不足）被拒绝');
assertEq(normalizeRoomCode(' k7m9p2 '), 'K7M9P2', 'normalizeRoomCode 去空白并转大写');
assertEq(normalizeRoomCode('O0I1__'), '', '含歧义字符/通配符的房间码归一化为空');
assert(SYNC_ENDPOINT.includes('/rest/v1/trip_sync'), 'SYNC_ENDPOINT 指向现有 trip_sync 表');
assert(SYNC_API_KEY.startsWith('sb_publishable_'), 'SYNC_API_KEY 为新版 Publishable Key（不打印密钥）');
assertEq(ONLINE_APP_URL, 'https://lyb118.github.io/poker-sng/', 'ONLINE_APP_URL 固定为 GitHub Pages 入口');
const v2SanitizedNick = sanitizeNickname(' 阿\n强\t测试\u0000\u001f1234567890  ');
assertEq(v2SanitizedNick, '阿强测试12345678', 'sanitizeNickname 剥离控制字符并限长 12 字');
assert(!/[\u0000-\u001f\u007f-\u009f]/.test(v2SanitizedNick), '昵称中不含控制字符');
assertEq(sanitizeNickname('   '), '', '全空白昵称清洗为空');
assertEq(sanitizeNickname('abcdefghijklmnop'), 'abcdefghijkl', '英文昵称限长 12 字符');

/* ------------------------------------------------------------------ */
console.log('\n[16] 跨设备零漂移时钟校准');
/* ------------------------------------------------------------------ */
const v2ServerS0 = 1798530000250;
const v2HostDelta = 45000;
const v2GuestDelta = -20000;
const v2HostT0 = (v2ServerS0 - 40) + v2HostDelta;
const v2HostT1 = v2ServerS0 + v2HostDelta;
const v2HostSample = computeClockSample({
  dateHeaderMs: Math.floor(v2ServerS0 / 1000) * 1000,
  t0: v2HostT0,
  t1: v2HostT1,
  calibrated: false,
});
assert(v2HostSample.ok, '局主端从 Date 响应头得到有效偏移样本');
const v2HostOffset = mergeClockOffset(null, v2HostSample.offsetMs);
assert(Math.abs(v2HostOffset - (-v2HostDelta)) <= 700, `局主偏移 Δ≈-45s（实际 ${Math.round(v2HostOffset)}ms）`);
const v2TargetServerEnd = v2ServerS0 + 600000;
const v2HostLocalTarget = v2TargetServerEnd + v2HostDelta;
const v2ServerTargetEndMs = computeServerTargetEndMs(v2HostLocalTarget, v2HostOffset);
assert(
  Math.abs(v2ServerTargetEndMs - v2TargetServerEnd) <= 700,
  '局主上传的 serverTargetEndMs 已还原到服务器时间轴',
);
const v2GuestPollAt = v2ServerS0 + 300000; // 局主静默 5 分钟后观众重新校准
const v2GuestT0 = (v2GuestPollAt - 30) + v2GuestDelta;
const v2GuestT1 = v2GuestPollAt + v2GuestDelta;
const v2GuestSample = computeClockSample({
  dateHeaderMs: Math.floor(v2GuestPollAt / 1000) * 1000,
  t0: v2GuestT0,
  t1: v2GuestT1,
  calibrated: false,
});
assert(v2GuestSample.ok, '观众端从最新 Date 响应头得到有效偏移样本');
const v2GuestOffset = mergeClockOffset(null, v2GuestSample.offsetMs);
assert(Math.abs(v2GuestOffset - (-v2GuestDelta)) <= 700, `观众偏移 Δ≈+20s（实际 ${Math.round(v2GuestOffset)}ms）`);
const v2GuestNowLocal = v2GuestPollAt + v2GuestDelta;
const v2GuestRemaining = computeGuestRemainingMs({
  serverTargetEndMs: v2ServerTargetEndMs,
  guestOffsetMs: v2GuestOffset,
  nowMs: v2GuestNowLocal,
});
const v2TrueRemaining = v2TargetServerEnd - v2GuestPollAt;
assert(
  Number.isFinite(v2GuestRemaining) && Math.abs(v2GuestRemaining - v2TrueRemaining) <= 1000,
  `局主快 +45s、观众慢 -20s 且静默 5 分钟后剩余误差 ≤1000ms（误差 ${Math.round(v2GuestRemaining - v2TrueRemaining)}ms）`,
);
assertEq(mergeClockOffset(null, 1234), 1234, '首次偏移直接采纳');
assertEq(mergeClockOffset(100, 100), 100, '相同样本保持平滑');
assertEq(mergeClockOffset(0, 1000), 300, '低通平滑按 0.7/0.3 收敛');
assertEq(mergeClockOffset(100, 6000), 6000, '偏差 >5s 直接重置偏移');
const v2NoDateSample = computeClockSample({ dateHeader: null, t0: 1000, t1: 1010, calibrated: false });
assert(!v2NoDateSample.ok && v2NoDateSample.offsetMs === null && v2NoDateSample.reason === 'missing-date', '缺少 Date 头返回降级结果');
const v2SlowSample = computeClockSample({ dateHeaderMs: 1000000, t0: 0, t1: 5000, calibrated: true });
assert(!v2SlowSample.ok && v2SlowSample.reason === 'rtt-too-high', '已校准后 RTT>4s 样本被丢弃');
const v2FallbackRemaining = computeGuestRemainingMs({
  serverTargetEndMs: null,
  snapshotRemainingMs: 100000,
  serverSnapshotAtMs: v2GuestPollAt,
  guestOffsetMs: v2GuestOffset,
  nowMs: v2GuestNowLocal,
  running: true,
});
assert(Number.isFinite(v2FallbackRemaining) && Math.abs(v2FallbackRemaining - 100000) <= 1000, '无 serverTargetEndMs 时按 remainingMs 安全降级');
const v2NoNaN = computeGuestRemainingMs({ serverTargetEndMs: NaN, snapshotRemainingMs: NaN, guestOffsetMs: NaN, nowMs: NaN, running: true });
assert(Number.isFinite(v2NoNaN) && v2NoNaN >= 0, '极端缺头/非法数值降级无 NaN');

/* ------------------------------------------------------------------ */
console.log('\n[17] 并发报名幂等合并、满座/锁定拒绝与防被踢死循环');
/* ------------------------------------------------------------------ */
const v2SyncCode = 'K7M9P2';
const v2JoinStore = createStore({ persist: false });
v2JoinStore.setPlayers(['局主', '现有选手']);
const v2BaseState = v2JoinStore.getState();
const v2Now = Date.now();
const v2Row = (clientId, joinSeq, nickname, requestedAt, updatedAt = v2Now) => ({
  room_id: buildJoinRowId(v2SyncCode, clientId),
  payload: { v: 2, type: 'join', roomCode: v2SyncCode, clientId, nickname, joinSeq, requestedAt },
  updated_at: new Date(updatedAt).toISOString(),
});
const v2C1 = 'c222222222';
const v2C2 = 'c333333333';
const v2C3 = 'c444444444';
const v2C4 = 'c555555555';
const v2ConcurrentRows = [
  v2Row(v2C1, 1, '阿强', v2Now - 300),
  v2Row(v2C2, 1, '阿强', v2Now - 200),
  v2Row(v2C3, 1, '阿珍', v2Now - 100),
];
const v2Rec1 = reconcileJoinRequests({
  state: v2BaseState,
  syncMeta: { processedJoins: {}, kickedClients: {} },
  joinRows: v2ConcurrentRows,
  roomCode: v2SyncCode,
  nowMs: v2Now,
});
assert(v2Rec1.stateChanged, '3 人并发报名合并产生状态变更');
assertEq(v2Rec1.state.players.length, 5, '3 人并发报名全部入座（2+3=5）');
const v2Names = v2Rec1.state.players.map((p) => p.name);
assert(v2Names.includes('阿强') && v2Names.includes('阿强 (2)') && v2Names.includes('阿珍'), `重名自动避让为 阿强 (2)（${v2Names.join('、')}）`);
assertEq(v2Rec1.decisions.filter((d) => d.outcome === 'seated').length, 3, '3 条报名判定为 seated');
for (const cid of [v2C1, v2C2, v2C3]) {
  const joined = v2Rec1.state.players.find((p) => p.clientId === cid);
  assert(Boolean(joined) && joined.source === 'qr', `${cid} 入座玩家记录 clientId 与 source=qr`);
  assert(v2Rec1.syncMeta.processedJoins[cid]?.lastSeq === 1 && v2Rec1.syncMeta.processedJoins[cid]?.outcome === 'seated', `${cid} 写入 processedJoins`);
}
assert(v2Rec1.state.log.some((entry) => entry.message.includes('（扫码）')), '扫码入座写入操作日志');
const v2Seats = v2Rec1.state.players.map((p) => p.seat);
assertEq(v2Seats.length, new Set(v2Seats).size, '入座座位号不重复');

const v2RecReplay = reconcileJoinRequests({
  state: v2Rec1.state,
  syncMeta: v2Rec1.syncMeta,
  joinRows: v2ConcurrentRows,
  roomCode: v2SyncCode,
  nowMs: v2Now + 10,
});
assert(!v2RecReplay.changed && !v2RecReplay.stateChanged, '重复重放报名行完全幂等不产生变更');
assertEq(v2RecReplay.state.players.length, 5, '重复重放不重复加人');
assert(v2RecReplay.decisions.every((d) => d.outcome === 'duplicate' && d.reason === 'ALREADY_PROCESSED'), '重复重放全部判定为 duplicate');

const v2Locked = reconcileJoinRequests({
  state: v2BaseState,
  syncMeta: { processedJoins: {}, kickedClients: {} },
  joinRows: [v2Row(v2C4, 1, '迟到选手', v2Now)],
  roomCode: v2SyncCode,
  nowMs: v2Now,
  joinOpen: false,
});
assert(!v2Locked.stateChanged && v2Locked.state.players.length === 2, 'joinOpen=false 时拒绝新入座');
assertEq(v2Locked.decisions[0]?.reason, 'JOIN_LOCKED', '锁定报名拒绝码 JOIN_LOCKED');
assertEq(v2Locked.syncMeta.processedJoins[v2C4]?.outcome, 'rejected', '锁定拒绝写入 processedJoins 供手机端展示');
const v2Full = reconcileJoinRequests({
  state: v2BaseState,
  syncMeta: { processedJoins: {}, kickedClients: {} },
  joinRows: [v2Row(v2C4, 1, '迟到选手', v2Now)],
  roomCode: v2SyncCode,
  nowMs: v2Now,
  joinOpen: true,
  maxPlayers: 2,
});
assert(!v2Full.stateChanged && v2Full.state.players.length === 2, '满座时拒绝新入座');
assertEq(v2Full.decisions[0]?.reason, 'ROOM_FULL', '满座拒绝码 ROOM_FULL');

const v2RenameRow = v2Row(v2C3, 2, '阿珍改名', v2Now + 50, v2Now + 50);
const v2RecRename = reconcileJoinRequests({
  state: v2Rec1.state,
  syncMeta: v2Rec1.syncMeta,
  joinRows: [v2RenameRow],
  roomCode: v2SyncCode,
  nowMs: v2Now + 50,
});
assert(v2RecRename.stateChanged, '已入座手机自助改名产生状态变更');
assertEq(v2RecRename.state.players.find((p) => p.clientId === v2C3)?.name, '阿珍改名', '自助改名生效');
assertEq(v2RecRename.syncMeta.processedJoins[v2C3]?.outcome, 'renamed', '改名为 processedJoins 记录 renamed');

const v2KickState = {
  ...v2Rec1.state,
  players: v2Rec1.state.players.filter((p) => p.clientId !== v2C1),
};
const v2KickMeta = JSON.parse(JSON.stringify(v2Rec1.syncMeta));
v2KickMeta.kickedClients[v2C1] = {
  minJoinSeq: v2Rec1.syncMeta.processedJoins[v2C1].lastSeq + 1,
  kickedAt: v2Now + 100,
  reason: 'kicked',
};
assertEq(v2KickMeta.kickedClients[v2C1].minJoinSeq, 2, '被踢记录 minJoinSeq = lastSeq + 1');
const v2Blocked = reconcileJoinRequests({
  state: v2KickState,
  syncMeta: v2KickMeta,
  joinRows: [v2ConcurrentRows[0]],
  roomCode: v2SyncCode,
  nowMs: v2Now + 100,
});
assert(!v2Blocked.stateChanged && !v2Blocked.state.players.some((p) => p.clientId === v2C1), '局主踢出后旧 joinSeq 绝不自动重入');
assertEq(v2Blocked.decisions[0]?.reason, 'KICKED', '旧 joinSeq 判定 blocked/KICKED');
assertEq(v2Blocked.decisions[0]?.outcome, 'blocked', '被踢旧行 outcome 为 blocked');
const v2RejoinRow = v2Row(v2C1, 2, '阿强', v2Now + 150, v2Now + 150);
const v2Rejoined = reconcileJoinRequests({
  state: v2KickState,
  syncMeta: v2KickMeta,
  joinRows: [v2ConcurrentRows[0], v2RejoinRow],
  roomCode: v2SyncCode,
  nowMs: v2Now + 150,
});
assert(v2Rejoined.stateChanged && v2Rejoined.state.players.some((p) => p.clientId === v2C1), '手动递增 joinSeq 后可重新申请入座');
assertEq(v2Rejoined.decisions.filter((d) => d.outcome === 'seated').length, 1, '重新申请只入座一次');
assertEq(v2Rejoined.syncMeta.processedJoins[v2C1].lastSeq, 2, '重新入座后 processedJoins 更新为 joinSeq 2');

const v2StoreRename = createStore({ persist: false });
v2StoreRename.setPlayers(['A', 'B', 'C']);
const v2RenameRes = v2StoreRename.renamePlayer('p1', 'B');
assert(v2RenameRes.ok && v2RenameRes.name === 'B (2)', 'store.renamePlayer 重名自动避让为 B (2)');
assertEq(v2StoreRename.getState().players.find((p) => p.id === 'p1')?.name, 'B (2)', '改名写入 state.players');
assert(v2StoreRename.undo().ok, 'renamePlayer 支持 Undo');
assertEq(v2StoreRename.getState().players.find((p) => p.id === 'p1')?.name, 'A', 'Undo 恢复原昵称');
assertEq(v2StoreRename.renamePlayer('p1', '新名字').name, '新名字', '正常改名成功');

/* ------------------------------------------------------------------ */
console.log('\n[18] 结算发布、专属账单数据与快照隐私裁剪');
/* ------------------------------------------------------------------ */
const v2PayStore = createStore({ persist: false });
v2PayStore.setPlayers(['甲', '乙', '丙']);
v2PayStore.addFriend('私人好友甲');
const v2SettlementA = settleModeA({
  players: [
    { id: 'p1', name: '甲', rebuys: 1, place: 1 },
    { id: 'p2', name: '乙', rebuys: 0, place: 3 },
    { id: 'p3', name: '丙', rebuys: 0, place: 2 },
  ],
  buyIn: 100,
  prizeSplit: { first: 50, second: 20, fund: 30 },
  rebuyToFund: false,
  hostId: 'p1',
});
const v2PublishRes = v2PayStore.setPublishedSettlement({ ...v2SettlementA, publishedAt: 1798530000000 });
assert(v2PublishRes.ok, 'setPublishedSettlement 写入结算账单');
assertEq(v2PayStore.getState().publishedSettlement?.mode, 'A', 'publishedSettlement 保留模式 A');
assertEq(v2PayStore.getState().publishedSettlement?.players.length, 3, 'publishedSettlement 携带全员明细');
assertEq(v2PayStore.getState().publishedSettlement?.totalPoolCents, 40000, 'publishedSettlement 总池 400 元（3 人 + 1 重买）');
const v2MyBill = v2PayStore.getState().publishedSettlement.players.find((p) => p.id === 'p1');
assert(Boolean(v2MyBill) && v2MyBill.paidCents === 20000 && v2MyBill.prizeCents === 20000, '专属账单可按玩家 id 取到我的投入/奖金');
assert(v2PayStore.getState().publishedSettlement.transfers.collect.some((c) => c.id === 'p2'), '结算携带收付指引供个人微信转账提示');
assert(v2PayStore.clearPublishedSettlement().ok && v2PayStore.getState().publishedSettlement === null, 'clearPublishedSettlement 清空账单');
v2PayStore.setPublishedSettlement({ ...v2SettlementA, publishedAt: 1798530000100 });
const v2Snap = buildRoomSnapshot(v2PayStore.getState(), {
  roomCode: v2SyncCode,
  seq: 7,
  hostDeviceId: 'hd8K3M9Q2N',
  hostTabId: 'ht4P7X2A',
  joinOpen: true,
  autoLockAfterRebuy: true,
  nowMs: 1798530420000,
  serverOffsetMs: -1234,
  timer: { index: 2, running: true, remainingMs: 612000, targetEndTime: 1798531032310 },
  syncMeta: v2Rec1.syncMeta,
});
assertEq(v2Snap.v, 2, '房间快照协议版本 v=2');
assertEq(v2Snap.type, 'room', '房间快照 type=room');
assertEq(v2Snap.roomCode, v2SyncCode, '房间快照携带房间码');
assertEq(v2Snap.status, 'active', '房间默认 active');
assertEq(v2Snap.joinOpen, true, '房间默认 joinOpen=true');
assertEq(v2Snap.autoLockAfterRebuy, true, '房间默认 autoLockAfterRebuy=true');
assertEq(v2Snap.publishedSettlement?.mode, 'A', 'buildRoomSnapshot 携带 publishedSettlement');
assertEq(v2Snap.timer.serverTargetEndMs, Math.round(1798531032310 - 1234), '快照按局主偏移换算 serverTargetEndMs');
assertEq(v2Snap.timer.serverSnapshotAtMs, Math.round(1798530420000 - 1234), '快照携带 serverSnapshotAtMs');
assertEq(v2Snap.tournament.settings.soundEnabled, undefined, '快照不携带本机音效开关');
assertEq(v2Snap.tournament.settings.voiceEnabled, undefined, '快照不携带本机语音开关');
assert(!('friends' in v2Snap) && !('friends' in v2Snap.tournament), '快照不携带 friends 私人好友库');
assert(!JSON.stringify(v2Snap).includes('私人好友甲'), '快照 JSON 不泄露私人好友昵称');
assertEq(v2Snap.tournament.log.length <= 20, true, '快照日志截断不超过 20 条');
const v2LogState = JSON.parse(JSON.stringify(v2PayStore.getState()));
v2LogState.log = Array.from({ length: 40 }, (_, i) => ({ message: `记录 ${i}`, type: 'info', at: '2026-01-01T00:00:00.000Z' }));
const v2SnapLog = buildRoomSnapshot(v2LogState, { roomCode: v2SyncCode, nowMs: 1798530420000 });
assertEq(v2SnapLog.tournament.log.length, 20, '超过 20 条日志裁剪为最新 20 条');
const v2CleanSnap = sanitizeRemoteRoomPayload(v2Snap, { expectedRoomCode: v2SyncCode });
assert(Boolean(v2CleanSnap), 'sanitizeRemoteRoomPayload 接受合法快照');
assertEq(v2CleanSnap.publishedSettlement?.mode, 'A', '清洗后仍保留结算账单');
assertEq(v2CleanSnap.tournament.players.length, 3, '清洗后保留全部已入座玩家');
assertEq(v2CleanSnap.tournament.settings.tournamentName, v2Snap.tournament.settings.tournamentName, '清洗后保留局名');
assertEq(sanitizeRemoteRoomPayload(v2Snap, { expectedRoomCode: 'ABCDEF' }), null, '房间码不匹配的负载被拒绝');
assertEq(sanitizeRemoteRoomPayload({ type: 'room', roomCode: 'BAD' }), null, '非法房间码负载被拒绝');
assertEq(sanitizeRemoteRoomPayload('not-json'), null, '非 JSON 负载安全返回 null');
const v2ClosedPayload = sanitizeRemoteRoomPayload({
  v: 2, type: 'room', roomCode: v2SyncCode, status: 'closed', seq: 9, closedAt: 1798530999000,
});
assert(Boolean(v2ClosedPayload) && v2ClosedPayload.status === 'closed' && v2ClosedPayload.joinOpen === false, '关闭墓碑 status=closed 被保留且 joinOpen=false');
assertEq(v2ClosedPayload.closedAt, 1798530999000, '关闭墓碑保留 closedAt');
v2PayStore.resetTournament();
assertEq(v2PayStore.getState().publishedSettlement, null, 'resetTournament 清空 publishedSettlement');

/* ------------------------------------------------------------------ */
console.log('\n[19] 观众只读硬门禁与存储隔离');
/* ------------------------------------------------------------------ */
let v2Reads = 0;
let v2Writes = 0;
const v2FakeStorage = {
  getItem: () => { v2Reads += 1; return null; },
  setItem: () => { v2Writes += 1; },
  removeItem: () => {},
};
const v2GuestStore = createStore({ storage: v2FakeStorage, persist: false });
v2GuestStore.applyRemoteSnapshot(v2Snap);
assertEq(v2Reads, 0, '观众持久化关闭时启动不读取本机 localStorage 存档');
assertEq(v2Writes, 0, '观众 applyRemoteSnapshot 不写入本机 localStorage 存档');
assertEq(v2GuestStore.getState().players.length, 3, '观众内存 store 成功应用远端快照');
assertEq(v2GuestStore.getState().publishedSettlement?.mode, 'A', '观众内存 store 应用远端结算账单');
assertEq(v2GuestStore.getState().settings.tournamentName, v2Snap.tournament.settings.tournamentName, '观众内存 store 应用远端设置');

assert(appSource.includes('createStore({ persist: false })'), 'app.js 观众模式显式使用 createStore({ persist: false })');
assert(appSource.includes("if (isGuestMode()) document.body.dataset.role = 'guest';"), 'app.js 观众模式设置 body[data-role=guest]');
assert(appSource.includes("readGuestValue(GUEST_SOUND_KEY, '0') === '1'"), '观众端本机提示音默认关闭（默认静音）');
assert(/voiceEnabled:\s*isGuestMode\(\)\s*\?\s*false/.test(appSource), '观众端强制关闭中文语音播报');
const v2GuestGuardCount = (appSource.match(/if \(isGuestMode\(\)\) return;/g) || []).length;
assert(v2GuestGuardCount >= 18, `app.js 写操作与快捷键硬守卫数量充足（${v2GuestGuardCount} 处）`);
function v2HasGuestGuard(fnName) {
  const fnRe = new RegExp(`function\\s+${fnName}\\s*\\([^)]*\\)\\s*\\{`);
  const match = fnRe.exec(appSource);
  if (!match) return false;
  const body = appSource.slice(match.index, match.index + 800);
  return /if \(isGuestMode\(\)\) return;/.test(body);
}
for (const fnName of ['toggleTimer', 'startTimer', 'pauseTimer', 'goToStage', 'handleExpire', 'persistTimerNow', 'runSettleA', 'runSettleB', 'setSettleMode', 'openSettings', 'saveSettings']) {
  assert(v2HasGuestGuard(fnName), `${fnName} 具备 isGuestMode() 硬守卫`);
}
assert(
  /async function submitGuestJoin[\s\S]{0,120}if \(!isGuestMode\(\) \|\| !syncRuntime\.controller\) return;/.test(appSource),
  'submitGuestJoin 仅在观众模式且已连接房间时允许提交自己的报名行',
);
assert(
  /document\.addEventListener\('keydown',\s*\(e\)\s*=>\s*\{\s*if \(isGuestMode\(\)\) return;[\s\S]{0,120}e\.code === 'Space'/.test(appSource),
  'Space 快捷键入口具备 isGuestMode() 硬守卫',
);
assert(/el\.seatGrid\.addEventListener\('click',\s*\(e\)\s*=>\s*\{\s*if \(isGuestMode\(\)\) return;/.test(appSource), '座位操作处理器具备 isGuestMode() 硬守卫');
assert(/el\.addPlayerForm\.addEventListener\('submit',\s*\(e\)\s*=>\s*\{[\s\S]{0,80}if \(isGuestMode\(\)\) return;/.test(appSource), '添加玩家处理器具备 isGuestMode() 硬守卫');
assert(appSource.includes('renderGuestSettleView') && appSource.includes('我的专属账单'), 'app.js 含观众专属账单卡片渲染');
assert(appSource.includes('applyGuestTimerFromRemote') && appSource.includes('computeGuestRemainingMs'), 'app.js 观众端按服务器校准还原本地倒计时');

for (const id of ['btnRoom', 'guestBar', 'guestQuickJoinBar', 'guestJoinCard', 'guestSettleView', 'roomModal', 'guestSoundToggle', 'btnGuestExit']) {
  assert(htmlSource.includes(`id="${id}"`), `index.html 含 #${id}`);
}
assert(/<div class="modal" id="roomModal" hidden>/.test(htmlSource), 'index.html 含默认隐藏的 #roomModal');
const v2MobileCss = cssSource.match(/@media \(max-width: 767px\)\s*\{([\s\S]*?)\n\}/)?.[1] || '';
assert(Boolean(v2MobileCss), 'css/style.css 可定位移动端媒体查询');
assert(/\.top-actions\s+#btnRoom\s*\{[^}]*display:\s*inline-flex/.test(v2MobileCss), '移动端（<=767px）显式保持局主 #btnRoom 可见');
assert(cssSource.includes('body[data-role="guest"] .controls'), 'CSS 在观众模式隐藏计时控场按钮');
assert(cssSource.includes('body[data-role="guest"] #btnRoom'), 'CSS 在观众模式隐藏局主扫码/房间按钮');
assert(cssSource.includes('body[data-role="guest"] #settlePanel .mode-body'), 'CSS 在观众模式隐藏局主结算面板');
assert(cssSource.includes('body[data-role="guest"] #seatsPanel .tool-block'), 'CSS 在观众模式隐藏局主座位录入工具');
assert(cssSource.includes('.seat-card.is-me') && cssSource.includes('.my-bill-card'), 'CSS 含观众本人座位高亮与专属账单卡片样式');

/* ------------------------------------------------------------------ */
console.log('\n[20] 离线单文件 IIFE 零冲突与 CRLF/LF 兼容');
/* ------------------------------------------------------------------ */
const v2BuildRun = spawnSync(process.execPath, [join(ROOT, 'scripts/build-offline.mjs')], {
  cwd: ROOT,
  encoding: 'utf8',
});
assertEq(v2BuildRun.status, 0, '离线单文件构建脚本退出码 0');
const v2FreshOffline = readFileSync(offlinePath, 'utf8');
assert(!v2FreshOffline.includes('<script type="module"'), '离线单文件不含 type=module');
assert(
  v2FreshOffline.includes('/* ==== js/qrcode.js ==== */') && v2FreshOffline.includes('/* ==== js/sync.js ==== */'),
  '离线单文件已内联 js/qrcode.js 与 js/sync.js',
);
assert(v2FreshOffline.includes('function encodeQrMatrix') && v2FreshOffline.includes('function renderQrSvg'), '离线包含二维码引擎实现');
assert(v2FreshOffline.includes('function createSyncController') && v2FreshOffline.includes('function reconcileJoinRequests'), '离线包含云端同步实现');
assert(v2FreshOffline.includes('window.__OFFLINE_SINGLE__ = true'), '离线包设置 __OFFLINE_SINGLE__ 标记');
const v2IifeMatch = v2FreshOffline.match(/<script>\s*(\(function\(\)\{[\s\S]*?\}\)\(\);)\s*<\/script>/);
assert(Boolean(v2IifeMatch), '可提取离线单文件内联 IIFE 脚本');
let v2IifeError = null;
if (v2IifeMatch) {
  try {
    new Function(v2IifeMatch[1]);
  } catch (e) {
    v2IifeError = e;
  }
}
assert(!v2IifeError, `new Function(inlineJs) 零语法/重名错误${v2IifeError ? `（${v2IifeError.message}）` : ''}`);
assert(!v2FreshOffline.includes('\r'), '离线单文件换行归一化为 LF（无 CR 残留）');
assert(/\}\)\(\);\r?\n<\/script>/.test(v2FreshOffline), '离线单文件 IIFE 以 }()); 收尾并兼容 CRLF/LF');
assert(v2FreshOffline.includes('#ffffff') && v2FreshOffline.includes('#000000'), '离线包保留二维码纯白静区与纯黑模块配色');
assert(
  !/api\.qrserver|chart\.googleapis|quickchart|goqr\.me/i.test(v2FreshOffline),
  '离线包不调用任何外部二维码图片接口',
);
assert(
  appSource.includes('__OFFLINE_SINGLE__') && appSource.includes('OFFLINE_SINGLE') && appSource.includes('renderQrSvg(ONLINE_APP_URL'),
  '离线单文件环境点击扫码走本地 ONLINE_APP_URL 二维码引导（零网络请求）',
);

/* ------------------------------------------------------------------ */
console.log('\n[21] sw.js 13 项预缓存、跨域直通与 ?room= 导航回退');
/* ------------------------------------------------------------------ */
assert(/const CACHE_NAME = 'poker-sng-v2';/.test(swSource), 'sw.js 缓存名升级为 poker-sng-v2');
const v2SwUrlsMatch = swSource.match(/PRECACHE_URLS\s*=\s*\[([\s\S]*?)\]/);
assert(Boolean(v2SwUrlsMatch), 'sw.js 可解析 PRECACHE_URLS');
const v2SwUrls = v2SwUrlsMatch ? [...v2SwUrlsMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]) : [];
assertEq(v2SwUrls.length, 13, 'sw.js 预缓存列表共 13 项');
assert(v2SwUrls.every((u) => u.startsWith('./')), '13 项预缓存全部使用 ./ 相对路径');
assert(v2SwUrls.includes('./js/qrcode.js') && v2SwUrls.includes('./js/sync.js'), '预缓存包含新增 qrcode.js 与 sync.js');
assert(swSource.includes('if (url.origin !== self.location.origin) return;'), 'sw.js fetch 事件显式放行跨域请求');
const v2OriginIdx = swSource.indexOf('if (url.origin !== self.location.origin) return;');
const v2FirstRespondIdx = swSource.indexOf('event.respondWith(');
assert(v2OriginIdx >= 0 && v2FirstRespondIdx > v2OriginIdx, '跨域放行位于任何 respondWith 之前');
assert(swSource.includes("request.mode === 'navigate'"), 'sw.js 页面导航使用独立分支');
assert(swSource.includes("caches.match('./index.html')"), '页面导航失败回退 caches.match(\'./index.html\')');
assert(swSource.includes('?room=') || swSource.includes('?room'), 'sw.js 注释/逻辑覆盖 ?room= 带参导航场景');

// 在本地静态 HTTP 服务器上校验 13 项预缓存全部 200 OK
const v2SwServer = createServer((req, res) => {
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
await new Promise((resolveListen) => v2SwServer.listen(0, '127.0.0.1', resolveListen));
const v2SwPort = v2SwServer.address().port;
for (const u of v2SwUrls) {
  const path = u === './' ? '/' : `/${u.replace(/^\.\//, '')}`;
  const resp = await fetch(`http://127.0.0.1:${v2SwPort}${path}`);
  assertEq(resp.status, 200, `13 项预缓存 HTTP 200 OK：${u}`);
}
await new Promise((resolveClose) => v2SwServer.close(resolveClose));

// 用 VM 模拟 Service Worker 环境，验证跨域请求直接 return（不 respondWith）与 ?room= 离线回退
const v2SwListeners = {};
const v2FetchCalls = [];
const v2CacheMatchCalls = [];
const v2SwContext = createContext({
  URL,
  Promise,
  console,
  self: {
    location: { origin: 'https://lyb118.github.io' },
    addEventListener: (type, fn) => { v2SwListeners[type] = fn; },
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve() },
  },
  caches: {
    open: async () => ({ addAll: async () => {}, put: async () => {} }),
    keys: async () => [],
    delete: async () => true,
    match: async (req) => {
      const key = typeof req === 'string' ? req : req.url;
      v2CacheMatchCalls.push(key);
      if (key === './index.html' || key === './' || (typeof req !== 'string' && req.url)) {
        return { fromCache: true, matched: key };
      }
      return undefined;
    },
  },
  fetch: async (req) => {
    v2FetchCalls.push(typeof req === 'string' ? req : req.url);
    throw new Error('offline');
  },
});
runInContext(swSource, v2SwContext);
const v2SwFetchHandler = v2SwListeners.fetch;
assert(typeof v2SwFetchHandler === 'function', 'sw.js 注册 fetch 监听器');
let v2CrossOriginIntercepted = false;
v2SwFetchHandler({
  request: { url: 'https://uotpadzmffpnxlqtjwdo.supabase.co/rest/v1/trip_sync?room_id=eq.x', method: 'GET', mode: 'cors' },
  respondWith: () => { v2CrossOriginIntercepted = true; },
});
assert(!v2CrossOriginIntercepted, '跨域 Supabase API 请求不调用 respondWith（直通放行）');
assertEq(v2FetchCalls.length, 0, '跨域请求不触发 Service Worker 内部 fetch/缓存逻辑');
let v2NavigatePromise = null;
v2SwFetchHandler({
  request: { url: 'https://lyb118.github.io/poker-sng/?room=K7M9P2', method: 'GET', mode: 'navigate' },
  respondWith: (p) => { v2NavigatePromise = p; },
});
assert(Boolean(v2NavigatePromise), '带 ?room= 的页面导航进入 respondWith');
const v2NavResult = await v2NavigatePromise;
assert(v2FetchCalls.includes('https://lyb118.github.io/poker-sng/?room=K7M9P2'), '页面导航优先走网络（Network-First）');
assert(Boolean(v2NavResult && v2NavResult.fromCache && v2NavResult.matched === './index.html'), '导航网络失败回退缓存 ./index.html');
assert(v2CacheMatchCalls.includes('./index.html'), '离线回退实际查询 ./index.html 缓存键');

/* ------------------------------------------------------------------ */
console.log('\n[22] 回归：4 项阻塞缺陷修复 + 2 项优化');
/* ------------------------------------------------------------------ */
// 22.1 [P0] applyRemoteSnapshot 必须读取顶层 snapshot.timer
const v3Code = 'H7N2Q4';
const v3TimerHost = createStore({ persist: false });
v3TimerHost.setPlayers(['甲', '乙', '丙']);
v3TimerHost.setTimerState({ index: 6, remainingMs: 345000, running: true, targetEndTime: 1798530334000 });
const v3TimerSnap = buildRoomSnapshot(v3TimerHost.getState(), {
  roomCode: v3Code,
  seq: 3,
  nowMs: 1798530000000,
  serverOffsetMs: 0,
  timer: { index: 6, running: true, remainingMs: 345000, targetEndTime: 1798530334000 },
});
assertEq(BLIND_LEVELS[v3TimerSnap.timer.index].level, 6, '快照顶层 timer.index=6 对应 L6 1000/1500');
assertEq(BLIND_LEVELS[v3TimerSnap.timer.index].sb, 1000, 'L6 小盲 1000');
assertEq(BLIND_LEVELS[v3TimerSnap.timer.index].bb, 1500, 'L6 大盲 1500');
const v3GuestTimer = createStore({ persist: false });
const v3ApplyTimer = v3GuestTimer.applyRemoteSnapshot(v3TimerSnap);
assert(v3ApplyTimer.ok, '观众 applyRemoteSnapshot 接受房间快照');
assertEq(v3GuestTimer.getState().timer.index, 6, '观众端同步顶层 snapshot.timer.index=6（L6 1000/1500），不再卡 L1');
assertEq(v3GuestTimer.getState().timer.running, true, '观众端同步顶层 snapshot.timer.running=true');
assertEq(v3GuestTimer.getState().timer.remainingMs, 345000, '观众端同步顶层 snapshot.timer.remainingMs=345000');
const v3TimerSnap5 = buildRoomSnapshot(v3TimerHost.getState(), {
  roomCode: v3Code,
  seq: 4,
  nowMs: 1798530001000,
  serverOffsetMs: 0,
  timer: { index: 5, running: false, remainingMs: 720000 },
});
const v3GuestTimer5 = createStore({ persist: false });
v3GuestTimer5.applyRemoteSnapshot(v3TimerSnap5);
assertEq(v3GuestTimer5.getState().timer.index, 5, '顶层 snapshot.timer.index=5 正确回填到观众 store');
assertEq(v3GuestTimer5.getState().timer.running, false, '观众端同步顶层 snapshot.timer.running=false');
assertEq(v3GuestTimer5.getState().timer.remainingMs, 720000, '观众端同步顶层 snapshot.timer.remainingMs=720000');
const v3CleanTimerSnap = sanitizeRemoteRoomPayload(v3TimerSnap, { expectedRoomCode: v3Code });
const v3GuestTimerClean = createStore({ persist: false });
v3GuestTimerClean.applyRemoteSnapshot(v3CleanTimerSnap);
assertEq(v3GuestTimerClean.getState().timer.index, 6, '经 sanitizeRemoteRoomPayload 清洗后的快照仍同步 L6 级别');
const v3GuestTimerFallback = createStore({ persist: false });
v3GuestTimerFallback.applyRemoteSnapshot({
  tournament: {
    settings: v3TimerHost.getState().settings,
    players: v3TimerHost.getState().players,
    timer: { index: 5, running: true, remainingMs: 123456 },
  },
});
assertEq(v3GuestTimerFallback.getState().timer.index, 5, '完整 state 快照回退读取 source.timer.index=5');
assertEq(v3GuestTimerFallback.getState().timer.remainingMs, 123456, '完整 state 快照回退读取 source.timer.remainingMs');

// 22.2 [P1] syncMeta 持久化序列化与恢复
const v3MetaCidKick = 'c666666666';
const v3MetaCidRename = 'c777777777';
const v3MetaCidBad = 'bad-client';
const v3MetaSaved = {
  processedJoins: {
    [v3MetaCidKick]: { lastSeq: 1, outcome: 'seated', playerId: 'p2', reason: null, at: 1798530000000 },
    [v3MetaCidRename]: { lastSeq: 1, outcome: 'seated', playerId: 'p3', reason: null, at: 1798530000000 },
    [v3MetaCidBad]: { lastSeq: 9, outcome: 'seated', playerId: null, reason: null, at: 0 },
  },
  kickedClients: {
    [v3MetaCidKick]: { minJoinSeq: 2, kickedAt: 1798530000100, reason: 'kicked' },
    [v3MetaCidBad]: { minJoinSeq: 9, kickedAt: 1798530000100, reason: 'kicked' },
  },
};
const v3MetaSanitized = sanitizeSyncMeta(v3MetaSaved);
assert(Boolean(v3MetaSanitized.processedJoins[v3MetaCidKick]) && Boolean(v3MetaSanitized.kickedClients[v3MetaCidKick]), 'sanitizeSyncMeta 保留合法 cid 的 processedJoins 与 kickedClients');
assert(!(v3MetaCidBad in v3MetaSanitized.processedJoins) && !(v3MetaCidBad in v3MetaSanitized.kickedClients), 'sanitizeSyncMeta 过滤非法 cid');
const v3MetaRestored = sanitizeSyncMeta(JSON.parse(JSON.stringify({ roomCode: v3Code, syncMeta: v3MetaSanitized })).syncMeta);
const v3KickState = createStore({ persist: false });
v3KickState.setPlayers(['局主', '丙']);
const v3KickRow = {
  room_id: buildJoinRowId(v3Code, v3MetaCidKick),
  payload: { v: 2, type: 'join', roomCode: v3Code, clientId: v3MetaCidKick, nickname: '阿强', joinSeq: 1, requestedAt: 1798529999000 },
  updated_at: new Date(1798529999000).toISOString(),
};
const v3KickReplay = reconcileJoinRequests({
  state: v3KickState.getState(),
  syncMeta: v3MetaRestored,
  joinRows: [v3KickRow],
  roomCode: v3Code,
  nowMs: 1798530000500,
  joinOpen: true,
});
assert(!v3KickReplay.stateChanged && !v3KickReplay.state.players.some((p) => p.clientId === v3MetaCidKick), '刷新恢复 syncMeta 后已踢出玩家绝不因旧 join 行自动重入');
assertEq(v3KickReplay.decisions[0]?.reason, 'KICKED', '刷新后旧 join 行仍判定 blocked/KICKED');
const v3RenameState = {
  ...v3KickState.getState(),
  players: [
    ...v3KickState.getState().players,
    { id: 'p3', name: '局主代改昵称', seat: 3, rebuys: 0, eliminated: false, place: null, clientId: v3MetaCidRename, source: 'qr' },
  ],
  nextPlayerId: 4,
  nextSeat: 4,
};
const v3RenameRow = {
  room_id: buildJoinRowId(v3Code, v3MetaCidRename),
  payload: { v: 2, type: 'join', roomCode: v3Code, clientId: v3MetaCidRename, nickname: '旧昵称', joinSeq: 1, requestedAt: 1798529999000 },
  updated_at: new Date(1798529999000).toISOString(),
};
const v3RenameReplay = reconcileJoinRequests({
  state: v3RenameState,
  syncMeta: v3MetaRestored,
  joinRows: [v3RenameRow],
  roomCode: v3Code,
  nowMs: 1798530000500,
  joinOpen: true,
});
assert(!v3RenameReplay.stateChanged, '刷新恢复 syncMeta 后旧 join 行幂等跳过不产生状态变更');
assertEq(v3RenameReplay.state.players.find((p) => p.clientId === v3MetaCidRename)?.name, '局主代改昵称', '刷新恢复 syncMeta 后局主代改昵称不被旧 join 行回滚');
const v3RenameControl = reconcileJoinRequests({
  state: v3RenameState,
  syncMeta: { processedJoins: {}, kickedClients: {} },
  joinRows: [v3RenameRow],
  roomCode: v3Code,
  nowMs: 1798530000500,
  joinOpen: true,
});
assertEq(v3RenameControl.state.players.find((p) => p.clientId === v3MetaCidRename)?.name, '旧昵称', '对照：丢失 syncMeta 时旧 join 行确实会回滚昵称');
const v3PersistFnMatch = appSource.match(/function\s+persistHostRuntimeRecord\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/);
assert(Boolean(v3PersistFnMatch) && /syncMeta:\s*sanitizeSyncMeta\(\s*syncRuntime\.syncMeta\s*\)/.test(v3PersistFnMatch?.[1] || ''), 'persistHostRuntimeRecord 持久化 sanitizeSyncMeta 后的 syncMeta');
assert(/function\s+restoreHostRoomOnInit\s*\([^)]*\)\s*\{[\s\S]*?syncRuntime\.syncMeta\s*=\s*sanitizeSyncMeta\(\s*record\.syncMeta\s*\)/.test(appSource), 'restoreHostRoomOnInit 从本机记录恢复 syncMeta 后再创建控制器');
assert(/setSyncMeta:\s*\(meta\)\s*=>\s*\{[\s\S]{0,180}syncRuntime\.syncMeta\s*=\s*sanitizeSyncMeta\(meta\)[\s\S]{0,120}persistHostRuntimeRecord\(\)/.test(appSource), 'setSyncMeta 更新后立即持久化 syncMeta');
assert(/applyReconciledState:\s*\(nextState\)\s*=>\s*\{[\s\S]{0,260}persistHostRuntimeRecord\(\)/.test(appSource), '扫码报名合并应用后立即持久化 syncMeta');
assert(/action === 'remove'[\s\S]{0,360}kickFold\([\s\S]{0,220}persistHostRuntimeRecord\(\)/.test(appSource), '局主踢人记录 kickedClients 后立即持久化 syncMeta');

// 22.3 [P1] 重置本局：保留 lastSeq + outcome=reset，旧 join 行不幽灵入座，递增 joinSeq 可重新入座
const v3ResetCidA = 'c888888888';
const v3ResetCidB = 'c999999999';
const v3ResetCidKicked = 'cBBBBBBB33';
const v3ResetCidSeatedOnly = 'cCCCCCCC44';
const v3ResetInputMeta = {
  processedJoins: {
    [v3ResetCidA]: { lastSeq: 2, outcome: 'seated', playerId: 'p2', reason: null, at: 1 },
    [v3ResetCidB]: { lastSeq: 1, outcome: 'renamed', playerId: 'p3', reason: null, at: 1 },
    [v3ResetCidKicked]: { lastSeq: 1, outcome: 'seated', playerId: 'p4', reason: null, at: 1 },
  },
  kickedClients: {
    [v3ResetCidKicked]: { minJoinSeq: 2, kickedAt: 2, reason: 'kicked' },
  },
};
const v3ResetPlayers = [
  { id: 'p1', name: '局主', seat: 1, rebuys: 0, eliminated: false, place: null },
  { id: 'p2', name: '阿强', seat: 2, rebuys: 0, eliminated: false, place: null, clientId: v3ResetCidA, source: 'qr' },
  { id: 'p5', name: '补记扫码', seat: 5, rebuys: 0, eliminated: false, place: null, clientId: v3ResetCidSeatedOnly, source: 'qr' },
];
const v3ResetMeta = buildTournamentResetSyncMeta({
  syncMeta: v3ResetInputMeta,
  players: v3ResetPlayers,
  nowMs: 1798530500000,
});
assertEq(v3ResetMeta.processedJoins[v3ResetCidA]?.lastSeq, 2, '重置本局保留已知 cid 的 lastSeq=2');
assertEq(v3ResetMeta.processedJoins[v3ResetCidA]?.outcome, 'reset', '重置后 processedJoins.outcome=reset');
assertEq(v3ResetMeta.processedJoins[v3ResetCidA]?.playerId, null, '重置后 playerId 置空');
assertEq(v3ResetMeta.processedJoins[v3ResetCidA]?.reason, 'TOURNAMENT_RESET', '重置后 reason=TOURNAMENT_RESET');
assertEq(v3ResetMeta.processedJoins[v3ResetCidA]?.at, 1798530500000, '重置后 at=当前时间');
assertEq(v3ResetMeta.processedJoins[v3ResetCidB]?.lastSeq, 1, '重置保留改名玩家的 lastSeq=1 且统一标 reset');
assertEq(v3ResetMeta.processedJoins[v3ResetCidB]?.outcome, 'reset', '原 renamed 记录也统一为 reset');
assert(v3ResetMeta.processedJoins[v3ResetCidSeatedOnly]?.lastSeq >= 1, '已在座但未出现在 processedJoins 的扫码玩家补记 lastSeq>=1');
assertEq(v3ResetMeta.processedJoins[v3ResetCidSeatedOnly]?.outcome, 'reset', '补记玩家同样标记 reset');
assertEq(v3ResetMeta.processedJoins[v3ResetCidKicked]?.lastSeq, 1, '曾被踢玩家 lastSeq 保留');
assertEq(Object.keys(v3ResetMeta.kickedClients).length, 0, '重置本局清空 kickedClients，新局允许曾被踢的朋友手动重新报名');
const v3ResetMetaRoundtrip = sanitizeSyncMeta(JSON.parse(JSON.stringify(v3ResetMeta)));
const v3ResetSnap = buildRoomSnapshot(
  { ...createStore({ persist: false }).getState(), players: [] },
  { roomCode: v3Code, seq: 9, nowMs: 1798530500100, joinOpen: true, syncMeta: v3ResetMetaRoundtrip },
);
const v3ResetGuestPayload = sanitizeRemoteRoomPayload(v3ResetSnap, { expectedRoomCode: v3Code });
assertEq(v3ResetGuestPayload.syncMeta.processedJoins[v3ResetCidA]?.outcome, 'reset', '新局快照下发 reset 结果供观众端识别');
const v3ResetState = createStore({ persist: false });
v3ResetState.setPlayers(['A', 'B']);
v3ResetState.resetTournament();
const v3ResetStateAfter = v3ResetState.getState();
const v3ResetNow = 1798530500000;
const v3OldRows = [
  {
    room_id: buildJoinRowId(v3Code, v3ResetCidA),
    payload: { v: 2, type: 'join', roomCode: v3Code, clientId: v3ResetCidA, nickname: '阿强', joinSeq: 2, requestedAt: v3ResetNow - 6000 },
    updated_at: new Date(v3ResetNow - 5000).toISOString(),
  },
  {
    room_id: buildJoinRowId(v3Code, v3ResetCidB),
    payload: { v: 2, type: 'join', roomCode: v3Code, clientId: v3ResetCidB, nickname: '阿珍', joinSeq: 1, requestedAt: v3ResetNow - 5000 },
    updated_at: new Date(v3ResetNow - 4000).toISOString(),
  },
  {
    room_id: buildJoinRowId(v3Code, v3ResetCidSeatedOnly),
    payload: { v: 2, type: 'join', roomCode: v3Code, clientId: v3ResetCidSeatedOnly, nickname: '补记扫码', joinSeq: 1, requestedAt: v3ResetNow - 4000 },
    updated_at: new Date(v3ResetNow - 3000).toISOString(),
  },
];
const v3ResetReplay = reconcileJoinRequests({
  state: v3ResetStateAfter,
  syncMeta: v3ResetMetaRoundtrip,
  joinRows: v3OldRows,
  roomCode: v3Code,
  nowMs: v3ResetNow + 1000,
  joinOpen: true,
});
assert(!v3ResetReplay.stateChanged && v3ResetReplay.state.players.length === 0, '重置本局后旧 join 行绝不幽灵自动拉人入新局');
assert(v3ResetReplay.decisions.every((d) => d.outcome === 'duplicate' && d.reason === 'ALREADY_PROCESSED'), '重置后旧行全部判定 duplicate/ALREADY_PROCESSED');
const v3ResetNextSeqA = Math.max(2, 2) + 1;
const v3ResetRowA = {
  room_id: buildJoinRowId(v3Code, v3ResetCidA),
  payload: { v: 2, type: 'join', roomCode: v3Code, clientId: v3ResetCidA, nickname: '阿强', joinSeq: v3ResetNextSeqA, requestedAt: v3ResetNow + 2000 },
  updated_at: new Date(v3ResetNow + 2000).toISOString(),
};
const v3ResetRejoin = reconcileJoinRequests({
  state: v3ResetStateAfter,
  syncMeta: v3ResetMetaRoundtrip,
  joinRows: [...v3OldRows, v3ResetRowA],
  roomCode: v3Code,
  nowMs: v3ResetNow + 3000,
  joinOpen: true,
});
assertEq(v3ResetRejoin.decisions.filter((d) => d.outcome === 'seated').length, 1, '递增 joinSeq（max(local,last)+1=3）可正常重新入新局');
const v3ResetSeatedA = v3ResetRejoin.state.players.find((p) => p.clientId === v3ResetCidA);
assert(Boolean(v3ResetSeatedA) && v3ResetSeatedA.source === 'qr', '新局重新入座玩家正常回到牌桌');
assertEq(v3ResetRejoin.syncMeta.processedJoins[v3ResetCidA]?.lastSeq, 3, '新局重新入座后 lastSeq 更新为 3');
const v3ResetRejoinKickedRow = {
  room_id: buildJoinRowId(v3Code, v3ResetCidKicked),
  payload: { v: 2, type: 'join', roomCode: v3Code, clientId: v3ResetCidKicked, nickname: '被踢老友', joinSeq: 2, requestedAt: v3ResetNow + 4000 },
  updated_at: new Date(v3ResetNow + 4000).toISOString(),
};
const v3ResetRejoinKicked = reconcileJoinRequests({
  state: v3ResetStateAfter,
  syncMeta: v3ResetMetaRoundtrip,
  joinRows: [v3ResetRejoinKickedRow],
  roomCode: v3Code,
  nowMs: v3ResetNow + 5000,
  joinOpen: true,
});
assert(v3ResetRejoinKicked.stateChanged && v3ResetRejoinKicked.state.players.some((p) => p.clientId === v3ResetCidKicked), '新局允许曾被踢玩家手动递增 joinSeq 重新报名入座');
const v3ResetHandlerIdx = appSource.indexOf("el.btnResetTournament.addEventListener('click'");
const v3ResetHandlerSlice = appSource.slice(v3ResetHandlerIdx, v3ResetHandlerIdx + 1400);
assert(v3ResetHandlerIdx >= 0 && v3ResetHandlerSlice.includes('buildTournamentResetSyncMeta'), 'btnResetTournament 使用 buildTournamentResetSyncMeta 保留 lastSeq 标记 reset');
assert(v3ResetHandlerSlice.includes('persistHostRuntimeRecord()'), 'btnResetTournament 重置后立即持久化 syncMeta');
assert(!/processedJoins:\s*\{\s*\}/.test(v3ResetHandlerSlice), 'btnResetTournament 不再把 processedJoins 清空为空对象');
assert(appSource.includes('新的一局已开始，点击重新入座'), '观众入座卡提示「新的一局已开始，点击重新入座」');
assert(appSource.includes("form.id === 'guestResetRejoinForm'") && appSource.includes("kind: 'reset'"), '观众端重新入座表单提交 kind=reset');
assert(/if \(kind === 'reset'\) base = Math\.max\(processedSeq, Number\(syncRuntime\.guestJoinSeq\) \|\| 0\);/.test(appSource), '观众端 reset 重新入座 joinSeq = Math.max(localSeq,lastSeq)+1');
assert(appSource.includes("el.guestQuickJoinText.textContent = '新的一局已开始，点击重新入座'"), '观众端快捷入座条同步提示新局重新入座');

// 22.4 [P1/P2] >=768px 观众点击「立即入座」走 openPanel('seats')，<768px 走 activateTab('seats')
assert(
  /el\.btnGuestQuickJoin\.addEventListener\('click',\s*\(\)\s*=>\s*\{\s*if \(!isGuestMode\(\)\) return;\s*if \(window\.matchMedia\('\(min-width: 768px\)'\)\.matches\) openPanel\('seats'\);\s*else activateTab\('seats'\);/.test(appSource),
  '#btnGuestQuickJoin 在 >=768px 走 openPanel(seats)，<768px 走 activateTab(seats)',
);
assert(appSource.includes('function openPanel(name)') && appSource.includes('function activateTab(tab)'), 'openPanel / activateTab 均存在');

// 22.5 优化：赛况变动自动清空过期 publishedSettlement
const v3Bill = (publishedAt = 1798530600000) => ({
  mode: 'A',
  players: [{ id: 'p1', name: 'A', netCents: 0 }],
  totalPoolCents: 0,
  publishedAt,
});
const v3BillStore = createStore({ persist: false });
v3BillStore.setPlayers(['A', 'B', 'C']);
v3BillStore.setPublishedSettlement(v3Bill());
assertEq(v3BillStore.getState().publishedSettlement?.mode, 'A', '前置：publishedSettlement 已发布');
v3BillStore.rebuy('p1');
assertEq(v3BillStore.getState().publishedSettlement, null, '重买后自动清空过期 publishedSettlement');
v3BillStore.setPublishedSettlement(v3Bill());
v3BillStore.eliminate('p1');
assertEq(v3BillStore.getState().publishedSettlement, null, '淘汰后自动清空过期 publishedSettlement');
v3BillStore.setPublishedSettlement(v3Bill());
v3BillStore.addPlayer('D');
assertEq(v3BillStore.getState().publishedSettlement, null, '新增玩家后自动清空过期 publishedSettlement');
v3BillStore.setPublishedSettlement(v3Bill());
v3BillStore.renamePlayer('p2', 'B改名');
assertEq(v3BillStore.getState().publishedSettlement, null, '改名后自动清空过期 publishedSettlement');
v3BillStore.setPublishedSettlement(v3Bill());
v3BillStore.removePlayer('p2');
assertEq(v3BillStore.getState().publishedSettlement, null, '移除玩家后自动清空过期 publishedSettlement');
v3BillStore.setPublishedSettlement(v3Bill());
v3BillStore.setPlayers(['X', 'Y']);
assertEq(v3BillStore.getState().publishedSettlement, null, '设置玩家后自动清空过期 publishedSettlement');
v3BillStore.setPublishedSettlement(v3Bill());
const v3BillSettingsRes = v3BillStore.updateSettings({ buyIn: 200, prizeSplit: { first: 60, second: 20, fund: 20 } });
assert(v3BillSettingsRes.ok, '修改买入/分奖设置成功');
assertEq(v3BillStore.getState().publishedSettlement, null, '修改买入/分奖设置后自动清空过期 publishedSettlement');
const v3BillUndoStore = createStore({ persist: false });
v3BillUndoStore.setPlayers(['A', 'B', 'C']);
v3BillUndoStore.addPlayer('D');
v3BillUndoStore.setPublishedSettlement(v3Bill());
assertEq(v3BillUndoStore.getState().publishedSettlement?.mode, 'A', '前置：撤销前存在已发布账单');
v3BillUndoStore.undo();
assertEq(v3BillUndoStore.getState().publishedSettlement, null, '撤销后自动清空过期 publishedSettlement');
const v3BillFreshStore = createStore({ persist: false });
v3BillFreshStore.setPlayers(['A', 'B']);
v3BillFreshStore.addPlayer('C');
v3BillFreshStore.rebuy('p1');
assertEq(v3BillFreshStore.getState().publishedSettlement, null, '未发布账单时赛况变动不产生异常并保持 null');

// 22.6 优化：局主撤销不误删期间刚扫码入座的新玩家
const v3UndoStore = createStore({ persist: false });
v3UndoStore.setPlayers(['局主', '老友']);
v3UndoStore.setTimerState({ index: 3, remainingMs: 123456, running: true, targetEndTime: 1700000000000 });
assert(v3UndoStore.addPlayer('手动添加').ok, '局主手动添加玩家成功');
const v3QrClientId = 'cDDDDDDD55';
const v3QrState = JSON.parse(JSON.stringify(v3UndoStore.getState()));
v3QrState.players.push({
  id: 'p4',
  name: '扫码新友',
  seat: 4,
  rebuys: 0,
  eliminated: false,
  place: null,
  clientId: v3QrClientId,
  source: 'qr',
});
v3QrState.nextPlayerId = 5;
v3QrState.nextSeat = 5;
v3QrState.log.unshift({ message: '扫码新友 入座 4 号位（扫码）', type: 'info', at: '2026-01-01T00:00:00.000Z' });
v3UndoStore.applyRemoteSnapshot(v3QrState);
assert(v3UndoStore.getState().players.some((p) => p.clientId === v3QrClientId), '前置：扫码新友已通过合并入座');
const v3UndoRes = v3UndoStore.undo();
assert(v3UndoRes.ok && Array.isArray(v3UndoRes.preservedQr) && v3UndoRes.preservedQr.includes('p4'), '撤销结果标记保留的新扫码玩家');
const v3UndoState = v3UndoStore.getState();
assert(!v3UndoState.players.some((p) => p.name === '手动添加'), '撤销仍正常回滚局主手动添加的玩家');
const v3KeptQr = v3UndoState.players.find((p) => p.clientId === v3QrClientId);
assert(Boolean(v3KeptQr) && v3KeptQr.source === 'qr', '撤销保留期间刚扫码入座的朋友，不误删');
assert(
  v3UndoState.timer.index === 3
    && v3UndoState.timer.remainingMs === 123456
    && v3UndoState.timer.running === true
    && v3UndoState.timer.targetEndTime === 1700000000000,
  '保留扫码玩家的撤销仍不覆盖实时 state.timer',
);
const v3UndoSeats = v3UndoState.players.map((p) => p.seat);
assertEq(new Set(v3UndoSeats).size, v3UndoSeats.length, '撤销保留扫码玩家后座位号不重复');
assert(v3UndoState.nextSeat > Math.max(...v3UndoSeats), '撤销保留扫码玩家后 nextSeat 大于当前最大座位号');
assert(v3UndoState.nextPlayerId > 4, '撤销保留扫码玩家后 nextPlayerId 不回退到已占用 id');
const v3SilentDepth = v3UndoStore.undoDepth;
const v3SilentRes = v3UndoStore.addPlayer('静默扫码', { clientId: 'cEEEEEEE66', source: 'qr', silentUndo: true });
assert(v3SilentRes.ok && v3UndoStore.undoDepth === v3SilentDepth, 'addPlayer 支持 silentUndo 不压入撤销栈');
const v3NoQrUndo = createStore({ persist: false });
v3NoQrUndo.setPlayers(['A', 'B']);
v3NoQrUndo.addPlayer('C');
const v3NoQrUndoRes = v3NoQrUndo.undo();
assert(v3NoQrUndoRes.ok && v3NoQrUndo.getState().players.length === 2, '无扫码玩家时手动加人仍可正常撤销');

/* ------------------------------------------------------------------ */
console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
