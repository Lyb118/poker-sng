/**
 * 零依赖冒烟测试：直接 import 源码模块做纯逻辑校验，并起本地 HTTP 服务器
 * 校验 sw.js 预缓存文件全部存在且可访问（HTTP 200）。
 *
 * 用法：node tests/smoke.test.mjs
 */
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, extname } from 'node:path';

import {
  BLIND_LEVELS,
  LEVEL_COUNT,
  DEFAULT_BUY_IN,
  DEFAULT_SETTINGS,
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
  STATE_VERSION,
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
  REMOTE_SECRET_LENGTH,
  REMOTE_CMD_QUEUE_LIMIT,
  REMOTE_CMD_TTL_MS,
  REMOTE_CMD_TIMEOUT_MS,
  REMOTE_HOST_STALE_MS,
  REMOTE_POLL_INTERVAL_MS,
  HOST_CMD_POLL_INTERVAL_MS,
  SYNC_ROOM_TTL_MS,
  buildCmdPrefixFilter,
  buildCmdRowId,
  buildTournamentResetSyncMeta,
  buildJoinPrefixFilter,
  buildJoinRowId,
  buildRoomRowId,
  buildRemoteUrl,
  buildRoomSnapshot,
  computeClockSample,
  computeCtrlVerifier,
  computeGuestRemainingMs,
  computeServerTargetEndMs,
  createSyncController,
  generateClientId,
  generateRemoteSecret,
  generateRoomCode,
  isValidRemoteSecret,
  isValidRoomCode,
  mergeClockOffset,
  normalizeRoomCode,
  normalizeRemoteSecret,
  reconcileJoinRequests,
  reconcileRemoteCommands,
  sanitizeNickname,
  sanitizeRemoteRoomPayload,
  sanitizeSyncMeta,
  stripCtrlParamFromUrl,
  verifyCtrlSecret,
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
assert(/const CACHE_NAME = 'poker-sng-v3';/.test(swSource), 'sw.js 缓存名升级为 poker-sng-v3');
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
console.log('\n[23] 遥控密钥、单向指纹与 QR V5-M 编码');
/* ------------------------------------------------------------------ */
assertEq(REMOTE_SECRET_LENGTH, 12, 'REMOTE_SECRET_LENGTH=12');
assertEq(REMOTE_CMD_QUEUE_LIMIT, 10, 'REMOTE_CMD_QUEUE_LIMIT=10');
assertEq(REMOTE_CMD_TTL_MS, 45000, 'REMOTE_CMD_TTL_MS=45000');
assertEq(REMOTE_CMD_TIMEOUT_MS, 10000, 'REMOTE_CMD_TIMEOUT_MS=10000');
assertEq(REMOTE_HOST_STALE_MS, 40000, 'REMOTE_HOST_STALE_MS=40000');
assertEq(REMOTE_POLL_INTERVAL_MS, 2000, 'REMOTE_POLL_INTERVAL_MS=2000');
assertEq(HOST_CMD_POLL_INTERVAL_MS, 1500, 'HOST_CMD_POLL_INTERVAL_MS=1500');
const v3SecretAllowed = new Set(ROOM_CODE_ALPHABET.split(''));
let v3SecretsOk = true;
for (let i = 0; i < 200; i += 1) {
  const secret = generateRemoteSecret();
  if (!/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$/.test(secret)) v3SecretsOk = false;
  if ([...secret].some((ch) => !v3SecretAllowed.has(ch))) v3SecretsOk = false;
  if (/[01IO_%]/.test(secret)) v3SecretsOk = false;
}
assert(v3SecretsOk, 'generateRemoteSecret 200 次均为 12 位 32 字符无歧义集（无 0/O/1/I/_/%）');
assert(isValidRemoteSecret('7H4P9W2X6M8N'), 'isValidRemoteSecret 接受 12 位合法密钥');
assert(isValidRemoteSecret('2'.repeat(10)) && isValidRemoteSecret('Z'.repeat(16)), '密钥解析兼容 10～16 位无歧义字符');
assert(!isValidRemoteSecret('2'.repeat(9)) && !isValidRemoteSecret('2'.repeat(17)), '9 位与 17 位密钥被拒绝');
assert(!isValidRemoteSecret('7H4P9W2X6M80') && !isValidRemoteSecret('7H4P9W2X6M8_'), '含 0 或下划线的密钥被拒绝');
assertEq(normalizeRemoteSecret(' 7h4p9w2x6m8n '), '7H4P9W2X6M8N', 'normalizeRemoteSecret 去空白并转大写');
assertEq(normalizeRemoteSecret('bad'), '', '非法密钥归一化为空');
const v3SecretA = '7H4P9W2X6M8N';
const v3VerifierA = computeCtrlVerifier('K7M9P2', v3SecretA);
assert(/^[0-9a-f]{24}$/.test(v3VerifierA), 'computeCtrlVerifier 输出 24 位小写十六进制');
assertEq(
  computeCtrlVerifier('K7M9P2', v3SecretA),
  computeCtrlVerifier(' k7m9p2 ', '7h4p9w2x6m8n '),
  'computeCtrlVerifier 确定性且输入归一化',
);
const v3VerifierExpected = createHash('sha256')
  .update('psng-ctrl-v3:K7M9P2:7H4P9W2X6M8N', 'utf8')
  .digest('hex')
  .slice(0, 24);
assertEq(v3VerifierA, v3VerifierExpected, '纯 JS SHA-256 与标准算法向量及域分离前缀一致');
assert(computeCtrlVerifier('K7M9P3', v3SecretA) !== v3VerifierA, '不同房间码同密钥指纹不同（域分离）');
assertEq(computeCtrlVerifier('BAD', v3SecretA), '', '非法房间码返回空指纹');
assertEq(computeCtrlVerifier('K7M9P2', 'bad'), '', '非法密钥返回空指纹');
assert(verifyCtrlSecret('K7M9P2', v3SecretA, v3VerifierA), 'verifyCtrlSecret 正确密钥与指纹通过');
assert(!verifyCtrlSecret('K7M9P2', '8PE6B2BLRR2Z', v3VerifierA), 'verifyCtrlSecret 错误密钥被拒绝');
assert(!verifyCtrlSecret('K7M9P2', v3SecretA, 'not-a-verifier'), 'verifyCtrlSecret 非法指纹格式被拒绝');
const v3CmdRowId = buildCmdRowId('K7M9P2', 'c8K3M9Q2N4');
assertEq(v3CmdRowId, 'psng:cmd:K7M9P2:c8K3M9Q2N4', 'buildCmdRowId 构造 psng:cmd:<ROOM>:<CLIENT_ID>');
const v3CmdPrefix = buildCmdPrefixFilter('K7M9P2');
assertEq(v3CmdPrefix, 'psng:cmd:K7M9P2:*', 'buildCmdPrefixFilter 构造 psng:cmd:<ROOM>:*');
assert(
  !v3CmdRowId.includes('_') && !v3CmdRowId.includes('%')
  && !v3CmdPrefix.includes('_') && !v3CmdPrefix.includes('%'),
  '指令行键与前缀均不含 _ 或 % 通配符',
);
let v3BadCmdClient = null;
try { buildCmdRowId('K7M9P2', 'bad_id'); } catch (e) { v3BadCmdClient = e; }
assert(Boolean(v3BadCmdClient), '非法 clientId 构造指令行键抛错');
let v3BadCmdRoom = null;
try { buildCmdRowId('K7M_9P2', 'c8K3M9Q2N4'); } catch (e) { v3BadCmdRoom = e; }
assert(Boolean(v3BadCmdRoom), '含下划线房间码构造指令行键被拒绝');
const v3RemoteLink = buildRemoteUrl('K7M9P2', v3SecretA);
assertEq(
  v3RemoteLink,
  'https://lyb118.github.io/poker-sng/?room=K7M9P2&ctrl=7H4P9W2X6M8N',
  'buildRemoteUrl 生成遥控链接',
);
assertEq(Buffer.byteLength(v3RemoteLink, 'utf8'), 65, '遥控链接精确 65 字节');
const v3QrRemote = encodeQrMatrix(v3RemoteLink);
assertEq(v3QrRemote.version, 5, '65 字节遥控链接命中 Version 5');
assertEq(v3QrRemote.size, 37, 'Version 5 矩阵 37×37');
assertEq(v3QrRemote.ecLevel, 'M', '遥控二维码默认纠错级别 Level M');
const v3RemoteSvg = renderQrSvg(v3RemoteLink);
assert(v3RemoteSvg.includes('viewBox="0 0 45 45"'), 'V5-M SVG 含 4 模块静区 viewBox 0 0 45 45');
assert(
  v3RemoteSvg.includes('fill="#ffffff"') && /<rect[^>]*width="45"/.test(v3RemoteSvg),
  'V5-M SVG 含纯白静区底板（45×45）',
);
assertEq((v3RemoteSvg.match(/<path\b/g) || []).length, 1, 'V5-M SVG 仅使用单个 path 绘制模块');
const v3StripHref = `https://lyb118.github.io/poker-sng/?room=K7M9P2&ctrl=${v3SecretA}#seat`;
const v3StrippedHref = stripCtrlParamFromUrl(v3StripHref);
assertEq(
  v3StrippedHref,
  'https://lyb118.github.io/poker-sng/?room=K7M9P2#seat',
  'stripCtrlParamFromUrl 准确抹除 ctrl 并保留 room 与 hash',
);
assert(!v3StrippedHref.includes('ctrl=') && !v3StrippedHref.includes(v3SecretA), '擦除后的 URL 不含密钥明文');
assertEq(
  stripCtrlParamFromUrl('https://lyb118.github.io/poker-sng/?ctrl=7H4P9W2X6M8N&room=K7M9P2'),
  'https://lyb118.github.io/poker-sng/?room=K7M9P2',
  'stripCtrlParamFromUrl 兼容 ctrl 在前的参数顺序',
);
const v3NoCtrlHref = 'https://lyb118.github.io/poker-sng/?room=K7M9P2';
assertEq(stripCtrlParamFromUrl(v3NoCtrlHref), v3NoCtrlHref, '无 ctrl 参数时 URL 原样返回');

/* ------------------------------------------------------------------ */
console.log('\n[24] 鉴权拦截与重置遥控码秒踢旧设备');
/* ------------------------------------------------------------------ */
const v3RoomCode = 'K7M9P2';
const v3CidA = 'c8K3M9Q2N4';
const v3MetaTemplate = {
  processedJoins: {},
  kickedClients: {},
  ctrlVerifier: v3VerifierA,
  processedCmds: {},
  cmdAcks: {},
  remotePresence: {},
};
const v3SecretSnapStore = createStore({ persist: false });
v3SecretSnapStore.setPlayers(['甲', '乙']);
const v3SecretSnap = buildRoomSnapshot(v3SecretSnapStore.getState(), {
  roomCode: v3RoomCode,
  seq: 2,
  nowMs: 1798530000000,
  syncMeta: v3MetaTemplate,
});
assertEq(v3SecretSnap.v, 2, 'v3 房间快照协议保持 v=2');
assertEq(v3SecretSnap.syncMeta.ctrlVerifier, v3VerifierA, '房间快照仅携带 syncMeta.ctrlVerifier 指纹');
const v3SecretSnapJson = JSON.stringify(v3SecretSnap);
assert(!v3SecretSnapJson.includes(v3SecretA), '房间快照 JSON 绝不泄露 remoteSecret 明文');
assert(
  !('remoteSecret' in v3SecretSnap) && !('remoteSecret' in v3SecretSnap.syncMeta),
  '房间快照顶层与 syncMeta 均无 remoteSecret 字段',
);
const v3DirtyMeta = sanitizeSyncMeta({
  ...v3MetaTemplate,
  remoteSecret: v3SecretA,
  ctrlVerifier: v3VerifierA,
});
assert(
  !JSON.stringify(v3DirtyMeta).includes(v3SecretA) && !('remoteSecret' in v3DirtyMeta),
  'sanitizeSyncMeta 白名单剥离 remoteSecret 明文',
);
let v3BadAuthExec = 0;
const v3BadAuthRow = {
  room_id: buildCmdRowId(v3RoomCode, v3CidA),
  payload: {
    v: 3,
    type: 'cmd',
    roomCode: v3RoomCode,
    clientId: v3CidA,
    auth: '8PE6B2BLRR2Z',
    deviceLabel: '局主手机',
    cmds: [{
      seq: 1,
      type: 'timer.adjust',
      payload: { deltaMs: 60000 },
      sentAt: 1798530420000,
      serverSentAtMs: 1798530420000,
      hostSentAtMs: 1798530420000,
    }],
  },
};
const v3BadAuthRes = reconcileRemoteCommands({
  cmdRows: [v3BadAuthRow],
  syncMeta: v3MetaTemplate,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: 1798530420300,
  hostOffsetMs: 0,
  executeCommand: () => { v3BadAuthExec += 1; return { ok: true, message: 'x' }; },
});
assertEq(v3BadAuthExec, 0, '非法 auth 的 psng:cmd 行被拦截，不执行回调');
assertEq(v3BadAuthRes.executedCount, 0, '非法 auth executedCount=0');
assert(!v3BadAuthRes.syncMeta.processedCmds[v3CidA], '非法 auth 不推进 processedCmds');
assertEq(v3BadAuthRes.syncMeta.cmdAcks[v3CidA]?.code, 'AUTH_INVALID', '非法 auth 回写 cmdAcks.code=AUTH_INVALID');
assertEq(v3BadAuthRes.syncMeta.cmdAcks[v3CidA]?.lastSeq, 1, '非法 auth 回执 lastSeq 记录行内最大序号');
assertEq(v3BadAuthRes.syncMeta.cmdAcks[v3CidA]?.ok, false, '非法 auth 回执 ok=false');
assertEq(
  v3BadAuthRes.syncMeta.cmdAcks[v3CidA]?.message,
  '遥控授权已失效，请重新扫码',
  '非法 auth 精确错误文案',
);
const v3NewSecretA = generateRemoteSecret();
const v3NewVerifierA = computeCtrlVerifier(v3RoomCode, v3NewSecretA);
assert(v3NewVerifierA !== v3VerifierA, '重置 remoteSecret 后 ctrlVerifier 指纹变化');
assert(!verifyCtrlSecret(v3RoomCode, v3SecretA, v3NewVerifierA), '重置后旧密钥对新指纹 verifyCtrlSecret=false');
assert(verifyCtrlSecret(v3RoomCode, v3NewSecretA, v3NewVerifierA), '重置后新密钥对新指纹 verifyCtrlSecret=true');
let v3OldKeyExec = 0;
const v3OldKeyRow = {
  room_id: buildCmdRowId(v3RoomCode, v3CidA),
  payload: {
    v: 3,
    type: 'cmd',
    roomCode: v3RoomCode,
    clientId: v3CidA,
    auth: v3SecretA,
    deviceLabel: '局主手机',
    cmds: [{
      seq: 1,
      type: 'timer.setRunning',
      payload: { running: true },
      sentAt: 1798530420000,
      serverSentAtMs: 1798530420000,
      hostSentAtMs: 1798530420000,
    }],
  },
};
const v3OldKeyRes = reconcileRemoteCommands({
  cmdRows: [v3OldKeyRow],
  syncMeta: { ...v3MetaTemplate, ctrlVerifier: v3NewVerifierA },
  roomCode: v3RoomCode,
  remoteSecret: v3NewSecretA,
  nowMs: 1798530420300,
  hostOffsetMs: 0,
  executeCommand: () => { v3OldKeyExec += 1; return { ok: true, message: 'x' }; },
});
assertEq(v3OldKeyExec, 0, '重置遥控码后旧密钥再发指令被拒绝执行');
assertEq(v3OldKeyRes.syncMeta.cmdAcks[v3CidA]?.code, 'AUTH_INVALID', '旧密钥指令回执 AUTH_INVALID');

/* ------------------------------------------------------------------ */
console.log('\n[25] 快速连点滚动指令队列与幂等防重放');
/* ------------------------------------------------------------------ */
const v3QNow = 1798530420000;
const v3QCidA = 'c8K3M9Q2N4';
const v3QCidB = 'c9K3M9Q2N4';
const v3CmdRow = (cid, cmds) => ({
  room_id: buildCmdRowId(v3RoomCode, cid),
  payload: {
    v: 3,
    type: 'cmd',
    roomCode: v3RoomCode,
    clientId: cid,
    auth: v3SecretA,
    deviceLabel: '局主手机',
    updatedAt: v3QNow,
    cmds,
  },
});
const v3QueueMeta = {
  ctrlVerifier: v3VerifierA,
  processedCmds: {},
  cmdAcks: {},
  remotePresence: {},
};
const v3QueueExec = [];
const v3QueueRow = v3CmdRow(v3QCidA, [
  { seq: 1, type: 'timer.adjust', payload: { deltaMs: 60000 }, sentAt: v3QNow, serverSentAtMs: v3QNow, hostSentAtMs: v3QNow },
  { seq: 2, type: 'timer.adjust', payload: { deltaMs: 60000 }, sentAt: v3QNow + 1, serverSentAtMs: v3QNow + 1, hostSentAtMs: v3QNow + 1 },
  { seq: 3, type: 'player.eliminate', payload: { playerId: 'p2' }, sentAt: v3QNow + 2, serverSentAtMs: v3QNow + 2, hostSentAtMs: v3QNow + 2 },
]);
const v3QueueR1 = reconcileRemoteCommands({
  cmdRows: [v3QueueRow],
  syncMeta: v3QueueMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3QNow + 300,
  hostOffsetMs: 0,
  executeCommand: (cmd, ctx) => {
    v3QueueExec.push(`${cmd.seq}:${cmd.type}:${ctx.clientId}`);
    return { ok: true, message: `ok-${cmd.seq}` };
  },
});
assertEq(v3QueueR1.executedCount, 3, '单行 3 条指令按 seq 全部执行，零丢指令');
assertEq(
  v3QueueExec.join(','),
  `1:timer.adjust:${v3QCidA},2:timer.adjust:${v3QCidA},3:player.eliminate:${v3QCidA}`,
  '同批指令按 seq 升序执行',
);
assertEq(v3QueueR1.syncMeta.processedCmds[v3QCidA]?.lastSeq, 3, 'processedCmds.lastSeq 推进到 3');
const v3QueueAck = v3QueueR1.syncMeta.cmdAcks[v3QCidA];
assertEq(v3QueueAck.lastSeq, 3, 'cmdAcks.lastSeq=3');
assert(v3QueueAck.ok === true && v3QueueAck.code === null, 'cmdAcks 顶层 ok=true code=null');
assertEq(v3QueueAck.results.length, 3, 'cmdAcks.results 记录 3 条逐 seq 回执');
assertEq(v3QueueAck.results.map((r) => r.seq).join(','), '1,2,3', 'results 按 seq 记录 1,2,3');
assertEq(v3QueueAck.results[2]?.message, 'ok-3', 'results 保留逐条回执消息');
const v3QueueExecCount = v3QueueExec.length;
const v3QueueR2 = reconcileRemoteCommands({
  cmdRows: [v3QueueRow],
  syncMeta: v3QueueR1.syncMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3QNow + 600,
  hostOffsetMs: 0,
  executeCommand: () => { v3QueueExec.push('REPLAY'); return { ok: true, message: 'bad' }; },
});
assertEq(v3QueueR2.executedCount, 0, '相同 psng:cmd 行重放第二遍 executedCount=0');
assertEq(v3QueueExec.length, v3QueueExecCount, '重放零回调执行');
assert(!v3QueueR2.changed && !v3QueueR2.presenceUpdated, '重放 changed=false 且 presenceUpdated=false');
const v3QueuePersisted = sanitizeSyncMeta(JSON.parse(JSON.stringify(v3QueueR1.syncMeta)));
assertEq(v3QueuePersisted.processedCmds[v3QCidA]?.lastSeq, 3, '模拟 F5 刷新持久化恢复 processedCmds.lastSeq=3');
assertEq(v3QueuePersisted.ctrlVerifier, v3VerifierA, '模拟 F5 刷新持久化恢复 ctrlVerifier');
const v3QueueR3 = reconcileRemoteCommands({
  cmdRows: [v3QueueRow],
  syncMeta: v3QueuePersisted,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3QNow + 900,
  hostOffsetMs: 0,
  executeCommand: () => { v3QueueExec.push('REPLAY2'); return { ok: true, message: 'bad' }; },
});
assertEq(v3QueueR3.executedCount, 0, '刷新恢复后旧 seq 仍幂等跳过不重放');
const v3QueueSeq4 = Math.max(0, v3QueuePersisted.processedCmds[v3QCidA].lastSeq) + 1;
const v3QueueRow4 = v3CmdRow(v3QCidA, [{
  seq: v3QueueSeq4,
  type: 'timer.adjust',
  payload: { deltaMs: 60000 },
  sentAt: v3QNow + 1000,
  serverSentAtMs: v3QNow + 1000,
  hostSentAtMs: v3QNow + 1000,
}]);
let v3QueueR4Calls = 0;
const v3QueueR4 = reconcileRemoteCommands({
  cmdRows: [v3QueueRow4],
  syncMeta: v3QueuePersisted,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3QNow + 1200,
  hostOffsetMs: 0,
  executeCommand: (cmd) => {
    v3QueueR4Calls += 1;
    return { ok: true, message: `ok-${cmd.seq}` };
  },
});
assertEq(v3QueueSeq4, 4, '遥控手机刷新后 Math.max(0, remoteProcessedSeq)+1 生成 seq=4');
assertEq(v3QueueR4Calls, 1, '刷新后 seq=4 指令正常执行一次');
assertEq(v3QueueR4.syncMeta.processedCmds[v3QCidA]?.lastSeq, 4, '刷新后 processedCmds.lastSeq 更新为 4');
assertEq(v3QueueR4.syncMeta.cmdAcks[v3QCidA]?.results.slice(-1)[0]?.seq, 4, '刷新后 seq=4 回执记录');
const v3TwoRowA = v3CmdRow(v3QCidA, [{
  seq: 5,
  type: 'timer.setRunning',
  payload: { running: true },
  sentAt: v3QNow + 2000,
  serverSentAtMs: v3QNow + 2000,
  hostSentAtMs: v3QNow + 2000,
}]);
const v3TwoRowB = v3CmdRow(v3QCidB, [{
  seq: 1,
  type: 'timer.setRunning',
  payload: { running: false },
  sentAt: v3QNow + 2000,
  serverSentAtMs: v3QNow + 2000,
  hostSentAtMs: v3QNow + 2000,
}]);
const v3TwoCalls = [];
const v3TwoRes = reconcileRemoteCommands({
  cmdRows: [v3TwoRowB, v3TwoRowA],
  syncMeta: v3QueueR4.syncMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3QNow + 2200,
  hostOffsetMs: 0,
  executeCommand: (cmd, ctx) => {
    v3TwoCalls.push(`${ctx.clientId}:${cmd.seq}:${cmd.type}`);
    return { ok: true, message: 'ok' };
  },
});
assertEq(v3TwoRes.executedCount, 2, '两台不同 clientId 遥控手机同时发令全部执行，互不覆盖');
assertEq(v3TwoRes.syncMeta.processedCmds[v3QCidA]?.lastSeq, 5, '设备 A 水位独立推进到 5');
assertEq(v3TwoRes.syncMeta.processedCmds[v3QCidB]?.lastSeq, 1, '设备 B 水位独立推进到 1');
assertEq(v3TwoRes.syncMeta.cmdAcks[v3QCidA]?.lastSeq, 5, '设备 A 回执独立');
assertEq(v3TwoRes.syncMeta.cmdAcks[v3QCidB]?.lastSeq, 1, '设备 B 回执独立');
assertEq(Object.keys(v3TwoRes.syncMeta.remotePresence).length, 2, '两台遥控设备 presence 同时保留');

/* ------------------------------------------------------------------ */
console.log('\n[26] 重置本局防死循环 + 45s 过期拦截 + 踢扫码玩家不复活');
/* ------------------------------------------------------------------ */
const v3LoopMeta = {
  processedJoins: {
    [v3QCidA]: { lastSeq: 1, outcome: 'seated', playerId: 'p2', reason: null, at: 1 },
  },
  kickedClients: {
    cCCCCCCC44: { minJoinSeq: 2, kickedAt: 2, reason: 'kicked' },
  },
  ctrlVerifier: v3VerifierA,
  processedCmds: {
    [v3QCidA]: { lastSeq: 9, at: 100 },
  },
  cmdAcks: {
    [v3QCidA]: {
      lastSeq: 9,
      ok: true,
      code: null,
      type: 'timer.adjust',
      message: '时间 +1 分钟',
      at: 100,
      results: [{ seq: 9, ok: true, code: null, type: 'timer.adjust', message: '时间 +1 分钟' }],
    },
  },
  remotePresence: {
    [v3QCidA]: { label: '局主手机', connectedAt: 100, lastSeenAt: 100 },
  },
};
const v3LoopResetMeta = buildTournamentResetSyncMeta({
  syncMeta: v3LoopMeta,
  players: [{ id: 'p2', name: '阿强', seat: 2, clientId: v3QCidA }],
  nowMs: 1798530500000,
});
assertEq(Object.keys(v3LoopResetMeta.kickedClients).length, 0, '重置本局清空 kickedClients');
assertEq(v3LoopResetMeta.processedJoins[v3QCidA]?.outcome, 'reset', '重置本局 processedJoins 标 reset');
assertEq(v3LoopResetMeta.processedJoins[v3QCidA]?.lastSeq, 1, '重置本局保留 processedJoins.lastSeq');
assertEq(v3LoopResetMeta.ctrlVerifier, v3LoopMeta.ctrlVerifier, '重置本局完整保留 ctrlVerifier');
assertEq(
  JSON.stringify(v3LoopResetMeta.processedCmds),
  JSON.stringify(v3LoopMeta.processedCmds),
  '重置本局完整保留 processedCmds',
);
assertEq(
  JSON.stringify(v3LoopResetMeta.cmdAcks),
  JSON.stringify(v3LoopMeta.cmdAcks),
  '重置本局完整保留 cmdAcks',
);
assertEq(
  JSON.stringify(v3LoopResetMeta.remotePresence),
  JSON.stringify(v3LoopMeta.remotePresence),
  '重置本局完整保留 remotePresence',
);
assert(v3LoopResetMeta.processedCmds !== v3LoopMeta.processedCmds, '重置本局深拷贝 processedCmds 不共享引用');
const v3LoopNow = 1798530600000;
let v3ResetExecCalls = 0;
const v3ResetLoopRow = v3CmdRow(v3QCidA, [{
  seq: 10,
  type: 'tournament.reset',
  payload: {},
  sentAt: v3LoopNow,
  serverSentAtMs: v3LoopNow,
  hostSentAtMs: v3LoopNow,
}]);
v3ResetLoopRow.payload.updatedAt = v3LoopNow;
const v3ResetLoopExecute = (cmd, ctx) => {
  if (cmd.type !== 'tournament.reset') return { ok: true, message: 'ok' };
  v3ResetExecCalls += 1;
  const resetMeta = buildTournamentResetSyncMeta({
    syncMeta: ctx.syncMeta || v3LoopResetMeta,
    players: [],
    nowMs: v3LoopNow,
  });
  if (ctx && ctx.syncMeta) {
    ctx.syncMeta.processedJoins = resetMeta.processedJoins;
    ctx.syncMeta.kickedClients = resetMeta.kickedClients;
    ctx.syncMeta.ctrlVerifier = resetMeta.ctrlVerifier;
  }
  return { ok: true, message: '已重置本局，开始新局' };
};
const v3LoopR1 = reconcileRemoteCommands({
  cmdRows: [v3ResetLoopRow],
  syncMeta: v3LoopResetMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3LoopNow,
  hostOffsetMs: 0,
  executeCommand: v3ResetLoopExecute,
});
assertEq(v3LoopR1.executedCount, 1, 'tournament.reset 首次执行一次');
assertEq(v3ResetExecCalls, 1, 'tournament.reset 回调执行一次');
assertEq(v3LoopR1.syncMeta.processedCmds[v3QCidA]?.lastSeq, 10, '重置执行后 processedCmds.lastSeq 推进为 10');
assertEq(v3LoopR1.syncMeta.processedJoins[v3QCidA]?.outcome, 'reset', '重置执行后 processedJoins 保留 reset 标记');
assertEq(v3LoopR1.syncMeta.ctrlVerifier, v3VerifierA, '防死循环执行后 ctrlVerifier 仍保留');
assertEq(
  v3LoopR1.syncMeta.cmdAcks[v3QCidA]?.results.slice(-1)[0]?.type,
  'tournament.reset',
  '重置执行回执写入 cmdAcks.results',
);
const v3LoopPersisted = sanitizeSyncMeta(JSON.parse(JSON.stringify(v3LoopR1.syncMeta)));
const v3LoopR2 = reconcileRemoteCommands({
  cmdRows: [v3ResetLoopRow],
  syncMeta: v3LoopPersisted,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3LoopNow + 1500,
  hostOffsetMs: 0,
  executeCommand: v3ResetLoopExecute,
});
assertEq(v3LoopR2.executedCount, 0, '下一轮再读同一 psng:cmd 行 executedCount=0');
assertEq(v3ResetExecCalls, 1, '重置本局绝不无限死循环（回调仍只调用 1 次）');
const v3TtlExec = [];
const v3TtlRow = (cmd) => ({
  room_id: buildCmdRowId(v3RoomCode, v3QCidA),
  payload: {
    v: 3,
    type: 'cmd',
    roomCode: v3RoomCode,
    clientId: v3QCidA,
    auth: v3SecretA,
    deviceLabel: '局主手机',
    cmds: [cmd],
  },
});
const v3ServerBase = 1798530700000;
const v3HostLocal = v3ServerBase + 45000;
const v3HostOffset = -45000;
const v3ExpiredServerRow = v3TtlRow({
  seq: 1,
  type: 'timer.adjust',
  payload: { deltaMs: 60000 },
  sentAt: v3ServerBase - 46000,
  serverSentAtMs: v3ServerBase - 46000,
  hostSentAtMs: v3ServerBase - 46000,
});
const v3ExpiredServer = reconcileRemoteCommands({
  cmdRows: [v3ExpiredServerRow],
  syncMeta: v3QueueMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3HostLocal,
  hostOffsetMs: v3HostOffset,
  executeCommand: () => { v3TtlExec.push('expired-server'); return { ok: true, message: 'x' }; },
});
assertEq(v3TtlExec.length, 0, '超过 45s 陈旧指令在服务器时钟轴下不执行');
assertEq(v3ExpiredServer.executedCount, 0, '服务器时钟轴过期指令 executedCount=0');
assertEq(v3ExpiredServer.syncMeta.processedCmds[v3QCidA]?.lastSeq, 1, '过期指令仍推进 lastSeq=1');
assertEq(v3ExpiredServer.syncMeta.cmdAcks[v3QCidA]?.code, 'CMD_EXPIRED', '过期指令回写 CMD_EXPIRED');
assertEq(v3ExpiredServer.syncMeta.cmdAcks[v3QCidA]?.ok, false, '过期指令回执 ok=false');
assertEq(
  v3ExpiredServer.syncMeta.cmdAcks[v3QCidA]?.message,
  '指令已过期，请重新操作',
  '过期指令精确文案',
);
const v3ExpiredHostRow = v3TtlRow({
  seq: 1,
  type: 'timer.adjust',
  payload: { deltaMs: 60000 },
  sentAt: v3HostLocal - 46000,
  serverSentAtMs: v3HostLocal - 46000,
  hostSentAtMs: v3HostLocal - 46000,
});
const v3ExpiredHost = reconcileRemoteCommands({
  cmdRows: [v3ExpiredHostRow],
  syncMeta: v3QueueMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3HostLocal,
  executeCommand: () => { v3TtlExec.push('expired-host'); return { ok: true, message: 'x' }; },
});
assertEq(v3TtlExec.length, 0, '超过 45s 陈旧指令在回退大屏时钟轴下不执行');
assertEq(v3ExpiredHost.executedCount, 0, '回退大屏时钟轴过期指令 executedCount=0');
assertEq(v3ExpiredHost.syncMeta.cmdAcks[v3QCidA]?.code, 'CMD_EXPIRED', '回退时钟轴过期回执 CMD_EXPIRED');
assertEq(v3ExpiredHost.syncMeta.cmdAcks[v3QCidA]?.message, '指令已过期，请重新操作', '回退时钟轴过期文案');
const v3PhoneLocal = v3ServerBase - 20000;
const v3PhoneOffset = 20000;
const v3FreshServerRow = v3TtlRow({
  seq: 2,
  type: 'timer.adjust',
  payload: { deltaMs: 60000 },
  sentAt: v3PhoneLocal,
  serverSentAtMs: Math.round(v3PhoneLocal + v3PhoneOffset),
  hostSentAtMs: Math.round(v3HostLocal - 200),
});
let v3FreshCalls = 0;
const v3FreshServer = reconcileRemoteCommands({
  cmdRows: [v3FreshServerRow],
  syncMeta: v3QueueMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3HostLocal + 200,
  hostOffsetMs: v3HostOffset,
  executeCommand: () => { v3FreshCalls += 1; return { ok: true, message: 'ok' }; },
});
assertEq(v3FreshCalls, 1, '主机 +45s、手机 -20s 的新鲜指令经 serverSentAtMs 校准不被误杀');
assertEq(v3FreshServer.executedCount, 1, '服务器时钟轴新鲜指令正常执行');
const v3FreshHostRow = v3TtlRow({
  seq: 3,
  type: 'timer.adjust',
  payload: { deltaMs: 60000 },
  sentAt: v3PhoneLocal,
  serverSentAtMs: v3PhoneLocal,
  hostSentAtMs: v3HostLocal + 200,
});
const v3FreshHost = reconcileRemoteCommands({
  cmdRows: [v3FreshHostRow],
  syncMeta: v3QueueMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3HostLocal + 300,
  executeCommand: () => { v3FreshCalls += 1; return { ok: true, message: 'ok' }; },
});
assertEq(v3FreshHost.executedCount, 1, '未校准 Date 时新鲜指令经 hostSentAtMs 不被误杀');
assertEq(v3FreshCalls, 2, '两条跨时钟偏差新鲜指令均执行成功');
const v3KickCid = 'c8K3M9Q2N4';
const v3KickStore = createStore({ persist: false });
v3KickStore.setPlayers(['局主', '阿强']);
v3KickStore.applyRemoteSnapshot({
  players: [
    { id: 'p1', name: '局主', seat: 1, rebuys: 0, eliminated: false, place: null },
    { id: 'p2', name: '阿强', seat: 2, rebuys: 0, eliminated: false, place: null, clientId: v3KickCid, source: 'qr' },
  ],
  nextPlayerId: 3,
  nextSeat: 3,
});
const v3KickMeta = {
  processedJoins: {
    [v3KickCid]: { lastSeq: 1, outcome: 'seated', playerId: 'p2', reason: null, at: 1 },
  },
  kickedClients: {},
  ctrlVerifier: v3VerifierA,
  processedCmds: {},
  cmdAcks: {},
  remotePresence: {},
};
const v3KickCtrl = createSyncController({
  role: 'host',
  roomCode: v3RoomCode,
  getState: () => v3KickStore.getState(),
  getSyncMeta: () => v3KickMeta,
  getRemoteSecret: () => v3SecretA,
});
const v3KickNow = 1798530800000;
const v3KickCmdRow = v3TtlRow({
  seq: 1,
  type: 'player.remove',
  payload: { playerId: 'p2' },
  sentAt: v3KickNow,
  serverSentAtMs: v3KickNow,
  hostSentAtMs: v3KickNow,
});
const v3KickRes = reconcileRemoteCommands({
  cmdRows: [v3KickCmdRow],
  syncMeta: v3KickMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3KickNow,
  hostOffsetMs: 0,
  executeCommand: (cmd, ctx) => {
    const player = v3KickStore.getState().players.find((p) => p.id === cmd.payload.playerId);
    if (!player) return { ok: false, code: 'PLAYER_NOT_FOUND', message: '找不到该玩家' };
    if (player.clientId) {
      const kicked = sanitizeSyncMeta(v3KickCtrl.kickFold(ctx.syncMeta, player.clientId));
      ctx.syncMeta.kickedClients = kicked.kickedClients;
    }
    v3KickStore.removePlayer(player.id);
    return { ok: true, message: `已移除 ${player.name}` };
  },
});
assertEq(v3KickRes.executedCount, 1, '远程 player.remove 指令执行成功');
assert(!v3KickStore.getState().players.some((p) => p.id === 'p2'), '远程 player.remove 后玩家已从 store 移除');
assertEq(v3KickRes.syncMeta.kickedClients[v3KickCid]?.minJoinSeq, 2, '远程移除扫码玩家联动 kickFold 写入 kickedClients');
const v3KickReplayJoin = reconcileJoinRequests({
  state: v3KickStore.getState(),
  syncMeta: v3KickRes.syncMeta,
  joinRows: [{
    room_id: buildJoinRowId(v3RoomCode, v3KickCid),
    payload: { v: 2, type: 'join', roomCode: v3RoomCode, clientId: v3KickCid, nickname: '阿强', joinSeq: 1, requestedAt: v3KickNow - 1000 },
    updated_at: new Date(v3KickNow - 1000).toISOString(),
  }],
  roomCode: v3RoomCode,
  nowMs: v3KickNow + 100,
  joinOpen: true,
});
assert(
  !v3KickReplayJoin.stateChanged && !v3KickReplayJoin.state.players.some((p) => p.clientId === v3KickCid),
  '远程移除后旧 psng:join 行重放该扫码玩家绝不复活',
);
assertEq(v3KickReplayJoin.decisions[0]?.reason, 'KICKED', '被踢玩家旧 join 行判定 blocked/KICKED');
v3KickCtrl.destroy();

/* ------------------------------------------------------------------ */
console.log('\n[27] 远程结算发布（模式 A/B）与 bindPlayerClient');
/* ------------------------------------------------------------------ */
const v3BindStore = createStore({ persist: false });
v3BindStore.setPlayers(['甲', '乙', '丙']);
const v3BindCidA = 'c8K3M9Q2N4';
const v3BindCidB = 'c9K3M9Q2N4';
const v3BindRes1 = v3BindStore.bindPlayerClient('p1', v3BindCidA);
assert(v3BindRes1.ok, 'bindPlayerClient 正常绑定座位');
assertEq(v3BindStore.getState().players.find((p) => p.id === 'p1')?.clientId, v3BindCidA, '绑定写入 player.clientId');
assertEq(v3BindStore.bindPlayerClient('p1', 'bad').error, '无效的设备标识', 'bindPlayerClient 校验无效设备标识');
assertEq(v3BindStore.bindPlayerClient('p9', v3BindCidA).error, '找不到该玩家', 'bindPlayerClient 找不到玩家');
assertEq(v3BindStore.bindPlayerClient('p2', v3BindCidA).error, '你已绑定其他座位', 'bindPlayerClient 防一机多座');
assertEq(v3BindStore.bindPlayerClient('p1', v3BindCidB).error, '该座位已绑定其他设备', 'bindPlayerClient 防抢占已绑定座位');
assert(v3BindStore.bindPlayerClient('p1', v3BindCidA).ok, 'bindPlayerClient 同设备重复绑定幂等成功');
const v3BindBill = settleModeA({
  players: [
    { id: 'p1', name: '甲', rebuys: 0, place: 1 },
    { id: 'p2', name: '乙', rebuys: 0, place: 2 },
    { id: 'p3', name: '丙', rebuys: 0, place: 3 },
  ],
  buyIn: 100,
  prizeSplit: { first: 50, second: 20, fund: 30 },
  hostId: 'p1',
});
v3BindStore.setPublishedSettlement({ ...v3BindBill, publishedAt: v3KickNow });
assert(v3BindStore.bindPlayerClient('p2', v3BindCidB).ok, 'bindPlayerClient 绑定新座位成功');
assertEq(v3BindStore.getState().publishedSettlement?.mode, 'A', 'bindPlayerClient 不误清已发布 publishedSettlement');
assert(
  v3BindStore.bindPlayerClient('p2', null).ok
  && !('clientId' in v3BindStore.getState().players.find((p) => p.id === 'p2')),
  'bindPlayerClient 传 null 解绑并删除 clientId',
);
const v3SettleAStore = createStore({ persist: false });
v3SettleAStore.setPlayers(['甲', '乙', '丙']);
assert(v3SettleAStore.updateSettings({ hostId: 'p2' }).ok, '远程模式 A 前置：切换收款局主 hostId=p2');
v3SettleAStore.eliminate('p3');
assert(!v3SettleAStore.getState().finished, '剩 2 名存活玩家时尚未封冠');
const v3SettleAAlive = v3SettleAStore.getState().players.filter((p) => !p.eliminated);
const v3ChampPick = v3SettleAAlive[0].id;
const v3SecondPick = v3SettleAAlive[1].id;
const v3ElimPick = v3SettleAStore.eliminate(v3SecondPick);
assert(v3ElimPick.ok && v3SettleAStore.getState().finished, '远程单挑指定自动淘汰亚军完成封冠');
assertEq(v3SettleAStore.getState().championId, v3ChampPick, '指定冠军写入 championId');
const v3SettleAResult = settleModeA({
  players: v3SettleAStore.getState().players.map((p) => ({ id: p.id, name: p.name, rebuys: p.rebuys, place: p.place })),
  buyIn: v3SettleAStore.getState().settings.buyIn,
  prizeSplit: v3SettleAStore.getState().settings.prizeSplit,
  rebuyToFund: v3SettleAStore.getState().settings.rebuyToFund,
  hostId: v3SettleAStore.getState().settings.hostId,
});
assert(
  v3SettleAStore.setPublishedSettlement({ ...v3SettleAResult, publishedAt: v3KickNow }).ok
  && v3SettleAStore.getState().publishedSettlement?.mode === 'A',
  '远程模式 A 成功生成并写入 publishedSettlement',
);
assertEq(v3SettleAStore.getState().publishedSettlement?.transfers.host.id, 'p2', '远程模式 A 携带切换后的收款局主 hostId');
assertEq(
  v3SettleAStore.getState().publishedSettlement?.players.find((p) => p.place === 1)?.id,
  v3ChampPick,
  '远程模式 A 冠军与单挑指定一致',
);
const v3SettleBStore = createStore({ persist: false });
v3SettleBStore.setPlayers(['A', 'B', 'C', 'D', 'E', 'F']);
const v3SettleBChipsOk = [
  { id: 'p1', name: 'A', stack: 30000 },
  { id: 'p2', name: 'B', stack: 30000 },
  { id: 'p3', name: 'C', stack: 20000 },
  { id: 'p4', name: 'D', stack: 20000 },
  { id: 'p5', name: 'E', stack: 10000 },
  { id: 'p6', name: 'F', stack: 10000 },
];
for (const method of ['chip', 'icm']) {
  const resultB = settleModeB({
    players: v3SettleBStore.getState().players.map((p) => ({ id: p.id, name: p.name, rebuys: p.rebuys })),
    buyIn: 100,
    prizeSplit: { first: 50, second: 20, fund: 30 },
    rebuyToFund: false,
    hostId: 'p1',
    chips: v3SettleBChipsOk,
    startingStack: 20000,
    method,
  });
  assertEq(resultB.mode, 'B', `远程模式 B ${method} 筹码守恒结算成功`);
  v3SettleBStore.setPublishedSettlement({ ...resultB, publishedAt: v3KickNow });
  assertEq(
    v3SettleBStore.getState().publishedSettlement?.method,
    method === 'icm' ? 'icm' : 'chip',
    `远程模式 B ${method} 写入 publishedSettlement`,
  );
}
const v3SettleBPubBefore = JSON.stringify(v3SettleBStore.getState().publishedSettlement);
const v3SettleBMismatchStacks = v3SettleBChipsOk.map((item) => (
  item.id === 'p1' ? { ...item, stack: 25000 } : item
));
const v3SettleBMismatchRow = v3TtlRow({
  seq: 1,
  type: 'settlement.publishB',
  payload: { hostId: 'p1', method: 'chip', stacks: v3SettleBMismatchStacks },
  sentAt: v3KickNow,
  serverSentAtMs: v3KickNow,
  hostSentAtMs: v3KickNow,
});
const v3SettleBMismatchRes = reconcileRemoteCommands({
  cmdRows: [v3SettleBMismatchRow],
  syncMeta: v3QueueMeta,
  roomCode: v3RoomCode,
  remoteSecret: v3SecretA,
  nowMs: v3KickNow,
  hostOffsetMs: 0,
  executeCommand: (cmd) => {
    try {
      settleModeB({
        players: v3SettleBStore.getState().players.map((p) => ({ id: p.id, name: p.name, rebuys: p.rebuys })),
        buyIn: 100,
        prizeSplit: { first: 50, second: 20, fund: 30 },
        rebuyToFund: false,
        hostId: 'p1',
        chips: cmd.payload.stacks,
        startingStack: 20000,
        method: 'chip',
      });
      return { ok: true, message: '已向全桌发布模式 B 结算账单' };
    } catch (e) {
      return { ok: false, code: e.code || 'SETTLE_B_FAILED', message: e.message };
    }
  },
});
const v3SettleBAck = v3SettleBMismatchRes.syncMeta.cmdAcks[v3QCidA];
assertEq(v3SettleBAck.ok, false, '模式 B 筹码不守恒回执 ok=false');
assertEq(v3SettleBAck.code, 'STACK_MISMATCH', '模式 B 筹码不守恒回执 STACK_MISMATCH');
assertEq(
  v3SettleBAck.message,
  '筹码总数与场上总筹码不一致：填写合计 115000，场上总筹码 120000，差额 -5000',
  '模式 B 筹码不守恒返回含精确差额的报错文案',
);
assertEq(JSON.stringify(v3SettleBStore.getState().publishedSettlement), v3SettleBPubBefore, '模式 B 失败不覆盖已发布账单');
const v3SettingsStore = createStore({ persist: false });
v3SettingsStore.setPlayers(['甲', '乙']);
const v3SoundBefore = v3SettingsStore.getState().settings.soundEnabled;
const v3VoiceBefore = v3SettingsStore.getState().settings.voiceEnabled;
const v3CleanSettingsPatch = {
  tournamentName: '遥控改名局',
  buyIn: 200,
  startingStack: 20000,
  maxRebuys: 2,
  defaultSeats: 6,
  prizeSplit: { first: 50, second: 20, fund: 30 },
  rebuyToFund: false,
  autoAdvance: true,
};
const v3SettingsRes = v3SettingsStore.updateSettings(v3CleanSettingsPatch);
assert(v3SettingsRes.ok, 'settings.update 白名单字段更新成功');
assertEq(v3SettingsStore.getState().settings.buyIn, 200, 'settings.update 更新 buyIn');
assertEq(v3SettingsStore.getState().settings.tournamentName, '遥控改名局', 'settings.update 更新局名');
assertEq(v3SettingsStore.getState().settings.soundEnabled, v3SoundBefore, 'settings.update 白名单剥离不影响大屏 soundEnabled');
assertEq(v3SettingsStore.getState().settings.voiceEnabled, v3VoiceBefore, 'settings.update 白名单剥离不影响大屏 voiceEnabled');
assert(
  appSource.includes('REMOTE_SETTINGS_WHITELIST') && /显式剥离 soundEnabled \/ voiceEnabled/.test(appSource),
  'app.js 的 settings.update 显式白名单并剥离 soundEnabled / voiceEnabled',
);

/* ------------------------------------------------------------------ */
console.log('\n[28] 三角色守卫、防偷扫 UI 与离线死锁探测静态断言');
/* ------------------------------------------------------------------ */
assertEq(STATE_VERSION, 3, 'STATE_VERSION 保持 3 不变');
for (const token of [
  'stripCtrlParamFromUrl',
  'history.replaceState',
  'downgradeRemoteToGuest',
  'resetRemoteSecretFlow',
  'executeHostRemoteCommand',
  'REMOTE_CMD_TIMEOUT_MS',
  'REMOTE_HOST_STALE_MS',
  'remote.hello',
  'timer.setRunning',
  'timer.prev',
  'timer.next',
  'timer.adjust',
  'player.add',
  'player.rename',
  'player.remove',
  'player.rebuy',
  'player.eliminate',
  'player.bindClient',
  'seats.fill',
  'seats.randomize',
  'seats.drawBtn',
  'room.setJoinOpen',
  'action.undo',
  'tournament.reset',
  'settlement.publishA',
  'settlement.publishB',
  'settings.update',
]) {
  assert(appSource.includes(token), `app.js 包含 v3 实现：${token}`);
}
assert(appSource.includes('REMOTE_QR_MASK_MS = 30000'), 'app.js 定义 30 秒自动遮盖常量');
assert(appSource.includes("document.body.dataset.role = 'remote'"), 'app.js 支持遥控角色 body[data-role=remote]');
assert(appSource.includes('REMOTE_AUTH_KEY') && appSource.includes('poker-sng/remote-auth'), 'app.js 本地存储键 poker-sng/remote-auth');
assert(/case 'player\.remove'[\s\S]{0,900}kickFold\([\s\S]{0,400}persistHostRuntimeRecord\(\)/.test(appSource), 'executeHostRemoteCommand 的 player.remove 联动 kickFold + persistHostRuntimeRecord');
assert(/function\s+downgradeRemoteToGuest[\s\S]{0,900}clearRemoteAuth\(/.test(appSource), 'downgradeRemoteToGuest 清除本机遥控凭证');
assert(/function\s+downgradeRemoteToGuest[\s\S]{0,1600}startGuestSync\(/.test(appSource), 'downgradeRemoteToGuest 平滑重建观众同步控制器');
assert(/function\s+resetRemoteSecretFlow[\s\S]{0,900}remotePresence:\s*\{\}/.test(appSource), 'resetRemoteSecretFlow 清空 remotePresence 保留 processedCmds');
assert(/function\s+resetRemoteSecretFlow[\s\S]{0,1200}pushNow\(\)/.test(appSource), 'resetRemoteSecretFlow 立即直推新指纹');
assert(appSource.includes('renderRemoteModeAPick') && appSource.includes('remoteChampionPick') && appSource.includes('remoteModeAPick'), 'app.js 含单挑快捷选冠渲染');
for (const id of ['remoteStaleAlert', 'remoteQuickBar', 'btnRemoteUndo', 'btnRemoteJoinLock', 'remotePendingBadge', 'remoteModeAPick']) {
  assert(htmlSource.includes(`id="${id}"`), `index.html 含 #${id}`);
}
assertEq(findUnqualifiedPanelSelectors(cssSource).length, 0, 'css/style.css 保持零裸 .panel 选择器');
for (const token of [
  '.guest-bar.is-remote',
  '.remote-qr-wrap.is-masked',
  '.remote-stale-alert',
  'body[data-role="remote"]',
  '.remote-quick-bar',
  'body[data-role="remote"] #btnRoom',
  'body[data-role="remote"] .host-only-setting',
  '.remote-qr-overlay',
  '.room-mode-tabs',
  '.remote-mode-a-pick',
]) {
  assert(cssSource.includes(token), `css/style.css 含 v3 样式：${token}`);
}
assert(/const CACHE_NAME = 'poker-sng-v3';/.test(swSource), 'sw.js 升级 CACHE_NAME=poker-sng-v3');
const v3SwUrlsFinal = swSource.match(/PRECACHE_URLS\s*=\s*\[([\s\S]*?)\]/);
const v3SwUrlList = v3SwUrlsFinal ? [...v3SwUrlsFinal[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]) : [];
assertEq(v3SwUrlList.length, 13, 'sw.js 保持 13 项预缓存');
assert(v3SwUrlList.every((u) => u.startsWith('./')), 'sw.js 13 项预缓存均为 ./ 相对路径');
assert(swSource.includes('if (url.origin !== self.location.origin) return;'), 'sw.js 保持跨域直通放行');
assert(swSource.includes("caches.match('./index.html')"), 'sw.js 保持 ?room= 导航离线回退 ./index.html');
const v3SyncSource = readFileSync(join(ROOT, 'js/sync.js'), 'utf8');
assert(!/Authorization\s*:/.test(v3SyncSource) && !/method:\s*['"]DELETE['"]/.test(v3SyncSource), 'sync.js 仅 apikey 且不依赖 DELETE');
assert(!/^export\s+default\b/m.test(v3SyncSource) && !/^import\s+\*\s+as\b/m.test(v3SyncSource), 'sync.js 无 export default / import * as');
const v3JsFiles = readdirSync(join(ROOT, 'js')).filter((f) => f.endsWith('.js')).sort();
assertEq(v3JsFiles.length, 8, '不新增独立 JS 文件（保持现有 8 模块）');
assertEq(v3JsFiles.join(','), 'app.js,audio.js,config.js,qrcode.js,settlement.js,store.js,sync.js,timer.js', '8 个模块文件清单稳定');

/* ------------------------------------------------------------------ */
console.log('\n[29] 离线单文件构建回归');
/* ------------------------------------------------------------------ */
const v3BuildRunFinal = spawnSync(process.execPath, [join(ROOT, 'scripts/build-offline.mjs')], {
  cwd: ROOT,
  encoding: 'utf8',
});
assertEq(v3BuildRunFinal.status, 0, 'scripts/build-offline.mjs 在 Windows/Node 下退出码 0');
const v3OfflineFinal = readFileSync(offlinePath, 'utf8');
assert(!v3OfflineFinal.includes('\r'), '离线单文件 LF 换行归一化无 CR 残留');
assert(!v3OfflineFinal.includes('<script type="module"'), '离线单文件不含 type=module');
assert(!/^export\s+/m.test(v3OfflineFinal), '离线 IIFE 无残留 export 语句');
assert(
  v3OfflineFinal.includes('function computeCtrlVerifier')
  && v3OfflineFinal.includes('function reconcileRemoteCommands')
  && v3OfflineFinal.includes('function generateRemoteSecret'),
  '离线单文件包含 computeCtrlVerifier / reconcileRemoteCommands / generateRemoteSecret',
);
assert(
  v3OfflineFinal.includes('function stripCtrlParamFromUrl')
  && v3OfflineFinal.includes('function verifyCtrlSecret')
  && v3OfflineFinal.includes('bindPlayerClient(id, clientId)'),
  '离线单文件包含 URL 擦除、指纹校验与 bindPlayerClient',
);
const v3OfflineIife = v3OfflineFinal.match(/<script>\s*(\(function\(\)\{[\s\S]*?\}\)\(\);)\s*<\/script>/);
assert(Boolean(v3OfflineIife), '可提取离线单文件内联 IIFE 脚本');
let v3OfflineIifeErr = null;
if (v3OfflineIife) {
  try {
    new Function(v3OfflineIife[1]);
  } catch (e) {
    v3OfflineIifeErr = e;
  }
}
assert(!v3OfflineIifeErr, `离线 IIFE new Function 零语法/重名错误${v3OfflineIifeErr ? `（${v3OfflineIifeErr.message}）` : ''}`);
assert(
  v3OfflineFinal.includes('/* ==== js/sync.js ==== */') && v3OfflineFinal.includes('/* ==== js/app.js ==== */'),
  '离线单文件按 8 模块顺序内联 sync.js 与 app.js',
);

/* ------------------------------------------------------------------ */
console.log('\n[30] [P1-1] 根路径刷新恢复 + P2 优化回归（app.js VM 行为断言）');
/* ------------------------------------------------------------------ */
const v3VmModuleOrder = [
  'js/config.js',
  'js/settlement.js',
  'js/timer.js',
  'js/audio.js',
  'js/qrcode.js',
  'js/sync.js',
  'js/store.js',
  'js/app.js',
];
const v3VmBundleSource = v3VmModuleOrder.map((rel) => (
  `/* ==== ${rel} ==== */\n${readFileSync(join(ROOT, rel), 'utf8')
    .replace(/import\s*\{[\s\S]*?\}\s*from\s*['"][^'"]+['"]\s*;?/g, '')
    .replace(/^export\s+/gm, '')}`
)).join('\n\n');

function v3VmMakeElement(id = '') {
  const listeners = new Map();
  const classes = new Set();
  const element = {
    id,
    hidden: true,
    textContent: '',
    innerHTML: '',
    className: '',
    value: '',
    checked: false,
    disabled: false,
    tagName: 'DIV',
    dataset: {},
    style: {},
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains(name) { return classes.has(name); },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) {
        fn({ target: element, preventDefault() {}, ...event });
      }
    },
    querySelector() { return v3VmMakeElement(); },
    querySelectorAll() { return []; },
    appendChild() {},
    remove() {},
    focus() {},
    select() {},
    closest() { return null; },
    contains() { return false; },
    setAttribute() {},
    getAttribute() { return null; },
    getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0 }; },
  };
  return element;
}

function v3VmCreateStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
  };
}

