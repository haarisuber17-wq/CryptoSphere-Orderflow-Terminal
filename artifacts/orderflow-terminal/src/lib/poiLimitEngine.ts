import {
  POI_TIMEFRAMES,
  type PoiAdaptiveBaseline,
  type PoiHeavyLimitLevel,
  type PoiLimitLevelHit,
  type PoiLimitLevel,
  type PoiLevelSide,
  type PoiTimeframe,
} from "@/types/poiLimitAlerts";

const TIMEFRAME_SET = new Set<string>(POI_TIMEFRAMES);

export function isPoiTimeframe(value: unknown): value is PoiTimeframe {
  return typeof value === "string" && TIMEFRAME_SET.has(value);
}

export function isValidPoiLevel(level: PoiLimitLevel): boolean {
  return (
    (level.side === "buy" || level.side === "sell") &&
    isPoiTimeframe(level.timeframe) &&
    Number.isFinite(level.price) &&
    level.price > 0 &&
    Number.isFinite(level.sizeUsd) &&
    level.sizeUsd > 0
  );
}

export function getPoiLevelKey(
  symbol: string,
  side: PoiLevelSide,
  price: number,
  tickSize: number | null | undefined,
): string {
  const quantum =
    tickSize != null && Number.isFinite(tickSize) && tickSize > 0
      ? tickSize
      : Math.max(Math.abs(price) * 1e-8, 1e-8);
  return `${symbol}|${side}|${Math.round(price / quantum)}`;
}

function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export function getAdaptivePoiBaseline(
  samples: readonly number[],
  multiplier: number,
  startedAt: number | null,
  warmedUp: boolean,
): PoiAdaptiveBaseline {
  const validSamples = samples.filter(
    (value) => Number.isFinite(value) && value > 0,
  );
  const medianUsd = median(validSamples);
  const madUsd = median(
    validSamples.map((value) => Math.abs(value - medianUsd)),
  );
  const safeMultiplier =
    Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 3;
  const thresholdUsd =
    medianUsd > 0
      ? Math.max(
          medianUsd * safeMultiplier,
          medianUsd + madUsd * safeMultiplier,
        )
      : Number.POSITIVE_INFINITY;

  return {
    medianUsd,
    madUsd,
    thresholdUsd,
    sampleCount: validSamples.length,
    startedAt,
    warmedUp,
  };
}

export function getPoiSnapshotSignature(
  levels: readonly PoiLimitLevel[],
): string {
  return levels
    .filter(isValidPoiLevel)
    .map(
      (level) =>
        `${level.side}:${level.price}:${level.sizeUsd}:${level.source ?? "order-book"}`,
    )
    .sort()
    .join(";");
}

export function getPoiBaselineSamples(
  levels: readonly PoiLimitLevel[],
): number[] {
  return levels
    .filter(
      (level) =>
        isValidPoiLevel(level) && (level.source ?? "order-book") !== "swing",
    )
    .map((level) => level.sizeUsd);
}

export function aggregatePoiDepthLevels(
  levels: readonly PoiLimitLevel[],
  currentPrice: number,
  tickSize: number | null | undefined,
): PoiLimitLevel[] {
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return [...levels];
  }
  const bucketWidth = Math.max(
    tickSize != null && Number.isFinite(tickSize) && tickSize > 0
      ? tickSize * 5
      : 0,
    currentPrice * 0.00002,
  );
  const grouped = new Map<
    string,
    { level: PoiLimitLevel; totalUsd: number; anchorNotionalUsd: number }
  >();

  for (const level of levels) {
    if (!isValidPoiLevel(level) || level.source === "swing") continue;
    const directionalDistance =
      level.side === "sell"
        ? level.price - currentPrice
        : currentPrice - level.price;
    const bucket = Math.floor(directionalDistance / bucketWidth);
    const key = `${level.side}|${level.timeframe}|${bucket}`;
    const current = grouped.get(key);
    if (current) {
      current.totalUsd += level.sizeUsd;
      if (level.sizeUsd > current.anchorNotionalUsd) {
        current.level = level;
        current.anchorNotionalUsd = level.sizeUsd;
      }
    } else {
      grouped.set(key, {
        level,
        totalUsd: level.sizeUsd,
        anchorNotionalUsd: level.sizeUsd,
      });
    }
  }

  const aggregates = [...grouped.values()].map(({ level, totalUsd }) => ({
    ...level,
    sizeUsd: totalUsd,
  }));
  const structuralLevels = levels.filter(
    (level) => isValidPoiLevel(level) && level.source === "swing",
  );
  return [...aggregates, ...structuralLevels].sort(
    (a, b) => a.price - b.price,
  );
}

