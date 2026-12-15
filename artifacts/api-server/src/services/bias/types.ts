export const BIAS_TIMEFRAMES = [
  "1m",
  "3m",
  "5m",
  "15m",
  "1H",
  "4H",
  "1D",
  "1W",
  "1M",
] as const;

export type BiasTimeframe = (typeof BIAS_TIMEFRAMES)[number];
export type BiasDirection = "BULLISH" | "BEARISH" | "NEUTRAL";
export type BiasContractType = "usdt-m" | "coin-m";
export type BiasTier = "MACRO" | "INTRADAY" | "MICRO";
export type BiasCandleSource =
  | "WEBSOCKET"
  | "REST"
  | "DERIVED_WEBSOCKET"
  | "DERIVED_REST";

export interface BiasRow {
  symbol: string;
  timeframe: BiasTimeframe;
  direction: BiasDirection;
}

export interface BiasCandle {
  time: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  delta: number;
  buyVolume: number;
  closed: boolean;
}

export interface BiasFlowSnapshot {
  openInterest: number | null;
  openInterestChangePct: number | null;
  openInterestObservedAt: number | null;
  openInterestPreviousObservedAt: number | null;
  fundingRate: number | null;
  fundingObservedAt: number | null;
  topOfBook: {
    bidPrice: number;
    bidQty: number;
    askPrice: number;
    askQty: number;
  } | null;
  topOfBookObservedAt: number | null;
  bids: readonly { price: number; qty: number }[];
  asks: readonly { price: number; qty: number }[];
  bookSource: "DEPTH" | null;
  depthPersistence: { bid: number; ask: number } | null;
  bookObservedAt: number | null;
}

export interface BiasMarketSnapshot {
  symbol: string;
  contractType: BiasContractType;
  candles: Readonly<Record<BiasTimeframe, readonly BiasCandle[]>>;
  flow: BiasFlowSnapshot;
  feed: {
    connected: boolean;
    lastMessageAt: number | null;
    lastCandleAt: Record<BiasTimeframe, number | null>;
    candleSource: Record<BiasTimeframe, BiasCandleSource | null>;
  };
}

export type EvaluationMode =
  "CLOSED_CANDLE_CONFIRMED" | "FORMING_CANDLE_PREVIEW";

export interface BiasEngineConfig {
  evaluationMode: EvaluationMode;
  staleAfterMs: number;
  restStaleAfterMs: number;
  minimumHistoryBars: Record<BiasTimeframe, number>;
  confirmationBars: number;
  entryConfirmationBarsByTier: Record<BiasTier, number>;
  sweepLookbackBars: number;
  closeAcceptanceAtr: number;
  wickToleranceAtr: number;
  displacementBodyRatio: number;
  displacementRangeAtr: number;
  displacementVolumeRatio: number;
  directionalScoreThresholdByTier: Record<BiasTier, number>;
  sessionPenalty: number;
  openInterestStaleAfterMs: number;
  openInterestMaxComparisonWindowMs: number;
  fundingStaleAfterMs: number;
  bookStaleAfterMs: number;
  minimumDepthPersistence: number;
  absorptionDepthImbalanceRatio: number;
  minimumDirectionalGroupsByTier: Record<BiasTier, number>;
  extremeFundingRate: number;
  equalLevelToleranceAtr: number;
}

export interface BiasInvalidation {
  direction: Exclude<BiasDirection, "NEUTRAL">;
  price: number;
}

export interface BiasTimeframeState {
  direction: BiasDirection;
  candidate: BiasDirection;
  candidateBars: number;
  lastEvaluatedCandleTime: number | null;
  invalidation: BiasInvalidation | null;
}

export interface BiasFeatureSet {
  score: number;
  tier: BiasTier;
  structure: "HH_HL" | "LH_LL" | "RANGE" | "INSUFFICIENT";
  bos: "BULLISH" | "BEARISH" | null;
  choch: "BULLISH" | "BEARISH" | null;
  sweep: "BULLISH" | "BEARISH" | null;
  trappedSide: "BUYERS" | "SELLERS" | null;
  displacement: "BULLISH" | "BEARISH" | null;
  equilibrium: number | null;
  valueLocation: "DISCOUNT" | "PREMIUM" | "EQUILIBRIUM" | null;
  fairValueGap: {
    direction: "BULLISH" | "BEARISH";
    low: number;
    high: number;
  } | null;
  orderBlock: {
    direction: "BULLISH" | "BEARISH";
    low: number;
    high: number;
  } | null;
  volumeProfile: { poc: number; vah: number; val: number } | null;
  vwap: number | null;
  cvdAlignment: "BULLISH" | "BEARISH" | null;
  absorption: "BULLISH" | "BEARISH" | null;
  oiDeltaQuadrant:
    | "LONG_BUILDUP"
    | "SHORT_BUILDUP"
    | "SHORT_COVER"
    | "LONG_LIQUIDATION"
    | "UNCONFIRMED"
    | null;
  liquidityLevels: {
    pdh: number | null;
    pdl: number | null;
    pwh: number | null;
    pwl: number | null;
    pmh: number | null;
    pml: number | null;
    eqh: number | null;
    eql: number | null;
    swingHigh: number | null;
    swingLow: number | null;
  };
  nextLiquidityDraw: number | null;
  session: "ASIA" | "LONDON" | "NEW_YORK" | "OVERLAP" | "QUIET";
  reliability: number;
}

export interface BiasEvaluation {
  row: BiasRow;
  features: BiasFeatureSet;
  invalidation: BiasInvalidation | null;
}

export type BiasTimeframeStore = Record<BiasTimeframe, BiasTimeframeState>;
