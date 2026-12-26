import type {
  FactorResult,
  OrderflowSnapshot,
  SignalDirection,
} from "./types";

function factor(
  key: FactorResult["key"],
  label: string,
  direction: SignalDirection,
  available: boolean,
  detail: string,
): FactorResult {
  return {
    key,
    label,
    direction,
    available,
    matched: false,
    detail,
  };
}

function pricePoiFactor(snapshot: OrderflowSnapshot): FactorResult {
  const { poi, recentCandles, nearPoi } = snapshot;
  const candle = recentCandles[recentCandles.length - 1];
  if (!poi || !candle || !nearPoi) {
    return factor(
      "price-poi",
      "Price reaction / POI",
      "NEUTRAL",
      false,
      "Waiting for a confirmed reaction at an order block or FVG.",
    );
  }

  const touched = candle.low <= poi.zoneHigh && candle.high >= poi.zoneLow;
  const bullishReaction =
    poi.side === "bid" &&
    touched &&
    candle.close >= poi.zoneLow &&
    (candle.close > candle.open ||
      (snapshot.previousPrice != null && candle.close > snapshot.previousPrice));
  const bearishReaction =
    poi.side === "ask" &&
    touched &&
    candle.close <= poi.zoneHigh &&
    (candle.close < candle.open ||
      (snapshot.previousPrice != null && candle.close < snapshot.previousPrice));

  if (bullishReaction) {
    return factor(
      "price-poi",
      "Price reaction / POI",
      "LONG",
      true,
      `Bullish rejection at bid ${poi.kind.replace("-", " ")}.`,
    );
  }
  if (bearishReaction) {
    return factor(
      "price-poi",
      "Price reaction / POI",
      "SHORT",
      true,
      `Bearish rejection at ask ${poi.kind.replace("-", " ")}.`,
    );
  }
  return factor(
    "price-poi",
    "Price reaction / POI",
    "NEUTRAL",
    true,
    "Price is near the POI, but no directional rejection is confirmed.",
  );
}

function cppFactor(snapshot: OrderflowSnapshot): FactorResult {
  const candles = snapshot.recentCandles.slice(-6);
  if (candles.length < 3) {
    return factor("cpp", "CPP divergence / absorption", "NEUTRAL", false, "Waiting for CPP bars.");
  }
  const delta = candles.reduce((sum, candle) => sum + candle.delta, 0);
  const volume = candles.reduce((sum, candle) => sum + Math.max(0, candle.volume), 0);
  if (volume <= 0) {
    return factor("cpp", "CPP divergence / absorption", "NEUTRAL", false, "Recent traded volume is unavailable.");
  }
  const share = delta / volume;
  const priceMove = candles[candles.length - 1]!.close - candles[0]!.open;
  const atSupport = snapshot.poi?.side === "bid" && snapshot.nearPoi;
  const atResistance = snapshot.poi?.side === "ask" && snapshot.nearPoi;
  const longAbsorption = atSupport && share >= 0.04 && priceMove <= 0;
  const shortAbsorption = atResistance && share <= -0.04 && priceMove >= 0;
  const longDivergence = share >= 0.12 && priceMove <= 0;
  const shortDivergence = share <= -0.12 && priceMove >= 0;

  if (longAbsorption || longDivergence) {
    return factor(
      "cpp",
      "CPP divergence / absorption",
      "LONG",
      true,
      `Positive CPP (${(share * 100).toFixed(1)}% of volume) against flat/down price.`,
    );
  }
  if (shortAbsorption || shortDivergence) {
    return factor(
      "cpp",
      "CPP divergence / absorption",
      "SHORT",
      true,
      `Negative CPP (${(share * 100).toFixed(1)}% of volume) against flat/up price.`,
    );
  }
  return factor(
    "cpp",
    "CPP divergence / absorption",
    "NEUTRAL",
    true,
    `No clear CPP/price divergence (${(share * 100).toFixed(1)}% delta share).`,
  );
}