function v3VmCreateDocument() {
  const byId = new Map();
  return {
    hidden: false,
    activeElement: null,
    body: v3VmMakeElement('body'),
    documentElement: v3VmMakeElement('html'),
    fullscreenElement: null,
    querySelector(selector) { return v3VmMakeElement(String(selector)); },
    querySelectorAll() { return []; },
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, v3VmMakeElement(String(id)));
      return byId.get(id);
    },
    createElement(tag) {
      const node = v3VmMakeElement();
      node.tagName = String(tag || 'div').toUpperCase();
      return node;
    },
    addEventListener() {},
    removeEventListener() {},
    execCommand() { return true; },
  };
}

function v3VmOkResponse(payload = []) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify(payload),
  };
}

function v3VmLoadApp({
  search = '',
  protocol = 'https:',
  offline = false,
  storageSeed = {},
} = {}) {
  const storage = v3VmCreateStorage(storageSeed);
  const fetchCalls = [];
  const doc = v3VmCreateDocument();
  const loc = {
    search,
    protocol,
    href: `https://poker-sng.test/${search}`,
    pathname: '/',
    replace(next) { this.href = String(next); },
  };
  let timerSeq = 0;
  const fakeSetTimeout = () => {
    timerSeq += 1;
    return timerSeq;
  };
  const fakeClearTimeout = () => {};
  const sandbox = {
    console,
    document: doc,
    location: loc,
    history: { replaceState() {} },
    localStorage: storage,
    sessionStorage: storage,
    navigator: { onLine: true, clipboard: null },
    window: {
      __OFFLINE_SINGLE__: offline,
      location: loc,
      addEventListener() {},
      removeEventListener() {},
      matchMedia() { return { matches: false }; },
    },
    fetch: (url, init = {}) => {
      fetchCalls.push({ url: String(url), method: init.method || 'GET', body: init.body });
      return Promise.resolve(v3VmOkResponse([]));
    },
    URLSearchParams: globalThis.URLSearchParams,
    URL: globalThis.URL,
    AbortController: globalThis.AbortController,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetTimeout,
    clearInterval: fakeClearTimeout,
    crypto: globalThis.crypto,
    structuredClone: globalThis.structuredClone,
  };
  let captured = null;
  sandbox.__capture = (exports) => { captured = exports; };
  const context = createContext(sandbox);
  const exportSnippet = `
__capture({
  ROLE_INFO, syncRuntime, store, el,
  detectRole, restoreHostRoomOnInit, downgradeRemoteToGuest,
  collectRemoteStacks, renderRemotePresenceHtml, executeHostRemoteCommand,
});
`;
  runInContext(
    `'use strict';\n(function(){\n${v3VmBundleSource}\n${exportSnippet}\n})();`,
    context,
    { filename: 'app-vm-bundle.js' },
  );
  return { exports: captured, fetchCalls, storage, document: doc, sandbox };
}

