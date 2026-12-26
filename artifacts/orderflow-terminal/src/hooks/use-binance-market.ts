import { startTransition, useCallback, useEffect, useRef, useState } from 'react';

export type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number; delta: number; buyVolume: number; sellVolume: number; directionBias: number; largeBuyVolume: number; largeSellVolume: number };
export type DepthLevel = { price: number; qty: number; side: 'bid' | 'ask' };
export type DepthBookChange = { id: number; symbol: string; side: 'bid' | 'ask'; price: number; previousQty: number; qty: number; time: number };
export type Trade = { id: number; symbol: string; price: number; qty: number; notional: number; time: number; side: 'buy' | 'sell'; isLarge: boolean };
export type AggressiveTradeFlow = {
  buyNotional: number;
  sellNotional: number;
  lastAggressiveTradeAt: number | null;
  websocketConnectedAt: number | null;
  notionalAvailable: boolean;
};
export type LevelExecution = { price: number; side: Trade['side']; qty: number; notional: number; tradeCount: number; candleTime: number };
export type Liquidation = { id: number; price: number; qty: number; notional: number; time: number; side: 'buy' | 'sell' };
export type MarketStatus = 'connecting' | 'connected' | 'disconnected' | 'paused' | 'error';
export type ContractType = 'usdt-m' | 'coin-m';
export type TradeFeedMode = 'waiting' | 'websocket' | 'rest-fallback' | 'error';
export type TradeHistoryStatus = 'loading' | 'complete' | 'partial' | 'error';
export type SymbolInfo = { symbol: string; baseAsset: string; quoteAsset: string; contractType: ContractType; volume: number; volumeSpike: number; change: number; lastPrice: number; contractSize?: number | null; priceTickSize?: number | null };
export type MarketPulse = { openInterest: number | null; fundingRate: number | null; markPrice: number | null; nextFundingTime: number | null; updatedAt: number | null };
export type OpenInterestMarket = {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  openInterest: number;
  openInterestValue: number | null;
  change5m: number | null;
  fundingRate: number | null;
  updatedAt: number;
};
export type OpenInterestFeed = {
  phase: 'loading' | 'scanning' | 'live' | 'degraded' | 'error';
  message: string;
  updatedAt: number | null;
  scanned: number;
  total: number;
};
type OpenInterestRequestResult =
  | { item: SymbolInfo; ok: true; rateLimited: false; value: number }
  | { item: SymbolInfo; ok: false; rateLimited: boolean; error: string };

export const BINANCE_FUTURES_ENDPOINTS: Record<ContractType, { rest: string; ws: string }> = {
  'usdt-m': { rest: 'https://fapi.binance.com', ws: 'wss://fstream.binance.com/stream?' },
  'coin-m': { rest: 'https://dapi.binance.com', ws: 'wss://dstream.binance.com/stream?' },
};

const num = (value: unknown) => Number(value);
const MAX_TRADE_HISTORY = 100_000;
const MAX_HISTORICAL_TRADE_PAGES = 100;
const MAX_SEEN_TRADE_IDS = MAX_TRADE_HISTORY * 2;
const MAX_AGG_TRADE_RANGE_MS = 60 * 60 * 1_000;

