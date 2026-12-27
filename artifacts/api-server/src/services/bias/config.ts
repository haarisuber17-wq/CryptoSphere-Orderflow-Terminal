import type { BiasEngineConfig, BiasTimeframe } from "./types";

const evaluationMode =
  typeof process === "undefined"
    ? "CLOSED_CANDLE_CONFIRMED"
    : (process.env["BIAS_EVALUATION_MODE"] ?? "CLOSED_CANDLE_CONFIRMED");
if (
  evaluationMode !== "CLOSED_CANDLE_CONFIRMED" &&
  evaluationMode !== "FORMING_CANDLE_PREVIEW"
) {
  throw new Error(`Invalid BIAS_EVALUATION_MODE: "${evaluationMode}"`);
}

export const BIAS_ENGINE_CONFIG: Readonly<BiasEngineConfig> = {
  evaluationMode,
  staleAfterMs: 60_000,
  restStaleAfterMs: 10 * 60_000,
  minimumHistoryBars: {
    "1m": 30,
    "3m": 24,
    "5m": 24,
    "15m": 24,
    "1H": 24,
    "4H": 20,
    "1D": 16,
    "1W": 12,
    "1M": 6,
  },
  confirmationBars: 2,
  entryConfirmationBarsByTier: {
    MACRO: 1,
    INTRADAY: 1,
    MICRO: 1,
  },
  sweepLookbackBars: 3,
  closeAcceptanceAtr: 0.15,
  wickToleranceAtr: 0.1,
  displacementBodyRatio: 0.65,
  displacementRangeAtr: 1.4,
  displacementVolumeRatio: 1.35,
  directionalScoreThresholdByTier: {
    MACRO: 1.5,
    INTRADAY: 1.0,
    MICRO: 0.9,
  },
  minimumDirectionalGroupsByTier: {
    MACRO: 2,
    INTRADAY: 2,
    MICRO: 2,
  },
  sessionPenalty: 0.35,
  openInterestStaleAfterMs: 10 * 60_000,
  openInterestMaxComparisonWindowMs: 15 * 60_000,
  fundingStaleAfterMs: 10 * 60_000,
  bookStaleAfterMs: 10_000,
  minimumDepthPersistence: 0.6,
  absorptionDepthImbalanceRatio: 1.2,
  extremeFundingRate: 0.0005,
  equalLevelToleranceAtr: 0.1,
};

export const MACRO_TIMEFRAMES: readonly BiasTimeframe[] = ["1M", "1W", "1D"];
export const INTRADAY_TIMEFRAMES: readonly BiasTimeframe[] = [
  "4H",
  "1H",
  "15m",
];
export const MICRO_TIMEFRAMES: readonly BiasTimeframe[] = ["5m", "3m", "1m"];

export const TIMEFRAME_ORDER: readonly BiasTimeframe[] = [
  ...MACRO_TIMEFRAMES,
  ...INTRADAY_TIMEFRAMES,
  ...MICRO_TIMEFRAMES,
];