const v3VmRoomCode = 'H7N2Q4';
const v3VmHostKey = 'poker-sng/host-room';
const v3VmHostToken = 'H7N2Q4HOSTTOKEN1234567890ABCDEFGH';
const v3VmRecent = Date.now() - 60 * 60 * 1000;
const v3VmCidJoin = 'c666666666';
const v3VmCidKick = 'c999999999';
const v3VmCidCmd = 'c777777777';
const v3VmCidPresence = 'c888888888';
const v3VmOldRecord = {
  roomCode: v3VmRoomCode,
  hostToken: v3VmHostToken,
  hostDeviceId: 'hdTEST12345',
  hostTabId: 'htTEST123',
  seq: 7,
  joinOpen: true,
  autoLockAfterRebuy: true,
  autoLockTriggered: false,
  createdAt: v3VmRecent,
  status: 'active',
  closedAt: null,
  syncMeta: {
    processedJoins: {
      [v3VmCidJoin]: { lastSeq: 2, outcome: 'seated', playerId: 'p2', reason: null, at: v3VmRecent },
    },
    kickedClients: {
      [v3VmCidKick]: { minJoinSeq: 4, kickedAt: v3VmRecent, reason: 'kicked' },
    },
    processedCmds: {
      [v3VmCidCmd]: { lastSeq: 3, at: v3VmRecent },
    },
    cmdAcks: {
      [v3VmCidCmd]: { lastSeq: 3, ok: true, code: null, type: 'timer.prev', message: 'ok', at: v3VmRecent, results: [] },
    },
  },
};

