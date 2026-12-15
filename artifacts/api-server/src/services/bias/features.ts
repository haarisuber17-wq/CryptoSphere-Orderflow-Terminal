import { BIAS_ENGINE_CONFIG } from "./config";
import { nextCandleStart } from "./timeframes";
import type {
  BiasCandle,
  BiasEngineConfig,
  BiasFeatureSet,
  BiasFlowSnapshot,
  BiasInvalidation,
  BiasTier,
  BiasTimeframe,
} from "./types";

interface Pivot {
  index: number;
  price: number;
  kind: "high" | "low";
}

export interface RawBiasAnalysis {
  features: BiasFeatureSet;
  direction: "BULLISH" | "BEARISH" | "NEUTRAL";
  invalidation: BiasInvalidation | null;
  strongShift: boolean;
}

function isValidCandle(candle: BiasCandle): boolean {
  return (
    [
      candle.time,
      candle.closeTime,
      candle.open,
      candle.high,
      candle.low,
      candle.close,
      candle.volume,
      candle.delta,
      candle.buyVolume,
    ].every(Number.isFinite) &&
    candle.closeTime >= candle.time &&
    candle.open > 0 &&
    candle.low > 0 &&
    candle.high >= candle.low &&
    candle.high >= Math.max(candle.open, candle.close) &&
    candle.low <= Math.min(candle.open, candle.close) &&
    candle.volume >= 0
  );
}

function trueRange(
  candle: BiasCandle,
  previousClose: number | undefined,
): number {
  return Math.max(
    candle.high - candle.low,
    previousClose == null ? 0 : Math.abs(candle.high - previousClose),
    previousClose == null ? 0 : Math.abs(candle.low - previousClose),
  );
}

function pivots(candles: readonly BiasCandle[]): Pivot[] {
  const found: Pivot[] = [];
  for (let index = 2; index < candles.length - 2; index += 1) {
    const candle = candles[index];
    if (!candle) continue;
    const window = candles.slice(index - 2, index + 3);
    const left = window.slice(0, 2);
    const right = window.slice(3);
    if (
      left.every((item) => candle.high > item.high) &&
      right.every((item) => candle.high >= item.high)
    ) {
      found.push({ index, price: candle.high, kind: "high" });
    }
    if (
      left.every((item) => candle.low < item.low) &&
      right.every((item) => candle.low <= item.low)
    ) {
      found.push({ index, price: candle.low, kind: "low" });
    }
  }
  return found;
}

function volumeProfile(candles: readonly BiasCandle[]) {
  if (!candles.length) return null;
  const low = Math.min(...candles.map((item) => item.low));
  const high = Math.max(...candles.map((item) => item.high));
  const span = Math.max(high - low, Number.EPSILON);
  const bins = Array.from({ length: 16 }, () => 0);
  const binWidth = span / bins.length;
  for (const candle of candles) {
    const candleRange = candle.high - candle.low;
    if (candleRange <= Number.EPSILON) {
      const index = Math.min(
        bins.length - 1,
        Math.floor((candle.close - low) / binWidth),
      );
      bins[index] = (bins[index] ?? 0) + candle.volume;
      continue;
    }

    const firstBin = Math.max(
      0,
      Math.min(bins.length - 1, Math.floor((candle.low - low) / binWidth)),
    );
    const lastBin = Math.max(
      0,
      Math.min(bins.length - 1, Math.floor((candle.high - low) / binWidth)),
    );
    const binsTouched = lastBin - firstBin + 1;
    for (let index = firstBin; index <= lastBin; index += 1) {
      const binLow = low + index * binWidth;
      const binHigh = binLow + binWidth;
      const overlap = Math.max(
        0,
        Math.min(candle.high, binHigh) - Math.max(candle.low, binLow),
      );
      const share =
        overlap > 0
          ? overlap / candleRange
          : 1 / binsTouched;
      bins[index] = (bins[index] ?? 0) + candle.volume * share;
    }
  }
  const total = bins.reduce((sum, item) => sum + item, 0);
  if (total <= 0) return null;
  const pocIndex = bins.indexOf(Math.max(...bins));
  let lower = pocIndex;
  let upper = pocIndex;
  let covered = bins[pocIndex] ?? 0;
  while (covered < total * 0.7 && (lower > 0 || upper < bins.length - 1)) {
    const below = lower > 0 ? (bins[lower - 1] ?? 0) : -1;
    const above = upper < bins.length - 1 ? (bins[upper + 1] ?? 0) : -1;
    if (above >= below && upper < bins.length - 1) {
      upper += 1;
      covered += bins[upper] ?? 0;
    } else if (lower > 0) {
      lower -= 1;
      covered += bins[lower] ?? 0;
    }
  }
  const binPrice = (index: number) =>
    low + ((index + 0.5) / bins.length) * span;
  return {
    poc: binPrice(pocIndex),
    vah: binPrice(upper),
    val: binPrice(lower),
  };
}

