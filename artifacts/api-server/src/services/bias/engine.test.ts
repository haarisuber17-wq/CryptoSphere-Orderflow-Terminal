import assert from "node:assert/strict";
import test from "node:test";
import { BIAS_ENGINE_CONFIG } from "./config";
import { analyzeBiasFeatures } from "./features";
import {
  createBiasState,
  evaluateBiasMarket,
  updateBiasState,
  type BiasAnalysisCache,
} from "./engine";
import {
  aggregateCandles,
  candleBucketStart,
  emptyCandleStore,
  nextCandleStart,
  updateDerivedTimeframes,
} from "./timeframes";
import type {
  BiasCandle,
  BiasFlowSnapshot,
  BiasTimeframe,
  BiasTimeframeState,
} from "./types";
import { BIAS_TIMEFRAMES } from "./types";

const neutralFlow: BiasFlowSnapshot = {
  openInterest: null,
  openInterestChangePct: null,
  openInterestObservedAt: null,
  openInterestPreviousObservedAt: null,
  fundingRate: null,
  fundingObservedAt: null,
  topOfBook: null,
  topOfBookObservedAt: null,
  bids: [],
  asks: [],
  bookSource: null,
  depthPersistence: null,
  bookObservedAt: null,
};

function candleSources(
  source: "WEBSOCKET" | "REST" | null = "WEBSOCKET",
) {
  return Object.fromEntries(
    BIAS_TIMEFRAMES.map((timeframe) => [timeframe, source]),
  ) as Record<
    BiasTimeframe,
    "WEBSOCKET" | "REST" | "DERIVED_WEBSOCKET" | "DERIVED_REST" | null
  >;
}

function makeCandle(time: number, close: number, closed = true): BiasCandle {
  return {
    time,
    closeTime: time + 59_999,
    open: close - 0.5,
    high: close + 1,
    low: close - 1,
    close,
    volume: 100,
    delta: 10,
    buyVolume: 55,
    closed,
  };
}

function makeState(): BiasTimeframeState {
  return {
    direction: "NEUTRAL",
    candidate: "NEUTRAL",
    candidateBars: 0,
    lastEvaluatedCandleTime: null,
    invalidation: null,
  };
}

test("monthly aggregation respects UTC calendar boundaries", () => {
  const candles = [
    makeCandle(Date.UTC(2024, 1, 28), 100),
    makeCandle(Date.UTC(2024, 1, 29), 101),
    makeCandle(Date.UTC(2024, 2, 1), 102),
  ];
  const monthly = aggregateCandles(candles, "1M");

  assert.equal(
    candleBucketStart(Date.UTC(2024, 1, 29), "1M"),
    Date.UTC(2024, 1, 1),
  );
  assert.equal(monthly.length, 2);
  assert.equal(monthly[0]?.time, Date.UTC(2024, 1, 1));
  assert.equal(monthly[0]?.high, 102);
  assert.equal(monthly[0]?.closed, false);
  assert.equal(monthly[1]?.time, Date.UTC(2024, 2, 1));
});

test("derived candles remain forming when source candles are missing", () => {
  const candles = aggregateCandles(
    [makeCandle(0, 100), makeCandle(60_000, 101)],
    "3m",
    1_500,
    "1m",
  );

  assert.equal(candles.length, 1);
  assert.equal(candles[0]?.closed, false);
});

test("live derived candles update only the latest bucket without losing history", () => {
  const candles = emptyCandleStore();
  candles["1m"] = [
    makeCandle(0, 100),
    makeCandle(60_000, 101),
    makeCandle(120_000, 102),
  ];
  updateDerivedTimeframes(candles, "1m");

  assert.equal(candles["3m"].length, 1);
  assert.equal(candles["3m"][0]?.closed, true);

  candles["1m"].push(makeCandle(180_000, 103, false));
  updateDerivedTimeframes(candles, "1m");

  assert.equal(candles["3m"].length, 2);
  assert.equal(candles["3m"][0]?.closed, true);
  assert.equal(candles["3m"][1]?.time, 180_000);
  assert.equal(candles["3m"][1]?.closed, false);
});