// 30.1 [P1-1] 根路径无 ?room=：旧 v2 缺 remoteSecret 的活跃未超期记录恢复房间、补齐密钥、保留 syncMeta
assert(!Object.prototype.hasOwnProperty.call(v3VmOldRecord, 'remoteSecret'), '构造旧 v2 host-room 记录确实缺少 remoteSecret 字段');
const v3VmActive = v3VmLoadApp({ storageSeed: { [v3VmHostKey]: JSON.stringify(v3VmOldRecord) } });
const v3VmActiveExp = v3VmActive.exports;
assertEq(v3VmActiveExp.ROLE_INFO.role, 'host', '根路径刷新：无 ?room= 时仍识别为局主角色');
assertEq(v3VmActiveExp.ROLE_INFO.roomCode, v3VmRoomCode, '根路径刷新：从本机 host-room 记录恢复房间码');
assertEq(v3VmActiveExp.ROLE_INFO.invalidRoomParam, false, '根路径刷新：不误报 invalidRoomParam');
assert(Boolean(v3VmActiveExp.syncRuntime.controller), '根路径刷新：重新创建并启动局主同步控制器');
assert(
  v3VmActive.fetchCalls.length > 0
  && v3VmActive.fetchCalls.some((call) => call.url.startsWith(SYNC_ENDPOINT)),
  '根路径刷新：控制器向同步端点发起恢复请求（联机房间恢复）',
);
assertEq(v3VmActiveExp.syncRuntime.roomCode, v3VmRoomCode, '根路径刷新：syncRuntime.roomCode 回填 host-room 房间码');
assertEq(v3VmActiveExp.syncRuntime.hostToken, v3VmHostToken, '根路径刷新：syncRuntime.hostToken 回填');
const v3VmRestoredSecret = v3VmActiveExp.syncRuntime.remoteSecret;
assert(isValidRemoteSecret(v3VmRestoredSecret), '旧 v2 记录缺 remoteSecret 时刷新自动补齐合法遥控密钥');
assert(
  verifyCtrlSecret(v3VmRoomCode, v3VmRestoredSecret, v3VmActiveExp.syncRuntime.syncMeta.ctrlVerifier),
  '刷新补齐的 remoteSecret 与 syncMeta.ctrlVerifier 互相校验通过',
);
assertEq(
  v3VmActiveExp.syncRuntime.syncMeta.processedJoins[v3VmCidJoin]?.lastSeq,
  2,
  '根路径刷新保留 syncMeta.processedJoins',
);
assertEq(
  v3VmActiveExp.syncRuntime.syncMeta.kickedClients[v3VmCidKick]?.minJoinSeq,
  4,
  '根路径刷新保留 syncMeta.kickedClients',
);
assertEq(
  v3VmActiveExp.syncRuntime.syncMeta.processedCmds[v3VmCidCmd]?.lastSeq,
  3,
  '根路径刷新保留 syncMeta.processedCmds 水位',
);
assertEq(
  v3VmActiveExp.syncRuntime.syncMeta.cmdAcks[v3VmCidCmd]?.type,
  'timer.prev',
  '根路径刷新保留 syncMeta.cmdAcks 回执',
);
const v3VmPersistedRecord = JSON.parse(v3VmActive.storage.getItem(v3VmHostKey) || 'null');
assert(
  Boolean(v3VmPersistedRecord) && v3VmPersistedRecord.remoteSecret === v3VmRestoredSecret,
  '根路径刷新将补齐的 remoteSecret 立即回写本机 host-room 记录',
);
assertEq(
  v3VmPersistedRecord?.syncMeta?.ctrlVerifier,
  v3VmActiveExp.syncRuntime.syncMeta.ctrlVerifier,
  '根路径刷新持久化 syncMeta.ctrlVerifier 指纹',
);
assertEq(
  v3VmPersistedRecord?.syncMeta?.processedCmds?.[v3VmCidCmd]?.lastSeq,
  3,
  '根路径刷新持久化 processedCmds 供后续刷新幂等恢复',
);

