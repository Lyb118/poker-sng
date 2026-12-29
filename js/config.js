/**
 * 纯配置与规则常量。此模块不依赖浏览器，可在 Node 中直接 import。
 * 15 个盲注级别 + 2 个休息段；全程无前注。
 */

export const GAME_NAME = 'poker-sng';
export const STATE_VERSION = 3;

/** 线上版入口（离线单文件扫码引导用）。 */
export const ONLINE_APP_URL = 'https://lyb118.github.io/poker-sng/';

/**
 * 云端同步复用现有 Supabase trip_sync 表（只读公开常量，不新建表）。
 * 该实例使用新版 Publishable Key：请求头只传 apikey，绝不附带 Authorization。
 */
export const SYNC_ENDPOINT = 'https://uotpadzmffpnxlqtjwdo.supabase.co/rest/v1/trip_sync';
export const SYNC_API_KEY = 'sb_publishable_210sb1VXE4ubXZb-0afQKw_pUMGLykh';

export const DEFAULT_TOURNAMENT_NAME = '朋友局 · 6 人 SNG';
export const DEFAULT_BUY_IN = 100;
export const DEFAULT_STARTING_STACK = 20000;
export const DEFAULT_MAX_REBUYS = 2;
export const REBUY_UNTIL_LEVEL = 4;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 10;
export const DEFAULT_SEATS = 6;

export const DEFAULT_PRIZE_SPLIT = Object.freeze({
  first: 50,
  second: 20,
  fund: 30,
});

export const DEFAULT_SETTINGS = Object.freeze({
  tournamentName: DEFAULT_TOURNAMENT_NAME,
  buyIn: DEFAULT_BUY_IN,
  startingStack: DEFAULT_STARTING_STACK,
  minPlayers: MIN_PLAYERS,
  maxPlayers: MAX_PLAYERS,
  defaultSeats: DEFAULT_SEATS,
  maxRebuys: DEFAULT_MAX_REBUYS,
  rebuyUntilLevel: REBUY_UNTIL_LEVEL,
  rebuyToFund: false,
  prizeSplit: DEFAULT_PRIZE_SPLIT,
  soundEnabled: true,
  voiceEnabled: true,
  hostId: null,
  autoAdvance: true,
});

/**
 * 完整升盲表（按实际比赛顺序排列，含休息段）。
 * - 盲注级别：level 1..15，minutes/sb/bb/isBreak=false
 * - 休息段：level=null，isBreak=true，breakName，afterLevel
 * 所有金额单位为人民币元。结构中没有前注字段。
 */
export const BLIND_LEVELS = Object.freeze([
  { level: 1, minutes: 12, sb: 100, bb: 200, isBreak: false, breakName: null, afterLevel: null },
  { level: 2, minutes: 12, sb: 200, bb: 400, isBreak: false, breakName: null, afterLevel: null },
  { level: 3, minutes: 12, sb: 300, bb: 600, isBreak: false, breakName: null, afterLevel: null },
  { level: 4, minutes: 12, sb: 400, bb: 800, isBreak: false, breakName: null, afterLevel: null },
  { level: null, minutes: 8, sb: null, bb: null, isBreak: true, breakName: '休息 1', afterLevel: 4 },
  { level: 5, minutes: 12, sb: 500, bb: 1000, isBreak: false, breakName: null, afterLevel: null },
  { level: 6, minutes: 12, sb: 1000, bb: 1500, isBreak: false, breakName: null, afterLevel: null },
  { level: 7, minutes: 12, sb: 1000, bb: 2000, isBreak: false, breakName: null, afterLevel: null },
  { level: 8, minutes: 12, sb: 1500, bb: 3000, isBreak: false, breakName: null, afterLevel: null },
  { level: null, minutes: 5, sb: null, bb: null, isBreak: true, breakName: '休息 2', afterLevel: 8 },
  { level: 9, minutes: 12, sb: 2000, bb: 4000, isBreak: false, breakName: null, afterLevel: null },
  { level: 10, minutes: 12, sb: 3000, bb: 6000, isBreak: false, breakName: null, afterLevel: null },
  { level: 11, minutes: 12, sb: 5000, bb: 10000, isBreak: false, breakName: null, afterLevel: null },
  { level: 12, minutes: 12, sb: 8000, bb: 16000, isBreak: false, breakName: null, afterLevel: null },
  { level: 13, minutes: 10, sb: 12000, bb: 24000, isBreak: false, breakName: null, afterLevel: null },
  { level: 14, minutes: 10, sb: 20000, bb: 40000, isBreak: false, breakName: null, afterLevel: null },
  { level: 15, minutes: 10, sb: 30000, bb: 60000, isBreak: false, breakName: null, afterLevel: null },
]);

