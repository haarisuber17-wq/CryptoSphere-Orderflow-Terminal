import type {
  LimitAlertSensitivity,
  LimitAlertTier,
  LimitBoxAlertConfig,
  LimitBoxAlertEvent,
  LimitBoxAlertSnapshot,
  LimitBoxBaselineStats,
  LimitBoxSide,
} from '@/types/limitBoxAlerts';

export const LIMIT_ALERT_WARMUP_SAMPLES = 24;
export const LIMIT_ALERT_COOLDOWN_MS = 55_000;
export const LIMIT_ALERT_HYSTERESIS_RATIO = 0.8;
const BASELINE_WINDOW_SAMPLES = 120;
const TIER_MULTIPLIERS: Record<LimitAlertSensitivity, number> = {
  normal: 2.5,
  high: 3.5,
  extreme: 5,
};

type TierState = { armed: boolean; lastAlertAt: number };
type HindiSpeechQueueItem = {
  id: string;
  text: string;
  fallbackText?: string;
  pitch: number;
};
type BoxState = {
  samples: number[];
  previousValue: number | null;
  tiers: Map<LimitAlertTier, TierState>;
};

const makeBoxState = (): BoxState => ({
  samples: [],
  previousValue: null,
  tiers: new Map(),
});

const tierState = (state: BoxState, tier: LimitAlertTier) => {
  let current = state.tiers.get(tier);
  if (!current) {
    current = { armed: true, lastAlertAt: Number.NEGATIVE_INFINITY };
    state.tiers.set(tier, current);
  }
  return current;
};

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function standardDeviation(values: number[], mean: number): number {
  if (!values.length) return 0;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

export function roundAdaptiveUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const exponent = Math.floor(Math.log10(value));
  const scale = 10 ** exponent;
  const step = exponent >= 3 ? scale / 10 : Math.max(1, scale / 2);
  return Math.max(step, Math.round(value / step) * step);
}

export function formatLimitUsd(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(value >= 10_000_000 ? 1 : 2)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return `$${Math.round(value).toLocaleString('en-US')}`;
}

export function formatHindiLimitUsd(value: number): string {
  if (value >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, '')} बिलियन डॉलर`;
  }
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')} मिलियन डॉलर`;
  }
  if (value >= 1_000) {
    return `${Math.round(value / 1_000)} हज़ार डॉलर`;
  }
  return `${Math.round(value)} डॉलर`;
}

export function buildHindiAlertText(event: LimitBoxAlertEvent): string {
  const side = event.side === 'buy' ? 'बाय लिमिट' : 'सेल लिमिट';
  return `${side} अलर्ट। ${side} बॉक्स में ${formatHindiLimitUsd(event.valueUsd)} की लिक्विडिटी का स्पाइक आया है।`;
}

export function buildEnglishFallbackAlertText(event: LimitBoxAlertEvent): string {
  const side = event.side === 'buy' ? 'Buy Limit' : 'Sell Limit';
  const value = event.valueUsd >= 1_000_000_000
    ? `${(event.valueUsd / 1_000_000_000).toFixed(1).replace(/\.0$/, '')} billion dollars`
    : event.valueUsd >= 1_000_000
      ? `${(event.valueUsd / 1_000_000).toFixed(1).replace(/\.0$/, '')} million dollars`
      : event.valueUsd >= 1_000
        ? `${Math.round(event.valueUsd / 1_000)} thousand dollars`
        : `${Math.round(event.valueUsd)} dollars`;
  return `${side} liquidity spike detected: ${value}.`;
}

export class LimitBoxAlertEngine {
  private symbol = '';
  private readonly states: Record<LimitBoxSide, BoxState> = {
    buy: makeBoxState(),
    sell: makeBoxState(),
  };

  reset(symbol = ''): void {
    this.symbol = symbol;
    this.states.buy = makeBoxState();
    this.states.sell = makeBoxState();
  }