// 30.2 [P1-1] closed / 超过 24h / 无记录：清理记录并保持纯单机零网络请求
const v3VmClosed = v3VmLoadApp({
  storageSeed: { [v3VmHostKey]: JSON.stringify({ ...v3VmOldRecord, status: 'closed', closedAt: v3VmRecent }) },
});
assertEq(v3VmClosed.exports.ROLE_INFO.role, 'host', '已关闭记录：保持局主单机角色');
assertEq(v3VmClosed.exports.ROLE_INFO.roomCode, '', '已关闭记录：根路径刷新不恢复房间码');
assertEq(v3VmClosed.exports.ROLE_INFO.hostRecord, null, '已关闭记录：detectRole 不返回 hostRecord');
assertEq(v3VmClosed.storage.getItem(v3VmHostKey), null, '已关闭记录：清理本机 host-room 记录');
assertEq(v3VmClosed.fetchCalls.length, 0, '已关闭记录：根路径刷新零网络请求');
assertEq(v3VmClosed.exports.syncRuntime.controller, null, '已关闭记录：不创建同步控制器');

const v3VmExpiredSeed = {
  ...v3VmOldRecord,
  createdAt: Date.now() - SYNC_ROOM_TTL_MS - 60 * 1000,
};
const v3VmExpired = v3VmLoadApp({ storageSeed: { [v3VmHostKey]: JSON.stringify(v3VmExpiredSeed) } });
assertEq(v3VmExpired.exports.ROLE_INFO.role, 'host', '超过 24h 记录：保持局主单机角色');
assertEq(v3VmExpired.exports.ROLE_INFO.roomCode, '', '超过 24h 记录：根路径刷新不恢复房间码');
assertEq(v3VmExpired.exports.ROLE_INFO.hostRecord, null, '超过 24h 记录：detectRole 不返回 hostRecord');
assertEq(v3VmExpired.storage.getItem(v3VmHostKey), null, '超过 24h 记录：清理本机 host-room 记录');
assertEq(v3VmExpired.fetchCalls.length, 0, '超过 24h 记录：根路径刷新零网络请求');
assertEq(v3VmExpired.exports.syncRuntime.controller, null, '超过 24h 记录：不创建同步控制器');

