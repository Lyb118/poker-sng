/**
 * 纯结算 / 规则计算模块。不依赖 DOM，可在 Node 中直接 import。
 * 金额统一以「分」为整数参与计算，避免浮点误差；输出同时保留 cents 字段。
 */
import { BLIND_LEVELS, validatePrizeSplit } from './config.js';

export function toCents(yuan) {
  return Math.round(Number(yuan) * 100);
}

export function fromCents(cents) {
  return Math.round(Number(cents)) / 100;
}

export function formatMoney(cents) {
  const value = fromCents(cents);
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(2);
}

export function formatSignedMoney(cents) {
  const value = fromCents(cents);
  if (value > 0) return `+${formatMoney(cents)}`;
  return formatMoney(cents);
}

/**
 * 最大余数法：把 totalCents 按 weights 精确拆分为整数分，保证总和完全相等。
 * weights 允许为 0。返回数组与 weights 等长。
 */
export function allocateCents(totalCents, weights) {
  const total = Math.round(Number(totalCents));
  if (!Number.isFinite(total) || total < 0) throw new Error('待分配金额必须是非负整数（分）');
  const safeWeights = weights.map((weight) => {
    const value = Number(weight);
    return Number.isFinite(value) && value > 0 ? value : 0;
  });
  const weightSum = safeWeights.reduce((sum, value) => sum + value, 0);
  if (weightSum <= 0) {
    return safeWeights.map(() => 0);
  }
  const raw = safeWeights.map((weight) => (total * weight) / weightSum);
  const result = raw.map((value) => Math.floor(value));
  let remainder = total - result.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let i = 0; i < order.length && remainder > 0; i += 1) {
    result[order[i].index] += 1;
    remainder -= 1;
  }
  return result;
}

function normalizePlayers(players, buyIn) {
  if (!Array.isArray(players) || players.length < 2) {
    throw new Error('至少需要 2 名玩家才能结算');
  }
  const buyInCents = toCents(buyIn);
  if (!Number.isFinite(buyInCents) || buyInCents <= 0) throw new Error('买入金额必须大于 0');
  return players.map((player, index) => {
    const rebuys = Math.max(0, Math.floor(Number(player.rebuys || 0)));
    const paidCents = Number.isFinite(player.paidCents)
      ? Math.round(player.paidCents)
      : (1 + rebuys) * buyInCents;
    return {
      id: player.id != null ? String(player.id) : `p${index + 1}`,
      name: player.name || `玩家 ${index + 1}`,
      rebuys,
      paidCents,
    };
  });
}

/**
 * 计算奖池结构。默认按全池 50/20/30 拆分；
 * rebuyToFund=true 时，初始买入仍按比例拆，所有重买款 100% 进聚餐基金。
 */
export function computeFinancials({ players, buyIn, prizeSplit, rebuyToFund = false }) {
  const check = validatePrizeSplit(prizeSplit);
  if (!check.ok) throw new Error(check.error);

  const normalized = normalizePlayers(players, buyIn);
  const buyInCents = toCents(buyIn);
  const totalPoolCents = normalized.reduce((sum, player) => sum + player.paidCents, 0);
  const initialPoolCents = normalized.length * buyInCents;
  const rebuyPoolCents = Math.max(0, totalPoolCents - initialPoolCents);

  let championCents;
  let secondCents;
  let fundCents;

  if (rebuyToFund) {
    const [firstPart, secondPart, fundPart] = allocateCents(initialPoolCents, [
      prizeSplit.first,
      prizeSplit.second,
      prizeSplit.fund,
    ]);
    championCents = firstPart;
    secondCents = secondPart;
    fundCents = fundPart + rebuyPoolCents;
  } else {
    [championCents, secondCents, fundCents] = allocateCents(totalPoolCents, [
      prizeSplit.first,
      prizeSplit.second,
      prizeSplit.fund,
    ]);
  }

  return {
    players: normalized,
    buyInCents,
    totalPoolCents,
    initialPoolCents,
    rebuyPoolCents,
    championCents,
    secondCents,
    fundCents,
    distributableCents: championCents + secondCents,
    rebuyToFund: Boolean(rebuyToFund),
  };
}

function findHost(players, hostId) {
  const host = players.find((player) => player.id === hostId) || players[0];
  return host;
}

