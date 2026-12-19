import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Candle,
  ContractType,
  DepthLevel,
} from "@/hooks/use-binance-market";
import { buildVolumeProfile } from "@/utils/orderflow";

export type OuterPoiSource =
  "swing" | "order-block" | "fvg" | "session" | "hvn" | "dom";
export type OuterPoiTier = "elevated" | "high" | "extreme";
export type OuterPoiLifecycle = "entering" | "active" | "updating" | "exiting";

export type OuterPoiLiquidityCluster = {
  key: string;
  side: DepthLevel["side"];
  source: OuterPoiSource;
  sourceTime: number | null;
  price: number;
  zoneLow: number;
  zoneHigh: number;
  notionalUsd: number;
  baselineNotionalUsd: number;
  spikeRatio: number;
  tier: OuterPoiTier;
  lifecycle: OuterPoiLifecycle;
};

type StructuralCandidate = {
  price: number;
  side: DepthLevel["side"];
  source: OuterPoiSource;
  sourceTime: number | null;
  low: number;
  high: number;
  domNotionalUsd?: number;
};

export type OuterPoiLiquidityAlertDetail = {
  symbol: string;
  side: DepthLevel["side"];
  source: OuterPoiSource;
  price: number;
  notionalUsd: number;
  baselineNotionalUsd: number;
  spikeRatio: number;
  tier: OuterPoiTier;
  timestamp: number;
};

type ScanOptions = {
  symbol: string;
  candles: Candle[];
  bids: DepthLevel[];
  asks: DepthLevel[];
  markPrice: number | null;
  contractType: ContractType;
  contractSize: number | null;
  priceTickSize: number | null;
  interval?: string;
  baselineWindow?: number;
  swingLookback?: number;
  minSpikeMultiplier?: number;
  highlightMaxMultiplier?: number;
  innerDomExclusionBand?: number;
  enabled?: boolean;
};

type ScanResult = {
  atr14: number;
  atrFactor: number;
  emaQuoteVolumeUsd: number;
  trimmedMeanBookNotionalUsd: number;
  baselineNotionalUsd: number;
  clusters: Omit<OuterPoiLiquidityCluster, "lifecycle">[];
};

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function trueRange(candle: Candle, previousClose: number | undefined): number {
  return Math.max(
    candle.high - candle.low,
    previousClose == null ? 0 : Math.abs(candle.high - previousClose),
    previousClose == null ? 0 : Math.abs(candle.low - previousClose),
  );
}

function candleNotionalUsd(
  candle: Candle,
  contractType: ContractType,
  contractSize: number | null,
): number {
  if (contractType === "coin-m") {
    return contractSize != null && contractSize > 0
      ? candle.volume * contractSize
      : 0;
  }
  return candle.volume * candle.close;
}

function depthNotionalUsd(
  level: DepthLevel,
  contractType: ContractType,
  contractSize: number | null,
): number {
  if (contractType === "coin-m") {
    return contractSize != null && contractSize > 0
      ? level.qty * contractSize
      : 0;
  }
  return level.price * level.qty;
}

