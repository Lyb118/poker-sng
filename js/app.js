/**
 * 应用入口：DOM 控场。把 config / settlement / timer / audio / store 串起来。
 * 所有用户输入在写入 innerHTML 前都经过 escapeHtml，严防 XSS。
 */
import {
  BLIND_LEVELS,
  STARTING_CHIPS,
  TABLE_RULES,
  HAND_RANKINGS,
  formatClock,
  formatBlinds,
  describeStructureEntry,
  chipValueTotal,
  chipCountTotal,
  ONLINE_APP_URL,
} from './config.js';
import {
  settleModeA,
  settleModeB,
  formatMoney,
  formatSignedMoney,
  buildReportText,
  canRebuy,
  computeFinancials,
} from './settlement.js';
import { CountdownTimer } from './timer.js';
import { AudioCue } from './audio.js';
import { createStore } from './store.js';
import { renderQrSvg } from './qrcode.js';
import {
  ROOM_CODE_ALPHABET,
  REMOTE_CMD_TIMEOUT_MS,
  REMOTE_HOST_STALE_MS,
  SYNC_ROOM_TTL_MS,
  buildTournamentResetSyncMeta,
  buildRemoteUrl,
  buildRoomUrl,
  computeCtrlVerifier,
  computeGuestRemainingMs,
  createSyncController,
  generateClientId,
  generateRemoteSecret,
  isValidClientId,
  normalizeRoomCode,
  normalizeRemoteSecret,
  sanitizeNickname,
  sanitizeSyncMeta,
  stripCtrlParamFromUrl,
  verifyCtrlSecret,
} from './sync.js';

/* ------------------------------------------------------------------ */
/* DOM 快捷访问                                                          */
/* ------------------------------------------------------------------ */
const qs = (selector) => document.querySelector(selector);

const el = {
  tournamentName: qs('#tournamentName'),
  topMeta: qs('#topMeta'),
  statusPill: qs('#statusPill'),
  btnRoom: qs('#btnRoom'),
  guestBar: qs('#guestBar'),
  guestBarRoleWrap: qs('#guestBarRoleWrap'),
  guestBarRoom: qs('#guestBarRoom'),
  guestBarRole: qs('#guestBarRole'),
  guestBarSync: qs('#guestBarSync'),
  guestSoundToggle: qs('#guestSoundToggle'),
  btnGuestExit: qs('#btnGuestExit'),
  remoteStaleAlert: qs('#remoteStaleAlert'),
  btnRemoteRetry: qs('#btnRemoteRetry'),
  guestQuickJoinBar: qs('#guestQuickJoinBar'),
  guestQuickJoinText: qs('#guestQuickJoinText'),
  btnGuestQuickJoin: qs('#btnGuestQuickJoin'),
  guestJoinCard: qs('#guestJoinCard'),
  guestSettleView: qs('#guestSettleView'),
  btnSettings: qs('#btnSettings'),
  btnSeats: qs('#btnSeats'),
  btnRules: qs('#btnRules'),
  btnSettle: qs('#btnSettle'),
  stageKicker: qs('#stageKicker'),
  stageTitle: qs('#stageTitle'),
  levelMeta: qs('#levelMeta'),
  miniStatus: qs('#miniStatus'),
  clock: qs('#clock'),
  timerProgressBar: qs('#timerProgressBar'),
  sbValue: qs('#sbValue'),
  bbValue: qs('#bbValue'),
  blindUnit: qs('#blindUnit'),
  nextTitle: qs('#nextTitle'),
  nextDetail: qs('#nextDetail'),
  btnToggle: qs('#btnToggle'),
  btnPrev: qs('#btnPrev'),
  btnNext: qs('#btnNext'),
  btnMinus: qs('#btnMinus'),
  btnPlus: qs('#btnPlus'),
  remoteQuickBar: qs('#remoteQuickBar'),
  btnRemoteUndo: qs('#btnRemoteUndo'),
  btnRemoteJoinLock: qs('#btnRemoteJoinLock'),
  remotePendingBadge: qs('#remotePendingBadge'),
  btnFullscreen: qs('#btnFullscreen'),
  btnTestSound: qs('#btnTestSound'),
  rebuyLockNote: qs('#rebuyLockNote'),
  aliveCount: qs('#aliveCount'),
  totalChips: qs('#totalChips'),
  avgBB: qs('#avgBB'),
  poolValue: qs('#poolValue'),
  firstPrize: qs('#firstPrize'),
  secondPrize: qs('#secondPrize'),
  fundValue: qs('#fundValue'),
  firstPrizeLabel: qs('#firstPrizeLabel'),
  secondPrizeLabel: qs('#secondPrizeLabel'),
  fundPrizeLabel: qs('#fundPrizeLabel'),
  quickLog: qs('#quickLog'),
  panelsShell: qs('#panelsShell'),
  panelBackdrop: qs('#panelBackdrop'),
  closePanel: qs('#closePanel'),
  playerCount: qs('#playerCount'),
  addPlayerForm: qs('#addPlayerForm'),
  playerName: qs('#playerName'),
  btnQuickSeats: qs('#btnQuickSeats'),
  friendChips: qs('#friendChips'),
  btnShuffle: qs('#btnShuffle'),
  btnDraw: qs('#btnDraw'),
  btnUndo: qs('#btnUndo'),
  btnResetTournament: qs('#btnResetTournament'),
  positionSummary: qs('#positionSummary'),
  seatGrid: qs('#seatGrid'),
  activityLog: qs('#activityLog'),
  chipLegend: qs('#chipLegend'),
  rebuyChipHint: qs('#rebuyChipHint'),
  tableRules: qs('#tableRules'),
  blindTable: qs('#blindTable'),
  handGrid: qs('#handGrid'),
  hostSelect: qs('#hostSelect'),
  modeATab: qs('#modeATab'),
  modeBTab: qs('#modeBTab'),
  modeABody: qs('#modeABody'),
  modeBBody: qs('#modeBBody'),
  modeADesc: qs('#modeADesc'),
  modeBDesc: qs('#modeBDesc'),
  modeAStatus: qs('#modeAStatus'),
  remoteModeAPick: qs('#remoteModeAPick'),
  btnSettleA: qs('#btnSettleA'),
  resultA: qs('#resultA'),
  stackInputs: qs('#stackInputs'),
  stackCheck: qs('#stackCheck'),
  btnSettleB: qs('#btnSettleB'),
  resultB: qs('#resultB'),
  banner: qs('#banner'),
  bannerCard: qs('#bannerCard'),
  bannerClose: qs('#bannerClose'),
  bannerKicker: qs('#bannerKicker'),
  bannerTitle: qs('#bannerTitle'),
  bannerDetail: qs('#bannerDetail'),
  toast: qs('#toast'),
  settingsModal: qs('#settingsModal'),
  settingsForm: qs('#settingsForm'),
  setName: qs('#setName'),
  setBuyIn: qs('#setBuyIn'),
  setStack: qs('#setStack'),
  setMaxRebuys: qs('#setMaxRebuys'),
  setDefaultSeats: qs('#setDefaultSeats'),
  setSplitFirst: qs('#setSplitFirst'),
  setSplitSecond: qs('#setSplitSecond'),
  setSplitFund: qs('#setSplitFund'),
  splitSum: qs('#splitSum'),
  setRebuyToFund: qs('#setRebuyToFund'),
  setSound: qs('#setSound'),
  setVoice: qs('#setVoice'),
  setAutoAdvance: qs('#setAutoAdvance'),
  settingsError: qs('#settingsError'),
  confirmModal: qs('#confirmModal'),
  confirmTitle: qs('#confirmTitle'),
  confirmMessage: qs('#confirmMessage'),
  confirmOk: qs('#confirmOk'),
  roomModal: qs('#roomModal'),
  roomModalCard: qs('#roomModalCard'),
  roomModalBody: qs('#roomModalBody'),
  roomModalTitle: qs('#roomModalTitle'),
};

/* ------------------------------------------------------------------ */
/* 安全工具                                                              */
/* ------------------------------------------------------------------ */
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

let toastTimer = null;
function showToast(message, kind = '') {
  el.toast.textContent = message;
  el.toast.className = `toast ${kind}`.trim();
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, 2600);
}

let bannerTimer = null;
function showBanner(title, detail, kind = '') {
  el.bannerKicker.textContent =
    kind === 'break' ? '休息 / 换码' : kind === 'champion' ? '比赛结束' : kind === 'warning' ? '提醒' : '升盲提醒';
  el.bannerTitle.textContent = title;
  el.bannerDetail.textContent = detail;
  el.bannerCard.className = `banner-card ${kind}`.trim();
  el.banner.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { el.banner.hidden = true; }, 6000);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      showToast('已复制到剪贴板');
      return;
    }
  } catch {
    /* 回退到 execCommand */
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
    showToast('已复制到剪贴板');
  } catch {
    showToast('复制失败，请手动复制', 'error');
  }
  textarea.remove();
}

function timeHM(iso) {
  try {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function isTyping(target) {
  if (!target) return false;
  const tag = (target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/* ------------------------------------------------------------------ */
/* 角色识别 / 存储隔离 / 同步运行时                                       */
/* ------------------------------------------------------------------ */
const GUEST_CLIENT_KEY = 'poker-sng/client-id';
const GUEST_NICK_KEY = 'poker-sng/guest-nickname';
const GUEST_SOUND_KEY = 'poker-sng/guest-sound';
const REMOTE_AUTH_KEY = 'poker-sng/remote-auth';
const REMOTE_QR_MASK_MS = 30000;
const REMOTE_SETTINGS_WHITELIST = [
  'tournamentName',
  'buyIn',
  'startingStack',
  'maxRebuys',
  'defaultSeats',
  'prizeSplit',
  'rebuyToFund',
  'autoAdvance',
  'hostId',
];
const REMOTE_LOCK_BUTTON_IDS = {
  tournamentReset: ['btnResetTournament'],
  settleA: ['btnSettleA'],
  settleB: ['btnSettleB'],
  settings: ['btnSaveSettings'],
};
const HOST_ROOM_KEY = 'poker-sng/host-room';
const OFFLINE_SINGLE = Boolean(
  (typeof window !== 'undefined' && window.__OFFLINE_SINGLE__)
  || (typeof location !== 'undefined' && location.protocol === 'file:'),
);

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

const guestMemoryStorage = createMemoryStorage();
let guestStorageInstance = null;

/** 观众身份存储：localStorage 被微信无痕禁用时自动降级 sessionStorage + 内存。 */
function getGuestStorage() {
  if (guestStorageInstance) return guestStorageInstance;
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      const probe = '__psng_probe__';
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      guestStorageInstance = localStorage;
      return guestStorageInstance;
    }
  } catch {
    /* 继续降级 */
  }
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage) {
      const probe = '__psng_probe__';
      sessionStorage.setItem(probe, '1');
      sessionStorage.removeItem(probe);
      guestStorageInstance = sessionStorage;
      return guestStorageInstance;
    }
  } catch {
    /* 继续降级 */
  }
  guestStorageInstance = guestMemoryStorage;
  return guestStorageInstance;
}

function readHostRoomRecord() {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return null;
    const raw = localStorage.getItem(HOST_ROOM_KEY);
    if (!raw) return null;
    const record = JSON.parse(raw);
    if (!record || typeof record !== 'object') return null;
    if (!normalizeRoomCode(record.roomCode)) return null;
    if (typeof record.hostToken !== 'string' || record.hostToken.length < 16) return null;
    record.roomCode = normalizeRoomCode(record.roomCode);
    return record;
  } catch {
    return null;
  }
}

function writeHostRoomRecord(record) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return;
    localStorage.setItem(HOST_ROOM_KEY, JSON.stringify(record));
  } catch {
    /* 静默降级 */
  }
}

function clearHostRoomRecord() {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return;
    localStorage.removeItem(HOST_ROOM_KEY);
  } catch {
    /* 静默降级 */
  }
}

function generateHostToken() {
  let token = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      for (let i = 0; i < 32; i += 1) token += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
      return token;
    }
  } catch {
    /* 回退 Math.random */
  }
  for (let i = 0; i < 32; i += 1) token += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
  return token;
}

function readRemoteAuthMap() {
  let map = {};
  try {
    const raw = getGuestStorage().getItem(REMOTE_AUTH_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) map = parsed;
    }
  } catch {
    map = {};
  }
  const now = Date.now();
  let changed = false;
  for (const [code, entry] of Object.entries(map)) {
    const secret = normalizeRemoteSecret(entry && entry.secret);
    const savedAt = Number(entry && entry.savedAt);
    if (!normalizeRoomCode(code) || !secret || !Number.isFinite(savedAt) || now - savedAt > SYNC_ROOM_TTL_MS) {
      delete map[code];
      changed = true;
      continue;
    }
    map[code] = { secret, savedAt };
  }
  if (changed) {
    try { getGuestStorage().setItem(REMOTE_AUTH_KEY, JSON.stringify(map)); } catch { /* 忽略 */ }
  }
  return map;
}

