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

/* ------------------------------------------------------------------ */
/* DOM 快捷访问                                                          */
/* ------------------------------------------------------------------ */
const qs = (selector) => document.querySelector(selector);

const el = {
  tournamentName: qs('#tournamentName'),
  topMeta: qs('#topMeta'),
  statusPill: qs('#statusPill'),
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
/* 状态与计时                                                            */
/* ------------------------------------------------------------------ */
const store = createStore();
const audio = new AudioCue({
  soundEnabled: store.getState().settings.soundEnabled,
  voiceEnabled: store.getState().settings.voiceEnabled,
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
  timer = new CountdownTimer({
    durationMs: currentDurationMs(t.index),
    onTick: handleTick,
    onExpire: handleExpire,
  });
  timer.syncFromPersisted({ remainingMs: t.remainingMs, running: t.running, targetEndTime: t.targetEndTime });
  prevSecond = null;
  rebuyCutoffWarned = false;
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
    audio.warning();
    audio.speak('重买即将截止，仅剩五分钟');
    showToast('⚠ 重买即将截止：L4 结束后进入休息 1，重买锁死');
  }
}

function handleExpire() {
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
  if (!timer) return;
  timer.pause();
  releaseWakeLock();
  store.setTimerState({ running: false, remainingMs: timer.getRemainingMs(), targetEndTime: null });
}

function toggleTimer() {
  if (!timer) return;
  if (timer.isRunning) pauseTimer();
  else startTimer();
}

function persistTimerNow() {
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
  el.miniStatus.textContent = running ? '计时进行中' : '按 Space 开始';
}

function updateToggleButton() {
  const running = Boolean(timer && timer.isRunning);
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
      const removeBtn = `<button class="btn small danger-outline" type="button" data-action="remove" data-id="${escapeHtml(p.id)}">移除</button>`;

      const cls = p.eliminated ? 'eliminated' : p.id === state.championId ? 'champion' : '';
      const statusText = p.eliminated ? `第 ${p.place ?? '-'} 名` : state.finished ? '存活' : '在局';

      return `<div class="seat-card ${cls}">
        <div class="seat-top">
          <span class="seat-index">#${p.seat}</span>
          <span class="seat-name">${escapeHtml(p.name)}</span>
          <span class="seat-pos">${tags.join('')}</span>
        </div>
        <div class="seat-stats">
          <span>买入 <strong>${1 + (p.rebuys || 0)}</strong> 手</span>
          <span>重买 <strong>${p.rebuys || 0}</strong> 次</span>
          <span>${statusText}</span>
        </div>
        <div class="seat-actions">${rebuyBtn}${elimBtn}${removeBtn}</div>
      </div>`;
    }).join('');
  }

  renderFriends();
  renderPositions();
  renderActivity();
  renderHostSelect();
  renderQuickLog();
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
  const current = state.settings.hostId;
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
  if (isSettlePanelOpen()) {
    renderSettlePanel({ preserveStackInputs: preserveStackInput || preserveSettingsInput });
  }
}

/* ------------------------------------------------------------------ */
/* 结算                                                                  */
/* ------------------------------------------------------------------ */
function setSettleMode(mode) {
  el.modeATab.classList.toggle('is-active', mode === 'A');
  el.modeBTab.classList.toggle('is-active', mode === 'B');
  el.modeABody.hidden = mode !== 'A';
  el.modeBBody.hidden = mode !== 'B';
  if (mode === 'B') renderStackInputs();
}

function renderSettlePanel({ preserveStackInputs = false } = {}) {
  renderHostSelect();
  if (!el.modeBBody.hidden && !preserveStackInputs) renderStackInputs();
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

function runSettleA() {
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
  } catch (e) {
    el.modeAStatus.textContent = e.message;
    el.modeAStatus.className = 'status-line bad';
    el.resultA.innerHTML = '';
  }
}

