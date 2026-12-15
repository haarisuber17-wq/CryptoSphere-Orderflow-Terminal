import { logger } from "../../lib/logger";
import { BIAS_ENGINE_CONFIG } from "./config";
import {
  aggregateCandles,
  buildDerivedTimeframes,
  emptyCandleStore,
  mergeCandles,
  updateDerivedTimeframes,
} from "./timeframes";
import { BIAS_TIMEFRAMES } from "./types";
import type {
  BiasCandle,
  BiasContractType,
  BiasFlowSnapshot,
  BiasMarketSnapshot,
  BiasTimeframe,
} from "./types";

const CONTRACTS: Record<
  BiasContractType,
  { rest: string; websocket: string; prefix: string }
> = {
  "usdt-m": {
    rest: "https://fapi.binance.com",
    websocket: "wss://fstream.binance.com/ws",
    prefix: "fapi",
  },
  "coin-m": {
    rest: "https://dapi.binance.com",
    websocket: "wss://dstream.binance.com/ws",
    prefix: "dapi",
  },
};

const HISTORY_INTERVALS: Array<{
  interval: string;
  timeframe: BiasTimeframe;
  limit: number;
}> = [
  { interval: "1m", timeframe: "1m", limit: 499 },
  { interval: "15m", timeframe: "15m", limit: 300 },
  { interval: "1h", timeframe: "1H", limit: 300 },
  { interval: "1d", timeframe: "1D", limit: 499 },
];
const SOCKET_SYMBOLS_PER_SHARD = 40;

interface MutableMarket {
  snapshot: {
    symbol: string;
    contractType: BiasContractType;
    candles: Record<BiasTimeframe, BiasCandle[]>;
    flow: BiasFlowSnapshot;
    feed: BiasMarketSnapshot["feed"];
  };
  lastOpenInterest: number | null;
  lastOpenInterestAt: number | null;
  lastRestAt: number | null;
  lastDailyPollAt: number;
  minuteDelta: Map<number, number>;
  depthHistory: Array<{
    observedAt: number;
    bids: Array<{ price: number; qty: number }>;
    asks: Array<{ price: number; qty: number }>;
  }>;
}

interface ExchangeSymbol {
  symbol?: unknown;
  contractType?: unknown;
  status?: unknown;
  contractStatus?: unknown;
}

interface KlineMessage {
  e?: unknown;
  E?: unknown;
  s?: unknown;
  k?: {
    i?: unknown;
    t?: unknown;
    T?: unknown;
    o?: unknown;
    h?: unknown;
    l?: unknown;
    c?: unknown;
    v?: unknown;
    V?: unknown;
    x?: unknown;
  };
}

interface CombinedMessage {
  stream?: unknown;
  data?: unknown;
}

interface SocketShard {
  contractType: BiasContractType;
  symbols: string[];
  socket: WebSocket | null;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  retired: boolean;
}

type SnapshotListener = (
  snapshot: BiasMarketSnapshot,
  evaluate: boolean,
) => void;
type RemovalListener = (contractType: BiasContractType, symbol: string) => void;

const emptyFlow = (): BiasFlowSnapshot => ({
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
});

function finiteNumber(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseHistoryKlines(value: unknown, now: number): BiasCandle[] {
  if (!Array.isArray(value)) return [];
  const candles: BiasCandle[] = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length < 10) continue;
    const time = finiteNumber(row[0]);
    const closeTime = finiteNumber(row[6]);
    const open = finiteNumber(row[1]);
    const high = finiteNumber(row[2]);
    const low = finiteNumber(row[3]);
    const close = finiteNumber(row[4]);
    const volume = finiteNumber(row[5]);
    const buyVolume = finiteNumber(row[9]);
    if (
      time == null ||
      closeTime == null ||
      open == null ||
      high == null ||
      low == null ||
      close == null ||
      volume == null ||
      buyVolume == null ||
      open <= 0 ||
      high < low ||
      volume < 0
    ) {
      continue;
    }
    candles.push({
      time,
      closeTime,
      open,
      high,
      low,
      close,
      volume,
      buyVolume,
      delta: 2 * buyVolume - volume,
      closed: closeTime < now,
    });
  }
  return candles.sort((left, right) => left.time - right.time);
}