const v3VmNoRecord = v3VmLoadApp({});
assertEq(v3VmNoRecord.exports.ROLE_INFO.role, 'host', '无记录：根路径进入局主单机模式');
assertEq(v3VmNoRecord.exports.ROLE_INFO.roomCode, '', '无记录：房间码为空');
assertEq(v3VmNoRecord.exports.ROLE_INFO.hostRecord, null, '无记录：hostRecord 为 null');
assertEq(v3VmNoRecord.storage.getItem(v3VmHostKey), null, '无记录：不写入 host-room 记录');
assertEq(v3VmNoRecord.fetchCalls.length, 0, '无记录：根路径刷新零网络请求');
assertEq(v3VmNoRecord.exports.syncRuntime.controller, null, '无记录：不创建同步控制器');

const v3VmExpiredForRestore = {
  ...v3VmOldRecord,
  createdAt: Date.now() - SYNC_ROOM_TTL_MS - 60 * 1000,
};
v3VmNoRecord.exports.ROLE_INFO.hostRecord = v3VmExpiredForRestore;
v3VmNoRecord.storage.setItem(v3VmHostKey, JSON.stringify(v3VmExpiredForRestore));
v3VmNoRecord.exports.restoreHostRoomOnInit();
assertEq(v3VmNoRecord.storage.getItem(v3VmHostKey), null, 'restoreHostRoomOnInit 同样按 24h TTL 清理过期记录');
assertEq(v3VmNoRecord.exports.syncRuntime.controller, null, 'restoreHostRoomOnInit 遇超期记录不创建控制器');
assertEq(v3VmNoRecord.fetchCalls.length, 0, 'restoreHostRoomOnInit 遇超期记录保持零网络请求');

