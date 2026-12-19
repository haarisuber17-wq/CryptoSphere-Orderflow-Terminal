export const POI_TIMEFRAMES = [
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "6h",
  "8h",
  "12h",
  "1D",
  "3D",
  "1W",
  "1M",
] as const;

export type PoiTimeframe = (typeof POI_TIMEFRAMES)[number];
export type PoiLevelSide = "buy" | "sell";
export type PoiLevelSource = "order-book" | "cached" | "swing";
export type PoiDepthSnapshotStatus =
  | "disabled"
  | "loading"
  | "live"
  | "stale"
  | "unavailable";

export interface PoiLimitLevel {
  id?: string;
  side: PoiLevelSide;
  price: number;
  sizeUsd: number;
  timeframe: PoiTimeframe;
  source?: PoiLevelSource;
}

export interface PoiDepthSnapshotState {
  levels: PoiLimitLevel[];
  status: PoiDepthSnapshotStatus;
  error: string | null;
  updatedAt: number | null;
}

export interface PoiAdaptiveBaseline {
  medianUsd: number;
  madUsd: number;
  thresholdUsd: number;
  sampleCount: number;
  startedAt: number | null;
  warmedUp: boolean;
}

export interface PoiHeavyLimitLevel extends PoiLimitLevel {
  key: string;
  baselineUsd: number;
  baselineMultiple: number;
  toleranceUsd: number;
}

export interface PoiLimitLevelHit {
  symbol: string;
  side: PoiLevelSide;
  price: number;
  sizeUsd: number;
  timeframe: PoiTimeframe;
  timestamp: number;
}

export interface PoiLimitAlertOptions {
  symbol?: string;
  currentPrice?: number | null;
  levels?: readonly PoiLimitLevel[];
  priceToY?: (price: number) => number;
  chartWidth?: number;
  chartHeight?: number;
  reservedBadgeRects?: readonly PoiBadgeRect[];
  tickSize?: number | null;
  enabled?: boolean;
  baselineWarmupMs?: number;
  minimumBaselineSamples?: number;
  maximumBaselineSamples?: number;
  adaptiveMultiplier?: number;
  minimumOuterDistancePct?: number;
  minimumSizeUsdBySide?: Partial<Record<PoiLevelSide, number>>;
  hitTolerancePct?: number;
  rearmDistancePct?: number;
  cooldownMs?: number;
  maxLevelsPerSide?: number;
}

export interface PoiBadgeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PoiLimitAlertsState {
  badges: readonly PoiHeavyLimitLevel[];
  baseline: PoiAdaptiveBaseline;
  badgesEnabled: boolean;
  voiceEnabled: boolean;
  setBadgesEnabled: (enabled: boolean) => void;
  setVoiceEnabled: (enabled: boolean) => void;
  resetBaseline: () => void;
}