export function useBinanceMarket(symbol: string, interval: string, paused: boolean, contractType: ContractType = 'usdt-m', contractSize: number | null = null) {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [bids, setBids] = useState<DepthLevel[]>([]);
  const [asks, setAsks] = useState<DepthLevel[]>([]);
  const [depthChanges, setDepthChanges] = useState<DepthBookChange[]>([]);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [tradeHistory, setTradeHistory] = useState<Trade[]>([]);
  const [tradeHistoryStatus, setTradeHistoryStatus] = useState<TradeHistoryStatus>('loading');
  const [tradeHistoryMessage, setTradeHistoryMessage] = useState<string | null>(null);
  const [aggressiveFlow, setAggressiveFlow] = useState<AggressiveTradeFlow>({
    buyNotional: 0,
    sellNotional: 0,
    lastAggressiveTradeAt: null,
    websocketConnectedAt: null,
    notionalAvailable: contractType !== 'coin-m' || (contractSize != null && Number.isFinite(contractSize) && contractSize > 0),
  });
  const [tradeFeedMode, setTradeFeedMode] = useState<TradeFeedMode>('waiting');
  const [tradeFeedError, setTradeFeedError] = useState<string | null>(null);
  const [levelExecutions, setLevelExecutions] = useState<LevelExecution[]>([]);
  const [liquidations, setLiquidations] = useState<Liquidation[]>([]);
  const [price, setPrice] = useState<number | null>(null);
  const [change, setChange] = useState<number | null>(null);
  const [quoteVolume, setQuoteVolume] = useState<number | null>(null);
  const [status, setStatus] = useState<MarketStatus>('connecting');
  const [lastMessageAt, setLastMessageAt] = useState<number | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [reconnectKey, setReconnectKey] = useState(0);
  const socketRef = useRef<WebSocket | null>(null);
  const depthChangeIdRef = useRef(0);
  const recentNotionalRef = useRef<number[]>([]);
  const tradeHistoryRef = useRef<Trade[]>([]);
  const levelExecutionMapRef = useRef<Map<string, LevelExecution>>(new Map());
  const levelExecutionCandleRef = useRef<number | null>(null);

  const reconnect = useCallback(() => setReconnectKey((value) => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    const lower = symbol.toLowerCase();
    const binanceInterval = toBinanceInterval(interval);
    const endpoint = BINANCE_FUTURES_ENDPOINTS[contractType];
    const rest = endpoint.rest;
    type DepthUpdate = { U?: unknown; u?: unknown; pu?: unknown; b?: unknown; a?: unknown };
    const depthBook = {
      bids: new Map<number, number>(),
      asks: new Map<number, number>(),
    };
    const pendingDepthUpdates: DepthUpdate[] = [];
    let depthReady = false;
    let awaitingFirstDepthEvent = false;
    let lastDepthUpdateId = 0;
    let reconnectTimer: number | undefined;
    let depthResyncTimer: number | undefined;
    let reconnectAttempt = 0;
    let depthResyncAttempt = 0;
    let depthResyncInFlight = false;
    let serverClockOffsetMs: number | null = null;
    let lastFeedUiUpdateAt = 0;
    let clockSyncTimer: number | undefined;
    let depthChangeFlushTimer: number | undefined;
    let tradeUiFlushTimer: number | undefined;
    let tradeRestPollTimer: number | undefined;
    let aggressiveFlowTimer: number | undefined;
    let lastTradeHistoryUiUpdateAt = 0;
    let tradeHistoryTruncated = false;
    let lastAggTradeSocketAt = 0;
    let websocketConnectedAt: number | null = null;
    let tradeRestCursor: number | null = null;
    let tradeRestPollInFlight = false;
    let lastAggressiveTradeReceivedAt = 0;
    let currentTradeFeedMode: TradeFeedMode = 'waiting';
    let pendingTradeUpdates: Trade[] = [];
    let pendingDepthChanges: DepthBookChange[] = [];
    const recentAggressorTrades: Array<{
      time: number;
      side: Trade['side'];
      notional: number | null;
    }> = [];
    const seenTradeIds = new Set<number>();
    const seenTradeIdOrder: number[] = [];
    const apiPrefix = contractType === 'usdt-m' ? 'fapi' : 'dapi';
    const depthUrl = `${rest}/${apiPrefix}/v1/depth?symbol=${symbol}&limit=50`;
    setTradeFeedMode('waiting');
    setTradeFeedError(null);

    const flushDepthChanges = () => {
      depthChangeFlushTimer = undefined;
      const batch = pendingDepthChanges;
      pendingDepthChanges = [];
      if (cancelled || !batch.length) return;
      setDepthChanges((items) => [...items, ...batch].slice(-4_000));
    };

    const recordDepthChange = (side: DepthBookChange['side'], price: number, previousQty: number, qty: number) => {
      if (previousQty === qty) return;
      pendingDepthChanges.push({
        id: ++depthChangeIdRef.current,
        symbol,
        side,
        price,
        previousQty,
        qty,
        time: Date.now(),
      });
      if (depthChangeFlushTimer == null) depthChangeFlushTimer = window.setTimeout(flushDepthChanges, 120);
    };

    const syncServerClock = async () => {
      let bestSample: { offsetMs: number; roundTripMs: number } | null = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (cancelled) return;
        const requestStartedAt = Date.now();
        const monotonicStartedAt = performance.now();
        try {
          const response = await fetch(`${rest}/${apiPrefix}/v1/time`, { cache: 'no-store' });
          if (!response.ok) continue;
          const payload = await response.json() as { serverTime?: unknown };
          const serverTime = num(payload.serverTime);
          if (cancelled) return;
          if (!Number.isFinite(serverTime)) continue;
          const responseReceivedAt = Date.now();
          const roundTripMs = performance.now() - monotonicStartedAt;
          const offsetMs = serverTime - (requestStartedAt + responseReceivedAt) / 2;
          if (!bestSample || roundTripMs < bestSample.roundTripMs) bestSample = { offsetMs, roundTripMs };
        } catch {
          if (cancelled) return;
        }
        if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 120));
      }
      if (bestSample && !cancelled) serverClockOffsetMs = bestSample.offsetMs;
    };

    const publishDepth = () => {
      setBids([...depthBook.bids.entries()]
        .filter(([, qty]) => qty > 0)
        .map(([levelPrice, qty]) => ({ price: levelPrice, qty, side: 'bid' as const }))
        .sort((a, b) => b.price - a.price)
        .slice(0, 50));
      setAsks([...depthBook.asks.entries()]
        .filter(([, qty]) => qty > 0)
        .map(([levelPrice, qty]) => ({ price: levelPrice, qty, side: 'ask' as const }))
        .sort((a, b) => a.price - b.price)
        .slice(0, 50));
    };

    const updateLevelExecutions = (trade: Trade) => {
      const totals = levelExecutionMapRef.current;
      const candleTime = levelExecutionCandleRef.current;
      if (candleTime == null) return;
      const key = `${trade.side}:${trade.price}`;
      const current = totals.get(key);
      totals.set(key, current
        ? { ...current, qty: current.qty + trade.qty, notional: current.notional + trade.notional, tradeCount: current.tradeCount + 1 }
        : { price: trade.price, side: trade.side, qty: trade.qty, notional: trade.notional, tradeCount: 1, candleTime });
    };

    const flushTradeUpdates = () => {
      tradeUiFlushTimer = undefined;
      const batch = pendingTradeUpdates;
      pendingTradeUpdates = [];
      if (cancelled || !batch.length) return;

      const candleInterval = intervalMs(interval);
      const changesByTime = new Map<number, { high: number; low: number; close: number; lastTradeTime: number }>();
      for (const trade of batch) {
        const time = Math.floor(trade.time / candleInterval) * candleInterval;
        const current = changesByTime.get(time);
        changesByTime.set(time, {
          high: Math.max(current?.high ?? trade.price, trade.price),
          low: Math.min(current?.low ?? trade.price, trade.price),
          close: trade.price,
          lastTradeTime: trade.time,
        });
      }

      tradeHistoryRef.current.push(...batch);
      if (tradeHistoryRef.current.length > MAX_TRADE_HISTORY) {
        tradeHistoryTruncated = true;
        tradeHistoryRef.current.splice(0, tradeHistoryRef.current.length - MAX_TRADE_HISTORY);
      }
      const publishTradeHistory = Date.now() - lastTradeHistoryUiUpdateAt >= 250;
      const tradeHistorySnapshot = publishTradeHistory ? [...tradeHistoryRef.current] : null;
      if (publishTradeHistory) lastTradeHistoryUiUpdateAt = Date.now();

      if (tradeHistorySnapshot) setTradeHistory(tradeHistorySnapshot);
      startTransition(() => {
        setPrice(batch[batch.length - 1].price);
        setTrades((items) => [...batch.slice(-42).reverse(), ...items].slice(0, 42));
        setLevelExecutions([...levelExecutionMapRef.current.values()]);
        setCandles((items) => {
          if (!items.length) return items;
          const latest = items[items.length - 1];
          const availableTimes = new Set(items.map((item) => item.time));
          const changes = new Map<number, { high: number; low: number; close: number }>();
          for (const [time, update] of changesByTime) {
            const targetTime = availableTimes.has(time)
              ? time
              : update.lastTradeTime >= latest.time && update.lastTradeTime < latest.time + candleInterval
                ? latest.time
                : null;
            if (targetTime == null) continue;
            const current = changes.get(targetTime);
            changes.set(targetTime, {
              high: Math.max(current?.high ?? update.high, update.high),
              low: Math.min(current?.low ?? update.low, update.low),
              close: update.close,
            });
          }
          if (!changes.size) return items;

          return items.map((candle) => {
            const update = changes.get(candle.time);
            return update ? { ...candle, ...update } : candle;
          });
        });
      });
    };

    const updateTradeFeedMode = (mode: TradeFeedMode, error: string | null = null) => {
      if (currentTradeFeedMode !== mode) {
        currentTradeFeedMode = mode;
        setTradeFeedMode(mode);
      }
      if (mode !== 'error') setTradeFeedError(null);
      else if (error) setTradeFeedError(error);
    };

    const enqueueTrade = (id: number, price: number, qty: number, time: number, side: Trade['side']) => {
      if (cancelled || ![id, price, qty, time].every(Number.isFinite) || price <= 0 || qty <= 0 || seenTradeIds.has(id)) return;
      const notional = price * qty;
      if (!Number.isFinite(notional)) return;
      seenTradeIds.add(id);
      seenTradeIdOrder.push(id);
      if (seenTradeIdOrder.length > MAX_SEEN_TRADE_IDS) {
        const oldestId = seenTradeIdOrder.shift();
        if (oldestId != null) seenTradeIds.delete(oldestId);
      }

      const recent = recentNotionalRef.current;
      const sorted = [...recent.slice(-40), notional].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
      const isLarge = notional >= Math.max(25_000, median * 6);
      recentNotionalRef.current = [...recent.slice(-80), notional];
      const trade: Trade = { id, symbol, price, qty, notional, time, side, isLarge };
      const computedFlowNotional = contractType === 'coin-m'
        ? contractSize != null && contractSize > 0
          ? qty * contractSize
          : null
        : notional;
      const flowNotional = computedFlowNotional != null && Number.isFinite(computedFlowNotional)
        ? computedFlowNotional
        : null;
      recentAggressorTrades.push({ time, side, notional: flowNotional });
      updateLevelExecutions(trade);
      pendingTradeUpdates.push(trade);
      if (tradeUiFlushTimer == null) tradeUiFlushTimer = window.setTimeout(flushTradeUpdates, 33);
    };

    const enqueueHistoricalTrade = (
      id: number,
      price: number,
      qty: number,
      time: number,
      side: Trade['side'],
    ) => {
      if (cancelled || ![id, price, qty, time].every(Number.isFinite) || price <= 0 || qty <= 0 || seenTradeIds.has(id)) return;
      const notional = price * qty;
      if (!Number.isFinite(notional)) return;
      seenTradeIds.add(id);
      seenTradeIdOrder.push(id);
      if (seenTradeIdOrder.length > MAX_SEEN_TRADE_IDS) {
        const oldestId = seenTradeIdOrder.shift();
        if (oldestId != null) seenTradeIds.delete(oldestId);
      }
      const recent = recentNotionalRef.current;
      const sorted = [...recent.slice(-40), notional].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
      tradeHistoryRef.current.push({
        id,
        symbol,
        price,
        qty,
        notional,
        time,
        side,
        isLarge: notional >= Math.max(25_000, median * 6),
      });
      if (tradeHistoryRef.current.length > MAX_TRADE_HISTORY) tradeHistoryTruncated = true;
      tradeRestCursor = Math.max(tradeRestCursor ?? id, id + 1);
    };

    const refreshAggressiveFlow = () => {
      const serverNow = Date.now() + (serverClockOffsetMs ?? 0);
      const cutoff = serverNow - 5_000;
      const recent = recentAggressorTrades.filter(
        (trade) => trade.time >= cutoff && trade.time <= serverNow + 1_000,
      );
      recentAggressorTrades.length = 0;
      recent.forEach((trade) => recentAggressorTrades.push(trade));
      let buyNotional = 0;
      let sellNotional = 0;
      for (const trade of recent) {
        if (trade.time > serverNow || trade.notional == null) continue;
        if (trade.side === 'buy') buyNotional += trade.notional;
        else sellNotional += trade.notional;
      }
      const lastAggressiveTradeAt = lastAggressiveTradeReceivedAt || null;
      const currentWebsocketConnectedAt = websocketConnectedAt;
      const notionalAvailable = contractType !== 'coin-m' || (contractSize != null && Number.isFinite(contractSize) && contractSize > 0);
      setAggressiveFlow((current) =>
        current.buyNotional === buyNotional &&
        current.sellNotional === sellNotional &&
        current.lastAggressiveTradeAt === lastAggressiveTradeAt &&
        current.websocketConnectedAt === currentWebsocketConnectedAt &&
        current.notionalAvailable === notionalAvailable
          ? current
          : {
              buyNotional,
              sellNotional,
              lastAggressiveTradeAt,
              websocketConnectedAt: currentWebsocketConnectedAt,
              notionalAvailable,
            },
      );
    };

    const pollRestAggTrades = async () => {
      if (cancelled || paused || tradeRestPollInFlight || (lastAggTradeSocketAt && Date.now() - lastAggTradeSocketAt < 5_000)) return;
      tradeRestPollInFlight = true;
      try {
        const fromId = tradeRestCursor == null ? '' : `&fromId=${tradeRestCursor}`;
        const response = await fetch(`${rest}/${apiPrefix}/v1/aggTrades?symbol=${encodeURIComponent(symbol)}${fromId}&limit=1000`, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Binance aggregate-trades REST request failed (${response.status})`);
        const payload = await response.json() as Array<{ a?: unknown; p?: unknown; q?: unknown; T?: unknown; m?: unknown }>;
        if (cancelled) return;
        for (const item of payload) {
          const id = num(item.a);
          const price = num(item.p);
          const qty = num(item.q);
          const time = num(item.T);
          if (![id, price, qty, time].every(Number.isFinite) || typeof item.m !== 'boolean') throw new Error('Binance returned an invalid aggregate-trade record');
          enqueueTrade(id, price, qty, time, item.m ? 'sell' : 'buy');
          tradeRestCursor = Math.max(tradeRestCursor ?? id, id + 1);
        }
        if (payload.length) lastAggressiveTradeReceivedAt = Date.now();
        updateTradeFeedMode(lastAggTradeSocketAt && Date.now() - lastAggTradeSocketAt < 5_000 ? 'websocket' : 'rest-fallback');
      } catch (error) {
        if (!cancelled) {
          updateTradeFeedMode('error', error instanceof Error ? error.message : String(error));
          console.error('Failed to retrieve Binance aggregate trades.', error);
        }
      } finally {
        tradeRestPollInFlight = false;
      }
    };

    const loadHistoricalAggTrades = async (startTime: number, endTime: number) => {
      let pages = 0;
      let pageLimitReached = false;
      let received = 0;
      try {
        for (let rangeEnd = endTime; rangeEnd >= startTime; ) {
          const rangeStart = Math.max(startTime, rangeEnd - MAX_AGG_TRADE_RANGE_MS + 1);
          let fromId: number | null = null;
          let rangeComplete = false;
          while (!rangeComplete) {
            if (cancelled) return;
            if (pages >= MAX_HISTORICAL_TRADE_PAGES) {
              pageLimitReached = true;
              break;
            }
            const params = new URLSearchParams({
              symbol,
              limit: '1000',
              ...(fromId == null
                ? { startTime: String(rangeStart), endTime: String(rangeEnd) }
                : { fromId: String(fromId), endTime: String(rangeEnd) }),
            });
            const response = await fetch(`${rest}/${apiPrefix}/v1/aggTrades?${params}`, { cache: 'no-store' });
            if (!response.ok) throw new Error(`Binance historical aggTrades request failed (${response.status})`);
            const payload = await response.json() as Array<{ a?: unknown; p?: unknown; q?: unknown; T?: unknown; m?: unknown }>;
            if (cancelled) return;
            if (!Array.isArray(payload)) throw new Error('Binance returned an invalid historical aggTrades response');
            pages += 1;
            if (!payload.length) {
              rangeComplete = true;
              break;
            }
            let lastId: number | null = null;
            for (const item of payload) {
              const id = num(item.a);
              const tradePrice = num(item.p);
              const qty = num(item.q);
              const time = num(item.T);
              if (![id, tradePrice, qty, time].every(Number.isFinite) || typeof item.m !== 'boolean') {
                throw new Error('Binance returned an invalid historical aggTrade record');
              }
              if (time >= startTime && time <= endTime) {
                enqueueHistoricalTrade(id, tradePrice, qty, time, item.m ? 'sell' : 'buy');
                received += 1;
              }
              lastId = id;
            }
            if (payload.length < 1_000) {
              rangeComplete = true;
              break;
            }
            if (lastId == null || (fromId != null && lastId < fromId)) {
              throw new Error('Binance historical aggTrades pagination did not advance');
            }
            fromId = lastId + 1;
          }
          if (pageLimitReached) break;
          rangeEnd = rangeStart - 1;
        }

        if (cancelled) return;
        tradeHistoryRef.current = Array.from(
          new Map(tradeHistoryRef.current.map((trade) => [trade.id, trade])).values(),
        )
          .sort((a, b) => a.time - b.time || a.id - b.id)
          .slice(-MAX_TRADE_HISTORY);
        setTradeHistory([...tradeHistoryRef.current]);
        const incomplete = pageLimitReached || tradeHistoryTruncated;
        setTradeHistoryStatus(incomplete ? 'partial' : 'complete');
        setTradeHistoryMessage(incomplete
          ? pageLimitReached
            ? `Historical trade paging stopped at ${MAX_HISTORICAL_TRADE_PAGES} requests; some older prints may be missing.`
            : `The ${MAX_TRADE_HISTORY.toLocaleString()}-print history buffer was reached; some older prints may be missing.`
          : null);
      } catch (error) {
        if (cancelled) return;
        tradeHistoryRef.current = tradeHistoryRef.current
          .sort((a, b) => a.time - b.time || a.id - b.id)
          .slice(-MAX_TRADE_HISTORY);
        setTradeHistory([...tradeHistoryRef.current]);
        setTradeHistoryStatus(received > 0 ? 'partial' : 'error');
        setTradeHistoryMessage(error instanceof Error ? error.message : String(error));
        console.error('Failed to backfill recent Binance aggregate trades.', error);
      }
    };

    const scheduleReconnect = () => {
      if (cancelled || paused || reconnectTimer != null) return;
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(reconnectAttempt, 4));
      reconnectAttempt += 1;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = undefined;
        if (!cancelled) setReconnectKey((value) => value + 1);
      }, delay);
    };

    const scheduleDepthResync = () => {
      if (cancelled || paused || depthResyncTimer != null) return;
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(depthResyncAttempt, 5));
      depthResyncAttempt += 1;
      depthResyncTimer = window.setTimeout(() => {
        depthResyncTimer = undefined;
        void resyncDepth();
      }, delay);
    };

    const resyncDepth = async () => {
      if (cancelled || paused || depthResyncInFlight) return;
      depthResyncInFlight = true;
      let failed = false;
      try {
        const response = await fetch(depthUrl);
        if (!response.ok) throw new Error('Depth snapshot request failed');
        const depth = await response.json() as { bids: string[][]; asks: string[][]; lastUpdateId: number };
        if (cancelled) return;
        depthBook.bids.clear();
        depthBook.asks.clear();
        for (const [levelPrice, quantity] of depth.bids) depthBook.bids.set(num(levelPrice), num(quantity));
        for (const [levelPrice, quantity] of depth.asks) depthBook.asks.set(num(levelPrice), num(quantity));
        lastDepthUpdateId = num(depth.lastUpdateId);
        depthReady = Number.isFinite(lastDepthUpdateId);
        awaitingFirstDepthEvent = depthReady;
        depthResyncAttempt = 0;
        publishDepth();
      } catch {
        if (!cancelled) {
          depthReady = false;
          failed = true;
        }
      } finally {
        depthResyncInFlight = false;
      }
      if (cancelled) return;
      if (failed) {
        scheduleDepthResync();
        return;
      }
      const queued = pendingDepthUpdates.splice(0);
      queued.forEach((update) => applyDepthUpdate(update));
    };

    const applyDepthUpdate = (data: DepthUpdate) => {
      const firstUpdateId = num(data.U);
      const finalUpdateId = num(data.u);
      if (!Number.isFinite(firstUpdateId) || !Number.isFinite(finalUpdateId)) return;
      if (!depthReady) {
        pendingDepthUpdates.push(data);
        return;
      }
      if (finalUpdateId <= lastDepthUpdateId) return;
      const previousUpdateId = num(data.pu);
      if (awaitingFirstDepthEvent) {
        if (firstUpdateId > lastDepthUpdateId + 1) {
          depthReady = false;
          pendingDepthUpdates.push(data);
          void resyncDepth();
          return;
        }
        if (finalUpdateId < lastDepthUpdateId + 1) return;
        awaitingFirstDepthEvent = false;
      }
      const isContiguous = previousUpdateId === lastDepthUpdateId || (!Number.isFinite(previousUpdateId) && firstUpdateId <= lastDepthUpdateId + 1);
      if (firstUpdateId > lastDepthUpdateId + 1 && !isContiguous) {
        depthReady = false;
        pendingDepthUpdates.push(data);
        void resyncDepth();
        return;
      }
      for (const [levelPrice, quantity] of (data.b as string[][] | undefined) ?? []) {
        const priceValue = num(levelPrice);
        const quantityValue = num(quantity);
        if (Number.isFinite(priceValue) && Number.isFinite(quantityValue)) {
          const previousQty = depthBook.bids.get(priceValue) ?? 0;
          if (quantityValue === 0) depthBook.bids.delete(priceValue);
          else depthBook.bids.set(priceValue, quantityValue);
          recordDepthChange('bid', priceValue, previousQty, quantityValue);
        }
      }
      for (const [levelPrice, quantity] of (data.a as string[][] | undefined) ?? []) {
        const priceValue = num(levelPrice);
        const quantityValue = num(quantity);
        if (Number.isFinite(priceValue) && Number.isFinite(quantityValue)) {
          const previousQty = depthBook.asks.get(priceValue) ?? 0;
          if (quantityValue === 0) depthBook.asks.delete(priceValue);
          else depthBook.asks.set(priceValue, quantityValue);
          recordDepthChange('ask', priceValue, previousQty, quantityValue);
        }
      }
      lastDepthUpdateId = finalUpdateId;
      publishDepth();
    };

    const loadSeed = async () => {
      setStatus('connecting');
      setCandles([]);
      setBids([]);
      setAsks([]);
      setDepthChanges([]);
      setTrades([]);
      setTradeHistory([]);
      setTradeHistoryStatus('loading');
      setTradeHistoryMessage(null);
      recentAggressorTrades.length = 0;
      lastAggTradeSocketAt = 0;
      lastAggressiveTradeReceivedAt = 0;
      setAggressiveFlow({
        buyNotional: 0,
        sellNotional: 0,
        lastAggressiveTradeAt: null,
        websocketConnectedAt: null,
        notionalAvailable: contractType !== 'coin-m' || (contractSize != null && Number.isFinite(contractSize) && contractSize > 0),
      });
      setLevelExecutions([]);
      setLiquidations([]);
      setPrice(null);
      setChange(null);
      setQuoteVolume(null);
      setLatencyMs(null);
      recentNotionalRef.current = [];
      tradeHistoryRef.current = [];
      levelExecutionMapRef.current = new Map();
      levelExecutionCandleRef.current = null;
      try {
        const [klinesResponse, tickerResponse, depthResponse] = await Promise.all([
           fetch(`${rest}/dapi/v1/klines?symbol=${symbol}&interval=${binanceInterval}&limit=1000`.replace('/dapi', contractType === 'usdt-m' ? '/fapi' : '/dapi')),
           fetch(`${rest}/dapi/v1/ticker/24hr?symbol=${symbol}`.replace('/dapi', contractType === 'usdt-m' ? '/fapi' : '/dapi')),
           fetch(`${rest}/dapi/v1/depth?symbol=${symbol}&limit=50`.replace('/dapi', contractType === 'usdt-m' ? '/fapi' : '/dapi')),
        ]);
        if (!klinesResponse.ok || !tickerResponse.ok || !depthResponse.ok) throw new Error('Market data request failed');
        const [klines, ticker, depth] = await Promise.all([klinesResponse.json(), tickerResponse.json(), depthResponse.json()]);
        if (cancelled) return;
        const rawKlines = klines as unknown[][];
        const historyStartTime = num(rawKlines.slice(-16)[0]?.[0]);
        const historyEndTime = Date.now() + (serverClockOffsetMs ?? 0);
        const latestCandleTime = num(rawKlines[rawKlines.length - 1]?.[0]);
        levelExecutionCandleRef.current = Number.isFinite(latestCandleTime) ? latestCandleTime : null;
        lastKlineMessageAt = Date.now();
        const volumes = rawKlines.map((k) => num(k[5])).sort((a, b) => a - b);
        const medianVolume = volumes[Math.floor(volumes.length / 2)] ?? 0;
        const largeVolumeCutoff = medianVolume * 2.2;
        setCandles(rawKlines.map((k) => {
          const volume = num(k[5]);
          const buyVolume = num(k[9]);
          const sellVolume = Math.max(0, volume - buyVolume);
          const delta = buyVolume - sellVolume;
          const isLargeDirectionalBar = volume >= largeVolumeCutoff;
          return { time: num(k[0]), open: num(k[1]), high: num(k[2]), low: num(k[3]), close: num(k[4]), volume, delta, buyVolume, sellVolume, directionBias: volume ? delta / volume : num(k[4]) >= num(k[1]) ? 1 : -1, largeBuyVolume: isLargeDirectionalBar && delta > 0 ? buyVolume : 0, largeSellVolume: isLargeDirectionalBar && delta < 0 ? sellVolume : 0 };
        }));
        if (Number.isFinite(historyStartTime) && Number.isFinite(historyEndTime) && historyStartTime <= historyEndTime) {
          void loadHistoricalAggTrades(historyStartTime, historyEndTime);
        } else {
          setTradeHistoryStatus('error');
          setTradeHistoryMessage('Recent candle timestamps are unavailable; historical aggTrades cannot be loaded.');
        }
        setPrice(num(ticker.lastPrice));
        setChange(num(ticker.priceChangePercent));
        setQuoteVolume(num(ticker.quoteVolume));
         depthBook.bids.clear();
         depthBook.asks.clear();
         for (const [levelPrice, quantity] of depth.bids as string[][]) depthBook.bids.set(num(levelPrice), num(quantity));
         for (const [levelPrice, quantity] of depth.asks as string[][]) depthBook.asks.set(num(levelPrice), num(quantity));
         lastDepthUpdateId = num(depth.lastUpdateId);
         depthReady = Number.isFinite(lastDepthUpdateId);
         awaitingFirstDepthEvent = depthReady;
         publishDepth();
         const queued = pendingDepthUpdates.splice(0);
         queued.forEach((update) => applyDepthUpdate(update));
      } catch (error) {
        if (!cancelled) {
          setStatus('error');
          setTradeHistoryStatus('error');
          setTradeHistoryMessage(error instanceof Error ? error.message : String(error));
        }
      }
    };
    let lastKlineMessageAt = Date.now();
    let candlePollInFlight = false;
    let candlePollTimer: number | undefined;
    const pollLatestCandle = async () => {
      if (cancelled || paused || candlePollInFlight) return;
      candlePollInFlight = true;
      try {
        const response = await fetch(`${rest}/${apiPrefix}/v1/klines?symbol=${symbol}&interval=${binanceInterval}&limit=1`, { cache: 'no-store' });
        if (!response.ok) throw new Error('Live candle refresh failed');
        const rows = await response.json() as unknown[][];
        const row = rows[0];
        if (!row || row.length < 10) throw new Error('Invalid live candle response');
        if (cancelled) return;
        const volume = num(row[5]);
        const buyVolume = num(row[9]);
        const sellVolume = Math.max(0, volume - buyVolume);
        const next: Candle = {
          time: num(row[0]),
          open: num(row[1]),
          high: num(row[2]),
          low: num(row[3]),
          close: num(row[4]),
          volume,
          delta: buyVolume - sellVolume,
          buyVolume,
          sellVolume,
          directionBias: volume ? (buyVolume - sellVolume) / volume : num(row[4]) >= num(row[1]) ? 1 : -1,
          largeBuyVolume: 0,
          largeSellVolume: 0,
        };
        if (![next.time, next.open, next.high, next.low, next.close].every(Number.isFinite)) {
          throw new Error('Non-finite live candle values');
        }
        if (levelExecutionCandleRef.current !== next.time) {
          levelExecutionCandleRef.current = next.time;
          levelExecutionMapRef.current = new Map();
          setLevelExecutions([]);
        }
        setCandles((items) => {
          const previous = items.find((candle) => candle.time === next.time);
          const merged = previous
            ? { ...next, largeBuyVolume: previous.largeBuyVolume, largeSellVolume: previous.largeSellVolume }
            : next;
          const last = items[items.length - 1];
          if (last?.time === next.time) return [...items.slice(0, -1), merged];
          if (last && last.time > next.time) return items.map((candle) => candle.time === next.time ? merged : candle);
          return [...items, merged].slice(-1000);
        });
        setPrice(next.close);
        lastKlineMessageAt = Date.now();
        setLastMessageAt(lastKlineMessageAt);
        setStatus('connected');
      } catch (error) {
        if (!cancelled) {
          setStatus('error');
          console.error('Failed to refresh the live candle from Binance.', error);
        }
      } finally {
        candlePollInFlight = false;
      }
    };
    candlePollTimer = window.setInterval(() => {
      if (!cancelled && Date.now() - lastKlineMessageAt >= 1_000) void pollLatestCandle();
    }, 250);
    void loadSeed();
    void syncServerClock();
    clockSyncTimer = window.setInterval(() => void syncServerClock(), 60_000);
    aggressiveFlowTimer = window.setInterval(refreshAggressiveFlow, 250);
     const socket = new WebSocket(`${endpoint.ws}streams=${lower}@aggTrade/${lower}@depth@100ms/${lower}@kline_${binanceInterval}/${lower}@forceOrder`);
    socketRef.current = socket;
     socket.onopen = () => { if (!cancelled) { websocketConnectedAt = Date.now(); reconnectAttempt = 0; setStatus(paused ? 'paused' : 'connected'); } };
     socket.onclose = () => { websocketConnectedAt = null; if (!cancelled && !paused) { setLatencyMs(null); setStatus('disconnected'); scheduleReconnect(); } };
     socket.onerror = () => { if (!cancelled && !paused) setStatus('connecting'); };
    socket.onmessage = (event) => {
      if (cancelled || paused) return;
       let payload: { stream: string; data: Record<string, unknown> };
       try {
         payload = JSON.parse(event.data) as { stream: string; data: Record<string, unknown> };
       } catch {
         setStatus('error');
         return;
       }
      const data = payload.data;
      const receivedAt = Date.now();
      if (receivedAt - lastFeedUiUpdateAt >= 500) {
        setLastMessageAt(receivedAt);
        const eventTime = num(data.E);
        if (serverClockOffsetMs != null && Number.isFinite(eventTime)) {
          const latencyEstimateMs = receivedAt + serverClockOffsetMs - eventTime;
          setLatencyMs(latencyEstimateMs > 0 ? Math.max(1, Math.round(latencyEstimateMs)) : null);
        }
        lastFeedUiUpdateAt = receivedAt;
      }
      if (payload.stream.endsWith('@aggTrade')) {
        lastAggTradeSocketAt = Date.now();
        lastAggressiveTradeReceivedAt = Date.now();
        updateTradeFeedMode('websocket');
        enqueueTrade(num(data.a), num(data.p), num(data.q), num(data.T), data.m ? 'sell' : 'buy');
       } else if (payload.stream.endsWith('@depth@100ms')) {
         applyDepthUpdate(data as DepthUpdate);
      } else if (payload.stream.includes('@kline_')) {
        lastKlineMessageAt = receivedAt;
        const k = data.k as Record<string, unknown>;
        const volume = num(k.v);
        const buyVolume = num(k.V);
        const sellVolume = Math.max(0, volume - buyVolume);
        const delta = buyVolume - sellVolume;
        const next: Candle = {
          time: num(k.t),
          open: num(k.o),
          high: num(k.h),
          low: num(k.l),
          close: num(k.c),
          volume,
          delta,
          buyVolume,
          sellVolume,
          directionBias: volume ? delta / volume : num(k.c) >= num(k.o) ? 1 : -1,
          largeBuyVolume: 0,
          largeSellVolume: 0,
        };
        if (levelExecutionCandleRef.current !== next.time) {
          levelExecutionCandleRef.current = next.time;
          levelExecutionMapRef.current = new Map();
          setLevelExecutions([]);
        }
        setPrice(next.close);
        setCandles((items) => {
          const previous = items.find((item) => item.time === next.time);
          const merged = previous
            ? { ...next, largeBuyVolume: previous.largeBuyVolume, largeSellVolume: previous.largeSellVolume }
            : next;
           return items.length && items[items.length - 1].time === next.time ? [...items.slice(0, -1), merged] : [...items, merged].slice(-1000);
        });
       } else if (payload.stream.endsWith('@forceOrder')) {
         const order = data.o as Record<string, unknown>;
         const liquidation: Liquidation = {
           id: num(order.T) || Date.now(),
           price: num(order.ap) || num(order.p),
           qty: num(order.z) || num(order.q),
           notional: (num(order.ap) || num(order.p)) * (num(order.z) || num(order.q)),
           time: num(order.T) || Date.now(),
           side: order.S === 'BUY' ? 'buy' : 'sell',
         };
         setLiquidations((items) => [liquidation, ...items].slice(0, 500));
      }
    };
     void pollRestAggTrades();
     tradeRestPollTimer = window.setInterval(() => void pollRestAggTrades(), 5_000);
     return () => {
       cancelled = true;
       if (reconnectTimer != null) window.clearTimeout(reconnectTimer);
       if (depthResyncTimer != null) window.clearTimeout(depthResyncTimer);
       if (clockSyncTimer != null) window.clearInterval(clockSyncTimer);
       if (candlePollTimer != null) window.clearInterval(candlePollTimer);
       if (tradeUiFlushTimer != null) window.clearTimeout(tradeUiFlushTimer);
       if (depthChangeFlushTimer != null) window.clearTimeout(depthChangeFlushTimer);
       if (tradeRestPollTimer != null) window.clearInterval(tradeRestPollTimer);
       if (aggressiveFlowTimer != null) window.clearInterval(aggressiveFlowTimer);
       pendingTradeUpdates = [];
       pendingDepthChanges = [];
       socket.close();
       if (socketRef.current === socket) socketRef.current = null;
     };
   }, [contractSize, contractType, symbol, interval, paused, reconnectKey]);

  return { candles, bids, asks, depthChanges, trades, tradeHistory, tradeHistoryStatus, tradeHistoryMessage, aggressiveFlow, tradeFeedMode, tradeFeedError, levelExecutions, liquidations, price, change, quoteVolume, status: paused ? 'paused' as MarketStatus : status, lastMessageAt, latencyMs, reconnect };
}

function intervalMs(interval: string) {
  const units: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000, M: 2_592_000_000 };
  const unit = interval.slice(-1);
  return Number(interval.slice(0, -1)) * (units[unit === 'M' ? unit : unit.toLowerCase()] ?? 60_000);
}

function toBinanceInterval(interval: string) {
  const unit = interval.slice(-1);
  return unit === 'D' || unit === 'W' ? `${interval.slice(0, -1)}${unit.toLowerCase()}` : interval;
}

export function usePerpetualSymbols(contractType: ContractType = 'usdt-m') {
  const [symbols, setSymbols] = useState<SymbolInfo[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    setLoading(true);
    const rest = BINANCE_FUTURES_ENDPOINTS[contractType].rest;
    const apiPrefix = contractType === 'usdt-m' ? 'fapi' : 'dapi';
    Promise.all([fetch(`${rest}/${apiPrefix}/v1/exchangeInfo`), fetch(`${rest}/${apiPrefix}/v1/ticker/24hr`)]).then(async ([exchangeResponse, tickerResponse]) => {
      const [payload, tickerPayload] = await Promise.all([exchangeResponse.json(), tickerResponse.json()]);
      const tickers = new Map((tickerPayload as Array<Record<string, unknown>>).map((item) => [String(item.symbol), item]));
       const rawList = (payload.symbols as Array<Record<string, unknown>>).filter((item) => item.contractType === 'PERPETUAL' && item.status === 'TRADING' && (contractType === 'usdt-m' ? item.quoteAsset === 'USDT' : item.contractType === 'PERPETUAL')).map((item) => {
        const ticker = tickers.get(String(item.symbol));
          const filters = Array.isArray(item.filters) ? item.filters as Array<Record<string, unknown>> : [];
          const priceFilter = filters.find((filter) => filter.filterType === 'PRICE_FILTER');
          const priceTickSize = num(priceFilter?.tickSize);
          return { symbol: String(item.symbol), baseAsset: String(item.baseAsset), quoteAsset: String(item.quoteAsset ?? (contractType === 'usdt-m' ? 'USDT' : 'USD')), contractType, volume: num(ticker?.quoteVolume ?? ticker?.baseVolume), volumeSpike: 1, change: num(ticker?.priceChangePercent), lastPrice: num(ticker?.lastPrice), contractSize: Number.isFinite(num(item.contractSize)) ? num(item.contractSize) : null, priceTickSize: Number.isFinite(priceTickSize) && priceTickSize > 0 ? priceTickSize : null };
       });
       const sortedVolumes = rawList.map((item) => item.volume).sort((a, b) => a - b);
       const medianVolume = sortedVolumes[Math.floor(sortedVolumes.length / 2)] || 1;
       const list = rawList.map((item) => ({ ...item, volumeSpike: item.volume / medianVolume })).sort((a, b) => b.volume - a.volume);
      setSymbols(list);
    }).catch(() => setSymbols([])).finally(() => setLoading(false));
   }, [contractType]);
  return { symbols, loading };
}

export function useUsdtSymbols() {
  return usePerpetualSymbols('usdt-m');
}

export function useMarketPulse(symbol: string, contractType: ContractType = 'usdt-m') {
  const [pulse, setPulse] = useState<MarketPulse>({ openInterest: null, fundingRate: null, markPrice: null, nextFundingTime: null, updatedAt: null });

  useEffect(() => {
    let cancelled = false;
    const loadPulse = async () => {
      try {
        const rest = BINANCE_FUTURES_ENDPOINTS[contractType].rest;
        const apiPrefix = contractType === 'usdt-m' ? 'fapi' : 'dapi';
        const [interestResponse, premiumResponse] = await Promise.all([
          fetch(`${rest}/${apiPrefix}/v1/openInterest?symbol=${symbol}`),
          fetch(`${rest}/${apiPrefix}/v1/premiumIndex?symbol=${symbol}`),
        ]);
        if (!interestResponse.ok || !premiumResponse.ok) throw new Error('Market pulse request failed');
        const [interest, premium] = await Promise.all([interestResponse.json(), premiumResponse.json()]);
        if (cancelled) return;
        setPulse({
          openInterest: num(interest.openInterest),
          fundingRate: num(premium.lastFundingRate),
          markPrice: num(premium.markPrice),
          nextFundingTime: num(premium.nextFundingTime),
          updatedAt: Date.now(),
        });
      } catch {
        if (!cancelled) setPulse((current) => ({ ...current, updatedAt: Date.now() }));
      }
    };

    void loadPulse();
    const timer = window.setInterval(loadPulse, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [contractType, symbol]);

  return pulse;
}

async function fetchOpenInterestSnapshot(url: string, parentSignal: AbortSignal) {
  const requestController = new AbortController();
  const abortRequest = () => requestController.abort();
  parentSignal.addEventListener('abort', abortRequest, { once: true });
  const timeout = window.setTimeout(abortRequest, 12_000);
  try {
    return await fetch(url, { cache: 'no-store', signal: requestController.signal });
  } finally {
    window.clearTimeout(timeout);
    parentSignal.removeEventListener('abort', abortRequest);
  }
}

export function useOpenInterest(symbols: SymbolInfo[], contractType: ContractType) {
  const [markets, setMarkets] = useState<OpenInterestMarket[]>([]);
  const [feed, setFeed] = useState<OpenInterestFeed>({ phase: 'loading', message: 'Loading perpetual market list…', updatedAt: null, scanned: 0, total: 0 });
  const samplesRef = useRef(new Map<string, { at: number; value: number }[]>());
  const marketsRef = useRef(new Map<string, OpenInterestMarket>());
  const contractTypeRef = useRef(contractType);

  useEffect(() => {
    let disposed = false;
    let retryTimer: number | undefined;
    let controller: AbortController | null = null;
    const allowed = new Set(symbols.map((item) => item.symbol));

    if (contractTypeRef.current !== contractType) {
      contractTypeRef.current = contractType;
      samplesRef.current.clear();
      marketsRef.current.clear();
      setMarkets([]);
    } else {
      for (const symbol of marketsRef.current.keys()) {
        if (!allowed.has(symbol)) marketsRef.current.delete(symbol);
      }
      for (const symbol of samplesRef.current.keys()) {
        if (!allowed.has(symbol)) samplesRef.current.delete(symbol);
      }
    }

    if (!symbols.length) {
      setFeed({ phase: 'loading', message: 'Waiting for Binance perpetual symbols…', updatedAt: null, scanned: 0, total: 0 });
      return () => { disposed = true; };
    }

    const rest = BINANCE_FUTURES_ENDPOINTS[contractType].rest;
    const apiPrefix = contractType === 'usdt-m' ? 'fapi' : 'dapi';
    const schedule = (delayMs: number) => {
      if (!disposed) retryTimer = window.setTimeout(() => void scan(), delayMs);
    };

    const scan = async () => {
      if (disposed) return;
      controller = new AbortController();
      const signal = controller.signal;
      const updatedMarkets = new Map(marketsRef.current);
      const markPrices = new Map<string, number>();
      const fundingRates = new Map<string, number | null>();
      let markPriceError: string | null = null;
      let rateLimited = false;
      let scanned = 0;
      let succeeded = 0;
      let failed = 0;
      let valueUnavailable = 0;
      let firstError: string | null = null;
      setFeed((current) => ({ ...current, phase: 'scanning', message: `Scanning 0/${symbols.length} perpetual OI snapshots…`, scanned: 0, total: symbols.length }));

      try {
        const response = await fetchOpenInterestSnapshot(`${rest}/${apiPrefix}/v1/premiumIndex`, signal);
        if (response.status === 418 || response.status === 429) {
          rateLimited = true;
          firstError = `Binance rate limit (HTTP ${response.status}); scan paused`;
        } else if (!response.ok) {
          markPriceError = `Mark-price snapshot returned HTTP ${response.status}`;
        } else {
          const payload = await response.json() as unknown;
          if (!Array.isArray(payload)) {
            markPriceError = 'Unexpected Binance mark-price snapshot format';
          } else {
            for (const item of payload as Array<Record<string, unknown>>) {
              const markPrice = Number(item.markPrice);
              const fundingRate = Number(item.lastFundingRate);
              if (typeof item.symbol === 'string' && Number.isFinite(markPrice) && markPrice > 0) {
                markPrices.set(item.symbol, markPrice);
                fundingRates.set(item.symbol, Number.isFinite(fundingRate) ? fundingRate : null);
              }
            }
            if (!markPrices.size) markPriceError = 'Binance mark-price snapshot contained no valid markets';
          }
        }
      } catch (error) {
        if (disposed || signal.aborted) return;
        markPriceError = error instanceof Error ? error.message : 'Binance mark-price snapshot failed';
      }

      if (rateLimited) {
        setFeed((current) => ({ ...current, phase: 'degraded', message: `${firstError}; retrying in 60s`, total: symbols.length }));
        schedule(60_000);
        return;
      }

      const batchSize = 12;
      for (let offset = 0; offset < symbols.length; offset += batchSize) {
        if (disposed || signal.aborted) return;
        const batch = symbols.slice(offset, offset + batchSize);
        const results = await Promise.all(batch.map(async (item): Promise<OpenInterestRequestResult> => {
          try {
            const response = await fetchOpenInterestSnapshot(`${rest}/${apiPrefix}/v1/openInterest?symbol=${encodeURIComponent(item.symbol)}`, signal);
            if (response.status === 418 || response.status === 429) return { item, ok: false, rateLimited: true, error: `HTTP ${response.status}` };
            if (!response.ok) return { item, ok: false, rateLimited: false, error: `HTTP ${response.status}` };
            const payload = await response.json() as Record<string, unknown>;
            const value = Number(payload.openInterest);
            if (payload.symbol !== item.symbol || !Number.isFinite(value) || value < 0) {
              return { item, ok: false, rateLimited: false, error: 'Invalid Binance open-interest response' };
            }
            return { item, ok: true, rateLimited: false, value };
          } catch (error) {
            if (signal.aborted) return { item, ok: false, rateLimited: false, error: 'Request cancelled' };
            return { item, ok: false, rateLimited: false, error: error instanceof Error ? error.message : 'Open-interest request failed' };
          }
        }));

        if (disposed || signal.aborted) return;
        if (results.some((result) => result.rateLimited)) {
          rateLimited = true;
          firstError = `Binance rate limit reached for ${results.find((result) => result.rateLimited)?.item.symbol ?? 'market'}; scan paused`;
        }

        const observedAt = Date.now();
        for (const result of results) {
          scanned += 1;
          if (!result.ok) {
            failed += 1;
            firstError ??= `${result.item.symbol}: ${result.error}`;
            continue;
          }

          succeeded += 1;
          const history = samplesRef.current.get(result.item.symbol) ?? [];
          history.push({ at: observedAt, value: result.value });
          while (history.length && observedAt - history[0].at > 20 * 60_000) history.shift();
          samplesRef.current.set(result.item.symbol, history);
          const baseline = [...history].reverse().find((sample) => sample.at <= observedAt - 4 * 60_000);
          const baselineIsRecent = baseline != null && observedAt - baseline.at <= 6 * 60_000 && baseline.value > 0;
          const change5m = baselineIsRecent && baseline ? ((result.value - baseline.value) / baseline.value) * 100 : null;
          const markPrice = markPrices.get(result.item.symbol);
          const openInterestValue = contractType === 'usdt-m'
            ? markPrice == null ? null : result.value * markPrice
            : result.item.contractSize == null ? null : result.value * result.item.contractSize;
          if (openInterestValue == null || !Number.isFinite(openInterestValue)) valueUnavailable += 1;
          updatedMarkets.set(result.item.symbol, {
            symbol: result.item.symbol,
            baseAsset: result.item.baseAsset,
            quoteAsset: result.item.quoteAsset,
            openInterest: result.value,
            openInterestValue: Number.isFinite(openInterestValue) ? openInterestValue : null,
            change5m: Number.isFinite(change5m) ? change5m : null,
            fundingRate: fundingRates.get(result.item.symbol) ?? null,
            updatedAt: observedAt,
          });
        }

        marketsRef.current = updatedMarkets;
        setMarkets([...updatedMarkets.values()]);
        setFeed((current) => ({ ...current, phase: 'scanning', message: `Scanning ${scanned}/${symbols.length} perpetual OI snapshots…`, scanned, total: symbols.length }));
        if (rateLimited) break;
        if (offset + batchSize < symbols.length) await new Promise((resolve) => window.setTimeout(resolve, 200));
      }

      if (disposed || signal.aborted) return;
      marketsRef.current = updatedMarkets;
      setMarkets([...updatedMarkets.values()]);

      if (rateLimited) {
        setFeed((current) => ({ ...current, phase: 'degraded', message: `${firstError}; ${succeeded}/${symbols.length} updated · retrying in 60s`, updatedAt: current.updatedAt, scanned, total: symbols.length }));
        schedule(60_000);
        return;
      }

      const updatedAt = Date.now();
      const conversionError = contractType === 'usdt-m' ? markPriceError : null;
      const phase: OpenInterestFeed['phase'] = failed || conversionError || valueUnavailable ? succeeded ? 'degraded' : 'error' : 'live';
      const message = failed
        ? `${succeeded}/${symbols.length} markets updated · ${firstError ?? `${failed} requests failed`}`
        : conversionError || valueUnavailable
          ? `OI updated; USD value missing for ${valueUnavailable} markets · ${conversionError ?? 'contract conversion unavailable'}`
          : `Live Binance OI · ${succeeded}/${symbols.length} markets`;
      setFeed({ phase, message, updatedAt, scanned, total: symbols.length });
      schedule(90_000);
    };

    setFeed((current) => ({ ...current, phase: 'scanning', message: `Starting scan for ${symbols.length} perpetual markets…`, scanned: 0, total: symbols.length }));
    void scan();
    return () => {
      disposed = true;
      if (retryTimer != null) window.clearTimeout(retryTimer);
      controller?.abort();
    };
  }, [contractType, symbols]);

  return { markets, feed };
}