test("closed-candle mode excludes the forming candle and stale feeds are neutral", () => {
  const candles = Array.from({ length: 8 }, (_, index) =>
    makeCandle(index * 60_000, 100 + index),
  );
  const forming = makeCandle(8 * 60_000, 200, false);
  const config = {
    ...BIAS_ENGINE_CONFIG,
    minimumHistoryBars: {
      ...BIAS_ENGINE_CONFIG.minimumHistoryBars,
      "1m": 8,
    },
  };
  const analysis = analyzeBiasFeatures(
    [...candles, forming],
    "1m",
    neutralFlow,
    500_000,
    500_000,
    config,
  );
  const previewAnalysis = analyzeBiasFeatures(
    [...candles, forming],
    "1m",
    neutralFlow,
    500_000,
    500_000,
    {
      ...config,
      evaluationMode: "FORMING_CANDLE_PREVIEW",
      minimumHistoryBars: {
        ...config.minimumHistoryBars,
        "1m": 9,
      },
    },
  );
  const stale = analyzeBiasFeatures(
    candles,
    "1m",
    neutralFlow,
    0,
    500_000,
    config,
  );

  assert.equal(analysis.features.reliability, 1);
  assert.equal(previewAnalysis.features.reliability, 1);
  assert.equal(stale.direction, "NEUTRAL");
  assert.equal(stale.features.reliability, 0);
});

test("hysteresis requires consecutive candle confirmations for direction changes", () => {
  const state = makeState();
  const config = { ...BIAS_ENGINE_CONFIG, confirmationBars: 2 };
  const first = updateBiasState(
    state,
    "BULLISH",
    60_000,
    null,
    false,
    false,
    config.confirmationBars,
  );
  const confirmed = updateBiasState(
    first,
    "BULLISH",
    120_000,
    null,
    false,
    false,
    config.confirmationBars,
  );
  const firstNeutral = updateBiasState(
    confirmed,
    "NEUTRAL",
    180_000,
    null,
    false,
    false,
    config.confirmationBars,
  );
  const confirmedNeutral = updateBiasState(
    firstNeutral,
    "NEUTRAL",
    240_000,
    null,
    false,
    false,
    config.confirmationBars,
  );

  assert.equal(first.direction, "NEUTRAL");
  assert.equal(confirmed.direction, "BULLISH");
  assert.equal(firstNeutral.direction, "BULLISH");
  assert.equal(confirmedNeutral.direction, "NEUTRAL");
});

test("a new directional entry is faster while reversals keep two-bar confirmation", () => {
  const confirmationBars = BIAS_ENGINE_CONFIG.confirmationBars;
  const entryConfirmationBars =
    BIAS_ENGINE_CONFIG.entryConfirmationBarsByTier.MICRO;
  const firstLong = updateBiasState(
    makeState(),
    "BULLISH",
    60_000,
    null,
    false,
    false,
    confirmationBars,
    false,
    entryConfirmationBars,
  );
  const firstReversalBar = updateBiasState(
    firstLong,
    "BEARISH",
    120_000,
    null,
    false,
    false,
    confirmationBars,
    false,
    entryConfirmationBars,
  );
  const confirmedReversal = updateBiasState(
    firstReversalBar,
    "BEARISH",
    180_000,
    null,
    false,
    false,
    confirmationBars,
    false,
    entryConfirmationBars,
  );

  assert.equal(firstLong.direction, "BULLISH");
  assert.equal(firstReversalBar.direction, "BULLISH");
  assert.equal(confirmedReversal.direction, "BEARISH");
});