function buildTransfers(results, host, fundCents) {
  const external = results.filter((result) => result.id !== host.id);
  return {
    host: {
      id: host.id,
      name: host.name,
      retainedFundCents: fundCents,
      personalNetCents: results.find((result) => result.id === host.id)?.netCents ?? 0,
    },
    collect: external
      .filter((result) => result.netCents < 0)
      .map((result) => ({ id: result.id, name: result.name, amountCents: -result.netCents })),
    pay: external
      .filter((result) => result.netCents > 0)
      .map((result) => ({ id: result.id, name: result.name, amountCents: result.netCents })),
  };
}

/**
 * 模式 A：打完冠亚军，按名次结算。
 * 要求 players 的 place 恰好覆盖 1..N 且不重复。
 */
export function settleModeA({
  players,
  buyIn,
  prizeSplit,
  rebuyToFund = false,
  hostId = null,
}) {
  const financials = computeFinancials({ players, buyIn, prizeSplit, rebuyToFund });
  const count = financials.players.length;
  const placeSet = new Set();
  for (const player of players) {
    const place = Number(player.place);
    if (!Number.isInteger(place) || place < 1 || place > count || placeSet.has(place)) {
      throw new Error('名次不完整或重复：模式 A 需要 1 到 N 名的唯一名次');
    }
    placeSet.add(place);
  }

  const results = financials.players
    .map((player, index) => {
      const place = Number(players[index].place);
      let prizeCents = 0;
      if (place === 1) prizeCents = financials.championCents;
      else if (place === 2) prizeCents = financials.secondCents;
      return {
        id: player.id,
        name: player.name,
        place,
        rebuys: player.rebuys,
        paidCents: player.paidCents,
        prizeCents,
        netCents: prizeCents - player.paidCents,
      };
    })
    .sort((a, b) => a.place - b.place);

  const host = findHost(results, hostId);
  const transfers = buildTransfers(results, host, financials.fundCents);
  const netSum = results.reduce((sum, result) => sum + result.netCents, 0);

  if (netSum + financials.fundCents !== 0) {
    throw new Error('结算守恒校验失败：净盈亏合计 + 聚餐基金不等于 0');
  }

  return {
    mode: 'A',
    ...financials,
    players: results,
    transfers,
    netSumCents: netSum,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * 标准 Malmuth-Harville ICM：按筹码量与奖金结构计算各名次期望。
 * payouts 为各名次奖金（单位可为分），按名次从高到低排列。
 */
export function icmEquities(stacks, payouts) {
  const chips = stacks.map((value) => {
    const stack = Number(value);
    if (!Number.isFinite(stack) || stack < 0) throw new Error('ICM 筹码必须是非负数字');
    return stack;
  });
  if (chips.length === 0) return [];
  if (chips.reduce((sum, value) => sum + value, 0) <= 0) throw new Error('ICM 筹码总数必须大于 0');

  const prizes = payouts
    .map((value) => Math.max(0, Number(value) || 0))
    .slice(0, chips.length);
  const equities = chips.map(() => 0);

  function walk(active, place, probability) {
    if (place >= prizes.length || active.length === 0) return;
    const total = active.reduce((sum, index) => sum + chips[index], 0);
    if (total <= 0) return;
    for (const index of active) {
      const share = chips[index] / total;
      if (share <= 0) continue;
      const nextProbability = probability * share;
      equities[index] += nextProbability * prizes[place];
      walk(
        active.filter((item) => item !== index),
        place + 1,
        nextProbability,
      );
    }
  }

  walk(
    chips.map((_, index) => index),
    0,
    1,
  );
  return equities;
}

/**
 * 模式 B：提前收摊按筹码分。
 * - 锁定 30% 聚餐基金（或按设置）；剩余奖金池按 Chip Chop 或 ICM 分给场上玩家。
 * - 场上筹码总和必须等于 fieldChips（默认 剩余人数 × 起始筹码）。
 */
export function settleModeB({
  players,
  buyIn,
  prizeSplit,
  rebuyToFund = false,
  hostId = null,
  chips,
  startingStack = 20000,
  fieldChips = null,
  method = 'chip',
}) {
  if (!Array.isArray(chips) || chips.length < 2) {
    throw new Error('提前收摊至少需要 2 名场上玩家');
  }
  const field = chips.map((item, index) => {
    const stack = Number(item.stack);
    if (!Number.isInteger(stack) || stack < 0) {
      throw new Error(`第 ${index + 1} 位玩家的筹码必须是非负整数`);
    }
    return {
      id: item.id != null ? String(item.id) : `p${index + 1}`,
      name: item.name || `玩家 ${index + 1}`,
      stack,
    };
  });
  if (new Set(field.map((item) => item.id)).size !== field.length) {
    throw new Error('场上玩家重复');
  }
  if (field.filter((item) => item.stack > 0).length < 2) {
    throw new Error('至少需要 2 名玩家剩余筹码大于 0 才可使用提前收摊；若仅剩 1 人有筹码，请切回「标准完赛（模式 A）」结算冠亚军');
  }

  const financials = computeFinancials({ players, buyIn, prizeSplit, rebuyToFund });
  const knownIds = new Set(financials.players.map((player) => player.id));
  for (const item of field) {
    if (!knownIds.has(item.id)) throw new Error(`未知玩家：${item.name}`);
  }

  const stackSum = field.reduce((sum, item) => sum + item.stack, 0);
  const totalRebuys = financials.players.reduce((sum, player) => sum + player.rebuys, 0);
  const expectedChips = fieldChips == null
    ? Number(startingStack) * (financials.players.length + totalRebuys)
    : Number(fieldChips);
  if (!Number.isFinite(expectedChips) || expectedChips <= 0) throw new Error('场上总筹码必须大于 0');
  if (stackSum !== expectedChips) {
    const error = new Error(
      `筹码总数与场上总筹码不一致：填写合计 ${stackSum}，场上总筹码 ${expectedChips}，差额 ${stackSum - expectedChips}`,
    );
    error.code = 'STACK_MISMATCH';
    error.difference = stackSum - expectedChips;
    throw error;
  }

  if (method !== 'chip' && method !== 'icm') throw new Error('未知分配方式，仅支持 chip 或 icm');
  if (financials.distributableCents <= 0) throw new Error('可分配奖金必须大于 0');

  let shareCents;
  if (method === 'chip') {
    shareCents = allocateCents(
      financials.distributableCents,
      field.map((item) => item.stack),
    );
  } else {
    const rawEquities = icmEquities(
      field.map((item) => item.stack),
      [financials.championCents, financials.secondCents],
    );
    shareCents = allocateCents(financials.distributableCents, rawEquities);
  }

  const prizeById = new Map();
  field.forEach((item, index) => {
    prizeById.set(item.id, shareCents[index]);
  });

  const results = financials.players.map((player) => {
    const prizeCents = prizeById.get(player.id) || 0;
    return {
      id: player.id,
      name: player.name,
      rebuys: player.rebuys,
      paidCents: player.paidCents,
      prizeCents,
      netCents: prizeCents - player.paidCents,
      onField: prizeById.has(player.id),
      stack: field.find((item) => item.id === player.id)?.stack ?? 0,
    };
  });

  const host = findHost(results, hostId);
  const transfers = buildTransfers(results, host, financials.fundCents);
  const netSum = results.reduce((sum, result) => sum + result.netCents, 0);
  if (netSum + financials.fundCents !== 0) {
    throw new Error('结算守恒校验失败：净盈亏合计 + 聚餐基金不等于 0');
  }

  return {
    mode: 'B',
    method,
    ...financials,
    players: results.sort((a, b) => b.prizeCents - a.prizeCents),
    field: field.map((item, index) => ({
      ...item,
      shareCents: shareCents[index],
      chipShare: stackSum > 0 ? item.stack / stackSum : 0,
      icmEquity: method === 'icm' ? rawEquityAt(field, financials, index) : null,
    })),
    transfers,
    netSumCents: netSum,
    stackSum,
    expectedChips,
    generatedAt: new Date().toISOString(),
  };
}

function rawEquityAt(field, financials, index) {
  const equities = icmEquities(
    field.map((item) => item.stack),
    [financials.championCents, financials.secondCents],
  );
  return equities[index];
}

/**
 * 重买门禁。state 为 store 状态对象（含 settings/timer/players）。
 * 仅在 L1-L4 的盲注级别内、玩家未被淘汰且次数未用完时允许。
 */
export function canRebuy(state, playerId) {
  const players = state?.players || [];
  const settings = state?.settings || {};
  const index = Number(state?.timer?.index ?? 0);
  const entry = BLIND_LEVELS[index] || null;
  const player = players.find((item) => item.id === playerId);

  if (!player) return { allowed: false, reason: '找不到该玩家' };
  if (player.eliminated) return { allowed: false, reason: '该玩家已被淘汰，不能重买' };
  if (state?.finished) return { allowed: false, reason: '比赛已结束，不能重买' };
  if (!entry || entry.isBreak || entry.level > Number(settings.rebuyUntilLevel ?? 4)) {
    return {
      allowed: false,
      reason:
        index >= 4
          ? '已进入休息 1，重买截止（仅限前 4 级）'
          : '已超过第 4 级，重买截止',
    };
  }
  if (index < 0) return { allowed: false, reason: '当前级别无效' };
  const used = Number(player.rebuys || 0);
  const max = Number(settings.maxRebuys ?? 2);
  if (used >= max) {
    return { allowed: false, reason: `重买次数已用完（上限 ${max} 次）` };
  }
  return {
    allowed: true,
    reason: `重买窗口开放，剩余 ${max - used} 次`,
    remaining: max - used,
  };
}

/**
 * 生成可直接粘贴到微信群的整块战报/账单。
 */
export function buildReportText(settlement, meta = {}) {
  const name = meta.tournamentName || '朋友局 SNG';
  const date = meta.date || new Date().toISOString().slice(0, 10);
  const lines = [];
  const rebuyCount = settlement.players.reduce((sum, player) => sum + Number(player.rebuys || 0), 0);
  const hands = settlement.players.length + rebuyCount;

  lines.push(`【${name}】`);
  lines.push(`日期：${date}`);
  lines.push(
    settlement.mode === 'A'
      ? '结算模式：A · 打完冠亚军（免数筹码，按名次）'
      : `结算模式：B · 提前收摊（${settlement.method === 'icm' ? 'ICM 公平估值' : '筹码占比 Chip Chop'}）`,
  );
  lines.push(
    `买入：${formatMoney(settlement.buyInCents)} 元/手；共 ${settlement.players.length} 人、${rebuyCount} 次重买、合计 ${hands} 手`,
  );
  lines.push(`总池：${formatMoney(settlement.totalPoolCents)} 元`);
  lines.push(
    `奖金结构：冠军 ${formatMoney(settlement.championCents)} 元 / 亚军 ${formatMoney(settlement.secondCents)} 元 / 聚餐基金 ${formatMoney(settlement.fundCents)} 元`,
  );
  lines.push('');
  lines.push('—— 各人明细 ——');

  const ordered =
    settlement.mode === 'A'
      ? [...settlement.players].sort((a, b) => a.place - b.place)
      : [...settlement.players].sort((a, b) => b.prizeCents - a.prizeCents || a.name.localeCompare(b.name, 'zh-Hans-CN'));

  ordered.forEach((player, index) => {
    const parts = [];
    parts.push(`${index + 1}. ${player.name}`);
    parts.push(`买入 ${1 + Number(player.rebuys || 0)} 手/${formatMoney(player.paidCents)}元`);
    if (settlement.mode === 'A') {
      parts.push(`名次 第${player.place}名`);
    } else if (player.onField) {
      const fieldItem = settlement.field.find((item) => item.id === player.id);
      const percent = fieldItem ? (fieldItem.chipShare * 100).toFixed(1) : '0.0';
      parts.push(`筹码 ${player.stack}（${percent}%）`);
    } else {
      parts.push('已淘汰');
    }
    parts.push(`奖金 ${formatMoney(player.prizeCents)}元`);
    parts.push(`净盈亏 ${formatSignedMoney(player.netCents)}元`);
    lines.push(parts.join(' · '));
  });

  lines.push('');
  lines.push('—— 收付指引（统一经局主） ——');
  lines.push(`局主/买单人：${settlement.transfers.host.name}`);
  if (settlement.transfers.collect.length === 0 && settlement.transfers.pay.length === 0) {
    lines.push('无需额外收付，奖金与买入已在局主处结清。');
  } else {
    for (const item of settlement.transfers.collect) {
      lines.push(`${item.name} 向局主支付 ${formatMoney(item.amountCents)} 元`);
    }
    for (const item of settlement.transfers.pay) {
      lines.push(`局主向 ${item.name} 支付 ${formatMoney(item.amountCents)} 元`);
    }
  }
  lines.push(`局主留存聚餐基金：${formatMoney(settlement.transfers.host.retainedFundCents)} 元`);
  if (settlement.mode === 'B') {
    lines.push(`场上筹码合计：${settlement.stackSum}（校验通过）`);
  }
  lines.push('—— 本账单由 poker-sng 工具生成 ——');

  return lines.join('\n');
}
