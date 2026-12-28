import type { TimeframeId } from '@/types/divergence';

export type AnchorMode = 'SESSION_UTC' | 'ROLLING_N';

export interface TimeframeProfile {
  subBarTimeframe: 'tick' | TimeframeId;
  rollingAnchorBars: number;
  anchorMode: AnchorMode;
  fractalLeft: number;
  fractalRight: number;
  fractalPreviewRight: number;
  minAtrProminence: number;
  syncToleranceBars: number;
  trapBreakoutAtrMult: number;
  exhaustionAtrMult: number;
  maxTimeDeltaMs?: number;
}

export const timeframeProfiles: Record<TimeframeId, TimeframeProfile> = {
  '1m': { subBarTimeframe: 'tick', rollingAnchorBars: 60, anchorMode: 'ROLLING_N', fractalLeft: 3, fractalRight: 3, fractalPreviewRight: 2, minAtrProminence: 0.55, syncToleranceBars: 3, trapBreakoutAtrMult: 0.40, exhaustionAtrMult: 2.0, maxTimeDeltaMs: 3 * 60_000 },
  '3m': { subBarTimeframe: '1m', rollingAnchorBars: 60, anchorMode: 'ROLLING_N', fractalLeft: 3, fractalRight: 3, fractalPreviewRight: 2, minAtrProminence: 0.55, syncToleranceBars: 3, trapBreakoutAtrMult: 0.40, exhaustionAtrMult: 2.0, maxTimeDeltaMs: 3 * 180_000 },
  '5m': { subBarTimeframe: '1m', rollingAnchorBars: 60, anchorMode: 'ROLLING_N', fractalLeft: 3, fractalRight: 3, fractalPreviewRight: 2, minAtrProminence: 0.45, syncToleranceBars: 3, trapBreakoutAtrMult: 0.40, exhaustionAtrMult: 2.0, maxTimeDeltaMs: 3 * 300_000 },
  '15m': { subBarTimeframe: '5m', rollingAnchorBars: 24, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.35, syncToleranceBars: 2, trapBreakoutAtrMult: 0.25, exhaustionAtrMult: 1.5, maxTimeDeltaMs: 2 * 900_000 },
  '30m': { subBarTimeframe: '5m', rollingAnchorBars: 24, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.35, syncToleranceBars: 2, trapBreakoutAtrMult: 0.25, exhaustionAtrMult: 1.5, maxTimeDeltaMs: 2 * 1_800_000 },
  '1h': { subBarTimeframe: '5m', rollingAnchorBars: 24, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.35, syncToleranceBars: 2, trapBreakoutAtrMult: 0.25, exhaustionAtrMult: 1.5, maxTimeDeltaMs: 2 * 3_600_000 },
  '2h': { subBarTimeframe: '5m', rollingAnchorBars: 24, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.35, syncToleranceBars: 2, trapBreakoutAtrMult: 0.25, exhaustionAtrMult: 1.5, maxTimeDeltaMs: 2 * 7_200_000 },
  '4h': { subBarTimeframe: '15m', rollingAnchorBars: 20, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.35, syncToleranceBars: 2, trapBreakoutAtrMult: 0.25, exhaustionAtrMult: 1.5, maxTimeDeltaMs: 2 * 14_400_000 },
  '6h': { subBarTimeframe: '15m', rollingAnchorBars: 20, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.35, syncToleranceBars: 2, trapBreakoutAtrMult: 0.25, exhaustionAtrMult: 1.5, maxTimeDeltaMs: 2 * 21_600_000 },
  '12h': { subBarTimeframe: '15m', rollingAnchorBars: 20, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.35, syncToleranceBars: 2, trapBreakoutAtrMult: 0.25, exhaustionAtrMult: 1.5, maxTimeDeltaMs: 2 * 43_200_000 },
  '1d': { subBarTimeframe: '1h', rollingAnchorBars: 20, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.30, syncToleranceBars: 1, trapBreakoutAtrMult: 0.20, exhaustionAtrMult: 1.25, maxTimeDeltaMs: 86_400_000 },
  '3d': { subBarTimeframe: '1h', rollingAnchorBars: 20, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.30, syncToleranceBars: 1, trapBreakoutAtrMult: 0.20, exhaustionAtrMult: 1.25, maxTimeDeltaMs: 3 * 86_400_000 },
  '1w': { subBarTimeframe: '4h', rollingAnchorBars: 12, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.30, syncToleranceBars: 1, trapBreakoutAtrMult: 0.20, exhaustionAtrMult: 1.25, maxTimeDeltaMs: 7 * 86_400_000 },
  '1M': { subBarTimeframe: '1d', rollingAnchorBars: 12, anchorMode: 'ROLLING_N', fractalLeft: 2, fractalRight: 2, fractalPreviewRight: 1, minAtrProminence: 0.30, syncToleranceBars: 1, trapBreakoutAtrMult: 0.20, exhaustionAtrMult: 1.25, maxTimeDeltaMs: 31 * 86_400_000 },
};

export const TIMEFRAME_PROFILES = timeframeProfiles;
export const timeFrameProfiles = timeframeProfiles;