test("insufficient candle history remains neutral for each timeframe", () => {
  const states = createBiasState();
  const timeframe: BiasTimeframe = "1W";
  const insufficient = analyzeBiasFeatures(
    Array.from({ length: 6 }, (_, index) =>
      makeCandle(index * 7 * 24 * 60 * 60_000, 100 + index),
    ),
    timeframe,
    neutralFlow,
    1_000_000_000,
    1_000_000_000,
  );

  assert.equal(insufficient.direction, "NEUTRAL");
  assert.equal(states[timeframe].direction, "NEUTRAL");
});

test("perpetual order-flow features are confined to the micro tier", () => {
  const now = 1_000_000;
  const candles = Array.from({ length: 20 }, (_, index) => ({
    ...makeCandle(now - (20 - index) * 60_000, 100 + index),
    delta: 30,
    buyVolume: 65,
  }));
  const config = {
    ...BIAS_ENGINE_CONFIG,
    minimumHistoryBars: {
      ...BIAS_ENGINE_CONFIG.minimumHistoryBars,
      "1m": 8,
      "1M": 8,
    },
  };
  const micro = analyzeBiasFeatures(
    candles,
    "1m",
    neutralFlow,
    now,
    now,
    config,
  );
  const macro = analyzeBiasFeatures(
    candles,
    "1M",
    neutralFlow,
    now,
    now,
    config,
  );

  assert.equal(micro.features.tier, "MICRO");
  assert.equal(micro.features.cvdAlignment, "BULLISH");
  assert.equal(macro.features.tier, "MACRO");
  assert.equal(macro.features.cvdAlignment, null);
});

test("volume profile distributes wide-candle volume across its traded range", () => {
  const candles = Array.from({ length: 60 }, (_, index) => {
    const time = index * 60_000;
    return {
      time,
      closeTime: time + 59_999,
      open: 100,
      high: index === 20 ? 110 : 100.1,
      low: index === 20 ? 90 : 99.9,
      close: 100,
      volume: index === 20 ? 100_000 : 100,
      delta: 0,
      buyVolume: index === 20 ? 50_000 : 50,
      closed: true,
    };
  });
  const last = candles.at(-1);
  assert.ok(last);
  const analysis = analyzeBiasFeatures(
    candles,
    "1m",
    neutralFlow,
    last.time,
    last.closeTime,
  );
  const profile = analysis.features.volumeProfile;

  assert.ok(profile);
  assert.ok(profile.val < 98);
  assert.ok(profile.vah > 102);
});

test("absorption requires fresh persistent depth aligned with aggressive flow", () => {
  const now = 4_000_000;
  const candles = Array.from({ length: 40 }, (_, index) => {
    const time = now - (40 - index) * 60_000;
    return {
      time,
      closeTime: time + 59_999,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 100,
      delta: index >= 36 ? -30 : 0,
      buyVolume: index >= 36 ? 35 : 50,
      closed: true,
    };
  });
  const flow: BiasFlowSnapshot = {
    ...neutralFlow,
    bids: [{ price: 99.9, qty: 100 }],
    asks: [{ price: 100.1, qty: 20 }],
    bookSource: "DEPTH",
    depthPersistence: { bid: 0.9, ask: 0.2 },
    bookObservedAt: now,
  };
  const withDepth = analyzeBiasFeatures(
    candles,
    "1m",
    flow,
    now,
    now,
  );
  const withoutDepth = analyzeBiasFeatures(
    candles,
    "1m",
    { ...flow, bookSource: null, depthPersistence: null },
    now,
    now,
  );

  assert.equal(withDepth.features.absorption, "BULLISH");
  assert.equal(withoutDepth.features.absorption, null);
});

