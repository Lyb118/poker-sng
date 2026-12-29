/**
 * 单一状态仓库 + 订阅 + localStorage 持久化 + 快照式 Undo。
 * 不依赖 DOM；Node 中可通过 createStore({ persist:false }) 使用。
 */
import {
  BLIND_LEVELS,
  DEFAULT_SETTINGS,
  DEFAULT_STARTING_STACK,
  STATE_VERSION,
  validatePrizeSplit,
} from './config.js';
import { canRebuy } from './settlement.js';

export const STORAGE_KEY = 'poker-sng/state';
const UNDO_LIMIT = 50;

function clone(value) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* 回退 JSON */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function firstDuration() {
  return (BLIND_LEVELS[0]?.minutes || 12) * 60 * 1000;
}

export function createInitialState(overrides = {}) {
  return {
    version: STATE_VERSION,
    settings: {
      ...DEFAULT_SETTINGS,
      prizeSplit: { ...DEFAULT_SETTINGS.prizeSplit },
    },
    players: [],
    friends: [],
    positions: { btn: null, sb: null, bb: null },
    timer: {
      index: 0,
      remainingMs: firstDuration(),
      running: false,
      targetEndTime: null,
    },
    finished: false,
    championId: null,
    nextPlayerId: 1,
    nextSeat: 1,
    log: [],
    publishedSettlement: null,
    ...overrides,
  };
}

function sanitizeSettings(raw) {
  const merged = {
    ...DEFAULT_SETTINGS,
    ...(raw && typeof raw === 'object' ? raw : {}),
  };
  const split = merged.prizeSplit || DEFAULT_SETTINGS.prizeSplit;
  if (!validatePrizeSplit(split).ok) merged.prizeSplit = { ...DEFAULT_SETTINGS.prizeSplit };
  else merged.prizeSplit = { first: Number(split.first), second: Number(split.second), fund: Number(split.fund) };
  merged.buyIn = Math.max(1, Number(merged.buyIn) || DEFAULT_SETTINGS.buyIn);
  merged.startingStack = Math.max(100, Number(merged.startingStack) || DEFAULT_STARTING_STACK);
  merged.maxPlayers = Math.min(10, Math.max(2, Number(merged.maxPlayers) || 10));
  merged.minPlayers = Math.min(merged.maxPlayers, Math.max(2, Number(merged.minPlayers) || 2));
  merged.maxRebuys = Math.min(10, Math.max(0, Math.floor(Number(merged.maxRebuys) || 0)));
  merged.rebuyUntilLevel = 4;
  merged.rebuyToFund = Boolean(merged.rebuyToFund);
  merged.soundEnabled = merged.soundEnabled !== false;
  merged.voiceEnabled = merged.voiceEnabled !== false;
  merged.defaultSeats = Math.min(merged.maxPlayers, Math.max(merged.minPlayers, Number(merged.defaultSeats) || 6));
  merged.tournamentName = String(merged.tournamentName || DEFAULT_SETTINGS.tournamentName).slice(0, 40);
  return merged;
}

function sanitizePlayers(rawPlayers) {
  const players = Array.isArray(rawPlayers) ? rawPlayers : [];
  return players
    .filter((player) => player && typeof player === 'object')
    .slice(0, 10)
    .map((player, index) => {
      const clean = {
        id: String(player.id || `p${index + 1}`),
        name: String(player.name || `玩家 ${index + 1}`).slice(0, 24),
        seat: Math.max(1, Math.floor(Number(player.seat) || index + 1)),
        rebuys: Math.max(0, Math.floor(Number(player.rebuys) || 0)),
        eliminated: Boolean(player.eliminated),
        place: Number.isInteger(player.place) && player.place >= 1 ? player.place : null,
      };
      if (typeof player.clientId === 'string' && /^c[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{9}$/.test(player.clientId)) {
        clean.clientId = player.clientId;
      }
      if (player.source === 'qr' || player.source === 'manual' || player.source === 'host') {
        clean.source = player.source;
      }
      return clean;
    });
}

function sanitizeTimer(raw, base) {
  const timer = {
    ...base,
    ...(raw && typeof raw === 'object' ? raw : {}),
  };
  timer.index = Math.min(
    Math.max(0, Number.isInteger(timer.index) ? timer.index : 0),
    BLIND_LEVELS.length - 1,
  );
  timer.remainingMs = Math.max(0, Number(timer.remainingMs) || 0);
  timer.running = Boolean(timer.running);
  timer.targetEndTime =
    timer.targetEndTime == null ? null : Number(timer.targetEndTime) || null;
  return timer;
}

function sanitizePublishedSettlement(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.mode !== 'A' && raw.mode !== 'B') return null;
  return clone(raw);
}