export function selectHeavyPoiLevels(
  symbol: string,
  currentPrice: number,
  levels: readonly PoiLimitLevel[],
  baseline: PoiAdaptiveBaseline,
  tickSize: number | null | undefined,
  maximumPerSide: number,
  hitTolerancePct: number,
  minimumOuterDistancePct: number,
  minimumSizeUsdBySide?: Partial<Record<PoiLevelSide, number>>,
): PoiHeavyLimitLevel[] {
  const hasSizeOverrides = minimumSizeUsdBySide != null;
  if (
    (!baseline.warmedUp && !hasSizeOverrides) ||
    (baseline.medianUsd <= 0 && !hasSizeOverrides) ||
    !Number.isFinite(currentPrice) ||
    currentPrice <= 0
  ) {
    return [];
  }

  const strongestByPrice = new Map<string, PoiLimitLevel>();
  for (const level of levels) {
    if (!isValidPoiLevel(level)) continue;
    const side: PoiLevelSide | null =
      level.price > currentPrice
        ? "sell"
        : level.price < currentPrice
          ? "buy"
          : null;
    if (!side) continue;
    const sideMinimum = hasSizeOverrides
      ? minimumSizeUsdBySide[side]
      : baseline.thresholdUsd;
    const minimumSizeUsd =
      typeof sideMinimum === "number" &&
      (Number.isFinite(sideMinimum) || sideMinimum === Number.POSITIVE_INFINITY)
        ? sideMinimum
        : Number.POSITIVE_INFINITY;
    if (level.sizeUsd < minimumSizeUsd) continue;
    const directionalLevel = { ...level, side };
    const key = getPoiLevelKey(symbol, side, level.price, tickSize);
    const previous = strongestByPrice.get(key);
    if (!previous || level.sizeUsd > previous.sizeUsd) {
      strongestByPrice.set(key, directionalLevel);
    }
  }

  const tolerancePct =
    Number.isFinite(hitTolerancePct) && hitTolerancePct > 0
      ? hitTolerancePct
      : 0.0005;
  const heavy = [...strongestByPrice.entries()].map(([key, level]) => {
    const minimumSizeUsd =
      minimumSizeUsdBySide?.[level.side] ?? baseline.thresholdUsd;
    const baselineUsd =
      baseline.medianUsd > 0
        ? baseline.medianUsd
        : Number.isFinite(minimumSizeUsd) && minimumSizeUsd > 0
          ? minimumSizeUsd / 3
          : 1;
    return {
      ...level,
      key,
      baselineUsd,
      baselineMultiple: level.sizeUsd / baselineUsd,
      toleranceUsd: Math.max(
        tickSize != null && Number.isFinite(tickSize) && tickSize > 0
          ? tickSize
          : 0,
        level.price * tolerancePct,
      ),
    };
  });
  const maximum = Math.min(
    3,
    Math.max(1, Number.isFinite(maximumPerSide) ? Math.floor(maximumPerSide) : 3),
  );
  const outerDistancePct =
    Number.isFinite(minimumOuterDistancePct) && minimumOuterDistancePct >= 0
      ? minimumOuterDistancePct
      : 0;
  const outerDistance = Math.max(
    tickSize != null && Number.isFinite(tickSize) && tickSize > 0
      ? tickSize * 2
      : 0,
    currentPrice * outerDistancePct,
  );
  const above = heavy
    .filter(
      (level) => {
        return (
          level.side === "sell" &&
          level.price > currentPrice &&
          level.price >= currentPrice + outerDistance
        );
      },
    )
    .sort((a, b) => b.sizeUsd - a.sizeUsd)
    .slice(0, maximum);
  const below = heavy
    .filter(
      (level) => {
        return (
          level.side === "buy" &&
          level.price < currentPrice &&
          level.price <= currentPrice - outerDistance
        );
      },
    )
    .sort((a, b) => b.sizeUsd - a.sizeUsd)
    .slice(0, maximum);

  return [...above, ...below].sort((a, b) => a.price - b.price);
}

export function didPriceEnterPoi(
  previousPrice: number,
  currentPrice: number,
  levelPrice: number,
  toleranceUsd: number,
): boolean {
  const wasInside = Math.abs(previousPrice - levelPrice) <= toleranceUsd;
  const isInside = Math.abs(currentPrice - levelPrice) <= toleranceUsd;
  const crossedUp =
    previousPrice < levelPrice - toleranceUsd &&
    currentPrice > levelPrice + toleranceUsd;
  const crossedDown =
    previousPrice > levelPrice + toleranceUsd &&
    currentPrice < levelPrice - toleranceUsd;

  return (!wasInside && isInside) || crossedUp || crossedDown;
}

export function formatPoiUsd(value: number): string {
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${Math.round(value / 1e3)}K`;
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

export function formatPoiTimeframe(timeframe: PoiTimeframe): string {
  return timeframe.endsWith("h")
    ? `${timeframe.slice(0, -1)}H`
    : timeframe;
}

function formatSpokenUsd(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)} बिलियन डॉलर`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)} मिलियन डॉलर`;
  if (value >= 1e3) return `${Math.round(value / 1e3)} हजार डॉलर`;
  return `${Math.round(value)} डॉलर`;
}

export function createPoiHitSpeech(hit: PoiLimitLevelHit): string {
  const price = hit.price.toLocaleString("en-IN", {
    maximumFractionDigits: 8,
  });
  const size = formatSpokenUsd(hit.sizeUsd);

  return hit.side === "buy"
    ? `बाय लिमिट लेवल ${price} पर प्राइस पहुँचा, ${size} की लिमिट मौजूद`
    : `सेल लिमिट लेवल ${price} पर प्राइस हिट हुआ, ${size} की सेल लिमिट मौजूद`;
}
