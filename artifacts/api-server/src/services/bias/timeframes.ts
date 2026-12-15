import { BIAS_TIMEFRAMES, type BiasCandle, type BiasTimeframe } from "./types";

const FIXED_INTERVAL_MS: Partial<Record<BiasTimeframe, number>> = {
  "1m": 60_000,
  "3m": 3 * 60_000,
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1H": 60 * 60_000,
  "4H": 4 * 60 * 60_000,
  "1D": 24 * 60 * 60_000,
  "1W": 7 * 24 * 60 * 60_000,
};

export function nextCandleStart(
  time: number,
  timeframe: BiasTimeframe,
): number {
  if (timeframe === "1M") {
    const date = new Date(time);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  }
  const interval = FIXED_INTERVAL_MS[timeframe];
  if (interval == null) throw new Error(`Unsupported timeframe: ${timeframe}`);
  return time + interval;
}

export function candleBucketStart(
  time: number,
  timeframe: BiasTimeframe,
): number {
  if (timeframe === "1M") {
    const date = new Date(time);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  }
  if (timeframe === "1W") {
    const date = new Date(time);
    const daysSinceMonday = (date.getUTCDay() + 6) % 7;
    return Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() - daysSinceMonday,
    );
  }
  const interval = FIXED_INTERVAL_MS[timeframe];
  if (interval == null) throw new Error(`Unsupported timeframe: ${timeframe}`);
  return Math.floor(time / interval) * interval;
}

export function expectedCandleCloseTime(
  time: number,
  timeframe: BiasTimeframe,
): number {
  return nextCandleStart(time, timeframe) - 1;
}

export function emptyCandleStore(): Record<BiasTimeframe, BiasCandle[]> {
  return {
    "1m": [],
    "3m": [],
    "5m": [],
    "15m": [],
    "1H": [],
    "4H": [],
    "1D": [],
    "1W": [],
    "1M": [],
  };
}

export function mergeCandles(
  current: readonly BiasCandle[],
  incoming: readonly BiasCandle[],
  maximum = 1_500,
): BiasCandle[] {
  const byTime = new Map(current.map((candle) => [candle.time, candle]));
  for (const candle of incoming) {
    const previous = byTime.get(candle.time);
    if (!previous || candle.closed || !previous.closed) {
      byTime.set(candle.time, candle);
    }
  }
  return [...byTime.values()]
    .sort((left, right) => left.time - right.time)
    .slice(-maximum);
}

export function aggregateCandles(
  source: readonly BiasCandle[],
  targetTimeframe: BiasTimeframe,
  maximum = 1_500,
  sourceTimeframe?: BiasTimeframe,
): BiasCandle[] {
  const sourceTimes = source.map((candle) => candle.time).sort((a, b) => a - b);
  const intervals = sourceTimes
    .slice(1)
    .map((time, index) => time - (sourceTimes[index] ?? time))
    .filter((interval) => interval > 0)
    .sort((left, right) => left - right);
  const sourceInterval =
    (sourceTimeframe && FIXED_INTERVAL_MS[sourceTimeframe]) ??
    intervals[0] ??
    FIXED_INTERVAL_MS[targetTimeframe] ??
    24 * 60 * 60_000;
  const grouped = new Map<number, BiasCandle[]>();
  for (const candle of source) {
    const bucket = candleBucketStart(candle.time, targetTimeframe);
    const group = grouped.get(bucket);
    if (group) group.push(candle);
    else grouped.set(bucket, [candle]);
  }

  const result: BiasCandle[] = [];
  for (const [time, group] of grouped) {
    group.sort((left, right) => left.time - right.time);
    const first = group[0];
    const last = group[group.length - 1];
    if (!first || !last) continue;
    const expectedCount = Math.max(
      1,
      Math.round(
        (nextCandleStart(time, targetTimeframe) - time) / sourceInterval,
      ),
    );

    result.push({
      time,
      closeTime: expectedCandleCloseTime(time, targetTimeframe),
      open: first.open,
      high: Math.max(...group.map((candle) => candle.high)),
      low: Math.min(...group.map((candle) => candle.low)),
      close: last.close,
      volume: group.reduce((sum, candle) => sum + candle.volume, 0),
      delta: group.reduce((sum, candle) => sum + candle.delta, 0),
      buyVolume: group.reduce((sum, candle) => sum + candle.buyVolume, 0),
      closed:
        group.length >= expectedCount && group.every((candle) => candle.closed),
    });
  }

  return result.sort((left, right) => left.time - right.time).slice(-maximum);
}

export function buildDerivedTimeframes(
  candles: Record<BiasTimeframe, BiasCandle[]>,
  sourceTimeframe: BiasTimeframe,
): void {
  if (sourceTimeframe === "1m") {
    for (const timeframe of ["3m", "5m", "15m"] as const) {
      candles[timeframe] = mergeCandles(
        candles[timeframe],
        aggregateCandles(candles["1m"], timeframe, 1_500, "1m"),
      );
    }
  }
  if (sourceTimeframe === "1H") {
    candles["4H"] = mergeCandles(
      candles["4H"],
      aggregateCandles(candles["1H"], "4H", 1_500, "1H"),
    );
  }
  if (sourceTimeframe === "1D") {
    candles["1W"] = mergeCandles(
      candles["1W"],
      aggregateCandles(candles["1D"], "1W", 1_500, "1D"),
    );
    candles["1M"] = mergeCandles(
      candles["1M"],
      aggregateCandles(candles["1D"], "1M", 1_500, "1D"),
    );
  }
}

function updateLatestDerivedTimeframe(
  candles: Record<BiasTimeframe, BiasCandle[]>,
  sourceTimeframe: BiasTimeframe,
  targetTimeframe: BiasTimeframe,
): void {
  const source = candles[sourceTimeframe];
  const latest = source.at(-1);
  if (!latest) return;
  const bucket = candleBucketStart(latest.time, targetTimeframe);
  let firstIndex = source.length - 1;
  while (
    firstIndex > 0 &&
    candleBucketStart(source[firstIndex - 1]!.time, targetTimeframe) === bucket
  ) {
    firstIndex -= 1;
  }
  const aggregate = aggregateCandles(
    source.slice(firstIndex),
    targetTimeframe,
    1_500,
    sourceTimeframe,
  );
  candles[targetTimeframe] = mergeCandles(candles[targetTimeframe], aggregate);
}

export function updateDerivedTimeframes(
  candles: Record<BiasTimeframe, BiasCandle[]>,
  sourceTimeframe: BiasTimeframe,
): void {
  if (sourceTimeframe === "1m") {
    for (const timeframe of ["3m", "5m", "15m"] as const) {
      updateLatestDerivedTimeframe(candles, sourceTimeframe, timeframe);
    }
  }
  if (sourceTimeframe === "1H") {
    updateLatestDerivedTimeframe(candles, sourceTimeframe, "4H");
  }
  if (sourceTimeframe === "1D") {
    updateLatestDerivedTimeframe(candles, sourceTimeframe, "1W");
    updateLatestDerivedTimeframe(candles, sourceTimeframe, "1M");
  }
}