test("open-interest quadrants use only the candle delta inside the OI sample window", () => {
  const now = 2_000_000;
  const candles = Array.from({ length: 40 }, (_, index) => ({
    ...makeCandle(now - (40 - index) * 60_000, 100 + index),
    delta: 30,
    buyVolume: 65,
  }));
  const flow: BiasFlowSnapshot = {
    ...neutralFlow,
    openInterest: 1_000,
    openInterestChangePct: 1,
    openInterestPreviousObservedAt: now - 5 * 60_000,
    openInterestObservedAt: now,
  };
  const fresh = analyzeBiasFeatures(
    candles,
    "1m",
    flow,
    now,
    now,
    BIAS_ENGINE_CONFIG,
  );
  const staleWindow = analyzeBiasFeatures(
    candles,
    "1m",
    {
      ...flow,
      openInterestPreviousObservedAt: now - 30 * 60_000,
    },
    now,
    now,
    BIAS_ENGINE_CONFIG,
  );

  assert.equal(fresh.features.oiDeltaQuadrant, "LONG_BUILDUP");
  assert.equal(staleWindow.features.oiDeltaQuadrant, null);
});

test("clear micro displacement resolves to a directional bias", () => {
  const now = 4_000_000;
  const candles = Array.from({ length: 60 }, (_, index) => {
    const close = 100 + index * 0.2 + Math.sin((index * Math.PI) / 4) * 0.6;
    return {
      time: index * 60_000,
      closeTime: index * 60_000 + 59_999,
      open: close - 0.1,
      high: close + 0.15,
      low: close - 0.15,
      close,
      volume: 100,
      delta: 20,
      buyVolume: 60,
      closed: true,
    };
  });
  const prior = candles[58];
  const last = candles[59];
  assert.ok(prior);
  assert.ok(last);
  candles[59] = {
    ...last,
    open: prior.close,
    close: prior.close + 2,
    high: prior.close + 2.1,
    low: prior.close - 0.1,
    volume: 250,
    delta: 200,
    buyVolume: 225,
  };
  const analysis = analyzeBiasFeatures(candles, "1m", neutralFlow, now, now, {
    ...BIAS_ENGINE_CONFIG,
    minimumHistoryBars: {
      ...BIAS_ENGINE_CONFIG.minimumHistoryBars,
      "1m": 8,
    },
  });

  assert.equal(analysis.direction, "BULLISH");
  assert.equal(analysis.features.displacement, "BULLISH");
  assert.ok(analysis.invalidation);
});

test("weak directional drift without independent confirmation stays neutral", () => {
  const candles = Array.from({ length: 60 }, (_, index) => {
    const close =
      100 + index * 0.2 + Math.sin((index * Math.PI) / 4) * 0.6;
    return {
      time: index * 60_000,
      closeTime: index * 60_000 + 59_999,
      open: close - 0.1,
      high: close + 0.15,
      low: close - 0.15,
      close,
      volume: 100,
      delta: 0,
      buyVolume: 50,
      closed: true,
    };
  });
  const last = candles.at(-1);
  assert.ok(last);
  const analysis = analyzeBiasFeatures(
    candles,
    "1m",
    neutralFlow,
    last.time,
    last.closeTime,
  );

  assert.equal(analysis.features.displacement, null);
  assert.equal(analysis.direction, "NEUTRAL");
});

test("clear micro downside displacement resolves to a bearish bias", () => {
  const now = 4_000_000;
  const candles = Array.from({ length: 60 }, (_, index) => {
    const close = 112 - index * 0.2 + Math.sin((index * Math.PI) / 4) * 0.6;
    return {
      time: index * 60_000,
      closeTime: index * 60_000 + 59_999,
      open: close + 0.1,
      high: close + 0.15,
      low: close - 0.15,
      close,
      volume: 100,
      delta: -20,
      buyVolume: 40,
      closed: true,
    };
  });
  const prior = candles[58];
  const last = candles[59];
  assert.ok(prior);
  assert.ok(last);
  candles[59] = {
    ...last,
    open: prior.close,
    close: prior.close - 2,
    high: prior.close + 0.1,
    low: prior.close - 2.1,
    volume: 250,
    delta: -200,
    buyVolume: 25,
  };
  const analysis = analyzeBiasFeatures(candles, "1m", neutralFlow, now, now, {
    ...BIAS_ENGINE_CONFIG,
    minimumHistoryBars: {
      ...BIAS_ENGINE_CONFIG.minimumHistoryBars,
      "1m": 8,
    },
  });

  assert.equal(analysis.direction, "BEARISH");
  assert.equal(analysis.features.displacement, "BEARISH");
  assert.ok(analysis.invalidation);
});

