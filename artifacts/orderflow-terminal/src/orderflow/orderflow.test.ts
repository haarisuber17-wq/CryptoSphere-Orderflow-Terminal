import assert from "node:assert/strict";
import test from "node:test";
import { evaluateOrderflowSignal } from "./tierEngine";
import { routeSignal } from "./riskRouter";
import type { OrderflowSnapshot } from "./types";

function makeSnapshot(
  direction: "LONG" | "SHORT" | "NEUTRAL",
  factorCount: 5 | 3 | 0 = 5,
): OrderflowSnapshot {
  const candles = direction === "SHORT"
    ? [
        [90, 93], [93, 101], [102, 101], [101, 100], [100, 98], [99, 97],
      ]
    : direction === "LONG"
      ? [
          [100, 98], [98, 91], [90, 89], [89, 88], [88, 91], [90, 92],
        ]
      : [
          [100, 100], [100, 100], [100, 100], [100, 100], [100, 100], [100, 100],
        ];
  const short = direction === "SHORT";
  const neutral = direction === "NEUTRAL";
  const recentCandles = candles.map(([open, close], index) => ({
    time: index * 60_000,
    open,
    close,
    high: Math.max(open, close) + 1,
    low: Math.min(open, close) - 1,
    volume: 100,
    delta: neutral ? 0 : short ? -20 : 20,
    buyVolume: short ? 40 : 60,
    sellVolume: short ? 60 : 40,
    directionBias: neutral ? 0 : short ? -0.3 : 0.3,
    largeBuyVolume: 0,
    largeSellVolume: 0,
  }));
  const shouldUsePoi = !neutral;
  const oiAvailable = factorCount === 5;
  const fundingAvailable = factorCount === 5;
  const poi = shouldUsePoi
    ? short
      ? { kind: "fvg" as const, side: "ask" as const, zoneLow: 97, zoneHigh: 103 }
      : { kind: "fvg" as const, side: "bid" as const, zoneLow: 89, zoneHigh: 93 }
    : null;

  return {
    symbol: "BTCUSDT",
    interval: "1m",
    barTime: 300_000,
    barClosed: true,
    price: recentCandles[5]!.close,
    previousPrice: recentCandles[4]!.close,
    recentCandles,
    poi,
    nearPoi: shouldUsePoi,
    openInterest: {
      current: oiAvailable ? 1_010 : null,
      deltaPct: oiAvailable ? (short ? 0.5 : 0.5) : null,
      slopePerMinute: oiAvailable ? 2 : null,
      zScore: oiAvailable ? 2 : null,
    },
    funding: {
      current: fundingAvailable ? (short ? 0.001 : -0.001) : 0.0001,
      mean: fundingAvailable ? 0 : 0.0001,
      extreme: fundingAvailable,
    },
  };
}

test("all five aligned factors produce a PRIME LONG direct alert", () => {
  const signal = evaluateOrderflowSignal(makeSnapshot("LONG"));
  assert.equal(signal.direction, "LONG");
  assert.equal(signal.matchingFactors, 5);
  assert.equal(signal.tier, "PRIME_5_OF_5");
  assert.equal(signal.riskMultiplier, 1);
  assert.equal(signal.shouldAlert, true);
  assert.deepEqual(routeSignal(signal, 10_000), {
    status: "DIRECT_ALERT",
    maxPositionUsd: 10_000,
  });
});

test("three aligned factors produce a SECONDARY SHORT watchlist signal", () => {
  const signal = evaluateOrderflowSignal(makeSnapshot("SHORT", 3));
  assert.equal(signal.direction, "SHORT");
  assert.equal(signal.matchingFactors, 3);
  assert.equal(signal.tier, "SECONDARY_3_TO_4");
  assert.equal(signal.riskMultiplier, 0.5);
  assert.equal(routeSignal(signal, 10_000).status, "WATCHLIST");
});

test("fewer than three matching factors suppress alerts but retain NO_TRADE", () => {
  const signal = evaluateOrderflowSignal(makeSnapshot("NEUTRAL", 0));
  assert.equal(signal.tier, "NO_TRADE");
  assert.equal(signal.shouldAlert, false);
  assert.equal(signal.logOnly, true);
  assert.deepEqual(routeSignal(signal, 10_000), {
    status: "IGNORE",
    maxPositionUsd: 0,
  });
});

test("equal long and short factor counts resolve to NEUTRAL", () => {
  const snapshot = makeSnapshot("NEUTRAL", 0);
  snapshot.recentCandles = snapshot.recentCandles.map((candle) => ({
    ...candle,
    open: 100 - candle.time / 60_000,
    close: 99 - candle.time / 60_000,
    high: 101 - candle.time / 60_000,
    low: 98 - candle.time / 60_000,
    delta: 20,
    directionBias: -0.3,
  }));
  const signal = evaluateOrderflowSignal(snapshot);
  assert.equal(signal.direction, "NEUTRAL");
  assert.equal(signal.tier, "NO_TRADE");
});

test("secondary position size never exceeds the configured USD cap", () => {
  const signal = evaluateOrderflowSignal(makeSnapshot("SHORT", 3));
  assert.deepEqual(routeSignal(signal, 500, 2_000), {
    status: "WATCHLIST",
    maxPositionUsd: 500,
  });
});
