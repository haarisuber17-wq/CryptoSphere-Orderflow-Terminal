import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  DivergenceAlert,
  PriceCandle,
  SubBar,
  TimeframeId,
} from '@/types/divergence';
import { buildDualCandles, normalizePriceCandles } from '@/lib/orderflow/candleBuilders';
import { detectDivergences } from '@/lib/orderflow/divergenceEngine';

const timeframeMilliseconds: Record<TimeframeId, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '6h': 21_600_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
  '3d': 259_200_000,
  '1w': 604_800_000,
  '1M': 31 * 86_400_000,
};

export function normalizeTimeframe(interval: string): TimeframeId {
  const normalized = interval
    .replace(/D$/i, 'd')
    .replace(/W$/i, 'w');
  return normalized === '1d' || normalized === '3d' || normalized === '1w'
    ? normalized as TimeframeId
    : normalized === '1M'
      ? '1M'
      : normalized as TimeframeId;
}

type ExistingCandle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume?: number;
  sellVolume?: number;
  isClosed?: boolean;
};

function deriveSubBars(candles: ExistingCandle[]): SubBar[] | undefined {
  if (!candles.length) return undefined;
  if (candles.some((candle) =>
    !Number.isFinite(candle.buyVolume) ||
    !Number.isFinite(candle.sellVolume)
  )) return undefined;

  return candles.map((candle) => ({
    time: candle.time,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    buyVolume: Math.max(0, candle.buyVolume ?? 0),
    sellVolume: Math.max(0, candle.sellVolume ?? 0),
  }));
}

function timeframeAnchor(time: number, timeframe: TimeframeId): number {
  if (timeframe === '1d' || timeframe === '3d') {
    const duration = timeframeMilliseconds[timeframe];
    return Math.floor(time / duration) * duration;
  }
  if (timeframe === '1w') {
    const date = new Date(time);
    const utc = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const monday = utc - ((new Date(utc).getUTCDay() + 6) % 7) * 86_400_000;
    return monday;
  }
  if (timeframe === '1M') {
    const date = new Date(time);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  }
  return Math.floor(time / timeframeMilliseconds[timeframe]) * timeframeMilliseconds[timeframe];
}

function aggregateCandles(
  candles: ExistingCandle[],
  timeframe: TimeframeId,
): ExistingCandle[] {
  const groups = new Map<number, ExistingCandle[]>();
  candles.forEach((candle) => {
    const anchor = timeframeAnchor(candle.time, timeframe);
    const group = groups.get(anchor) ?? [];
    group.push(candle);
    groups.set(anchor, group);
  });

  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([anchor, group]) => {
      const first = group[0];
      const last = group[group.length - 1];
      const buyVolume = group.reduce((sum, candle) => sum + (candle.buyVolume ?? Math.max(0, candle.volume * 0.5)), 0);
      const sellVolume = group.reduce((sum, candle) => sum + (candle.sellVolume ?? Math.max(0, candle.volume * 0.5)), 0);
      return {
        time: anchor,
        open: first.open,
        high: Math.max(...group.map((candle) => candle.high)),
        low: Math.min(...group.map((candle) => candle.low)),
        close: last.close,
        volume: group.reduce((sum, candle) => sum + candle.volume, 0),
        buyVolume,
        sellVolume,
        isClosed: last.isClosed ?? anchor + timeframeMilliseconds[timeframe] <= Date.now(),
      };
    });
}

export function useDivergenceAlerts(
  symbol: string,
  activeTimeframe: TimeframeId,
  candles: ExistingCandle[],
  watchlist: TimeframeId[] = [activeTimeframe],
  subBars?: SubBar[] | Map<number, SubBar[]> | Record<string, SubBar[]>,
) {
  const [acknowledged, setAcknowledged] = useState<Set<string>>(new Set());
  const [mutedTimeframes, setMutedTimeframes] = useState<Set<TimeframeId>>(new Set());
  const seenRef = useRef<Set<string>>(new Set());
  const resolvedSubBars = useMemo(
    () => subBars ?? deriveSubBars(candles),
    [candles, subBars],
  );

  const priceCandles = useMemo<PriceCandle[]>(() => {
    const duration = timeframeMilliseconds[activeTimeframe];
    return normalizePriceCandles(
      candles.map((candle) => ({
        time: candle.time,
        closeTime: candle.time + duration,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
        isClosed: candle.isClosed ?? candle.time + duration <= Date.now(),
      })),
    );
  }, [candles, activeTimeframe]);

  const result = useMemo(() => {
    const timeframes = watchlist.length ? [...new Set(watchlist)] : [activeTimeframe];
    const alerts: DivergenceAlert[] = [];
    let usedFallbackSubBars = false;

    timeframes.forEach((timeframe) => {
      const sourceCandles =
        timeframe === activeTimeframe
          ? candles
          : aggregateCandles(candles, timeframe);
      const duration = timeframeMilliseconds[timeframe];
      const normalized = normalizePriceCandles(
        sourceCandles.map((candle) => ({
          time: candle.time,
          closeTime: candle.time + duration,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          volume: candle.volume,
          isClosed: candle.isClosed ?? candle.time + duration <= Date.now(),
        })),
      );
      const dual = buildDualCandles(
        normalized,
        timeframe,
        timeframe === activeTimeframe ? resolvedSubBars : undefined,
      );
      usedFallbackSubBars ||= dual.usedFallbackSubBars;
      alerts.push(...detectDivergences({
        symbol,
        timeframe,
        priceCandles: normalized,
        cppCandles: dual.cpp,
        csbdbCandles: dual.csbdb,
        preview: true,
      }));
    });

    return { alerts, usedFallbackSubBars };
  }, [symbol, activeTimeframe, candles, resolvedSubBars, watchlist]);

  const alerts = useMemo(() => result.alerts.filter((alert) => {
    if (!watchlist.includes(alert.timeframe)) return false;
    if (mutedTimeframes.has(alert.timeframe)) return false;
    const dedupKey = `${alert.symbol}:${alert.timeframe}:${alert.patternId}:${alert.matchedBarTime}:${alert.isClosedConfirmation}`;
    if (seenRef.current.has(dedupKey) || acknowledged.has(dedupKey)) return false;
    return true;
  }), [result.alerts, watchlist, mutedTimeframes, acknowledged]);

  useEffect(() => {
    alerts.forEach((alert) => {
      const dedupKey = `${alert.symbol}:${alert.timeframe}:${alert.patternId}:${alert.matchedBarTime}:${alert.isClosedConfirmation}`;
      seenRef.current.add(dedupKey);
    });
  }, [alerts]);

  const acknowledge = (alert: DivergenceAlert) => {
    const key = `${alert.symbol}:${alert.timeframe}:${alert.patternId}:${alert.matchedBarTime}:${alert.isClosedConfirmation}`;
    setAcknowledged((current) => new Set(current).add(key));
  };
  const muteTimeframe = (timeframe: TimeframeId) => {
    setMutedTimeframes((current) => new Set(current).add(timeframe));
  };

  return {
    alerts,
    usedFallbackSubBars: result.usedFallbackSubBars,
    acknowledge,
    muteTimeframe,
  };
}