function csdbFactor(snapshot: OrderflowSnapshot): FactorResult {
  const candles = snapshot.recentCandles.slice(-4);
  if (candles.length < 2) {
    return factor("csdb", "CSDB balance / delta flip", "NEUTRAL", false, "Waiting for CSDB bars.");
  }
  const meanBalance =
    candles.reduce((sum, candle) => sum + candle.directionBias, 0) / candles.length;
  const previous = candles[candles.length - 2]!.directionBias;
  const current = candles[candles.length - 1]!.directionBias;
  const previousDelta = candles[candles.length - 2]!.delta;
  const currentDelta = candles[candles.length - 1]!.delta;
  const long =
    meanBalance >= 0.2 ||
    (previous <= 0 && current >= 0.15) ||
    (previousDelta <= 0 && currentDelta > 0);
  const short =
    meanBalance <= -0.2 ||
    (previous >= 0 && current <= -0.15) ||
    (previousDelta >= 0 && currentDelta < 0);

  if (long && !short) {
    return factor(
      "csdb",
      "CSDB balance / delta flip",
      "LONG",
      true,
      `Buyer balance ${meanBalance.toFixed(2)} with aligned direction or delta flip.`,
    );
  }
  if (short && !long) {
    return factor(
      "csdb",
      "CSDB balance / delta flip",
      "SHORT",
      true,
      `Seller balance ${meanBalance.toFixed(2)} with aligned direction or delta flip.`,
    );
  }
  return factor(
    "csdb",
    "CSDB balance / delta flip",
    "NEUTRAL",
    true,
    `No clear CSDB direction (balance ${meanBalance.toFixed(2)}).`,
  );
}

function openInterestFactor(snapshot: OrderflowSnapshot): FactorResult {
  const { current, deltaPct, slopePerMinute, zScore } = snapshot.openInterest;
  if (
    current == null ||
    deltaPct == null ||
    slopePerMinute == null ||
    zScore == null
  ) {
    return factor(
      "open-interest",
      "Open-interest surge / unwind",
      "NEUTRAL",
      false,
      "Waiting for a sufficiently long OI sample history.",
    );
  }
  if (Math.abs(deltaPct) < 0.15 && Math.abs(zScore) < 1.5) {
    return factor(
      "open-interest",
      "Open-interest surge / unwind",
      "NEUTRAL",
      true,
      `OI change ${deltaPct >= 0 ? "+" : ""}${deltaPct.toFixed(2)}%; no material surge.`,
    );
  }

  const candles = snapshot.recentCandles.slice(-4);
  const priceMove =
    candles.length > 1
      ? candles[candles.length - 1]!.close - candles[0]!.open
      : 0;
  const risingOi = deltaPct > 0;
  const direction: SignalDirection =
    risingOi
      ? priceMove > 0
        ? "LONG"
        : priceMove < 0
          ? "SHORT"
          : "NEUTRAL"
      : priceMove < 0
        ? "LONG"
        : priceMove > 0
          ? "SHORT"
          : "NEUTRAL";
  return factor(
    "open-interest",
    "Open-interest surge / unwind",
    direction,
    true,
    `${risingOi ? "OI building" : "OI unwinding"} ${deltaPct >= 0 ? "+" : ""}${deltaPct.toFixed(2)}% · slope ${slopePerMinute.toFixed(2)}/min · z ${zScore.toFixed(2)}.`,
  );
}

function fundingFactor(snapshot: OrderflowSnapshot): FactorResult {
  const { current, mean, extreme } = snapshot.funding;
  if (current == null) {
    return factor("funding", "Funding extreme / crowding", "NEUTRAL", false, "Funding data unavailable.");
  }
  if (!extreme) {
    return factor(
      "funding",
      "Funding extreme / crowding",
      "NEUTRAL",
      true,
      `Funding ${(current * 100).toFixed(4)}% · no crowding extreme.`,
    );
  }
  const direction: SignalDirection = current > 0 ? "SHORT" : "LONG";
  return factor(
    "funding",
    "Funding extreme / crowding",
    direction,
    true,
    `${current > 0 ? "Positive funding crowds longs" : "Negative funding crowds shorts"} · ${(current * 100).toFixed(4)}% (rolling mean ${mean == null ? "n/a" : `${(mean * 100).toFixed(4)}%`}).`,
  );
}

export function evaluateFactors(snapshot: OrderflowSnapshot): FactorResult[] {
  return [
    pricePoiFactor(snapshot),
    cppFactor(snapshot),
    csdbFactor(snapshot),
    openInterestFactor(snapshot),
    fundingFactor(snapshot),
  ];
}
