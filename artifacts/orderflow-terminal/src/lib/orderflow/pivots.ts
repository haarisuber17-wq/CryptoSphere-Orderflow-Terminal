import type { PivotPoint, TimeframeId } from '@/types/divergence';
import { timeframeProfiles } from './timeframeProfiles';

type CandleLike = {
  time: number;
  high: number;
  low: number;
  open?: number;
  close?: number;
};

export function rollingAtr(candles: CandleLike[], period = 14): number[] {
  if (!candles.length) return [];
  const ranges = candles.map((candle) =>
    Math.max(0, candle.high - candle.low),
  );
  return ranges.map((_, index) => {
    const start = Math.max(0, index - period + 1);
    const values = ranges.slice(start, index + 1);
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  });
}

export function detectPivots(
  candles: CandleLike[],
  timeframe: TimeframeId,
  preview = false,
): PivotPoint[] {
  if (candles.length < 2) return [];
  const profile = timeframeProfiles[timeframe];
  const left = profile.fractalLeft;
  const right = preview ? profile.fractalPreviewRight : profile.fractalRight;
  const atr = rollingAtr(candles, Math.max(left + right + 2, 14));
  const pivots: PivotPoint[] = [];

  for (let index = left; index < candles.length - (preview ? 0 : right); index += 1) {
    const candle = candles[index];
    const start = index - left;
    const end = preview ? candles.length : index + right + 1;
    let isHigh = true;
    let isLow = true;
    for (let neighbor = start; neighbor < end; neighbor += 1) {
      if (neighbor === index) continue;
      if (candles[neighbor].high >= candle.high) isHigh = false;
      if (candles[neighbor].low <= candle.low) isLow = false;
    }

    const baseAtr = Math.max(atr[index] || 0, candle.high - candle.low, 1e-12);
    if (isHigh) {
      const neighborhood = candles.slice(start, end);
      const meanHigh = neighborhood.reduce((sum, item) => sum + item.high, 0) / Math.max(1, neighborhood.length);
      if ((candle.high - meanHigh) / baseAtr >= profile.minAtrProminence) {
        pivots.push({ index, time: candle.time, price: candle.high, kind: 'HIGH' });
      }
    }
    if (isLow) {
      const neighborhood = candles.slice(start, end);
      const meanLow = neighborhood.reduce((sum, item) => sum + item.low, 0) / Math.max(1, neighborhood.length);
      if ((meanLow - candle.low) / baseAtr >= profile.minAtrProminence) {
        pivots.push({ index, time: candle.time, price: candle.low, kind: 'LOW' });
      }
    }
  }
  return pivots.sort((a, b) => a.index - b.index);
}

export function detectFractalPivots(
  candles: CandleLike[],
  timeframe: TimeframeId,
  preview = false,
): PivotPoint[] {
  return detectPivots(candles, timeframe, preview);
}