test("an unhealthy market publishes all nine timeframes as neutral UI rows", () => {
  const rows = evaluateBiasMarket(
    {
      symbol: "NEWUSDT",
      contractType: "usdt-m",
      candles: emptyCandleStore(),
      flow: neutralFlow,
      feed: {
        connected: false,
        lastMessageAt: null,
        lastCandleAt: {
          "1m": null,
          "3m": null,
          "5m": null,
          "15m": null,
          "1H": null,
          "4H": null,
          "1D": null,
          "1W": null,
          "1M": null,
        },
        candleSource: candleSources(null),
      },
    },
    createBiasState(),
    1_000,
  );

  assert.equal(rows.length, 9);
  assert.ok(rows.every((item) => item.row.direction === "NEUTRAL"));
  assert.deepEqual(Object.keys(rows[0]?.row ?? {}).sort(), [
    "direction",
    "symbol",
    "timeframe",
  ]);
});

test("stale websocket messages neutralize otherwise fresh candle snapshots", () => {
  const now = 1_000_000;
  const candles = emptyCandleStore();
  for (const timeframe of BIAS_TIMEFRAMES) {
    candles[timeframe] = Array.from({ length: 8 }, (_, index) =>
      makeCandle(index * 60_000, 100 + index),
    );
  }
  const lastCandleAt = Object.fromEntries(
    BIAS_TIMEFRAMES.map((timeframe) => [timeframe, now]),
  ) as Record<BiasTimeframe, number | null>;

  const rows = evaluateBiasMarket(
    {
      symbol: "STALEUSDT",
      contractType: "usdt-m",
      candles,
      flow: neutralFlow,
      feed: {
        connected: true,
        lastMessageAt: now - BIAS_ENGINE_CONFIG.staleAfterMs - 1,
        lastCandleAt,
        candleSource: candleSources(),
      },
    },
    createBiasState(),
    now,
    {
      ...BIAS_ENGINE_CONFIG,
      minimumHistoryBars: Object.fromEntries(
        BIAS_TIMEFRAMES.map((timeframe) => [timeframe, 8]),
      ) as Record<BiasTimeframe, number>,
    },
  );

  assert.equal(rows.length, BIAS_TIMEFRAMES.length);
  assert.ok(rows.every((item) => item.row.direction === "NEUTRAL"));
});