function vwap(candles: readonly BiasCandle[]): number | null {
  const volume = candles.reduce((sum, candle) => sum + candle.volume, 0);
  if (volume <= 0) return null;
  return (
    candles.reduce(
      (sum, candle) =>
        sum + ((candle.high + candle.low + candle.close) / 3) * candle.volume,
      0,
    ) / volume
  );
}

function cvdDivergence(
  candles: readonly BiasCandle[],
): "BULLISH" | "BEARISH" | null {
  const recent = candles.slice(-20);
  if (recent.length < 8) return null;
  const split = Math.floor(recent.length / 2);
  let running = 0;
  const cvd = recent.map((candle) => {
    running += candle.delta;
    return running;
  });
  const first = recent.slice(0, split);
  const second = recent.slice(split);
  const firstCvd = cvd.slice(0, split);
  const secondCvd = cvd.slice(split);
  const firstLow = Math.min(...first.map((candle) => candle.low));
  const secondLow = Math.min(...second.map((candle) => candle.low));
  const firstHigh = Math.max(...first.map((candle) => candle.high));
  const secondHigh = Math.max(...second.map((candle) => candle.high));
  const firstCvdLow = Math.min(...firstCvd);
  const secondCvdLow = Math.min(...secondCvd);
  const firstCvdHigh = Math.max(...firstCvd);
  const secondCvdHigh = Math.max(...secondCvd);
  const volume = recent.reduce((sum, candle) => sum + candle.volume, 0);
  const priceSwing = 0.001;
  if (
    secondLow <= firstLow * (1 - priceSwing) &&
    secondCvdLow - firstCvdLow >= volume * 0.04
  )
    return "BULLISH";
  if (
    secondHigh >= firstHigh * (1 + priceSwing) &&
    firstCvdHigh - secondCvdHigh >= volume * 0.04
  )
    return "BEARISH";
  return null;
}