function createStructuralCandidates(
  candles: Candle[],
  markPrice: number,
  atr14: number,
  lookback: number,
  tickSize: number,
  interval: string,
): StructuralCandidate[] {
  if (!candles.length) return [];
  const candidates: StructuralCandidate[] = [];
  const recent = candles.slice(-240);
  const tolerance = Math.max(atr14 * 0.15, tickSize * 2, markPrice * 1e-7);
  const swingWindow = Math.max(2, Math.floor(lookback));
  const firstPivot = swingWindow;
  const lastPivot = recent.length - swingWindow;

  for (let index = firstPivot; index < lastPivot; index += 1) {
    const candle = recent[index];
    if (!candle) continue;
    const neighborhood = recent.slice(
      index - swingWindow,
      index + swingWindow + 1,
    );
    const high = Math.max(...neighborhood.map((item) => item.high));
    const low = Math.min(...neighborhood.map((item) => item.low));
    const isHigh =
      candle.high >= high &&
      neighborhood.some((item) => item.high < candle.high);
    const isLow =
      candle.low <= low && neighborhood.some((item) => item.low > candle.low);

    if (isHigh && candle.high - low >= atr14 * 1.2) {
      candidates.push({
        price: candle.high,
        side: "ask",
        source: "swing",
        sourceTime: candle.time,
        low: candle.high - tolerance,
        high: candle.high + tolerance,
      });
    }
    if (isLow && high - candle.low >= atr14 * 1.2) {
      candidates.push({
        price: candle.low,
        side: "bid",
        source: "swing",
        sourceTime: candle.time,
        low: candle.low - tolerance,
        high: candle.low + tolerance,
      });
    }
  }

  const volumeBaseline = median(
    recent.slice(-30).map((candle) => candle.volume),
  );
  for (let index = 2; index < recent.length; index += 1) {
    const current = recent[index];
    const twoBack = recent[index - 2];
    const previous = recent[index - 1];
    if (!current || !twoBack || !previous) continue;

    const bullishGapLow = twoBack.high;
    const bullishGapHigh = current.low;
    if (bullishGapHigh > bullishGapLow) {
      const mitigated = recent
        .slice(index + 1)
        .some(
          (item) => item.low <= bullishGapHigh && item.high >= bullishGapLow,
        );
      if (!mitigated) {
        candidates.push({
          price: (bullishGapLow + bullishGapHigh) / 2,
          side: "bid",
          source: "fvg",
          sourceTime: current.time,
          low: bullishGapLow,
          high: bullishGapHigh,
        });
      }
    }

    const bearishGapLow = current.high;
    const bearishGapHigh = twoBack.low;
    if (bearishGapHigh > bearishGapLow) {
      const mitigated = recent
        .slice(index + 1)
        .some(
          (item) => item.high >= bearishGapLow && item.low <= bearishGapHigh,
        );
      if (!mitigated) {
        candidates.push({
          price: (bearishGapLow + bearishGapHigh) / 2,
          side: "ask",
          source: "fvg",
          sourceTime: current.time,
          low: bearishGapLow,
          high: bearishGapHigh,
        });
      }
    }

    const body = Math.abs(current.close - current.open);
    const displacement =
      body >= atr14 * 1.4 &&
      volumeBaseline > 0 &&
      current.volume >= volumeBaseline * 1.35;
    if (!displacement) continue;
    const bullish = current.close > current.open;
    const oppositePrevious = bullish
      ? previous.close < previous.open
      : previous.close > previous.open;
    if (!oppositePrevious) continue;
    const zoneLow = bullish
      ? previous.low
      : Math.min(previous.open, previous.close);
    const zoneHigh = bullish
      ? Math.max(previous.open, previous.close)
      : previous.high;
    const mitigated = recent
      .slice(index + 1)
      .some((item) => item.low <= zoneHigh && item.high >= zoneLow);
    if (!mitigated) {
      candidates.push({
        price: (zoneLow + zoneHigh) / 2,
        side: bullish ? "bid" : "ask",
        source: "order-block",
        sourceTime: previous.time,
        low: zoneLow,
        high: zoneHigh,
      });
    }
  }

  let sessionCandles: Candle[] = [];
  if (
    interval.endsWith("D") ||
    interval.endsWith("W") ||
    interval.endsWith("M")
  ) {
    sessionCandles = candles.slice(-2, -1);
  } else {
    const bySession = new Map<number, Candle[]>();
    for (const candle of candles) {
      const session = Math.floor(candle.time / 86_400_000);
      const grouped = bySession.get(session) ?? [];
      grouped.push(candle);
      bySession.set(session, grouped);
    }
    const latestSession = Math.floor(
      (candles[candles.length - 1]?.time ?? 0) / 86_400_000,
    );
    const previousSession = [...bySession.keys()]
      .filter((session) => session < latestSession)
      .sort((a, b) => b - a)[0];
    if (previousSession != null) {
      sessionCandles = bySession.get(previousSession) ?? [];
    }
  }
  if (sessionCandles.length) {
    const sessionHigh = Math.max(
      ...sessionCandles.map((candle) => candle.high),
    );
    const sessionLow = Math.min(...sessionCandles.map((candle) => candle.low));
    const sessionTime = sessionCandles[sessionCandles.length - 1]?.time ?? null;
    candidates.push(
      {
        price: sessionHigh,
        side: "ask",
        source: "session",
        sourceTime: sessionTime,
        low: sessionHigh - tolerance,
        high: sessionHigh + tolerance,
      },
      {
        price: sessionLow,
        side: "bid",
        source: "session",
        sourceTime: sessionTime,
        low: sessionLow - tolerance,
        high: sessionLow + tolerance,
      },
    );
  }

  const profile = buildVolumeProfile(recent, 32);
  const profileMedian = median(profile.map((node) => node.volume));
  profile
    .filter((node) => node.volume > 0 && node.volume >= profileMedian * 1.5)
    .sort((a, b) => b.volume - a.volume)
    .slice(0, 4)
    .forEach((node) => {
      candidates.push({
        price: node.price,
        side: node.price >= markPrice ? "ask" : "bid",
        source: "hvn",
        sourceTime: null,
        low: node.price - tolerance,
        high: node.price + tolerance,
      });
    });

  return candidates;
}