test("higher-timeframe bias survives sparse candle updates but not stale source data", () => {
  const now = 1_000_000_000;
  const fixedIntervals = {
    "1H": 60 * 60_000,
    "4H": 4 * 60 * 60_000,
    "1D": 24 * 60 * 60_000,
    "1W": 7 * 24 * 60 * 60_000,
  } as const;
  const testedTimeframes = ["1H", "4H", "1D", "1W", "1M"] as const;
  const candles = emptyCandleStore();
  for (const timeframe of testedTimeframes) {
    candles[timeframe] = Array.from({ length: 16 }, (_, index) => {
      const time =
        timeframe === "1M"
          ? Date.UTC(
              new Date(now).getUTCFullYear(),
              new Date(now).getUTCMonth() - (16 - index),
              1,
            )
          : now - (16 - index) * fixedIntervals[timeframe];
      return {
        ...makeCandle(time, 100 + index),
        closeTime: nextCandleStart(time, timeframe) - 1,
      };
    });
  }
  const lastCandleAt = Object.fromEntries(
    BIAS_TIMEFRAMES.map((timeframe) => [timeframe, now]),
  ) as Record<BiasTimeframe, number | null>;
  for (const timeframe of testedTimeframes) {
    lastCandleAt[timeframe] = now - BIAS_ENGINE_CONFIG.staleAfterMs - 1;
  }
  const market = {
    symbol: "WEEKLYUSDT",
    contractType: "usdt-m" as const,
    candles,
    flow: neutralFlow,
    feed: {
      connected: true,
      lastMessageAt: now,
      lastCandleAt,
      candleSource: candleSources(),
    },
  };
  const state = createBiasState();
  for (const timeframe of testedTimeframes) {
    state[timeframe] = {
      direction: "BULLISH",
      candidate: "BULLISH",
      candidateBars: 0,
      lastEvaluatedCandleTime: candles[timeframe].at(-1)?.time ?? null,
      invalidation: { direction: "BULLISH", price: 90 },
    };
  }
  const config = {
    ...BIAS_ENGINE_CONFIG,
    minimumHistoryBars: Object.fromEntries(
      BIAS_TIMEFRAMES.map((timeframe) => [timeframe, 8]),
    ) as Record<BiasTimeframe, number>,
  };

  const current = evaluateBiasMarket(market, state, now, config);
  for (const timeframe of testedTimeframes) {
    assert.equal(
      current.find((item) => item.row.timeframe === timeframe)?.row.direction,
      "BULLISH",
      `${timeframe} bias should survive a brief candle-update pause`,
    );
  }

  const staleMarket = {
    ...market,
    feed: {
      ...market.feed,
      lastCandleAt: {
        ...market.feed.lastCandleAt,
        "1W": now - 15 * 24 * 60 * 60_000,
      },
    },
  };
  const staleState = createBiasState();
  staleState["1W"] = { ...state["1W"] };
  const stale = evaluateBiasMarket(
    staleMarket,
    staleState,
    now,
    config,
  ).find((item) => item.row.timeframe === "1W");
  assert.equal(stale?.row.direction, "NEUTRAL");
});

test("REST candle freshness uses its fallback window without masking stale data", () => {
  const now = 1_000_000;
  const candles = emptyCandleStore();
  for (const timeframe of BIAS_TIMEFRAMES) {
    candles[timeframe] = Array.from({ length: 8 }, (_, index) =>
      makeCandle(now - (8 - index) * 60_000, 100 + index),
    );
  }
  const config = {
    ...BIAS_ENGINE_CONFIG,
    minimumHistoryBars: Object.fromEntries(
      BIAS_TIMEFRAMES.map((timeframe) => [timeframe, 8]),
    ) as Record<BiasTimeframe, number>,
  };
  const evaluateAtAge = (age: number) =>
    evaluateBiasMarket(
      {
        symbol: "RESTUSDT",
        contractType: "usdt-m",
        candles,
        flow: neutralFlow,
        feed: {
          connected: true,
          lastMessageAt: now - age,
          lastCandleAt: Object.fromEntries(
            BIAS_TIMEFRAMES.map((timeframe) => [timeframe, now - age]),
          ) as Record<BiasTimeframe, number | null>,
          candleSource: candleSources("REST"),
        },
      },
      createBiasState(),
      now,
      config,
    ).find((item) => item.row.timeframe === "1m");

  assert.ok((evaluateAtAge(2 * 60_000)?.features.reliability ?? 0) > 0);
  assert.equal(evaluateAtAge(11 * 60_000)?.features.reliability, 0);
});