export const LEVEL_COUNT = BLIND_LEVELS.filter((entry) => !entry.isBreak).length;
export const BREAK_COUNT = BLIND_LEVELS.filter((entry) => entry.isBreak).length;

/** 起始筹码发码：4 色 29 片，共 20,000。 */
export const STARTING_CHIPS = Object.freeze([
  { value: 100, count: 10, color: '#e9e4d8', label: '白/灰', ink: '#20241f' },
  { value: 500, count: 8, color: '#8a5a3c', label: '棕', ink: '#ffffff' },
  { value: 1000, count: 10, color: '#2f8f72', label: '绿', ink: '#ffffff' },
  { value: 5000, count: 1, color: '#6b4ea3', label: '紫', ink: '#ffffff' },
]);

/** 重买发码：5000×3 + 1000×5 = 20,000。 */
export const REBUY_CHIPS = Object.freeze([
  { value: 5000, count: 3, color: '#6b4ea3', label: '紫', ink: '#ffffff' },
  { value: 1000, count: 5, color: '#2f8f72', label: '绿', ink: '#ffffff' },
]);

/** 换码安排：休息 1 回收 100 换 500；休息 2 回收 500 换 1000。 */
export const COLOR_UP_PLAN = Object.freeze([
  { afterLevel: 4, breakName: '休息 1', from: 100, to: 500 },
  { afterLevel: 8, breakName: '休息 2', from: 500, to: 1000 },
]);

/** 线下防扯皮 5 条。 */
export const TABLE_RULES = Object.freeze([
  '行动顺序以庄家按钮为准：按钮左侧小盲，再左侧大盲，翻牌后从按钮左侧第一位开始行动。',
  '重买只在 L4 结束、进入休息 1 之前有效；每人最多重买 2 次（最多 3 手，封顶 300 元），休息 1 开始后自动锁死。',
  '换码只在休息 1、休息 2 进行：分别回收全部 100、500 筹码，零头一律向上补齐 1 枚，换码后继续比赛。',
  '淘汰以筹码清零为准，名次按淘汰先后倒序记录；剩 1 人自动封冠，奖金按赛前约定比例结算。',
  '任何口头约定以本工具设置与结算单为准；每手开始前确认盲注级别，争议时暂停计时并回看本页规则。',
]);

/** 10 级德州牌型（从大到小）。 */
export const HAND_RANKINGS = Object.freeze([
  { key: 'royal', name: '皇家同花顺', desc: '同花色的 10-J-Q-K-A，德州最大牌。', ranks: ['10', 'J', 'Q', 'K', 'A'], suits: ['♠', '♠', '♠', '♠', '♠'] },
  { key: 'straight-flush', name: '同花顺', desc: '五张连续且同花，如 9-10-J-Q-K 黑桃。', ranks: ['9', '10', 'J', 'Q', 'K'], suits: ['♠', '♠', '♠', '♠', '♠'] },
  { key: 'four', name: '四条', desc: '四张同点数，如四条 8。', ranks: ['8', '8', '8', '8', 'K'], suits: ['♠', '♥', '♦', '♣', '♠'] },
  { key: 'full-house', name: '葫芦', desc: '三条 + 一对，如 7-7-7-Q-Q。', ranks: ['7', '7', '7', 'Q', 'Q'], suits: ['♠', '♥', '♦', '♣', '♠'] },
  { key: 'flush', name: '同花', desc: '五张同花色但不连续。', ranks: ['2', '5', '8', 'J', 'A'], suits: ['♠', '♠', '♠', '♠', '♠'] },
  { key: 'straight', name: '顺子', desc: '五张连续、花色混合。', ranks: ['4', '5', '6', '7', '8'], suits: ['♠', '♥', '♦', '♣', '♠'] },
  { key: 'three', name: '三条', desc: '三张同点数，如三条 J。', ranks: ['J', 'J', 'J', '4', '9'], suits: ['♠', '♥', '♦', '♣', '♠'] },
  { key: 'two-pair', name: '两对', desc: '两组对子，如 A-A 与 6-6。', ranks: ['A', 'A', '6', '6', '10'], suits: ['♠', '♥', '♦', '♣', '♠'] },
  { key: 'one-pair', name: '一对', desc: '两张同点数，如一对 K。', ranks: ['K', 'K', '5', '8', 'J'], suits: ['♠', '♥', '♦', '♣', '♠'] },
  { key: 'high-card', name: '高牌', desc: '无对子、无顺子、非同花，比最大单张。', ranks: ['A', 'J', '8', '5', '2'], suits: ['♠', '♥', '♦', '♣', '♠'] },
]);

