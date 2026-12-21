import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Candle,
  ContractType,
  DepthLevel,
  MarketStatus,
  Trade,
  TradeFeedMode,
} from "@/hooks/use-binance-market";

export type ActiveAbsorptionPoi = {
  key: string;
  kind: "order-block" | "fvg" | "depth-wall";
  side: "bid" | "ask";
  createdAt: number;
  price: number;
  zoneLow: number;
  zoneHigh: number;
};

export type AbsorptionState = {
  side: "bid" | "ask";
  multiplier: number;
  active: boolean;
  refilling: boolean;
};

export type AbsorptionShieldResult = {
  pois: readonly ActiveAbsorptionPoi[];
  states: ReadonlyMap<string, AbsorptionState>;
};

type Options = {
  symbol: string;
  interval: string;
  contractType: ContractType;
  candles: readonly Candle[];
  bids: readonly DepthLevel[];
  asks: readonly DepthLevel[];
  trades: readonly Trade[];
  currentPrice: number | null;
  priceTickSize: number | null;
  marketStatus: MarketStatus;
  tradeFeedMode: TradeFeedMode;
  lastMessageAt: number | null;
  enabled: boolean;
};

type PoiRuntime = {
  poi: ActiveAbsorptionPoi;
  peakWallUsd: number;
  previousWallUsd: number;
  droppedWallUsd: number;
  wallDroppedAt: number;
  refillUntil: number;
  lastSignalAt: number;
  lastMultiplier: number;
};

const FLOW_WINDOW_MS = 5_000;
const BASELINE_WINDOWS = 6;
const TICK_INTERVAL_MS = 200;
const SIGNAL_MULTIPLIER = 2;
const DEPTH_HOLD_RATIO = 0.8;
const SIGNAL_DECAY_MS = 3_000;
const EXIT_FADE_MS = 400;
const TRADE_HISTORY_MS = FLOW_WINDOW_MS * (BASELINE_WINDOWS + 1);
const MAX_POIS = 80;

function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle] ?? 0
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function isValidCandle(candle: Candle): boolean {
  return (
    Number.isFinite(candle.time) &&
    Number.isFinite(candle.open) &&
    Number.isFinite(candle.high) &&
    Number.isFinite(candle.low) &&
    Number.isFinite(candle.close) &&
    Number.isFinite(candle.volume) &&
    candle.high >= candle.low
  );
}

export function buildActiveAbsorptionPois(
  candles: readonly Candle[],
): ActiveAbsorptionPoi[] {
  const recent = candles.filter(isValidCandle).slice(-240);
  if (recent.length < 4) return [];

  const trueRanges = recent.map((candle, index) => {
    const previousClose = recent[index - 1]?.close;
    return Math.max(
      candle.high - candle.low,
      previousClose == null ? 0 : Math.abs(candle.high - previousClose),
      previousClose == null ? 0 : Math.abs(candle.low - previousClose),
    );
  });
  const atr = median(trueRanges.slice(-14));
  const volumeBaseline = median(
    recent.slice(-30).map((candle) => candle.volume),
  );
  const pois = new Map<string, ActiveAbsorptionPoi>();

  for (let index = 2; index < recent.length; index += 1) {
    const current = recent[index];
    const twoBack = recent[index - 2];
    const previous = recent[index - 1];
    if (!current || !twoBack || !previous) continue;

    const bullishGapLow = twoBack.high;
    const bullishGapHigh = current.low;
    if (bullishGapHigh > bullishGapLow) {
      const fullyFilled = recent
        .slice(index + 1)
        .some((candle) => candle.low <= bullishGapLow);
      if (!fullyFilled) {
        const key = `fvg:bid:${current.time}`;
        pois.set(key, {
          key,
          kind: "fvg",
          side: "bid",
          createdAt: current.time,
          price: (bullishGapLow + bullishGapHigh) / 2,
          zoneLow: bullishGapLow,
          zoneHigh: bullishGapHigh,
        });
      }
    }

    const bearishGapLow = current.high;
    const bearishGapHigh = twoBack.low;
    if (bearishGapHigh > bearishGapLow) {
      const fullyFilled = recent
        .slice(index + 1)
        .some((candle) => candle.high >= bearishGapHigh);
      if (!fullyFilled) {
        const key = `fvg:ask:${current.time}`;
        pois.set(key, {
          key,
          kind: "fvg",
          side: "ask",
          createdAt: current.time,
          price: (bearishGapLow + bearishGapHigh) / 2,
          zoneLow: bearishGapLow,
          zoneHigh: bearishGapHigh,
        });
      }
    }

    const body = Math.abs(current.close - current.open);
    if (
      atr <= 0 ||
      volumeBaseline <= 0 ||
      body < atr * 1.4 ||
      current.volume < volumeBaseline * 1.35
    ) {
      continue;
    }

    const bullishImpulse = current.close > current.open;
    const oppositePrevious = bullishImpulse
      ? previous.close < previous.open
      : previous.close > previous.open;
    if (!oppositePrevious) continue;

    const zoneLow = bullishImpulse
      ? previous.low
      : Math.min(previous.open, previous.close);
    const zoneHigh = bullishImpulse
      ? Math.max(previous.open, previous.close)
      : previous.high;
    const invalidated = recent.slice(index + 1).some((candle) =>
      bullishImpulse ? candle.close < zoneLow : candle.close > zoneHigh,
    );
    if (invalidated || zoneLow <= 0 || zoneHigh <= zoneLow) continue;

    const side = bullishImpulse ? "bid" : "ask";
    const key = `order-block:${side}:${previous.time}`;
    pois.set(key, {
      key,
      kind: "order-block",
      side,
      createdAt: previous.time,
      price: (zoneLow + zoneHigh) / 2,
      zoneLow,
      zoneHigh,
    });
  }

  return [...pois.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_POIS);
}

