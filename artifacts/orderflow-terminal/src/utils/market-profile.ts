import type { Candle } from '@/hooks/use-binance-market';

export type MarketProfileMode = 'tpo' | 'composite' | 'dynamic';

export type MarketProfileSettings = {
  mode: MarketProfileMode;
  sessionStartHour: number;
  bracketMinutes: number;
  compositeSessions: number;
  lookbackHours: number;
  rowCount: number;
  valueAreaPercent: number;
};

export type MarketProfileBin = {
  price: number;
  low: number;
  high: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  tpoCount: number;
  bracketSlots: number[];
  letters: string[];
  isPoc: boolean;
  inValueArea: boolean;
};

export type MarketProfileResult = {
  bins: MarketProfileBin[];
  startTime: number;
  endTime: number;
  coverageStartTime: number;
  availableSessions: number;
  totalVolume: number;
  totalTpo: number;
  periodCount: number;
  sessionHigh: number;
  sessionLow: number;
  initialBalanceHigh: number | null;
  initialBalanceLow: number | null;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function getSessionStart(time: number, startHour: number) {
  const date = new Date(time);
  const start = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    startHour,
  );
  return start > time ? start - DAY_MS : start;
}

function getBracketLabel(index: number) {
  if (index < 26) return String.fromCharCode(65 + index);
  if (index < 52) return String.fromCharCode(97 + index - 26);
  return String(index + 1);
}

