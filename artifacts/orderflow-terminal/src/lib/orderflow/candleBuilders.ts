import type {
  BalanceCandle,
  PriceCandle,
  PressureCandle,
  SubBar,
  TimeframeId,
} from '@/types/divergence';
import { timeframeProfiles, type AnchorMode } from './timeframeProfiles';

type SubBarsInput =
  | SubBar[]
  | Map<number, SubBar[]>
  | Record<string, SubBar[]>;

export interface CandleBuildResult<T> {
  candles: T[];
  usedFallbackSubBars: boolean;
}

const EPS = 1e-12;
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function normalizePriceCandles(
  candles: Array<Partial<PriceCandle> & {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
    closeTime?: number;
    isClosed?: boolean;
  }>,
): PriceCandle[] {
  return candles.map((candle) => ({
    time: candle.time,
    closeTime: candle.closeTime ?? candle.time,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume ?? 0,
    isClosed: candle.isClosed ?? true,
  }));
}

function getSubBars(
  input: SubBarsInput | undefined,
  candle: PriceCandle,
  fallback: boolean,
): SubBar[] {
  let bars: SubBar[] | undefined;
  if (!input) bars = undefined;
  else if (Array.isArray(input)) {
    bars = input.filter((bar) =>
      bar.time >= candle.time &&
      bar.time <= (candle.closeTime || candle.time),
    );
  } else if (input instanceof Map) {
    bars = input.get(candle.time) ?? input.get(candle.closeTime);
  } else {
    bars = input[String(candle.time)] ?? input[String(candle.closeTime)];
  }

  if (bars?.length) return bars;
  if (!fallback) return [];

  const volume = Math.max(0, candle.volume);
  const body = candle.close - candle.open;
  const buyVolume = Math.max(0, (volume + body * 0.5) / 2);
  const sellVolume = Math.max(0, volume - buyVolume);
  return [{
    time: candle.time,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    buyVolume,
    sellVolume,
  }];
}

function utcPeriodAnchor(time: number, timeframe: TimeframeId): boolean {
  if (timeframe === '1d' || timeframe === '3d') {
    const date = new Date(time);
    return date.getUTCHours() === 0;
  }
  if (timeframe === '1w') {
    return new Date(time).getUTCDay() === 1;
  }
  if (timeframe === '1M') {
    return new Date(time).getUTCDate() === 1;
  }
  return false;
}

export function buildCppCandlesDetailed(
  priceCandles: PriceCandle[],
  timeframe: TimeframeId,
  subBars?: SubBarsInput,
  anchorMode: AnchorMode = timeframeProfiles[timeframe].anchorMode,
): CandleBuildResult<PressureCandle> {
  const rollingN = timeframeProfiles[timeframe].rollingAnchorBars;
  const pressures: number[] = [];
  let usedFallbackSubBars = false;
  const bars = normalizePriceCandles(priceCandles);

  bars.forEach((candle) => {
    const barsForCandle = getSubBars(subBars, candle, true);
    if (!subBars) usedFallbackSubBars = true;
    else if (Array.isArray(subBars)) {
      usedFallbackSubBars ||= !subBars.some((bar) =>
        bar.time >= candle.time && bar.time <= candle.closeTime,
      );
    } else if (subBars instanceof Map) {
      usedFallbackSubBars ||= !(subBars.get(candle.time)?.length || subBars.get(candle.closeTime)?.length);
    } else {
      usedFallbackSubBars ||= !(subBars[String(candle.time)]?.length || subBars[String(candle.closeTime)]?.length);
    }

    let pressure = 0;
    barsForCandle.forEach((bar) => {
      const delta = bar.buyVolume - bar.sellVolume;
      const range = Math.max(bar.high - bar.low, EPS);
      const bodyRatio = clamp((bar.close - bar.open) / range, -1, 1);
      const dir = Math.sign(delta || bodyRatio);
      pressure += Math.abs(delta || range) * (0.5 + 0.5 * Math.abs(bodyRatio)) * dir;
    });
    pressures.push(pressure);
  });

  let cumulative = 0;
  let sessionResetPressure = 0;
  const output: PressureCandle[] = [];
  pressures.forEach((pressure, index) => {
    let close: number;
    if (anchorMode === 'ROLLING_N') {
      close = pressures
        .slice(Math.max(0, index - rollingN + 1), index + 1)
        .reduce((sum, value) => sum + value, 0);
    } else {
      if (utcPeriodAnchor(bars[index].time, timeframe)) {
        sessionResetPressure = 0;
      }
      sessionResetPressure += pressure;
      close = sessionResetPressure;
    }
    const open = index === 0 ? 0 : output[index - 1].close;
    let run = open;
    let high = Math.max(open, close);
    let low = Math.min(open, close);
    const barsForCandle = getSubBars(subBars, bars[index], true);
    barsForCandle.forEach((bar) => {
      const delta = bar.buyVolume - bar.sellVolume;
      const range = Math.max(bar.high - bar.low, EPS);
      const bodyRatio = clamp((bar.close - bar.open) / range, -1, 1);
      const dir = Math.sign(delta || bodyRatio);
      const p = Math.abs(delta || range) * (0.5 + 0.5 * Math.abs(bodyRatio)) * dir;
      run += p;
      high = Math.max(high, run);
      low = Math.min(low, run);
    });
    cumulative = close;
    output.push({
      time: bars[index].time,
      open,
      high,
      low,
      close,
      delta: pressure,
      cumulativePressure: cumulative,
    });
  });
  return { candles: output, usedFallbackSubBars };
}