function sanitizeState(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('状态格式错误');
  if (Number(raw.version) !== STATE_VERSION) throw new Error('状态版本不匹配');
  const base = createInitialState();
  const state = {
    ...base,
    settings: sanitizeSettings(raw.settings),
    friends: Array.isArray(raw.friends)
      ? [...new Set(raw.friends.filter((name) => typeof name === 'string' && name.trim()).map((name) => name.trim().slice(0, 24)))].slice(0, 60)
      : [],
    timer: sanitizeTimer(raw.timer, base.timer),
    finished: Boolean(raw.finished),
    championId: raw.championId != null ? String(raw.championId) : null,
    positions: { btn: null, sb: null, bb: null, ...(raw.positions || {}) },
    log: Array.isArray(raw.log) ? raw.log.slice(0, 100) : [],
    nextPlayerId: Math.max(1, Math.floor(Number(raw.nextPlayerId) || 1)),
    nextSeat: Math.max(1, Math.floor(Number(raw.nextSeat) || 1)),
    publishedSettlement: sanitizePublishedSettlement(raw.publishedSettlement),
  };
  state.players = sanitizePlayers(raw.players);
  state.nextPlayerId = Math.max(
    state.nextPlayerId,
    ...state.players.map((player) => Number(String(player.id).replace(/\D/g, '')) + 1 || 1),
  );
  state.nextSeat = Math.max(
    state.nextSeat,
    ...state.players.map((player) => player.seat + 1),
  );
  if (!state.players.some((player) => player.id === state.settings.hostId)) {
    state.settings.hostId = state.players[0]?.id || null;
  }
  return state;
}

function getDefaultStorage() {
  try {
    if (typeof globalThis === 'undefined') return null;
    const storage = globalThis.localStorage;
    if (!storage) return null;
    return storage;
  } catch {
    return null;
  }
}

function snapshotOf(state) {
  return {
    settings: clone(state.settings),
    players: clone(state.players),
    friends: clone(state.friends),
    positions: clone(state.positions),
    finished: state.finished,
    championId: state.championId,
    nextPlayerId: state.nextPlayerId,
    nextSeat: state.nextSeat,
    log: clone(state.log),
  };
}