test("invalidation uses candle closes, not wick-only breaches", () => {
  const now = 1_000_000;
  const lastCandleAt = Object.fromEntries(
    BIAS_TIMEFRAMES.map((timeframe) => [timeframe, now]),
  ) as Record<BiasTimeframe, number | null>;
  const base = Array.from({ length: 10 }, (_, index) =>
    makeCandle(now - (10 - index) * 60_000, 100 + index),
  );
  const config = {
    ...BIAS_ENGINE_CONFIG,
    minimumHistoryBars: {
      ...BIAS_ENGINE_CONFIG.minimumHistoryBars,
      "1m": 8,
    },
  };
  const evaluateWithLastClose = (close: number) => {
    const candles = emptyCandleStore();
    candles["1m"] = [
      ...base.slice(0, -1),
      {
        ...base[base.length - 1]!,
        open: 107.5,
        high: 109,
        low: 90,
        close,
      },
    ];
    const states = createBiasState();
    states["1m"] = {
      ...makeState(),
      direction: "BULLISH",
      candidate: "BULLISH",
      lastEvaluatedCandleTime: base[base.length - 2]!.time,
      invalidation: { direction: "BULLISH", price: 100 },
    };
    const rows = evaluateBiasMarket(
      {
        symbol: "INVALIDATIONUSDT",
        contractType: "usdt-m",
        candles,
        flow: neutralFlow,
        feed: {
          connected: true,
          lastMessageAt: now,
          lastCandleAt,
          candleSource: candleSources(),
        },
      },
      states,
      now,
      config,
    );
    return rows.find((item) => item.row.timeframe === "1m")?.row.direction;
  };

  assert.equal(evaluateWithLastClose(100.1), "BULLISH");
  assert.equal(evaluateWithLastClose(98.5), "NEUTRAL");
});

test("analysis cache reuses unchanged timeframes and invalidates changed candles", () => {
  const now = 1_000_000;
  const history = Array.from({ length: 12 }, (_, index) =>
    makeCandle(now - (12 - index) * 60_000, 100 + index),
  );
  const candles = Object.fromEntries(
    BIAS_TIMEFRAMES.map((timeframe) => [timeframe, [...history]]),
  ) as Record<BiasTimeframe, BiasCandle[]>;
  const lastCandleAt = Object.fromEntries(
    BIAS_TIMEFRAMES.map((timeframe) => [timeframe, now]),
  ) as Record<BiasTimeframe, number | null>;
  const market = {
    symbol: "CACHEUSDT",
    contractType: "usdt-m" as const,
    candles,
    flow: neutralFlow,
    feed: {
      connected: true,
      lastMessageAt: now,
      lastCandleAt,
      candleSource: candleSources(),
    },
  };
  const config = {
    ...BIAS_ENGINE_CONFIG,
    minimumHistoryBars: Object.fromEntries(
      BIAS_TIMEFRAMES.map((timeframe) => [timeframe, 8]),
    ) as Record<BiasTimeframe, number>,
  };
  const cache: BiasAnalysisCache = new Map();

  evaluateBiasMarket(market, createBiasState(), now, config, cache);
  const firstOneMinute = cache.get("1m")?.analysis;
  const firstThreeMinute = cache.get("3m")?.analysis;
  evaluateBiasMarket(market, createBiasState(), now + 1_000, config, cache);

  assert.equal(cache.get("1m")?.analysis, firstOneMinute);
  assert.equal(cache.get("3m")?.analysis, firstThreeMinute);

  const last = candles["1m"].at(-1);
  assert.ok(last);
  candles["1m"][candles["1m"].length - 1] = {
    ...last,
    close: last.close + 0.25,
  };
  evaluateBiasMarket(market, createBiasState(), now + 1_000, config, cache);

  assert.notEqual(cache.get("1m")?.analysis, firstOneMinute);
  assert.equal(cache.get("3m")?.analysis, firstThreeMinute);
});

test("strong structural shifts may confirm immediately and retain invalidation", () => {
  const invalidation = { direction: "BULLISH" as const, price: 99 };
  const state = updateBiasState(
    makeState(),
    "BULLISH",
    60_000,
    invalidation,
    true,
    false,
    BIAS_ENGINE_CONFIG.confirmationBars,
  );

  assert.equal(state.direction, "BULLISH");
  assert.deepEqual(state.invalidation, invalidation);
});
