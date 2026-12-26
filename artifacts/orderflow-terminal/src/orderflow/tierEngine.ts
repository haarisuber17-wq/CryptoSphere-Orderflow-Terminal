import { evaluateFactors } from "./factors";
import type {
  EvaluatedSignal,
  FactorResult,
  OrderflowSnapshot,
  SignalDirection,
  SignalTier,
} from "./types";

export function countMatchingFactors(
  factors: readonly FactorResult[],
  direction: SignalDirection,
): number {
  if (direction === "NEUTRAL") return 0;
  return factors.filter(
    (factor) => factor.available && factor.direction === direction,
  ).length;
}

export function tierForCount(count: number): {
  tier: SignalTier;
  riskMultiplier: EvaluatedSignal["riskMultiplier"];
} {
  if (count >= 5) return { tier: "PRIME_5_OF_5", riskMultiplier: 1 };
  if (count >= 3) return { tier: "SECONDARY_3_TO_4", riskMultiplier: 0.5 };
  return { tier: "NO_TRADE", riskMultiplier: 0 };
}

export function evaluateOrderflowSignal(
  snapshot: OrderflowSnapshot,
): EvaluatedSignal {
  const factors = evaluateFactors(snapshot);
  const longCount = countMatchingFactors(factors, "LONG");
  const shortCount = countMatchingFactors(factors, "SHORT");
  const direction: SignalDirection =
    longCount > shortCount
      ? "LONG"
      : shortCount > longCount
        ? "SHORT"
        : "NEUTRAL";
  const matchingFactors = countMatchingFactors(factors, direction);
  const { tier, riskMultiplier } = tierForCount(matchingFactors);
  return {
    symbol: snapshot.symbol,
    interval: snapshot.interval,
    barTime: snapshot.barTime,
    direction,
    tier,
    matchingFactors,
    factors: factors.map((item) => ({
      ...item,
      matched: direction !== "NEUTRAL" && item.direction === direction,
    })),
    riskMultiplier,
    shouldAlert: tier !== "NO_TRADE" && snapshot.barClosed && snapshot.nearPoi,
    logOnly: tier === "NO_TRADE",
  };
}
