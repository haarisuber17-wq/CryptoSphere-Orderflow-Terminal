import {
  BIAS_ENGINE_CONFIG,
  INTRADAY_TIMEFRAMES,
  MACRO_TIMEFRAMES,
  MICRO_TIMEFRAMES,
  TIMEFRAME_ORDER,
} from "./config";
import { analyzeBiasFeatures, type RawBiasAnalysis } from "./features";
import { candleBucketStart, nextCandleStart } from "./timeframes";
import type {
  BiasDirection,
  BiasEngineConfig,
  BiasEvaluation,
  BiasMarketSnapshot,
  BiasTimeframe,
  BiasTimeframeState,
  BiasTimeframeStore,
} from "./types";

export interface BiasAnalysisCacheEntry {
  signature: string;
  analysis: RawBiasAnalysis;
}

export type BiasAnalysisCache = Map<BiasTimeframe, BiasAnalysisCacheEntry>;

function freshnessLimit(
  market: BiasMarketSnapshot,
  timeframe: BiasTimeframe,
  config: BiasEngineConfig,
): number {
  return market.feed.candleSource[timeframe]?.endsWith("REST") === true
    ? config.restStaleAfterMs
    : config.staleAfterMs;
}

export function candleFreshnessLimit(
  market: BiasMarketSnapshot,
  timeframe: BiasTimeframe,
  now: number,
  config: BiasEngineConfig,
): number {
  const bucketStart = candleBucketStart(now, timeframe);
  const timeframeDuration = nextCandleStart(bucketStart, timeframe) - bucketStart;
  return Math.max(
    freshnessLimit(market, timeframe, config),
    timeframeDuration * 2,
  );
}

function isTimeframeFeedFresh(
  market: BiasMarketSnapshot,
  timeframe: BiasTimeframe,
  now: number,
  config: BiasEngineConfig,
): boolean {
  const feedFreshnessMs = freshnessLimit(market, timeframe, config);
  const candleFreshnessMs = candleFreshnessLimit(
    market,
    timeframe,
    now,
    config,
  );
  const lastCandleAt = market.feed.lastCandleAt[timeframe];
  const lastMessageAt = market.feed.lastMessageAt;
  return (
    market.feed.connected &&
    market.feed.candleSource[timeframe] != null &&
    lastCandleAt != null &&
    Number.isFinite(lastCandleAt) &&
    now - lastCandleAt <= candleFreshnessMs &&
    lastMessageAt != null &&
    Number.isFinite(lastMessageAt) &&
    now - lastMessageAt <= feedFreshnessMs
  );
}

function emptyTimeframeState(): BiasTimeframeState {
  return {
    direction: "NEUTRAL",
    candidate: "NEUTRAL",
    candidateBars: 0,
    lastEvaluatedCandleTime: null,
    invalidation: null,
  };
}

export function createBiasState(): BiasTimeframeStore {
  return Object.fromEntries(
    TIMEFRAME_ORDER.map((timeframe) => [timeframe, emptyTimeframeState()]),
  ) as BiasTimeframeStore;
}

function weightedConsensus(
  states: BiasTimeframeStore,
  frames: readonly BiasTimeframe[],
  weights: Readonly<Record<BiasTimeframe, number>>,
  threshold: number,
): BiasDirection | null {
  const score = frames.reduce((sum, timeframe) => {
    const direction = states[timeframe].direction;
    return (
      sum +
      (direction === "BULLISH"
        ? weights[timeframe]
        : direction === "BEARISH"
          ? -weights[timeframe]
          : 0)
    );
  }, 0);
  if (score >= threshold) return "BULLISH";
  if (score <= -threshold) return "BEARISH";
  return null;
}

function macroConsensus(states: BiasTimeframeStore): BiasDirection | null {
  const higherTimeframeAvailable =
    states["1M"].direction !== "NEUTRAL" ||
    states["1W"].direction !== "NEUTRAL";
  return weightedConsensus(
    states,
    MACRO_TIMEFRAMES,
    TIMEFRAME_WEIGHTS,
    higherTimeframeAvailable ? 2 : 1,
  );
}

