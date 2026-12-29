/**
 * Web Audio 合成提示音 + 中文语音播报。
 * 浏览器 API 全部延迟到方法内访问；Node 中 import 不会触碰 window/document。
 */
export class AudioCue {
  constructor({ soundEnabled = true, voiceEnabled = true, volume = 0.24 } = {}) {
    this.soundEnabled = Boolean(soundEnabled);
    this.voiceEnabled = Boolean(voiceEnabled);
    this.volume = Math.min(1, Math.max(0, Number(volume) || 0.24));
    this.context = null;
    this.unlocked = false;
  }

  getAudioContext() {
    if (this.context) return this.context;
    if (typeof globalThis === 'undefined') return null;
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Context) return null;
    try {
      this.context = new Context();
    } catch {
      this.context = null;
    }
    return this.context;
  }

  /** 必须在用户手势中调用一次，恢复 AudioContext。 */
  unlock() {
    const context = this.getAudioContext();
    if (!context) return false;
    try {
      if (context.state === 'suspended') context.resume().catch(() => {});
      this.unlocked = true;
      return true;
    } catch {
      return false;
    }
  }

  setSoundEnabled(value) {
    this.soundEnabled = Boolean(value);
  }

  setVoiceEnabled(value) {
    this.voiceEnabled = Boolean(value);
  }

  /** 最后 5 秒滴答：短促、干净。 */
  tick() {
    if (!this.soundEnabled) return;
    this.playTone({ frequency: 1050, duration: 0.045, type: 'square', gain: 0.12 });
  }

  /** 琥珀预警：两声上行提示。 */
  warning() {
    if (!this.soundEnabled) return;
    this.playTone({ frequency: 660, duration: 0.1, type: 'sine', gain: 0.16, delay: 0.02 });
    this.playTone({ frequency: 880, duration: 0.12, type: 'sine', gain: 0.16, delay: 0.17 });
  }

  /** 升盲双响钟声：低频正弦 + 泛音，带指数衰减包络。 */
  levelUpBell() {
    if (!this.soundEnabled) return;
    this.strike(196, 0);
    this.strike(392, 0.02, 0.55);
    this.strike(196, 0.62);
    this.strike(392, 0.64, 0.85);
  }

  /** 休息 / 换码提示：更柔和的三音钟。 */
  breakBell() {
    if (!this.soundEnabled) return;
    this.strike(262, 0);
    this.strike(330, 0.24);
    this.strike(392, 0.48, 1.1);
  }

  strike(frequency, delay, duration = 0.9) {
    this.playTone({ frequency, duration, type: 'sine', gain: 0.2, delay });
    this.playTone({ frequency: frequency * 2, duration: duration * 0.7, type: 'sine', gain: 0.06, delay: delay + 0.01 });
  }

  playTone({ frequency, duration = 0.1, type = 'sine', gain = 0.15, delay = 0 }) {
    if (!this.soundEnabled) return;
    const context = this.getAudioContext();
    if (!context) return;
    try {
      if (context.state === 'suspended') context.resume().catch(() => {});
      const startAt = context.currentTime + delay;
      const oscillator = context.createOscillator();
      const amplifier = context.createGain();
      oscillator.type = type;
      oscillator.frequency.setValueAtTime(frequency, startAt);
      amplifier.gain.setValueAtTime(0.0001, startAt);
      amplifier.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain * this.volume * 4), startAt + 0.012);
      amplifier.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
      oscillator.connect(amplifier);
      amplifier.connect(context.destination);
      oscillator.start(startAt);
      oscillator.stop(startAt + duration + 0.03);
      oscillator.onended = () => {
        try {
          oscillator.disconnect();
          amplifier.disconnect();
        } catch {
          /* 静默降级 */
        }
      };
    } catch {
      /* 静默降级 */
    }
  }

  /** 中文语音播报；未启用、无 API 或失败时静默降级。 */
  speak(text) {
    if (!this.voiceEnabled || !text) return false;
    if (typeof globalThis === 'undefined' || !('speechSynthesis' in globalThis)) return false;
    const synth = globalThis.speechSynthesis;
    if (!synth || typeof globalThis.SpeechSynthesisUtterance !== 'function') return false;
    try {
      synth.cancel();
      const utterance = new globalThis.SpeechSynthesisUtterance(String(text));
      utterance.lang = 'zh-CN';
      utterance.rate = 0.95;
      utterance.pitch = 1;
      const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
      const zhVoice =
        voices.find((voice) => /zh[-_]CN/i.test(voice.lang)) ||
        voices.find((voice) => /^zh/i.test(voice.lang)) ||
        voices.find((voice) => /Chinese|Mandarin|中文|普通话/i.test(voice.name || ''));
      if (zhVoice) utterance.voice = zhVoice;
      synth.speak(utterance);
      return true;
    } catch {
      return false;
    }
  }

  cancelSpeech() {
    if (typeof globalThis === 'undefined' || !('speechSynthesis' in globalThis)) return;
    try {
      globalThis.speechSynthesis.cancel();
    } catch {
      /* 静默降级 */
    }
  }
}