const v3VmOffline = v3VmLoadApp({
  offline: true,
  protocol: 'file:',
  storageSeed: { [v3VmHostKey]: JSON.stringify(v3VmOldRecord) },
});
assertEq(v3VmOffline.fetchCalls.length, 0, '离线单文件即使残留活跃 host-room 记录也零网络请求');
assertEq(v3VmOffline.exports.syncRuntime.controller, null, '离线单文件不创建同步控制器');

// 30.3 [P1-1] 静态结构断言
assert(
  /function detectRole\(\) \{[\s\S]*?const hostRecord = readHostRoomRecord\(\);[\s\S]*?if \(!code\) \{[\s\S]*?hostRecord\.status !== 'closed'[\s\S]*?Date\.now\(\) - Number\(hostRecord\.createdAt \|\| 0\) <= SYNC_ROOM_TTL_MS[\s\S]*?if \(hostRecord\) clearHostRoomRecord\(\);/.test(appSource),
  'detectRole 在根路径分支读取并校验 host-room 记录（未关闭且未超 24h）',
);
assert(
  /function restoreHostRoomOnInit\(\) \{[\s\S]*?Date\.now\(\) - Number\(record\.createdAt \|\| 0\) > SYNC_ROOM_TTL_MS[\s\S]*?clearHostRoomRecord\(\);/.test(appSource),
  'restoreHostRoomOnInit 同步校验 24h TTL 并清理过期记录',
);

// 30.4 P2-1 settlement.publishB 先用目标 hostId 校验再落库发布
const v3VmHost = v3VmLoadApp({});
const v3VmHostExp = v3VmHost.exports;
v3VmHostExp.store.setPlayers(['A', 'B', 'C', 'D', 'E', 'F']);
v3VmHostExp.store.updateSettings({ hostId: 'p1' });
const v3VmStacks = [
  { id: 'p1', stack: 30000 },
  { id: 'p2', stack: 30000 },
  { id: 'p3', stack: 20000 },
  { id: 'p4', stack: 20000 },
  { id: 'p5', stack: 10000 },
  { id: 'p6', stack: 10000 },
];
const v3VmSettleBase = settleModeB({
  players: v3VmHostExp.store.getState().players.map((p) => ({ id: p.id, name: p.name, rebuys: p.rebuys })),
  buyIn: v3VmHostExp.store.getState().settings.buyIn,
  prizeSplit: v3VmHostExp.store.getState().settings.prizeSplit,
  rebuyToFund: v3VmHostExp.store.getState().settings.rebuyToFund,
  hostId: 'p1',
  chips: v3VmStacks.map((item) => ({
    ...item,
    name: v3VmHostExp.store.getState().players.find((p) => p.id === item.id)?.name || item.id,
  })),
  startingStack: v3VmHostExp.store.getState().settings.startingStack,
  method: 'chip',
});
v3VmHostExp.store.setPublishedSettlement({ ...v3VmSettleBase, publishedAt: Date.now() });
const v3VmPublishedBefore = JSON.stringify(v3VmHostExp.store.getState().publishedSettlement);
const v3VmMismatchStacks = v3VmStacks.map((item) => (item.id === 'p1' ? { ...item, stack: 25000 } : item));
const v3VmPublishFail = v3VmHostExp.executeHostRemoteCommand({
  type: 'settlement.publishB',
  payload: { hostId: 'p2', method: 'chip', stacks: v3VmMismatchStacks },
}, {});
assertEq(v3VmPublishFail.ok, false, 'publishB 筹码不守恒返回失败');
assertEq(v3VmPublishFail.code, 'STACK_MISMATCH', 'publishB 筹码不守恒错误码 STACK_MISMATCH');
assertEq(
  JSON.stringify(v3VmHostExp.store.getState().publishedSettlement),
  v3VmPublishedBefore,
  'publishB 传 STACK_MISMATCH 且切换 hostId 时不清空已有 publishedSettlement',
);
assertEq(v3VmHostExp.store.getState().settings.hostId, 'p1', 'publishB 校验失败时不提前改写 hostId');
const v3VmPublishOk = v3VmHostExp.executeHostRemoteCommand({
  type: 'settlement.publishB',
  payload: { hostId: 'p2', method: 'chip', stacks: v3VmStacks },
}, {});
assertEq(v3VmPublishOk.ok, true, 'publishB 校验成功后正常发布新账单');
assertEq(v3VmHostExp.store.getState().settings.hostId, 'p2', 'publishB 成功后写入目标 hostId');
assertEq(
  v3VmHostExp.store.getState().publishedSettlement?.transfers?.host?.id,
  'p2',
  'publishB 新账单按目标 hostId 生成收款人',
);

// 30.5 P2-2 downgradeRemoteToGuest 清理内存残留密钥
const v3VmGuest = v3VmLoadApp({ search: `?room=${v3VmRoomCode}` });
assertEq(v3VmGuest.exports.ROLE_INFO.role, 'guest', '观众视角加载成功');
v3VmGuest.exports.syncRuntime.remoteSecret = 'ABCDEFGHJKLM';
v3VmGuest.exports.downgradeRemoteToGuest('测试降级');
assertEq(v3VmGuest.exports.syncRuntime.remoteSecret, '', 'downgradeRemoteToGuest 清理 syncRuntime.remoteSecret');
assertEq(v3VmGuest.exports.ROLE_INFO.role, 'guest', 'downgradeRemoteToGuest 保持观众角色');
assert(
  /function downgradeRemoteToGuest[\s\S]{0,1200}syncRuntime\.remoteSecret = '';/.test(appSource),
  'downgradeRemoteToGuest 源码清理 syncRuntime.remoteSecret',
);

// 30.6 P2-3 collectRemoteStacks 使用 dataset 匹配，异常 ID 不触发选择器语法错误
v3VmHostExp.store.applyRemoteSnapshot({
  players: [
    { id: 'p"quote', name: '异常引号', seat: 1, rebuys: 0, eliminated: false, place: null },
    { id: 'p]bracket', name: '异常括号', seat: 2, rebuys: 0, eliminated: false, place: null },
  ],
});
v3VmHostExp.el.stackInputs.querySelectorAll = () => ([
  { dataset: { stackId: 'p"quote' }, value: '1234' },
  { dataset: { stackId: 'p]bracket' }, value: '5678' },
]);
let v3VmCollectError = null;
let v3VmCollected = null;
try {
  v3VmCollected = v3VmHostExp.collectRemoteStacks();
} catch (error) {
  v3VmCollectError = error;
}
assertEq(v3VmCollectError, null, 'collectRemoteStacks 对含引号/方括号的异常 ID 不抛选择器语法错误');
assertEq(v3VmCollected?.[0]?.stack, 1234, 'collectRemoteStacks 按 dataset.stackId 精确匹配异常 ID 输入框（1）');
assertEq(v3VmCollected?.[1]?.stack, 5678, 'collectRemoteStacks 按 dataset.stackId 精确匹配异常 ID 输入框（2）');
assert(
  /function collectRemoteStacks\(\) \{[\s\S]{0,500}querySelectorAll\('input\[data-stack-id\]'\)/.test(appSource),
  'collectRemoteStacks 改用 querySelectorAll 遍历 dataset.stackId',
);

// 30.7 P2-4 renderRemotePresenceHtml 按服务器时钟偏移计算活跃时间
const v3VmPresenceOffset = 3600000;
v3VmHostExp.syncRuntime.controller = { getClockOffset: () => v3VmPresenceOffset };
const v3VmPresenceLastSeen = Date.now() + v3VmPresenceOffset - 5000;
v3VmHostExp.syncRuntime.syncMeta = {
  ...v3VmHostExp.syncRuntime.syncMeta,
  remotePresence: {
    [v3VmCidPresence]: {
      label: '测试机',
      connectedAt: v3VmPresenceLastSeen - 60000,
      lastSeenAt: v3VmPresenceLastSeen,
    },
  },
};
const v3VmPresenceHtml = v3VmHostExp.renderRemotePresenceHtml();
assert(
  v3VmPresenceHtml.endsWith(' · 5 秒前活跃'),
  'renderRemotePresenceHtml 使用 getClockOffset 对齐服务器时间轴计算相对活跃时间',
);
assert(
  /function renderRemotePresenceHtml\(\) \{[\s\S]{0,800}getClockOffset\?\.\(\)/.test(appSource),
  'renderRemotePresenceHtml 源码读取 controller.getClockOffset()',
);

// 30.8 P2-5 #btnRoom 在遥控模式下被双重保险拦截
const v3VmRemote = v3VmLoadApp({ search: `?room=${v3VmRoomCode}&ctrl=ABCDEFGHJKLM` });
assertEq(v3VmRemote.exports.ROLE_INFO.role, 'remote', '遥控手机角色加载成功');
assertEq(v3VmRemote.exports.el.roomModal.hidden, true, '遥控模式初始房间弹窗保持关闭');
v3VmRemote.exports.el.btnRoom.dispatch('click');
assertEq(v3VmRemote.exports.el.roomModal.hidden, true, '#btnRoom 遥控模式下点击不再弹出房间弹窗');
assert(
  /el\.btnRoom\.addEventListener\('click', \(\) => \{\s*if \(isGuestMode\(\)\) return;\s*if \(isRemoteMode\(\)\) return;/.test(appSource),
  '#btnRoom 点击监听补充 if (isRemoteMode()) return; 双重防误触保险',
);

// 30.9 P2-6 hostPollCommands 重入锁与 start() 去除重复调度
assert(/let cmdPolling = false;/.test(v3SyncSource), 'sync.js 定义 cmdPolling 重入锁状态');
assert(
  /async function hostPollCommands\(\) \{[\s\S]{0,400}if \(cmdPolling\) return;/.test(v3SyncSource),
  'hostPollCommands 入口检查 cmdPolling 重入锁',
);
assert(
  /finally \{\s*cmdPolling = false;\s*\}/.test(v3SyncSource),
  'hostPollCommands 在 finally 中释放 cmdPolling 重入锁',
);
const v3VmStartFnMatch = v3SyncSource.match(/function start\(\) \{([\s\S]*?)\r?\n  \}\r?\n\r?\n  function stop\(\)/);
assert(
  Boolean(v3VmStartFnMatch) && !/scheduleHostCmdPoll\(\)/.test(v3VmStartFnMatch?.[1] || ''),
  'start() 移除多余的 scheduleHostCmdPoll() 避免与首次 hostPollCommands() 末尾调度重叠',
);
let v3VmCmdFetchCount = 0;
let v3VmPollCalls = [];
let v3VmPollResolve = null;
const v3VmPollPending = new Promise((resolve) => { v3VmPollResolve = resolve; });
const v3VmPollState = {
  settings: { ...DEFAULT_SETTINGS },
  players: [],
  positions: { btn: null, sb: null, bb: null },
  timer: { index: 0, running: false, remainingMs: 1000, targetEndTime: null },
  log: [],
  finished: false,
  championId: null,
  publishedSettlement: null,
};
const v3VmPollCtrl = createSyncController({
  role: 'host',
  roomCode: v3VmRoomCode,
  getState: () => v3VmPollState,
  getSyncMeta: () => ({
    processedJoins: {},
    kickedClients: {},
    ctrlVerifier: '',
    processedCmds: {},
    cmdAcks: {},
    remotePresence: {},
  }),
  getRemoteSecret: () => 'ABCDEFGHJKLM',
  getHostMeta: () => ({
    seq: 1,
    joinOpen: true,
    autoLockAfterRebuy: true,
    autoLockTriggered: false,
    createdAt: v3VmRecent,
    status: 'active',
    closedAt: null,
  }),
  setHostMeta: () => {},
  setSyncMeta: () => {},
  fetchImpl: (url, init = {}) => {
    const href = String(url);
    const isCmd = href.includes('psng%3Acmd') || href.includes('psng:cmd');
    v3VmPollCalls.push({ href, method: init.method || 'GET', isCmd });
    if (isCmd) {
      v3VmCmdFetchCount += 1;
      if (v3VmCmdFetchCount === 1) return v3VmPollPending.then(() => v3VmOkResponse([]));
    }
    return Promise.resolve(v3VmOkResponse([]));
  },
});
v3VmPollCtrl.start();
assertEq(v3VmCmdFetchCount, 1, 'start() 首次仅发起 1 次指令轮询');
assert(v3VmPollCalls.length >= 2, 'start() 同时发起房间推送与指令轮询');
v3VmPollCtrl.pollCommandsNow();
assertEq(v3VmCmdFetchCount, 1, 'hostPollCommands 重入锁：上一轮未返回时再次 poll 不重复发请求');
v3VmPollResolve();
await new Promise((resolve) => setTimeout(resolve, 20));
v3VmPollCtrl.pollCommandsNow();
assertEq(v3VmCmdFetchCount, 2, 'hostPollCommands 上一轮结束后锁释放，下一次 poll 正常发起');
await new Promise((resolve) => setTimeout(resolve, 20));
v3VmPollCtrl.destroy();

/* ------------------------------------------------------------------ */
console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) process.exitCode = 1;