  update(
    symbol: string,
    values: Record<LimitBoxSide, number | null>,
    config: LimitBoxAlertConfig,
    now = Date.now(),
  ): LimitBoxAlertSnapshot {
    if (this.symbol !== symbol) this.reset(symbol);

    const events: LimitBoxAlertEvent[] = [];
    const buy = this.updateSide('buy', symbol, values.buy, config, now, events);
    const sell = this.updateSide('sell', symbol, values.sell, config, now, events);
    return { buy, sell, events, warmupSamplesRequired: LIMIT_ALERT_WARMUP_SAMPLES };
  }

  private updateSide(
    side: LimitBoxSide,
    symbol: string,
    value: number | null,
    config: LimitBoxAlertConfig,
    now: number,
    events: LimitBoxAlertEvent[],
  ): LimitBoxBaselineStats {
    const state = this.states[side];
    const enabled = side === 'buy' ? config.buyEnabled : config.sellEnabled;
    const validValue = value != null && Number.isFinite(value) && value >= 0 ? value : null;

    const priorPositiveSamples = state.samples.filter((sample) => sample > 0);
    const baselineMedian = median(priorPositiveSamples);
    const warm = state.samples.length >= LIMIT_ALERT_WARMUP_SAMPLES && baselineMedian != null;
    const thresholds = config.mode === 'adaptive' && baselineMedian != null
      ? ([
          ['normal', 2.5],
          ['high', 3.5],
          ['extreme', 5],
        ] as const).map(([tier, multiplier]) => ({
          tier,
          multiplier,
          value: roundAdaptiveUsd(baselineMedian * multiplier),
        }))
      : config.mode === 'manual' && Number.isFinite(config.manualThresholdUsd) && config.manualThresholdUsd > 0
        ? [{ tier: 'manual' as const, multiplier: null, value: config.manualThresholdUsd }]
        : [];
    const minimumMultiplier = TIER_MULTIPLIERS[config.sensitivity];
    const eligibleThresholds = thresholds.filter((item) =>
      item.tier === 'manual' || item.multiplier! >= minimumMultiplier,
    );
    if (validValue != null) {
      if (warm && enabled && state.previousValue != null) {
        const crossed: Array<(typeof eligibleThresholds)[number]> = [];
        eligibleThresholds.forEach((item) => {
          const gate = tierState(state, item.tier);
          if (validValue <= item.value * LIMIT_ALERT_HYSTERESIS_RATIO) gate.armed = true;
          const crossedUp = state.previousValue! < item.value && validValue >= item.value;
          if (gate.armed && crossedUp && now - gate.lastAlertAt >= LIMIT_ALERT_COOLDOWN_MS) crossed.push(item);
        });
        const highestCrossed = crossed[crossed.length - 1];
        if (highestCrossed) {
          crossed.forEach((item) => {
            const gate = tierState(state, item.tier);
            gate.armed = false;
            gate.lastAlertAt = now;
          });
          const event: LimitBoxAlertEvent = {
            id: `${symbol}-${side}-${highestCrossed.tier}-${now}`,
            symbol,
            side,
            valueUsd: validValue,
            thresholdUsd: highestCrossed.value,
            tier: highestCrossed.tier,
            multiplier: highestCrossed.multiplier,
            timestamp: now,
          };
          events.push(event);
        }
      }

      state.samples.push(validValue);
      if (state.samples.length > BASELINE_WINDOW_SAMPLES) state.samples.shift();
      state.previousValue = validValue;
    } else {
      state.previousValue = null;
    }

    const samples = state.samples;
    const currentMean = samples.length ? samples.reduce((sum, sample) => sum + sample, 0) / samples.length : null;
    const currentMedian = median(samples.filter((sample) => sample > 0));
    return {
      symbol,
      side,
      currentValueUsd: validValue,
      medianUsd: currentMedian,
      meanUsd: currentMean,
      standardDeviationUsd: currentMean == null ? null : standardDeviation(samples, currentMean),
      sampleCount: samples.length,
      warm: samples.length >= LIMIT_ALERT_WARMUP_SAMPLES && currentMedian != null,
      nextTriggerUsd: config.mode === 'manual'
        ? config.manualThresholdUsd
        : currentMedian == null
          ? null
          : roundAdaptiveUsd(currentMedian * minimumMultiplier),
    };
  }
}

