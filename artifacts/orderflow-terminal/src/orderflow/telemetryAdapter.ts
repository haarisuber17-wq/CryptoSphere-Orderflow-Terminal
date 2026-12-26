import type { Candle } from "@/hooks/use-binance-market";
import type { ActiveAbsorptionPoi } from "@/hooks/useAbsorptionShield";
import type { OrderflowTelemetry } from "./useOrderflowTelemetry";
import type { OrderflowSnapshot } from "./types";

const INTERVAL_MS: Record<string, number> = {
  "1m": 60_000,
  "3m": 180_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "1D": 86_400_000,
  "1W": 604_800_000,
  "1M": 2_592_000_000,
};

export function buildOrderflowSnapshot(input: {
  symbol: string;
  interval: string;
  candles: readonly Candle[];
  pois: readonly ActiveAbsorptionPoi[];
  telemetry: OrderflowTelemetry;
  now?: number;
}): OrderflowSnapshot | null {
  const { candles, pois, telemetry } = input;
  const now = input.now ?? Date.now();
  const intervalMs = INTERVAL_MS[input.interval];
  if (!intervalMs) return null;
  const current = candles[candles.length - 1];
  if (!current) return null;
  const closedIndex =
    now >= current.time + intervalMs ? candles.length - 1 : candles.length - 2;
  if (closedIndex < 0) return null;
  const latest = candles[closedIndex]!;
  if (latest.close <= 0) return null;
  const closedCandles = candles.slice(0, closedIndex + 1);
  const history = closedCandles.slice(-12);
  const averageRange =
    history.reduce((sum, candle) => sum + Math.max(0, candle.high - candle.low), 0) /
    Math.max(1, history.length);
  const proximity = Math.max(latest.close * 0.0015, averageRange * 0.75);
  const relevantPois = pois
    .filter(
      (
        poi,
      ): poi is ActiveAbsorptionPoi & {
        kind: "order-block" | "fvg";
      } => poi.kind === "order-block" || poi.kind === "fvg",
    )
    .map((poi) => ({
      poi,
      distance:
        latest.close < poi.zoneLow
          ? poi.zoneLow - latest.close
          : latest.close > poi.zoneHigh
            ? latest.close - poi.zoneHigh
            : 0,
    }))
    .filter(({ distance }) => distance <= proximity)
    .sort((a, b) => a.distance - b.distance);
  const nearby = relevantPois[0]?.poi;
  const touched = nearby != null && latest.low <= nearby.zoneHigh && latest.high >= nearby.zoneLow;

  return {
    symbol: input.symbol,
    interval: input.interval,
    barTime: latest.time,
    barClosed: true,
    price: latest.close,
    previousPrice: closedCandles[closedCandles.length - 2]?.close ?? null,
    recentCandles: history,
    poi:
      nearby == null
        ? null
        : {
            kind: nearby.kind,
            side: nearby.side,
            zoneLow: nearby.zoneLow,
            zoneHigh: nearby.zoneHigh,
          },
    nearPoi: nearby != null && (touched || relevantPois[0]!.distance <= proximity),
    openInterest: {
      current: telemetry.openInterest,
      deltaPct: telemetry.oiDeltaPct,
      slopePerMinute: telemetry.oiSlopePerMinute,
      zScore: telemetry.oiZScore,
    },
    funding: {
      current: telemetry.fundingRate,
      mean: telemetry.fundingMean,
      extreme: telemetry.fundingExtreme,
    },
  };
}