function createDepthCandidates(
  bids: DepthLevel[],
  asks: DepthLevel[],
  bucketSize: number,
  contractType: ContractType,
  contractSize: number | null,
): StructuralCandidate[] {
  const buckets = new Map<
    string,
    { side: DepthLevel["side"]; bucket: number; notionalUsd: number }
  >();

  for (const level of [...bids, ...asks]) {
    if (
      level.qty <= 0 ||
      !Number.isFinite(level.price) ||
      !Number.isFinite(level.qty)
    ) {
      continue;
    }
    const bucket = Math.round(level.price / bucketSize);
    const key = `${level.side}-${bucket}`;
    const current = buckets.get(key) ?? {
      side: level.side,
      bucket,
      notionalUsd: 0,
    };
    current.notionalUsd += depthNotionalUsd(level, contractType, contractSize);
    buckets.set(key, current);
  }

  return [...buckets.values()].map(({ side, bucket, notionalUsd }) => {
    const price = bucket * bucketSize;
    return {
      price,
      side,
      source: "dom",
      sourceTime: null,
      low: price - bucketSize / 2,
      high: price + bucketSize / 2,
      domNotionalUsd: notionalUsd,
    };
  });
}

export function scanOuterPoiLiquidity({
  candles,
  bids,
  asks,
  markPrice,
  contractType,
  contractSize,
  priceTickSize,
  interval = "5m",
  baselineWindow = 30,
  swingLookback = 5,
  minSpikeMultiplier = 2,
  highlightMaxMultiplier = 4,
  innerDomExclusionBand,
  enabled = true,
}: ScanOptions): ScanResult {
  const requestedWindow = Number.isFinite(baselineWindow) ? baselineWindow : 30;
  const windowSize = clamp(Math.floor(requestedWindow), 20, 50);
  const requestedLookback = Number.isFinite(swingLookback) ? swingLookback : 5;
  const swingBars = clamp(Math.floor(requestedLookback), 2, 20);
  const minimumMultiplier = Number.isFinite(minSpikeMultiplier)
    ? Math.max(0.1, minSpikeMultiplier)
    : 2;
  const extremeMultiplier = Number.isFinite(highlightMaxMultiplier)
    ? Math.max(minimumMultiplier, highlightMaxMultiplier)
    : 4;
  const validCandles = candles.filter(
    (candle) =>
      Number.isFinite(candle.high) &&
      Number.isFinite(candle.low) &&
      Number.isFinite(candle.close) &&
      Number.isFinite(candle.volume),
  );
  const ranges = validCandles.map((candle, index) =>
    trueRange(candle, validCandles[index - 1]?.close),
  );
  const atrSeries = ranges.map((_, index) => {
    const window = ranges.slice(Math.max(0, index - 13), index + 1);
    return window.reduce((sum, value) => sum + value, 0) / window.length;
  });
  const atr14 = atrSeries[atrSeries.length - 1] ?? 0;
  const medianAtr50 = median(atrSeries.slice(-50));
  const atrFactor = clamp(
    medianAtr50 > 0 ? atr14 / medianAtr50 : 1,
    0.75,
    1.75,
  );
  const quoteVolumes = validCandles
    .slice(-windowSize)
    .map((candle) => candleNotionalUsd(candle, contractType, contractSize))
    .filter((value) => Number.isFinite(value) && value >= 0);
  const alpha = 2 / (quoteVolumes.length + 1);
  const emaQuoteVolumeUsd = quoteVolumes.reduce(
    (ema, value, index) =>
      index === 0 ? value : alpha * value + (1 - alpha) * ema,
    0,
  );
  const mark =
    markPrice != null && Number.isFinite(markPrice) && markPrice > 0
      ? markPrice
      : (validCandles[validCandles.length - 1]?.close ?? 0);
  const localDepth = [...bids, ...asks]
    .filter(
      (level) =>
        level.qty > 0 &&
        Number.isFinite(level.price) &&
        mark > 0 &&
        Math.abs(level.price - mark) <= Math.max(atr14 * 1.5, mark * 1e-8),
    )
    .map((level) => depthNotionalUsd(level, contractType, contractSize))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
  const trimCount = Math.floor(localDepth.length * 0.05);
  const trimmedDepth = localDepth.slice(
    0,
    Math.max(0, localDepth.length - trimCount),
  );
  const trimmedMeanBookNotionalUsd = trimmedDepth.length
    ? trimmedDepth.reduce((sum, value) => sum + value, 0) / trimmedDepth.length
    : 0;
  const baselineNotionalUsd = Math.max(
    emaQuoteVolumeUsd * 0.35 * atrFactor,
    trimmedMeanBookNotionalUsd,
    1,
  );
  if (!enabled || mark <= 0 || !validCandles.length) {
    return {
      atr14,
      atrFactor,
      emaQuoteVolumeUsd,
      trimmedMeanBookNotionalUsd,
      baselineNotionalUsd,
      clusters: [],
    };
  }

  const tickSize =
    priceTickSize != null && priceTickSize > 0 ? priceTickSize : 0;
  const exclusionBand =
    innerDomExclusionBand != null &&
    Number.isFinite(innerDomExclusionBand) &&
    innerDomExclusionBand >= 0
      ? innerDomExclusionBand
      : Math.max(atr14 * 0.5, mark * 0.0005, tickSize * 5);
  const aggregationBand = Math.max(atr14 * 0.15, tickSize * 2, mark * 1e-7);
  const depthBucketSize = tickSize > 0 ? tickSize : Math.max(mark * 1e-7, 1e-8);
  const candidates = [
    ...createStructuralCandidates(
      validCandles,
      mark,
      atr14,
      swingBars,
      tickSize,
      interval,
    ),
    ...createDepthCandidates(
      bids,
      asks,
      depthBucketSize,
      contractType,
      contractSize,
    ),
  ];
  const found = new Map<string, Omit<OuterPoiLiquidityCluster, "lifecycle">>();

  for (const candidate of candidates) {
    if (
      candidate.source !== "dom" &&
      Math.abs(candidate.price - mark) <= exclusionBand
    ) {
      continue;
    }
    const sideLevels = candidate.side === "bid" ? bids : asks;
    const matchingLevels =
      candidate.source === "dom"
        ? []
        : sideLevels.filter(
            (level) =>
              Math.abs(level.price - candidate.price) <= aggregationBand,
          );
    const notionalUsd =
      candidate.domNotionalUsd ??
      matchingLevels.reduce(
        (sum, level) =>
          sum + depthNotionalUsd(level, contractType, contractSize),
        0,
      );
    const spikeRatio = notionalUsd / baselineNotionalUsd;
    if (!Number.isFinite(spikeRatio) || spikeRatio < minimumMultiplier) {
      continue;
    }
    const bucketSize =
      tickSize > 0
        ? tickSize
        : candidate.source === "dom"
          ? depthBucketSize
          : Math.max(Math.abs(candidate.price) * 1e-6, 1e-8);
    const bucket = Math.round(candidate.price / bucketSize);
    const key = `${candidate.side}-${bucket}`;
    const tier: OuterPoiTier =
      spikeRatio >= extremeMultiplier
        ? "extreme"
        : spikeRatio >= 3
          ? "high"
          : "elevated";
    const cluster = {
      key,
      side: candidate.side,
      source: candidate.source,
      sourceTime: candidate.sourceTime,
      price: candidate.price,
      zoneLow: candidate.low,
      zoneHigh: candidate.high,
      notionalUsd,
      baselineNotionalUsd,
      spikeRatio,
      tier,
    };
    const previous = found.get(key);
    if (!previous || cluster.spikeRatio > previous.spikeRatio) {
      found.set(key, cluster);
    }
  }

  return {
    atr14,
    atrFactor,
    emaQuoteVolumeUsd,
    trimmedMeanBookNotionalUsd,
    baselineNotionalUsd,
    clusters: [...found.values()].sort((a, b) => b.spikeRatio - a.spikeRatio),
  };
}