function findRecentZones(
  candles: readonly BiasCandle[],
  config: BiasEngineConfig,
) {
  let fairValueGap: BiasFeatureSet["fairValueGap"] = null;
  for (
    let index = candles.length - 1;
    index >= Math.max(2, candles.length - 12);
    index -= 1
  ) {
    const current = candles[index];
    const twoBack = candles[index - 2];
    if (!current || !twoBack) continue;
    const candidate =
      current.low > twoBack.high
        ? {
            direction: "BULLISH" as const,
            low: twoBack.high,
            high: current.low,
          }
        : current.high < twoBack.low
          ? {
              direction: "BEARISH" as const,
              low: current.high,
              high: twoBack.low,
            }
          : null;
    if (!candidate) continue;
    const mitigated = candles
      .slice(index + 1)
      .some(
        (candle) =>
          candle.low <= candidate.high && candle.high >= candidate.low,
      );
    if (!mitigated) {
      fairValueGap = candidate;
      break;
    }
  }

  let orderBlock: BiasFeatureSet["orderBlock"] = null;
  for (
    let index = candles.length - 2;
    index >= Math.max(0, candles.length - 14);
    index -= 1
  ) {
    const impulse = candles[index + 1];
    const candidate = candles[index];
    if (!impulse || !candidate) continue;
    const body = Math.abs(impulse.close - impulse.open);
    const range = Math.max(impulse.high - impulse.low, Number.EPSILON);
    if (body / range < config.displacementBodyRatio) continue;
    if (impulse.close > impulse.open && candidate.close < candidate.open) {
      const zone = {
        direction: "BULLISH" as const,
        low: candidate.low,
        high: Math.max(candidate.open, candidate.close),
      };
      const mitigated = candles
        .slice(index + 2)
        .some((candle) => candle.low <= zone.high && candle.high >= zone.low);
      if (!mitigated) {
        orderBlock = zone;
        break;
      }
    }
    if (impulse.close < impulse.open && candidate.close > candidate.open) {
      const zone = {
        direction: "BEARISH" as const,
        low: Math.min(candidate.open, candidate.close),
        high: candidate.high,
      };
      const mitigated = candles
        .slice(index + 2)
        .some((candle) => candle.low <= zone.high && candle.high >= zone.low);
      if (!mitigated) {
        orderBlock = zone;
        break;
      }
    }
  }
  return { fairValueGap, orderBlock };
}

function calculateOiDeltaQuadrant(
  flow: BiasFlowSnapshot,
  deltaShare: number,
  now: number,
  config: BiasEngineConfig,
): BiasFeatureSet["oiDeltaQuadrant"] {
  const oiChange = flow.openInterestChangePct;
  if (
    flow.openInterestPreviousObservedAt == null ||
    flow.openInterestObservedAt == null ||
    flow.openInterestObservedAt <= flow.openInterestPreviousObservedAt ||
    flow.openInterestObservedAt - flow.openInterestPreviousObservedAt >
      config.openInterestMaxComparisonWindowMs ||
    now - flow.openInterestObservedAt > config.openInterestStaleAfterMs
  )
    return null;
  if (
    oiChange == null ||
    Math.abs(oiChange) < 0.25 ||
    Math.abs(deltaShare) < 0.04
  ) {
    return oiChange == null ? null : "UNCONFIRMED";
  }
  if (oiChange > 0) return deltaShare > 0 ? "LONG_BUILDUP" : "SHORT_BUILDUP";
  return deltaShare > 0 ? "SHORT_COVER" : "LONG_LIQUIDATION";
}

function equalLiquidityLevel(
  points: readonly Pivot[],
  tolerance: number,
): number | null {
  const recent = points.slice(-8);
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const point = recent[index];
    if (!point) continue;
    const equal = recent
      .slice(0, index)
      .find((other) => Math.abs(point.price - other.price) <= tolerance);
    if (equal) return (point.price + equal.price) / 2;
  }
  return null;
}

function nearestLiquidity(
  currentPrice: number,
  swingPoints: readonly Pivot[],
  majorLevels: readonly number[],
  direction: "BULLISH" | "BEARISH" | "NEUTRAL",
): number | null {
  const allLevels = swingPoints
    .map((point) => point.price)
    .concat(majorLevels)
    .filter((price) => Number.isFinite(price) && price !== currentPrice);
  const levels = allLevels.filter((price) =>
    direction === "BULLISH"
      ? price > currentPrice
      : direction === "BEARISH"
        ? price < currentPrice
        : true,
  );
  if (!levels.length) return null;
  return levels.reduce((nearest, level) =>
    Math.abs(level - currentPrice) < Math.abs(nearest - currentPrice)
      ? level
      : nearest,
  );
}

function tierForTimeframe(timeframe: BiasTimeframe): BiasTier {
  if (timeframe === "1M" || timeframe === "1W" || timeframe === "1D") {
    return "MACRO";
  }
  if (timeframe === "4H" || timeframe === "1H" || timeframe === "15m") {
    return "INTRADAY";
  }
  return "MICRO";
}