export function getStructureEntry(index) {
  return BLIND_LEVELS[index] || null;
}

export function structureIndexForLevel(level) {
  return BLIND_LEVELS.findIndex((entry) => !entry.isBreak && entry.level === level);
}

export function levelEntry(level) {
  const index = structureIndexForLevel(level);
  return index >= 0 ? BLIND_LEVELS[index] : null;
}

export function formatMinutes(minutes) {
  return `${minutes} 分钟`;
}

/** 将毫秒格式化为 mm:ss（负数按 0 处理）。 */
export function formatClock(ms) {
  const safe = Math.max(0, Math.ceil(Number(ms) / 1000));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatBlinds(sb, bb) {
  if (sb == null || bb == null) return '休息';
  return `${sb} / ${bb}`;
}

export function describeStructureEntry(entry) {
  if (!entry) return { title: '—', subtitle: '—', kind: 'none' };
  if (entry.isBreak) {
    return {
      title: entry.breakName,
      subtitle: entry.afterLevel === 4
        ? `${entry.minutes} 分钟 · 换码（回收 100 换 500）· 重买截止`
        : `${entry.minutes} 分钟 · 换码（回收 500 换 1000）`,
      kind: 'break',
    };
  }
  return {
    title: `第 ${entry.level} 级`,
    subtitle: `小盲 ${entry.sb} · 大盲 ${entry.bb} · ${entry.minutes} 分钟`,
    kind: 'level',
  };
}

export function totalStructureMinutes() {
  return BLIND_LEVELS.reduce((sum, entry) => sum + entry.minutes, 0);
}

/**
 * 校验三项奖金比例：均为非负数字且合计 100。
 * @returns {{ok:boolean,total:number,error:string|null}}
 */
export function validatePrizeSplit(split) {
  const values = [split && split.first, split && split.second, split && split.fund].map((value) => Number(value));
  if (values.some((value) => !Number.isFinite(value) || value < 0)) {
    return { ok: false, total: NaN, error: '三项比例必须是大于等于 0 的数字' };
  }
  const total = Math.round(values.reduce((sum, value) => sum + value, 0) * 100) / 100;
  if (Math.abs(total - 100) > 1e-9) {
    return { ok: false, total, error: `三项比例合计必须为 100%，当前为 ${total}%` };
  }
  return { ok: true, total, error: null };
}

/**
 * 计算发码总值，便于自测。
 * @param {Array<{value:number,count:number}>} chips
 */
export function chipValueTotal(chips) {
  return chips.reduce((sum, chip) => sum + Number(chip.value) * Number(chip.count), 0);
}

export function chipCountTotal(chips) {
  return chips.reduce((sum, chip) => sum + Number(chip.count), 0);
}

/**
 * 换码：回收 from 面额的全部筹码，按总值兑换 to 面额，零头向上补齐 1 枚。
 * @param {Record<number, number>} counts 面额 -> 数量
 */
export function colorUp(counts, from, to) {
  const source = Number(counts[from] || 0);
  const value = source * Number(from);
  const converted = Math.ceil(value / Number(to));
  const next = { ...counts };
  delete next[from];
  next[to] = Number(next[to] || 0) + converted;
  return { counts: next, sourceChips: source, sourceValue: value, convertedChips: converted };
}

/** 汇总每位玩家应付买入（含重买），单位元。 */
export function totalBuyInAmount(players, buyIn) {
  return players.reduce((sum, player) => sum + (1 + Number(player.rebuys || 0)) * Number(buyIn), 0);
}
