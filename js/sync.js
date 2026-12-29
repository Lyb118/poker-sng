/**
 * 云端实时同步（扫码看赛况 + 手机自助填昵称入座）：
 * - 零建表复用 Supabase trip_sync：双前缀单行单写者隔离（psng:room / psng:join）
 * - 所有 REST 请求头仅传 apikey（新版 Publishable Key），绝不附带 Bearer 头
 * - 跨设备零漂移时钟校准、幂等报名合并、被踢防死循环、网络退避与前后台生命周期
 *
 * 注意：本模块会被 scripts/build-offline.mjs 拼进单文件 IIFE，
 * 所有模块私有顶层常量/辅助函数统一使用 sync_ 前缀，禁止 export default / import * as。
 */
import {
  SYNC_ENDPOINT,
  SYNC_API_KEY,
  ONLINE_APP_URL,
  BLIND_LEVELS,
  DEFAULT_SETTINGS,
  DEFAULT_STARTING_STACK,
} from './config.js';

export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const ROOM_CODE_LENGTH = 6;
export const SYNC_REQUEST_TIMEOUT_MS = 6000;
export const SYNC_ROOM_TTL_MS = 24 * 60 * 60 * 1000;
export const REMOTE_SECRET_LENGTH = 12;
export const REMOTE_CMD_QUEUE_LIMIT = 10;
export const REMOTE_CMD_TTL_MS = 45000;
export const REMOTE_CMD_TIMEOUT_MS = 10000;
export const REMOTE_HOST_STALE_MS = 40000;
export const REMOTE_POLL_INTERVAL_MS = 2000;
export const HOST_CMD_POLL_INTERVAL_MS = 1500;

const sync_JOIN_PREFIX = 'psng:join:';
const sync_ROOM_PREFIX = 'psng:room:';
const sync_CMD_PREFIX = 'psng:cmd:';
const sync_CLIENT_RE = /^c[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{9}$/;
const sync_ROOM_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;
const sync_REMOTE_SECRET_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10,16}$/;
const sync_VERIFIER_RE = /^[0-9a-f]{24}$/;
const sync_MAX_REMOTE_DEVICES = 10;
const sync_MAX_ACK_RESULTS = 5;
const sync_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g;
const sync_HOST_TAB_KEY = 'poker-sng/host-tab';
const sync_SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/* ------------------------------------------------------------------ */
/* 基础纯函数：房间码 / 客户端 ID / 昵称                                */
/* ------------------------------------------------------------------ */
function sync_randomChars(length, random = Math.random) {
  let out = '';
  const rng = typeof random === 'function' ? random : Math.random;
  for (let i = 0; i < length; i += 1) {
    let value = Number(rng());
    if (!Number.isFinite(value) || value < 0) value = 0;
    const index = Math.floor(value * ROOM_CODE_ALPHABET.length) % ROOM_CODE_ALPHABET.length;
    out += ROOM_CODE_ALPHABET[index];
  }
  return out;
}

export function generateRoomCode(random = Math.random) {
  return sync_randomChars(ROOM_CODE_LENGTH, random);
}

export function isValidRoomCode(code) {
  return typeof code === 'string' && sync_ROOM_RE.test(code);
}

export function normalizeRoomCode(raw) {
  const code = String(raw ?? '').trim().toUpperCase().replace(/[\s-]+/g, '');
  return isValidRoomCode(code) ? code : '';
}

export function generateClientId(random = Math.random) {
  return `c${sync_randomChars(9, random)}`;
}

export function isValidClientId(clientId) {
  return typeof clientId === 'string' && sync_CLIENT_RE.test(clientId);
}

export function sanitizeNickname(raw) {
  const cleaned = String(raw ?? '').replace(sync_CONTROL_RE, '').trim();
  return Array.from(cleaned).slice(0, 12).join('');
}

export function buildRoomRowId(roomCode) {
  const code = normalizeRoomCode(roomCode);
  if (!code) throw new Error('无效的房间码');
  return `${sync_ROOM_PREFIX}${code}`;
}

export function buildJoinRowId(roomCode, clientId) {
  const code = normalizeRoomCode(roomCode);
  if (!code) throw new Error('无效的房间码');
  if (!isValidClientId(clientId)) throw new Error('无效的客户端标识');
  return `${sync_JOIN_PREFIX}${code}:${clientId}`;
}

/** 返回 LIKE 前缀模式（尚未做 URL 编码），控制器会拼成 room_id=like.<encoded>。 */
export function buildJoinPrefixFilter(roomCode) {
  const code = normalizeRoomCode(roomCode);
  if (!code) throw new Error('无效的房间码');
  return `${sync_JOIN_PREFIX}${code}:*`;
}