function writeRemoteAuth(roomCode, secret) {
  const code = normalizeRoomCode(roomCode);
  const clean = normalizeRemoteSecret(secret);
  if (!code || !clean) return false;
  try {
    const map = readRemoteAuthMap();
    map[code] = { secret: clean, savedAt: Date.now() };
    getGuestStorage().setItem(REMOTE_AUTH_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

function clearRemoteAuth(roomCode) {
  const code = normalizeRoomCode(roomCode);
  if (!code) return;
  try {
    const map = readRemoteAuthMap();
    if (Object.prototype.hasOwnProperty.call(map, code)) {
      delete map[code];
      getGuestStorage().setItem(REMOTE_AUTH_KEY, JSON.stringify(map));
    }
  } catch {
    /* 忽略 */
  }
}

function scrubCtrlFromUrl() {
  let href = '';
  try {
    href = String(location.href);
  } catch {
    return false;
  }
  if (!/[?&]ctrl=/.test(href)) return false;
  const scrubbed = stripCtrlParamFromUrl(href);
  if (scrubbed && scrubbed !== href && typeof history !== 'undefined' && typeof history.replaceState === 'function') {
    try {
      history.replaceState(null, '', scrubbed);
      return true;
    } catch {
      /* 忽略 */
    }
  }
  return false;
}

function detectRole() {
  let rawRoom = '';
  let rawCtrl = '';
  try {
    const params = new URLSearchParams(location.search);
    rawRoom = params.get('room') || '';
    rawCtrl = params.get('ctrl') || '';
  } catch {
    rawRoom = '';
    rawCtrl = '';
  }
  const hostRecord = readHostRoomRecord();
  const code = normalizeRoomCode(rawRoom);
  if (!code) {
    if (rawCtrl) scrubCtrlFromUrl();
    const hostRecordFresh = Boolean(
      hostRecord
      && hostRecord.status !== 'closed'
      && Date.now() - Number(hostRecord.createdAt || 0) <= SYNC_ROOM_TTL_MS,
    );
    if (hostRecordFresh) {
      return {
        role: 'host',
        roomCode: hostRecord.roomCode,
        hostRecord,
        invalidRoomParam: Boolean(rawRoom && !code),
      };
    }
    if (hostRecord) clearHostRoomRecord();
    return { role: 'host', roomCode: '', hostRecord: null, invalidRoomParam: Boolean(rawRoom && !code) };
  }
  if (hostRecord && hostRecord.roomCode === code) {
    if (rawCtrl) scrubCtrlFromUrl();
    return { role: 'host', roomCode: code, hostRecord, invalidRoomParam: false };
  }
  const urlSecret = normalizeRemoteSecret(rawCtrl);
  if (urlSecret) {
    writeRemoteAuth(code, urlSecret);
    scrubCtrlFromUrl();
    return { role: 'remote', roomCode: code, remoteSecret: urlSecret, hostRecord: null, invalidRoomParam: false };
  }
  if (rawCtrl) scrubCtrlFromUrl();
  const authMap = readRemoteAuthMap();
  const saved = authMap[code];
  if (saved && normalizeRemoteSecret(saved.secret)) {
    return { role: 'remote', roomCode: code, remoteSecret: normalizeRemoteSecret(saved.secret), hostRecord: null, invalidRoomParam: false };
  }
  return { role: 'guest', roomCode: code, hostRecord: null, invalidRoomParam: false };
}

function normalizeHostMetaRecord(record) {
  if (!record || typeof record !== 'object') return null;
  return {
    roomCode: normalizeRoomCode(record.roomCode),
    seq: Math.max(1, Math.floor(Number(record.seq) || 1)),
    joinOpen: record.joinOpen !== false,
    autoLockAfterRebuy: record.autoLockAfterRebuy !== false,
    autoLockTriggered: Boolean(record.autoLockTriggered),
    createdAt: Number.isFinite(Number(record.createdAt)) ? Number(record.createdAt) : Date.now(),
    status: record.status === 'closed' ? 'closed' : 'active',
    closedAt: record.closedAt != null && Number.isFinite(Number(record.closedAt)) ? Number(record.closedAt) : null,
    hostDeviceId: typeof record.hostDeviceId === 'string' ? record.hostDeviceId : '',
  };
}

const ROLE_INFO = detectRole();
let currentRole = ROLE_INFO.role;

function isHostMode() {
  return currentRole === 'host';
}

function isRemoteMode() {
  return currentRole === 'remote';
}

function isGuestMode() {
  return currentRole === 'guest';
}

function isCloudClientMode() {
  return isGuestMode() || isRemoteMode();
}

const deviceClientId = (() => {
  if (!isCloudClientMode()) return '';
  const storage = getGuestStorage();
  try {
    const saved = storage.getItem(GUEST_CLIENT_KEY);
    if (isValidClientId(saved)) return saved;
  } catch {
    /* 忽略 */
  }
  const fresh = generateClientId();
  try { storage.setItem(GUEST_CLIENT_KEY, fresh); } catch { /* 忽略 */ }
  return fresh;
})();
const guestClientId = deviceClientId;

function readGuestValue(key, fallback = '') {
  if (!isCloudClientMode()) return fallback;
  try {
    const value = getGuestStorage().getItem(key);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

function writeGuestValue(key, value) {
  if (!isCloudClientMode()) return;
  try { getGuestStorage().setItem(key, String(value)); } catch { /* 忽略 */ }
}

let guestNickname = readGuestValue(GUEST_NICK_KEY, '');
let guestSoundEnabled = readGuestValue(GUEST_SOUND_KEY, '0') === '1';

/** 观众模式使用 persist:false 纯内存 store，绝不覆盖朋友手机本机的单机存档。 */
const store = isCloudClientMode() ? createStore({ persist: false }) : createStore();

const syncRuntime = {
  controller: null,
  roomCode: ROLE_INFO.roomCode || (ROLE_INFO.hostRecord?.roomCode || ''),
  hostMeta: normalizeHostMetaRecord(ROLE_INFO.hostRecord),
  hostToken: ROLE_INFO.hostRecord?.hostToken || '',
  syncMeta: sanitizeSyncMeta(null),
  remoteSecret: ROLE_INFO.remoteSecret || '',
  status: null,
  guestPayload: null,
  guestClock: null,
  guestPending: null,
  guestClosed: false,
  guestJoinSeq: 0,
  roomBigQr: false,
  applyingRemote: false,
  suppressStackReset: false,
  openingRoom: false,
  roomModalTab: 'guest',
  remoteQrRevealed: false,
  remoteQrTimer: null,
  remoteQrRemainSec: 0,
  remoteAuthState: ROLE_INFO.role === 'remote' ? 'verifying' : 'idle',
  remoteHostUnresponsive: false,
  lastNotifiedAckSeq: 0,
  remoteStackDraft: {},
  remoteStackAliveKey: '',
  remoteHostIdDraft: null,
  remotePendingActions: new Set(),
  remoteLockSeq: new Map(),
  remoteChampionDraft: '',
  remoteErrorA: null,
  remoteHelloSent: false,
  executingRemote: false,
  remoteSelfNameDraft: '',
};

const audio = new AudioCue({
  soundEnabled: isCloudClientMode() ? guestSoundEnabled : store.getState().settings.soundEnabled,
  voiceEnabled: isGuestMode() ? false : isRemoteMode() ? false : store.getState().settings.voiceEnabled,
});

let timer = null;
let prevSecond = null;
let rebuyCutoffWarned = false;
let wakeLockSentinel = null;

function currentDurationMs(index) {
  const entry = BLIND_LEVELS[index];
  return (entry?.minutes || 12) * 60000;
}

function makeTimer() {
  if (timer) timer.destroy();
  const t = store.getState().timer;
  if (isCloudClientMode()) {
    timer = new CountdownTimer({
      durationMs: currentDurationMs(t.index),
      intervalMs: 250,
      onTick: handleTick,
      onExpire: null,
    });
    const remoteRemaining = Number.isFinite(Number(t.remainingMs)) ? Number(t.remainingMs) : currentDurationMs(t.index);
    timer.syncFromPersisted({ remainingMs: remoteRemaining, running: false, targetEndTime: null });
    prevSecond = null;
    rebuyCutoffWarned = false;
    return;
  }
  timer = new CountdownTimer({
    durationMs: currentDurationMs(t.index),
    onTick: handleTick,
    onExpire: handleExpire,
  });
  timer.syncFromPersisted({ remainingMs: t.remainingMs, running: t.running, targetEndTime: t.targetEndTime });
  prevSecond = null;
  rebuyCutoffWarned = false;
}

function rebuildGuestTimer(desired) {
  if (timer) timer.destroy();
  timer = new CountdownTimer({
    durationMs: desired.duration,
    intervalMs: 250,
    onTick: handleTick,
    onExpire: null,
  });
  timer.syncFromPersisted({
    remainingMs: desired.remainingMs,
    running: desired.running,
    targetEndTime: desired.localTargetEndMs,
  });
  prevSecond = null;
  rebuyCutoffWarned = false;
}

/**
 * 观众端时钟还原：localTargetEndMs = serverTargetEndMs - Δ_guest。
 * 仅在级别/启停变化或目标时刻偏差 > 600ms 时重建抖动计时，250ms 本地平滑跳表。
 */
function applyGuestTimerFromRemote(payload) {
  if (!payload || payload.status === 'closed') return;
  const remoteTimer = payload.timer || {};
  const controller = syncRuntime.controller;
  const rawOffset = controller ? controller.getClockOffset() : 0;
  const guestOffset = Number.isFinite(Number(rawOffset)) ? Number(rawOffset) : 0;
  const running = Boolean(remoteTimer.running);
  const nowMs = Date.now();
  let localTargetEndMs = null;
  let remainingMs = 0;
  if (running && remoteTimer.serverTargetEndMs != null && Number.isFinite(Number(remoteTimer.serverTargetEndMs))) {
    localTargetEndMs = Number(remoteTimer.serverTargetEndMs) - guestOffset;
    remainingMs = Math.max(0, Math.round(localTargetEndMs - nowMs));
  } else {
    remainingMs = computeGuestRemainingMs({
      serverTargetEndMs: remoteTimer.serverTargetEndMs,
      guestOffsetMs: guestOffset,
      snapshotRemainingMs: remoteTimer.remainingMs,
      serverSnapshotAtMs: remoteTimer.serverSnapshotAtMs,
      nowMs,
      running,
    });
    if (running) localTargetEndMs = nowMs + remainingMs;
  }
  const index = Math.min(Math.max(0, Number(remoteTimer.index) || 0), BLIND_LEVELS.length - 1);
  const desired = {
    index,
    running: running && remainingMs > 0,
    localTargetEndMs: running && remainingMs > 0 ? localTargetEndMs : null,
    remainingMs,
    duration: currentDurationMs(index),
  };
  const prev = syncRuntime.guestClock;
  let needSync = true;
  if (prev && prev.index === desired.index && prev.running === desired.running) {
    if (desired.running && prev.localTargetEndMs != null && desired.localTargetEndMs != null) {
      needSync = Math.abs(desired.localTargetEndMs - prev.localTargetEndMs) > 600;
    } else {
      needSync = Math.abs((prev.remainingMs || 0) - desired.remainingMs) > 600;
    }
  }
  if (!needSync) return;
  syncRuntime.guestClock = desired;
  if (!timer) {
    makeTimer();
    if (desired.running) {
      timer.destroy();
      rebuildGuestTimer(desired);
    }
    return;
  }
  rebuildGuestTimer(desired);
}

function currentBigBlind(index) {
  let idx = index;
  while (idx >= 0) {
    const entry = BLIND_LEVELS[idx];
    if (entry && !entry.isBreak && entry.bb != null) return entry.bb;
    idx -= 1;
  }
  return BLIND_LEVELS[0]?.bb || 0;
}

function handleTick(ms) {
  const sec = Math.ceil(ms / 1000);
  const secondChanged = prevSecond !== sec;
  el.clock.textContent = formatClock(ms);

  const duration = timer?.durationMs || 1;
  const ratio = Math.min(1, Math.max(0, ms / duration));
  el.timerProgressBar.style.width = `${(ratio * 100).toFixed(2)}%`;

  el.clock.classList.remove('warn', 'danger');
  el.timerProgressBar.classList.remove('warn', 'danger');
  if (sec > 0 && sec <= 10) {
    el.clock.classList.add('danger');
    el.timerProgressBar.classList.add('danger');
  } else if (sec > 0 && sec <= 60) {
    el.clock.classList.add('warn');
    el.timerProgressBar.classList.add('warn');
  }

  if (prevSecond != null) {
    if (sec === 60 && prevSecond > 60) audio.warning();
    if (sec <= 5 && sec > 0 && sec < prevSecond) audio.tick();
  }
  prevSecond = sec;

  const state = store.getState();
  const entry = BLIND_LEVELS[state.timer.index];
  if (entry && !entry.isBreak && entry.level === 4 && sec <= 300 && sec > 0 && !rebuyCutoffWarned) {
    rebuyCutoffWarned = true;
    if (isHostMode()) {
      audio.warning();
      audio.speak('重买即将截止，仅剩五分钟');
      showToast('⚠ 重买即将截止：L4 结束后进入休息 1，重买锁死');
    }
  }

  if (isCloudClientMode() && secondChanged) updateGuestSyncLabel();
}

function handleExpire() {
  if (isGuestMode()) return;
  if (isRemoteMode()) return;
  releaseWakeLock();
  const state = store.getState();
  const index = state.timer.index;
  const auto = state.settings.autoAdvance !== false;

  if (index >= BLIND_LEVELS.length - 1) {
    store.setTimerState({ running: false, remainingMs: 0, targetEndTime: null });
    showBanner('比赛结束', '已到最后一级 L15 · 30,000 / 60,000，本赛程计时完成', 'champion');
    audio.speak('已到最后一级，赛程计时完成');
    renderAll();
    return;
  }
  goToStage(index + 1, { start: auto, announce: true });
}

function goToStage(index, { start = false, announce = false } = {}) {
  if (isGuestMode()) return;
  if (isRemoteMode()) return;
  const entry = BLIND_LEVELS[index];
  if (!entry) return;
  const duration = entry.minutes * 60000;
  timer.setDuration(duration, { keepRunning: false });
  prevSecond = null;
  rebuyCutoffWarned = false;
  store.setTimerState({ index, remainingMs: duration, running: false, targetEndTime: null });
  renderStage();
  renderBoards();
  if (start) startTimer();
  if (announce) announceStage(index);
}

function breakDetail(entry) {
  return entry && entry.afterLevel === 4
    ? '换码（回收 100 换 500）· 重买截止'
    : '换码（回收 500 换 1000）';
}

function announceStage(index) {
  const entry = BLIND_LEVELS[index];
  if (!entry) return;
  if (entry.isBreak) {
    audio.breakBell();
    audio.speak(`进入${entry.breakName}，请换码`);
    showBanner(entry.breakName, `${entry.minutes} 分钟 · ${breakDetail(entry)}`, 'break');
  } else {
    audio.levelUpBell();
    audio.speak(`升盲：第 ${entry.level} 级，小盲 ${entry.sb}，大盲 ${entry.bb}`);
    showBanner(`第 ${entry.level} 级`, `小盲 ${entry.sb.toLocaleString()} · 大盲 ${entry.bb.toLocaleString()} · ${entry.minutes} 分钟`);
  }
}

function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && typeof navigator.wakeLock.request === 'function') {
      navigator.wakeLock.request('screen').then((sentinel) => {
        wakeLockSentinel = sentinel;
        sentinel?.addEventListener?.('release', () => { wakeLockSentinel = null; });
      }).catch(() => {});
    }
  } catch {
    /* 忽略 */
  }
}

function releaseWakeLock() {
  try { wakeLockSentinel?.release?.(); } catch { /* 忽略 */ }
  wakeLockSentinel = null;
}

function startTimer() {
  if (isGuestMode()) return;
  if (isRemoteMode()) return;
  if (!timer) return;
  if (timer.getRemainingMs() <= 0) {
    const idx = store.getState().timer.index;
    timer.setDuration(currentDurationMs(idx), { keepRunning: false });
    store.setTimerState({ remainingMs: timer.getRemainingMs(), running: false, targetEndTime: null });
  }
  audio.unlock();
  timer.start();
  requestWakeLock();
  store.setTimerState({ running: true, remainingMs: timer.getRemainingMs(), targetEndTime: timer.targetEndTime });
}

function pauseTimer() {
  if (isGuestMode()) return;
  if (isRemoteMode()) return;
  if (!timer) return;
  timer.pause();
  releaseWakeLock();
  store.setTimerState({ running: false, remainingMs: timer.getRemainingMs(), targetEndTime: null });
}

function toggleTimer() {
  if (isGuestMode()) return;
  if (isRemoteMode()) {
    if (!timer) return;
    sendRemoteAction('timer.setRunning', { running: !timer.isRunning });
    return;
  }
  if (!timer) return;
  if (timer.isRunning) pauseTimer();
  else startTimer();
}

function persistTimerNow() {
  if (isGuestMode()) return;
  if (isRemoteMode()) return;
  if (!timer) return;
  store.setTimerState({ running: timer.isRunning, remainingMs: timer.getRemainingMs(), targetEndTime: timer.targetEndTime });
  store.flush();
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                  */
/* ------------------------------------------------------------------ */
function renderTopBar() {
  const state = store.getState();
  el.tournamentName.textContent = state.settings.tournamentName;
  const headcount = state.players.length > 0 ? state.players.length : state.settings.defaultSeats;
  el.topMeta.textContent = `${headcount} 人 · 买入 ${state.settings.buyIn} · 起始 ${state.settings.startingStack.toLocaleString()}`;
  renderStatus();
}

function renderStatus() {
  const state = store.getState();
  const running = Boolean(timer && timer.isRunning);
  if (state.finished) {
    el.statusPill.textContent = '已结束';
    el.statusPill.className = 'status-pill done';
  } else if (running) {
    el.statusPill.textContent = '进行中';
    el.statusPill.className = 'status-pill running';
  } else if (state.players.length >= 2) {
    el.statusPill.textContent = '待开始';
    el.statusPill.className = 'status-pill paused';
  } else {
    el.statusPill.textContent = '待开始';
    el.statusPill.className = 'status-pill';
  }
  el.miniStatus.textContent = running ? '计时进行中' : isRemoteMode() ? '等待大屏同步' : '按 Space 开始';
}

function updateToggleButton() {
  const running = Boolean(timer && timer.isRunning);
  if (isRemoteMode()) {
    el.btnToggle.textContent = running ? '⏸ 暂停' : '▶ 开始';
    return;
  }
  el.btnToggle.innerHTML = running
    ? '<span class="key">Space</span> 暂停'
    : '<span class="key">Space</span> 开始';
}

function renderStage() {
  const state = store.getState();
  const entry = BLIND_LEVELS[state.timer.index];
  const desc = describeStructureEntry(entry);

  el.stageKicker.textContent = entry?.isBreak ? '休息段' : '当前级别';
  el.stageTitle.textContent = desc.title;
  el.levelMeta.textContent = entry
    ? entry.isBreak
      ? `${entry.minutes} 分钟 · ${breakDetail(entry)}`
      : `${entry.minutes} 分钟 · 无前注`
    : '';

  if (entry && !entry.isBreak) {
    el.sbValue.textContent = entry.sb.toLocaleString();
    el.bbValue.textContent = entry.bb.toLocaleString();
    el.blindUnit.textContent = '单位：筹码 · 全程无前注';
  } else {
    el.sbValue.textContent = '—';
    el.bbValue.textContent = '—';
    el.blindUnit.textContent = '休息段';
  }

  const next = BLIND_LEVELS[state.timer.index + 1];
  if (next) {
    const nd = describeStructureEntry(next);
    el.nextTitle.textContent = next.isBreak ? nd.title : `${nd.title} · ${formatBlinds(next.sb, next.bb)}`;
    el.nextDetail.textContent = `${next.minutes} 分钟${next.isBreak ? ` · ${breakDetail(next)}` : ''}`;
  } else {
    el.nextTitle.textContent = '已到最后一级';
    el.nextDetail.textContent = '';
  }

  renderRebuyNote();
  renderBlindTable();
}

function renderRebuyNote() {
  const state = store.getState();
  const index = state.timer.index;
  const entry = BLIND_LEVELS[index];
  if (state.finished) {
    el.rebuyLockNote.textContent = '比赛已结束';
    el.rebuyLockNote.className = 'rebuy-note closed';
  } else if (!entry || entry.isBreak || entry.level > 4) {
    el.rebuyLockNote.textContent = index >= 4 ? '重买已截止：休息 1 开始后锁死' : '重买已截止';
    el.rebuyLockNote.className = 'rebuy-note closed';
  } else {
    const remain = 4 - entry.level;
    el.rebuyLockNote.textContent = `重买窗口：L1-L4（还剩 ${remain} 级）· 每人最多 ${state.settings.maxRebuys} 次`;
    el.rebuyLockNote.className = 'rebuy-note';
  }
}

function formatSplitPercent(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0%';
  return `${Math.round(num * 100) / 100}%`;
}

function renderPrizeCopy() {
  const settings = store.getState().settings;
  const split = settings.prizeSplit;
  const firstPct = formatSplitPercent(split.first);
  const secondPct = formatSplitPercent(split.second);
  const fundPct = formatSplitPercent(split.fund);
  const restPct = formatSplitPercent(Math.max(0, 100 - (Number(split.fund) || 0)));
  const rebuyToFund = Boolean(settings.rebuyToFund);

  el.firstPrizeLabel.textContent = `冠军 ${firstPct}`;
  el.secondPrizeLabel.textContent = `亚军 ${secondPct}`;
  el.fundPrizeLabel.textContent = rebuyToFund ? `聚餐基金 ${fundPct}+重买` : `聚餐基金 ${fundPct}`;

  el.modeADesc.innerHTML = rebuyToFund
    ? `免数筹码：初始买入按 <strong>冠军 ${firstPct} / 亚军 ${secondPct} / 聚餐基金 ${fundPct}</strong> 拆分，重买款 100% 进聚餐基金，自动计算每人净盈亏并给出统一向局主收付的指引。`
    : `免数筹码：按总买入的 <strong>冠军 ${firstPct} / 亚军 ${secondPct} / 聚餐基金 ${fundPct}</strong> 自动计算每人净盈亏，并给出统一向局主收付的指引。`;
  el.modeBDesc.innerHTML = rebuyToFund
    ? `提前收摊：填写场上玩家各自剩余筹码，初始买入先锁定 <strong>${fundPct} 聚餐基金</strong>，重买款 100% 进聚餐基金，初始买入剩余 ${restPct} 按 Chip Chop 或 ICM 公平估值分配。`
    : `提前收摊：填写场上玩家各自剩余筹码，先锁定 <strong>${fundPct} 聚餐基金</strong>，剩余 ${restPct} 按 Chip Chop 或 ICM 公平估值分配。`;
}

function renderBoards() {
  const state = store.getState();
  renderPrizeCopy();
  const alive = state.players.filter((p) => !p.eliminated);
  const totalRebuys = state.players.reduce((sum, p) => sum + (p.rebuys || 0), 0);
  const aliveCount = alive.length;
  const totalChips = (state.players.length + totalRebuys) * state.settings.startingStack;

  el.aliveCount.textContent = String(aliveCount);
  el.totalChips.textContent = totalChips.toLocaleString();

  const bb = currentBigBlind(state.timer.index);
  el.avgBB.textContent = aliveCount > 0 && bb > 0 ? String(Math.floor(totalChips / aliveCount / bb)) : '0';

  let pool = 0;
  let first = 0;
  let second = 0;
  let fund = 0;
  if (state.players.length >= 2) {
    try {
      const fin = computeFinancials({
        players: state.players,
        buyIn: state.settings.buyIn,
        prizeSplit: state.settings.prizeSplit,
        rebuyToFund: state.settings.rebuyToFund,
      });
      pool = fin.totalPoolCents;
      first = fin.championCents;
      second = fin.secondCents;
      fund = fin.fundCents;
    } catch {
      /* 保持 0 */
    }
  }
  el.poolValue.textContent = formatMoney(pool);
  el.firstPrize.textContent = formatMoney(first);
  el.secondPrize.textContent = formatMoney(second);
  el.fundValue.textContent = formatMoney(fund);
}

function renderSeats() {
  const state = store.getState();
  const players = [...state.players].sort((a, b) => a.seat - b.seat);
  el.playerCount.textContent = `${players.length} / ${state.settings.maxPlayers} 人`;

  if (isGuestMode()) {
    renderGuestSeats(players, state);
    renderGuestJoinCard(state);
    renderPositions();
    renderActivity();
    renderQuickLog();
    return;
  }

  if (isRemoteMode()) {
    renderRemoteSeats(players, state);
    return;
  }

  if (players.length === 0) {
    el.seatGrid.innerHTML = '<div class="empty-state">还没有玩家。输入名字回车入座，或点「一键补足座位」按默认人数补足。</div>';
  } else {
    el.seatGrid.innerHTML = players.map((p) => {
      const tags = [];
      if (state.positions.btn === p.id) tags.push('<span class="pos-tag btn">BTN</span>');
      if (state.positions.sb === p.id) tags.push('<span class="pos-tag sb">SB</span>');
      if (state.positions.bb === p.id) tags.push('<span class="pos-tag bb">BB</span>');

      const gate = canRebuy(state, p.id);
      const rebuyBtn = gate.allowed
        ? `<button class="btn small" type="button" data-action="rebuy" data-id="${escapeHtml(p.id)}">重买</button>`
        : '';
      const elimBtn = !p.eliminated && !state.finished
        ? `<button class="btn small" type="button" data-action="eliminate" data-id="${escapeHtml(p.id)}">淘汰</button>`
        : '';
      const renameBtn = `<button class="btn small" type="button" data-action="rename" data-id="${escapeHtml(p.id)}">改名</button>`;
      const removeBtn = `<button class="btn small danger-outline" type="button" data-action="remove" data-id="${escapeHtml(p.id)}">移除</button>`;
      const sourceTag = p.source === 'qr' ? '<span class="seat-source">扫码</span>' : '';

      const cls = p.eliminated ? 'eliminated' : p.id === state.championId ? 'champion' : '';
      const statusText = p.eliminated ? `第 ${p.place ?? '-'} 名` : state.finished ? '存活' : '在局';

      return `<div class="seat-card ${cls}">
        <div class="seat-top">
          <span class="seat-index">#${p.seat}</span>
          <span class="seat-name">${escapeHtml(p.name)}</span>
          ${sourceTag}
          <span class="seat-pos">${tags.join('')}</span>
        </div>
        <div class="seat-stats">
          <span>买入 <strong>${1 + (p.rebuys || 0)}</strong> 手</span>
          <span>重买 <strong>${p.rebuys || 0}</strong> 次</span>
          <span>${statusText}</span>
        </div>
        <div class="seat-actions">${rebuyBtn}${elimBtn}${renameBtn}${removeBtn}</div>
      </div>`;
    }).join('');
  }

  renderFriends();
  renderPositions();
  renderActivity();
  renderHostSelect();
  renderQuickLog();
}

function renderRemoteSeats(players, state) {
  renderRemoteSelfCard(state);
  if (players.length === 0) {
    el.seatGrid.innerHTML = '<div class="empty-state">还没有玩家。输入名字回车入座，或点「一键补足座位」按默认人数补足，也可在上方以局主本人身份上桌。</div>';
  } else {
    el.seatGrid.innerHTML = players.map((p) => {
      const isMe = Boolean(deviceClientId && p.clientId === deviceClientId);
      const tags = [];
      if (state.positions.btn === p.id) tags.push('<span class="pos-tag btn">BTN</span>');
      if (state.positions.sb === p.id) tags.push('<span class="pos-tag sb">SB</span>');
      if (state.positions.bb === p.id) tags.push('<span class="pos-tag bb">BB</span>');
      const gate = canRebuy(state, p.id);
      const rebuyBtn = gate.allowed
        ? `<button class="btn small" type="button" data-action="rebuy" data-id="${escapeHtml(p.id)}">重买</button>`
        : '';
      const elimBtn = !p.eliminated && !state.finished
        ? `<button class="btn small" type="button" data-action="eliminate" data-id="${escapeHtml(p.id)}">淘汰</button>`
        : '';
      const renameBtn = `<button class="btn small" type="button" data-action="rename" data-id="${escapeHtml(p.id)}">改名</button>`;
      const removeBtn = `<button class="btn small danger-outline" type="button" data-action="remove" data-id="${escapeHtml(p.id)}">移除</button>`;
      const sourceTag = p.source === 'qr' ? '<span class="seat-source">扫码</span>' : '';
      const hands = 1 + (Number(p.rebuys) || 0);
      const spent = hands * Number(state.settings.buyIn || 0);
      const statusText = p.eliminated
        ? `第 ${p.place ?? '-'} 名`
        : state.finished
          ? (p.id === state.championId ? '冠军' : '存活')
          : '在局';
      const cls = [
        isMe ? 'is-me' : '',
        p.eliminated ? 'eliminated' : p.id === state.championId ? 'champion' : '',
      ].filter(Boolean).join(' ');
      return `<div class="seat-card ${cls}" data-player-id="${escapeHtml(p.id)}">
        <div class="seat-top">
          <span class="seat-index">#${p.seat}</span>
          <span class="seat-name">${escapeHtml(p.name)}</span>
          ${isMe ? '<span class="me-badge">我</span>' : ''}
          ${sourceTag}
          <span class="seat-pos">${tags.join('')}</span>
        </div>
        <div class="seat-stats">
          <span>累计买入 <strong>${hands}</strong> 手 · <strong>${spent}</strong> 元</span>
          <span>重买 <strong>${p.rebuys || 0}</strong> 次</span>
          <span>${statusText}</span>
        </div>
        <div class="seat-actions">${rebuyBtn}${elimBtn}${renameBtn}${removeBtn}</div>
      </div>`;
    }).join('');
  }
  renderPositions();
  renderActivity();
  renderHostSelect();
  renderQuickLog();
}

function renderRemoteSelfCard(state) {
  const card = el.guestJoinCard;
  if (!card) return;
  card.hidden = false;
  const active = document.activeElement;
  const activeId = active && card.contains(active) && active.id ? active.id : '';
  const activeValue = activeId ? active.value : '';
  const selStart = activeId && typeof active.selectionStart === 'number' ? active.selectionStart : null;
  const selEnd = activeId && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
  const payload = syncRuntime.guestPayload;
  const myPlayer = state.players.find((p) => deviceClientId && p.clientId === deviceClientId) || null;
  let html = '';
  if (syncRuntime.guestClosed || (payload && payload.status === 'closed')) {
    html = '<div class="guest-identity"><p class="guest-hint warn">房间已关闭，遥控已冻结。</p></div>';
  } else if (!payload || syncRuntime.remoteAuthState !== 'verified') {
    html = '<div class="guest-identity"><p class="guest-hint">正在校验遥控权限…</p></div>';
  } else if (myPlayer) {
    const hands = 1 + (Number(myPlayer.rebuys) || 0);
    const spent = hands * Number(state.settings.buyIn || 0);
    const remainingRebuys = Math.max(0, Number(state.settings.maxRebuys || 0) - (Number(myPlayer.rebuys) || 0));
    html = `<div class="guest-identity seated">
      <div class="identity-head">
        <span class="me-badge">我</span>
        <strong>${escapeHtml(myPlayer.name)}</strong>
        <span class="identity-title">#${myPlayer.seat} 号位 · 局主本人</span>
      </div>
      <p class="guest-hint">累计投入 ${spent} 元（${hands} 手）· 剩余可重买 ${remainingRebuys} 次${myPlayer.eliminated ? ` · 第 ${myPlayer.place ?? '-'} 名` : ''}</p>
    </div>`;
  } else {
    const unbound = state.players.filter((p) => !p.clientId);
    const prefilled = syncRuntime.remoteSelfNameDraft || guestNickname || '';
    html = `<div class="guest-identity">
      <div class="identity-head"><span class="identity-title">局主本人身份</span><strong>以局主本人身份上桌</strong></div>
      <form class="guest-form" id="remoteSelfJoinForm">
        <input id="remoteSelfNameInput" type="text" maxlength="12" placeholder="你的昵称（1-12 字）" value="${escapeHtml(prefilled)}" autocomplete="off" />
        <button class="btn primary small" type="submit">作为选手上桌</button>
      </form>
      <p class="guest-hint">以局主本人身份入座不受报名锁定限制，随时可上桌。</p>
      ${unbound.length ? `<p class="guest-hint">或把已有座位标为「我」：</p><div class="remote-bind-chips">${unbound.map((p) => `<button class="btn small" type="button" data-bind-player-id="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>`).join('')}</div>` : ''}
    </div>`;
  }
  if (card.dataset.htmlSig !== html) {
    card.innerHTML = html;
    card.dataset.htmlSig = html;
  }
  if (activeId) {
    const input = card.querySelector(`#${activeId}`);
    if (input) {
      if (input.value !== activeValue) input.value = activeValue;
      try {
        input.focus();
        if (selStart != null && typeof input.setSelectionRange === 'function') {
          input.setSelectionRange(selStart, selEnd != null ? selEnd : selStart);
        }
      } catch {
        /* 忽略 */
      }
    }
  }
}

function guestMyPlayer(state) {
  if (!isCloudClientMode() || !guestClientId) return null;
  return state.players.find((player) => player.clientId === guestClientId) || null;
}

function guestMetaInfo() {
  const payload = syncRuntime.guestPayload;
  const meta = (payload && payload.syncMeta) || {};
  return {
    processed: meta.processedJoins ? meta.processedJoins[guestClientId] || null : null,
    kicked: meta.kickedClients ? meta.kickedClients[guestClientId] || null : null,
    joinOpen: payload ? payload.joinOpen !== false : true,
  };
}

function guestNextJoinSeq({ kind = 'join' } = {}) {
  const { processed, kicked } = guestMetaInfo();
  const processedSeq = Math.max(0, Number(processed && processed.lastSeq) || 0);
  const kickedSeq = Math.max(0, Number(kicked && kicked.minJoinSeq) || 0);
  let base = Math.max(processedSeq, Number(syncRuntime.guestJoinSeq) || 0);
  if (kind === 'rejoin' && kickedSeq > 0) base = Math.max(base, kickedSeq - 1);
  if (kind === 'reset') base = Math.max(processedSeq, Number(syncRuntime.guestJoinSeq) || 0);
  return base + 1;
}

const GUEST_REASON_TEXT = {
  JOIN_LOCKED: '局主已锁定报名，当前仅可观赛',
  ROOM_FULL: '座位已满，暂时无法入座',
  GAME_FINISHED: '比赛已结束，无法入座',
  INVALID_NICKNAME: '昵称无效，请重新输入',
  KICKED: '你已被局主移出座位',
};

function renderGuestSeats(players, state) {
  if (!players.length) {
    el.seatGrid.innerHTML = '<div class="empty-state">还没有玩家入座。填写昵称即可成为第一位选手。</div>';
    return;
  }
  el.seatGrid.innerHTML = players.map((p) => {
    const isMe = Boolean(guestClientId && p.clientId === guestClientId);
    const tags = [];
    if (state.positions.btn === p.id) tags.push('<span class="pos-tag btn">BTN</span>');
    if (state.positions.sb === p.id) tags.push('<span class="pos-tag sb">SB</span>');
    if (state.positions.bb === p.id) tags.push('<span class="pos-tag bb">BB</span>');
    const hands = 1 + (Number(p.rebuys) || 0);
    const spent = hands * Number(state.settings.buyIn || 0);
    const remainingRebuys = Math.max(0, Number(state.settings.maxRebuys || 0) - (Number(p.rebuys) || 0));
    const statusText = p.eliminated
      ? `第 ${p.place ?? '-'} 名`
      : state.finished
        ? (p.id === state.championId ? '冠军' : '存活')
        : '在局';
    const cls = [
      isMe ? 'is-me' : '',
      p.eliminated ? 'eliminated' : p.id === state.championId ? 'champion' : '',
    ].filter(Boolean).join(' ');
    const sourceTag = p.source === 'qr' ? '<span class="seat-source">扫码</span>' : '';
    return `<div class="seat-card ${cls}" data-player-id="${escapeHtml(p.id)}">
      <div class="seat-top">
        <span class="seat-index">#${p.seat}</span>
        <span class="seat-name">${escapeHtml(p.name)}</span>
        ${isMe ? '<span class="me-badge">我</span>' : ''}
        ${sourceTag}
        <span class="seat-pos">${tags.join('')}</span>
      </div>
      <div class="seat-stats">
        <span>累计买入 <strong>${hands}</strong> 手 · <strong>${spent}</strong> 元</span>
        <span>剩余重买 <strong>${remainingRebuys}</strong> 次</span>
        <span>${statusText}</span>
      </div>
    </div>`;
  }).join('');
}

function renderGuestJoinCard(state) {
  if (!isGuestMode()) {
    el.guestJoinCard.hidden = true;
    el.guestJoinCard.innerHTML = '';
    return;
  }
  el.guestJoinCard.hidden = false;
  const card = el.guestJoinCard;
  const active = document.activeElement;
  const activeId = active && card.contains(active) && active.id ? active.id : '';
  const activeValue = activeId ? active.value : '';
  const selStart = activeId && typeof active.selectionStart === 'number' ? active.selectionStart : null;
  const selEnd = activeId && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;

  const payload = syncRuntime.guestPayload;
  const myPlayer = guestMyPlayer(state);
  const { processed, kicked, joinOpen } = guestMetaInfo();
  const processedSeq = Math.max(0, Number(processed && processed.lastSeq) || 0);
  if (processedSeq > syncRuntime.guestJoinSeq) syncRuntime.guestJoinSeq = processedSeq;
  if (syncRuntime.guestPending && processedSeq >= syncRuntime.guestPending.seq) syncRuntime.guestPending = null;
  const pending = syncRuntime.guestPending;
  const rejected = processed && processed.outcome === 'rejected' ? processed : null;
  const full = state.players.length >= Number(state.settings.maxPlayers || 10);
  const kickedSeq = Math.max(0, Number(kicked && kicked.minJoinSeq) || 0);
  const wasKicked = Boolean(!myPlayer && kicked && processedSeq < kickedSeq);
  let html = '';

  if (syncRuntime.guestClosed) {
    html = '<div class="guest-identity"><p class="guest-hint warn">局主已关闭房间，当前展示的是最后一次同步的状态。</p></div>';
  } else if (!payload) {
    html = `<div class="guest-identity"><p class="guest-hint">正在连接房间 <strong>${escapeHtml(ROLE_INFO.roomCode)}</strong> …</p></div>`;
  } else if (myPlayer) {
    const hands = 1 + (Number(myPlayer.rebuys) || 0);
    const spent = hands * Number(state.settings.buyIn || 0);
    const remainingRebuys = Math.max(0, Number(state.settings.maxRebuys || 0) - (Number(myPlayer.rebuys) || 0));
    html = `<div class="guest-identity seated">
      <div class="identity-head">
        <span class="me-badge">我</span>
        <strong>${escapeHtml(myPlayer.name)}</strong>
        <span class="identity-title">#${myPlayer.seat} 号位 · 已入座</span>
      </div>
      <p class="guest-hint">累计投入 ${spent} 元（${hands} 手）· 剩余可重买 ${remainingRebuys} 次${myPlayer.eliminated ? ` · 第 ${myPlayer.place ?? '-'} 名` : ''}</p>`;
    if (!state.finished) {
      html += `<form class="guest-form" id="guestRenameForm">
        <input id="guestRenameInput" type="text" maxlength="12" placeholder="新昵称（1-12 字）" value="${escapeHtml(myPlayer.name)}" autocomplete="off" />
        <button class="btn small" type="submit">改名</button>
      </form>`;
    }
    if (pending && pending.kind === 'rename') {
      html += '<p class="guest-hint">已提交改名，等待局主同步…</p>';
    }
    html += '</div>';
  } else if (wasKicked) {
    const canRejoin = joinOpen && !state.finished && !full;
    html = `<div class="guest-identity is-kicked">
      <div class="identity-head"><span class="identity-title">入场提示</span><strong>你已被局主移出座位</strong></div>
      <p class="guest-hint warn">为避免误踢，系统不会自动重新入座。</p>`;
    if (canRejoin) {
      const savedName = guestNickname || '';
      html += `<form class="guest-form" id="guestRejoinForm">
        <input id="guestRejoinInput" type="text" maxlength="12" placeholder="昵称（1-12 字）" value="${escapeHtml(savedName)}" autocomplete="off" />
        <button class="btn primary small" type="submit">重新申请入座</button>
      </form>`;
    } else {
      const reason = state.finished ? '比赛已结束' : !joinOpen ? '当前报名已锁定，仅可观赛' : full ? '座位已满，暂不可重新申请' : '当前仅可观赛';
      html += `<p class="guest-hint">${reason}</p>`;
    }
    if (pending && pending.kind === 'rejoin') {
      html += '<p class="guest-hint">已重新提交入座申请，等待局主确认…</p>';
    }
    html += '</div>';
  } else if (processed && processed.outcome === 'reset' && joinOpen && !full && !state.finished) {
    const savedName = guestNickname || '';
    html = `<div class="guest-identity">
      <div class="identity-head"><span class="identity-title">新局已开始</span><strong>新的一局已开始，点击重新入座</strong></div>
      <p class="guest-hint">上一局已重置，为避免幽灵自动入座，需要你手动确认重新上桌。</p>
      <form class="guest-form" id="guestResetRejoinForm">
        <input id="guestResetRejoinInput" type="text" maxlength="12" placeholder="昵称（1-12 字）" value="${escapeHtml(savedName)}" autocomplete="off" />
        <button class="btn primary small" type="submit">重新入座</button>
      </form>`;
    if (pending && pending.kind === 'reset') {
      html += '<p class="guest-hint">已提交重新入座申请，等待局主确认…</p>';
    }
    html += '</div>';
  } else if (state.finished) {
    html = '<div class="guest-identity"><p class="guest-hint">比赛已结束，感谢观赛。</p></div>';
  } else if (!joinOpen) {
    html = `<div class="guest-identity">
      <div class="identity-head"><span class="identity-title">观众模式</span><strong>报名已锁定</strong></div>
      <p class="guest-hint">局主已锁定报名，当前仅可观赛（进入休息 1 或完赛后会自动锁定）。</p>
    </div>`;
  } else if (full) {
    html = `<div class="guest-identity">
      <div class="identity-head"><span class="identity-title">观众模式</span><strong>座位已满</strong></div>
      <p class="guest-hint">当前 ${state.players.length} / ${state.settings.maxPlayers} 人已满座，可继续观赛。</p>
    </div>`;
  } else {
    const prefilled = guestNickname || '';
    html = `<div class="guest-identity">
      <div class="identity-head"><span class="identity-title">自助入座</span><strong>填写昵称，加入牌桌</strong></div>
      <form class="guest-form" id="guestJoinForm">
        <input id="guestNicknameInput" type="text" maxlength="12" placeholder="你的昵称（1-12 字）" value="${escapeHtml(prefilled)}" autocomplete="off" />
        <button class="btn primary small" type="submit">申请入座</button>
      </form>
      <p class="guest-hint">报名开放至 L4 结束（进入休息 1 自动锁定）；入座后可自助改名，重名会自动加 (2)。</p>`;
    if (pending) {
      html += `<p class="guest-hint">已提交入座申请，等待局主确认…</p>`;
    } else if (rejected) {
      html += `<p class="guest-hint bad">${escapeHtml(GUEST_REASON_TEXT[rejected.reason] || '入座被拒绝，请重试')}</p>`;
    }
    html += '</div>';
  }

  if (card.dataset.htmlSig !== html) {
    card.innerHTML = html;
    card.dataset.htmlSig = html;
  }
  if (activeId) {
    const input = card.querySelector(`#${activeId}`);
    if (input) {
      if (input.value !== activeValue) input.value = activeValue;
      try {
        input.focus();
        if (selStart != null && typeof input.setSelectionRange === 'function') {
          input.setSelectionRange(selStart, selEnd != null ? selEnd : selStart);
        }
      } catch {
        /* 忽略 */
      }
    }
  }
}

function renderGuestBar() {
  if (!isCloudClientMode()) {
    el.guestBar.hidden = true;
    el.guestBar.classList.remove('is-remote');
    return;
  }
  el.guestBar.hidden = false;
  const remote = isRemoteMode();
  el.guestBar.classList.toggle('is-remote', remote);
  if (remote) {
    el.guestBarRoom.textContent = `🎮 房间 ${ROLE_INFO.roomCode}`;
    el.guestBarRole.textContent = syncRuntime.guestClosed
      ? '房间已关闭'
      : syncRuntime.remoteAuthState === 'verified'
        ? '局主遥控模式'
        : '正在校验遥控权限…';
    el.btnGuestExit.textContent = '退出遥控';
  } else {
    el.guestBarRoom.textContent = `房间 ${ROLE_INFO.roomCode}`;
    el.guestBarRole.textContent = syncRuntime.guestClosed ? '房间已关闭' : '选手视角';
    el.btnGuestExit.textContent = '退出房间';
  }
  el.guestSoundToggle.checked = guestSoundEnabled;
  updateGuestSyncLabel();
}

function updateGuestSyncLabel() {
  if (!isCloudClientMode() || !el.guestBarSync) return;
  const status = syncRuntime.status;
  let text = '正在连接…';
  let offline = false;
  if (syncRuntime.guestClosed) {
    text = '房间已关闭';
    offline = true;
  } else if (isRemoteMode() && syncRuntime.remoteAuthState !== 'verified') {
    text = '正在校验遥控权限…';
    offline = true;
  } else if (isRemoteMode() && syncRuntime.remoteHostUnresponsive) {
    text = '⚠ 大屏未响应';
    offline = true;
  } else if (isRemoteMode() && (syncRuntime.controller?.getPendingCommands?.() || []).length > 0) {
    text = `⏳ 同步 ${syncRuntime.controller.getPendingCommands().length} 条指令…`;
  } else if (status) {
    if (status.state === 'active' && status.lastSyncAt) {
      const ageSec = Math.max(0, Math.round((Date.now() - status.lastSyncAt) / 1000));
      text = ageSec <= 1 ? '已同步 · 刚刚' : `已同步 ${ageSec} 秒前`;
    } else if (status.state === 'waiting') {
      text = '等待局主推送房间数据…';
      offline = true;
    } else if (status.state === 'retrying' || status.state === 'offline') {
      const delay = Math.round((Number(status.retryDelayMs) || 0) / 1000);
      text = `重连中${delay ? `（${delay}s）` : ''}`;
      offline = true;
    } else if (status.state === 'closed') {
      text = '房间已关闭';
      offline = true;
    } else if (status.lastError) {
      text = status.lastError;
    }
  }
  if (el.guestBarSync.textContent !== text) el.guestBarSync.textContent = text;
  el.guestBarRoleWrap.classList.toggle('is-offline', offline);
}

function renderGuestQuickJoin() {
  if (!isGuestMode()) {
    el.guestQuickJoinBar.hidden = true;
    return;
  }
  const state = store.getState();
  const myPlayer = guestMyPlayer(state);
  const show = !myPlayer && !state.finished && !syncRuntime.guestClosed;
  el.guestQuickJoinBar.hidden = !show;
  if (!show) return;
  const payload = syncRuntime.guestPayload;
  const { processed, kicked, joinOpen } = guestMetaInfo();
  const processedSeq = Number(processed && processed.lastSeq) || 0;
  const kickedSeq = Number(kicked && kicked.minJoinSeq) || 0;
  const wasKicked = Boolean(kicked && processedSeq < kickedSeq);
  const full = state.players.length >= Number(state.settings.maxPlayers || 10);
  if (!payload) {
    el.guestQuickJoinText.textContent = '正在连接房间，稍候可自助填昵称入座…';
    el.btnGuestQuickJoin.hidden = true;
  } else if (wasKicked) {
    el.guestQuickJoinText.textContent = '你已被移出座位，可在座位页手动重新申请入座';
    el.btnGuestQuickJoin.textContent = '去座位页';
    el.btnGuestQuickJoin.hidden = false;
  } else if (processed && processed.outcome === 'reset' && joinOpen && !full) {
    el.guestQuickJoinText.textContent = '新的一局已开始，点击重新入座';
    el.btnGuestQuickJoin.textContent = '重新入座';
    el.btnGuestQuickJoin.hidden = false;
  } else if (!joinOpen) {
    el.guestQuickJoinText.textContent = '局主已锁定报名，当前仅可观赛';
    el.btnGuestQuickJoin.hidden = true;
  } else if (full) {
    el.guestQuickJoinText.textContent = `座位已满（${state.players.length}/${state.settings.maxPlayers}），当前仅可观赛`;
    el.btnGuestQuickJoin.hidden = true;
  } else {
    el.guestQuickJoinText.textContent = '还没入座？填个昵称即可加入牌桌，与全桌同步看赛况';
    el.btnGuestQuickJoin.textContent = '立即入座';
    el.btnGuestQuickJoin.hidden = false;
  }
}

function guestBillGuidance(settlement, player) {
  const transfers = settlement.transfers || {};
  const host = transfers.host || {};
  const hostName = escapeHtml(host.name || '局主');
  if (host.id && player.id === host.id) {
    const collectLines = (transfers.collect || []).map((c) => `${escapeHtml(c.name)} 转给你 ${formatMoney(c.amountCents)} 元`);
    const payLines = (transfers.pay || []).map((c) => `你转给 ${escapeHtml(c.name)} ${formatMoney(c.amountCents)} 元`);
    const lines = [...collectLines, ...payLines];
    return `你是局主，统一收付：${lines.length ? lines.join('；') : '无需额外收付'}。请留存聚餐基金 <strong>${formatMoney(host.retainedFundCents || 0)} 元</strong>。`;
  }
  const collect = (transfers.collect || []).find((item) => item.id === player.id);
  const pay = (transfers.pay || []).find((item) => item.id === player.id);
  if (collect) {
    return `请通过微信转账给局主 <strong>${hostName}</strong> <strong>${formatMoney(collect.amountCents)} 元</strong>。`;
  }
  if (pay) {
    return `无需转账；局主 <strong>${hostName}</strong> 会通过微信转账给你 <strong>${formatMoney(pay.amountCents)} 元</strong>。`;
  }
  if (player.netCents < 0) {
    return `请通过微信转账给局主 <strong>${hostName}</strong> <strong>${formatMoney(-player.netCents)} 元</strong>。`;
  }
  if (player.netCents > 0) {
    return `局主 <strong>${hostName}</strong> 会通过微信转账给你 <strong>${formatMoney(player.netCents)} 元</strong>。`;
  }
  return '无需额外收付，奖金与买入已在局主处结清。';
}

function renderGuestSettleView() {
  if (!isCloudClientMode()) {
    el.guestSettleView.hidden = true;
    el.guestSettleView.innerHTML = '';
    return;
  }
  const state = store.getState();
  const settlement = state.publishedSettlement;
  if (isRemoteMode() && !settlement) {
    el.guestSettleView.hidden = true;
    el.guestSettleView.innerHTML = '';
    el.guestSettleView.dataset.htmlSig = '';
    return;
  }
  el.guestSettleView.hidden = false;
  let html = '';
  if (!settlement) {
    html = '<div class="guest-empty">局主尚未发布结算账单。<br/>生成「模式 A / 模式 B」结算后，这里会自动显示你的专属账单卡片。</div>';
  } else {
    const myPlayer = guestMyPlayer(state);
    if (myPlayer) {
      const mine = (settlement.players || []).find((player) => player.id === myPlayer.id) || null;
      if (mine) {
        const netClass = mine.netCents > 0 ? 'pos' : mine.netCents < 0 ? 'neg' : '';
        const subtitle = settlement.mode === 'A'
          ? `模式 A · 第 ${mine.place ?? '-'} 名`
          : `模式 B · ${settlement.method === 'icm' ? 'ICM 公平估值' : '筹码占比 Chip Chop'}`;
        html += `<div class="my-bill-card">
          <h3>我的专属账单 · ${escapeHtml(mine.name)}</h3>
          <p class="my-bill-sub">${escapeHtml(subtitle)} · 共 ${1 + (Number(mine.rebuys) || 0)} 手买入</p>
          <div class="my-bill-grid">
            <div class="bill-item"><span class="bill-label">我的总投入</span><span class="bill-value">${formatMoney(mine.paidCents)} 元</span></div>
            <div class="bill-item"><span class="bill-label">我的奖金</span><span class="bill-value">${formatMoney(mine.prizeCents)} 元</span></div>
            <div class="bill-item"><span class="bill-label">我的净盈亏</span><span class="bill-value ${netClass}">${formatSignedMoney(mine.netCents)} 元</span></div>
          </div>
          <div class="my-bill-guide"><strong>微信转账指引：</strong>${guestBillGuidance(settlement, mine)}</div>
        </div>`;
      } else {
        html += '<div class="guest-empty">你已入座，但本账单中没有你的记录，请查看下方全员明细。</div>';
      }
    } else {
      html += '<div class="guest-empty">你当前以观众身份观赛，未参与本局结算。可在下方查看全员明细与战报。</div>';
    }
    html += `<div id="guestSettleResult">${buildResultHtml(settlement)}</div>`;
  }
  if (el.guestSettleView.dataset.htmlSig !== html) {
    el.guestSettleView.innerHTML = html;
    el.guestSettleView.dataset.htmlSig = html;
    if (settlement) bindCopy(el.guestSettleView, settlement);
  }
}

function renderRoomButton() {
  if (!el.btnRoom) return;
  if (!isHostMode()) {
    el.btnRoom.hidden = true;
    el.btnRoom.classList.remove('is-live');
    return;
  }
  el.btnRoom.hidden = false;
  if (syncRuntime.roomCode && syncRuntime.controller) {
    el.btnRoom.textContent = `📡 ${syncRuntime.roomCode}`;
    el.btnRoom.classList.add('is-live');
  } else {
    el.btnRoom.textContent = '📱 扫码加入';
    el.btnRoom.classList.remove('is-live');
  }
}

function formatRoomSyncStatus(status) {
  if (!status) return { text: '正在同步…', cls: 'room-sync' };
  if (status.state === 'active') {
    return status.connected
      ? { text: '🟢 实时同步中', cls: 'room-sync ok' }
      : { text: '🟠 等待网络…', cls: 'room-sync warn' };
  }
  if (status.state === 'retrying') {
    const delay = Math.round((Number(status.retryDelayMs) || 0) / 1000);
    return { text: `🟠 网络波动${delay ? `，${delay}s 后重试` : ''}`, cls: 'room-sync warn' };
  }
  if (status.state === 'offline') return { text: '⚪ 离线，恢复后自动重连', cls: 'room-sync warn' };
  if (status.state === 'suspended') return { text: '⏸ 另一标签页已接管控场', cls: 'room-sync bad' };
  if (status.state === 'closed') return { text: '⛔ 已关闭', cls: 'room-sync bad' };
  return { text: '正在同步…', cls: 'room-sync' };
}

function updateRoomStatusUi() {
  if (!isHostMode()) return;
  const node = document.getElementById('roomSyncStatus');
  if (!node) return;
  const info = formatRoomSyncStatus(syncRuntime.status);
  if (node.textContent !== info.text) node.textContent = info.text;
  node.className = info.cls;
}

function updateRoomLiveFields() {
  if (!isHostMode()) return;
  const state = store.getState();
  const seatEl = document.getElementById('roomSeatCount');
  if (seatEl) seatEl.textContent = `${state.players.length} / ${state.settings.maxPlayers}`;
  const meta = syncRuntime.hostMeta || {};
  const joinOpen = meta.joinOpen !== false;
  const joinEl = document.getElementById('roomJoinStateText');
  if (joinEl) joinEl.textContent = joinOpen ? '允许扫码自助入座' : '报名已锁定，仅观赛';
  const toggle = document.getElementById('roomJoinOpenToggle');
  if (toggle) toggle.checked = joinOpen;
  updateRoomStatusUi();
}

function persistHostRuntimeRecord() {
  if (!isHostMode() || OFFLINE_SINGLE) return;
  const controller = syncRuntime.controller;
  if (!controller || !syncRuntime.roomCode) return;
  const meta = syncRuntime.hostMeta || {};
  writeHostRoomRecord({
    roomCode: syncRuntime.roomCode,
    hostToken: syncRuntime.hostToken,
    hostDeviceId: (controller.getHostDeviceId && controller.getHostDeviceId()) || meta.hostDeviceId || '',
    hostTabId: (controller.getHostTabId && controller.getHostTabId()) || meta.hostTabId || '',
    seq: Math.max(1, Math.floor(Number(meta.seq) || 1)),
    joinOpen: meta.joinOpen !== false,
    autoLockAfterRebuy: meta.autoLockAfterRebuy !== false,
    autoLockTriggered: Boolean(meta.autoLockTriggered),
    createdAt: Number.isFinite(Number(meta.createdAt)) ? Number(meta.createdAt) : Date.now(),
    status: meta.status === 'closed' ? 'closed' : 'active',
    closedAt: meta.closedAt != null ? meta.closedAt : null,
    remoteSecret: syncRuntime.remoteSecret || '',
    syncMeta: sanitizeSyncMeta(syncRuntime.syncMeta),
  });
}

function renderRemotePresenceHtml() {
  const presence = syncRuntime.syncMeta?.remotePresence || {};
  const entries = Object.entries(presence)
    .filter(([clientId, entry]) => isValidClientId(clientId) && entry && typeof entry === 'object')
    .sort((a, b) => (Number(b[1].lastSeenAt) || 0) - (Number(a[1].lastSeenAt) || 0));
  if (!entries.length) return '⚪ 暂未检测到遥控手机连接';
  const entry = entries[0][1];
  const serverNowMs = Date.now() + (syncRuntime.controller?.getClockOffset?.() || 0);
  const ageSec = Math.max(0, Math.round((serverNowMs - (Number(entry.lastSeenAt) || serverNowMs)) / 1000));
  const ageText = ageSec <= 1 ? '刚刚' : `${ageSec} 秒前`;
  const label = String(entry.label || '局主手机').slice(0, 24);
  return `🟢 ${escapeHtml(label)}已连接 · ${ageText}活跃`;
}

function renderRoomModal() {
  if (!isHostMode()) return;
  const card = el.roomModalCard;
  const isLive = Boolean(syncRuntime.controller && syncRuntime.roomCode);
  card.classList.toggle('qr-big', Boolean(syncRuntime.roomBigQr && isLive));
  if (OFFLINE_SINGLE) {
    el.roomModalTitle.textContent = '📱 扫码加入（在线版）';
    const svg = renderQrSvg(ONLINE_APP_URL, { label: '扫码打开 poker-sng 在线版' });
    el.roomModalBody.innerHTML = `<div class="room-qr-layout">
      <div class="qr-box" id="offlineOnlineQr">${svg}</div>
      <p class="room-link">${escapeHtml(ONLINE_APP_URL)}</p>
      <p class="room-intro">当前是离线单文件（纯单机，不发起任何网络请求）。<br/>想和朋友联机同步看赛况：请用微信扫描上方二维码打开在线版，由局主点击「📱 扫码加入 → 开启联机房间」开启房间，朋友再扫房间码入座。</p>
    </div>`;
    return;
  }
  if (!isLive) {
    el.roomModalTitle.textContent = '📱 扫码加入';
    el.roomModalBody.innerHTML = `<p class="room-intro">开启后，朋友用微信扫一扫即可自助填昵称入座，并在手机上实时同步看赛况、盲注与结算账单。<br/><br/>· 默认<b>按需手动开启</b>：不开启时本页 100% 纯单机、零网络请求；<br/>· 开启后默认允许开赛前及 L1～L4（前 48 分钟重买窗口内）扫码补位，进入休息 1 或完赛后自动锁定报名；<br/>· 局主可在本弹窗随时手动开放 / 锁定报名或关闭房间，关闭不会影响本机单机牌局。</p>
      <div class="room-actions"><button class="btn primary" id="btnOpenRoom" type="button" ${syncRuntime.openingRoom ? 'disabled' : ''}>${syncRuntime.openingRoom ? '正在开启…' : '开启联机房间'}</button></div>`;
    return;
  }
  const code = syncRuntime.roomCode;
  if (!syncRuntime.remoteSecret) syncRuntime.remoteSecret = generateRemoteSecret();
  const remoteSecret = syncRuntime.remoteSecret;
  const verifier = computeCtrlVerifier(code, remoteSecret);
  if (syncRuntime.syncMeta.ctrlVerifier !== verifier) {
    syncRuntime.syncMeta = sanitizeSyncMeta({ ...syncRuntime.syncMeta, ctrlVerifier: verifier });
    persistHostRuntimeRecord();
  }
  const url = buildRoomUrl(code);
  const remoteUrl = buildRemoteUrl(code, remoteSecret);
  const svg = renderQrSvg(url, { label: `扫码加入房间 ${code}` });
  const remoteSvg = renderQrSvg(remoteUrl, { label: '扫码连接局主遥控' });
  const state = store.getState();
  const meta = syncRuntime.hostMeta || {};
  const joinOpen = meta.joinOpen !== false;
  const tab = syncRuntime.roomModalTab === 'remote' ? 'remote' : 'guest';
  const revealed = tab === 'remote' && syncRuntime.remoteQrRevealed;
  const remain = Math.max(0, Math.ceil(Number(syncRuntime.remoteQrRemainSec) || 0)) || 30;
  el.roomModalTitle.textContent = '📡 联机房间';
  el.roomModalBody.innerHTML = `
    <div class="room-mode-tabs" role="tablist">
      <button class="room-mode-tab ${tab === 'guest' ? 'is-active' : ''}" id="roomTabGuest" data-room-tab="guest" type="button">👥 朋友扫码入座（只读）</button>
      <button class="room-mode-tab ${tab === 'remote' ? 'is-active' : ''}" id="roomTabRemote" data-room-tab="remote" type="button">🎮 局主手机遥控</button>
    </div>
    <div class="room-pane" data-room-pane="guest" ${tab === 'guest' ? '' : 'hidden'}>
      <div class="room-qr-layout">
        <div class="qr-box" id="roomQrBox">${svg}</div>
        <div class="room-code-row">
          <span class="room-code">${escapeHtml(code)}</span>
          <button class="btn small" id="btnCopyRoomLink" type="button">复制链接</button>
        </div>
        <p class="room-link">${escapeHtml(url)}</p>
        <div class="room-meta-row">
          <span>入座 <strong id="roomSeatCount">${state.players.length} / ${state.settings.maxPlayers}</strong></span>
          <span id="roomJoinStateText">${joinOpen ? '允许扫码自助入座' : '报名已锁定，仅观赛'}</span>
          <span class="room-sync" id="roomSyncStatus">正在同步…</span>
        </div>
        <label class="check room-toggle-line">
          <input type="checkbox" id="roomJoinOpenToggle" ${joinOpen ? 'checked' : ''} /> 允许扫码自助入座（取消勾选则锁定报名仅观赛）
        </label>
        <p class="room-note">默认进入休息 1（L4 结束）或完赛后自动锁定报名；也可随时在上方手动开放 / 锁定。关闭房间后扫码手机停止同步，本机单机牌局不受影响。</p>
        <div class="room-actions">
          <button class="btn" id="btnToggleBigQr" type="button">${syncRuntime.roomBigQr ? '退出大屏亮码' : '🔍 全屏放大亮码'}</button>
          <button class="btn danger-outline" id="btnCloseRoom" type="button">关闭房间</button>
        </div>
      </div>
    </div>
    <div class="room-pane remote-pane" data-room-pane="remote" ${tab === 'remote' ? '' : 'hidden'}>
      <div class="remote-security-note">⚠ 仅限局主本人手机扫码！切勿让牌友扫此码或将遥控链接发到牌友群。</div>
      <div class="remote-qr-wrap ${revealed ? '' : 'is-masked'}" id="remoteQrWrap">
        <div class="qr-box" id="remoteQrBox">${remoteSvg}</div>
        <div class="remote-qr-overlay" id="remoteQrOverlay" ${revealed ? 'hidden' : ''}>
          <p>局主遥控码已隐藏（防投屏被误扫）</p>
          <button class="btn primary small" id="btnRevealRemoteQr" type="button">👁 点击显示局主遥控码</button>
          <p class="remote-qr-hint">显示后 30 秒自动遮盖 · 扫码连上后自动隐藏</p>
        </div>
      </div>
      ${revealed ? `<div class="remote-qr-revealed-bar"><span id="remoteQrCountdown">将于 ${remain} 秒后自动遮盖</span><button class="btn small" id="btnHideRemoteQr" type="button">🙈 立即遮盖</button></div>` : ''}
      <div class="remote-presence-box" id="roomRemotePresence">${renderRemotePresenceHtml()}</div>
      <div class="room-actions">
        <button class="btn small" id="btnCopyRemoteLink" type="button">📋 复制遥控链接</button>
        <button class="btn small danger-outline" id="btnResetRemoteSecret" type="button">🔄 重置遥控码（踢掉旧遥控设备）</button>
      </div>
    </div>`;
  updateRoomStatusUi();
  updateRoomLiveFields();
}

function buildHostControllerOptions() {
  return {
    role: 'host',
    roomCode: syncRuntime.roomCode || null,
    hostDeviceId: syncRuntime.hostMeta?.hostDeviceId || '',
    initialHostMeta: syncRuntime.hostMeta || undefined,
    getHostMeta: () => syncRuntime.hostMeta,
    getState: () => store.getState(),
    getLiveTimer: () => {
      const state = store.getState();
      if (!timer) return state.timer;
      return {
        index: state.timer.index,
        running: timer.isRunning,
        remainingMs: timer.getRemainingMs(),
        targetEndTime: timer.targetEndTime,
      };
    },
    getSyncMeta: () => syncRuntime.syncMeta,
    getRemoteSecret: () => syncRuntime.remoteSecret || '',
    setSyncMeta: (meta) => {
      syncRuntime.syncMeta = sanitizeSyncMeta(meta);
      persistHostRuntimeRecord();
    },
    applyReconciledState: (nextState) => {
      syncRuntime.applyingRemote = true;
      try {
        store.applyRemoteSnapshot(nextState);
      } finally {
        syncRuntime.applyingRemote = false;
      }
      persistHostRuntimeRecord();
    },
    executeRemoteCommand: (cmd, ctx) => executeHostRemoteCommand(cmd, ctx),
    onRemotePresence: () => {
      if (isHostMode() && !el.roomModal.hidden) renderRoomModal();
    },
    setHostMeta: (meta) => {
      syncRuntime.hostMeta = { ...(syncRuntime.hostMeta || {}), ...meta };
      persistHostRuntimeRecord();
      renderRoomButton();
      updateRoomLiveFields();
    },
    onStatus: (status) => {
      syncRuntime.status = status;
      updateRoomStatusUi();
    },
    onAutoLock: () => {
      showToast('已进入休息 1，扫码报名自动锁定（可在房间弹窗手动开放）');
      renderRoomButton();
      if (!el.roomModal.hidden) renderRoomModal();
    },
    onJoinDecisions: (decisions) => {
      if (!Array.isArray(decisions)) return;
      const seated = decisions.filter((item) => item.outcome === 'seated');
      const renamed = decisions.filter((item) => item.outcome === 'renamed');
      if (seated.length) showToast(`${seated.map((item) => item.name || '选手').join('、')} 已通过扫码入座`);
      else if (renamed.length) showToast(`${renamed.map((item) => item.name || '选手').join('、')} 已同步改名`);
    },
  };
}

async function openHostRoomFlow() {
  if (!isHostMode() || syncRuntime.openingRoom) return;
  el.roomModal.hidden = false;
  if (OFFLINE_SINGLE) {
    renderRoomModal();
    return;
  }
  if (syncRuntime.controller && syncRuntime.roomCode) {
    renderRoomModal();
    return;
  }
  syncRuntime.openingRoom = true;
  renderRoomModal();
  try {
    const controller = createSyncController(buildHostControllerOptions());
    syncRuntime.controller = controller;
    const result = await controller.claimRoom();
    if (!result || !result.ok) {
      syncRuntime.controller = null;
      syncRuntime.openingRoom = false;
      try { controller.destroy(); } catch { /* 忽略 */ }
      renderRoomModal();
      showToast(`开启联机房间失败：${result?.error || '网络异常'}`, 'error');
      return;
    }
    syncRuntime.roomCode = result.roomCode;
    syncRuntime.hostToken = generateHostToken();
    syncRuntime.remoteSecret = generateRemoteSecret();
    syncRuntime.syncMeta = sanitizeSyncMeta({
      ctrlVerifier: computeCtrlVerifier(result.roomCode, syncRuntime.remoteSecret),
    });
    syncRuntime.roomModalTab = 'guest';
    syncRuntime.remoteQrRevealed = false;
    clearRemoteQrTimer();
    syncRuntime.hostMeta = normalizeHostMetaRecord({
      ...(syncRuntime.hostMeta || {}),
      ...(controller.getHostMeta() || {}),
      roomCode: result.roomCode,
      hostDeviceId: controller.getHostDeviceId(),
    });
    syncRuntime.openingRoom = false;
    persistHostRuntimeRecord();
    controller.start();
    renderRoomButton();
    renderRoomModal();
    showToast(`联机房间已开启：${result.roomCode} · 朋友可扫码入座`);
  } catch (error) {
    syncRuntime.openingRoom = false;
    if (syncRuntime.controller) {
      try { syncRuntime.controller.destroy(); } catch { /* 忽略 */ }
      syncRuntime.controller = null;
    }
    syncRuntime.remoteSecret = '';
    renderRoomModal();
    showToast(`开启联机房间失败：${error?.message || error}`, 'error');
  }
}

function restoreHostRoomOnInit() {
  if (!isHostMode() || OFFLINE_SINGLE) return;
  const record = ROLE_INFO.hostRecord;
  if (!record) return;
  if (
    record.status === 'closed'
    || Date.now() - Number(record.createdAt || 0) > SYNC_ROOM_TTL_MS
  ) {
    clearHostRoomRecord();
    return;
  }
  const code = normalizeRoomCode(record.roomCode);
  if (!code) {
    clearHostRoomRecord();
    return;
  }
  syncRuntime.roomCode = code;
  syncRuntime.hostToken = record.hostToken;
  syncRuntime.hostMeta = normalizeHostMetaRecord(record);
  syncRuntime.syncMeta = sanitizeSyncMeta(record.syncMeta);
  const restoredSecret = normalizeRemoteSecret(record.remoteSecret) || generateRemoteSecret();
  syncRuntime.remoteSecret = restoredSecret;
  syncRuntime.syncMeta = sanitizeSyncMeta({
    ...syncRuntime.syncMeta,
    ctrlVerifier: computeCtrlVerifier(code, restoredSecret),
  });
  try {
    const controller = createSyncController(buildHostControllerOptions());
    syncRuntime.controller = controller;
    persistHostRuntimeRecord();
    controller.start();
  } catch {
    syncRuntime.controller = null;
  }
  renderRoomButton();
}

async function closeHostRoomFlow() {
  if (!isHostMode() || !syncRuntime.controller) return;
  const controller = syncRuntime.controller;
  let closeOk = true;
  try {
    const res = await controller.closeRoom();
    closeOk = Boolean(res && res.ok);
  } catch {
    closeOk = false;
  }
  syncRuntime.controller = null;
  syncRuntime.roomCode = '';
  syncRuntime.hostMeta = null;
  syncRuntime.hostToken = '';
  syncRuntime.status = null;
  syncRuntime.roomBigQr = false;
  syncRuntime.remoteSecret = '';
  syncRuntime.syncMeta = sanitizeSyncMeta(null);
  syncRuntime.roomModalTab = 'guest';
  syncRuntime.remoteQrRevealed = false;
  clearRemoteQrTimer();
  el.roomModalCard.classList.remove('qr-big');
  clearHostRoomRecord();
  renderRoomButton();
  el.roomModal.hidden = true;
  showToast(
    closeOk ? '房间已关闭，本机牌局继续' : '已本地关闭房间（网络异常，云端房间将在 24 小时后自动过期）',
    closeOk ? '' : 'error',
  );
}

/* ------------------------------------------------------------------ */
/* v3 大屏端：遥控指令执行器、遥控码管理与防偷扫                        */
/* ------------------------------------------------------------------ */
function clearRemoteQrTimer() {
  if (syncRuntime.remoteQrTimer) {
    clearInterval(syncRuntime.remoteQrTimer);
    syncRuntime.remoteQrTimer = null;
  }
  syncRuntime.remoteQrRemainSec = 0;
}

function startRemoteQrCountdown() {
  clearRemoteQrTimer();
  syncRuntime.remoteQrRevealed = true;
  syncRuntime.remoteQrRemainSec = Math.round(REMOTE_QR_MASK_MS / 1000);
  syncRuntime.remoteQrTimer = setInterval(() => {
    if (!syncRuntime.remoteQrRevealed || syncRuntime.roomModalTab !== 'remote' || el.roomModal.hidden) {
      clearRemoteQrTimer();
      return;
    }
    syncRuntime.remoteQrRemainSec = Math.max(0, (Number(syncRuntime.remoteQrRemainSec) || 0) - 1);
    const node = document.getElementById('remoteQrCountdown');
    if (node) node.textContent = `将于 ${syncRuntime.remoteQrRemainSec} 秒后自动遮盖`;
    if (syncRuntime.remoteQrRemainSec <= 0) hideRemoteQr();
  }, 1000);
}

function hideRemoteQr(message = '') {
  clearRemoteQrTimer();
  const wasRevealed = syncRuntime.remoteQrRevealed;
  syncRuntime.remoteQrRevealed = false;
  if (isHostMode() && !el.roomModal.hidden) renderRoomModal();
  if (message) showToast(message);
  return wasRevealed;
}

function onRoomModalClosed() {
  clearRemoteQrTimer();
  syncRuntime.remoteQrRevealed = false;
  syncRuntime.roomBigQr = false;
  el.roomModalCard?.classList.remove('qr-big');
}

function autoHideRemoteQrOnConnect() {
  if (!isHostMode() || !syncRuntime.remoteQrRevealed) return false;
  hideRemoteQr();
  showToast('📱 局主手机已连上遥控，二维码已自动隐藏');
  return true;
}

function resetRemoteSecretFlow() {
  if (!isHostMode() || !syncRuntime.controller || !syncRuntime.roomCode) return;
  clearRemoteQrTimer();
  syncRuntime.remoteQrRevealed = false;
  const newSecret = generateRemoteSecret();
  syncRuntime.remoteSecret = newSecret;
  syncRuntime.syncMeta = sanitizeSyncMeta({
    ...syncRuntime.syncMeta,
    ctrlVerifier: computeCtrlVerifier(syncRuntime.roomCode, newSecret),
    remotePresence: {},
  });
  persistHostRuntimeRecord();
  if (typeof syncRuntime.controller.pushNow === 'function') syncRuntime.controller.pushNow();
  renderRoomModal();
  showToast('已重置遥控码，旧遥控设备已失效');
}

function remoteCmdOk(message) {
  return { ok: true, code: null, message };
}

function remoteCmdFail(code, message) {
  return { ok: false, code, message };
}

function executeHostRemoteCommand(cmd, ctx = {}) {
  if (!isHostMode()) return remoteCmdFail('NOT_HOST', '仅大屏可执行遥控指令');
  const type = cmd && typeof cmd.type === 'string' ? cmd.type : '';
  const payload = cmd && cmd.payload && typeof cmd.payload === 'object' ? cmd.payload : {};
  syncRuntime.executingRemote = true;
  try {
    if (syncRuntime.remoteQrRevealed) autoHideRemoteQrOnConnect();
    switch (type) {
      case 'remote.hello':
        return remoteCmdOk('遥控连接已就绪');
      case 'timer.setRunning': {
        if (typeof payload.running !== 'boolean') {
          return remoteCmdFail('INVALID_PAYLOAD', '无效的运行状态');
        }
        if (!timer) return remoteCmdFail('INVALID_PAYLOAD', '计时器未就绪');
        if (payload.running && !timer.isRunning) startTimer();
        else if (!payload.running && timer.isRunning) pauseTimer();
        renderAll();
        return remoteCmdOk(payload.running ? '计时已开始' : '计时已暂停');
      }
      case 'timer.prev': {
        const idx = Number(store.getState().timer.index) || 0;
        if (idx <= 0) return remoteCmdFail('ALREADY_FIRST_LEVEL', '已在第 1 级');
        goToStage(idx - 1, { start: false, announce: false });
        const title = describeStructureEntry(BLIND_LEVELS[idx - 1]).title;
        return remoteCmdOk(`已切回 ${title}`);
      }
      case 'timer.next': {
        const idx = Number(store.getState().timer.index) || 0;
        if (idx >= BLIND_LEVELS.length - 1) return remoteCmdFail('ALREADY_LAST_LEVEL', '已到最后一级');
        goToStage(idx + 1, { start: false, announce: true });
        const title = describeStructureEntry(BLIND_LEVELS[idx + 1]).title;
        return remoteCmdOk(`已进入 ${title}`);
      }
      case 'timer.adjust': {
        const deltaMs = Number(payload.deltaMs);
        if (!Number.isFinite(deltaMs) || deltaMs === 0 || Math.abs(deltaMs) > 3600000) {
          return remoteCmdFail('INVALID_PAYLOAD', '无效的时间调整');
        }
        if (!timer) return remoteCmdFail('INVALID_PAYLOAD', '计时器未就绪');
        timer.addMs(deltaMs);
        persistTimerNow();
        renderAll();
        let msg = '计时已调整';
        if (deltaMs === 60000) msg = '时间 +1 分钟';
        else if (deltaMs === -60000) msg = '时间 −1 分钟';
        return remoteCmdOk(msg);
      }
      case 'player.add': {
        const rawCid = payload.clientId;
        const hasCid = rawCid != null && rawCid !== '';
        let clientId;
        if (hasCid) {
          if (!isValidClientId(rawCid)) return remoteCmdFail('INVALID_PAYLOAD', '无效的设备标识');
          clientId = rawCid;
          if (store.getState().players.some((p) => p.clientId === clientId)) {
            return remoteCmdFail('ALREADY_SEATED', '你已在座');
          }
        }
        const clean = sanitizeNickname(payload.name);
        if (hasCid && !clean) return remoteCmdFail('INVALID_NICKNAME', '请输入昵称');
        const res = store.addPlayer(clean, {
          clientId: hasCid ? clientId : undefined,
          source: hasCid ? 'host' : 'manual',
        });
        if (!res.ok) return remoteCmdFail('ADD_FAILED', res.error);
        renderAll();
        return remoteCmdOk(`已添加 ${res.player.name}（#${res.player.seat}）`);
      }
      case 'player.rename': {
        const clean = sanitizeNickname(payload.name);
        if (!clean) return remoteCmdFail('INVALID_NICKNAME', '昵称不能为空');
        const res = store.renamePlayer(String(payload.playerId ?? ''), clean);
        if (!res.ok) return remoteCmdFail('RENAME_FAILED', res.error);
        renderAll();
        if (res.unchanged) return remoteCmdOk('昵称未变化');
        return remoteCmdOk(`已改名为 ${res.name}`);
      }
      case 'player.remove': {
        const player = store.getState().players.find((p) => p.id === payload.playerId);
        if (!player) return remoteCmdFail('PLAYER_NOT_FOUND', '找不到该玩家');
        if (player.clientId && syncRuntime.controller && typeof syncRuntime.controller.kickFold === 'function') {
          if (ctx && ctx.syncMeta && typeof ctx.syncMeta === 'object') {
            const kickedCtx = sanitizeSyncMeta(syncRuntime.controller.kickFold(ctx.syncMeta, player.clientId));
            ctx.syncMeta.kickedClients = kickedCtx.kickedClients;
          }
          syncRuntime.syncMeta = sanitizeSyncMeta(
            syncRuntime.controller.kickFold(syncRuntime.syncMeta, player.clientId),
          );
          persistHostRuntimeRecord();
        }
        const res = store.removePlayer(player.id);
        if (!res.ok) return remoteCmdFail('PLAYER_NOT_FOUND', res.error);
        renderAll();
        return remoteCmdOk(`已移除 ${player.name}`);
      }
      case 'player.rebuy': {
        const res = store.rebuy(payload.playerId);
        if (!res.ok) return remoteCmdFail('REBUY_DENIED', res.error);
        audio.unlock();
        audio.breakBell();
        renderAll();
        return remoteCmdOk(`${res.player.name} 重买第 ${res.player.rebuys} 次`);
      }
      case 'player.eliminate': {
        const res = store.eliminate(payload.playerId);
        if (!res.ok) return remoteCmdFail('ELIMINATE_FAILED', res.error);
        if (res.finished) {
          audio.levelUpBell();
          audio.speak(`${res.champion.name} 夺冠`);
          showBanner('比赛结束', `${res.champion.name} 自动封冠！`, 'champion');
        }
        renderAll();
        let msg = `${res.player.name} 淘汰（第 ${res.place} 名）`;
        if (res.finished && res.champion) msg += `，${res.champion.name} 夺冠！`;
        return remoteCmdOk(msg);
      }
      case 'player.bindClient': {
        const rawCid = payload.clientId;
        let target = null;
        if (rawCid != null && rawCid !== '') {
          if (!isValidClientId(rawCid)) return remoteCmdFail('BIND_FAILED', '无效的设备标识');
          target = rawCid;
        }
        const res = store.bindPlayerClient(String(payload.playerId ?? ''), target);
        if (!res.ok) return remoteCmdFail('BIND_FAILED', res.error);
        renderAll();
        return remoteCmdOk(target ? `已将 ${res.player.name} 标为「我」` : `已解除 ${res.player.name} 的绑定`);
      }
      case 'seats.fill': {
        const current = store.getState();
        const need = Number(current.settings.defaultSeats) - current.players.length;
        if (need <= 0) return remoteCmdFail('SEATS_ENOUGH', '座位已满或已达到默认人数');
        for (let i = 0; i < need; i += 1) {
          const res = store.addPlayer('');
          if (!res.ok) return remoteCmdFail('ADD_FAILED', res.error);
        }
        renderAll();
        return remoteCmdOk(`已补足至 ${store.getState().players.length} 人`);
      }
      case 'seats.randomize': {
        const res = store.randomizeSeats();
        if (!res.ok) return remoteCmdFail('SHUFFLE_FAILED', res.error);
        renderAll();
        return remoteCmdOk('已随机排座并抽取首手庄位');
      }
      case 'seats.drawBtn': {
        const res = store.drawButton();
        if (!res.ok) return remoteCmdFail('DRAW_FAILED', res.error);
        renderAll();
        return remoteCmdOk('已重抽 BTN / SB / BB');
      }
      case 'room.setJoinOpen': {
        if (typeof payload.joinOpen !== 'boolean') {
          return remoteCmdFail('INVALID_PAYLOAD', '无效的报名开关');
        }
        if (!syncRuntime.controller) return remoteCmdFail('ROOM_NOT_OPEN', '房间尚未开启');
        syncRuntime.controller.setJoinOpen(payload.joinOpen);
        if (syncRuntime.hostMeta) syncRuntime.hostMeta.joinOpen = payload.joinOpen;
        updateRoomLiveFields();
        if (!el.roomModal.hidden) renderRoomModal();
        return remoteCmdOk(payload.joinOpen ? '已开放扫码自助入座' : '已锁定报名，仅可观赛');
      }
      case 'action.undo': {
        const res = store.undo();
        if (!res.ok) return remoteCmdFail('UNDO_EMPTY', '没有可撤销的操作');
        renderAll();
        return remoteCmdOk(`已撤销：${res.label}`);
      }
      case 'tournament.reset': {
        const state = store.getState();
        const baseMeta = ctx && ctx.syncMeta && typeof ctx.syncMeta === 'object' ? ctx.syncMeta : syncRuntime.syncMeta;
        const resetMeta = buildTournamentResetSyncMeta({
          syncMeta: baseMeta,
          players: state.players,
          nowMs: Date.now(),
        });
        const mergedReset = sanitizeSyncMeta({
          ...(baseMeta && typeof baseMeta === 'object' ? baseMeta : {}),
          processedJoins: resetMeta.processedJoins,
          kickedClients: resetMeta.kickedClients,
          ctrlVerifier: resetMeta.ctrlVerifier || (baseMeta && baseMeta.ctrlVerifier) || '',
        });
        if (ctx && ctx.syncMeta && typeof ctx.syncMeta === 'object') {
          ctx.syncMeta.processedJoins = mergedReset.processedJoins;
          ctx.syncMeta.kickedClients = mergedReset.kickedClients;
          ctx.syncMeta.ctrlVerifier = mergedReset.ctrlVerifier;
        }
        syncRuntime.syncMeta = mergedReset;
        persistHostRuntimeRecord();
        store.resetTournament();
        makeTimer();
        if (syncRuntime.controller && typeof syncRuntime.controller.resetForNewGame === 'function') {
          syncRuntime.controller.resetForNewGame({ skipPush: true });
        }
        renderAll();
        return remoteCmdOk('已重置本局，开始新局');
      }
      case 'settlement.publishA': {
        try {
          let st = store.getState();
          const hostIdRaw = payload.hostId != null && payload.hostId !== '' ? String(payload.hostId) : null;
          if (hostIdRaw && st.players.some((p) => p.id === hostIdRaw) && st.settings.hostId !== hostIdRaw) {
            const upd = store.updateSettings({ hostId: hostIdRaw });
            if (!upd.ok) return remoteCmdFail('SETTLE_A_FAILED', upd.error);
            st = store.getState();
          }
          const alive = st.players.filter((p) => !p.eliminated);
          const championId = payload.championId != null ? String(payload.championId) : null;
          const secondId = payload.secondId != null ? String(payload.secondId) : null;
          if (
            !st.finished
            && alive.length === 2
            && championId
            && secondId
            && championId !== secondId
            && alive.some((p) => p.id === championId)
            && alive.some((p) => p.id === secondId)
          ) {
            const elim = store.eliminate(secondId);
            if (!elim.ok) return remoteCmdFail('SETTLE_A_FAILED', elim.error);
            st = store.getState();
          }
          const result = settleModeA({
            players: st.players.map((p) => ({ id: p.id, name: p.name, rebuys: p.rebuys, place: p.place })),
            buyIn: st.settings.buyIn,
            prizeSplit: st.settings.prizeSplit,
            rebuyToFund: st.settings.rebuyToFund,
            hostId: st.settings.hostId,
          });
          el.modeAStatus.textContent = `结算完成：冠军 ${formatMoney(result.championCents)} 元 · 亚军 ${formatMoney(result.secondCents)} 元 · 聚餐基金 ${formatMoney(result.fundCents)} 元`;
          el.modeAStatus.className = 'status-line ok';
          el.resultA.innerHTML = buildResultHtml(result);
          bindCopy(el.resultA, result);
          publishSettlement(result);
          renderAll();
          return remoteCmdOk('已向全桌发布模式 A 结算账单');
        } catch (e) {
          return remoteCmdFail('SETTLE_A_FAILED', e && e.message ? e.message : '模式 A 结算失败');
        }
      }
      case 'settlement.publishB': {
        try {
          const st = store.getState();
          const method = payload.method === 'chip-chop' ? 'chip' : payload.method;
          if (method !== 'chip' && method !== 'icm') {
            return remoteCmdFail('SETTLE_B_FAILED', '未知分配方式，仅支持 chip 或 icm');
          }
          const hostIdRaw = payload.hostId != null && payload.hostId !== '' ? String(payload.hostId) : null;
          const targetHostId = hostIdRaw && st.players.some((p) => p.id === hostIdRaw)
            ? hostIdRaw
            : st.settings.hostId;
          const alive = st.players.filter((p) => !p.eliminated);
          const aliveById = new Map(alive.map((p) => [p.id, p]));
          const stacksRaw = Array.isArray(payload.stacks) ? payload.stacks : [];
          const chips = stacksRaw
            .filter((item) => item && typeof item === 'object' && aliveById.has(String(item.id)))
            .map((item) => {
              const player = aliveById.get(String(item.id));
              const stackNum = Number(item.stack);
              return {
                id: player.id,
                name: player.name,
                stack: Number.isFinite(stackNum) ? stackNum : 0,
              };
            });
          const result = settleModeB({
            players: st.players.map((p) => ({ id: p.id, name: p.name, rebuys: p.rebuys })),
            buyIn: st.settings.buyIn,
            prizeSplit: st.settings.prizeSplit,
            rebuyToFund: st.settings.rebuyToFund,
            hostId: targetHostId,
            chips,
            startingStack: st.settings.startingStack,
            method,
          });
          if (targetHostId && st.settings.hostId !== targetHostId) {
            const upd = store.updateSettings({ hostId: targetHostId });
            if (!upd.ok) return remoteCmdFail('SETTLE_B_FAILED', upd.error);
          }
          el.resultB.innerHTML = buildResultHtml(result);
          bindCopy(el.resultB, result);
          publishSettlement(result);
          renderAll();
          return remoteCmdOk('已向全桌发布模式 B 结算账单');
        } catch (e) {
          const message = e && e.message ? e.message : '模式 B 结算失败';
          el.resultB.innerHTML = `<p class="result-error">${escapeHtml(message)}</p>`;
          return remoteCmdFail((e && e.code) || 'SETTLE_B_FAILED', message);
        }
      }
      case 'settings.update': {
        const cleanPatch = {};
        for (const key of REMOTE_SETTINGS_WHITELIST) {
          if (!Object.prototype.hasOwnProperty.call(payload, key)) continue;
          if (key === 'prizeSplit') {
            const split = payload.prizeSplit;
            if (split && typeof split === 'object') {
              cleanPatch.prizeSplit = { first: split.first, second: split.second, fund: split.fund };
            }
          } else {
            cleanPatch[key] = payload[key];
          }
        }
        // 显式剥离 soundEnabled / voiceEnabled：遥控手机无权修改大屏提示音与语音播报
        if (!Object.keys(cleanPatch).length) return remoteCmdOk('比赛设置已同步更新');
        const res = store.updateSettings(cleanPatch);
        if (!res.ok) return remoteCmdFail('SETTINGS_INVALID', res.error);
        audio.setSoundEnabled(store.getState().settings.soundEnabled);
        audio.setVoiceEnabled(store.getState().settings.voiceEnabled);
        renderAll();
        return remoteCmdOk('比赛设置已同步更新');
      }
      default:
        return remoteCmdFail('UNKNOWN_COMMAND', '不支持的遥控指令');
    }
  } catch (error) {
    return remoteCmdFail(
      error && error.code ? String(error.code) : 'EXEC_FAILED',
      error && error.message ? String(error.message) : '指令执行失败',
    );
  } finally {
    syncRuntime.executingRemote = false;
  }
}

function handleGuestPayload(payload) {
  if (!isGuestMode() || !payload) return;
  syncRuntime.guestPayload = payload;
  if (payload.status === 'closed') {
    syncRuntime.guestClosed = true;
    if (payload.tournament && Array.isArray(payload.tournament.players) && payload.tournament.players.length) {
      store.applyRemoteSnapshot(payload);
    }
    renderAll();
    return;
  }
  if (syncRuntime.guestClosed) return;
  store.applyRemoteSnapshot(payload);
  applyGuestTimerFromRemote(payload);
  renderAll();
}

function handleGuestStatus(status) {
  if (!isGuestMode()) return;
  syncRuntime.status = status;
  if (status && status.state === 'closed' && !syncRuntime.guestClosed) {
    syncRuntime.guestClosed = true;
    showToast('局主已关闭房间');
    renderAll();
    return;
  }
  updateGuestSyncLabel();
}

function startGuestSync() {
  if (!isGuestMode() || OFFLINE_SINGLE || syncRuntime.controller) return;
  const controller = createSyncController({
    role: 'guest',
    roomCode: ROLE_INFO.roomCode,
    clientId: guestClientId,
    onRoomPayload: handleGuestPayload,
    onStatus: handleGuestStatus,
    onJoinSubmitted: () => {
      updateGuestSyncLabel();
      renderGuestJoinCard(store.getState());
    },
  });
  syncRuntime.controller = controller;
  renderGuestBar();
  controller.start();
}

/* ------------------------------------------------------------------ */
/* v3 遥控手机端：校验、指令发送、回执、断联告警与平滑降级               */
/* ------------------------------------------------------------------ */
function clearRemoteLocks() {
  syncRuntime.remotePendingActions = new Set();
  syncRuntime.remoteLockSeq = new Map();
}

function unlockRemoteLocksUpTo(seq) {
  if (!syncRuntime.remoteLockSeq || typeof syncRuntime.remoteLockSeq.entries !== 'function') {
    syncRuntime.remoteLockSeq = new Map();
  }
  const target = Number(seq) || 0;
  for (const [key, lockSeq] of [...syncRuntime.remoteLockSeq.entries()]) {
    if (Number(lockSeq) <= target) {
      syncRuntime.remoteLockSeq.delete(key);
      syncRuntime.remotePendingActions.delete(key);
    }
  }
}

function updateRemoteControlsEnabled() {
  if (!isRemoteMode()) return;
  const enabled = syncRuntime.remoteAuthState === 'verified' && !syncRuntime.guestClosed;
  const ids = [
    'btnToggle', 'btnPrev', 'btnNext', 'btnMinus', 'btnPlus',
    'btnRemoteUndo', 'btnRemoteJoinLock', 'btnSettleA', 'btnSettleB',
    'btnQuickSeats', 'btnShuffle', 'btnDraw', 'btnUndo', 'btnResetTournament',
    'btnAddPlayer', 'btnSaveSettings',
  ];
  for (const id of ids) {
    const node = document.getElementById(id);
    if (node) node.disabled = !enabled;
  }
  const exitBtn = document.getElementById('btnGuestExit');
  if (exitBtn) exitBtn.disabled = false;
  const sound = document.getElementById('guestSoundToggle');
  if (sound) sound.disabled = false;
  const retry = document.getElementById('btnRemoteRetry');
  if (retry) retry.disabled = false;
}

function applyRemoteLockUi() {
  if (!isRemoteMode()) return;
  updateRemoteControlsEnabled();
  for (const key of syncRuntime.remotePendingActions) {
    const ids = REMOTE_LOCK_BUTTON_IDS[key] || [];
    for (const id of ids) {
      const node = document.getElementById(id);
      if (node) {
        node.disabled = true;
        node.classList.add('is-sending');
      }
    }
  }
  for (const [key, ids] of Object.entries(REMOTE_LOCK_BUTTON_IDS)) {
    if (syncRuntime.remotePendingActions.has(key)) continue;
    for (const id of ids) {
      const node = document.getElementById(id);
      if (node) node.classList.remove('is-sending');
    }
  }
  const pending = syncRuntime.controller?.getPendingCommands?.() || [];
  const badge = el.remotePendingBadge;
  if (badge) {
    if (pending.length > 0 && syncRuntime.remoteHostUnresponsive) {
      badge.hidden = false;
      badge.textContent = '⚠ 大屏未响应';
    } else if (pending.length > 0 && syncRuntime.remoteAuthState === 'verified' && !syncRuntime.guestClosed) {
      badge.hidden = false;
      badge.textContent = `⏳ 等待大屏执行 (${pending.length})`;
    } else {
      badge.hidden = true;
    }
  }
}

function renderRemoteChrome() {
  if (!isRemoteMode()) return;
  el.guestBar.hidden = false;
  el.guestBar.classList.add('is-remote');
  if (el.remoteQuickBar) el.remoteQuickBar.hidden = false;
  renderGuestBar();
  if (el.remoteStaleAlert) el.remoteStaleAlert.hidden = !syncRuntime.remoteHostUnresponsive;
  const payload = syncRuntime.guestPayload;
  const joinOpen = !payload || payload.joinOpen !== false;
  if (el.btnRemoteJoinLock) el.btnRemoteJoinLock.textContent = joinOpen ? '🔓 报名开放中' : '🔒 报名已锁定';
  applyRemoteLockUi();
  updateGuestSyncLabel();
}

function handleRemoteUnresponsive(info) {
  if (!isRemoteMode()) return;
  const stale = Boolean(info && info.stale);
  syncRuntime.remoteHostUnresponsive = stale;
  if (el.remoteStaleAlert) el.remoteStaleAlert.hidden = !stale;
  if (stale) clearRemoteLocks();
  applyRemoteLockUi();
  updateGuestSyncLabel();
}

function refreshRemoteStaleFromController() {
  const controller = syncRuntime.controller;
  if (!controller || typeof controller.getStaleInfo !== 'function') return;
  if (!isRemoteMode()) return;
  handleRemoteUnresponsive(controller.getStaleInfo());
}

function remoteAckToast(item) {
  if (!item) return;
  if (item.type === 'remote.hello' && item.ok) return;
  if (item.code === 'AUTH_INVALID') {
    downgradeRemoteToGuest(item.message || '遥控授权已失效，请重新扫码');
    return;
  }
  if (item.ok) {
    if (item.message) showToast(item.message);
    if (item.type === 'settlement.publishA') syncRuntime.remoteErrorA = null;
    if (item.type === 'settlement.publishB' && el.resultB) el.resultB.innerHTML = '';
    return;
  }
  showToast(item.message || '指令执行失败', 'error');
  if (item.type === 'settlement.publishA') {
    syncRuntime.remoteErrorA = item.message || '模式 A 发布失败';
    if (el.modeAStatus) {
      el.modeAStatus.textContent = syncRuntime.remoteErrorA;
      el.modeAStatus.className = 'status-line bad';
    }
  }
  if (item.type === 'settlement.publishB' && el.resultB) {
    el.resultB.innerHTML = `<p class="result-error">${escapeHtml(item.message || '模式 B 发布失败')}</p>`;
  }
}

function processRemoteAckEntry(ack) {
  if (!ack || typeof ack !== 'object' || !isRemoteMode()) return;
  const lastSeq = Math.max(0, Math.floor(Number(ack.lastSeq) || 0));
  if (lastSeq <= 0 || lastSeq <= syncRuntime.lastNotifiedAckSeq) return;
  const results = (Array.isArray(ack.results) ? ack.results.slice() : [])
    .filter((item) => item && typeof item === 'object')
    .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
  const seen = new Set();
  for (const item of results) {
    const seq = Math.max(0, Math.floor(Number(item.seq) || 0));
    if (seq <= syncRuntime.lastNotifiedAckSeq || seen.has(seq)) continue;
    seen.add(seq);
    remoteAckToast({
      seq,
      ok: Boolean(item.ok),
      code: item.code ?? null,
      type: item.type ?? null,
      message: item.message ?? '',
    });
    if (!isRemoteMode()) return;
  }
  if (!results.some((item) => Math.floor(Number(item.seq) || 0) === lastSeq)) {
    remoteAckToast({
      seq: lastSeq,
      ok: Boolean(ack.ok),
      code: ack.code ?? null,
      type: ack.type ?? null,
      message: ack.message ?? '',
    });
    if (!isRemoteMode()) return;
  }
  syncRuntime.lastNotifiedAckSeq = Math.max(syncRuntime.lastNotifiedAckSeq, lastSeq);
  unlockRemoteLocksUpTo(lastSeq);
  applyRemoteLockUi();
  updateGuestSyncLabel();
}

function sendRemoteAction(type, payload = {}, options = {}) {
  if (!isRemoteMode()) return null;
  if (syncRuntime.remoteAuthState !== 'verified') {
    showToast('正在校验遥控权限…', 'error');
    return null;
  }
  if (syncRuntime.guestClosed) {
    showToast('房间已关闭，无法发送遥控指令', 'error');
    return null;
  }
  const controller = syncRuntime.controller;
  if (!controller || typeof controller.sendCommand !== 'function') {
    showToast('尚未连接大屏', 'error');
    return null;
  }
  const promise = controller.sendCommand(type, payload);
  const pendingList = controller.getPendingCommands ? controller.getPendingCommands() : [];
  const seq = pendingList.length
    ? Number(pendingList[pendingList.length - 1].seq) || 0
    : Number(controller.getLocalCmdSeq?.() || 0);
  const lockKey = options && options.lockKey ? String(options.lockKey) : '';
  if (lockKey) {
    syncRuntime.remotePendingActions.add(lockKey);
    if (!syncRuntime.remoteLockSeq || typeof syncRuntime.remoteLockSeq.set !== 'function') {
      syncRuntime.remoteLockSeq = new Map();
    }
    syncRuntime.remoteLockSeq.set(lockKey, seq);
  } else if (
    typeof document !== 'undefined'
    && document.activeElement
    && document.activeElement.tagName === 'BUTTON'
  ) {
    const btn = document.activeElement;
    btn.classList.add('is-sending');
    setTimeout(() => {
      try { btn.classList.remove('is-sending'); } catch { /* ignore */ }
    }, 220);
  }
  applyRemoteLockUi();
  updateGuestSyncLabel();
  if (promise && typeof promise.then === 'function') promise.catch(() => {});
  return { seq, promise };
}

function handleRemotePayload(payload) {
  if (!isRemoteMode() || !payload) return;
  if (!verifyCtrlSecret(ROLE_INFO.roomCode, syncRuntime.remoteSecret, payload.syncMeta?.ctrlVerifier)) {
    downgradeRemoteToGuest('大屏已重置遥控码，本机已切回观众视角');
    return;
  }
  syncRuntime.guestPayload = payload;
  const processedSeq = Number(payload.syncMeta?.processedCmds?.[deviceClientId]?.lastSeq) || 0;
  const controller = syncRuntime.controller;
  if (payload.status === 'closed') {
    syncRuntime.guestClosed = true;
    if (payload.tournament && Array.isArray(payload.tournament.players) && payload.tournament.players.length) {
      store.applyRemoteSnapshot(payload);
    }
    if (controller && typeof controller.syncRemoteAckWatermark === 'function') {
      controller.syncRemoteAckWatermark(processedSeq);
    }
    if (isRemoteMode()) processRemoteAckEntry(payload.syncMeta?.cmdAcks?.[deviceClientId] || null);
    if (!isRemoteMode()) return;
    renderAll();
    refreshRemoteStaleFromController();
    return;
  }
  if (syncRuntime.guestClosed) return;
  if (controller && typeof controller.syncRemoteAckWatermark === 'function') {
    controller.syncRemoteAckWatermark(processedSeq);
  }
  if (syncRuntime.remoteAuthState !== 'verified') {
    syncRuntime.remoteAuthState = 'verified';
    syncRuntime.lastNotifiedAckSeq = Math.max(syncRuntime.lastNotifiedAckSeq, processedSeq);
    renderGuestBar();
    if (!syncRuntime.remoteHelloSent && controller && typeof controller.sendCommand === 'function') {
      syncRuntime.remoteHelloSent = true;
      controller.sendCommand('remote.hello', { label: '局主手机' });
    }
  }
  if (isRemoteMode()) processRemoteAckEntry(payload.syncMeta?.cmdAcks?.[deviceClientId] || null);
  if (!isRemoteMode()) return;
  store.applyRemoteSnapshot(payload);
  if (syncRuntime.guestClosed) {
    renderAll();
    return;
  }
  applyGuestTimerFromRemote(payload);
  renderAll();
  refreshRemoteStaleFromController();
}

function handleRemoteStatus(status) {
  if (!isRemoteMode()) return;
  syncRuntime.status = status;
  if (status && status.state === 'closed') {
    if (!syncRuntime.guestClosed) {
      syncRuntime.guestClosed = true;
      showToast('局主已关闭房间', 'error');
      renderAll();
    }
    return;
  }
  renderGuestBar();
  applyRemoteLockUi();
  updateGuestSyncLabel();
}

function downgradeRemoteToGuest(reason) {
  if (isHostMode()) return;
  const code = ROLE_INFO.roomCode || syncRuntime.roomCode;
  if (code) clearRemoteAuth(code);
  const controller = syncRuntime.controller;
  syncRuntime.controller = null;
  syncRuntime.remoteSecret = '';
  currentRole = 'guest';
  if (typeof document !== 'undefined') document.body.dataset.role = 'guest';
  if (controller) {
    try { controller.destroy(); } catch { /* ignore */ }
  }
  clearRemoteLocks();
  syncRuntime.remoteHostUnresponsive = false;
  if (el.remoteStaleAlert) el.remoteStaleAlert.hidden = true;
  if (el.remoteQuickBar) el.remoteQuickBar.hidden = true;
  syncRuntime.remoteAuthState = 'idle';
  syncRuntime.remoteHelloSent = false;
  syncRuntime.remoteQrRevealed = false;
  syncRuntime.remoteStackDraft = {};
  syncRuntime.remoteStackAliveKey = '';
  syncRuntime.remoteHostIdDraft = null;
  syncRuntime.guestPayload = null;
  syncRuntime.guestClock = null;
  syncRuntime.guestClosed = false;
  syncRuntime.status = null;
  if (el.settingsModal) el.settingsModal.hidden = true;
  if (el.confirmModal) el.confirmModal.hidden = true;
  if (el.guestJoinCard) el.guestJoinCard.dataset.htmlSig = '';
  startGuestSync();
  renderAll();
  showToast(reason || '已切换为观众视角', 'error');
}

function startRemoteSync() {
  if (!isRemoteMode() || OFFLINE_SINGLE || syncRuntime.controller) return;
  const controller = createSyncController({
    role: 'remote',
    roomCode: ROLE_INFO.roomCode,
    clientId: deviceClientId,
    deviceLabel: '局主手机',
    getRemoteSecret: () => syncRuntime.remoteSecret || '',
    onRoomPayload: handleRemotePayload,
    onStatus: handleRemoteStatus,
    onHostUnresponsive: handleRemoteUnresponsive,
  });
  syncRuntime.controller = controller;
  renderGuestBar();
  renderRemoteChrome();
  controller.start();
}

async function submitGuestJoin({ nickname, kind = 'join' } = {}) {
  if (!isGuestMode() || !syncRuntime.controller) return;
  const clean = sanitizeNickname(nickname);
  if (!clean) {
    showToast('请输入 1-12 字昵称');
    return;
  }
  guestNickname = clean;
  writeGuestValue(GUEST_NICK_KEY, clean);
  const seq = guestNextJoinSeq({ kind });
  syncRuntime.guestJoinSeq = seq;
  syncRuntime.guestPending = { seq, kind, nickname: clean };
  renderGuestJoinCard(store.getState());
  renderGuestQuickJoin();
  const result = await syncRuntime.controller.submitJoin({ nickname: clean, joinSeq: seq });
  if (!result || !result.ok) {
    showToast(`提交失败：${result?.error || '网络异常'}，将自动重试`, 'error');
    return;
  }
  showToast(
    kind === 'rename'
      ? '已提交改名，稍后同步'
      : kind === 'rejoin' || kind === 'reset'
        ? '已重新申请入座，等待局主确认'
        : '已提交入座申请，等待局主确认',
  );
}

function renderFriends() {
  const state = store.getState();
  el.friendChips.innerHTML = state.friends.length
    ? state.friends.map((f) => `<button class="friend-chip" type="button" data-friend="${escapeHtml(f)}">${escapeHtml(f)}</button>`).join('')
    : '';
}

function renderPositions() {
  const positions = store.positionList();
  el.positionSummary.innerHTML = positions
    .map((p) => `<span class="pos ${p.key}">${p.label} ${escapeHtml(p.name)}</span>`)
    .join('');
}

function renderActivity() {
  const state = store.getState();
  if (!state.log.length) {
    el.activityLog.innerHTML = '<li>暂无操作记录</li>';
    return;
  }
  el.activityLog.innerHTML = state.log.slice(0, 20)
    .map((e) => `<li><strong>${timeHM(e.at)}</strong> ${escapeHtml(e.message)}</li>`)
    .join('');
}

function renderQuickLog() {
  const state = store.getState();
  el.quickLog.textContent = state.log[0]?.message || '准备开赛：录入玩家、随机排座并抽取首手 BTN / SB / BB。';
}

function renderHostSelect() {
  const state = store.getState();
  let current = state.settings.hostId;
  if (isRemoteMode()) {
    if (syncRuntime.remoteHostIdDraft && state.players.some((p) => p.id === syncRuntime.remoteHostIdDraft)) {
      current = syncRuntime.remoteHostIdDraft;
    } else {
      current = state.settings.hostId;
      if (current) syncRuntime.remoteHostIdDraft = current;
    }
  }
  el.hostSelect.innerHTML = '<option value="">— 请选择局主 —</option>' + state.players
    .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === current ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)
    .join('');
}

function renderRules() {
  const startTotal = chipValueTotal(STARTING_CHIPS);
  const startCount = chipCountTotal(STARTING_CHIPS);
  el.chipLegend.innerHTML = STARTING_CHIPS.map((c) => `
    <div class="chip-item">
      <span class="chip-disc" style="background:${c.color};color:${c.ink}">${c.value.toLocaleString()}</span>
      <span class="chip-meta"><strong>${c.value.toLocaleString()} × ${c.count}</strong><span>${escapeHtml(c.label)}</span></span>
    </div>`).join('') +
    `<p class="muted">起始发码共 ${startCount} 片，合计 ${startTotal.toLocaleString()} 筹码。</p>`;
  el.rebuyChipHint.textContent = '重买发码：5,000 × 3 + 1,000 × 5 = 20,000';
  el.tableRules.innerHTML = TABLE_RULES.map((r) => `<li>${escapeHtml(r)}</li>`).join('');
  el.handGrid.innerHTML = HAND_RANKINGS.map((hand, i) => `
    <div class="hand-card">
      ${handCardSvg(hand)}
      <div class="hand-meta"><span class="hand-rank">${i + 1}. ${escapeHtml(hand.name)}</span><span class="hand-order">${10 - i}/10</span></div>
      <p class="hand-desc">${escapeHtml(hand.desc)}</p>
    </div>`).join('');
}

function handCardSvg(hand) {
  const suitColors = { '♠': '#1c1c1c', '♣': '#1c1c1c', '♥': '#c0392b', '♦': '#c0392b' };
  let cards = '';
  hand.ranks.forEach((rank, i) => {
    const suit = hand.suits[i];
    const color = suitColors[suit] || '#1c1c1c';
    const x = i * 58 + 6;
    const rankSize = rank === '10' ? 15 : 20;
    cards += `
      <g>
        <rect x="${x}" y="10" width="50" height="80" rx="6" fill="#f7f4ea" stroke="#cfc8b6" stroke-width="1"/>
        <text x="${x + 7}" y="${10 + rankSize}" font-size="${rankSize}" font-weight="700" fill="${color}" font-family="Georgia, serif">${rank}</text>
        <text x="${x + 7}" y="${10 + rankSize + 20}" font-size="18" fill="${color}" font-family="Georgia, serif">${suit}</text>
      </g>`;
  });
  return `<svg viewBox="0 0 300 100" role="img" aria-label="${escapeHtml(hand.name)}">${cards}</svg>`;
}

function renderBlindTable() {
  const state = store.getState();
  const tbody = el.blindTable.querySelector('tbody');
  tbody.innerHTML = BLIND_LEVELS.map((entry, i) => {
    const current = i === state.timer.index;
    if (entry.isBreak) {
      const note = breakDetail(entry);
      return `<tr class="break-row${current ? ' current' : ''}"><td>—</td><td>${entry.minutes} 分钟</td><td colspan="2">${escapeHtml(entry.breakName)}</td><td>${note}</td></tr>`;
    }
    const note = entry.level === 4 ? '剩 5 分钟重买截止预警' : '';
    return `<tr class="${current ? 'current' : ''}"><td>L${entry.level}</td><td>${entry.minutes} 分钟</td><td>${entry.sb.toLocaleString()}</td><td>${entry.bb.toLocaleString()}</td><td>${note}</td></tr>`;
  }).join('');
}

function renderAll() {
  renderTopBar();
  renderStage();
  renderBoards();
  renderSeats();
  updateToggleButton();
  renderRoomButton();
  if (isGuestMode()) {
    renderGuestBar();
    renderGuestQuickJoin();
    renderGuestSettleView();
  } else if (isRemoteMode()) {
    renderRemoteChrome();
    renderGuestSettleView();
    if (isSettlePanelOpen()) renderSettlePanel({ preserveStackInputs: true });
  } else {
    updateRoomLiveFields();
  }
}

function hasEditableFocus(container) {
  const active = document.activeElement;
  if (!active || !container) return false;
  return container.contains(active) && isTyping(active);
}

function isSettlePanelOpen() {
  const panel = document.querySelector('#panelsShell .panel[data-panel="settle"]');
  if (!panel || !panel.classList.contains('is-active')) return false;
  return el.panelsShell.classList.contains('open') || document.body.dataset.tab === 'settle';
}

function syncUiFromStore() {
  const preserveStackInput = hasEditableFocus(el.stackInputs);
  const preserveSettingsInput = hasEditableFocus(el.settingsModal);
  renderTopBar();
  renderStage();
  renderBoards();
  if (!preserveSettingsInput) renderSeats();
  updateToggleButton();
  renderRoomButton();
  if (isGuestMode()) {
    renderGuestBar();
    renderGuestQuickJoin();
    renderGuestSettleView();
  } else if (isRemoteMode()) {
    renderRemoteChrome();
    renderGuestSettleView();
  } else {
    updateRoomLiveFields();
  }
  if (isSettlePanelOpen()) {
    renderSettlePanel({
      preserveStackInputs: preserveStackInput || preserveSettingsInput || syncRuntime.suppressStackReset,
    });
  }
}

/* ------------------------------------------------------------------ */
/* 结算                                                                  */
/* ------------------------------------------------------------------ */
function setSettleMode(mode) {
  if (isGuestMode()) return;
  el.modeATab.classList.toggle('is-active', mode === 'A');
  el.modeBTab.classList.toggle('is-active', mode === 'B');
  el.modeABody.hidden = mode !== 'A';
  el.modeBBody.hidden = mode !== 'B';
  if (mode === 'B') {
    if (isRemoteMode()) renderRemoteStackInputs({ force: false });
    else renderStackInputs();
  }
}

function renderSettlePanel({ preserveStackInputs = false } = {}) {
  if (isGuestMode()) {
    renderGuestSettleView();
    return;
  }
  if (isRemoteMode()) {
    renderHostSelect();
    renderRemoteModeAPick();
    renderRemoteModeAStatus();
    if (!el.modeBBody.hidden) renderRemoteStackInputs({ force: false });
    return;
  }
  renderHostSelect();
  if (!el.modeBBody.hidden && !preserveStackInputs) renderStackInputs();
}

function remoteSortedAlivePlayers() {
  const state = store.getState();
  return state.players
    .filter((p) => !p.eliminated)
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function renderRemoteModeAPick() {
  if (!el.remoteModeAPick) return;
  const state = store.getState();
  const alive = state.players.filter((p) => !p.eliminated);
  if (!state.finished && alive.length === 2) {
    const selected = alive.some((p) => p.id === syncRuntime.remoteChampionDraft)
      ? syncRuntime.remoteChampionDraft
      : alive[0].id;
    syncRuntime.remoteChampionDraft = selected;
    el.remoteModeAPick.hidden = false;
    el.remoteModeAPick.innerHTML = `<span>单挑快捷指定冠军：</span><select id="remoteChampionPick">${alive.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === selected ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}</select><span class="muted">另一位自动为亚军</span>`;
  } else {
    el.remoteModeAPick.hidden = true;
    el.remoteModeAPick.innerHTML = '';
  }
}

function renderRemoteModeAStatus() {
  const state = store.getState();
  const alive = state.players.filter((p) => !p.eliminated);
  if (syncRuntime.remoteErrorA) {
    el.modeAStatus.textContent = syncRuntime.remoteErrorA;
    el.modeAStatus.className = 'status-line bad';
    return;
  }
  if (state.finished) {
    if (!el.modeAStatus.textContent.includes('结算完成')) {
      el.modeAStatus.textContent = '比赛已封冠，可直接向全桌发布模式 A 结算账单';
    }
    el.modeAStatus.className = 'status-line ok';
    return;
  }
  if (alive.length === 2) {
    el.modeAStatus.textContent = '单挑阶段：选择冠军后发布，系统自动完成封冠并生成账单';
    el.modeAStatus.className = 'status-line';
    return;
  }
  if (state.publishedSettlement && state.publishedSettlement.mode === 'A') {
    if (!el.modeAStatus.textContent.includes('结算完成') && !el.modeAStatus.textContent.includes('已向全桌发布')) {
      el.modeAStatus.textContent = '已向全桌发布模式 A 结算账单，可调整后重新发布';
    }
    el.modeAStatus.className = 'status-line ok';
    return;
  }
  el.modeAStatus.textContent = `当前存活 ${alive.length} 人：请先淘汰至剩 1-2 人，或切换模式 B 提前收摊。`;
  el.modeAStatus.className = 'status-line';
}

function renderRemoteStackInputs({ force = false } = {}) {
  const state = store.getState();
  const alive = remoteSortedAlivePlayers();
  if (alive.length < 2) {
    el.stackInputs.innerHTML = '<p class="muted">场上至少需要 2 名存活玩家才能提前收摊。</p>';
    el.stackCheck.textContent = '';
    el.stackCheck.className = 'stack-check';
    syncRuntime.remoteStackDraft = {};
    syncRuntime.remoteStackAliveKey = '';
    return;
  }
  const key = alive.map((p) => p.id).join('|');
  if (key !== syncRuntime.remoteStackAliveKey) {
    syncRuntime.remoteStackAliveKey = key;
    const draft = {};
    for (const p of alive) draft[p.id] = String(state.settings.startingStack);
    syncRuntime.remoteStackDraft = draft;
    force = true;
  }
  if (!syncRuntime.remoteStackDraft || typeof syncRuntime.remoteStackDraft !== 'object') {
    syncRuntime.remoteStackDraft = {};
  }
  for (const p of alive) {
    if (syncRuntime.remoteStackDraft[p.id] == null) {
      syncRuntime.remoteStackDraft[p.id] = String(state.settings.startingStack);
    }
  }
  const domInputs = [...el.stackInputs.querySelectorAll('input[data-stack-id]')];
  const domIds = domInputs.map((inp) => inp.dataset.stackId).join('|');
  const aliveIds = alive.map((p) => p.id).join('|');
  if (!force && domIds === aliveIds) {
    updateStackCheck();
    return;
  }
  const focused = document.activeElement;
  const focusedId = focused && el.stackInputs.contains(focused) && focused.dataset
    ? focused.dataset.stackId
    : '';
  el.stackInputs.innerHTML = alive.map((p) => `
    <label class="stack-row">
      <span>${escapeHtml(p.name)}</span>
      <input type="number" min="0" step="100" inputmode="numeric" data-stack-id="${escapeHtml(p.id)}" value="${escapeHtml(syncRuntime.remoteStackDraft[p.id])}" />
    </label>`).join('');
  updateStackCheck();
  if (focusedId) {
    const next = [...el.stackInputs.querySelectorAll('input[data-stack-id]')]
      .find((inp) => inp.dataset.stackId === focusedId);
    if (next) {
      try { next.focus(); } catch { /* ignore */ }
    }
  }
}

function collectRemoteStacks() {
  const alive = remoteSortedAlivePlayers();
  const domInputs = [...el.stackInputs.querySelectorAll('input[data-stack-id]')];
  return alive.map((p) => {
    const input = domInputs.find((inp) => inp && inp.dataset && inp.dataset.stackId === p.id) || null;
    const raw = syncRuntime.remoteStackDraft[p.id] != null
      ? syncRuntime.remoteStackDraft[p.id]
      : input ? input.value : '';
    return { id: p.id, name: p.name, stack: Number(raw) || 0 };
  });
}

function renderStackInputs() {
  const state = store.getState();
  const alive = state.players.filter((p) => !p.eliminated);
  if (alive.length < 2) {
    el.stackInputs.innerHTML = '<p class="muted">场上至少需要 2 名存活玩家才能提前收摊。</p>';
    el.stackCheck.textContent = '';
    el.stackCheck.className = 'stack-check';
    return;
  }
  el.stackInputs.innerHTML = alive.map((p) => `
    <label class="stack-row">
      <span>${escapeHtml(p.name)}</span>
      <input type="number" min="0" step="100" inputmode="numeric" data-stack-id="${escapeHtml(p.id)}" value="${state.settings.startingStack}" />
    </label>`).join('');
  updateStackCheck();
}

function expectedFieldChips(state) {
  const totalRebuys = state.players.reduce((sum, p) => sum + (p.rebuys || 0), 0);
  return (state.players.length + totalRebuys) * state.settings.startingStack;
}

function updateStackCheck() {
  const state = store.getState();
  const alive = state.players.filter((p) => !p.eliminated);
  if (alive.length < 2) return;
  const expected = expectedFieldChips(state);
  let sum = 0;
  el.stackInputs.querySelectorAll('input[data-stack-id]').forEach((inp) => { sum += Number(inp.value) || 0; });
  const diff = sum - expected;
  if (diff === 0) {
    el.stackCheck.textContent = `筹码守恒校验通过：填写合计 ${sum.toLocaleString()} / 场上总筹码 ${expected.toLocaleString()}`;
    el.stackCheck.className = 'stack-check ok';
  } else {
    el.stackCheck.textContent = `筹码不守恒：填写合计 ${sum.toLocaleString()}，场上总筹码应为 ${expected.toLocaleString()}，差额 ${diff > 0 ? '+' : ''}${diff.toLocaleString()}`;
    el.stackCheck.className = 'stack-check bad';
  }
}

function collectStacks() {
  const state = store.getState();
  const alive = state.players.filter((p) => !p.eliminated);
  const chips = [];
  el.stackInputs.querySelectorAll('input[data-stack-id]').forEach((inp) => {
    const id = inp.dataset.stackId;
    const player = alive.find((p) => p.id === id);
    if (player) chips.push({ id, name: player.name, stack: Number(inp.value) || 0 });
  });
  return chips;
}

function buildResultHtml(result) {
  const rows = result.players.map((p, i) => {
    const netClass = p.netCents > 0 ? 'pos' : p.netCents < 0 ? 'neg' : 'zero';
    const detail = result.mode === 'A' ? `第 ${p.place} 名` : p.onField ? `筹码 ${p.stack}` : '已淘汰';
    return `<tr><td>${i + 1}</td><td class="name">${escapeHtml(p.name)}</td><td>${1 + (p.rebuys || 0)} 手</td><td>${formatMoney(p.paidCents)}</td><td>${detail}</td><td>${formatMoney(p.prizeCents)}</td><td class="${netClass}">${formatSignedMoney(p.netCents)}</td></tr>`;
  }).join('');

  const collect = result.transfers.collect.map((c) => `${escapeHtml(c.name)} → 局主 ${formatMoney(c.amountCents)} 元`);
  const pay = result.transfers.pay.map((c) => `局主 → ${escapeHtml(c.name)} ${formatMoney(c.amountCents)} 元`);
  const transferLines = [...collect, ...pay];
  const transferHtml = transferLines.length ? transferLines.join('<br>') : '无需额外收付，奖金与买入已在局主处结清。';
  const report = buildReportText(result, { tournamentName: store.getState().settings.tournamentName });
  const heading = result.mode === 'A'
    ? '模式 A · 打完冠亚军'
    : `模式 B · ${result.method === 'icm' ? 'ICM 公平估值' : '筹码占比 Chip Chop'}`;

  return `
    <div class="result-card">
      <div class="result-head"><h3>${heading}</h3><span>总池 ${formatMoney(result.totalPoolCents)} 元</span></div>
      <div class="summary-pills">
        <span class="pill first"><strong>冠军</strong> ${formatMoney(result.championCents)} 元</span>
        <span class="pill"><strong>亚军</strong> ${formatMoney(result.secondCents)} 元</span>
        <span class="pill fund"><strong>聚餐基金</strong> ${formatMoney(result.fundCents)} 元</span>
      </div>
      <div class="result-table-wrap"><table class="result-table">
        <thead><tr><th>#</th><th>玩家</th><th>买入</th><th>实付</th><th>${result.mode === 'A' ? '名次' : '筹码/状态'}</th><th>奖金</th><th>净盈亏</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <div class="transfer-box"><strong>收付指引（统一经局主 ${escapeHtml(result.transfers.host.name)}）：</strong><br>${transferHtml}<br><span class="fund-line">局主留存聚餐基金：${formatMoney(result.transfers.host.retainedFundCents)} 元</span></div>
      <pre class="report-preview">${escapeHtml(report)}</pre>
      <div class="result-actions"><button class="btn primary" type="button" data-copy-report>📋 一键复制微信账单</button></div>
    </div>`;
}

function bindCopy(container, result) {
  const btn = container.querySelector('[data-copy-report]');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const report = buildReportText(result, { tournamentName: store.getState().settings.tournamentName });
    copyText(report);
  });
}

function currentRemoteHostId() {
  const state = store.getState();
  const draft = syncRuntime.remoteHostIdDraft;
  if (draft && state.players.some((p) => p.id === draft)) return draft;
  return state.settings.hostId || null;
}

function runSettleA() {
  if (isGuestMode()) return;
  if (isRemoteMode()) {
    const state = store.getState();
    const alive = state.players.filter((p) => !p.eliminated);
    const hostId = currentRemoteHostId();
    if (state.finished) {
      syncRuntime.remoteErrorA = null;
      sendRemoteAction('settlement.publishA', { hostId }, { lockKey: 'settleA' });
      return;
    }
    if (alive.length === 2) {
      const championId = alive.some((p) => p.id === syncRuntime.remoteChampionDraft)
        ? syncRuntime.remoteChampionDraft
        : alive[0].id;
      const secondId = alive.find((p) => p.id !== championId)?.id || null;
      if (!championId || !secondId) {
        showToast('请选择单挑冠军', 'error');
        return;
      }
      syncRuntime.remoteErrorA = null;
      sendRemoteAction('settlement.publishA', { hostId, championId, secondId }, { lockKey: 'settleA' });
      return;
    }
    showToast('请先淘汰至剩 1-2 人，或切换模式 B 提前收摊', 'error');
    return;
  }
  const state = store.getState();
  try {
    const players = state.players.map((p) => ({ id: p.id, name: p.name, rebuys: p.rebuys, place: p.place }));
    const result = settleModeA({
      players,
      buyIn: state.settings.buyIn,
      prizeSplit: state.settings.prizeSplit,
      rebuyToFund: state.settings.rebuyToFund,
      hostId: state.settings.hostId,
    });
    el.modeAStatus.textContent = `结算完成：冠军 ${formatMoney(result.championCents)} 元 · 亚军 ${formatMoney(result.secondCents)} 元 · 聚餐基金 ${formatMoney(result.fundCents)} 元`;
    el.modeAStatus.className = 'status-line ok';
    el.resultA.innerHTML = buildResultHtml(result);
    bindCopy(el.resultA, result);
    publishSettlement(result);
  } catch (e) {
    el.modeAStatus.textContent = e.message;
    el.modeAStatus.className = 'status-line bad';
    el.resultA.innerHTML = '';
  }
}

function runSettleB() {
  if (isGuestMode()) return;
  if (isRemoteMode()) {
    const method = document.querySelector('input[name="settleMethod"]:checked')?.value || 'chip';
    const alive = store.getState().players.filter((p) => !p.eliminated);
    if (alive.length < 2) {
      showToast('场上至少需要 2 名存活玩家才能提前收摊', 'error');
      return;
    }
    const stacks = collectRemoteStacks();
    sendRemoteAction('settlement.publishB', {
      hostId: currentRemoteHostId(),
      method,
      stacks,
    }, { lockKey: 'settleB' });
    return;
  }
  const state = store.getState();
  const method = document.querySelector('input[name="settleMethod"]:checked')?.value || 'chip';
  const chips = collectStacks();
  try {
    const players = state.players.map((p) => ({ id: p.id, name: p.name, rebuys: p.rebuys }));
    const result = settleModeB({
      players,
      buyIn: state.settings.buyIn,
      prizeSplit: state.settings.prizeSplit,
      rebuyToFund: state.settings.rebuyToFund,
      hostId: state.settings.hostId,
      chips,
      startingStack: state.settings.startingStack,
      method,
    });
    el.resultB.innerHTML = buildResultHtml(result);
    bindCopy(el.resultB, result);
    publishSettlement(result);
  } catch (e) {
    el.resultB.innerHTML = `<p class="result-error">${escapeHtml(e.message)}</p>`;
  }
}

function publishSettlement(result) {
  if (isGuestMode() || !result) return;
  syncRuntime.suppressStackReset = true;
  try {
    store.setPublishedSettlement({ ...result, publishedAt: Date.now() });
  } finally {
    syncRuntime.suppressStackReset = false;
  }
}

/* ------------------------------------------------------------------ */
/* 设置                                                                  */
/* ------------------------------------------------------------------ */
function updateSplitSum() {
  const total = Number(el.setSplitFirst.value || 0) + Number(el.setSplitSecond.value || 0) + Number(el.setSplitFund.value || 0);
  const rounded = Math.round(total * 100) / 100;
  el.splitSum.textContent = `合计 ${rounded}%`;
  el.splitSum.className = Math.abs(rounded - 100) < 1e-9 ? 'split-sum' : 'split-sum bad';
}

function openSettings() {
  if (isGuestMode()) return;
  const s = store.getState().settings;
  el.setName.value = s.tournamentName;
  el.setBuyIn.value = s.buyIn;
  el.setStack.value = s.startingStack;
  el.setMaxRebuys.value = s.maxRebuys;
  el.setDefaultSeats.value = s.defaultSeats;
  el.setSplitFirst.value = s.prizeSplit.first;
  el.setSplitSecond.value = s.prizeSplit.second;
  el.setSplitFund.value = s.prizeSplit.fund;
  el.setRebuyToFund.checked = s.rebuyToFund;
  el.setSound.checked = s.soundEnabled;
  el.setVoice.checked = s.voiceEnabled;
  el.setAutoAdvance.checked = s.autoAdvance;
  el.settingsError.textContent = '';
  updateSplitSum();
  el.settingsModal.hidden = false;
}

function saveSettings(e) {
  e.preventDefault();
  if (isGuestMode()) return;
  if (isRemoteMode()) {
    const patch = {
      tournamentName: el.setName.value.trim(),
      buyIn: Number(el.setBuyIn.value),
      startingStack: Number(el.setStack.value),
      maxRebuys: Number(el.setMaxRebuys.value),
      defaultSeats: Number(el.setDefaultSeats.value),
      prizeSplit: {
        first: Number(el.setSplitFirst.value),
        second: Number(el.setSplitSecond.value),
        fund: Number(el.setSplitFund.value),
      },
      rebuyToFund: el.setRebuyToFund.checked,
      autoAdvance: el.setAutoAdvance.checked,
    };
    sendRemoteAction('settings.update', patch, { lockKey: 'settings' });
    el.settingsModal.hidden = true;
    return;
  }
  const patch = {
    tournamentName: el.setName.value.trim(),
    buyIn: Number(el.setBuyIn.value),
    startingStack: Number(el.setStack.value),
    maxRebuys: Number(el.setMaxRebuys.value),
    defaultSeats: Number(el.setDefaultSeats.value),
    prizeSplit: {
      first: Number(el.setSplitFirst.value),
      second: Number(el.setSplitSecond.value),
      fund: Number(el.setSplitFund.value),
    },
    rebuyToFund: el.setRebuyToFund.checked,
    soundEnabled: el.setSound.checked,
    voiceEnabled: el.setVoice.checked,
    autoAdvance: el.setAutoAdvance.checked,
  };
  const res = store.updateSettings(patch);
  if (!res.ok) {
    el.settingsError.textContent = res.error;
    return;
  }
  audio.setSoundEnabled(res.settings.soundEnabled);
  audio.setVoiceEnabled(res.settings.voiceEnabled);
  el.settingsModal.hidden = true;
  showToast('设置已保存');
  renderAll();
}

/* ------------------------------------------------------------------ */
/* 面板 / 确认框                                                          */
/* ------------------------------------------------------------------ */
let confirmAction = null;

function askConfirm(title, message, onOk) {
  el.confirmTitle.textContent = title;
  el.confirmMessage.textContent = message;
  confirmAction = onOk;
  el.confirmModal.hidden = false;
}

function openPanel(name) {
  el.panelsShell.classList.add('open');
  el.panelsShell.setAttribute('aria-hidden', 'false');
  document.querySelectorAll('#panelsShell .panel').forEach((panel) => {
    panel.classList.toggle('is-active', panel.dataset.panel === name);
  });
  if (name === 'settle') renderSettlePanel();
  if (name === 'seats') renderSeats();
  if (name === 'rules') renderRules();
}

function closePanel() {
  el.panelsShell.classList.remove('open');
  el.panelsShell.setAttribute('aria-hidden', 'true');
}

function activateTab(tab) {
  document.querySelectorAll('.tab-btn').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.tab === tab));
  document.body.dataset.tab = tab;
  document.querySelectorAll('#panelsShell .panel').forEach((p) => p.classList.toggle('is-active', p.dataset.panel === tab));
  if (tab === 'settle') renderSettlePanel();
  if (tab === 'seats') renderSeats();
  if (tab === 'rules') renderRules();
}

