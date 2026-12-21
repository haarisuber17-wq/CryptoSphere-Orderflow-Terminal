import type { AbsorptionState, ActiveAbsorptionPoi } from "@/hooks/useAbsorptionShield";
import type { Candle } from "@/hooks/use-binance-market";

export type TrapToTriggerSetup = {
  id: string;
  symbol: string;
  side: "buy" | "sell";
  status: "ready" | "no-trade";
  candleTime: number;
  sweepLevel: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number | null;
  rewardRisk: number | null;
  absorptionMultiplier: number;
  poiKind: ActiveAbsorptionPoi["kind"];
  reason: string | null;
};

type Inputs = {
  symbol: string;
  candles: readonly Candle[];
  pois: readonly ActiveAbsorptionPoi[];
  states: ReadonlyMap<string, AbsorptionState>;
  currentPrice: number | null;
  priceTickSize: number | null;
};

const STRUCTURE_LOOKBACK = 20;
const MIN_REWARD_RISK = 1.5;

export function formatSetupPrice(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const maximumFractionDigits =
    value >= 1_000 ? 2 : value >= 1 ? 5 : value >= 0.01 ? 7 : 10;
  return value.toLocaleString("en-US", { maximumFractionDigits });
}

function isValidCandle(candle: Candle): boolean {
  return (
    Number.isFinite(candle.time) &&
    Number.isFinite(candle.high) &&
    Number.isFinite(candle.low) &&
    Number.isFinite(candle.close) &&
    candle.high >= candle.low
  );
}

function nearestTarget(
  side: "buy" | "sell",
  entryPrice: number,
  structureTarget: number,
  pois: readonly ActiveAbsorptionPoi[],
): number | null {
  const targets = [
    structureTarget,
    ...pois
      .filter((poi) => poi.side === (side === "buy" ? "ask" : "bid"))
      .map((poi) => poi.price),
  ].filter((price) =>
    Number.isFinite(price) &&
    (side === "buy" ? price > entryPrice : price < entryPrice),
  );

  if (!targets.length) return null;
  return side === "buy" ? Math.min(...targets) : Math.max(...targets);
}

export function detectTrapToTriggerSetup({
  symbol,
  candles,
  pois,
  states,
  currentPrice,
  priceTickSize,
}: Inputs): TrapToTriggerSetup | null {
  const recent = candles.filter(isValidCandle).slice(-STRUCTURE_LOOKBACK - 1);
  if (recent.length < STRUCTURE_LOOKBACK + 1) return null;

  const triggerCandle = recent[recent.length - 1];
  if (!triggerCandle) return null;
  const structure = recent.slice(0, -1);
  const swingHigh = Math.max(...structure.map((candle) => candle.high));
  const swingLow = Math.min(...structure.map((candle) => candle.low));
  const entryPrice = currentPrice ?? triggerCandle.close;
  const tick = priceTickSize != null &&
    Number.isFinite(priceTickSize) &&
    priceTickSize > 0
    ? priceTickSize
    : Math.max(entryPrice * 0.00002, Number.EPSILON);
  const candidates: TrapToTriggerSetup[] = [];

  const addCandidate = (
    side: "buy" | "sell",
    sweepLevel: number,
    absorbedSide: ActiveAbsorptionPoi["side"],
    sweptPrice: number,
    structuralTarget: number,
  ) => {
    const absorption = pois
      .map((poi) => ({ poi, state: states.get(poi.key) }))
      .filter(
        (entry): entry is { poi: ActiveAbsorptionPoi; state: AbsorptionState } =>
          entry.state?.active === true &&
          entry.poi.side === absorbedSide &&
          triggerCandle.low <= entry.poi.zoneHigh &&
          triggerCandle.high >= entry.poi.zoneLow,
      )
      .sort((a, b) => b.state.multiplier - a.state.multiplier)[0];
    if (!absorption) return;

    const stopPrice =
      side === "buy"
        ? sweptPrice - tick * 2
        : sweptPrice + tick * 2;
    const risk = Math.abs(entryPrice - stopPrice);
    if (!Number.isFinite(risk) || risk <= 0) return;
    const targetPrice = nearestTarget(side, entryPrice, structuralTarget, pois);
    const reward = targetPrice == null
      ? 0
      : side === "buy"
        ? targetPrice - entryPrice
        : entryPrice - targetPrice;
    const rewardRisk = reward > 0 ? reward / risk : null;
    const reason =
      targetPrice == null
        ? "No clear opposing liquidity target"
        : rewardRisk != null && rewardRisk < MIN_REWARD_RISK
          ? `Available target is below ${MIN_REWARD_RISK.toFixed(1)}R`
          : null;

    candidates.push({
      id: `${symbol}:${side}:${triggerCandle.time}`,
      symbol,
      side,
      status: reason == null ? "ready" : "no-trade",
      candleTime: triggerCandle.time,
      sweepLevel,
      entryPrice,
      stopPrice,
      targetPrice,
      rewardRisk,
      absorptionMultiplier: absorption.state.multiplier,
      poiKind: absorption.poi.kind,
      reason,
    });
  };

  if (triggerCandle.low <= swingLow - tick && entryPrice > swingLow) {
    addCandidate("buy", swingLow, "bid", triggerCandle.low, swingHigh);
  }
  if (triggerCandle.high >= swingHigh + tick && entryPrice < swingHigh) {
    addCandidate("sell", swingHigh, "ask", triggerCandle.high, swingLow);
  }

  return candidates.sort((a, b) => {
    if (a.status !== b.status) return a.status === "ready" ? -1 : 1;
    return (b.rewardRisk ?? 0) - (a.rewardRisk ?? 0);
  })[0] ?? null;
}