function directionalDelta(
  trades: readonly Trade[],
  startTime: number,
  endTime: number,
  side: ActiveAbsorptionPoi["side"],
  poi?: ActiveAbsorptionPoi,
): number {
  let buyNotional = 0;
  let sellNotional = 0;
  for (const trade of trades) {
    if (
      trade.time < startTime ||
      trade.time >= endTime ||
      (poi != null &&
        (trade.price < poi.zoneLow || trade.price > poi.zoneHigh))
    ) {
      continue;
    }
    const notional =
      Number.isFinite(trade.notional) && trade.notional > 0
        ? trade.notional
        : trade.price * trade.qty;
    if (!Number.isFinite(notional) || notional <= 0) continue;
    if (trade.side === "buy") buyNotional += notional;
    else sellNotional += notional;
  }
  return side === "bid"
    ? sellNotional - buyNotional
    : buyNotional - sellNotional;
}

function wallNotional(
  levels: readonly DepthLevel[],
  poi: ActiveAbsorptionPoi,
): number {
  return levels.reduce((total, level) => {
    if (
      level.side !== poi.side ||
      !Number.isFinite(level.price) ||
      !Number.isFinite(level.qty) ||
      level.qty <= 0 ||
      level.price < poi.zoneLow ||
      level.price > poi.zoneHigh
    ) {
      return total;
    }
    return total + level.price * level.qty;
  }, 0);
}

function buildDepthWallPois(
  candles: readonly Candle[],
  bids: readonly DepthLevel[],
  asks: readonly DepthLevel[],
  anchors: Map<"bid" | "ask", number>,
): ActiveAbsorptionPoi[] {
  const recent = candles.filter(isValidCandle).slice(-70);
  if (!recent.length) return [];

  const averageRange =
    recent.reduce((sum, candle) => sum + candle.high - candle.low, 0) /
    recent.length;
  const averagePrice =
    recent.reduce((sum, candle) => sum + candle.close, 0) / recent.length;
  const halfWidth = Math.max(averageRange * 0.55, averagePrice * 0.0008);
  if (!Number.isFinite(halfWidth) || halfWidth <= 0) return [];

  const latestCandle = recent[recent.length - 1];
  if (!latestCandle) return [];

  return (["bid", "ask"] as const).flatMap((side) => {
    const levels = side === "bid" ? bids : asks;
    const validLevels = levels.filter(
      (level) =>
        Number.isFinite(level.price) &&
        Number.isFinite(level.qty) &&
        level.price > 0 &&
        level.qty > 0,
    );
    if (!validLevels.length) return [];

    const existingAnchor = anchors.get(side);
    let anchorPrice = existingAnchor;
    if (
      existingAnchor == null ||
      !validLevels.some(
        (level) => Math.abs(level.price - existingAnchor) <= halfWidth,
      )
    ) {
      anchorPrice = validLevels.reduce((heaviest, level) =>
        level.qty > heaviest.qty ? level : heaviest,
      ).price;
      anchors.set(side, anchorPrice);
    }
    if (anchorPrice == null) return [];

    const poi: ActiveAbsorptionPoi = {
      key: `depth-wall:${side}:${anchorPrice}`,
      kind: "depth-wall",
      side,
      createdAt: latestCandle.time,
      price: anchorPrice,
      zoneLow: Math.max(Number.EPSILON, anchorPrice - halfWidth),
      zoneHigh: anchorPrice + halfWidth,
    };
    return wallNotional(validLevels, poi) > 0 ? [poi] : [];
  });
}