export function createStore({
  storage = undefined,
  persist = true,
  initialState = null,
  persistThrottleMs = 800,
  random = Math.random,
} = {}) {
  const backing = storage === undefined ? getDefaultStorage() : storage;
  let state;
  let loadedFromStorage = false;

  if (initialState) {
    state = sanitizeState({ ...createInitialState(), ...initialState });
  } else if (persist && backing) {
    try {
      const raw = backing.getItem(STORAGE_KEY);
      if (raw) {
        state = sanitizeState(JSON.parse(raw));
        loadedFromStorage = true;
      }
    } catch {
      state = null;
    }
  }
  if (!state) state = createInitialState();

  const listeners = new Set();
  const undoStack = [];
  let persistTimer = null;

  function persistNow() {
    if (!persist || !backing) return;
    try {
      backing.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* 存储已满或被禁用：静默降级 */
    }
  }

  function schedulePersist(immediate = false) {
    if (!persist || !backing) return;
    if (immediate) {
      if (persistTimer != null) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      persistNow();
      return;
    }
    if (persistTimer != null) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistNow();
    }, persistThrottleMs);
    if (persistTimer && typeof persistTimer.unref === 'function') persistTimer.unref();
  }

  function emit({ persistMode = 'immediate' } = {}) {
    if (persistMode) schedulePersist(persistMode === 'immediate');
    for (const listener of listeners) {
      try {
        listener(state);
      } catch (error) {
        // 订阅者异常不应破坏状态机
        if (typeof console !== 'undefined') console.error(error);
      }
    }
  }

  function pushUndo(label) {
    undoStack.push({ label, snapshot: snapshotOf(state), at: Date.now() });
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  }

  function log(message, type = 'info') {
    state.log.unshift({ message, type, at: new Date().toISOString() });
    state.log = state.log.slice(0, 100);
  }

  /** 赛况变动后旧账单立即失效，避免观众手机继续显示修改前的过期账单。 */
  function invalidatePublishedSettlement() {
    if (state.publishedSettlement == null) return false;
    state.publishedSettlement = null;
    log('赛况已变动，自动清除已发布结算账单');
    return true;
  }

  const api = {
    getState() {
      return state;
    },
    getUndoStack() {
      return undoStack.map((entry) => ({ ...entry, snapshot: undefined }));
    },
    get undoDepth() {
      return undoStack.length;
    },
    loadedFromStorage,
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush() {
      schedulePersist(true);
    },

    addPlayer(rawName, opts = {}) {
      if (state.finished) return { ok: false, error: '比赛已封冠，请先重置本局' };
      if (state.players.length >= state.settings.maxPlayers) {
        return { ok: false, error: `最多 ${state.settings.maxPlayers} 人` };
      }
      const baseName = String(rawName ?? '').trim().slice(0, 24);
      const fallback = `玩家 ${state.nextPlayerId}`;
      let name = baseName || fallback;
      let suffix = 2;
      while (state.players.some((player) => player.name === name)) {
        name = `${baseName || fallback} (${suffix})`;
        suffix += 1;
      }
      if (!(opts && opts.silentUndo)) pushUndo('添加玩家');
      const seat = state.nextSeat;
      const player = {
        id: `p${state.nextPlayerId}`,
        name,
        seat,
        rebuys: 0,
        eliminated: false,
        place: null,
      };
      if (opts && typeof opts.clientId === 'string' && /^c[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{9}$/.test(opts.clientId)) {
        player.clientId = opts.clientId;
      }
      if (opts && (opts.source === 'qr' || opts.source === 'manual' || opts.source === 'host')) {
        player.source = opts.source;
      }
      state.nextPlayerId += 1;
      state.nextSeat += 1;
      state.players.push(player);
      state.players.sort((a, b) => a.seat - b.seat);
      if (!state.settings.hostId) state.settings.hostId = player.id;
      api.addFriend(name);
      log(`${name} 入座 ${seat} 号位${player.source === 'qr' ? '（扫码）' : ''}`);
      invalidatePublishedSettlement();
      emit();
      return { ok: true, player };
    },

    renamePlayer(id, rawName) {
      const player = state.players.find((item) => item.id === id);
      if (!player) return { ok: false, error: '找不到该玩家' };
      if (state.finished) return { ok: false, error: '比赛已结束，不能改名' };
      const baseName = String(rawName ?? '').trim().slice(0, 24);
      if (!baseName) return { ok: false, error: '昵称不能为空' };
      if (baseName === player.name) {
        return { ok: true, player, name: player.name, unchanged: true };
      }
      let name = baseName;
      let suffix = 2;
      while (state.players.some((item) => item.id !== id && item.name === name)) {
        name = `${baseName} (${suffix})`;
        suffix += 1;
      }
      pushUndo('改名');
      const oldName = player.name;
      player.name = name;
      api.addFriend(name);
      log(`${oldName} 改名为 ${name}`);
      invalidatePublishedSettlement();
      emit();
      return { ok: true, player, name, renamedFrom: oldName };
    },

    bindPlayerClient(id, clientId) {
      const player = state.players.find((item) => item.id === id);
      if (!player) return { ok: false, error: '找不到该玩家' };
      if (clientId === null) {
        delete player.clientId;
        emit();
        return { ok: true, player };
      }
      if (typeof clientId !== 'string' || !/^c[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{9}$/.test(clientId)) {
        return { ok: false, error: '无效的设备标识' };
      }
      if (player.clientId && player.clientId !== clientId) {
        return { ok: false, error: '该座位已绑定其他设备' };
      }
      if (state.players.some((item) => item.id !== id && item.clientId === clientId)) {
        return { ok: false, error: '你已绑定其他座位' };
      }
      player.clientId = clientId;
      emit();
      return { ok: true, player };
    },

    addPlayers(names) {
      if (!Array.isArray(names)) return { ok: false, error: '参数错误' };
      const added = [];
      for (const name of names) {
        const result = api.addPlayer(name);
        if (!result.ok) return { ok: false, error: result.error, added };
        added.push(result.player);
      }
      return { ok: true, added };
    },

    setPlayers(names) {
      const list = (Array.isArray(names) ? names : []).slice(0, state.settings.maxPlayers);
      if (list.length < 2) return { ok: false, error: '至少需要 2 名玩家' };
      pushUndo('设置玩家');
      state.players = list.map((raw, index) => ({
        id: `p${index + 1}`,
        name: String(raw || `玩家 ${index + 1}`).trim().slice(0, 24) || `玩家 ${index + 1}`,
        seat: index + 1,
        rebuys: 0,
        eliminated: false,
        place: null,
      }));
      state.nextPlayerId = state.players.length + 1;
      state.nextSeat = state.players.length + 1;
      state.positions = { btn: null, sb: null, bb: null };
      state.finished = false;
      state.championId = null;
      state.settings.hostId = state.players[0].id;
      for (const player of state.players) api.addFriend(player.name);
      log(`录入 ${state.players.length} 名玩家`);
      invalidatePublishedSettlement();
      emit();
      return { ok: true, players: state.players };
    },

    removePlayer(id) {
      const player = state.players.find((item) => item.id === id);
      if (!player) return { ok: false, error: '找不到该玩家' };
      pushUndo('移除玩家');
      state.players = state.players.filter((item) => item.id !== id);
      if (state.settings.hostId === id) state.settings.hostId = state.players[0]?.id || null;
      for (const key of ['btn', 'sb', 'bb']) {
        if (state.positions[key] === id) state.positions[key] = null;
      }
      state.rebuys = 0;
      state.finished = false;
      state.championId = null;
      log(`移除玩家 ${player.name}`);
      invalidatePublishedSettlement();
      emit();
      return { ok: true };
    },

    randomizeSeats() {
      if (state.players.length < 2) return { ok: false, error: '至少需要 2 名玩家' };
      pushUndo('随机排座');
      const seats = Array.from({ length: state.players.length }, (_, index) => index + 1);
      for (let i = seats.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [seats[i], seats[j]] = [seats[j], seats[i]];
      }
      state.players.forEach((player, index) => {
        player.seat = seats[index];
      });
      state.players.sort((a, b) => a.seat - b.seat);
      const draw = api.drawButton({ silent: true });
      log(`随机排座并抽首手按钮：${draw.positions.map((item) => `${item.label} ${item.name}`).join(' / ')}`);
      emit();
      return { ok: true, draw };
    },

    drawButton(opts = {}) {
      if (state.players.length < 2) return { ok: false, error: '至少需要 2 名玩家' };
      const silent = Boolean(opts && opts.silent);
      if (!silent) pushUndo('重抽庄位');
      const ordered = [...state.players].sort((a, b) => a.seat - b.seat);
      const buttonIndex = Math.floor(random() * ordered.length);
      const button = ordered[buttonIndex];
      state.positions.btn = button.id;
      if (ordered.length === 2) {
        const other = ordered[1 - buttonIndex];
        state.positions.sb = button.id;
        state.positions.bb = other.id;
      } else {
        state.positions.sb = ordered[(buttonIndex + 1) % ordered.length].id;
        state.positions.bb = ordered[(buttonIndex + 2) % ordered.length].id;
      }
      const positions = api.positionList();
      if (!silent) {
        log(`重抽庄位：${positions.map((item) => `${item.label} ${item.name}`).join(' / ')}`);
        emit();
      }
      return { ok: true, positions, button: button.id };
    },

    positionList() {
      const find = (id) => state.players.find((player) => player.id === id);
      return [
        { key: 'btn', label: 'BTN', name: find(state.positions.btn)?.name || '—' },
        { key: 'sb', label: 'SB', name: find(state.positions.sb)?.name || '—' },
        { key: 'bb', label: 'BB', name: find(state.positions.bb)?.name || '—' },
      ];
    },

    rebuy(id) {
      const gate = canRebuy(state, id);
      if (!gate.allowed) return { ok: false, error: gate.reason, gate };
      const player = state.players.find((item) => item.id === id);
      pushUndo(`重买 ${player.name}`);
      player.rebuys += 1;
      log(`${player.name} 重买第 ${player.rebuys} 次（+${state.settings.buyIn} 元）`, 'rebuy');
      invalidatePublishedSettlement();
      emit();
      return { ok: true, player, gate };
    },

    eliminate(id) {
      if (state.finished) return { ok: false, error: '比赛已结束' };
      const player = state.players.find((item) => item.id === id);
      if (!player) return { ok: false, error: '找不到该玩家' };
      if (player.eliminated) return { ok: false, error: '该玩家已被淘汰' };
      const aliveBefore = state.players.filter((item) => !item.eliminated).length;
      if (aliveBefore <= 1) return { ok: false, error: '只剩 1 人，比赛应已结束' };
      pushUndo(`淘汰 ${player.name}`);
      player.eliminated = true;
      player.place = aliveBefore;
      state.positions = state.positions;
      log(`${player.name} 被淘汰，获得第 ${player.place} 名`, 'eliminate');
      let champion = null;
      const remaining = state.players.filter((item) => !item.eliminated);
      if (remaining.length === 1) {
        champion = remaining[0];
        champion.place = 1;
        state.finished = true;
        state.championId = champion.id;
        log(`${champion.name} 自动封冠，比赛结束`, 'champion');
      }
      invalidatePublishedSettlement();
      emit();
      return {
        ok: true,
        player,
        place: player.place,
        remaining: remaining.length,
        bubble: remaining.length === 3,
        headsUp: remaining.length === 2,
        champion: state.finished ? champion : null,
        finished: state.finished,
      };
    },

    undo() {
      const entry = undoStack.pop();
      if (!entry) return { ok: false, error: '没有可撤销的操作' };
      const snapshot = entry.snapshot;
      const currentPlayers = Array.isArray(state.players) ? state.players : [];
      const snapshotPlayers = Array.isArray(snapshot.players) ? snapshot.players : [];
      const snapshotIds = new Set(snapshotPlayers.map((player) => player.id));
      const snapshotClients = new Set(
        snapshotPlayers.map((player) => player.clientId).filter(Boolean),
      );
      // 撤销只回滚局主自己的操作，期间刚扫码入座的新玩家必须保留，避免被快照吞掉。
      const preservedQr = currentPlayers.filter((player) => (
        player
        && player.source === 'qr'
        && !snapshotIds.has(player.id)
        && !(player.clientId && snapshotClients.has(player.clientId))
      ));
      const restoredPlayers = [...snapshotPlayers, ...preservedQr].sort((a, b) => a.seat - b.seat);
      state.settings = snapshot.settings;
      state.players = restoredPlayers;
      state.friends = snapshot.friends;
      state.positions = snapshot.positions;
      state.finished = snapshot.finished;
      state.championId = snapshot.championId;
      state.nextPlayerId = Math.max(
        Number(snapshot.nextPlayerId) || 1,
        ...restoredPlayers.map((player) => Number(String(player.id).replace(/\D/g, '')) + 1 || 1),
      );
      state.nextSeat = Math.max(
        Number(snapshot.nextSeat) || 1,
        ...restoredPlayers.map((player) => player.seat + 1),
      );
      state.log = snapshot.log;
      invalidatePublishedSettlement();
      log(`撤销：${entry.label}`);
      if (preservedQr.length) {
        log(`撤销已保留期间新扫码入座的 ${preservedQr.map((player) => player.name).join('、')}`);
      }
      emit();
      return { ok: true, label: entry.label, preservedQr: preservedQr.map((player) => player.id) };
    },

    updateSettings(patch = {}) {
      const next = {
        ...state.settings,
        ...patch,
        prizeSplit: {
          ...state.settings.prizeSplit,
          ...(patch.prizeSplit || {}),
        },
      };
      const splitCheck = validatePrizeSplit(next.prizeSplit);
      if (!splitCheck.ok) return { ok: false, error: splitCheck.error };
      const buyIn = Number(next.buyIn);
      if (!Number.isFinite(buyIn) || buyIn <= 0) return { ok: false, error: '买入金额必须大于 0' };
      const stack = Number(next.startingStack);
      if (!Number.isFinite(stack) || stack < 100) return { ok: false, error: '起始筹码至少 100' };
      const maxRebuys = Math.floor(Number(next.maxRebuys));
      if (!Number.isFinite(maxRebuys) || maxRebuys < 0 || maxRebuys > 10) {
        return { ok: false, error: '重买上限应为 0-10 次' };
      }
      pushUndo('修改设置');
      state.settings = sanitizeSettings({
        ...next,
        buyIn,
        startingStack: stack,
        maxRebuys,
      });
      if (!state.players.some((player) => player.id === state.settings.hostId)) {
        state.settings.hostId = state.players[0]?.id || null;
      }
      log('更新比赛设置');
      invalidatePublishedSettlement();
      emit();
      return { ok: true, settings: state.settings };
    },

    addFriend(rawName) {
      const name = String(rawName || '').trim().slice(0, 24);
      if (!name) return;
      if (!state.friends.includes(name)) state.friends.unshift(name);
      state.friends = state.friends.slice(0, 60);
      if (persist) schedulePersist(true);
    },

    removeFriend(name) {
      state.friends = state.friends.filter((item) => item !== name);
      emit();
    },

    setTimerState(patch = {}) {
      const nextIndex = Number.isInteger(patch.index) ? patch.index : state.timer.index;
      state.timer.index = Math.min(Math.max(0, nextIndex), BLIND_LEVELS.length - 1);
      if (patch.remainingMs != null) state.timer.remainingMs = Math.max(0, Number(patch.remainingMs) || 0);
      if (patch.running != null) state.timer.running = Boolean(patch.running);
      if (patch.targetEndTime !== undefined) {
        state.timer.targetEndTime = patch.targetEndTime == null ? null : Number(patch.targetEndTime);
      }
      emit({ persistMode: 'throttle' });
    },

    resetTournament({ keepFriends = true } = {}) {
      const friends = keepFriends ? state.friends : [];
      const settings = state.settings;
      state = createInitialState();
      state.settings = settings;
      state.friends = friends;
      undoStack.length = 0;
      log('重置本局');
      emit();
      return { ok: true };
    },

    setPublishedSettlement(payload) {
      const clean = sanitizePublishedSettlement(payload);
      if (!clean) return { ok: false, error: '无效的结算数据' };
      const unchanged = state.publishedSettlement && JSON.stringify(state.publishedSettlement) === JSON.stringify(clean);
      state.publishedSettlement = clean;
      if (!unchanged) log('发布结算账单', 'settle');
      emit();
      return { ok: true, settlement: state.publishedSettlement, unchanged: Boolean(unchanged) };
    },

    clearPublishedSettlement() {
      const had = state.publishedSettlement != null;
      state.publishedSettlement = null;
      if (had) log('清除已发布结算账单');
      emit();
      return { ok: true };
    },

    /**
     * 应用远端快照：既接受云端房间 payload（tournament/timer/publishedSettlement），
     * 也接受完整 state（局主合并扫码报名后的结果）。观众模式使用 persist:false 的纯内存 store。
     */
    applyRemoteSnapshot(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return { ok: false, error: '无效快照' };
      const source = snapshot.tournament && typeof snapshot.tournament === 'object'
        ? snapshot.tournament
        : snapshot;
      if (source.settings && typeof source.settings === 'object') {
        state.settings = sanitizeSettings(source.settings);
      }
      if (Array.isArray(source.players)) {
        state.players = sanitizePlayers(source.players);
        state.players.sort((a, b) => a.seat - b.seat);
      }
      if (Array.isArray(source.friends)) {
        state.friends = [...new Set(source.friends.filter((name) => typeof name === 'string' && name.trim()).map((name) => name.trim().slice(0, 24)))].slice(0, 60);
      }
      if (source.positions && typeof source.positions === 'object') {
        state.positions = { btn: null, sb: null, bb: null, ...source.positions };
      }
      if (source.finished != null) state.finished = Boolean(source.finished);
      if (source.championId !== undefined) {
        state.championId = source.championId != null ? String(source.championId) : null;
      }
      if (Array.isArray(source.log)) state.log = clone(source.log).slice(0, 100);
      const remoteTimer = snapshot.timer && typeof snapshot.timer === 'object'
        ? snapshot.timer
        : source.timer;
      if (remoteTimer && typeof remoteTimer === 'object') {
        state.timer = sanitizeTimer(remoteTimer, createInitialState().timer);
      }
      if (snapshot.publishedSettlement !== undefined) {
        state.publishedSettlement = sanitizePublishedSettlement(snapshot.publishedSettlement);
      }
      if (snapshot.publishedSettlement === undefined && source.publishedSettlement !== undefined) {
        state.publishedSettlement = sanitizePublishedSettlement(source.publishedSettlement);
      }
      const parsedNextPlayer = Math.max(1, Math.floor(Number(source.nextPlayerId) || 0));
      const parsedNextSeat = Math.max(1, Math.floor(Number(source.nextSeat) || 0));
      state.nextPlayerId = Math.max(
        parsedNextPlayer || 1,
        state.nextPlayerId || 1,
        ...state.players.map((player) => Number(String(player.id).replace(/\D/g, '')) + 1 || 1),
      );
      state.nextSeat = Math.max(
        parsedNextSeat || 1,
        state.nextSeat || 1,
        ...state.players.map((player) => player.seat + 1),
      );
      if (!state.players.some((player) => player.id === state.settings.hostId)) {
        state.settings.hostId = state.players[0]?.id || null;
      }
      emit();
      return { ok: true };
    },

    cleanup() {
      if (persistTimer != null) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      listeners.clear();
      undoStack.length = 0;
    },
  };

  return api;
}