function hourInTimeZone(timestamp: number, timeZone: string): number {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    hourCycle: "h23",
  })
    .formatToParts(new Date(timestamp))
    .find((part) => part.type === "hour")?.value;
  return hour == null ? 0 : Number(hour);
}

function marketSession(timestamp: number): BiasFeatureSet["session"] {
  const london = hourInTimeZone(timestamp, "Europe/London");
  const newYork = hourInTimeZone(timestamp, "America/New_York");
  const londonActive = london >= 8 && london < 17;
  const newYorkActive = newYork >= 8 && newYork < 17;
  if (londonActive && newYorkActive) return "OVERLAP";
  if (londonActive) return "LONDON";
  if (newYorkActive) return "NEW_YORK";
  const utcHour = new Date(timestamp).getUTCHours();
  return utcHour >= 0 && utcHour < 8 ? "ASIA" : "QUIET";
}

export function analyzeBiasFeatures(
  sourceCandles: readonly BiasCandle[],
  timeframe: BiasTimeframe,
  flow: BiasFlowSnapshot,
  lastCandleAt: number | null,
  now: number,
  config: BiasEngineConfig = BIAS_ENGINE_CONFIG,
  allCandles?: Readonly<Record<BiasTimeframe, readonly BiasCandle[]>>,
  feedFreshnessMs = config.staleAfterMs,
): RawBiasAnalysis {
  const emptyFeatures: BiasFeatureSet = {
    score: 0,
    tier: tierForTimeframe(timeframe),
    structure: "INSUFFICIENT",
    bos: null,
    choch: null,
    sweep: null,
    trappedSide: null,
    displacement: null,
    equilibrium: null,
    valueLocation: null,
    fairValueGap: null,
    orderBlock: null,
    volumeProfile: null,
    vwap: null,
    cvdAlignment: null,
    absorption: null,
    oiDeltaQuadrant: null,
    liquidityLevels: {
      pdh: null,
      pdl: null,
      pwh: null,
      pwl: null,
      pmh: null,
      pml: null,
      eqh: null,
      eql: null,
      swingHigh: null,
      swingLow: null,
    },
    nextLiquidityDraw: null,
    session: "QUIET",
    reliability: 0,
  };
  const stale =
    lastCandleAt == null ||
    now - lastCandleAt > feedFreshnessMs ||
    !Number.isFinite(lastCandleAt);
  const selected = sourceCandles
    .filter((candle) => isValidCandle(candle))
    .filter(
      (candle) =>
        config.evaluationMode === "FORMING_CANDLE_PREVIEW" || candle.closed,
    )
    .sort((left, right) => left.time - right.time)
    .slice(-240);
  if (
    stale ||
    selected.length < config.minimumHistoryBars[timeframe] ||
    selected.length < 8
  ) {
    return {
      features: emptyFeatures,
      direction: "NEUTRAL",
      invalidation: null,
      strongShift: false,
    };
  }

  const recent = selected.slice(-60);
  const latest = recent[recent.length - 1];
  if (!latest) {
    return {
      features: emptyFeatures,
      direction: "NEUTRAL",
      invalidation: null,
      strongShift: false,
    };
  }
  const tier = tierForTimeframe(timeframe);
  const swingPoints = pivots(recent);
  const swingHighs = swingPoints.filter((point) => point.kind === "high");
  const swingLows = swingPoints.filter((point) => point.kind === "low");
  const lastHigh = swingHighs[swingHighs.length - 1];
  const priorHigh = swingHighs[swingHighs.length - 2];
  const lastLow = swingLows[swingLows.length - 1];
  const priorLow = swingLows[swingLows.length - 2];
  const structure =
    lastHigh && priorHigh && lastLow && priorLow
      ? lastHigh.price > priorHigh.price && lastLow.price > priorLow.price
        ? "HH_HL"
        : lastHigh.price < priorHigh.price && lastLow.price < priorLow.price
          ? "LH_LL"
          : "RANGE"
      : "RANGE";

  const ranges = recent.map((candle, index) =>
    trueRange(candle, recent[index - 1]?.close),
  );
  const priorRanges = ranges.slice(-25, -5);
  const atr =
    ranges.slice(-14).reduce((sum, value) => sum + value, 0) /
    Math.max(1, ranges.slice(-14).length);
  const averageRange =
    priorRanges.reduce((sum, value) => sum + value, 0) /
    Math.max(1, priorRanges.length);
  const priorAtrRanges = ranges.slice(-15, -1);
  const priorAtr =
    priorAtrRanges.reduce((sum, value) => sum + value, 0) /
    Math.max(1, priorAtrRanges.length);
  const priorVolume =
    recent.slice(-25, -5).reduce((sum, candle) => sum + candle.volume, 0) /
    Math.max(1, recent.slice(-25, -5).length);
  const bodyRatio =
    Math.abs(latest.close - latest.open) /
    Math.max(latest.high - latest.low, Number.EPSILON);
  const volumeRatio = latest.volume / Math.max(priorVolume, Number.EPSILON);
  const isDisplacement =
    bodyRatio >= config.displacementBodyRatio &&
    trueRange(latest, recent[recent.length - 2]?.close) >=
      Math.max(priorAtr, Number.EPSILON) * config.displacementRangeAtr &&
    volumeRatio >= config.displacementVolumeRatio;
  const displacement = isDisplacement
    ? latest.close > latest.open
      ? "BULLISH"
      : "BEARISH"
    : null;

  const bos =
    lastHigh && latest.close > lastHigh.price
      ? "BULLISH"
      : lastLow && latest.close < lastLow.price
        ? "BEARISH"
        : null;
  const choch =
    structure === "LH_LL" && bos === "BULLISH"
      ? "BULLISH"
      : structure === "HH_HL" && bos === "BEARISH"
        ? "BEARISH"
        : null;

  let sweep: BiasFeatureSet["sweep"] = null;
  for (const candle of recent.slice(-config.sweepLookbackBars)) {
    if (
      lastLow &&
      candle.low < lastLow.price - atr * config.wickToleranceAtr &&
      candle.close > lastLow.price
    ) {
      sweep = "BULLISH";
    } else if (
      lastHigh &&
      candle.high > lastHigh.price + atr * config.wickToleranceAtr &&
      candle.close < lastHigh.price
    ) {
      sweep = "BEARISH";
    }
  }

  const rangeCandles = recent.slice(-50);
  const rangeHigh = Math.max(...rangeCandles.map((candle) => candle.high));
  const rangeLow = Math.min(...rangeCandles.map((candle) => candle.low));
  const equilibrium = (rangeHigh + rangeLow) / 2;
  const rangePosition =
    (latest.close - rangeLow) / Math.max(rangeHigh - rangeLow, Number.EPSILON);
  const valueLocation =
    rangePosition < 0.5
      ? "DISCOUNT"
      : rangePosition > 0.5
        ? "PREMIUM"
        : "EQUILIBRIUM";
  const profile = volumeProfile(rangeCandles);
  const dayStart =
    Math.floor(latest.time / (24 * 60 * 60_000)) * (24 * 60 * 60_000);
  const sessionCandles =
    tierForTimeframe(timeframe) !== "MACRO"
      ? recent.filter((candle) => candle.time >= dayStart)
      : rangeCandles;
  const sessionVwap = vwap(
    sessionCandles.length ? sessionCandles : rangeCandles,
  );
  const { fairValueGap, orderBlock } = findRecentZones(recent, config);
  const totalVolume = recent
    .slice(-20)
    .reduce((sum, candle) => sum + candle.volume, 0);
  const totalDelta = recent
    .slice(-20)
    .reduce((sum, candle) => sum + candle.delta, 0);
  const deltaShare = totalDelta / Math.max(totalVolume, Number.EPSILON);
  const priceChange =
    recent[recent.length - 1]!.close -
    recent[Math.max(0, recent.length - 20)]!.open;
  const cvdAlignment =
    tier === "MICRO"
      ? (cvdDivergence(recent) ??
        (deltaShare > 0.06 && priceChange > 0
          ? "BULLISH"
          : deltaShare < -0.06 && priceChange < 0
            ? "BEARISH"
            : null))
      : null;

  const bookFresh =
    tier === "MICRO" &&
    flow.bookSource === "DEPTH" &&
    flow.bookObservedAt != null &&
    now - flow.bookObservedAt <= config.bookStaleAfterMs &&
    flow.depthPersistence != null;
  const bidQty = bookFresh
    ? flow.bids.slice(0, 15).reduce((sum, level) => sum + level.qty, 0)
    : 0;
  const askQty = bookFresh
    ? flow.asks.slice(0, 15).reduce((sum, level) => sum + level.qty, 0)
    : 0;
  const flowWindow = recent.slice(-4);
  const windowVolume = flowWindow.reduce(
    (sum, candle) => sum + candle.volume,
    0,
  );
  const windowDelta = flowWindow.reduce((sum, candle) => sum + candle.delta, 0);
  const windowMove =
    (flowWindow[flowWindow.length - 1]?.close ?? latest.close) -
    (flowWindow[0]?.open ?? latest.open);
  const absorption =
    bookFresh &&
    Math.abs(windowMove) <= atr * 0.2 &&
    flow.depthPersistence != null
      ? windowDelta < -windowVolume * 0.2 &&
        flow.depthPersistence.bid >= config.minimumDepthPersistence &&
        bidQty >= askQty * config.absorptionDepthImbalanceRatio
        ? "BULLISH"
        : windowDelta > windowVolume * 0.2 &&
            flow.depthPersistence.ask >= config.minimumDepthPersistence &&
            askQty >= bidQty * config.absorptionDepthImbalanceRatio
          ? "BEARISH"
          : null
      : null;
  const oiWindowCandles =
    flow.openInterestPreviousObservedAt == null ||
    flow.openInterestObservedAt == null
      ? []
      : recent.filter(
          (candle) =>
            candle.time <= flow.openInterestObservedAt! &&
            candle.closeTime >= flow.openInterestPreviousObservedAt!,
        );
  const oiWindowVolume = oiWindowCandles.reduce(
    (sum, candle) => sum + candle.volume,
    0,
  );
  const oiWindowDeltaShare =
    oiWindowVolume > 0
      ? oiWindowCandles.reduce((sum, candle) => sum + candle.delta, 0) /
        oiWindowVolume
      : 0;
  const oiDeltaQuadrant =
    tier === "MICRO"
      ? calculateOiDeltaQuadrant(flow, oiWindowDeltaShare, now, config)
      : null;
  const equalHigh = equalLiquidityLevel(
    swingHighs,
    atr * config.equalLevelToleranceAtr,
  );
  const equalLow = equalLiquidityLevel(
    swingLows,
    atr * config.equalLevelToleranceAtr,
  );
  const daily = allCandles?.["1D"].filter((candle) => candle.closed) ?? [];
  const weekly = allCandles?.["1W"].filter((candle) => candle.closed) ?? [];
  const monthly = allCandles?.["1M"].filter((candle) => candle.closed) ?? [];
  const priorDay = daily[daily.length - 1];
  const priorWeek = weekly[weekly.length - 1];
  const priorMonth = monthly[monthly.length - 1];
  const liquidityLevels = {
    pdh: priorDay?.high ?? null,
    pdl: priorDay?.low ?? null,
    pwh: priorWeek?.high ?? null,
    pwl: priorWeek?.low ?? null,
    pmh: priorMonth?.high ?? null,
    pml: priorMonth?.low ?? null,
    eqh: equalHigh,
    eql: equalLow,
    swingHigh: lastHigh?.price ?? null,
    swingLow: lastLow?.price ?? null,
  };
  const majorLevels = Object.values(liquidityLevels).filter(
    (price): price is number => price != null,
  );
  const nearestDraw = nearestLiquidity(
    latest.close,
    swingPoints,
    majorLevels,
    "NEUTRAL",
  );
  const gaps = recent.slice(1).reduce((count, candle, index) => {
    const previous = recent[index];
    if (!previous) return count;
    return candle.time > nextCandleStart(previous.time, timeframe)
      ? count + 1
      : count;
  }, 0);

  let score = structure === "HH_HL" ? 1.15 : structure === "LH_LL" ? -1.15 : 0;
  if (bos) score += bos === "BULLISH" ? 1.4 : -1.4;
  if (choch) score += choch === "BULLISH" ? 0.9 : -0.9;
  if (displacement) score += displacement === "BULLISH" ? 0.8 : -0.8;
  if (sweep) score += sweep === "BULLISH" ? 0.7 : -0.7;
  if (valueLocation === "DISCOUNT") score += 0.45;
  if (valueLocation === "PREMIUM") score -= 0.45;
  if (cvdAlignment) score += cvdAlignment === "BULLISH" ? 0.55 : -0.55;
  if (absorption) score += absorption === "BULLISH" ? 0.45 : -0.45;
  const previousClose = recent[recent.length - 2]?.close;
  if (sessionVwap != null && previousClose != null) {
    if (latest.close > sessionVwap && previousClose <= sessionVwap)
      score += 0.4;
    else if (latest.close < sessionVwap && previousClose >= sessionVwap)
      score -= 0.4;
    else if (latest.close > sessionVwap) score += 0.15;
    else if (latest.close < sessionVwap) score -= 0.15;
  }
  if (profile) {
    if (latest.close > profile.vah) score += 0.2;
    else if (latest.close < profile.val) score -= 0.2;
    else if (latest.close > profile.poc) score += 0.1;
    else if (latest.close < profile.poc) score -= 0.1;
  }
  const zoneDistance = (zone: { low: number; high: number } | null) =>
    zone == null
      ? Infinity
      : latest.close < zone.low
        ? zone.low - latest.close
        : latest.close > zone.high
          ? latest.close - zone.high
          : 0;
  let zoneSignal: "BULLISH" | "BEARISH" | null = null;
  for (const zone of [fairValueGap, orderBlock]) {
    if (!zone || zoneDistance(zone) > atr * 0.25) continue;
    score += zone.direction === "BULLISH" ? 0.25 : -0.25;
    zoneSignal ??= zone.direction;
  }
  if (nearestDraw != null) {
    score += nearestDraw > latest.close ? 0.15 : -0.15;
  }
  if (oiDeltaQuadrant === "LONG_BUILDUP" || oiDeltaQuadrant === "SHORT_COVER") {
    score += 0.25;
  } else if (
    oiDeltaQuadrant === "SHORT_BUILDUP" ||
    oiDeltaQuadrant === "LONG_LIQUIDATION"
  ) {
    score -= 0.25;
  }
  if (
    tier === "MICRO" &&
    flow.fundingRate != null &&
    flow.fundingObservedAt != null &&
    now - flow.fundingObservedAt <= config.fundingStaleAfterMs &&
    Math.abs(flow.fundingRate) >= config.extremeFundingRate
  ) {
    score += flow.fundingRate > 0 ? -0.2 : 0.2;
  }
  if (bidQty + askQty > 0) {
    score += ((bidQty - askQty) / (bidQty + askQty)) * 0.25;
  }

  const session = marketSession(latest.time);
  if (tier !== "MACRO") {
    const utcHour = new Date(latest.time).getUTCHours();
    if (session === "QUIET") {
      score -= Math.sign(score) * config.sessionPenalty;
    } else if (session === "ASIA") {
      score -= Math.sign(score) * config.sessionPenalty * 0.5;
    } else if (session === "OVERLAP") {
      score += Math.sign(score) * 0.1;
    }
    if (utcHour >= 6 && utcHour < 21) {
      const asianSession = selected.filter((candle) => {
        const candleHour = new Date(candle.time).getUTCHours();
        return (
          candle.time >= dayStart &&
          candle.time < dayStart + 6 * 60 * 60_000 &&
          candleHour < 6
        );
      });
      if (asianSession.length) {
        const asianHigh = Math.max(
          ...asianSession.map((candle) => candle.high),
        );
        const asianLow = Math.min(...asianSession.map((candle) => candle.low));
        if (latest.close > asianHigh) score += 0.2;
        else if (latest.close < asianLow) score -= 0.2;
      }
    }
  }
  const reliability = Math.max(0, 1 - gaps / Math.max(1, recent.length - 1));
  if (reliability < 0.7) score = 0;

  const scoreThreshold = config.directionalScoreThresholdByTier[tier];
  const scoredDirection =
    score >= scoreThreshold
      ? "BULLISH"
      : score <= -scoreThreshold
        ? "BEARISH"
        : "NEUTRAL";
  const structureSignal =
    bos ??
    (structure === "HH_HL"
      ? "BULLISH"
      : structure === "LH_LL"
        ? "BEARISH"
        : null);
  const valueSignal =
    valueLocation === "DISCOUNT"
      ? "BULLISH"
      : valueLocation === "PREMIUM"
        ? "BEARISH"
        : null;
  const flowSignal =
    cvdAlignment ??
    absorption ??
    (oiDeltaQuadrant === "LONG_BUILDUP" ||
    oiDeltaQuadrant === "SHORT_COVER"
      ? "BULLISH"
      : oiDeltaQuadrant === "SHORT_BUILDUP" ||
          oiDeltaQuadrant === "LONG_LIQUIDATION"
        ? "BEARISH"
        : null);
  const evidenceGroups = [
    structureSignal,
    displacement,
    sweep ?? zoneSignal,
    valueSignal,
    flowSignal,
  ];
  const alignedGroups =
    scoredDirection === "NEUTRAL"
      ? 0
      : evidenceGroups.filter((signal) => signal === scoredDirection).length;
  const opposingGroups =
    scoredDirection === "NEUTRAL"
      ? 0
      : evidenceGroups.filter(
          (signal) => signal != null && signal !== scoredDirection,
        ).length;
  const hasPrimaryConfirmation =
    structureSignal === scoredDirection || displacement === scoredDirection;
  const hasSecondaryConfirmation =
    sweep === scoredDirection ||
    zoneSignal === scoredDirection ||
    flowSignal === scoredDirection;
  const strongShift =
    choch != null && choch === displacement && bos === choch;
  const direction =
    scoredDirection !== "NEUTRAL" &&
    (strongShift ||
      (alignedGroups >= config.minimumDirectionalGroupsByTier[tier] &&
        hasPrimaryConfirmation &&
        hasSecondaryConfirmation &&
        opposingGroups < 2))
      ? scoredDirection
      : "NEUTRAL";
  const trappedSide =
    sweep === "BULLISH" ? "SELLERS" : sweep === "BEARISH" ? "BUYERS" : null;
  const nextLiquidityDraw = nearestLiquidity(
    latest.close,
    swingPoints,
    majorLevels,
    direction,
  );
  const invalidation =
    direction === "BULLISH"
      ? { direction: "BULLISH" as const, price: lastLow?.price ?? rangeLow }
      : direction === "BEARISH"
        ? { direction: "BEARISH" as const, price: lastHigh?.price ?? rangeHigh }
        : null;
  return {
    features: {
      score,
      tier,
      structure,
      bos,
      choch,
      sweep,
      trappedSide,
      displacement,
      equilibrium,
      valueLocation,
      fairValueGap,
      orderBlock,
      volumeProfile: profile,
      vwap: sessionVwap,
      cvdAlignment,
      absorption,
      oiDeltaQuadrant,
      liquidityLevels,
      nextLiquidityDraw,
      session,
      reliability,
    },
    direction: reliability >= 0.7 ? direction : "NEUTRAL",
    invalidation,
    strongShift,
  };
}