/* ------------------------------------------------------------------ */
/* v3 局主手机遥控：密钥、单向校验指纹、命令队列与行键                  */
/* ------------------------------------------------------------------ */
function sync_rotr(value, bits) {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

/** 纯 JS 同步 SHA-256（FIPS 180-4，UTF-8 输入，输出 64 位小写 hex）。 */
function sync_sha256Hex(input) {
  const text = String(input ?? '');
  const bytes = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const hi = Math.floor(bitLen / 0x100000000) >>> 0;
  const lo = bitLen >>> 0;
  bytes.push(
    (hi >>> 24) & 255,
    (hi >>> 16) & 255,
    (hi >>> 8) & 255,
    hi & 255,
    (lo >>> 24) & 255,
    (lo >>> 16) & 255,
    (lo >>> 8) & 255,
    lo & 255,
  );
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Array(64);
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] = (((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = (sync_rotr(w[i - 15], 7) ^ sync_rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (sync_rotr(w[i - 2], 17) ^ sync_rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const s1 = (sync_rotr(e, 6) ^ sync_rotr(e, 11) ^ sync_rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ ((~e) & g)) >>> 0;
      const temp1 = (h + s1 + ch + sync_SHA256_K[i] + w[i]) >>> 0;
      const s0 = (sync_rotr(a, 2) ^ sync_rotr(a, 13) ^ sync_rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((value) => value.toString(16).padStart(8, '0'))
    .join('');
}

export function generateRemoteSecret(random = Math.random) {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(REMOTE_SECRET_LENGTH);
      crypto.getRandomValues(bytes);
      let out = '';
      for (let i = 0; i < bytes.length; i += 1) {
        out += ROOM_CODE_ALPHABET[bytes[i] & 31];
      }
      return out;
    }
  } catch {
    /* 回退 random */
  }
  return sync_randomChars(REMOTE_SECRET_LENGTH, random);
}

export function isValidRemoteSecret(secret) {
  return typeof secret === 'string' && sync_REMOTE_SECRET_RE.test(secret);
}

export function normalizeRemoteSecret(raw) {
  const secret = String(raw ?? '').trim().toUpperCase();
  return isValidRemoteSecret(secret) ? secret : '';
}

export function computeCtrlVerifier(roomCode, remoteSecret) {
  const code = normalizeRoomCode(roomCode);
  const secret = normalizeRemoteSecret(remoteSecret);
  if (!code || !secret) return '';
  return sync_sha256Hex(`psng-ctrl-v3:${code}:${secret}`).slice(0, 24);
}

export function verifyCtrlSecret(roomCode, remoteSecret, expectedVerifier) {
  const expected = String(expectedVerifier ?? '').trim();
  if (!sync_VERIFIER_RE.test(expected)) return false;
  const actual = computeCtrlVerifier(roomCode, remoteSecret);
  return Boolean(actual) && actual === expected;
}

export function buildCmdRowId(roomCode, clientId) {
  const code = normalizeRoomCode(roomCode);
  if (!code) throw new Error('无效的房间码');
  if (!isValidClientId(clientId)) throw new Error('无效的客户端标识');
  const rowId = `${sync_CMD_PREFIX}${code}:${clientId}`;
  if (rowId.includes('_') || rowId.includes('%')) throw new Error('无效的行键');
  return rowId;
}

export function buildCmdPrefixFilter(roomCode) {
  const code = normalizeRoomCode(roomCode);
  if (!code) throw new Error('无效的房间码');
  const prefix = `${sync_CMD_PREFIX}${code}:*`;
  if (prefix.includes('_') || prefix.includes('%')) throw new Error('无效的行键前缀');
  return prefix;
}

export function buildRemoteUrl(roomCode, remoteSecret, baseUrl = ONLINE_APP_URL) {
  const code = normalizeRoomCode(roomCode);
  const secret = normalizeRemoteSecret(remoteSecret);
  const base = String(baseUrl || ONLINE_APP_URL);
  if (!code || !secret) return base;
  return `${base}${base.includes('?') ? '&' : '?'}room=${code}&ctrl=${secret}`;
}

export function stripCtrlParamFromUrl(href) {
  const raw = String(href ?? '');
  if (!raw) return raw;
  try {
    const url = new URL(raw);
    if (!url.searchParams.has('ctrl')) return raw;
    url.searchParams.delete('ctrl');
    return url.toString();
  } catch {
    return raw;
  }
}

/* ------------------------------------------------------------------ */
/* 跨设备零漂移时钟校准                                                  */
/* ------------------------------------------------------------------ */
/**
 * 用响应头 Date 计算本机相对服务器的偏移 Δ = serverTime - localTime。
 * 仅在 rtt 合理时采纳：首次未校准放宽至 10s，已校准要求 <= 4s。
 */
export function computeClockSample({
  dateHeader = null,
  dateHeaderMs = null,
  t0,
  t1,
  calibrated = false,
  maxRttMs = 4000,
  firstMaxRttMs = 10000,
} = {}) {
  const start = Number(t0);
  const end = Number(t1);
  const rttMs = Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : NaN;
  let headerMs = dateHeaderMs == null || dateHeaderMs === '' ? NaN : Number(dateHeaderMs);
  if (!Number.isFinite(headerMs) && dateHeader != null) {
    headerMs = typeof dateHeader === 'number' ? dateHeader : Date.parse(String(dateHeader));
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(headerMs)) {
    return {
      ok: false,
      offsetMs: null,
      rttMs: Number.isFinite(rttMs) ? rttMs : null,
      dateHeaderMs: Number.isFinite(headerMs) ? headerMs : null,
      reason: 'missing-date',
    };
  }
  const limit = calibrated ? maxRttMs : firstMaxRttMs;
  if (rttMs > limit) {
    return { ok: false, offsetMs: null, rttMs, dateHeaderMs: headerMs, reason: 'rtt-too-high' };
  }
  const offsetMs = (headerMs + 500) - (start + end) / 2;
  return { ok: true, offsetMs, rttMs, dateHeaderMs: headerMs, reason: null };
}

/** 低通平滑：首次直接采纳；偏差 > 5s 直接重置；否则 0.7/0.3 平滑。 */
export function mergeClockOffset(currentOffset, sampleOffset) {
  if (!Number.isFinite(sampleOffset)) {
    return Number.isFinite(currentOffset) ? currentOffset : null;
  }
  if (currentOffset == null || !Number.isFinite(currentOffset)) return sampleOffset;
  if (Math.abs(sampleOffset - currentOffset) > 5000) return sampleOffset;
  return currentOffset * 0.7 + sampleOffset * 0.3;
}

/** 局主推送：把本机目标结束时刻换算成服务器时间轴上的绝对时刻。 */
export function computeServerTargetEndMs(localTargetEndTime, hostOffsetMs = 0) {
  const target = Number(localTargetEndTime);
  if (localTargetEndTime == null || !Number.isFinite(target)) return null;
  const offset = Number.isFinite(Number(hostOffsetMs)) ? Number(hostOffsetMs) : 0;
  return Math.round(target + offset);
}

/**
 * 观众端还原剩余时间：localTarget = serverTargetEndMs - Δ_guest。
 * 若代理剥离 Date（无 serverTargetEndMs），降级按快照 remainingMs 与 serverSnapshotAtMs 估算，绝不返回 NaN。
 */
export function computeGuestRemainingMs({
  serverTargetEndMs = null,
  guestOffsetMs = 0,
  snapshotRemainingMs = 0,
  serverSnapshotAtMs = null,
  nowMs = Date.now(),
  running = true,
} = {}) {
  const offset = Number.isFinite(Number(guestOffsetMs)) ? Number(guestOffsetMs) : 0;
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const target = Number(serverTargetEndMs);
  let remaining;
  if (serverTargetEndMs != null && Number.isFinite(target)) {
    const localTargetEndMs = target - offset;
    remaining = localTargetEndMs - now;
  } else {
    const base = Number(snapshotRemainingMs);
    const safeBase = Number.isFinite(base) ? Math.max(0, base) : 0;
    if (running !== false && serverSnapshotAtMs != null && Number.isFinite(Number(serverSnapshotAtMs))) {
      const serverNow = now + offset;
      const elapsed = Math.max(0, serverNow - Number(serverSnapshotAtMs));
      remaining = safeBase - elapsed;
    } else {
      remaining = safeBase;
    }
  }
  if (!Number.isFinite(remaining)) return 0;
  return Math.max(0, Math.round(remaining));
}

/* ------------------------------------------------------------------ */
/* 报名幂等合并与防死循环                                                */
/* ------------------------------------------------------------------ */
function sync_clone(value) {
  if (value == null) return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* 回退 JSON */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function sync_uniqueName(baseName, players, excludeId = null) {
  const base = baseName || '玩家';
  const taken = new Set(
    players.filter((player) => player && player.id !== excludeId).map((player) => player.name),
  );
  let name = base;
  let suffix = 2;
  while (taken.has(name)) {
    name = `${base} (${suffix})`;
    suffix += 1;
  }
  return name;
}

function sync_normalizeSyncMeta(raw) {
  const meta = raw && typeof raw === 'object' ? raw : {};
  const processedRaw = meta.processedJoins && typeof meta.processedJoins === 'object' ? meta.processedJoins : {};
  const kickedRaw = meta.kickedClients && typeof meta.kickedClients === 'object' ? meta.kickedClients : {};
  const processedJoins = {};
  for (const [clientId, entry] of Object.entries(processedRaw)) {
    if (!isValidClientId(clientId) || !entry || typeof entry !== 'object') continue;
    processedJoins[clientId] = {
      lastSeq: Math.max(0, Math.floor(Number(entry.lastSeq) || 0)),
      outcome: typeof entry.outcome === 'string' ? entry.outcome.slice(0, 24) : 'seated',
      playerId: entry.playerId != null ? String(entry.playerId).slice(0, 16) : null,
      reason: entry.reason != null ? String(entry.reason).slice(0, 32) : null,
      at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : Date.now(),
    };
  }
  const kickedClients = {};
  for (const [clientId, entry] of Object.entries(kickedRaw)) {
    if (!isValidClientId(clientId) || !entry || typeof entry !== 'object') continue;
    kickedClients[clientId] = {
      minJoinSeq: Math.max(1, Math.floor(Number(entry.minJoinSeq) || 1)),
      kickedAt: Number.isFinite(Number(entry.kickedAt)) ? Number(entry.kickedAt) : Date.now(),
      reason: entry.reason != null ? String(entry.reason).slice(0, 32) : 'kicked',
    };
  }
  const ctrlVerifier = typeof meta.ctrlVerifier === 'string' && sync_VERIFIER_RE.test(meta.ctrlVerifier.trim().toLowerCase())
    ? meta.ctrlVerifier.trim().toLowerCase()
    : '';
  const nowFallback = Date.now();
  const processedCmdsRaw = meta.processedCmds && typeof meta.processedCmds === 'object' ? meta.processedCmds : {};
  const processedCmds = {};
  for (const [clientId, entry] of Object.entries(processedCmdsRaw)) {
    if (!isValidClientId(clientId) || !entry || typeof entry !== 'object') continue;
    processedCmds[clientId] = {
      lastSeq: Math.max(0, Math.floor(Number(entry.lastSeq) || 0)),
      at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : nowFallback,
    };
  }
  const cmdAcksRaw = meta.cmdAcks && typeof meta.cmdAcks === 'object' ? meta.cmdAcks : {};
  const cmdAcks = {};
  for (const [clientId, entry] of Object.entries(cmdAcksRaw)) {
    if (!isValidClientId(clientId) || !entry || typeof entry !== 'object') continue;
    const results = (Array.isArray(entry.results) ? entry.results : [])
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        seq: Math.max(0, Math.floor(Number(item.seq) || 0)),
        ok: Boolean(item.ok),
        code: item.code != null ? String(item.code).slice(0, 40) : null,
        type: item.type != null ? String(item.type).slice(0, 64) : null,
        message: item.message != null ? String(item.message).slice(0, 120) : '',
      }))
      .slice(-sync_MAX_ACK_RESULTS);
    cmdAcks[clientId] = {
      lastSeq: Math.max(0, Math.floor(Number(entry.lastSeq) || 0)),
      ok: Boolean(entry.ok),
      code: entry.code != null ? String(entry.code).slice(0, 40) : null,
      type: entry.type != null ? String(entry.type).slice(0, 64) : null,
      message: entry.message != null ? String(entry.message).slice(0, 120) : '',
      at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : nowFallback,
      results,
    };
  }
  const presenceRaw = meta.remotePresence && typeof meta.remotePresence === 'object' ? meta.remotePresence : {};
  const remotePresence = {};
  for (const [clientId, entry] of Object.entries(presenceRaw)) {
    if (!isValidClientId(clientId) || !entry || typeof entry !== 'object') continue;
    const connectedAt = Number.isFinite(Number(entry.connectedAt)) ? Number(entry.connectedAt) : nowFallback;
    remotePresence[clientId] = {
      label: String(entry.label != null ? entry.label : '遥控手机').replace(sync_CONTROL_RE, '').trim().slice(0, 24) || '遥控手机',
      connectedAt,
      lastSeenAt: Number.isFinite(Number(entry.lastSeenAt)) ? Number(entry.lastSeenAt) : connectedAt,
    };
  }
  return {
    processedJoins,
    kickedClients,
    ctrlVerifier,
    processedCmds: sync_limitDeviceMap(processedCmds, 'at'),
    cmdAcks: sync_limitDeviceMap(cmdAcks, 'at'),
    remotePresence: sync_limitDeviceMap(remotePresence, 'lastSeenAt'),
  };
}

function sync_limitDeviceMap(map, timeField) {
  const entries = Object.entries(map);
  if (entries.length <= sync_MAX_REMOTE_DEVICES) return map;
  entries.sort((a, b) => (Number(b[1]?.[timeField]) || 0) - (Number(a[1]?.[timeField]) || 0));
  return Object.fromEntries(entries.slice(0, sync_MAX_REMOTE_DEVICES));
}

/** 对外暴露的 syncMeta 白名单清洗器（本地持久化与同步控制器共用同一规则）。 */
export function sanitizeSyncMeta(raw) {
  return sync_normalizeSyncMeta(raw);
}

/**
 * 「重置本局」时重建 syncMeta：保留所有已知 cid 的 lastSeq 并统一标记为 reset，
 * 同时补记当时仍在座的扫码玩家（lastSeq >= 1），并清空 kickedClients，
 * 使旧 join 行被幂等跳过（不幽灵入座），而新局重新报名可正常入座。
 */
export function buildTournamentResetSyncMeta({ syncMeta = null, players = [], nowMs = Date.now() } = {}) {
  const clean = sync_normalizeSyncMeta(syncMeta);
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const seqByClient = new Map();
  for (const [clientId, entry] of Object.entries(clean.processedJoins)) {
    seqByClient.set(clientId, Math.max(1, Math.floor(Number(entry.lastSeq) || 0)));
  }
  for (const player of Array.isArray(players) ? players : []) {
    if (!player || typeof player !== 'object') continue;
    if (!isValidClientId(player.clientId)) continue;
    if (!seqByClient.has(player.clientId)) seqByClient.set(player.clientId, 1);
  }
  const processedJoins = {};
  for (const [clientId, lastSeq] of seqByClient) {
    processedJoins[clientId] = {
      lastSeq: Math.max(1, lastSeq),
      outcome: 'reset',
      playerId: null,
      reason: 'TOURNAMENT_RESET',
      at: now,
    };
  }
  return {
    processedJoins,
    kickedClients: {},
    // 高危防死循环：遥控授权指纹、指令水位、回执与设备在线状态必须完整保留
    ctrlVerifier: clean.ctrlVerifier,
    processedCmds: sync_clone(clean.processedCmds),
    cmdAcks: sync_clone(clean.cmdAcks),
    remotePresence: sync_clone(clean.remotePresence),
  };
}

/**
 * 幂等消费扫码报名队列（纯函数，不修改入参）。
 * 返回 { state, syncMeta, changed, stateChanged, metaChanged, decisions }。
 */
export function reconcileJoinRequests({
  state,
  syncMeta = { processedJoins: {}, kickedClients: {} },
  joinRows = [],
  roomCode = null,
  nowMs = Date.now(),
  joinOpen = true,
  ttlMs = SYNC_ROOM_TTL_MS,
  maxPlayers = null,
} = {}) {
  if (!state || typeof state !== 'object') {
    throw new Error('reconcileJoinRequests 需要有效的 state');
  }
  const nextState = sync_clone(state);
  const hasNextIds = Number.isFinite(Number(nextState.nextPlayerId)) && Number.isFinite(Number(nextState.nextSeat));
  if (!hasNextIds) {
    nextState.nextPlayerId = Math.max(1, ...(nextState.players || []).map((p) => Number(String(p.id || '').replace(/\D/g, '')) + 1 || 1));
    nextState.nextSeat = Math.max(1, ...(nextState.players || []).map((p) => Number(p.seat || 0) + 1));
  }
  nextState.players = Array.isArray(nextState.players) ? nextState.players : [];
  nextState.log = Array.isArray(nextState.log) ? nextState.log : [];
  nextState.friends = Array.isArray(nextState.friends) ? nextState.friends : [];
  if (!nextState.settings || typeof nextState.settings !== 'object') nextState.settings = { ...DEFAULT_SETTINGS };
  const cap = maxPlayers != null && Number.isFinite(Number(maxPlayers))
    ? Number(maxPlayers)
    : Math.max(2, Number(nextState.settings.maxPlayers) || 10);
  const code = normalizeRoomCode(roomCode);
  const baseMeta = sync_normalizeSyncMeta(syncMeta);
  const nextMeta = sync_clone(baseMeta);
  const decisions = [];
  let stateChanged = false;
  let metaChanged = false;
  let nextPlayerId = Math.max(1, Math.floor(Number(nextState.nextPlayerId) || 1));
  let nextSeat = Math.max(1, Math.floor(Number(nextState.nextSeat) || 1));

  const recordProcessed = (clientId, joinSeq, outcome, playerId, reason) => {
    const before = nextMeta.processedJoins[clientId];
    nextMeta.processedJoins[clientId] = {
      lastSeq: joinSeq,
      outcome,
      playerId: playerId ?? null,
      reason: reason ?? null,
      at: nowMs,
    };
    metaChanged = true;
    if (!before || before.lastSeq !== joinSeq || before.outcome !== outcome || before.reason !== (reason ?? null)) {
      metaChanged = true;
    }
  };

  const addFriend = (name) => {
    if (!name) return;
    if (!nextState.friends.includes(name)) {
      nextState.friends.unshift(name);
      nextState.friends = nextState.friends.slice(0, 60);
    }
  };

  const sorted = (Array.isArray(joinRows) ? joinRows : [])
    .map((row) => {
      const payload = row && typeof row.payload === 'object' && row.payload ? row.payload : row;
      return { row, payload: payload && typeof payload === 'object' ? payload : null };
    })
    .filter((item) => item.payload)
    .map((item) => ({
      row: item.row,
      payload: item.payload,
      requestedAt: Number.isFinite(Number(item.payload.requestedAt)) ? Number(item.payload.requestedAt) : 0,
      clientId: String(item.payload.clientId ?? ''),
    }))
    .sort((a, b) => a.requestedAt - b.requestedAt || (a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0));

  for (const item of sorted) {
    const { row, payload } = item;
    const clientId = String(payload.clientId ?? '');
    const joinSeq = Math.floor(Number(payload.joinSeq) || 0);
    if (!isValidClientId(clientId) || joinSeq < 1) {
      decisions.push({ clientId, joinSeq, outcome: 'invalid', reason: 'INVALID_JOIN', playerId: null });
      continue;
    }
    const payloadRoom = payload.roomCode == null ? code : normalizeRoomCode(payload.roomCode);
    if (code && payloadRoom !== code) {
      decisions.push({ clientId, joinSeq, outcome: 'invalid', reason: 'ROOM_MISMATCH', playerId: null });
      continue;
    }
    if (payload.type != null && payload.type !== 'join') {
      decisions.push({ clientId, joinSeq, outcome: 'invalid', reason: 'INVALID_TYPE', playerId: null });
      continue;
    }
    const rowId = row && typeof row === 'object' ? row.room_id : undefined;
    let expectedRowId = '';
    try {
      expectedRowId = buildJoinRowId(payloadRoom || code, clientId);
    } catch {
      expectedRowId = '';
    }
    if (rowId != null && rowId !== expectedRowId) {
      decisions.push({ clientId, joinSeq, outcome: 'invalid', reason: 'ROW_KEY_MISMATCH', playerId: null });
      continue;
    }
    if (row && row.updated_at) {
      const updatedMs = typeof row.updated_at === 'number' ? row.updated_at : Date.parse(String(row.updated_at));
      if (Number.isFinite(updatedMs) && nowMs - updatedMs > ttlMs) {
        decisions.push({ clientId, joinSeq, outcome: 'stale', reason: 'TTL_EXPIRED', playerId: null });
        continue;
      }
    }

    const kicked = nextMeta.kickedClients[clientId];
    if (kicked && joinSeq < Number(kicked.minJoinSeq)) {
      decisions.push({ clientId, joinSeq, outcome: 'blocked', reason: 'KICKED', playerId: null });
      continue;
    }
    const processed = nextMeta.processedJoins[clientId];
    if (processed && Number(processed.lastSeq) >= joinSeq) {
      decisions.push({
        clientId,
        joinSeq,
        outcome: 'duplicate',
        reason: 'ALREADY_PROCESSED',
        playerId: processed.playerId ?? null,
      });
      continue;
    }

    const nickname = sanitizeNickname(payload.nickname);
    if (!nickname) {
      recordProcessed(clientId, joinSeq, 'rejected', null, 'INVALID_NICKNAME');
      decisions.push({ clientId, joinSeq, outcome: 'rejected', reason: 'INVALID_NICKNAME', playerId: null });
      continue;
    }

    const existing = nextState.players.find((player) => player.clientId === clientId);
    if (existing) {
      if (nextState.finished) {
        recordProcessed(clientId, joinSeq, 'rejected', existing.id, 'GAME_FINISHED');
        decisions.push({ clientId, joinSeq, outcome: 'rejected', reason: 'GAME_FINISHED', playerId: existing.id });
        continue;
      }
      const oldName = existing.name;
      const desired = nickname === oldName ? oldName : sync_uniqueName(nickname, nextState.players, existing.id);
      if (desired !== oldName) {
        existing.name = desired;
        nextState.log.unshift({ message: `${oldName} 改名为 ${desired}`, type: 'info', at: new Date(nowMs).toISOString() });
        nextState.log = nextState.log.slice(0, 100);
        addFriend(desired);
        stateChanged = true;
      }
      recordProcessed(clientId, joinSeq, desired !== oldName ? 'renamed' : 'unchanged', existing.id, null);
      decisions.push({
        clientId,
        joinSeq,
        outcome: desired !== oldName ? 'renamed' : 'unchanged',
        reason: null,
        playerId: existing.id,
        name: existing.name,
      });
      continue;
    }

    if (nextState.finished) {
      recordProcessed(clientId, joinSeq, 'rejected', null, 'GAME_FINISHED');
      decisions.push({ clientId, joinSeq, outcome: 'rejected', reason: 'GAME_FINISHED', playerId: null });
      continue;
    }
    if (!joinOpen) {
      recordProcessed(clientId, joinSeq, 'rejected', null, 'JOIN_LOCKED');
      decisions.push({ clientId, joinSeq, outcome: 'rejected', reason: 'JOIN_LOCKED', playerId: null });
      continue;
    }
    if (nextState.players.length >= cap) {
      recordProcessed(clientId, joinSeq, 'rejected', null, 'ROOM_FULL');
      decisions.push({ clientId, joinSeq, outcome: 'rejected', reason: 'ROOM_FULL', playerId: null });
      continue;
    }

    const name = sync_uniqueName(nickname, nextState.players);
    const seat = nextSeat;
    const playerId = `p${nextPlayerId}`;
    nextPlayerId += 1;
    nextSeat += 1;
    nextState.players.push({
      id: playerId,
      name,
      seat,
      rebuys: 0,
      eliminated: false,
      place: null,
      clientId,
      source: 'qr',
    });
    nextState.players.sort((a, b) => a.seat - b.seat);
    if (!nextState.settings.hostId) nextState.settings.hostId = playerId;
    nextState.log.unshift({ message: `${name} 入座 ${seat} 号位（扫码）`, type: 'info', at: new Date(nowMs).toISOString() });
    nextState.log = nextState.log.slice(0, 100);
    addFriend(name);
    nextState.nextPlayerId = nextPlayerId;
    nextState.nextSeat = nextSeat;
    stateChanged = true;
    recordProcessed(clientId, joinSeq, 'seated', playerId, null);
    decisions.push({ clientId, joinSeq, outcome: 'seated', reason: null, playerId, name, seat });
  }

  nextState.nextPlayerId = Math.max(Number(nextState.nextPlayerId) || 1, nextPlayerId);
  nextState.nextSeat = Math.max(Number(nextState.nextSeat) || 1, nextSeat);

  return {
    state: nextState,
    syncMeta: nextMeta,
    changed: stateChanged || metaChanged,
    stateChanged,
    metaChanged,
    decisions,
  };
}

/* ------------------------------------------------------------------ */
/* v3 遥控指令队列：鉴权、排序、TTL 过期与回执封装                        */
/* ------------------------------------------------------------------ */
function sync_recordCmdAck(meta, clientId, result, at) {
  const existing = meta.cmdAcks[clientId];
  const previousLast = existing ? Math.max(0, Math.floor(Number(existing.lastSeq) || 0)) : 0;
  const resultEntry = {
    seq: Math.max(0, Math.floor(Number(result.seq) || 0)),
    ok: Boolean(result.ok),
    code: result.code != null ? String(result.code).slice(0, 40) : null,
    type: result.type != null ? String(result.type).slice(0, 64) : null,
    message: result.message != null ? String(result.message).slice(0, 120) : '',
  };
  const results = existing && Array.isArray(existing.results) ? existing.results.slice() : [];
  const filtered = results.filter((item) => Number(item.seq) !== resultEntry.seq);
  filtered.push(resultEntry);
  filtered.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
  const isNewest = !existing || resultEntry.seq >= previousLast;
  const next = {
    lastSeq: Math.max(previousLast, resultEntry.seq),
    ok: isNewest ? resultEntry.ok : Boolean(existing.ok),
    code: isNewest ? resultEntry.code : (existing && existing.code != null ? existing.code : null),
    type: isNewest ? resultEntry.type : (existing && existing.type != null ? existing.type : null),
    message: isNewest ? resultEntry.message : (existing ? existing.message : ''),
    at,
    results: filtered.slice(-sync_MAX_ACK_RESULTS),
  };
  meta.cmdAcks[clientId] = next;
  return next;
}

/**
 * 消费一轮 psng:cmd 遥控指令（纯函数，不修改入参）。
 * 返回 { syncMeta, changed, executedCount, acks, presenceUpdated }。
 */
export function reconcileRemoteCommands({
  cmdRows = [],
  syncMeta = null,
  roomCode = null,
  remoteSecret = '',
  nowMs = Date.now(),
  hostOffsetMs = null,
  executeCommand = null,
  ttlMs = REMOTE_CMD_TTL_MS,
} = {}) {
  const meta = sync_clone(sync_normalizeSyncMeta(syncMeta));
  const code = normalizeRoomCode(roomCode);
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const offsetRaw = Number(hostOffsetMs);
  const hasOffset = hostOffsetMs != null && Number.isFinite(offsetRaw);
  const hostServerNow = Math.round(now + (hasOffset ? offsetRaw : 0));
  const hostSecret = normalizeRemoteSecret(remoteSecret);
  const ttl = Number.isFinite(Number(ttlMs)) ? Math.max(0, Number(ttlMs)) : REMOTE_CMD_TTL_MS;
  const acks = [];
  let changed = false;
  let executedCount = 0;
  let presenceUpdated = false;
  if (!code) {
    return { syncMeta: meta, changed: false, executedCount: 0, acks, presenceUpdated: false };
  }

  const pendingCommands = [];
  const rows = Array.isArray(cmdRows) ? cmdRows : [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    let payload = row.payload;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch {
        payload = null;
      }
    }
    if (!payload || typeof payload !== 'object') continue;
    const clientId = String(payload.clientId ?? '');
    if (!isValidClientId(clientId)) continue;
    let expectedRowId = '';
    try {
      expectedRowId = buildCmdRowId(code, clientId);
    } catch {
      continue;
    }
    const rowId = row.room_id != null ? String(row.room_id) : '';
    if (rowId !== expectedRowId) continue;
    if (payload.type !== 'cmd') continue;
    if (normalizeRoomCode(payload.roomCode) !== code) continue;
    const rawCmds = Array.isArray(payload.cmds) ? payload.cmds : [];
    const cmds = rawCmds
      .filter((cmd) => (
        cmd
        && typeof cmd === 'object'
        && typeof cmd.type === 'string'
        && cmd.type
        && Number.isFinite(Number(cmd.seq))
        && Math.floor(Number(cmd.seq)) >= 1
      ))
      .map((cmd) => ({
        seq: Math.floor(Number(cmd.seq)),
        type: String(cmd.type).slice(0, 64),
        payload: cmd.payload && typeof cmd.payload === 'object' ? cmd.payload : {},
        sentAt: cmd.sentAt != null && Number.isFinite(Number(cmd.sentAt)) ? Number(cmd.sentAt) : null,
        serverSentAtMs: cmd.serverSentAtMs != null && Number.isFinite(Number(cmd.serverSentAtMs))
          ? Number(cmd.serverSentAtMs)
          : null,
        hostSentAtMs: cmd.hostSentAtMs != null && Number.isFinite(Number(cmd.hostSentAtMs))
          ? Number(cmd.hostSentAtMs)
          : null,
      }));
    const maxSeqInRow = cmds.reduce((max, cmd) => Math.max(max, cmd.seq), 0);
    const lastType = cmds.length ? cmds[cmds.length - 1].type : null;
    const rawLabel = String(payload.deviceLabel ?? '').replace(sync_CONTROL_RE, '').trim().slice(0, 24);
    const deviceLabel = rawLabel || '遥控手机';
    const authOk = Boolean(hostSecret)
      && normalizeRemoteSecret(payload.auth) !== ''
      && payload.auth === hostSecret;
    if (!authOk) {
      if (maxSeqInRow > 0) {
        const existing = meta.cmdAcks[clientId];
        const nextAck = {
          lastSeq: maxSeqInRow,
          ok: false,
          code: 'AUTH_INVALID',
          type: lastType,
          message: '遥控授权已失效，请重新扫码',
          at: hostServerNow,
          results: existing && Array.isArray(existing.results)
            ? existing.results.map((item) => ({ ...item }))
            : [],
        };
        const prevSig = existing ? JSON.stringify({ ...existing, at: 0 }) : '';
        meta.cmdAcks[clientId] = nextAck;
        if (prevSig !== JSON.stringify({ ...nextAck, at: 0 })) changed = true;
        acks.push({ clientId, ...nextAck });
      }
      continue;
    }
    for (const cmd of cmds) {
      pendingCommands.push({ ...cmd, clientId, deviceLabel });
    }
  }

  pendingCommands.sort((a, b) => {
    const ta = a.serverSentAtMs ?? a.hostSentAtMs ?? a.sentAt ?? 0;
    const tb = b.serverSentAtMs ?? b.hostSentAtMs ?? b.sentAt ?? 0;
    return ta - tb
      || (a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0)
      || a.seq - b.seq;
  });

  const seen = new Set();
  for (const cmd of pendingCommands) {
    const key = `${cmd.clientId}:${cmd.seq}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const processed = meta.processedCmds[cmd.clientId];
    const lastDone = processed ? Math.max(0, Math.floor(Number(processed.lastSeq) || 0)) : 0;
    if (cmd.seq <= lastDone) continue;

    let ageMs = NaN;
    if (cmd.serverSentAtMs != null && hasOffset) {
      ageMs = (now + offsetRaw) - cmd.serverSentAtMs;
    } else if (cmd.hostSentAtMs != null) {
      ageMs = now - cmd.hostSentAtMs;
    } else if (cmd.sentAt != null) {
      ageMs = now - cmd.sentAt;
    }

    meta.processedCmds[cmd.clientId] = { lastSeq: cmd.seq, at: now };
    const prevPresence = meta.remotePresence[cmd.clientId];
    meta.remotePresence[cmd.clientId] = {
      label: prevPresence && prevPresence.label ? prevPresence.label : cmd.deviceLabel,
      connectedAt: prevPresence && Number.isFinite(Number(prevPresence.connectedAt))
        ? Number(prevPresence.connectedAt)
        : hostServerNow,
      lastSeenAt: hostServerNow,
    };
    if (!prevPresence || prevPresence.lastSeenAt !== hostServerNow || prevPresence.label !== meta.remotePresence[cmd.clientId].label) {
      presenceUpdated = true;
      changed = true;
    }
    changed = true;

    if (Number.isFinite(ageMs) && ageMs > ttl) {
      const entry = sync_recordCmdAck(meta, cmd.clientId, {
        seq: cmd.seq,
        ok: false,
        code: 'CMD_EXPIRED',
        type: cmd.type,
        message: '指令已过期，请重新操作',
      }, hostServerNow);
      acks.push({ clientId: cmd.clientId, ...entry });
      continue;
    }

    let outcome = { ok: true, code: null, message: '' };
    if (typeof executeCommand === 'function') {
      try {
        const raw = executeCommand(
          {
            seq: cmd.seq,
            type: cmd.type,
            payload: sync_clone(cmd.payload),
            sentAt: cmd.sentAt,
            serverSentAtMs: cmd.serverSentAtMs,
            hostSentAtMs: cmd.hostSentAtMs,
          },
          { clientId: cmd.clientId, deviceLabel: cmd.deviceLabel, syncMeta: meta },
        );
        if (raw && typeof raw === 'object') {
          outcome = {
            ok: raw.ok !== false,
            code: raw.code != null ? String(raw.code).slice(0, 40) : null,
            message: raw.message != null ? String(raw.message).slice(0, 200) : '',
          };
        } else if (typeof raw === 'string') {
          outcome = { ok: true, code: null, message: raw.slice(0, 200) };
        }
      } catch (error) {
        outcome = {
          ok: false,
          code: error && error.code ? String(error.code).slice(0, 40) : 'EXEC_FAILED',
          message: String(error && error.message ? error.message : '指令执行失败').slice(0, 200),
        };
      }
    }
    executedCount += 1;
    const entry = sync_recordCmdAck(meta, cmd.clientId, {
      seq: cmd.seq,
      ok: outcome.ok,
      code: outcome.code,
      type: cmd.type,
      message: outcome.message,
    }, hostServerNow);
    acks.push({ clientId: cmd.clientId, ...entry });
  }

  if (changed) {
    meta.cmdAcks = sync_limitDeviceMap(meta.cmdAcks, 'at');
    meta.processedCmds = sync_limitDeviceMap(meta.processedCmds, 'at');
    meta.remotePresence = sync_limitDeviceMap(meta.remotePresence, 'lastSeenAt');
  }
  return { syncMeta: meta, changed, executedCount, acks, presenceUpdated };
}

/* ------------------------------------------------------------------ */
/* 快照构建与远端负载清洗                                                */
/* ------------------------------------------------------------------ */
function sync_sanitizePrizeSplit(raw) {
  const fallback = { ...DEFAULT_SETTINGS.prizeSplit };
  if (!raw || typeof raw !== 'object') return fallback;
  const first = Number(raw.first);
  const second = Number(raw.second);
  const fund = Number(raw.fund);
  if (![first, second, fund].every((value) => Number.isFinite(value) && value >= 0)) return fallback;
  if (Math.abs(Math.round((first + second + fund) * 100) / 100 - 100) > 1e-9) return fallback;
  return { first, second, fund };
}

function sync_sanitizePublicSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const maxPlayers = Math.min(10, Math.max(2, Math.floor(Number(src.maxPlayers) || 10)));
  const defaultSeats = Math.min(maxPlayers, Math.max(2, Math.floor(Number(src.defaultSeats) || 6)));
  return {
    tournamentName: String(src.tournamentName || DEFAULT_SETTINGS.tournamentName).slice(0, 40),
    buyIn: Math.max(1, Number(src.buyIn) || DEFAULT_SETTINGS.buyIn),
    startingStack: Math.max(100, Number(src.startingStack) || DEFAULT_STARTING_STACK),
    maxPlayers,
    defaultSeats,
    maxRebuys: src.maxRebuys == null
      ? DEFAULT_SETTINGS.maxRebuys
      : Math.min(10, Math.max(0, Math.floor(Number(src.maxRebuys) || 0))),
    rebuyUntilLevel: 4,
    rebuyToFund: Boolean(src.rebuyToFund),
    prizeSplit: sync_sanitizePrizeSplit(src.prizeSplit),
    hostId: src.hostId != null ? String(src.hostId).slice(0, 16) : null,
    autoAdvance: src.autoAdvance !== false,
  };
}

function sync_sanitizePlayer(raw, index) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const player = {
    id: String(src.id || `p${index + 1}`).slice(0, 16),
    name: String(src.name || `玩家 ${index + 1}`).slice(0, 24),
    seat: Math.max(1, Math.floor(Number(src.seat) || index + 1)),
    rebuys: Math.max(0, Math.floor(Number(src.rebuys) || 0)),
    eliminated: Boolean(src.eliminated),
    place: Number.isInteger(Number(src.place)) && Number(src.place) >= 1 ? Number(src.place) : null,
  };
  if (isValidClientId(src.clientId)) player.clientId = src.clientId;
  if (src.source === 'qr' || src.source === 'manual' || src.source === 'host') player.source = src.source;
  return player;
}

function sync_sanitizeSettlement(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.mode !== 'A' && raw.mode !== 'B') return null;
  const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  const players = (Array.isArray(raw.players) ? raw.players : [])
    .filter((player) => player && typeof player === 'object')
    .slice(0, 10)
    .map((player, index) => ({
      id: String(player.id ?? `p${index + 1}`).slice(0, 16),
      name: String(player.name ?? `玩家 ${index + 1}`).slice(0, 24),
      place: Number.isInteger(Number(player.place)) ? Number(player.place) : null,
      rebuys: Math.max(0, Math.floor(num(player.rebuys))),
      paidCents: num(player.paidCents),
      prizeCents: num(player.prizeCents),
      netCents: num(player.netCents),
      onField: Boolean(player.onField),
      stack: num(player.stack),
    }));
  const transfersRaw = raw.transfers && typeof raw.transfers === 'object' ? raw.transfers : {};
  const hostRaw = transfersRaw.host && typeof transfersRaw.host === 'object' ? transfersRaw.host : {};
  const transfers = {
    host: {
      id: hostRaw.id != null ? String(hostRaw.id).slice(0, 16) : null,
      name: hostRaw.name != null ? String(hostRaw.name).slice(0, 24) : '局主',
      retainedFundCents: num(hostRaw.retainedFundCents),
      personalNetCents: num(hostRaw.personalNetCents),
    },
    collect: (Array.isArray(transfersRaw.collect) ? transfersRaw.collect : [])
      .slice(0, 10)
      .map((item) => ({ id: String(item?.id ?? '').slice(0, 16), name: String(item?.name ?? '').slice(0, 24), amountCents: num(item?.amountCents) })),
    pay: (Array.isArray(transfersRaw.pay) ? transfersRaw.pay : [])
      .slice(0, 10)
      .map((item) => ({ id: String(item?.id ?? '').slice(0, 16), name: String(item?.name ?? '').slice(0, 24), amountCents: num(item?.amountCents) })),
  };
  const field = (Array.isArray(raw.field) ? raw.field : [])
    .slice(0, 10)
    .map((item, index) => ({
      id: String(item?.id ?? `p${index + 1}`).slice(0, 16),
      name: String(item?.name ?? '').slice(0, 24),
      stack: num(item?.stack),
      shareCents: num(item?.shareCents),
      chipShare: num(item?.chipShare),
      icmEquity: item?.icmEquity == null ? null : num(item.icmEquity),
    }));
  return {
    mode: raw.mode,
    method: raw.mode === 'B' ? (raw.method === 'icm' ? 'icm' : 'chip') : undefined,
    rebuyToFund: Boolean(raw.rebuyToFund),
    buyInCents: num(raw.buyInCents),
    totalPoolCents: num(raw.totalPoolCents),
    initialPoolCents: num(raw.initialPoolCents),
    rebuyPoolCents: num(raw.rebuyPoolCents),
    championCents: num(raw.championCents),
    secondCents: num(raw.secondCents),
    fundCents: num(raw.fundCents),
    distributableCents: num(raw.distributableCents),
    netSumCents: num(raw.netSumCents),
    stackSum: raw.stackSum == null ? undefined : num(raw.stackSum),
    expectedChips: raw.expectedChips == null ? undefined : num(raw.expectedChips),
    players,
    field,
    transfers,
    generatedAt: raw.generatedAt != null ? String(raw.generatedAt).slice(0, 40) : new Date().toISOString(),
    publishedAt: Number.isFinite(Number(raw.publishedAt)) ? Number(raw.publishedAt) : Date.now(),
  };
}

/**
 * 构建上传云端的房间主状态快照（白名单裁剪：不含 friends / 本机音效 / hostToken）。
 */
export function buildRoomSnapshot(state, opts = {}) {
  if (!state || typeof state !== 'object') throw new Error('buildRoomSnapshot 需要有效的 state');
  const code = normalizeRoomCode(opts.roomCode);
  if (!code) throw new Error('无效的房间码');
  const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const offset = Number.isFinite(Number(opts.serverOffsetMs)) ? Number(opts.serverOffsetMs) : 0;
  const status = opts.status === 'closed' ? 'closed' : 'active';
  const hostMeta = opts.hostMeta && typeof opts.hostMeta === 'object' ? opts.hostMeta : {};
  const joinOpen = status === 'closed' ? false : opts.joinOpen != null ? Boolean(opts.joinOpen) : true;
  const autoLockAfterRebuy = opts.autoLockAfterRebuy != null
    ? Boolean(opts.autoLockAfterRebuy)
    : hostMeta.autoLockAfterRebuy !== false;
  const timerSource = opts.timer && typeof opts.timer === 'object' ? opts.timer : state.timer || {};
  const tIndex = Math.min(Math.max(0, Number.isInteger(Number(timerSource.index)) ? Number(timerSource.index) : 0), BLIND_LEVELS.length - 1);
  const running = Boolean(timerSource.running);
  const remainingRaw = Number(timerSource.remainingMs);
  const remainingMs = Number.isFinite(remainingRaw) ? Math.max(0, remainingRaw) : 0;
  const serverTargetEndMs = running && timerSource.targetEndTime != null
    ? computeServerTargetEndMs(timerSource.targetEndTime, offset)
    : null;
  const serverNowAtPushMs = Math.round(nowMs + offset);
  const seq = Math.max(1, Math.floor(Number(opts.seq ?? hostMeta.seq) || 1));
  const createdAtRaw = opts.createdAt ?? hostMeta.createdAt;
  const createdAt = createdAtRaw != null && Number.isFinite(Number(createdAtRaw)) ? Number(createdAtRaw) : nowMs;
  const closedAt = status === 'closed'
    ? ((opts.closedAt ?? hostMeta.closedAt) != null && Number.isFinite(Number(opts.closedAt ?? hostMeta.closedAt)) ? Number(opts.closedAt ?? hostMeta.closedAt) : nowMs)
    : null;

  const settings = sync_sanitizePublicSettings(state.settings);
  const players = (Array.isArray(state.players) ? state.players : []).slice(0, 10).map(sync_sanitizePlayer);
  const positionsRaw = state.positions && typeof state.positions === 'object' ? state.positions : {};
  const positions = {
    btn: positionsRaw.btn != null ? String(positionsRaw.btn).slice(0, 16) : null,
    sb: positionsRaw.sb != null ? String(positionsRaw.sb).slice(0, 16) : null,
    bb: positionsRaw.bb != null ? String(positionsRaw.bb).slice(0, 16) : null,
  };
  const log = (Array.isArray(state.log) ? state.log : []).slice(0, 20).map((entry) => ({
    message: String(entry?.message ?? '').slice(0, 200),
    type: String(entry?.type ?? 'info').slice(0, 16),
    at: String(entry?.at ?? '').slice(0, 40),
  }));
  const settlement = opts.publishedSettlement !== undefined ? opts.publishedSettlement : state.publishedSettlement;
  const syncMeta = sync_normalizeSyncMeta(opts.syncMeta || state.syncMeta);

  return {
    v: 2,
    type: 'room',
    roomCode: code,
    status,
    joinOpen,
    autoLockAfterRebuy,
    seq,
    hostDeviceId: opts.hostDeviceId != null ? String(opts.hostDeviceId).slice(0, 24) : (hostMeta.hostDeviceId != null ? String(hostMeta.hostDeviceId).slice(0, 24) : null),
    hostTabId: opts.hostTabId != null ? String(opts.hostTabId).slice(0, 24) : (hostMeta.hostTabId != null ? String(hostMeta.hostTabId).slice(0, 24) : null),
    createdAt,
    pushedAtMs: Math.round(nowMs),
    serverNowAtPushMs,
    closedAt,
    tournament: {
      settings,
      players,
      positions,
      finished: Boolean(state.finished),
      championId: state.championId != null ? String(state.championId).slice(0, 16) : null,
      log,
    },
    timer: {
      index: tIndex,
      running,
      remainingMs,
      serverTargetEndMs,
      serverSnapshotAtMs: serverNowAtPushMs,
    },
    publishedSettlement: sync_sanitizeSettlement(settlement),
    syncMeta,
  };
}

/**
 * 清洗来自云端的房间主状态（零信任：白名单字段、数值与数组上限）。
 * 非法负载返回 null；关闭墓碑 status='closed' 也会被保留以便观众端停止轮询。
 */
export function sanitizeRemoteRoomPayload(raw, { expectedRoomCode = null } = {}) {
  let source = raw;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return null;
    }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  if (source.type != null && source.type !== 'room') return null;
  const code = normalizeRoomCode(source.roomCode);
  if (!code) return null;
  const expected = normalizeRoomCode(expectedRoomCode);
  if (expected && code !== expected) return null;
  const status = source.status === 'closed' ? 'closed' : source.status === 'active' ? 'active' : null;
  if (!status) return null;
  const numOr = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  const tournamentRaw = source.tournament && typeof source.tournament === 'object' ? source.tournament : {};
  const players = (Array.isArray(tournamentRaw.players) ? tournamentRaw.players : [])
    .filter((player) => player && typeof player === 'object')
    .slice(0, 10)
    .map(sync_sanitizePlayer);
  const positionsRaw = tournamentRaw.positions && typeof tournamentRaw.positions === 'object' ? tournamentRaw.positions : {};
  const timerRaw = source.timer && typeof source.timer === 'object' ? source.timer : {};
  const syncMeta = sync_normalizeSyncMeta(source.syncMeta);

  return {
    v: 2,
    type: 'room',
    roomCode: code,
    status,
    joinOpen: status === 'closed' ? false : source.joinOpen !== false,
    autoLockAfterRebuy: source.autoLockAfterRebuy !== false,
    seq: Math.max(1, Math.floor(numOr(source.seq, 1))),
    hostDeviceId: source.hostDeviceId != null ? String(source.hostDeviceId).slice(0, 24) : null,
    createdAt: numOr(source.createdAt, 0),
    pushedAtMs: numOr(source.pushedAtMs, 0),
    serverNowAtPushMs: numOr(source.serverNowAtPushMs, 0),
    closedAt: source.closedAt != null && Number.isFinite(Number(source.closedAt)) ? Number(source.closedAt) : null,
    tournament: {
      settings: sync_sanitizePublicSettings(tournamentRaw.settings),
      players,
      positions: {
        btn: positionsRaw.btn != null ? String(positionsRaw.btn).slice(0, 16) : null,
        sb: positionsRaw.sb != null ? String(positionsRaw.sb).slice(0, 16) : null,
        bb: positionsRaw.bb != null ? String(positionsRaw.bb).slice(0, 16) : null,
      },
      finished: Boolean(tournamentRaw.finished),
      championId: tournamentRaw.championId != null ? String(tournamentRaw.championId).slice(0, 16) : null,
      log: (Array.isArray(tournamentRaw.log) ? tournamentRaw.log : []).slice(0, 20).map((entry) => ({
        message: String(entry?.message ?? '').slice(0, 200),
        type: String(entry?.type ?? 'info').slice(0, 16),
        at: String(entry?.at ?? '').slice(0, 40),
      })),
    },
    timer: {
      index: Math.min(Math.max(0, Math.floor(numOr(timerRaw.index, 0))), BLIND_LEVELS.length - 1),
      running: Boolean(timerRaw.running),
      remainingMs: Math.max(0, numOr(timerRaw.remainingMs, 0)),
      serverTargetEndMs: timerRaw.serverTargetEndMs == null || !Number.isFinite(Number(timerRaw.serverTargetEndMs))
        ? null
        : Number(timerRaw.serverTargetEndMs),
      serverSnapshotAtMs: timerRaw.serverSnapshotAtMs == null || !Number.isFinite(Number(timerRaw.serverSnapshotAtMs))
        ? null
        : Number(timerRaw.serverSnapshotAtMs),
    },
    publishedSettlement: sync_sanitizeSettlement(source.publishedSettlement),
    syncMeta,
  };
}

/* ------------------------------------------------------------------ */
/* 运行控制器：网络、轮询、退避与生命周期                                */
/* ------------------------------------------------------------------ */
function sync_buildQuery(endpoint, params) {
  const pairs = Object.entries(params).map(([key, value]) => `${key}=${value}`);
  return `${endpoint}?${pairs.join('&')}`;
}

function sync_getHeaders() {
  return {
    apikey: SYNC_API_KEY,
    Accept: 'application/json',
  };
}

function sync_writeHeaders() {
  return {
    apikey: SYNC_API_KEY,
    'Content-Type': 'application/json',
    Prefer: 'resolution=merge-duplicates,return=minimal',
  };
}

async function sync_request(url, {
  method = 'GET',
  headers = sync_getHeaders(),
  body = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = SYNC_REQUEST_TIMEOUT_MS,
  now = () => Date.now(),
} = {}) {
  const t0 = now();
  let controller = null;
  let timeoutHandle = null;
  if (typeof AbortController === 'function') {
    controller = new AbortController();
    timeoutHandle = setTimeout(() => {
      try { controller.abort(); } catch { /* ignore */ }
    }, timeoutMs);
    if (timeoutHandle && typeof timeoutHandle.unref === 'function') timeoutHandle.unref();
  }
  try {
    if (typeof fetchImpl !== 'function') {
      return { ok: false, status: 0, data: null, dateHeaderMs: null, t0, t1: now(), error: 'fetch-unavailable', timeout: false };
    }
    const response = await fetchImpl(url, {
      method,
      headers,
      body: body == null ? undefined : JSON.stringify(body),
      signal: controller ? controller.signal : undefined,
      cache: 'no-store',
    });
    const t1 = now();
    const dateHeaderRaw = response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('date')
      : null;
    let dateHeaderMs = null;
    if (dateHeaderRaw != null) {
      const parsed = Date.parse(dateHeaderRaw);
      if (Number.isFinite(parsed)) dateHeaderMs = parsed;
    }
    let text = '';
    try {
      text = await response.text();
    } catch {
      text = '';
    }
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        data,
        dateHeaderMs,
        t0,
        t1,
        error: `HTTP ${response.status}`,
        timeout: false,
      };
    }
    return { ok: true, status: response.status, data, dateHeaderMs, t0, t1, error: null, timeout: false };
  } catch (error) {
    const isTimeout = Boolean(error && (error.name === 'AbortError' || /abort/i.test(String(error.message || ''))));
    return {
      ok: false,
      status: 0,
      data: null,
      dateHeaderMs: null,
      t0,
      t1: now(),
      error: isTimeout ? 'timeout' : String(error?.message || error || 'network-error'),
      timeout: isTimeout,
    };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

/**
 * 创建同步控制器（host 或 guest）。
 * 网络、时钟校准、轮询、退避、可见性生命周期都在此收敛；业务状态通过回调与外部交互。
 */
export function createSyncController(opts = {}) {
  const role = opts.role === 'guest' ? 'guest' : opts.role === 'remote' ? 'remote' : 'host';
  const isClientRole = role === 'guest' || role === 'remote';
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  let roomCode = normalizeRoomCode(opts.roomCode);
  let running = false;
  let destroyed = false;
  let visible = typeof document !== 'undefined' ? !document.hidden : true;
  let online = typeof navigator !== 'undefined' && navigator.onLine === false ? false : true;

  let clockOffsetMs = Number.isFinite(Number(opts.initialOffsetMs)) ? Number(opts.initialOffsetMs) : null;
  let clockCalibrated = clockOffsetMs != null;

  const hostDeviceId = opts.hostDeviceId || `hd${sync_randomChars(9)}`;
  const hostTabId = opts.hostTabId || `ht${sync_randomChars(7)}`;
  let hostMeta = {
    seq: 1,
    joinOpen: true,
    autoLockAfterRebuy: true,
    createdAt: now(),
    status: 'active',
    closedAt: null,
    autoLockTriggered: false,
    ...(opts.initialHostMeta && typeof opts.initialHostMeta === 'object' ? opts.initialHostMeta : {}),
  };
  let hostMetaStore = opts.getHostMeta ? opts.getHostMeta() : null;
  if (hostMetaStore && typeof hostMetaStore === 'object') hostMeta = { ...hostMeta, ...hostMetaStore };
  let joinPollFailures = 0;
  let cmdPollFailures = 0;
  let cmdPolling = false;
  let pushFailures = 0;
  let guestFailures = 0;
  let pushing = false;
  let pushQueued = false;
  let suspended = false;
  let closed = false;

  let status = {
    role,
    connected: false,
    state: 'idle',
    lastSyncAt: null,
    lastPushAt: null,
    lastError: null,
    retryDelayMs: 0,
    offsetMs: clockOffsetMs,
    joinOpen: hostMeta.joinOpen,
    suspended: false,
    closed: false,
  };

  const timers = {
    pushDebounce: null,
    pushRetry: null,
    heartbeat: null,
    joinPoll: null,
    cmdPoll: null,
    guestPoll: null,
    guestRetry: null,
    joinRetry: null,
    cmdRetry: null,
    fastPoll1: null,
    fastPoll2: null,
    watchdog: null,
  };

  function setTimer(name, fn, delay) {
    if (timers[name]) clearTimeout(timers[name]);
    timers[name] = setTimeout(() => {
      timers[name] = null;
      try { fn(); } catch (error) { if (typeof console !== 'undefined') console.error(error); }
    }, delay);
    if (timers[name] && typeof timers[name].unref === 'function') timers[name].unref();
    return timers[name];
  }

  function clearTimer(name) {
    if (timers[name]) {
      clearTimeout(timers[name]);
      timers[name] = null;
    }
  }

  function emitStatus(patch = {}) {
    status = { ...status, ...patch, offsetMs: clockOffsetMs, joinOpen: hostMeta.joinOpen, suspended, closed };
    if (typeof opts.onStatus === 'function') {
      try { opts.onStatus({ ...status }); } catch { /* ignore */ }
    }
  }

  function tryCalibrate(result) {
    if (!result || result.dateHeaderMs == null) return;
    const sample = computeClockSample({
      dateHeaderMs: result.dateHeaderMs,
      t0: result.t0,
      t1: result.t1,
      calibrated: clockCalibrated,
    });
    if (!sample.ok) return;
    const next = mergeClockOffset(clockOffsetMs, sample.offsetMs);
    if (Number.isFinite(next)) {
      clockOffsetMs = next;
      clockCalibrated = true;
      status.offsetMs = clockOffsetMs;
    }
  }

  function hostRowUrl(rowId) {
    return sync_buildQuery(SYNC_ENDPOINT, {
      room_id: `eq.${encodeURIComponent(rowId)}`,
      select: 'room_id,payload,updated_at',
      limit: '1',
    });
  }

  function hostJoinUrl() {
    return sync_buildQuery(SYNC_ENDPOINT, {
      room_id: `like.${encodeURIComponent(buildJoinPrefixFilter(roomCode))}`,
      select: 'room_id,payload,updated_at',
      limit: '50',
    });
  }

  function hostCmdUrl() {
    return sync_buildQuery(SYNC_ENDPOINT, {
      room_id: `like.${encodeURIComponent(buildCmdPrefixFilter(roomCode))}`,
      select: 'room_id,payload,updated_at',
      limit: '50',
    });
  }

  async function upsertRow(rowId, payload) {
    const url = sync_buildQuery(SYNC_ENDPOINT, { on_conflict: 'room_id' });
    const result = await sync_request(url, {
      method: 'POST',
      headers: sync_writeHeaders(),
      body: {
        room_id: rowId,
        payload,
        updated_at: new Date(now()).toISOString(),
      },
      fetchImpl,
      now,
    });
    tryCalibrate(result);
    return result;
  }

  /* ---------------- host：开房 / 推送 / 拉取报名 ---------------- */
  function sync_getHostState() {
    return typeof opts.getState === 'function' ? opts.getState() : null;
  }

  function sync_getLiveTimer() {
    if (typeof opts.getLiveTimer === 'function') {
      try {
        const live = opts.getLiveTimer();
        if (live && typeof live === 'object') return live;
      } catch { /* fallback */ }
    }
    const state = sync_getHostState();
    return state ? state.timer : null;
  }

  function sync_getSyncMeta() {
    if (typeof opts.getSyncMeta === 'function') {
      try { return sync_normalizeSyncMeta(opts.getSyncMeta()); } catch { /* fallback */ }
    }
    return sync_normalizeSyncMeta(null);
  }

  function sync_persistHostMeta(patch = {}) {
    hostMeta = { ...hostMeta, ...patch };
    if (typeof opts.setHostMeta === 'function') {
      try { opts.setHostMeta({ ...hostMeta, hostDeviceId, hostTabId }); } catch { /* ignore */ }
    }
    status.joinOpen = hostMeta.joinOpen;
  }

  function maybeAutoLock() {
    if (role !== 'host' || closed || hostMeta.status === 'closed') return false;
    if (!hostMeta.autoLockAfterRebuy || !hostMeta.joinOpen || hostMeta.autoLockTriggered) return false;
    const state = sync_getHostState();
    if (!state) return false;
    const index = Number(state.timer?.index ?? 0);
    if (state.finished || index >= 4) {
      sync_persistHostMeta({ joinOpen: false, autoLockTriggered: true });
      emitStatus({ state: 'active' });
      if (typeof opts.onAutoLock === 'function') {
        try { opts.onAutoLock(); } catch { /* ignore */ }
      }
      return true;
    }
    return false;
  }

  function buildCurrentSnapshot() {
    const state = sync_getHostState();
    if (!state) return null;
    const liveTimer = sync_getLiveTimer();
    const seq = Math.max(1, Math.floor(Number(hostMeta.seq) || 1) + 1);
    sync_persistHostMeta({ seq });
    return buildRoomSnapshot(state, {
      roomCode,
      seq,
      hostDeviceId,
      hostTabId,
      createdAt: hostMeta.createdAt,
      joinOpen: hostMeta.joinOpen,
      autoLockAfterRebuy: hostMeta.autoLockAfterRebuy,
      status: hostMeta.status,
      closedAt: hostMeta.closedAt,
      nowMs: now(),
      serverOffsetMs: clockOffsetMs || 0,
      timer: liveTimer,
      syncMeta: sync_getSyncMeta(),
      publishedSettlement: state.publishedSettlement,
    });
  }

  async function hostPushNow() {
    if (role !== 'host' || !running || suspended || closed || !roomCode) return { ok: false, skipped: true };
    if (pushing) {
      pushQueued = true;
      return { ok: false, queued: true };
    }
    pushing = true;
    pushQueued = false;
    let result = { ok: false };
    try {
      maybeAutoLock();
      const snapshot = buildCurrentSnapshot();
      if (!snapshot) return { ok: false, error: 'no-state' };
      result = await upsertRow(buildRoomRowId(roomCode), snapshot);
      if (result.ok) {
        pushFailures = 0;
        emitStatus({
          connected: true,
          state: suspended ? 'suspended' : closed ? 'closed' : 'active',
          lastPushAt: now(),
          lastError: null,
          retryDelayMs: 0,
        });
      } else {
        pushFailures += 1;
        const delay = Math.min(12000, 3000 * 2 ** (pushFailures - 1));
        emitStatus({ connected: false, state: 'retrying', lastError: result.error || 'push-failed', retryDelayMs: delay });
        scheduleHostPushRetry(delay);
        if (typeof opts.onError === 'function') {
          try { opts.onError(result.error || 'push-failed'); } catch { /* ignore */ }
        }
      }
    } finally {
      pushing = false;
      if (pushQueued && running && !suspended && !closed) {
        pushQueued = false;
        scheduleHostPush(0);
      }
    }
    return result;
  }

  function scheduleHostPushRetry(delay) {
    if (role !== 'host' || !running || suspended || closed) return;
    if (timers.pushRetry) return;
    setTimer('pushRetry', () => {
      hostPushNow();
    }, delay);
  }

  function scheduleHostPush(delay = 300) {
    if (role !== 'host' || !running || suspended || closed || !roomCode) return;
    if (visible === false) return;
    maybeAutoLock();
    if (timers.pushDebounce && delay > 0) return;
    setTimer('pushDebounce', () => {
      hostPushNow();
    }, Math.max(0, delay));
  }

  function scheduleHostHeartbeat() {
    clearTimer('heartbeat');
    if (role !== 'host' || !running || suspended || closed) return;
    setTimer('heartbeat', () => {
      if (!running || suspended || closed || visible === false) {
        scheduleHostHeartbeat();
        return;
      }
      const live = sync_getLiveTimer();
      if (live && live.running) hostPushNow();
      scheduleHostHeartbeat();
    }, 25000);
  }

  function hostProcessJoinRows(rows) {
    const state = sync_getHostState();
    if (!state) return;
    const result = reconcileJoinRequests({
      state,
      syncMeta: sync_getSyncMeta(),
      joinRows: Array.isArray(rows) ? rows : [],
      roomCode,
      nowMs: now(),
      joinOpen: hostMeta.joinOpen,
      maxPlayers: state.settings?.maxPlayers,
    });
    if (!result.changed) return;
    if (result.stateChanged && typeof opts.applyReconciledState === 'function') {
      try { opts.applyReconciledState(result.state); } catch { /* ignore */ }
    }
    if (result.metaChanged && typeof opts.setSyncMeta === 'function') {
      try { opts.setSyncMeta(result.syncMeta); } catch { /* ignore */ }
    }
    if (typeof opts.onJoinDecisions === 'function') {
      try { opts.onJoinDecisions(result.decisions); } catch { /* ignore */ }
    }
    hostPushNow();
  }

  async function hostPollJoins() {
    if (role !== 'host' || !running || suspended || closed || !roomCode) return;
    if (!visible || !online) {
      scheduleHostJoinPoll();
      return;
    }
    maybeAutoLock();
    const result = await sync_request(hostJoinUrl(), { fetchImpl, now });
    if (!running || suspended || closed) return;
    tryCalibrate(result);
    if (result.ok) {
      joinPollFailures = 0;
      const rows = Array.isArray(result.data) ? result.data : [];
      hostProcessJoinRows(rows);
      emitStatus({ connected: true, lastSyncAt: now(), lastError: null, retryDelayMs: 0 });
    } else {
      joinPollFailures += 1;
      emitStatus({
        connected: false,
        state: 'retrying',
        lastError: result.error || 'join-poll-failed',
        retryDelayMs: Math.min(12000, 3000 * 2 ** (joinPollFailures - 1)),
      });
    }
    scheduleHostJoinPoll();
  }

  function hostJoinPollDelay() {
    const state = sync_getHostState();
    if (joinPollFailures > 0) return Math.min(12000, 3000 * 2 ** (joinPollFailures - 1));
    if (state?.finished) return 0;
    if (hostMeta.joinOpen) return 2500;
    return 10000;
  }

  function scheduleHostJoinPoll() {
    clearTimer('joinPoll');
    if (role !== 'host' || !running || suspended || closed || !roomCode) return;
    const delay = hostJoinPollDelay();
    if (!delay) return;
    setTimer('joinPoll', () => { hostPollJoins(); }, delay);
  }

  function hostCmdPollDelay() {
    if (cmdPollFailures > 0) return Math.min(12000, 3000 * 2 ** (cmdPollFailures - 1));
    return HOST_CMD_POLL_INTERVAL_MS;
  }

  function scheduleHostCmdPoll() {
    clearTimer('cmdPoll');
    if (role !== 'host' || !running || suspended || closed || !roomCode) return;
    if (!visible || !online) return;
    setTimer('cmdPoll', () => { hostPollCommands(); }, hostCmdPollDelay());
  }

  async function hostPollCommands() {
    if (role !== 'host' || !running || suspended || closed || !roomCode) return;
    if (cmdPolling) return;
    cmdPolling = true;
    try {
      clearTimer('cmdPoll');
      if (!visible || !online) {
        scheduleHostCmdPoll();
        return;
      }
      const result = await sync_request(hostCmdUrl(), { fetchImpl, now });
      if (!running || suspended || closed) return;
      tryCalibrate(result);
      if (result.ok) {
        cmdPollFailures = 0;
        const rows = Array.isArray(result.data) ? result.data : [];
        const secret = typeof opts.getRemoteSecret === 'function' ? opts.getRemoteSecret() : '';
        const reconciled = reconcileRemoteCommands({
          cmdRows: rows,
          syncMeta: sync_getSyncMeta(),
          roomCode,
          remoteSecret: secret,
          nowMs: now(),
          hostOffsetMs: Number.isFinite(clockOffsetMs) ? clockOffsetMs : null,
          executeCommand: typeof opts.executeRemoteCommand === 'function' ? opts.executeRemoteCommand : null,
        });
        if (reconciled.changed) {
          if (typeof opts.setSyncMeta === 'function') {
            try { opts.setSyncMeta(reconciled.syncMeta); } catch { /* ignore */ }
          }
          if (reconciled.presenceUpdated && typeof opts.onRemotePresence === 'function') {
            try { opts.onRemotePresence(reconciled.syncMeta, reconciled); } catch { /* ignore */ }
          }
          hostPushNow();
        }
        if (typeof opts.onCommandsProcessed === 'function') {
          try { opts.onCommandsProcessed(reconciled); } catch { /* ignore */ }
        }
      } else {
        cmdPollFailures += 1;
        emitStatus({
          connected: false,
          state: 'retrying',
          lastError: result.error || 'cmd-poll-failed',
          retryDelayMs: Math.min(12000, 3000 * 2 ** (cmdPollFailures - 1)),
        });
      }
      scheduleHostCmdPoll();
    } finally {
      cmdPolling = false;
    }
  }

  async function claimRoom(maxAttempts = 5) {
    if (role !== 'host') return { ok: false, error: '仅局主可开房' };
    let lastError = null;
    for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt += 1) {
      const candidate = generateRoomCode();
      const result = await sync_request(hostRowUrl(buildRoomRowId(candidate)), { fetchImpl, now });
      if (!result.ok) {
        lastError = result.error || 'network-error';
        return { ok: false, error: lastError };
      }
      tryCalibrate(result);
      const rows = Array.isArray(result.data) ? result.data : [];
      const existing = rows[0] || null;
      let occupied = false;
      if (existing) {
        const payload = existing.payload && typeof existing.payload === 'object' ? existing.payload : {};
        const updatedMs = typeof existing.updated_at === 'number' ? existing.updated_at : Date.parse(String(existing.updated_at || ''));
        const expired = Number.isFinite(updatedMs) && now() - updatedMs > SYNC_ROOM_TTL_MS;
        if (payload.status !== 'closed' && !expired) occupied = true;
      }
      if (!occupied) {
        roomCode = candidate;
        sync_persistHostMeta({
          seq: 1,
          joinOpen: true,
          autoLockAfterRebuy: true,
          autoLockTriggered: false,
          createdAt: now(),
          status: 'active',
          closedAt: null,
        });
        emitStatus({ state: 'active', connected: true, lastError: null });
        return { ok: true, roomCode, offsetMs: clockOffsetMs };
      }
    }
    return { ok: false, error: lastError || '房间码生成冲突，请重试' };
  }

  async function hostCloseRoom() {
    if (role !== 'host') return { ok: false, error: '仅局主可关房' };
    if (!roomCode) return { ok: false, error: '尚未开启房间' };
    const seq = Math.max(1, Math.floor(Number(hostMeta.seq) || 1) + 1);
    sync_persistHostMeta({ status: 'closed', joinOpen: false, closedAt: now(), seq });
    const state = sync_getHostState();
    const snapshot = state
      ? buildRoomSnapshot(state, {
        roomCode,
        seq,
        hostDeviceId,
        hostTabId,
        createdAt: hostMeta.createdAt,
        joinOpen: false,
        autoLockAfterRebuy: hostMeta.autoLockAfterRebuy,
        status: 'closed',
        closedAt: hostMeta.closedAt,
        nowMs: now(),
        serverOffsetMs: clockOffsetMs || 0,
        timer: sync_getLiveTimer(),
        syncMeta: sync_getSyncMeta(),
        publishedSettlement: state.publishedSettlement,
      })
      : { v: 2, type: 'room', roomCode, status: 'closed', joinOpen: false, seq, closedAt: hostMeta.closedAt };
    const result = await upsertRow(buildRoomRowId(roomCode), snapshot);
    closed = true;
    stop();
    return result.ok ? { ok: true } : { ok: false, error: result.error || 'close-failed' };
  }

  function hostSetJoinOpen(open) {
    if (role !== 'host' || hostMeta.status === 'closed') return;
    sync_persistHostMeta({ joinOpen: Boolean(open) });
    emitStatus({ state: 'active' });
    if (open) clearTimer('joinPoll');
    scheduleHostPush(0);
    scheduleHostJoinPoll();
  }

  function hostResetForNewGame({ skipPush = false } = {}) {
    if (role !== 'host' || closed) return;
    sync_persistHostMeta({ joinOpen: true, autoLockTriggered: false, autoLockAfterRebuy: true });
    emitStatus({ state: 'active' });
    clearTimer('joinPoll');
    if (!skipPush) scheduleHostPush(0);
    scheduleHostJoinPoll();
  }

  function hostKickFold(meta, clientId) {
    const normalized = sync_normalizeSyncMeta(meta);
    if (!isValidClientId(clientId)) return normalized;
    const lastSeq = Number(normalized.processedJoins[clientId]?.lastSeq) || 0;
    normalized.kickedClients[clientId] = {
      minJoinSeq: lastSeq + 1,
      kickedAt: now(),
      reason: 'kicked',
    };
    return normalized;
  }

  /* ---------------- guest：轮询主状态 / 提交报名行 ---------------- */
  let pendingJoin = null;
  let joinSending = false;
  let joinFailures = 0;
  let lastPayload = null;
  let lastRoomReceivedAtMs = null;
  let lastRoomPushedAtMs = null;
  let cmdOutbox = [];
  let localCmdSeq = 0;
  let remoteProcessedSeq = 0;
  let cmdSending = false;
  let cmdFlushDirty = false;
  let cmdFailures = 0;
  let cmdSendPromise = null;
  let fastPollTargetSeq = 0;

  function guestRowUrl() {
    return hostRowUrl(buildRoomRowId(roomCode));
  }

  function guestEmitPayload(data) {
    const rows = Array.isArray(data) ? data : [];
    const row = rows[0] || null;
    if (!row || !row.payload) return { ok: false, empty: true };
    const payload = sanitizeRemoteRoomPayload(row.payload, { expectedRoomCode: roomCode });
    if (!payload) return { ok: false, invalid: true };
    lastPayload = payload;
    lastRoomReceivedAtMs = now();
    lastRoomPushedAtMs = Number.isFinite(Number(payload.pushedAtMs)) && Number(payload.pushedAtMs) > 0
      ? Number(payload.pushedAtMs)
      : lastRoomReceivedAtMs;
    if (role === 'remote') {
      const processed = Number(payload.syncMeta?.processedCmds?.[opts.clientId]?.lastSeq) || 0;
      if (processed > 0) syncRemoteAckWatermark(processed);
    }
    if (typeof opts.onRoomPayload === 'function') {
      try { opts.onRoomPayload(payload); } catch { /* ignore */ }
    }
    return { ok: true, payload };
  }

  async function guestPollNow() {
    if (!isClientRole || !running || destroyed || closed || !roomCode) return;
    clearTimer('guestPoll');
    if (!visible || !online) {
      scheduleGuestPoll();
      return;
    }
    const result = await sync_request(guestRowUrl(), { fetchImpl, now });
    if (!running || destroyed) return;
    tryCalibrate(result);
    if (result.ok) {
      const emitted = guestEmitPayload(result.data);
      if (destroyed || !running) return;
      if (emitted.ok) {
        guestFailures = 0;
        if (emitted.payload.status === 'closed') {
          closed = true;
          emitStatus({ connected: true, state: 'closed', lastSyncAt: now(), lastError: null, retryDelayMs: 0, closed: true });
          clearTimer('guestPoll');
          clearTimer('guestRetry');
          clearTimer('fastPoll1');
          clearTimer('fastPoll2');
          return;
        }
        emitStatus({ connected: true, state: 'active', lastSyncAt: now(), lastError: null, retryDelayMs: 0 });
        scheduleGuestPoll();
        return;
      }
      emitStatus({
        connected: true,
        state: 'waiting',
        lastSyncAt: now(),
        lastError: emitted.empty ? '等待局主推送房间数据' : '房间数据格式异常',
        retryDelayMs: role === 'remote' ? REMOTE_POLL_INTERVAL_MS : 3000,
      });
      scheduleGuestPoll(role === 'remote' ? REMOTE_POLL_INTERVAL_MS : 3000);
      return;
    }
    guestFailures += 1;
    const delay = Math.min(12000, 3000 * 2 ** (guestFailures - 1));
    emitStatus({ connected: false, state: 'retrying', lastError: result.error || 'poll-failed', retryDelayMs: delay });
    scheduleGuestPoll(delay);
  }

  function scheduleGuestPoll(delayMs = null) {
    clearTimer('guestPoll');
    if (!isClientRole || !running || destroyed || closed) return;
    if (!visible || !online) return;
    const delay = Number.isFinite(delayMs)
      ? delayMs
      : guestFailures > 0
        ? Math.min(12000, 3000 * 2 ** (guestFailures - 1))
        : role === 'remote'
          ? REMOTE_POLL_INTERVAL_MS
          : 3000;
    setTimer('guestPoll', () => { guestPollNow(); }, delay);
  }

  function scheduleGuestJoinRetry(delay) {
    if (role !== 'guest' || !running || destroyed || !pendingJoin) return;
    if (timers.joinRetry) return;
    setTimer('joinRetry', () => {
      sendPendingJoin();
    }, delay);
  }

  async function sendPendingJoin() {
    if (role !== 'guest' || !pendingJoin || joinSending || !roomCode) return { ok: false, error: 'no-join' };
    joinSending = true;
    const payload = pendingJoin;
    try {
      const rowId = buildJoinRowId(roomCode, payload.clientId);
      const result = await upsertRow(rowId, payload);
      if (result.ok) {
        if (pendingJoin === payload) pendingJoin = null;
        joinFailures = 0;
        emitStatus({ connected: true, lastError: null, retryDelayMs: 0, lastPushAt: now() });
        if (typeof opts.onJoinSubmitted === 'function') {
          try { opts.onJoinSubmitted(payload); } catch { /* ignore */ }
        }
        return { ok: true };
      }
      joinFailures += 1;
      const delay = Math.min(12000, 3000 * 2 ** (joinFailures - 1));
      emitStatus({ connected: false, state: 'retrying', lastError: result.error || 'join-failed', retryDelayMs: delay });
      scheduleGuestJoinRetry(delay);
      return { ok: false, error: result.error || 'join-failed', retryDelayMs: delay };
    } finally {
      joinSending = false;
    }
  }

  function submitJoin({ nickname, joinSeq } = {}) {
    if (role !== 'guest' || !roomCode) return Promise.resolve({ ok: false, error: '尚未进入房间' });
    if (closed) return Promise.resolve({ ok: false, error: '房间已关闭' });
    const clean = sanitizeNickname(nickname);
    if (!clean) return Promise.resolve({ ok: false, error: '请输入 1-12 字昵称' });
    const seq = Math.max(1, Math.floor(Number(joinSeq) || 1));
    const payload = {
      v: 2,
      type: 'join',
      roomCode,
      clientId: opts.clientId,
      nickname: clean,
      joinSeq: seq,
      requestedAt: now(),
    };
    pendingJoin = payload;
    joinFailures = 0;
    clearTimer('joinRetry');
    return sendPendingJoin();
  }

  /* ---------------- remote：串行滚动指令队列与心跳看门狗 ---------------- */
  function remoteScheduleFastPolls(targetSeq) {
    fastPollTargetSeq = Math.max(0, Math.floor(Number(targetSeq) || 0));
    clearTimer('fastPoll1');
    clearTimer('fastPoll2');
    setTimer('fastPoll1', () => {
      guestPollNow();
    }, 500);
    setTimer('fastPoll2', () => {
      if (fastPollTargetSeq > 0 && remoteProcessedSeq >= fastPollTargetSeq) return;
      guestPollNow();
    }, 1400);
  }

  function syncRemoteAckWatermark(processedSeq) {
    const seq = Math.max(0, Math.floor(Number(processedSeq) || 0));
    if (seq > remoteProcessedSeq) remoteProcessedSeq = seq;
    if (cmdOutbox.length) {
      cmdOutbox = cmdOutbox.filter((item) => Number(item.seq) > remoteProcessedSeq);
    }
    if (fastPollTargetSeq > 0 && remoteProcessedSeq >= fastPollTargetSeq) {
      clearTimer('fastPoll2');
    }
    return cmdOutbox.length;
  }

  async function flushRemoteCommands() {
    if (role !== 'remote' || !running || destroyed || closed || !roomCode) {
      return { ok: false, error: 'not-ready' };
    }
    if (cmdSending) {
      cmdFlushDirty = true;
      return cmdSendPromise || Promise.resolve({ ok: false, queued: true });
    }
    if (!cmdOutbox.length) return { ok: true, skipped: true };
    clearTimer('cmdRetry');
    cmdSending = true;
    cmdFlushDirty = false;
    const snapshot = cmdOutbox.map((item) => sync_clone(item));
    const targetSeq = snapshot.reduce((max, item) => Math.max(max, Number(item.seq) || 0), 0);
    const payload = {
      v: 3,
      type: 'cmd',
      roomCode,
      clientId: opts.clientId,
      auth: normalizeRemoteSecret(
        typeof opts.getRemoteSecret === 'function' ? opts.getRemoteSecret() : opts.remoteSecret,
      ),
      deviceLabel: typeof opts.deviceLabel === 'string' && opts.deviceLabel
        ? opts.deviceLabel.slice(0, 24)
        : '局主手机',
      updatedAt: now(),
      cmds: snapshot,
    };
    let result = { ok: false };
    try {
      const rowId = buildCmdRowId(roomCode, opts.clientId);
      result = await upsertRow(rowId, payload);
      if (result && result.ok) {
        cmdFailures = 0;
        clearTimer('cmdRetry');
        emitStatus({
          connected: true,
          state: closed ? 'closed' : 'active',
          lastError: null,
          retryDelayMs: 0,
          lastPushAt: now(),
        });
        remoteScheduleFastPolls(targetSeq);
        if (typeof opts.onCommandSent === 'function') {
          try { opts.onCommandSent(snapshot); } catch { /* ignore */ }
        }
      } else {
        cmdFailures += 1;
        const delay = Math.min(12000, 3000 * 2 ** (cmdFailures - 1));
        emitStatus({
          connected: false,
          state: 'retrying',
          lastError: (result && result.error) || 'cmd-push-failed',
          retryDelayMs: delay,
        });
        setTimer('cmdRetry', () => { flushRemoteCommands(); }, delay);
      }
    } catch (error) {
      cmdFailures += 1;
      const delay = Math.min(12000, 3000 * 2 ** (cmdFailures - 1));
      emitStatus({
        connected: false,
        state: 'retrying',
        lastError: String(error && error.message ? error.message : error || 'cmd-push-failed'),
        retryDelayMs: delay,
      });
      setTimer('cmdRetry', () => { flushRemoteCommands(); }, delay);
      result = { ok: false, error: String(error && error.message ? error.message : error || 'cmd-push-failed') };
    } finally {
      cmdSending = false;
      if (cmdFlushDirty && cmdOutbox.length > 0 && running && !destroyed && !closed) {
        cmdFlushDirty = false;
        flushRemoteCommands();
      }
    }
    return {
      ok: Boolean(result && result.ok),
      error: result && result.error ? result.error : null,
      seq: targetSeq,
    };
  }

  function remoteSendCommand(type, payload = {}) {
    if (role !== 'remote' || !roomCode || closed) {
      return Promise.resolve({ ok: false, error: 'not-ready' });
    }
    if (typeof type !== 'string' || !type) {
      return Promise.resolve({ ok: false, error: 'invalid-type' });
    }
    const base = Math.max(localCmdSeq, remoteProcessedSeq);
    const seq = base + 1;
    localCmdSeq = seq;
    const t = now();
    const offset = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
    const hostSentAtMs = lastRoomPushedAtMs != null && lastRoomReceivedAtMs != null
      ? Math.round(lastRoomPushedAtMs + (t - lastRoomReceivedAtMs))
      : null;
    const cmd = {
      seq,
      type,
      payload: payload && typeof payload === 'object' ? sync_clone(payload) : {},
      sentAt: t,
      serverSentAtMs: Math.round(t + offset),
      hostSentAtMs,
    };
    cmdOutbox.push(cmd);
    if (cmdOutbox.length > REMOTE_CMD_QUEUE_LIMIT) {
      cmdOutbox = cmdOutbox.slice(-REMOTE_CMD_QUEUE_LIMIT);
    }
    const promise = flushRemoteCommands();
    if (promise && typeof promise.then === 'function') {
      cmdSendPromise = promise;
      const clear = () => { if (cmdSendPromise === promise) cmdSendPromise = null; };
      promise.then(clear, clear);
    }
    return promise;
  }

  function remoteGetPendingCommands() {
    return cmdOutbox.map((item) => sync_clone(item));
  }

  function remoteGetStaleInfo() {
    if (role !== 'remote') {
      return { stale: false, pendingCount: 0, oldestAgeMs: 0, pendingTimedOut: false, hostStale: false };
    }
    const tNow = now();
    if (closed) {
      return { stale: false, pendingCount: cmdOutbox.length, oldestAgeMs: 0, pendingTimedOut: false, hostStale: false };
    }
    const oldest = cmdOutbox.length ? cmdOutbox[0] : null;
    const oldestAgeMs = oldest ? Math.max(0, tNow - Number(oldest.sentAt || tNow)) : 0;
    const pendingTimedOut = Boolean(oldest && oldestAgeMs > REMOTE_CMD_TIMEOUT_MS);
    let hostStale = false;
    if (lastPayload && lastPayload.status !== 'closed' && lastPayload.timer && lastPayload.timer.running) {
      const offset = Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
      const remoteServerNow = tNow + offset;
      const snapAt = Number(lastPayload.timer.serverSnapshotAtMs);
      if (Number.isFinite(snapAt) && snapAt > 0 && remoteServerNow - snapAt > REMOTE_HOST_STALE_MS) {
        hostStale = true;
      }
    }
    return {
      stale: pendingTimedOut || hostStale,
      pendingCount: cmdOutbox.length,
      oldestAgeMs,
      pendingTimedOut,
      hostStale,
    };
  }

  function scheduleRemoteWatchdog() {
    clearTimer('watchdog');
    if (role !== 'remote' || !running || destroyed) return;
    setTimer('watchdog', () => {
      if (!running || destroyed) return;
      const info = remoteGetStaleInfo();
      if (typeof opts.onHostUnresponsive === 'function') {
        try { opts.onHostUnresponsive(info); } catch { /* ignore */ }
      }
      scheduleRemoteWatchdog();
    }, 1000);
  }

  /* ---------------- 生命周期 ---------------- */
  function onVisibilityChange() {
    visible = !document.hidden;
    if (!running) return;
    if (!visible) {
      clearTimer('guestPoll');
      clearTimer('guestRetry');
      clearTimer('pushDebounce');
      clearTimer('pushRetry');
      clearTimer('joinPoll');
      clearTimer('cmdPoll');
      clearTimer('heartbeat');
      clearTimer('cmdRetry');
      clearTimer('fastPoll1');
      clearTimer('fastPoll2');
      emitStatus({ state: 'paused' });
      return;
    }
    if (isClientRole) {
      guestFailures = 0;
      if (role === 'remote' && cmdOutbox.length > 0 && !cmdSending) flushRemoteCommands();
      guestPollNow();
      if (role === 'remote') scheduleRemoteWatchdog();
    } else {
      joinPollFailures = 0;
      cmdPollFailures = 0;
      hostPushNow();
      hostPollJoins();
      scheduleHostHeartbeat();
      scheduleHostCmdPoll();
      hostPollCommands();
    }
  }

  function onOnline() {
    online = true;
    if (!running) return;
    if (isClientRole) {
      guestFailures = 0;
      if (role === 'guest' && pendingJoin) sendPendingJoin();
      if (role === 'remote' && cmdOutbox.length > 0 && !cmdSending) flushRemoteCommands();
      guestPollNow();
    } else {
      joinPollFailures = 0;
      cmdPollFailures = 0;
      pushFailures = 0;
      hostPushNow();
      hostPollJoins();
      scheduleHostCmdPoll();
      hostPollCommands();
    }
  }

  function onOffline() {
    online = false;
    if (!running) return;
    emitStatus({ connected: false, state: 'offline', lastError: '网络已断开，恢复后自动重连' });
  }

  function onStorage(event) {
    if (role !== 'host' || !event || event.key !== sync_HOST_TAB_KEY || !event.newValue) return;
    try {
      const data = JSON.parse(event.newValue);
      if (data && data.roomCode === roomCode && data.tabId && data.tabId !== hostTabId) {
        suspended = true;
        clearTimer('pushDebounce');
        clearTimer('pushRetry');
        clearTimer('heartbeat');
        clearTimer('joinPoll');
        clearTimer('cmdPoll');
        emitStatus({ state: 'suspended', lastError: '检测到另一标签页接管控场，本页已暂停同步', suspended: true });
      }
    } catch {
      /* ignore */
    }
  }

  function claimHostTab() {
    if (role !== 'host' || typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(sync_HOST_TAB_KEY, JSON.stringify({ roomCode, tabId: hostTabId, at: now() }));
    } catch {
      /* ignore */
    }
  }

  function start() {
    if (running || destroyed || !roomCode) return;
    running = true;
    emitStatus({ state: 'active', connected: Boolean(clockCalibrated) });
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      window.addEventListener('storage', onStorage);
    }
    if (role === 'host') {
      claimHostTab();
      hostPushNow();
      scheduleHostJoinPoll();
      scheduleHostHeartbeat();
      hostPollCommands();
      if (typeof opts.onStarted === 'function') {
        try { opts.onStarted(); } catch { /* ignore */ }
      }
    } else {
      guestPollNow();
      if (role === 'remote') scheduleRemoteWatchdog();
    }
  }

  function stop() {
    running = false;
    for (const name of Object.keys(timers)) clearTimer(name);
    if (typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('storage', onStorage);
    }
    emitStatus({ state: closed ? 'closed' : 'stopped' });
  }

  function destroy() {
    stop();
    destroyed = true;
  }

  return {
    role,
    getRoomCode: () => roomCode,
    getHostDeviceId: () => hostDeviceId,
    getHostTabId: () => hostTabId,
    getClockOffset: () => clockOffsetMs,
    getStatus: () => ({ ...status }),
    getHostMeta: () => ({ ...hostMeta, hostDeviceId, hostTabId }),
    getPendingJoin: () => pendingJoin,
    start,
    stop,
    destroy,
    claimRoom,
    closeRoom: hostCloseRoom,
    setJoinOpen: hostSetJoinOpen,
    resetForNewGame: hostResetForNewGame,
    schedulePush: scheduleHostPush,
    pushNow: hostPushNow,
    pollJoinsNow: hostPollJoins,
    pollCommandsNow: hostPollCommands,
    pollNow: () => (isClientRole ? guestPollNow() : hostPollJoins()),
    submitJoin,
    kickFold: hostKickFold,
    sendCommand: remoteSendCommand,
    flushRemoteCommands,
    syncRemoteAckWatermark,
    getPendingCommands: remoteGetPendingCommands,
    getStaleInfo: remoteGetStaleInfo,
    getLocalCmdSeq: () => localCmdSeq,
    getRemoteProcessedSeq: () => remoteProcessedSeq,
    getLastPayload: () => lastPayload,
    getLastRoomPushedAtMs: () => lastRoomPushedAtMs,
    getLastRoomReceivedAtMs: () => lastRoomReceivedAtMs,
    _internals: {
      hostJoinUrl,
      hostCmdUrl,
      hostRowUrl,
      guestRowUrl,
      upsertRow,
      tryCalibrate,
      sync_request,
    },
  };
}

/** 便于页面构造二维码链接。 */
export function buildRoomUrl(roomCode, baseUrl = ONLINE_APP_URL) {
  const code = normalizeRoomCode(roomCode);
  if (!code) return baseUrl;
  const base = String(baseUrl || ONLINE_APP_URL);
  return `${base}${base.includes('?') ? '&' : '?'}room=${code}`;
}