const TIMEFRAME_WEIGHTS: Record<BiasTimeframe, number> = {
  "1m": 0.5,
  "3m": 0.75,
  "5m": 1,
  "15m": 0.75,
  "1H": 1,
  "4H": 2,
  "1D": 1,
  "1W": 2,
  "1M": 3,
};

export function updateBiasState(
  previous: BiasTimeframeState,
  candidate: BiasDirection,
  candleTime: number | null,
  invalidation: BiasTimeframeState["invalidation"],
  strongShift: boolean,
  dataUnreliable: boolean,
  confirmationBars: number,
  allowSameCandleUpdate = false,
  entryConfirmationBars = confirmationBars,
): BiasTimeframeState {
  if (dataUnreliable || candleTime == null) {
    return {
      direction: "NEUTRAL",
      candidate: "NEUTRAL",
      candidateBars: 0,
      lastEvaluatedCandleTime: candleTime,
      invalidation: null,
    };
  }
  if (previous.lastEvaluatedCandleTime === candleTime) {
    if (allowSameCandleUpdate) {
      return {
        ...previous,
        direction: candidate,
        candidate,
        candidateBars: 0,
        invalidation: candidate === "NEUTRAL" ? null : invalidation,
      };
    }
    if (
      previous.direction === "NEUTRAL" &&
      previous.candidateBars === 0 &&
      candidate !== "NEUTRAL"
    ) {
      return {
        ...previous,
        direction: strongShift ? candidate : previous.direction,
        candidate,
        candidateBars: strongShift ? 0 : 1,
        invalidation: strongShift ? invalidation : previous.invalidation,
      };
    }
    return previous;
  }
  if (candidate === previous.direction) {
    return {
      ...previous,
      candidate,
      candidateBars: 0,
      lastEvaluatedCandleTime: candleTime,
      invalidation:
        candidate === "NEUTRAL"
          ? null
          : (invalidation ?? previous.invalidation),
    };
  }

  const candidateBars =
    previous.candidate === candidate ? previous.candidateBars + 1 : 1;
  const requiredBars =
    previous.direction === "NEUTRAL" && candidate !== "NEUTRAL"
      ? entryConfirmationBars
      : confirmationBars;
  const confirmed = candidateBars >= requiredBars || strongShift;
  return {
    direction: confirmed ? candidate : previous.direction,
    candidate,
    candidateBars: confirmed ? 0 : candidateBars,
    lastEvaluatedCandleTime: candleTime,
    invalidation:
      confirmed && candidate !== "NEUTRAL"
        ? invalidation
        : confirmed
          ? null
          : previous.invalidation,
  };
}

function latestClosedTime(
  candles: BiasMarketSnapshot["candles"][BiasTimeframe],
  evaluationMode: BiasEngineConfig["evaluationMode"],
): number | null {
  const eligible =
    evaluationMode === "FORMING_CANDLE_PREVIEW"
      ? candles
      : candles.filter((candle) => candle.closed);
  return (
    [...eligible].sort((left, right) => left.time - right.time).at(-1)?.time ??
    null
  );
}

function candleFingerprint(
  candles: BiasMarketSnapshot["candles"][BiasTimeframe],
  evaluationMode: BiasEngineConfig["evaluationMode"],
): string {
  const selected = [...candles]
    .filter(
      (candle) => evaluationMode === "FORMING_CANDLE_PREVIEW" || candle.closed,
    )
    .sort((left, right) => left.time - right.time)
    .slice(-240);
  let hash = 2_166_136_261;
  for (const candle of selected) {
    for (const value of [
      candle.time,
      candle.closeTime,
      candle.open,
      candle.high,
      candle.low,
      candle.close,
      candle.volume,
      candle.delta,
      candle.buyVolume,
      Number(candle.closed),
    ]) {
      const text = String(value);
      for (let index = 0; index < text.length; index += 1) {
        hash = Math.imul(hash ^ text.charCodeAt(index), 16_777_619);
      }
    }
  }
  const first = selected[0];
  const last = selected.at(-1);
  return `${selected.length}:${first?.time ?? ""}:${last?.time ?? ""}:${(
    hash >>> 0
  ).toString(16)}`;
}