function runSettleB() {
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
  } catch (e) {
    el.resultB.innerHTML = `<p class="result-error">${escapeHtml(e.message)}</p>`;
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
    const index = store.getState().timer.index;
    if (index > 0) goToStage(index - 1);
  });
  el.btnNext.addEventListener('click', () => {
    const index = store.getState().timer.index;
    if (index < BLIND_LEVELS.length - 1) goToStage(index + 1, { announce: true });
  });
  el.btnMinus.addEventListener('click', () => { timer.addMs(-60000); persistTimerNow(); });
  el.btnPlus.addEventListener('click', () => { timer.addMs(60000); persistTimerNow(); });

  el.btnFullscreen.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
    } else {
      document.documentElement.requestFullscreen?.();
    }
  });

  el.btnTestSound.addEventListener('click', () => {
    audio.unlock();
    audio.warning();
    setTimeout(() => audio.tick(), 320);
    setTimeout(() => audio.levelUpBell(), 650);
    audio.speak('测试语音播报：升盲提醒');
    showToast('已播放试听音效与语音');
  });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !isTyping(e.target)) {
      e.preventDefault();
      toggleTimer();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) persistTimerNow();
  });
  window.addEventListener('beforeunload', persistTimerNow);

  // 面板
  el.btnSeats.addEventListener('click', () => openPanel('seats'));
  el.btnRules.addEventListener('click', () => openPanel('rules'));
  el.btnSettle.addEventListener('click', () => openPanel('settle'));
  el.closePanel.addEventListener('click', closePanel);
  el.panelBackdrop.addEventListener('click', closePanel);

  // 移动端 Tab
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  });

  // 座位
  el.addPlayerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = el.playerName.value.trim();
    el.playerName.value = '';
    if (!name) { showToast('请输入玩家名'); return; }
    const res = store.addPlayer(name);
    if (!res.ok) showToast(res.error, 'error');
  });

  el.btnQuickSeats.addEventListener('click', () => {
    const state = store.getState();
    const need = state.settings.defaultSeats - state.players.length;
    if (need <= 0) { showToast('座位已满或已达到默认人数'); return; }
    for (let i = 0; i < need; i += 1) store.addPlayer('');
    showToast(`已补足至 ${store.getState().players.length} 人`);
  });

  el.btnShuffle.addEventListener('click', () => {
    const res = store.randomizeSeats();
    if (!res.ok) showToast(res.error, 'error');
  });
  el.btnDraw.addEventListener('click', () => {
    const res = store.drawButton();
    if (!res.ok) showToast(res.error, 'error');
  });
  el.btnUndo.addEventListener('click', () => {
    const res = store.undo();
    if (!res.ok) {
      showToast(res.error, 'error');
      return;
    }
    makeTimer();
    renderAll();
    showToast(`已撤销：${res.label}`);
  });
  el.btnResetTournament.addEventListener('click', () => {
    askConfirm('重置本局', '将清空所有玩家、座位、计时与结算记录，且不可通过撤销恢复。确定重置吗？', () => {
      store.resetTournament();
      makeTimer();
      renderAll();
      showToast('已重置本局');
    });
  });

  el.friendChips.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-friend]');
    if (!chip) return;
    const res = store.addPlayer(chip.dataset.friend);
    if (!res.ok) showToast(res.error, 'error');
  });

  el.seatGrid.addEventListener('click', (e) => {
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
    } else if (action === 'remove') {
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
    store.updateSettings({ hostId: el.hostSelect.value || null });
  });
  el.stackInputs.addEventListener('input', (e) => {
    if (e.target.matches('input[data-stack-id]')) updateStackCheck();
  });
  document.querySelectorAll('input[name="settleMethod"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!el.modeBBody.hidden) runSettleB();
    });
  });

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

/* ------------------------------------------------------------------ */
/* 启动                                                                  */
/* ------------------------------------------------------------------ */
function init() {
  makeTimer();
  store.subscribe(syncUiFromStore);
  renderRules();
  renderAll();
  bindEvents();
  registerServiceWorker();
}

init();
