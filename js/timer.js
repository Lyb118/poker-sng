/**
 * 防漂移倒计时器。纯逻辑，不依赖 DOM。
 * 运行中始终以 targetEndTime - now() 计算剩余时间，setInterval 只负责刷新。
 */
export class CountdownTimer {
  constructor({
    durationMs = 0,
    now = () => Date.now(),
    intervalMs = 200,
    onTick = null,
    onExpire = null,
    setIntervalFn = null,
    clearIntervalFn = null,
  } = {}) {
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.intervalMs = Math.max(50, Number(intervalMs) || 200);
    this.onTick = typeof onTick === 'function' ? onTick : null;
    this.onExpire = typeof onExpire === 'function' ? onExpire : null;
    this.setIntervalFn =
      typeof setIntervalFn === 'function'
        ? setIntervalFn
        : (handler, delay) => globalThis.setInterval(handler, delay);
    this.clearIntervalFn =
      typeof clearIntervalFn === 'function'
        ? clearIntervalFn
        : (id) => globalThis.clearInterval(id);

    this.durationMs = Math.max(0, Number(durationMs) || 0);
    this.remainingMs = this.durationMs;
    this.targetEndTime = null;
    this.running = false;
    this.intervalId = null;
    this.expired = false;
  }

  get isRunning() {
    return this.running;
  }

  getRemainingMs() {
    if (!this.running) return Math.max(0, Math.round(this.remainingMs));
    return Math.max(0, Math.round(this.targetEndTime - this.now()));
  }

  progress() {
    if (this.durationMs <= 0) return 0;
    return Math.min(1, Math.max(0, 1 - this.getRemainingMs() / this.durationMs));
  }

  setDuration(durationMs, { keepRunning = false } = {}) {
    this.durationMs = Math.max(0, Number(durationMs) || 0);
    this.remainingMs = this.durationMs;
    this.expired = false;
    if (this.running) {
      this.targetEndTime = this.now() + this.remainingMs;
      if (!keepRunning) {
        this.pause();
      }
    }
    this.emitTick();
    return this.remainingMs;
  }

  setRemaining(ms, { autoStart = false } = {}) {
    const value = Math.max(0, Math.round(Number(ms) || 0));
    this.remainingMs = value;
    this.expired = false;
    if (this.running) {
      this.targetEndTime = this.now() + value;
    }
    if (autoStart && !this.running) this.start();
    this.emitTick();
    return value;
  }

  start() {
    if (this.running) return;
    if (this.remainingMs <= 0) return;
    this.running = true;
    this.expired = false;
    this.targetEndTime = this.now() + this.remainingMs;
    this.clearTicker();
    this.intervalId = this.setIntervalFn(() => this.tick(), this.intervalMs);
    this.emitTick();
  }

  pause() {
    if (!this.running) return;
    this.remainingMs = this.getRemainingMs();
    this.running = false;
    this.targetEndTime = null;
    this.clearTicker();
    this.emitTick();
  }

  toggle() {
    if (this.running) this.pause();
    else this.start();
    return this.running;
  }

  addMs(deltaMs) {
    const next = Math.max(0, this.getRemainingMs() + Number(deltaMs || 0));
    this.setRemaining(next);
    return next;
  }

  /** 从真实时钟同步一次（处理休眠、切后台后的漂移）。 */
  tick() {
    if (!this.running) return this.remainingMs;
    const remaining = this.targetEndTime - this.now();
    if (remaining <= 0) {
      this.remainingMs = 0;
      this.running = false;
      this.targetEndTime = null;
      this.clearTicker();
      if (!this.expired) {
        this.expired = true;
        this.onTick?.(0);
        this.onExpire?.();
      }
      return 0;
    }
    this.remainingMs = remaining;
    this.onTick?.(Math.round(remaining));
    return remaining;
  }

  forceTick() {
    return this.tick();
  }

  syncFromPersisted({ remainingMs, running, targetEndTime } = {}) {
    this.running = Boolean(running);
    this.remainingMs = Math.max(0, Number(remainingMs) || 0);
    this.expired = false;
    if (this.running) {
      const target = Number(targetEndTime);
      this.targetEndTime = Number.isFinite(target) ? target : this.now() + this.remainingMs;
      this.remainingMs = Math.max(0, this.targetEndTime - this.now());
      if (this.remainingMs <= 0) {
        this.running = false;
        this.targetEndTime = null;
        this.remainingMs = 0;
      } else {
        this.clearTicker();
        this.intervalId = this.setIntervalFn(() => this.tick(), this.intervalMs);
      }
    }
    this.emitTick();
  }

  emitTick() {
    this.onTick?.(this.getRemainingMs());
  }

  clearTicker() {
    if (this.intervalId != null) {
      this.clearIntervalFn(this.intervalId);
      this.intervalId = null;
    }
  }

  destroy() {
    this.clearTicker();
    this.running = false;
    this.targetEndTime = null;
    this.onTick = null;
    this.onExpire = null;
  }
}

/** 根据当前段时长生成可读的百分比。 */
export function remainingPercent(remainingMs, durationMs) {
  if (!durationMs || durationMs <= 0) return 0;
  return Math.min(100, Math.max(0, (remainingMs / durationMs) * 100));
}
