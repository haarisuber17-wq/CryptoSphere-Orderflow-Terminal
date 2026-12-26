import type { EvaluatedSignal } from "./types";

export type RiskRoute =
  | { status: "DIRECT_ALERT"; maxPositionUsd: number }
  | { status: "WATCHLIST"; maxPositionUsd: number }
  | { status: "IGNORE"; maxPositionUsd: 0 };

export function routeSignal(
  signal: EvaluatedSignal,
  maxPositionUsd: number,
  basePositionUsd = maxPositionUsd,
): RiskRoute {
  if (!Number.isFinite(maxPositionUsd) || maxPositionUsd < 0) {
    throw new RangeError("maxPositionUsd must be a finite non-negative number.");
  }
  if (!Number.isFinite(basePositionUsd) || basePositionUsd < 0) {
    throw new RangeError("basePositionUsd must be a finite non-negative number.");
  }
  if (signal.tier === "NO_TRADE" || !signal.shouldAlert) {
    return { status: "IGNORE", maxPositionUsd: 0 };
  }
  const cappedPosition = Math.min(maxPositionUsd, basePositionUsd * signal.riskMultiplier);
  return signal.tier === "PRIME_5_OF_5"
    ? { status: "DIRECT_ALERT", maxPositionUsd: cappedPosition }
    : { status: "WATCHLIST", maxPositionUsd: cappedPosition };
}