function createMarket(
  symbol: string,
  contractType: BiasContractType,
): MutableMarket {
  const lastCandleAt: Record<BiasTimeframe, number | null> = {
    "1m": null,
    "3m": null,
    "5m": null,
    "15m": null,
    "1H": null,
    "4H": null,
    "1D": null,
    "1W": null,
    "1M": null,
  };
  const candleSource: BiasMarketSnapshot["feed"]["candleSource"] = {
    "1m": null,
    "3m": null,
    "5m": null,
    "15m": null,
    "1H": null,
    "4H": null,
    "1D": null,
    "1W": null,
    "1M": null,
  };
  return {
    snapshot: {
      symbol,
      contractType,
      candles: emptyCandleStore(),
      flow: emptyFlow(),
      feed: {
        connected: false,
        lastMessageAt: null,
        lastCandleAt,
        candleSource,
      },
    },
    lastOpenInterest: null,
    lastOpenInterestAt: null,
    lastRestAt: null,
    lastDailyPollAt: 0,
    minuteDelta: new Map(),
    depthHistory: [],
  };
}

function asSnapshot(market: MutableMarket): BiasMarketSnapshot {
  return market.snapshot;
}

function toMarketKey(contractType: BiasContractType, symbol: string): string {
  return `${contractType}:${symbol}`;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class BinanceBiasMarketData {
  private readonly markets = new Map<string, MutableMarket>();
  private readonly shards: SocketShard[] = [];
  private readonly listeners = new Set<SnapshotListener>();
  private readonly removalListeners = new Set<RemovalListener>();
  private readonly activeSymbols = new Map<BiasContractType, Set<string>>();
  private pulseTimer: ReturnType<typeof setInterval> | null = null;
  private universeTimer: ReturnType<typeof setInterval> | null = null;
  private fallbackTimer: ReturnType<typeof setInterval> | null = null;
  private openInterestRefreshInFlight = false;
  private fallbackRefreshInFlight = false;
  private started = false;
  private stopped = false;

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeRemovals(listener: RemovalListener): () => void {
    this.removalListeners.add(listener);
    return () => this.removalListeners.delete(listener);
  }

  getSnapshots(): BiasMarketSnapshot[] {
    return [...this.markets.values()].map(asSnapshot);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    for (const contractType of ["usdt-m", "coin-m"] as const) {
      try {
        await this.discoverMarkets(contractType);
      } catch (error) {
        logger.error(
          { error, contractType },
          "Failed to discover Binance perpetual markets",
        );
      }
    }
    this.pulseTimer = setInterval(() => {
      void this.refreshFunding();
      void this.refreshOpenInterest();
    }, 5 * 60_000);
    this.universeTimer = setInterval(() => {
      for (const contractType of ["usdt-m", "coin-m"] as const) {
        void this.discoverMarkets(contractType).catch((error: unknown) => {
          logger.error(
            { error, contractType },
            "Failed to refresh Binance perpetual markets",
          );
        });
      }
    }, 30 * 60_000);
    this.fallbackTimer = setInterval(() => {
      void this.refreshStaleMarkets();
    }, 15_000);
    void this.refreshStaleMarkets();
    void this.refreshFunding();
    void this.refreshOpenInterest();
  }

  stop(): void {
    this.started = false;
    this.stopped = true;
    if (this.pulseTimer) clearInterval(this.pulseTimer);
    if (this.universeTimer) clearInterval(this.universeTimer);
    if (this.fallbackTimer) clearInterval(this.fallbackTimer);
    for (const shard of this.shards) {
      if (shard.reconnectTimer) clearTimeout(shard.reconnectTimer);
      shard.socket?.close();
    }
    this.shards.length = 0;
  }

  private emit(market: MutableMarket, evaluate: boolean): void {
    const snapshot = asSnapshot(market);
    for (const listener of this.listeners) listener(snapshot, evaluate);
  }

  private async discoverMarkets(contractType: BiasContractType): Promise<void> {
    const endpoint = CONTRACTS[contractType];
    const response = await fetch(
      `${endpoint.rest}/${endpoint.prefix}/v1/exchangeInfo`,
      {
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) {
      throw new Error(`Exchange info returned HTTP ${response.status}`);
    }
    const payload = (await response.json()) as { symbols?: ExchangeSymbol[] };
    const symbols = (payload.symbols ?? [])
      .filter(
        (item) =>
          item.contractType === "PERPETUAL" &&
          (item.status === "TRADING" || item.contractStatus === "TRADING") &&
          typeof item.symbol === "string",
      )
      .map((item) => item.symbol as string)
      .sort();
    if (!symbols.length) {
      throw new Error(
        `No active ${contractType} perpetual markets were returned`,
      );
    }

    const active = new Set(symbols);
    const previous = this.activeSymbols.get(contractType) ?? new Set<string>();
    let universeChanged = active.size !== previous.size;
    const newSymbols: string[] = [];
    for (const symbol of symbols) {
      const key = toMarketKey(contractType, symbol);
      if (!previous.has(symbol)) universeChanged = true;
      if (!this.markets.has(key)) {
        universeChanged = true;
        const market = createMarket(symbol, contractType);
        this.markets.set(key, market);
        newSymbols.push(symbol);
        this.emit(market, true);
      }
    }
    for (const symbol of previous) {
      if (active.has(symbol)) continue;
      universeChanged = true;
      this.markets.delete(toMarketKey(contractType, symbol));
      for (const listener of this.removalListeners)
        listener(contractType, symbol);
      logger.info(
        { contractType, symbol },
        "Removed inactive Binance perpetual market",
      );
    }
    this.activeSymbols.set(contractType, active);
    if (
      universeChanged ||
      !this.shards.some((shard) => shard.contractType === contractType)
    ) {
      this.replaceSocketShards(contractType, symbols);
    }
    if (newSymbols.length) void this.seedHistory(contractType, newSymbols);
    logger.info(
      { contractType, activePerpetuals: symbols.length },
      "Discovered active Binance perpetual markets",
    );
  }

  private replaceSocketShards(
    contractType: BiasContractType,
    symbols: readonly string[],
  ): void {
    const retained: SocketShard[] = [];
    for (const shard of this.shards) {
      if (shard.contractType !== contractType) {
        retained.push(shard);
        continue;
      }
      shard.retired = true;
      if (shard.reconnectTimer) clearTimeout(shard.reconnectTimer);
      shard.socket?.close();
    }
    this.shards.splice(0, this.shards.length, ...retained);
    for (
      let index = 0;
      index < symbols.length;
      index += SOCKET_SYMBOLS_PER_SHARD
    ) {
      const shardSymbols = symbols.slice(
        index,
        index + SOCKET_SYMBOLS_PER_SHARD,
      );
      const shard: SocketShard = {
        contractType,
        symbols: shardSymbols,
        socket: null,
        reconnectAttempt: 0,
        reconnectTimer: null,
        retired: false,
      };
      this.shards.push(shard);
      this.connectShard(shard);
    }
  }

  private connectShard(shard: SocketShard): void {
    if (this.stopped || shard.retired) return;
    const endpoint = CONTRACTS[shard.contractType];
    const streams = shard.symbols.flatMap((symbol) => {
      const normalized = symbol.toLowerCase();
      const symbolStreams = [
        `${normalized}@kline_1m`,
        `${normalized}@kline_1h`,
        `${normalized}@kline_1d`,
        `${normalized}@bookTicker`,
      ];
      if (BIAS_ENGINE_CONFIG.evaluationMode === "FORMING_CANDLE_PREVIEW") {
        symbolStreams.push(`${normalized}@aggTrade`);
      }
      symbolStreams.push(`${normalized}@depth5`);
      return symbolStreams;
    });
    let socket: WebSocket;
    try {
      socket = new WebSocket(endpoint.websocket);
    } catch (error) {
      logger.error(
        { error, contractType: shard.contractType },
        "Failed to create Binance bias market-data socket",
      );
      shard.reconnectAttempt += 1;
      const delayMs = Math.min(
        30_000,
        1_000 * 2 ** Math.min(shard.reconnectAttempt, 5),
      );
      shard.reconnectTimer = setTimeout(
        () => this.connectShard(shard),
        delayMs,
      );
      return;
    }
    shard.socket = socket;
    socket.onopen = () => {
      socket.send(
        JSON.stringify({
          method: "SUBSCRIBE",
          params: streams,
          id: Date.now(),
        }),
      );
      shard.reconnectAttempt = 0;
      for (const symbol of shard.symbols) {
        const market = this.markets.get(
          toMarketKey(shard.contractType, symbol),
        );
        if (!market) continue;
        market.snapshot.feed.connected = true;
        this.emit(market, false);
      }
      logger.info(
        { contractType: shard.contractType, symbols: shard.symbols.length },
        "Connected Binance bias market-data shard",
      );
    };
    socket.onmessage = (event) => {
      try {
        const envelope = JSON.parse(String(event.data)) as CombinedMessage;
        const data =
          envelope.data && typeof envelope.data === "object"
            ? envelope.data
            : envelope;
        if (!data || typeof data !== "object") return;
        this.handleStreamMessage(shard, data as Record<string, unknown>);
      } catch (error) {
        logger.warn(
          { error, contractType: shard.contractType },
          "Ignored malformed Binance stream message",
        );
      }
    };
    socket.onerror = (event) => {
      logger.warn(
        { eventType: event.type, contractType: shard.contractType },
        "Binance bias market-data socket reported an error",
      );
    };
    socket.onclose = (event) => {
      if (this.stopped || shard.retired) return;
      for (const symbol of shard.symbols) {
        const market = this.markets.get(
          toMarketKey(shard.contractType, symbol),
        );
        if (!market) continue;
        market.snapshot.feed.connected =
          market.lastRestAt != null &&
          Date.now() - market.lastRestAt <=
            BIAS_ENGINE_CONFIG.restStaleAfterMs;
        this.emit(market, true);
      }
      logger.warn(
        {
          contractType: shard.contractType,
          symbols: shard.symbols.length,
          closeCode: event.code,
          closeReason: event.reason,
        },
        "Binance bias market-data socket closed",
      );
      shard.reconnectAttempt += 1;
      const delayMs = Math.min(
        30_000,
        1_000 * 2 ** Math.min(shard.reconnectAttempt, 5),
      );
      shard.reconnectTimer = setTimeout(
        () => this.connectShard(shard),
        delayMs,
      );
    };
  }

  private handleStreamMessage(
    shard: SocketShard,
    data: Record<string, unknown>,
  ): void {
    const eventType = data.e;
    const symbol = typeof data.s === "string" ? data.s : null;
    if (!symbol) return;
    const market = this.markets.get(toMarketKey(shard.contractType, symbol));
    if (!market) return;
    const eventTime = finiteNumber(data.E) ?? Date.now();
    market.snapshot.feed.lastMessageAt = eventTime;

    if (eventType === "kline") {
      const message = data as unknown as KlineMessage;
      const kline = message.k;
      if (!kline) return;
      const interval = kline.i;
      const timeframe =
        interval === "1m"
          ? "1m"
          : interval === "1h"
            ? "1H"
            : interval === "1d"
              ? "1D"
              : null;
      if (!timeframe) return;
      const time = finiteNumber(kline.t);
      const closeTime = finiteNumber(kline.T);
      const open = finiteNumber(kline.o);
      const high = finiteNumber(kline.h);
      const low = finiteNumber(kline.l);
      const close = finiteNumber(kline.c);
      const volume = finiteNumber(kline.v);
      const buyVolume = finiteNumber(kline.V);
      if (
        time == null ||
        closeTime == null ||
        open == null ||
        high == null ||
        low == null ||
        close == null ||
        volume == null ||
        buyVolume == null
      )
        return;
      const delta =
        timeframe === "1m" && kline.x !== true
          ? (market.minuteDelta.get(time) ?? 2 * buyVolume - volume)
          : 2 * buyVolume - volume;
      const candle: BiasCandle = {
        time,
        closeTime,
        open,
        high,
        low,
        close,
        volume,
        buyVolume,
        delta,
        closed: kline.x === true,
      };
      market.snapshot.candles[timeframe] = mergeCandles(
        market.snapshot.candles[timeframe],
        [candle],
      );
      if (timeframe === "1m" && candle.closed) market.minuteDelta.delete(time);
      updateDerivedTimeframes(market.snapshot.candles, timeframe);
      const updatedTimeframes =
        timeframe === "1m"
          ? (["1m", "3m", "5m", "15m"] as const)
          : timeframe === "1H"
            ? (["1H", "4H"] as const)
            : (["1D", "1W", "1M"] as const);
      const needsInitialEvaluation = updatedTimeframes.some(
        (updatedTimeframe) => {
          const previousAt =
            market.snapshot.feed.lastCandleAt[updatedTimeframe];
          return previousAt == null || eventTime - previousAt > 20_000;
        },
      );
      for (const updatedTimeframe of updatedTimeframes) {
        market.snapshot.feed.lastCandleAt[updatedTimeframe] = eventTime;
        market.snapshot.feed.candleSource[updatedTimeframe] =
          updatedTimeframe === timeframe
            ? "WEBSOCKET"
            : "DERIVED_WEBSOCKET";
      }
      this.emit(
        market,
        BIAS_ENGINE_CONFIG.evaluationMode === "FORMING_CANDLE_PREVIEW" ||
          candle.closed ||
          needsInitialEvaluation,
      );
      return;
    }

    if (eventType === "aggTrade") {
      const time = finiteNumber(data.T);
      const quantity = finiteNumber(data.q);
      const buyerIsMaker = data.m === true;
      if (time == null || quantity == null || quantity <= 0) return;
      const minute = Math.floor(time / 60_000) * 60_000;
      const delta =
        (market.minuteDelta.get(minute) ?? 0) +
        (buyerIsMaker ? -quantity : quantity);
      market.minuteDelta.set(minute, delta);
      for (const cachedMinute of market.minuteDelta.keys()) {
        if (cachedMinute < minute - 60_000)
          market.minuteDelta.delete(cachedMinute);
      }
      return;
    }

    if (Array.isArray(data.b) && Array.isArray(data.a)) {
      const parseLevels = (
        levels: unknown[],
      ): Array<{ price: number; qty: number }> =>
        levels
          .slice(0, 20)
          .flatMap((level) => {
            if (!Array.isArray(level) || level.length < 2) return [];
            const price = finiteNumber(level[0]);
            const qty = finiteNumber(level[1]);
            return price != null && price > 0 && qty != null && qty > 0
              ? [{ price, qty }]
              : [];
          });
      const bids = parseLevels(data.b);
      const asks = parseLevels(data.a);
      if (!bids.length || !asks.length) return;
      const previousDepth = market.depthHistory
        .filter(
          (snapshot) =>
            eventTime - snapshot.observedAt <=
            BIAS_ENGINE_CONFIG.bookStaleAfterMs,
        )
        .slice(-3);
      const persistenceShare = (
        side: "bids" | "asks",
        current: readonly { price: number; qty: number }[],
      ) => {
        const totalQty = current.reduce((sum, level) => sum + level.qty, 0);
        if (totalQty <= 0 || previousDepth.length < 2) return null;
        const persistentQty = current.reduce((sum, level) => {
          const tolerance = Math.max(level.price * 0.00001, 1e-8);
          const observedCount = previousDepth.filter((snapshot) =>
            snapshot[side].some(
              (previous) =>
                Math.abs(previous.price - level.price) <= tolerance,
            ),
          ).length;
          return observedCount >= 2 ? sum + level.qty : sum;
        }, 0);
        return persistentQty / totalQty;
      };
      const depthPersistence = {
        bid: persistenceShare("bids", bids),
        ask: persistenceShare("asks", asks),
      };
      market.depthHistory.push({ observedAt: eventTime, bids, asks });
      if (market.depthHistory.length > 4) market.depthHistory.shift();
      market.snapshot.flow = {
        ...market.snapshot.flow,
        bids,
        asks,
        bookSource: "DEPTH",
        depthPersistence:
          depthPersistence.bid == null || depthPersistence.ask == null
            ? null
            : { bid: depthPersistence.bid, ask: depthPersistence.ask },
        bookObservedAt: eventTime,
      };
      this.emit(market, false);
      return;
    }

    if (eventType === "bookTicker") {
      const bidPrice = finiteNumber(data.b);
      const bidQty = finiteNumber(data.B);
      const askPrice = finiteNumber(data.a);
      const askQty = finiteNumber(data.A);
      if (
        bidPrice == null ||
        bidQty == null ||
        askPrice == null ||
        askQty == null
      )
        return;
      market.snapshot.flow = {
        ...market.snapshot.flow,
        topOfBook: { bidPrice, bidQty, askPrice, askQty },
        topOfBookObservedAt: eventTime,
      };
      this.emit(market, false);
    }
  }

  private async seedHistory(
    contractType: BiasContractType,
    symbols: readonly string[],
  ): Promise<void> {
    let cursor = 0;
    const worker = async () => {
      while (!this.stopped) {
        const symbol = symbols[cursor];
        cursor += 1;
        if (!symbol) return;
        const market = this.markets.get(toMarketKey(contractType, symbol));
        if (!market) continue;
        for (const item of HISTORY_INTERVALS) {
          if (this.stopped) return;
          try {
            const endpoint = CONTRACTS[contractType];
            const response = await fetch(
              `${endpoint.rest}/${endpoint.prefix}/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${item.interval}&limit=${item.limit}`,
              {
                cache: "no-store",
                signal: AbortSignal.timeout(15_000),
              },
            );
            if (!response.ok) {
              throw new Error(`Kline history returned HTTP ${response.status}`);
            }
            const payload = (await response.json()) as unknown;
            const candles = parseHistoryKlines(payload, Date.now());
            const observedAt = Date.now();
            market.snapshot.candles[item.timeframe] = mergeCandles(
              market.snapshot.candles[item.timeframe],
              candles,
            );
            if (item.timeframe === "1D") {
              market.lastDailyPollAt = Date.now();
            }
            if (
              item.timeframe === "1m" ||
              item.timeframe === "1H" ||
              item.timeframe === "1D"
            ) {
              buildDerivedTimeframes(market.snapshot.candles, item.timeframe);
            }
            const derivedTimeframes =
              item.timeframe === "1m"
                ? (["3m", "5m", "15m"] as const)
                : item.timeframe === "1H"
                  ? (["4H"] as const)
                  : item.timeframe === "1D"
                    ? (["1W", "1M"] as const)
                    : [];
            market.snapshot.feed.lastCandleAt[item.timeframe] = observedAt;
            market.snapshot.feed.candleSource[item.timeframe] = "REST";
            for (const timeframe of derivedTimeframes) {
              market.snapshot.feed.lastCandleAt[timeframe] = observedAt;
              market.snapshot.feed.candleSource[timeframe] = "DERIVED_REST";
            }
            market.snapshot.feed.lastMessageAt = observedAt;
            this.emit(market, false);
          } catch (error) {
            logger.warn(
              { error, contractType, symbol, interval: item.interval },
              "Failed to seed Binance bias candle history",
            );
          }
          await delay(350);
        }
        this.emit(market, true);
      }
    };
    await Promise.all(Array.from({ length: 4 }, () => worker()));
  }

  private async refreshStaleMarkets(): Promise<void> {
    if (this.stopped || this.fallbackRefreshInFlight) return;
    this.fallbackRefreshInFlight = true;
    const now = Date.now();
    const staleMarkets = [...this.markets.values()].filter((market) => {
      const lastMinuteCandleAt = market.snapshot.feed.lastCandleAt["1m"];
      return lastMinuteCandleAt == null || now - lastMinuteCandleAt > 30_000;
    });
    const failures: Array<{
      contractType: BiasContractType;
      symbol: string;
      error: string;
    }> = [];
    let cursor = 0;
    const worker = async () => {
      while (!this.stopped) {
        const market = staleMarkets[cursor];
        cursor += 1;
        if (!market) return;
        try {
          await this.refreshMarketCandles(market);
        } catch (error) {
          failures.push({
            contractType: market.snapshot.contractType,
            symbol: market.snapshot.symbol,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        await delay(250);
      }
    };

    try {
      await Promise.all(Array.from({ length: 8 }, () => worker()));
      if (failures.length) {
        logger.warn(
          {
            failedMarkets: failures.length,
            examples: failures.slice(0, 5),
          },
          "REST fallback failed to refresh Binance bias candles",
        );
      }
    } finally {
      this.fallbackRefreshInFlight = false;
    }
  }

  private async refreshMarketCandles(market: MutableMarket): Promise<void> {
    const endpoint = CONTRACTS[market.snapshot.contractType];
    const symbol = market.snapshot.symbol;
    const minuteResponse = await fetch(
      `${endpoint.rest}/${endpoint.prefix}/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=2`,
      {
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!minuteResponse.ok) {
      throw new Error(`1m fallback returned HTTP ${minuteResponse.status}`);
    }
    const observedAt = Date.now();
    const minuteCandles = parseHistoryKlines(
      await minuteResponse.json(),
      observedAt,
    );
    if (!minuteCandles.length) {
      throw new Error("1m fallback returned no valid candles");
    }
    const candles = market.snapshot.candles;
    candles["1m"] = mergeCandles(candles["1m"], minuteCandles);
    updateDerivedTimeframes(candles, "1m");

    const derivedMinuteFrames = ["3m", "5m", "15m"] as const;
    for (const timeframe of ["1m", ...derivedMinuteFrames] as const) {
      market.snapshot.feed.lastCandleAt[timeframe] = observedAt;
      market.snapshot.feed.candleSource[timeframe] =
        timeframe === "1m" ? "REST" : "DERIVED_REST";
    }

    const hourlySource = market.snapshot.feed.candleSource["1H"];
    const hourlyFreshnessMs =
      hourlySource?.endsWith("REST") === true
        ? BIAS_ENGINE_CONFIG.restStaleAfterMs
        : BIAS_ENGINE_CONFIG.staleAfterMs;
    const hourlyCandleAt = market.snapshot.feed.lastCandleAt["1H"];
    const hourlyStale =
      hourlyCandleAt == null ||
      observedAt - hourlyCandleAt > hourlyFreshnessMs;
    if (hourlyStale) {
      candles["1H"] = mergeCandles(
        candles["1H"],
        aggregateCandles(candles["1m"], "1H", 1_500, "1m"),
      );
      buildDerivedTimeframes(candles, "1H");
      for (const timeframe of ["1H", "4H"] as const) {
        market.snapshot.feed.lastCandleAt[timeframe] = observedAt;
        market.snapshot.feed.candleSource[timeframe] = "DERIVED_REST";
      }
    }

    const dailySource = market.snapshot.feed.candleSource["1D"];
    const dailyFreshnessMs =
      dailySource?.endsWith("REST") === true
        ? BIAS_ENGINE_CONFIG.restStaleAfterMs
        : BIAS_ENGINE_CONFIG.staleAfterMs;
    const dailyCandleAt = market.snapshot.feed.lastCandleAt["1D"];
    const dailyStale =
      dailyCandleAt == null ||
      observedAt - dailyCandleAt > dailyFreshnessMs;
    if (dailyStale && observedAt - market.lastDailyPollAt >= 5 * 60_000) {
      const dailyResponse = await fetch(
        `${endpoint.rest}/${endpoint.prefix}/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&limit=2`,
        {
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!dailyResponse.ok) {
        throw new Error(`1d fallback returned HTTP ${dailyResponse.status}`);
      }
      const dailyCandles = parseHistoryKlines(
        await dailyResponse.json(),
        Date.now(),
      );
      candles["1D"] = mergeCandles(candles["1D"], dailyCandles);
      buildDerivedTimeframes(candles, "1D");
      market.lastDailyPollAt = observedAt;
      market.snapshot.feed.lastCandleAt["1D"] = observedAt;
      market.snapshot.feed.candleSource["1D"] = "REST";
      for (const timeframe of ["1W", "1M"] as const) {
        market.snapshot.feed.lastCandleAt[timeframe] = observedAt;
        market.snapshot.feed.candleSource[timeframe] = "DERIVED_REST";
      }
    }

    market.lastRestAt = observedAt;
    market.snapshot.feed.connected = true;
    market.snapshot.feed.lastMessageAt = observedAt;
    this.emit(market, true);
  }

  private async refreshFunding(): Promise<void> {
    for (const contractType of ["usdt-m", "coin-m"] as const) {
      try {
        const endpoint = CONTRACTS[contractType];
        const response = await fetch(
          `${endpoint.rest}/${endpoint.prefix}/v1/premiumIndex`,
          { cache: "no-store", signal: AbortSignal.timeout(20_000) },
        );
        if (!response.ok) {
          throw new Error(`Funding snapshot returned HTTP ${response.status}`);
        }
        const payload = (await response.json()) as Array<{
          symbol?: unknown;
          lastFundingRate?: unknown;
        }>;
        if (!Array.isArray(payload)) {
          throw new TypeError(
            "Funding response must be an array of symbol snapshots",
          );
        }
        const observedAt = Date.now();
        for (const item of payload) {
          if (typeof item.symbol !== "string") continue;
          const market = this.markets.get(
            toMarketKey(contractType, item.symbol),
          );
          const fundingRate = finiteNumber(item.lastFundingRate);
          if (!market || fundingRate == null) continue;
          market.snapshot.flow = {
            ...market.snapshot.flow,
            fundingRate,
            fundingObservedAt: observedAt,
          };
          this.emit(market, false);
        }
      } catch (error) {
        logger.warn(
          { error, contractType },
          "Failed to refresh Binance funding rates",
        );
      }
    }
  }

  private async refreshOpenInterest(): Promise<void> {
    if (this.openInterestRefreshInFlight) return;
    this.openInterestRefreshInFlight = true;
    try {
      await this.refreshOpenInterestForContracts();
    } finally {
      this.openInterestRefreshInFlight = false;
    }
  }

  private async refreshOpenInterestForContracts(): Promise<void> {
    for (const contractType of ["usdt-m", "coin-m"] as const) {
      const symbols = [...this.markets.values()]
        .filter((market) => market.snapshot.contractType === contractType)
        .map((market) => market.snapshot.symbol);
      let cursor = 0;
      const worker = async () => {
        while (!this.stopped) {
          const symbol = symbols[cursor];
          cursor += 1;
          if (!symbol) return;
          const market = this.markets.get(toMarketKey(contractType, symbol));
          if (!market) continue;
          try {
            const endpoint = CONTRACTS[contractType];
            const response = await fetch(
              `${endpoint.rest}/${endpoint.prefix}/v1/openInterest?symbol=${encodeURIComponent(symbol)}`,
              { cache: "no-store", signal: AbortSignal.timeout(10_000) },
            );
            if (!response.ok) {
              throw new Error(
                `Open-interest snapshot returned HTTP ${response.status}`,
              );
            }
            const payload = (await response.json()) as {
              openInterest?: unknown;
            };
            const openInterest = finiteNumber(payload.openInterest);
            if (openInterest == null || openInterest <= 0) {
              throw new Error(
                "Open-interest response did not contain a positive value",
              );
            }
            const previous = market.lastOpenInterest;
            const previousObservedAt = market.lastOpenInterestAt;
            const observedAt = Date.now();
            market.lastOpenInterest = openInterest;
            market.lastOpenInterestAt = observedAt;
            market.snapshot.flow = {
              ...market.snapshot.flow,
              openInterest,
              openInterestChangePct:
                previous == null
                  ? null
                  : ((openInterest - previous) / previous) * 100,
              openInterestObservedAt: observedAt,
              openInterestPreviousObservedAt: previousObservedAt,
            };
            this.emit(market, false);
          } catch (error) {
            logger.warn(
              { error, contractType, symbol },
              "Failed to refresh Binance open interest",
            );
          }
          await delay(1_200);
        }
      };
      await Promise.all(Array.from({ length: 4 }, () => worker()));
    }
  }
}