export class HindiSpeechQueue {
  private queue: HindiSpeechQueueItem[] = [];
  private speaking = false;
  private disposed = false;
  private statusListener?: (message: string | null) => void;

  constructor(onStatus?: (message: string | null) => void) {
    this.statusListener = onStatus;
  }

  enqueue(event: LimitBoxAlertEvent): void {
    this.enqueueSpeech({
      id: event.id,
      text: buildHindiAlertText(event),
      fallbackText: buildEnglishFallbackAlertText(event),
      pitch: 1.08,
    });
  }

  enqueueText(id: string, text: string): void {
    this.enqueueSpeech({ id, text, pitch: 1.16 });
  }

  private enqueueSpeech(item: HindiSpeechQueueItem): void {
    if (this.disposed) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
      this.statusListener?.('Speech synthesis is unavailable in this browser.');
      return;
    }
    this.queue.push(item);
    this.speakNext();
  }

  clear(): void {
    this.queue = [];
  }

  dispose(): void {
    this.disposed = true;
    this.queue = [];
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  private speakNext(): void {
    if (this.speaking || this.disposed || !this.queue.length) return;
    const item = this.queue.shift();
    if (!item || typeof window === 'undefined' || !('speechSynthesis' in window)) return;

    const voices = window.speechSynthesis.getVoices();
    const hindiVoices = voices.filter((voice) => voice.lang.toLowerCase().startsWith('hi'));
    const femaleHindiVoice = hindiVoices.find((voice) => /female|kalpana|heera|swara|priya|neerja/i.test(voice.name));
    const hindiVoice = femaleHindiVoice ?? hindiVoices[0];
    const fallbackVoice = voices.find((voice) => voice.default) ?? voices[0];
    const femaleSystemVoice = voices.find((voice) =>
      /female|aria|jenny|zira|samantha|victoria|susan|ava/i.test(voice.name),
    );
    const utterance = new SpeechSynthesisUtterance(
      hindiVoice ? item.text : item.fallbackText ?? item.text,
    );
    if (hindiVoice) utterance.voice = hindiVoice;
    else if (!item.fallbackText && femaleSystemVoice) utterance.voice = femaleSystemVoice;
    else if (item.fallbackText && fallbackVoice) utterance.voice = fallbackVoice;
    utterance.lang =
      hindiVoice?.lang ??
      (item.fallbackText ? fallbackVoice?.lang ?? 'en-US' : 'hi-IN');
    utterance.rate = 0.92;
    utterance.pitch = item.pitch;
    utterance.onend = () => this.finishSpeech();
    utterance.onerror = () => {
      this.statusListener?.('Hindi voice playback failed; check browser speech settings.');
      this.finishSpeech();
    };

    this.speaking = true;
    try {
      window.speechSynthesis.speak(utterance);
      const status = item.fallbackText
        ? hindiVoice
          ? null
          : 'Hindi voice not found; speaking clearly in the browser default voice.'
        : femaleHindiVoice
          ? null
          : hindiVoice
            ? 'Female Hindi voice not identified; using the available Hindi voice.'
            : femaleSystemVoice
              ? 'Hindi voice unavailable; using a female system voice.'
              : 'Hindi female voice unavailable; using the default system voice.';
      this.statusListener?.(status);
    } catch (error) {
      this.statusListener?.(error instanceof Error ? error.message : 'Unable to start voice playback.');
      this.finishSpeech();
    }
  }

  private finishSpeech(): void {
    this.speaking = false;
    this.speakNext();
  }
}