function analysisSignature(
  market: BiasMarketSnapshot,
  timeframe: BiasTimeframe,
  now: number,
  config: BiasEngineConfig,
): string {
  const flow = market.flow;
  const observed = (timestamp: number | null, staleAfterMs: number) =>
    timestamp == null
      ? "missing"
      : `${timestamp}:${now - timestamp <= staleAfterMs}`;
  const relevantTimeframes: BiasTimeframe[] = [timeframe, "1D", "1W", "1M"];
  const candleSignatures = [...new Set(relevantTimeframes)]
    .map(
      (candidate) =>
        `${candidate}:${market.feed.candleSource[candidate] ?? "missing"}=${candleFingerprint(
          market.candles[candidate],
          config.evaluationMode,
        )}`,
    )
    .join(";");
  const flowSignature = [
    flow.openInterest,
    flow.openInterestChangePct,
    flow.openInterestPreviousObservedAt,
    observed(flow.openInterestObservedAt, config.openInterestStaleAfterMs),
    flow.fundingRate,
    observed(flow.fundingObservedAt, config.fundingStaleAfterMs),
    observed(flow.bookObservedAt, config.bookStaleAfterMs),
    flow.bookSource,
    flow.depthPersistence?.bid,
    flow.depthPersistence?.ask,
    flow.topOfBook?.bidPrice,
    flow.topOfBook?.bidQty,
    flow.topOfBook?.askPrice,
    flow.topOfBook?.askQty,
    ...flow.bids.flatMap((level) => [level.price, level.qty]),
    ...flow.asks.flatMap((level) => [level.price, level.qty]),
  ].join(":");
  return [
    market.feed.candleSource[timeframe],
    candleSignatures,
    flowSignature,
    JSON.stringify(config),
  ].join("|");
}