function equalResults(
  previous: AbsorptionShieldResult,
  next: AbsorptionShieldResult,
): boolean {
  if (
    previous.pois.length !== next.pois.length ||
    previous.states.size !== next.states.size
  ) {
    return false;
  }
  if (
    previous.pois.some((poi, index) => {
      const other = next.pois[index];
      return (
        other == null ||
        poi.key !== other.key ||
        poi.zoneLow !== other.zoneLow ||
        poi.zoneHigh !== other.zoneHigh
      );
    })
  ) {
    return false;
  }
  for (const [key, state] of previous.states) {
    const other = next.states.get(key);
    if (
      other == null ||
      other.side !== state.side ||
      other.active !== state.active ||
      other.refilling !== state.refilling ||
      Math.abs(other.multiplier - state.multiplier) >= 0.05
    ) {
      return false;
    }
  }
  return true;
}

export function useAbsorptionShield(options: Options): AbsorptionShieldResult {
  const activePois = useMemo(
    () => buildActiveAbsorptionPois(options.candles),
    [options.candles],
  );
  const activePoisRef = useRef(activePois);
  const optionsRef = useRef(options);
  const tradeBufferRef = useRef<Trade[]>([]);
  const lastTradeIdRef = useRef<number | null>(null);
  const runtimeRef = useRef(new Map<string, PoiRuntime>());
  const depthWallAnchorsRef = useRef(new Map<"bid" | "ask", number>());
  const wasLiveRef = useRef(false);
  const [result, setResult] = useState<AbsorptionShieldResult>({
    pois: [],
    states: new Map(),
  });
  activePoisRef.current = activePois;
  optionsRef.current = options;

  useEffect(() => {
    tradeBufferRef.current = [];
    lastTradeIdRef.current = null;
    runtimeRef.current.clear();
    depthWallAnchorsRef.current.clear();
    wasLiveRef.current = false;
    setResult({ pois: [], states: new Map() });
  }, [options.contractType, options.interval, options.symbol]);

  useEffect(() => {
    const process = () => {
      const current = optionsRef.current;
      const now = Date.now();
      const feedLive =
        current.contractType === "usdt-m" &&
        current.marketStatus === "connected" &&
        current.tradeFeedMode === "websocket" &&
        current.lastMessageAt != null &&
        now - current.lastMessageAt <= 1_500 &&
        current.bids.length > 0 &&
        current.asks.length > 0;

      if (feedLive) {
        const unseenTrades = current.trades
          .filter(
            (trade) =>
              trade.symbol === current.symbol &&
              (lastTradeIdRef.current == null ||
                trade.id > lastTradeIdRef.current),
          )
          .sort((a, b) => a.id - b.id);
        if (unseenTrades.length) {
          tradeBufferRef.current.push(...unseenTrades);
          lastTradeIdRef.current = Math.max(
            ...unseenTrades.map((trade) => trade.id),
          );
        }
        wasLiveRef.current = true;
      } else {
        if (wasLiveRef.current) {
          tradeBufferRef.current = [];
          wasLiveRef.current = false;
        }
        const latestId = current.trades.reduce<number | null>(
          (latest, trade) =>
            trade.symbol === current.symbol
              ? Math.max(latest ?? trade.id, trade.id)
              : latest,
          null,
        );
        if (latestId != null) lastTradeIdRef.current = latestId;
      }

      tradeBufferRef.current = tradeBufferRef.current.filter(
        (trade) => now - trade.time <= TRADE_HISTORY_MS && trade.time <= now + 1_000,
      );
      const currentPois =
        current.enabled && current.contractType === "usdt-m"
          ? [
              ...activePoisRef.current,
              ...buildDepthWallPois(
                current.candles,
                current.bids,
                current.asks,
                depthWallAnchorsRef.current,
              ),
            ]
          : [];
      const currentPoiKeys = new Set(currentPois.map((poi) => poi.key));
      const states = new Map<string, AbsorptionState>();
      const displayPois = new Map<string, ActiveAbsorptionPoi>();
      const currentTrades = tradeBufferRef.current.filter(
        (trade) => trade.time >= now - FLOW_WINDOW_MS && trade.time <= now,
      );
      for (const poi of currentPois) {
        displayPois.set(poi.key, poi);
        let runtime = runtimeRef.current.get(poi.key);
        if (!runtime) {
          runtime = {
            poi,
            peakWallUsd: 0,
            previousWallUsd: 0,
            droppedWallUsd: 0,
            wallDroppedAt: 0,
            refillUntil: 0,
            lastSignalAt: 0,
            lastMultiplier: 0,
          };
          runtimeRef.current.set(poi.key, runtime);
        }
        runtime.poi = poi;

        const startTime = now - FLOW_WINDOW_MS;
        const windowTrades = currentTrades.filter(
          (trade) =>
            trade.time >= startTime &&
            trade.time <= now &&
            trade.price >= poi.zoneLow &&
            trade.price <= poi.zoneHigh,
        );
        const directionalNotional = directionalDelta(
          windowTrades,
          startTime,
          now + 1,
          poi.side,
          poi,
        );
        const baseline =
          Array.from({ length: BASELINE_WINDOWS }, (_, index) => {
            const endTime = now - (index + 1) * FLOW_WINDOW_MS;
            const start = endTime - FLOW_WINDOW_MS;
            return Math.max(
              0,
              directionalDelta(
                tradeBufferRef.current,
                start,
                endTime,
                poi.side,
                poi,
              ),
            );
          }).reduce((sum, value) => sum + value, 0) / BASELINE_WINDOWS;
        const multiplier = baseline > 0 ? directionalNotional / baseline : 0;

        const windowPrices = windowTrades.map((trade) => trade.price);
        const priceDisplacement = windowPrices.length
          ? Math.max(...windowPrices) - Math.min(...windowPrices)
          : Number.POSITIVE_INFINITY;
        const stallLimit = Math.max(
          poi.price * 0.0003,
          current.priceTickSize != null && current.priceTickSize > 0
            ? current.priceTickSize * 2
            : 0,
        );
        const priceInsidePoi =
          current.currentPrice != null &&
          current.currentPrice >= poi.zoneLow &&
          current.currentPrice <= poi.zoneHigh;
        const priceStalled =
          windowTrades.length > 0 &&
          priceInsidePoi &&
          priceDisplacement <= stallLimit;

        const levels = poi.side === "bid" ? current.bids : current.asks;
        const wallUsd = wallNotional(levels, poi);
        if (wallUsd > runtime.peakWallUsd) {
          runtime.peakWallUsd = wallUsd;
        }
        if (
          runtime.previousWallUsd > 0 &&
          wallUsd < runtime.previousWallUsd * DEPTH_HOLD_RATIO
        ) {
          runtime.droppedWallUsd = wallUsd;
          runtime.wallDroppedAt = now;
        }
        const refillDetected =
          runtime.wallDroppedAt > 0 &&
          now - runtime.wallDroppedAt <= 2_000 &&
          runtime.droppedWallUsd > 0 &&
          wallUsd >= runtime.droppedWallUsd * 1.2;
        if (refillDetected) {
          runtime.refillUntil = now + 800;
          runtime.wallDroppedAt = 0;
        }
        const refilling = now < runtime.refillUntil;
        const wallHeld =
          wallUsd > 0 &&
          runtime.peakWallUsd > 0 &&
          wallUsd >= runtime.peakWallUsd * DEPTH_HOLD_RATIO;
        runtime.previousWallUsd = wallUsd;

        const signal =
          directionalNotional > 0 &&
          multiplier >= SIGNAL_MULTIPLIER &&
          priceStalled &&
          (wallHeld || refilling);
        if (signal) {
          runtime.lastSignalAt = now;
          runtime.lastMultiplier = multiplier;
        }

        const signalAge = now - runtime.lastSignalAt;
        if (runtime.lastSignalAt > 0 && signalAge <= SIGNAL_DECAY_MS + EXIT_FADE_MS) {
          states.set(poi.key, {
            side: poi.side,
            multiplier: runtime.lastMultiplier,
            active: signalAge <= SIGNAL_DECAY_MS,
            refilling: signalAge <= SIGNAL_DECAY_MS && refilling,
          });
        }
      }

      for (const [key, runtime] of runtimeRef.current) {
        if (currentPoiKeys.has(key)) continue;
        const signalAge = now - runtime.lastSignalAt;
        if (runtime.lastSignalAt <= 0 || signalAge > SIGNAL_DECAY_MS + EXIT_FADE_MS) {
          runtimeRef.current.delete(key);
          continue;
        }
        displayPois.set(key, runtime.poi);
        states.set(key, {
          side: runtime.poi.side,
          multiplier: runtime.lastMultiplier,
          active: signalAge <= SIGNAL_DECAY_MS,
          refilling: false,
        });
      }

      const next = {
        pois: [...displayPois.values()],
        states,
      };
      setResult((previous) => (equalResults(previous, next) ? previous : next));
    };

    process();
    const timer = window.setInterval(process, TICK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [options.contractType, options.interval, options.symbol]);

  return result;
}