export function buildCsbdbCandlesDetailed(
  priceCandles: PriceCandle[],
  timeframe: TimeframeId,
  subBars?: SubBarsInput,
  anchorMode: AnchorMode = timeframeProfiles[timeframe].anchorMode,
): CandleBuildResult<BalanceCandle> {
  const rollingN = timeframeProfiles[timeframe].rollingAnchorBars;
  const balances: number[] = [];
  let usedFallbackSubBars = false;
  const bars = normalizePriceCandles(priceCandles);

  bars.forEach((candle) => {
    const barsForCandle = getSubBars(subBars, candle, true);
    if (!subBars) usedFallbackSubBars = true;
    else if (Array.isArray(subBars)) {
      usedFallbackSubBars ||= !subBars.some((bar) =>
        bar.time >= candle.time && bar.time <= candle.closeTime,
      );
    } else if (subBars instanceof Map) {
      usedFallbackSubBars ||= !(subBars.get(candle.time)?.length || subBars.get(candle.closeTime)?.length);
    } else {
      usedFallbackSubBars ||= !(subBars[String(candle.time)]?.length || subBars[String(candle.closeTime)]?.length);
    }
    let balance = 0;
    barsForCandle.forEach((bar) => {
      balance += bar.close > bar.open ? 1 : bar.close < bar.open ? -1 : 0;
    });
    balances.push(balance);
  });

  let sessionResetBalance = 0;
  const output: BalanceCandle[] = [];
  balances.forEach((balance, index) => {
    let close: number;
    if (anchorMode === 'ROLLING_N') {
      close = balances
        .slice(Math.max(0, index - rollingN + 1), index + 1)
        .reduce((sum, value) => sum + value, 0);
    } else {
      if (utcPeriodAnchor(bars[index].time, timeframe)) {
        sessionResetBalance = 0;
      }
      sessionResetBalance += balance;
      close = sessionResetBalance;
    }
    const open = index === 0 ? 0 : output[index - 1].close;
    let run = open;
    let high = Math.max(open, close);
    let low = Math.min(open, close);
    const barsForCandle = getSubBars(subBars, bars[index], true);
    barsForCandle.forEach((bar) => {
      const d = bar.close > bar.open ? 1 : bar.close < bar.open ? -1 : 0;
      run += d;
      high = Math.max(high, run);
      low = Math.min(low, run);
    });
    output.push({
      time: bars[index].time,
      open,
      high,
      low,
      close,
      netBalance: balance,
      cumulativeBalance: close,
    });
  });
  return { candles: output, usedFallbackSubBars };
}

export function buildCppCandles(
  priceCandles: PriceCandle[],
  timeframe: TimeframeId,
  subBars?: SubBarsInput,
  anchorMode?: AnchorMode,
): PressureCandle[] {
  return buildCppCandlesDetailed(priceCandles, timeframe, subBars, anchorMode).candles;
}

export function buildCsbdbCandles(
  priceCandles: PriceCandle[],
  timeframe: TimeframeId,
  subBars?: SubBarsInput,
  anchorMode?: AnchorMode,
): BalanceCandle[] {
  return buildCsbdbCandlesDetailed(priceCandles, timeframe, subBars, anchorMode).candles;
}

export function buildDualCandles(
  priceCandles: PriceCandle[],
  timeframe: TimeframeId,
  subBars?: SubBarsInput,
  anchorMode?: AnchorMode,
): {
  cpp: PressureCandle[];
  csbdb: BalanceCandle[];
  usedFallbackSubBars: boolean;
} {
  const cpp = buildCppCandlesDetailed(priceCandles, timeframe, subBars, anchorMode);
  const csbdb = buildCsbdbCandlesDetailed(priceCandles, timeframe, subBars, anchorMode);
  return {
    cpp: cpp.candles,
    csbdb: csbdb.candles,
    usedFallbackSubBars: cpp.usedFallbackSubBars || csbdb.usedFallbackSubBars,
  };
}

export const buildPressureCandles = buildCppCandles;
export const buildBalanceCandles = buildCsbdbCandles;