export function evaluateBiasMarket(
  market: BiasMarketSnapshot,
  states: BiasTimeframeStore,
  now = Date.now(),
  config: BiasEngineConfig = BIAS_ENGINE_CONFIG,
  analysisCache?: BiasAnalysisCache,
): BiasEvaluation[] {
  const evaluations = new Map<BiasTimeframe, BiasEvaluation>();
  const featureCandles = { ...market.candles };
  for (const timeframe of ["1D", "1W", "1M"] as const) {
    if (!isTimeframeFeedFresh(market, timeframe, now, config)) {
      featureCandles[timeframe] = [];
    }
  }

  for (const timeframe of TIMEFRAME_ORDER) {
    const lastCandleAt = market.feed.lastCandleAt[timeframe];
    const sourceStaleAfterMs = candleFreshnessLimit(
      market,
      timeframe,
      now,
      config,
    );
    const unavailable = !isTimeframeFeedFresh(
      market,
      timeframe,
      now,
      config,
    );
    const signature = unavailable
      ? null
      : analysisSignature(market, timeframe, now, config);
    const cached = signature ? analysisCache?.get(timeframe) : undefined;
    const analysis =
      signature && cached?.signature === signature
        ? cached.analysis
        : analyzeBiasFeatures(
            market.candles[timeframe],
            timeframe,
            market.flow,
            lastCandleAt,
            now,
            config,
            featureCandles,
            sourceStaleAfterMs,
          );
    if (analysisCache) {
      if (signature == null) {
        analysisCache.delete(timeframe);
      } else if (cached?.signature !== signature) {
        analysisCache.set(timeframe, { signature, analysis });
      }
    }
    const latest = [...market.candles[timeframe]]
      .filter(
        (candle) =>
          config.evaluationMode === "FORMING_CANDLE_PREVIEW" || candle.closed,
      )
      .sort((left, right) => left.time - right.time)
      .at(-1);
    let candidate = unavailable ? "NEUTRAL" : analysis.direction;
    let strongShift = analysis.strongShift;
    const prior = states[timeframe];
    const latestClose = latest?.close;
    const atrCandles = market.candles[timeframe]
      .filter((candle) => candle.closed)
      .slice(-15);
    const averageRange =
      atrCandles.reduce((sum, candle, index) => {
        const previousClose = atrCandles[index - 1]?.close ?? candle.close;
        return (
          sum +
          Math.max(
            candle.high - candle.low,
            Math.abs(candle.high - previousClose),
            Math.abs(candle.low - previousClose),
          )
        );
      }, 0) / Math.max(1, atrCandles.length);
    const acceptanceTolerance = averageRange * config.closeAcceptanceAtr;
    const invalidationBreached =
      prior.invalidation != null &&
      latestClose != null &&
      (prior.invalidation.direction === "BULLISH"
        ? latestClose < prior.invalidation.price - acceptanceTolerance
        : latestClose > prior.invalidation.price + acceptanceTolerance);
    if (invalidationBreached) {
      candidate =
        analysis.direction !== prior.direction && analysis.strongShift
          ? analysis.direction
          : "NEUTRAL";
      strongShift = true;
    }

    const higherConsensus =
      timeframe === "1M"
        ? null
        : timeframe === "1W"
          ? states["1M"].direction === "NEUTRAL"
            ? null
            : states["1M"].direction
          : timeframe === "1D"
            ? weightedConsensus(
                states,
                ["1M", "1W"],
                TIMEFRAME_WEIGHTS,
                states["1M"].direction !== "NEUTRAL" ? 2 : 1,
              )
            : INTRADAY_TIMEFRAMES.includes(timeframe)
              ? macroConsensus(states)
              : MICRO_TIMEFRAMES.includes(timeframe)
                ? weightedConsensus(
                    states,
                    [...MACRO_TIMEFRAMES, ...INTRADAY_TIMEFRAMES],
                    TIMEFRAME_WEIGHTS,
                    states["1M"].direction !== "NEUTRAL" ||
                      states["1W"].direction !== "NEUTRAL"
                      ? 2
                      : 1,
                  )
                : macroConsensus(states);
    if (
      higherConsensus != null &&
      candidate !== "NEUTRAL" &&
      candidate !== higherConsensus &&
      !strongShift
    ) {
      candidate = "NEUTRAL";
      strongShift = false;
    }

    const reliability = analysis.features.reliability;
    const nextState = updateBiasState(
      prior,
      candidate,
      latestClosedTime(market.candles[timeframe], config.evaluationMode),
      analysis.invalidation,
      strongShift,
      unavailable || reliability === 0,
      config.confirmationBars,
      config.evaluationMode === "FORMING_CANDLE_PREVIEW" &&
        latest?.closed === false,
      config.entryConfirmationBarsByTier[analysis.features.tier],
    );
    states[timeframe] = nextState;
    evaluations.set(timeframe, {
      row: {
        symbol: market.symbol,
        timeframe,
        direction: nextState.direction,
      },
      features: analysis.features,
      invalidation: nextState.invalidation,
    });
  }

  const macroDirection = macroConsensus(states);
  const intradayConsensus = weightedConsensus(
    states,
    INTRADAY_TIMEFRAMES,
    TIMEFRAME_WEIGHTS,
    1.5,
  );
  for (const timeframe of [...INTRADAY_TIMEFRAMES, ...MICRO_TIMEFRAMES]) {
    const consensus = MICRO_TIMEFRAMES.includes(timeframe)
      ? (macroDirection ?? intradayConsensus)
      : macroDirection;
    const state = states[timeframe];
    if (
      consensus != null &&
      state.direction !== "NEUTRAL" &&
      state.direction !== consensus
    ) {
      const evaluation = evaluations.get(timeframe);
      if (
        !evaluation?.features.choch ||
        !evaluation.features.displacement ||
        evaluation.features.choch !== evaluation.features.displacement ||
        evaluation.features.bos !== evaluation.features.choch
      ) {
        state.direction = "NEUTRAL";
        state.invalidation = null;
        if (evaluation) {
          evaluation.row.direction = "NEUTRAL";
          evaluation.invalidation = null;
        }
      }
    }
  }

  return TIMEFRAME_ORDER.map((timeframe) => evaluations.get(timeframe)).filter(
    (item): item is BiasEvaluation => item != null,
  );
}