/* ------------------------------------------------------------------ */
/* 事件绑定                                                              */
/* ------------------------------------------------------------------ */
function bindEvents() {
  el.btnToggle.addEventListener('click', toggleTimer);
  el.btnPrev.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      sendRemoteAction('timer.prev', {});
      return;
    }
    const index = store.getState().timer.index;
    if (index > 0) goToStage(index - 1);
  });
  el.btnNext.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      sendRemoteAction('timer.next', {});
      return;
    }
    const index = store.getState().timer.index;
    if (index < BLIND_LEVELS.length - 1) goToStage(index + 1, { announce: true });
  });
  el.btnMinus.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      sendRemoteAction('timer.adjust', { deltaMs: -60000 });
      return;
    }
    timer.addMs(-60000);
    persistTimerNow();
  });
  el.btnPlus.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      sendRemoteAction('timer.adjust', { deltaMs: 60000 });
      return;
    }
    timer.addMs(60000);
    persistTimerNow();
  });

  el.btnFullscreen.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
    } else {
      document.documentElement.requestFullscreen?.();
    }
  });

  el.btnTestSound.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) return;
    audio.unlock();
    audio.warning();
    setTimeout(() => audio.tick(), 320);
    setTimeout(() => audio.levelUpBell(), 650);
    audio.speak('测试语音播报：升盲提醒');
    showToast('已播放试听音效与语音');
  });

  document.addEventListener('keydown', (e) => {
    if (isGuestMode()) return;
    if (isRemoteMode()) return;
    if (e.code === 'Space' && !isTyping(e.target)) {
      e.preventDefault();
      toggleTimer();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) persistTimerNow();
    else if (isRemoteMode()) refreshRemoteStaleFromController();
  });
  window.addEventListener('beforeunload', persistTimerNow);

  // 面板
  el.btnRoom.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) return;
    el.roomModal.hidden = false;
    renderRoomModal();
  });
  el.btnSeats.addEventListener('click', () => openPanel('seats'));
  el.btnRules.addEventListener('click', () => openPanel('rules'));
  el.btnSettle.addEventListener('click', () => openPanel('settle'));
  el.closePanel.addEventListener('click', closePanel);
  el.panelBackdrop.addEventListener('click', closePanel);

  // 移动端 Tab
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  });

  // 房间弹窗（事件委托，避免重渲染后丢监听）
  el.roomModal.addEventListener('click', (e) => {
    if (!isHostMode()) return;
    const tabBtn = e.target.closest('[data-room-tab]');
    if (tabBtn) {
      const nextTab = tabBtn.dataset.roomTab === 'remote' ? 'remote' : 'guest';
      if (nextTab !== syncRuntime.roomModalTab) {
        if (nextTab === 'guest') {
          clearRemoteQrTimer();
          syncRuntime.remoteQrRevealed = false;
        }
        syncRuntime.roomModalTab = nextTab;
      }
      renderRoomModal();
      return;
    }
    if (e.target.closest('#btnRevealRemoteQr')) {
      startRemoteQrCountdown();
      renderRoomModal();
      return;
    }
    if (e.target.closest('#btnHideRemoteQr')) {
      hideRemoteQr();
      return;
    }
    if (e.target.closest('#btnCopyRemoteLink')) {
      const url = buildRemoteUrl(syncRuntime.roomCode, syncRuntime.remoteSecret);
      copyText(url);
      showToast('已复制局主遥控链接（含密钥，切勿发到牌友群）');
      return;
    }
    if (e.target.closest('#btnResetRemoteSecret')) {
      askConfirm(
        '重置遥控码',
        '重置后旧遥控手机会立即失效并切回观众视角，需用新二维码重新扫码。确定重置吗？',
        () => { resetRemoteSecretFlow(); },
      );
      return;
    }
    if (e.target.closest('#btnOpenRoom')) {
      openHostRoomFlow();
      return;
    }
    if (e.target.closest('#btnCopyRoomLink')) {
      copyText(buildRoomUrl(syncRuntime.roomCode));
      return;
    }
    if (e.target.closest('#btnToggleBigQr')) {
      syncRuntime.roomBigQr = !syncRuntime.roomBigQr;
      renderRoomModal();
      return;
    }
    if (e.target.closest('#btnCloseRoom')) {
      askConfirm(
        '关闭房间',
        '关闭后所有扫码手机将停止同步，房间立即失效；本机单机牌局进度完整保留。确定关闭吗？',
        () => { closeHostRoomFlow(); },
      );
    }
  });
  el.roomModal.addEventListener('change', (e) => {
    if (!isHostMode()) return;
    if (!e.target || e.target.id !== 'roomJoinOpenToggle' || !syncRuntime.controller) return;
    const open = Boolean(e.target.checked);
    syncRuntime.controller.setJoinOpen(open);
    if (syncRuntime.hostMeta) syncRuntime.hostMeta.joinOpen = open;
    updateRoomLiveFields();
    showToast(open ? '已开放扫码自助入座' : '已锁定报名，仅可观赛');
  });

  // 观众端交互（只读查看 + 提交自己的报名/改名行 + 本机提示音）
  el.guestSoundToggle.addEventListener('change', () => {
    if (!isCloudClientMode()) return;
    guestSoundEnabled = Boolean(el.guestSoundToggle.checked);
    audio.setSoundEnabled(guestSoundEnabled);
    audio.setVoiceEnabled(false);
    writeGuestValue(GUEST_SOUND_KEY, guestSoundEnabled ? '1' : '0');
    if (guestSoundEnabled) {
      audio.unlock();
      audio.warning();
    }
  });
  el.btnGuestExit.addEventListener('click', () => {
    if (isRemoteMode()) {
      askConfirm(
        '退出遥控',
        '退出后将切换为观众视角（仍可查看牌局，但无法再远程控场）。确定退出吗？',
        () => { downgradeRemoteToGuest('已退出遥控模式，切换为观众视角'); },
      );
      return;
    }
    if (!isGuestMode()) return;
    try { syncRuntime.controller?.destroy?.(); } catch { /* 忽略 */ }
    syncRuntime.controller = null;
    try {
      const url = new URL(location.href);
      url.searchParams.delete('room');
      location.replace(url.toString());
    } catch {
      location.href = location.pathname;
    }
  });
  el.btnGuestQuickJoin.addEventListener('click', () => {
    if (!isGuestMode()) return;
    if (window.matchMedia('(min-width: 768px)').matches) openPanel('seats');
    else activateTab('seats');
    setTimeout(() => {
      const input = document.getElementById('guestNicknameInput')
        || document.getElementById('guestRejoinInput')
        || document.getElementById('guestResetRejoinInput');
      if (input) input.focus();
    }, 40);
  });
  el.guestJoinCard.addEventListener('submit', (e) => {
    const form = e.target;
    if (isRemoteMode()) {
      if (form && form.id === 'remoteSelfJoinForm') {
        e.preventDefault();
        const input = form.querySelector('#remoteSelfNameInput');
        const name = sanitizeNickname(input ? input.value : '');
        if (!name) {
          showToast('请输入 1-12 字昵称', 'error');
          return;
        }
        guestNickname = name;
        syncRuntime.remoteSelfNameDraft = name;
        writeGuestValue(GUEST_NICK_KEY, name);
        sendRemoteAction('player.add', {
          name,
          clientId: deviceClientId,
          source: 'host',
        });
      }
      return;
    }
    if (!isGuestMode()) return;
    if (!form || !form.id) return;
    e.preventDefault();
    if (form.id === 'guestJoinForm') {
      const input = form.querySelector('#guestNicknameInput');
      submitGuestJoin({ nickname: input ? input.value : '', kind: 'join' });
    } else if (form.id === 'guestRenameForm') {
      const input = form.querySelector('#guestRenameInput');
      submitGuestJoin({ nickname: input ? input.value : '', kind: 'rename' });
    } else if (form.id === 'guestRejoinForm') {
      const input = form.querySelector('#guestRejoinInput');
      submitGuestJoin({ nickname: input ? input.value : '', kind: 'rejoin' });
    } else if (form.id === 'guestResetRejoinForm') {
      const input = form.querySelector('#guestResetRejoinInput');
      submitGuestJoin({ nickname: input ? input.value : '', kind: 'reset' });
    }
  });
  el.guestJoinCard.addEventListener('click', (e) => {
    if (!isRemoteMode()) return;
    const btn = e.target.closest('[data-bind-player-id]');
    if (!btn) return;
    sendRemoteAction('player.bindClient', {
      playerId: btn.dataset.bindPlayerId,
      clientId: deviceClientId,
    });
  });
  el.guestJoinCard.addEventListener('input', (e) => {
    if (!isRemoteMode()) return;
    if (e.target && e.target.id === 'remoteSelfNameInput') {
      syncRuntime.remoteSelfNameDraft = e.target.value;
    }
  });

  // 座位
  el.addPlayerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      const name = el.playerName.value.trim();
      el.playerName.value = '';
      if (!name) { showToast('请输入玩家名'); return; }
      sendRemoteAction('player.add', { name, source: 'manual' });
      return;
    }
    const name = el.playerName.value.trim();
    el.playerName.value = '';
    if (!name) { showToast('请输入玩家名'); return; }
    const res = store.addPlayer(name);
    if (!res.ok) showToast(res.error, 'error');
  });

  el.btnQuickSeats.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      sendRemoteAction('seats.fill', {});
      return;
    }
    const state = store.getState();
    const need = state.settings.defaultSeats - state.players.length;
    if (need <= 0) { showToast('座位已满或已达到默认人数'); return; }
    for (let i = 0; i < need; i += 1) store.addPlayer('');
    showToast(`已补足至 ${store.getState().players.length} 人`);
  });

  el.btnShuffle.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      sendRemoteAction('seats.randomize', {});
      return;
    }
    const res = store.randomizeSeats();
    if (!res.ok) showToast(res.error, 'error');
  });
  el.btnDraw.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      sendRemoteAction('seats.drawBtn', {});
      return;
    }
    const res = store.drawButton();
    if (!res.ok) showToast(res.error, 'error');
  });
  el.btnUndo.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      sendRemoteAction('action.undo', {});
      return;
    }
    const res = store.undo();
    if (!res.ok) {
      showToast(res.error, 'error');
      return;
    }
    renderAll();
    showToast(`已撤销：${res.label}`);
  });
  el.btnResetTournament.addEventListener('click', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      askConfirm('重置本局', '将清空所有玩家、座位、计时与结算记录，且不可通过撤销恢复。确定重置吗？', () => {
        if (isRemoteMode()) sendRemoteAction('tournament.reset', {}, { lockKey: 'tournamentReset' });
      });
      return;
    }
    askConfirm('重置本局', '将清空所有玩家、座位、计时与结算记录，且不可通过撤销恢复。确定重置吗？', () => {
      if (isGuestMode()) return;
      syncRuntime.syncMeta = buildTournamentResetSyncMeta({
        syncMeta: syncRuntime.syncMeta,
        players: store.getState().players,
        nowMs: Date.now(),
      });
      persistHostRuntimeRecord();
      store.resetTournament();
      makeTimer();
      if (syncRuntime.controller && typeof syncRuntime.controller.resetForNewGame === 'function') {
        syncRuntime.controller.resetForNewGame();
      }
      renderAll();
      showToast('已重置本局');
    });
  });

  el.friendChips.addEventListener('click', (e) => {
    if (isGuestMode()) return;
    const chip = e.target.closest('[data-friend]');
    if (!chip) return;
    const res = store.addPlayer(chip.dataset.friend);
    if (!res.ok) showToast(res.error, 'error');
  });

  el.seatGrid.addEventListener('click', (e) => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      const remoteBtn = e.target.closest('[data-action]');
      if (!remoteBtn) return;
      const remoteId = remoteBtn.dataset.id;
      const remoteAction = remoteBtn.dataset.action;
      const remotePlayer = store.getState().players.find((p) => p.id === remoteId);
      if (remoteAction === 'rebuy') {
        sendRemoteAction('player.rebuy', { playerId: remoteId });
      } else if (remoteAction === 'eliminate') {
        sendRemoteAction('player.eliminate', { playerId: remoteId });
      } else if (remoteAction === 'rename') {
        if (!remotePlayer) return;
        const input = typeof window !== 'undefined' && typeof window.prompt === 'function'
          ? window.prompt('输入新的昵称（最多 12 字）', remotePlayer.name)
          : null;
        if (input == null) return;
        const clean = sanitizeNickname(input);
        if (!clean) {
          showToast('昵称不能为空', 'error');
          return;
        }
        sendRemoteAction('player.rename', { playerId: remoteId, name: clean });
      } else if (remoteAction === 'remove') {
        sendRemoteAction('player.remove', { playerId: remoteId });
      }
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    const action = btn.dataset.action;
    const player = store.getState().players.find((p) => p.id === id);

    if (action === 'rebuy') {
      if (!player) return;
      const res = store.rebuy(id);
      if (!res.ok) showToast(res.error, 'error');
      else {
        showToast(`${player.name} 重买第 ${res.player.rebuys} 次`);
        audio.unlock();
        audio.breakBell();
      }
    } else if (action === 'eliminate') {
      const res = store.eliminate(id);
      if (!res.ok) showToast(res.error, 'error');
      else {
        showToast(`${player.name} 淘汰，第 ${res.place} 名`);
        if (res.finished) {
          audio.levelUpBell();
          audio.speak(`${res.champion.name} 夺冠`);
          showBanner('比赛结束', `${res.champion.name} 自动封冠！`, 'champion');
        }
      }
    } else if (action === 'rename') {
      if (!player) return;
      const input = typeof window !== 'undefined' && typeof window.prompt === 'function'
        ? window.prompt('输入新的昵称（最多 12 字）', player.name)
        : null;
      if (input == null) return;
      const clean = sanitizeNickname(input);
      if (!clean) {
        showToast('昵称不能为空', 'error');
        return;
      }
      const res = store.renamePlayer(id, clean);
      if (!res.ok) showToast(res.error, 'error');
      else if (res.unchanged) showToast('昵称未变化');
      else showToast(`已改名为 ${res.name}`);
    } else if (action === 'remove') {
      if (player && player.clientId && syncRuntime.controller && typeof syncRuntime.controller.kickFold === 'function') {
        syncRuntime.syncMeta = sanitizeSyncMeta(syncRuntime.controller.kickFold(syncRuntime.syncMeta, player.clientId));
        persistHostRuntimeRecord();
      }
      const res = store.removePlayer(id);
      if (!res.ok) showToast(res.error, 'error');
      else showToast('已移除玩家');
    }
  });

  // 结算
  el.modeATab.addEventListener('click', () => setSettleMode('A'));
  el.modeBTab.addEventListener('click', () => setSettleMode('B'));
  el.btnSettleA.addEventListener('click', runSettleA);
  el.btnSettleB.addEventListener('click', runSettleB);
  el.hostSelect.addEventListener('change', () => {
    if (isGuestMode()) return;
    if (isRemoteMode()) {
      const hostId = el.hostSelect.value || null;
      syncRuntime.remoteHostIdDraft = hostId;
      sendRemoteAction('settings.update', { hostId });
      return;
    }
    store.updateSettings({ hostId: el.hostSelect.value || null });
  });
  el.stackInputs.addEventListener('input', (e) => {
    if (!e.target.matches('input[data-stack-id]')) return;
    if (isRemoteMode()) syncRuntime.remoteStackDraft[e.target.dataset.stackId] = e.target.value;
    updateStackCheck();
  });
  document.querySelectorAll('input[name="settleMethod"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (isGuestMode()) return;
      if (isRemoteMode()) return;
      if (!el.modeBBody.hidden) runSettleB();
    });
  });

  // 遥控快捷操作与断联重试
  if (el.btnRemoteUndo) {
    el.btnRemoteUndo.addEventListener('click', () => {
      if (!isRemoteMode()) return;
      sendRemoteAction('action.undo', {});
    });
  }
  if (el.btnRemoteJoinLock) {
    el.btnRemoteJoinLock.addEventListener('click', () => {
      if (!isRemoteMode()) return;
      const payload = syncRuntime.guestPayload;
      const open = !payload || payload.joinOpen !== false;
      sendRemoteAction('room.setJoinOpen', { joinOpen: !open });
    });
  }
  if (el.btnRemoteRetry) {
    el.btnRemoteRetry.addEventListener('click', () => {
      if (!isRemoteMode() || !syncRuntime.controller) return;
      try { syncRuntime.controller.pollNow?.(); } catch { /* ignore */ }
      try { syncRuntime.controller.flushRemoteCommands?.(); } catch { /* ignore */ }
      showToast('正在检测大屏连接…');
    });
  }
  if (el.remoteModeAPick) {
    el.remoteModeAPick.addEventListener('change', (e) => {
      if (!isRemoteMode()) return;
      if (e.target && e.target.id === 'remoteChampionPick') {
        syncRuntime.remoteChampionDraft = e.target.value;
      }
    });
  }

  // 设置
  el.btnSettings.addEventListener('click', openSettings);
  el.settingsForm.addEventListener('submit', saveSettings);
  [el.setSplitFirst, el.setSplitSecond, el.setSplitFund].forEach((input) => {
    input.addEventListener('input', updateSplitSum);
  });

  // 弹窗关闭
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.close;
      const modal = document.getElementById(id);
      if (id === 'roomModal' && isHostMode()) onRoomModalClosed();
      if (modal) modal.hidden = true;
    });
  });
  el.confirmOk.addEventListener('click', () => {
    el.confirmModal.hidden = true;
    const fn = confirmAction;
    confirmAction = null;
    if (typeof fn === 'function') fn();
  });
  el.bannerClose.addEventListener('click', () => { el.banner.hidden = true; });

  // Escape 关闭最上层弹窗
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!el.banner.hidden) el.banner.hidden = true;
      else if (!el.confirmModal.hidden) el.confirmModal.hidden = true;
      else if (!el.roomModal.hidden) {
        if (isHostMode()) onRoomModalClosed();
        el.roomModal.hidden = true;
      }
      else if (!el.settingsModal.hidden) el.settingsModal.hidden = true;
      else if (el.panelsShell.classList.contains('open')) closePanel();
    }
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  if (window.__OFFLINE_SINGLE__) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}

function syncStateToCloud() {
  if (!isHostMode() || syncRuntime.applyingRemote || syncRuntime.executingRemote) return;
  if (syncRuntime.controller && typeof syncRuntime.controller.schedulePush === 'function') {
    syncRuntime.controller.schedulePush();
  }
}

/* ------------------------------------------------------------------ */
/* 启动                                                                  */
/* ------------------------------------------------------------------ */
function init() {
  if (isGuestMode()) document.body.dataset.role = 'guest';
  else if (isRemoteMode()) document.body.dataset.role = 'remote';
  else document.body.dataset.role = 'host';
  makeTimer();
  store.subscribe(syncUiFromStore);
  store.subscribe(syncStateToCloud);
  renderRules();
  renderAll();
  bindEvents();
  if (isGuestMode()) {
    el.guestSoundToggle.checked = guestSoundEnabled;
    startGuestSync();
  } else if (isRemoteMode()) {
    el.guestSoundToggle.checked = guestSoundEnabled;
    renderGuestBar();
    startRemoteSync();
  } else {
    restoreHostRoomOnInit();
    if (ROLE_INFO.invalidRoomParam) showToast('房间码格式无效，已进入单机模式', 'error');
  }
  registerServiceWorker();
}

init();
