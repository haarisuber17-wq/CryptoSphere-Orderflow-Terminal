import type { Candle } from "@/hooks/use-binance-market";

export type SignalDirection = "LONG" | "SHORT" | "NEUTRAL";
export type SignalTier = "PRIME_5_OF_5" | "SECONDARY_3_TO_4" | "NO_TRADE";

export type FactorResult = {
  key: "price-poi" | "cpp" | "csdb" | "open-interest" | "funding";
  label: string;
  direction: SignalDirection;
  available: boolean;
  matched: boolean;
  detail: string;
};

export type EvaluatedSignal = {
  symbol: string;
  interval: string;
  barTime: number;
  direction: SignalDirection;
  tier: SignalTier;
  matchingFactors: number;
  factors: FactorResult[];
  riskMultiplier: 0 | 0.5 | 1;
  shouldAlert: boolean;
  logOnly: boolean;
};

export type OrderflowPoi = {
  kind: "order-block" | "fvg";
  side: "bid" | "ask";
  zoneLow: number;
  zoneHigh: number;
};

export type OrderflowSnapshot = {
  symbol: string;
  interval: string;
  barTime: number;
  barClosed: boolean;
  price: number;
  previousPrice: number | null;
  recentCandles: readonly Candle[];
  poi: OrderflowPoi | null;
  nearPoi: boolean;
  openInterest: {
    current: number | null;
    deltaPct: number | null;
    slopePerMinute: number | null;
    zScore: number | null;
  };
  funding: {
    current: number | null;
    mean: number | null;
    extreme: boolean;
  };
};