function materiallyChanged(
  previous: OuterPoiLiquidityCluster,
  next: Omit<OuterPoiLiquidityCluster, "lifecycle">,
): boolean {
  return (
    previous.tier !== next.tier ||
    Math.abs(previous.spikeRatio - next.spikeRatio) >= 0.1 ||
    Math.abs(previous.notionalUsd - next.notionalUsd) >=
      Math.max(1_000, previous.notionalUsd * 0.1)
  );
}

export function useOuterPoiLiquidityScanner(
  options: ScanOptions & { alertsEnabled?: boolean },
) {
  const scan = useMemo(
    () => scanOuterPoiLiquidity(options),
    [
      options.asks,
      options.baselineWindow,
      options.bids,
      options.candles,
      options.contractSize,
      options.contractType,
      options.enabled,
      options.highlightMaxMultiplier,
      options.innerDomExclusionBand,
      options.interval,
      options.markPrice,
      options.minSpikeMultiplier,
      options.priceTickSize,
      options.swingLookback,
    ],
  );
  const [clusters, setClusters] = useState<OuterPoiLiquidityCluster[]>([]);
  const clustersRef = useRef<OuterPoiLiquidityCluster[]>([]);
  const timersRef = useRef(new Map<string, number>());
  const scopeRef = useRef(options.symbol);
  const seededRef = useRef(false);
  const wasEnabledRef = useRef(options.enabled ?? true);
  const enabled = options.enabled ?? true;
  const alertsEnabled = options.alertsEnabled ?? false;

  useEffect(() => {
    const clearTimer = (key: string) => {
      const timer = timersRef.current.get(key);
      if (timer != null) window.clearTimeout(timer);
      timersRef.current.delete(key);
    };
    if (scopeRef.current !== options.symbol) {
      timersRef.current.forEach((timer) => window.clearTimeout(timer));
      timersRef.current.clear();
      clustersRef.current = [];
      setClusters([]);
      scopeRef.current = options.symbol;
      seededRef.current = false;
      wasEnabledRef.current = enabled;
    }

    const previousByKey = new Map(
      clustersRef.current.map((item) => [item.key, item]),
    );
    const nextByKey = new Map(scan.clusters.map((item) => [item.key, item]));
    const nextClusters: OuterPoiLiquidityCluster[] = [];

    for (const item of scan.clusters) {
      const previous = previousByKey.get(item.key);
      if (!previous) {
        nextClusters.push({ ...item, lifecycle: "entering" });
        const timer = window.setTimeout(() => {
          timersRef.current.delete(item.key);
          setClusters((current) => {
            const updated = current.map((cluster) =>
              cluster.key === item.key && cluster.lifecycle === "entering"
                ? { ...cluster, lifecycle: "active" as const }
                : cluster,
            );
            clustersRef.current = updated;
            return updated;
          });
        }, 380);
        timersRef.current.set(item.key, timer);
        if (
          seededRef.current &&
          wasEnabledRef.current &&
          enabled &&
          alertsEnabled &&
          item.spikeRatio >= 2
        ) {
          window.dispatchEvent(
            new CustomEvent<OuterPoiLiquidityAlertDetail>(
              "outer-poi-liquidity-alert",
              {
                detail: {
                  symbol: options.symbol,
                  side: item.side,
                  source: item.source,
                  price: item.price,
                  notionalUsd: item.notionalUsd,
                  baselineNotionalUsd: item.baselineNotionalUsd,
                  spikeRatio: item.spikeRatio,
                  tier: item.tier,
                  timestamp: Date.now(),
                },
              },
            ),
          );
        }
        continue;
      }

      const changed = materiallyChanged(previous, item);
      const lifecycle: OuterPoiLifecycle =
        previous.lifecycle === "exiting"
          ? "entering"
          : previous.lifecycle === "entering"
            ? "entering"
            : previous.lifecycle === "updating"
              ? "updating"
              : changed
                ? "updating"
                : "active";
      nextClusters.push({ ...item, lifecycle });

      if (previous.lifecycle === "exiting") {
        clearTimer(item.key);
      }
      if (
        previous.lifecycle === "exiting" ||
        (changed && previous.lifecycle === "active")
      ) {
        const duration = previous.lifecycle === "exiting" ? 380 : 600;
        const timer = window.setTimeout(() => {
          timersRef.current.delete(item.key);
          setClusters((current) => {
            const updated = current.map((cluster) =>
              cluster.key === item.key &&
              (cluster.lifecycle === "entering" ||
                cluster.lifecycle === "updating")
                ? { ...cluster, lifecycle: "active" as const }
                : cluster,
            );
            clustersRef.current = updated;
            return updated;
          });
        }, duration);
        timersRef.current.set(item.key, timer);
      }
    }

    for (const previous of clustersRef.current) {
      if (nextByKey.has(previous.key) || previous.lifecycle === "exiting")
        continue;
      clearTimer(previous.key);
      nextClusters.push({ ...previous, lifecycle: "exiting" });
      const timer = window.setTimeout(() => {
        timersRef.current.delete(previous.key);
        setClusters((current) => {
          const updated = current.filter(
            (cluster) =>
              cluster.key !== previous.key || cluster.lifecycle !== "exiting",
          );
          clustersRef.current = updated;
          return updated;
        });
      }, 280);
      timersRef.current.set(previous.key, timer);
    }

    clustersRef.current = nextClusters;
    setClusters(nextClusters);
    seededRef.current = true;
    wasEnabledRef.current = enabled;
  }, [alertsEnabled, enabled, options.symbol, scan]);

  useEffect(
    () => () => {
      timersRef.current.forEach((timer) => window.clearTimeout(timer));
      timersRef.current.clear();
    },
    [],
  );

  return { ...scan, clusters };
}