export function buildMarketProfile(
  candles: Candle[],
  settings: MarketProfileSettings,
): MarketProfileResult | null {
  const orderedCandles = [...candles].sort((a, b) => a.time - b.time);
  const latest = orderedCandles[orderedCandles.length - 1];
  if (!latest || !Number.isFinite(latest.time)) return null;

  const sessionStartHour = Math.max(0, Math.min(23, Math.floor(settings.sessionStartHour)));
  const endTime = latest.time + 1;
  const sessionStart = getSessionStart(latest.time, sessionStartHour);
  const startTime = settings.mode === 'tpo'
    ? sessionStart
    : settings.mode === 'composite'
      ? sessionStart - (Math.max(1, settings.compositeSessions) - 1) * DAY_MS
      : latest.time - settings.lookbackHours * HOUR_MS;
  const selectedCandles = orderedCandles.filter(
    (candle) => candle.time >= startTime && candle.time < endTime,
  );

  if (!selectedCandles.length) return null;

  const sessionHigh = Math.max(...selectedCandles.map((candle) => candle.high));
  const sessionLow = Math.min(...selectedCandles.map((candle) => candle.low));
  const range = sessionHigh - sessionLow || Math.max(Math.abs(sessionHigh) * 0.001, 1);
  const rowCount = Math.max(1, Math.floor(settings.rowCount));
  const rowHeight = range / rowCount;
  const bins: MarketProfileBin[] = Array.from({ length: rowCount }, (_, index) => {
    const low = sessionLow + index * rowHeight;
    const high = index === rowCount - 1 ? sessionHigh : low + rowHeight;
    return {
      price: low + (high - low) / 2,
      low,
      high,
      volume: 0,
      buyVolume: 0,
      sellVolume: 0,
      tpoCount: 0,
      bracketSlots: [],
      letters: [],
      isPoc: false,
      inValueArea: false,
    };
  });
  const tpoSlots = new Set<number>();
  const slotsByBin = bins.map(() => new Set<number>());
  const bracketMs = Math.max(1, settings.bracketMinutes) * 60 * 1000;
  const initialBalanceEnd = sessionStart + 60 * 60 * 1000;
  const initialBalanceCandles = settings.mode === 'tpo'
    ? selectedCandles.filter((candle) => candle.time < initialBalanceEnd)
    : [];
  const initialBalanceHigh = initialBalanceCandles.length
    ? Math.max(...initialBalanceCandles.map((candle) => candle.high))
    : null;
  const initialBalanceLow = initialBalanceCandles.length
    ? Math.min(...initialBalanceCandles.map((candle) => candle.low))
    : null;

  selectedCandles.forEach((candle) => {
    const lowIndex = Math.max(
      0,
      Math.min(rowCount - 1, Math.floor(((candle.low - sessionLow) / range) * rowCount)),
    );
    const highIndex = Math.max(
      lowIndex,
      Math.min(rowCount - 1, Math.floor(((candle.high - sessionLow) / range) * rowCount)),
    );
    const touchedRows = highIndex - lowIndex + 1;
    const volume = Number.isFinite(candle.volume) ? Math.max(candle.volume, 0) : 0;
    const buyVolume = Number.isFinite(candle.buyVolume) ? Math.max(candle.buyVolume, 0) : 0;
    const sellVolume = Number.isFinite(candle.sellVolume) ? Math.max(candle.sellVolume, 0) : 0;
    const directionalVolume = buyVolume + sellVolume;
    const buyRatio = directionalVolume > 0
      ? buyVolume / directionalVolume
      : Math.max(0, Math.min(1, (1 + (candle.directionBias || 0)) / 2));
    const profileVolume = volume || directionalVolume;
    const slot = Math.floor((candle.time - sessionStart) / bracketMs);

    if (settings.mode === 'tpo' && slot >= 0) tpoSlots.add(slot);

    for (let index = lowIndex; index <= highIndex; index += 1) {
      const bin = bins[index];
      bin.volume += profileVolume / touchedRows;
      bin.buyVolume += (profileVolume * buyRatio) / touchedRows;
      bin.sellVolume += (profileVolume * (1 - buyRatio)) / touchedRows;
      if (settings.mode === 'tpo' && slot >= 0) slotsByBin[index].add(slot);
    }
  });

  bins.forEach((bin, index) => {
    const slots = [...slotsByBin[index]].sort((a, b) => a - b);
    bin.bracketSlots = slots;
    bin.letters = slots.map(getBracketLabel);
    bin.tpoCount = slots.length;
  });

  const activity = bins.map((bin) => settings.mode === 'tpo' ? bin.tpoCount : bin.volume);
  const totalActivity = activity.reduce((sum, value) => sum + value, 0);
  const pocIndex = activity.reduce(
    (bestIndex, value, index) => value > activity[bestIndex] ? index : bestIndex,
    0,
  );
  bins[pocIndex].isPoc = totalActivity > 0;

  if (totalActivity > 0) {
    let valueArea = activity[pocIndex];
    let lowerIndex = pocIndex;
    let upperIndex = pocIndex;
    const target = totalActivity * (settings.valueAreaPercent / 100);

    while (valueArea < target && (lowerIndex > 0 || upperIndex < bins.length - 1)) {
      const below = lowerIndex > 0 ? activity[lowerIndex - 1] : -1;
      const above = upperIndex < bins.length - 1 ? activity[upperIndex + 1] : -1;
      if (above > below) {
        upperIndex += 1;
        valueArea += activity[upperIndex];
      } else {
        lowerIndex -= 1;
        valueArea += activity[lowerIndex];
      }
    }

    bins.forEach((bin, index) => {
      bin.inValueArea = index >= lowerIndex && index <= upperIndex;
    });
  }

  const periodCount = settings.mode === 'tpo'
    ? Math.max(0, Math.floor((latest.time - sessionStart) / bracketMs) + 1)
    : 0;

  return {
    bins,
    startTime,
    endTime,
    coverageStartTime: orderedCandles[0].time,
    availableSessions: new Set(
      selectedCandles.map((candle) => getSessionStart(candle.time, sessionStartHour)),
    ).size,
    totalVolume: selectedCandles.reduce(
      (sum, candle) => sum + Math.max(0, candle.volume || candle.buyVolume + candle.sellVolume),
      0,
    ),
    totalTpo: bins.reduce((sum, bin) => sum + bin.tpoCount, 0),
    periodCount,
    sessionHigh,
    sessionLow,
    initialBalanceHigh,
    initialBalanceLow,
  };
}
