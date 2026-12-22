import type {
  Candle,
  DepthLevel,
  MarketStatus,
  TradeFeedMode,
} from "@/hooks/use-binance-market";
import type { TrapToTriggerSetup } from "@/lib/trapToTrigger";

export type SetupConfluenceFactor = {
  label: string;
  score: number | null;
  maximum: number;
  detail: string;
};

export type SetupConfluence = {
  score: number | null;
  status: "blocked" | "scanning" | "review" | "weak";
  reason: string;
  factors: SetupConfluenceFactor[];
};

type Inputs = {
  setup: TrapToTriggerSetup | null;
  candles: readonly Candle[];
  bids: readonly DepthLevel[];
  asks: readonly DepthLevel[];
  marketStatus: MarketStatus;
  tradeFeedMode: TradeFeedMode;
  lastMessageAt: number | null;
  now?: number;
};

const MAX_FEED_AGE_MS = 5_000;
const MIN_SETUP_CANDLES = 21;

export function evaluateSetupConfluence({
  setup,
  candles,
  bids,
  asks,
  marketStatus,
  tradeFeedMode,
  lastMessageAt,
  now = Date.now(),
}: Inputs): SetupConfluence {
  const ageMs = lastMessageAt == null ? Infinity : now - lastMessageAt;
  const feedReady =
    marketStatus === "connected" &&
    ageMs >= 0 &&
    ageMs <= MAX_FEED_AGE_MS &&
    tradeFeedMode !== "error" &&
    tradeFeedMode !== "waiting";
  const bookReady = bids.length > 0 && asks.length > 0;
  const enoughCandles = candles.length >= MIN_SETUP_CANDLES;

  const unavailableReason = !feedReady
    ? "Live market or trade feed is disconnected, stale, or unavailable."
    : !bookReady
      ? "Waiting for both sides of the live order book."
      : !enoughCandles
        ? `Waiting for ${MIN_SETUP_CANDLES} candles; ${candles.length} loaded.`
        : null;

  if (unavailableReason) {
    return {
      score: null,
      status: "blocked",
      reason: unavailableReason,
      factors: [],
    };
  }

  if (!setup) {
    return {
      score: null,
      status: "scanning",
      reason: "No confirmed sweep, reclaim, and matching absorption setup.",
      factors: [],
    };
  }

  if (setup.status !== "ready") {
    return {
      score: null,
      status: "blocked",
      reason: setup.reason ?? "Setup risk gate blocked this candidate.",
      factors: [],
    };
  }

  const alignedDeltaShare = (() => {
    const recent = candles.slice(-12);
    const totalVolume = recent.reduce(
      (sum, candle) => sum + Math.max(0, candle.volume),
      0,
    );
    if (recent.length < 6 || totalVolume <= 0) return null;
    const delta = recent.reduce((sum, candle) => sum + candle.delta, 0);
    const signedDelta = setup.side === "buy" ? delta : -delta;
    return signedDelta / totalVolume;
  })();

  const flowFactor: SetupConfluenceFactor =
    alignedDeltaShare == null
      ? {
          label: "Aggressive flow",
          score: null,
          maximum: 25,
          detail: "Not enough recent candle volume to assess flow.",
        }
      : {
          label: "Aggressive flow",
          score:
            alignedDeltaShare >= 0.15
              ? 25
              : alignedDeltaShare >= 0.06
                ? 18
                : alignedDeltaShare > 0
                  ? 10
                  : 0,
          maximum: 25,
          detail: `${alignedDeltaShare >= 0 ? "+" : ""}${(alignedDeltaShare * 100).toFixed(1)}% aligned delta share`,
        };

  const absorptionScore =
    setup.absorptionMultiplier >= 4
      ? 40
      : setup.absorptionMultiplier >= 3
        ? 35
        : setup.absorptionMultiplier >= 2
          ? 30
          : 20;
  const triggerFactor: SetupConfluenceFactor = {
    label: "Sweep + absorption",
    score: absorptionScore,
    maximum: 40,
    detail: `${setup.absorptionMultiplier.toFixed(1)}× active ${setup.poiKind.replace("-", " ")} absorption`,
  };

  const rewardRisk = setup.rewardRisk ?? 0;
  const rewardRiskScore =
    rewardRisk >= 3
      ? 20
      : rewardRisk >= 2
        ? 16
        : rewardRisk >= 1.5
          ? 12
          : rewardRisk >= 1
            ? 5
            : 0;
  const rewardRiskFactor: SetupConfluenceFactor = {
    label: "Reward / risk",
    score: rewardRiskScore,
    maximum: 20,
    detail: `${rewardRisk.toFixed(2)}R available to the nearest target`,
  };

  const bestBid = bids[0]?.price;
  const bestAsk = asks[0]?.price;
  const referencePrice = (bestBid + bestAsk) / 2;
  const spreadBps =
    bestBid != null &&
    bestAsk != null &&
    referencePrice > 0 &&
    bestAsk >= bestBid
      ? ((bestAsk - bestBid) / referencePrice) * 10_000
      : null;
  const spreadScore =
    spreadBps == null
      ? null
      : spreadBps <= 1
        ? 15
        : spreadBps <= 3
          ? 12
          : spreadBps <= 8
            ? 7
            : 0;
  const spreadFactor: SetupConfluenceFactor = {
    label: "Top-of-book spread",
    score: spreadScore,
    maximum: 15,
    detail:
      spreadBps == null
        ? "Order-book spread is unavailable."
        : `${spreadBps.toFixed(2)} bps`,
  };

  if (spreadBps == null || spreadBps > 8) {
    return {
      score: null,
      status: "blocked",
      reason:
        spreadBps == null
          ? "Unable to validate the live top-of-book spread."
          : `Spread is too wide (${spreadBps.toFixed(2)} bps); candidate blocked.`,
      factors: [triggerFactor, flowFactor, rewardRiskFactor, spreadFactor],
    };
  }

  const factors = [triggerFactor, flowFactor, rewardRiskFactor, spreadFactor];
  const score = factors.reduce(
    (sum, factor) => sum + (factor.score ?? 0),
    0,
  );
  const status = score >= 70 ? "review" : "weak";

  return {
    score,
    status,
    reason:
      status === "review"
        ? "Confluence is sufficient for manual review; this is not an entry instruction."
        : "Confluence is weak; wait for stronger aligned evidence.",
    factors,
  };
}
