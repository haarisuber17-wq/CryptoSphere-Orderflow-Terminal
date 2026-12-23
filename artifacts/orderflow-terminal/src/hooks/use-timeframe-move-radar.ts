import { useEffect, useMemo, useRef, useState } from 'react';
import type { ContractType, OpenInterestMarket, SymbolInfo } from '@/hooks/use-binance-market';

export const radarTimeframes = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1D', '3D', '1W', '1M'] as const;
export type RadarTimeframe = typeof radarTimeframes[number];
export type MoveRadarPhase = 'WARMING' | 'QUIET' | 'SETUP' | 'BUILDING' | 'EXPANSION';
export type MoveRadarDirection = 'UP' | 'DOWN' | 'MIXED';
export type MoveRadarMarket = {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  lastPrice: number;
  quoteVolume: number;
  change24h: number;
  score: number;
  phase: MoveRadarPhase;
  direction: MoveRadarDirection;
  move: number | null;
  rangeCompression: number | null;
  volumeBurst: number | null;
  takerImbalance: number | null;
  oiChange5m: number | null;
  fundingRate: number | null;
  updatedAt: number | null;
  historyBars: number;
};
type RadarCandle = { time: number; high: number; low: number; close: number; quoteVolume: number; takerBuyQuote: number };
type TickerSample = { price: number; quoteVolume: number; change24h: number; at: number };
type RadarState = { phase: 'connecting' | 'live' | 'disconnected' | 'error'; message: string; updatedAt: number | null };
type HistoryState = { phase: 'loading' | 'live' | 'degraded' | 'error'; message: string; loaded: number; total: number; updatedAt: number | null };
type TickerMessage = { s?: unknown; symbol?: unknown; c?: unknown; q?: unknown; P?: unknown; lastPrice?: unknown; quoteVolume?: unknown; priceChangePercent?: unknown };

const WS_ENDPOINTS: Record<ContractType, string> = {
  'usdt-m': 'wss://fstream.binance.com/ws/!ticker@arr',
  'coin-m': 'wss://dstream.binance.com/ws/!ticker@arr',
};
const HISTORY_LIMIT = 40;
const HISTORY_REFRESH_MS = 120_000;
const REQUEST_GAP_MS = 250;
const WORKER_COUNT = 5;

function finite(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function endpoint(contractType: ContractType) {
  return contractType === 'usdt-m'
    ? 'https://fapi.binance.com/fapi/v1/klines'
    : 'https://dapi.binance.com/dapi/v1/klines';
}

function toKlineInterval(timeframe: RadarTimeframe) {
  return timeframe === '1D' ? '1d' : timeframe === '3D' ? '3d' : timeframe === '1W' ? '1w' : timeframe;
}

function parseKlines(payload: unknown): RadarCandle[] {
  if (!Array.isArray(payload)) return [];
  return payload.flatMap((row): RadarCandle[] => {
    if (!Array.isArray(row) || row.length < 11) return [];
    const time = finite(row[0]);
    const high = finite(row[2]);
    const low = finite(row[3]);
    const close = finite(row[4]);
    const quoteVolume = finite(row[7]);
    const takerBuyQuote = finite(row[10]);
    if (time == null || high == null || low == null || close == null || quoteVolume == null || takerBuyQuote == null || high < low || close <= 0 || quoteVolume < 0 || takerBuyQuote < 0) return [];
    return [{ time, high, low, close, quoteVolume, takerBuyQuote: Math.min(takerBuyQuote, quoteVolume) }];
  });
}

function calculateMarket(
  info: SymbolInfo,
  candles: RadarCandle[],
  ticker: TickerSample | undefined,
  oi: OpenInterestMarket | undefined,
): MoveRadarMarket {
  const last = candles[candles.length - 1];
  const close = ticker?.price ?? last?.close ?? info.lastPrice;
  const base = {
    ...info,
    lastPrice: close,
    quoteVolume: ticker?.quoteVolume ?? info.volume,
    change24h: ticker?.change24h ?? info.change,
    score: 0,
    phase: 'WARMING' as MoveRadarPhase,
    direction: 'MIXED' as MoveRadarDirection,
    move: null,
    rangeCompression: null,
    volumeBurst: null,
    takerImbalance: null,
    oiChange5m: oi?.change5m ?? null,
    fundingRate: oi?.fundingRate ?? null,
    updatedAt: ticker?.at ?? null,
    historyBars: candles.length,
  };
  if (candles.length < 23 || !last) return base;

  const recent = candles.slice(-3);
  const baseline = candles.slice(-23, -3);
  const baselineRanges = baseline.map((candle) => ((candle.high - candle.low) / candle.close) * 100).filter((value) => Number.isFinite(value) && value > 0);
  const recentRanges = recent.map((candle) => ((candle.high - candle.low) / candle.close) * 100).filter((value) => Number.isFinite(value) && value > 0);
  const baselineRange = median(baselineRanges);
  const recentRange = recentRanges.length ? recentRanges.reduce((sum, value) => sum + value, 0) / recentRanges.length : null;
  const rangeCompression = recentRange != null && baselineRange > 0 ? recentRange / baselineRange : null;
  const baselineVolumes = baseline.map((candle) => candle.quoteVolume).filter((value) => value > 0);
  const volumeBaseline = median(baselineVolumes);
  const recentVolume = recent.reduce((sum, candle) => sum + candle.quoteVolume, 0) / recent.length;
  const volumeBurst = volumeBaseline > 0 ? recentVolume / volumeBaseline : null;
  const totalQuote = recent.reduce((sum, candle) => sum + candle.quoteVolume, 0);
  const buyQuote = recent.reduce((sum, candle) => sum + candle.takerBuyQuote, 0);
  const takerImbalance = totalQuote > 0 ? (2 * buyQuote - totalQuote) / totalQuote : null;
  const compareClose = candles[candles.length - 4]?.close;
  const move = compareClose && compareClose > 0 ? ((close - compareClose) / compareClose) * 100 : null;
  const prior = candles.slice(-23, -3);
  const priorHigh = Math.max(...prior.map((candle) => candle.high));
  const priorLow = Math.min(...prior.map((candle) => candle.low));
  const priorRange = priorHigh - priorLow;
  const breakoutUp = close > priorHigh;
  const breakoutDown = close < priorLow;
  const nearHigh = priorRange > 0 && priorHigh - close <= priorRange * 0.12;
  const nearLow = priorRange > 0 && close - priorLow <= priorRange * 0.12;

  let score = 0;
  if (rangeCompression != null) score += rangeCompression <= 0.6 ? 18 : rangeCompression <= 0.8 ? 12 : rangeCompression <= 1 ? 6 : 0;
  if (volumeBurst != null) score += volumeBurst >= 3 ? 20 : volumeBurst >= 2 ? 16 : volumeBurst >= 1.5 ? 12 : volumeBurst >= 1.2 ? 6 : 0;

  let directionPoints = 0;
  if (takerImbalance != null && Math.abs(takerImbalance) >= 0.08) {
    directionPoints += Math.sign(takerImbalance) * (Math.abs(takerImbalance) >= 0.25 ? 20 : 12);
    score += Math.abs(takerImbalance) >= 0.25 ? 20 : 12;
  }
  if (move != null && Math.abs(move) >= Math.max(0.03, (baselineRange || 0) * 0.5)) {
    directionPoints += Math.sign(move) * 14;
    score += 14;
  }
  if (breakoutUp || breakoutDown) {
    directionPoints += breakoutUp ? 16 : -16;
    score += 16;
  } else if (nearHigh || nearLow) {
    directionPoints += nearHigh ? 7 : -7;
    score += 8;
  }
  const oiChange5m = oi?.change5m ?? null;
  if (oiChange5m != null && oiChange5m >= 0.2 && directionPoints !== 0) score += 10;
  if (oiChange5m != null && oiChange5m <= -0.2) score = Math.max(0, score - 5);

  const direction: MoveRadarDirection = directionPoints >= 8 ? 'UP' : directionPoints <= -8 ? 'DOWN' : 'MIXED';
  const crowdedFunding = oi?.fundingRate != null &&
    ((direction === 'UP' && oi.fundingRate >= 0.0005) || (direction === 'DOWN' && oi.fundingRate <= -0.0005));
  if (crowdedFunding) score = Math.max(0, score - 5);
  score = Math.min(100, Math.round(score));

  const expansion = (breakoutUp || breakoutDown) && (volumeBurst ?? 0) >= 1.5;
  const phase: MoveRadarPhase = expansion ? 'EXPANSION' : score >= 60 ? 'BUILDING' : score >= 35 ? 'SETUP' : 'QUIET';
  return { ...base, score, phase, direction, move, rangeCompression, volumeBurst, takerImbalance };
}

export function useTimeframeMoveRadar(
  symbols: SymbolInfo[],
  contractType: ContractType,
  openInterestMarkets: OpenInterestMarket[],
) {
  const [timeframe, setTimeframe] = useState<RadarTimeframe>('5m');
  const candlesRef = useRef(new Map<string, RadarCandle[]>());
  const tickerRef = useRef(new Map<string, TickerSample>());
  const [refresh, setRefresh] = useState(0);
  const [radarState, setRadarState] = useState<RadarState>({ phase: 'connecting', message: 'Connecting to Binance all-market ticker…', updatedAt: null });
  const [historyState, setHistoryState] = useState<HistoryState>({ phase: 'loading', message: 'Waiting for perpetual markets…', loaded: 0, total: 0, updatedAt: null });

  useEffect(() => {
    const allowed = new Set(symbols.map((item) => item.symbol));
    for (const symbol of candlesRef.current.keys()) if (!allowed.has(symbol)) candlesRef.current.delete(symbol);
    for (const symbol of tickerRef.current.keys()) if (!allowed.has(symbol)) tickerRef.current.delete(symbol);

    let disposed = false;
    let socket: WebSocket | null = null;
    let retryTimer: number | undefined;
    let refreshTimer: number | undefined;
    let snapshotTimer: number | undefined;
    let retryDelay = 1_000;
    const ingest = (payload: TickerMessage[], receivedAt: number) => {
      let accepted = false;
      for (const item of payload) {
        const symbol = String(item.s ?? item.symbol ?? '');
        const price = finite(item.c ?? item.lastPrice);
        const quoteVolume = finite(item.q ?? item.quoteVolume);
        const change24h = finite(item.P ?? item.priceChangePercent);
        if (!allowed.has(symbol) || price == null || price <= 0 || quoteVolume == null || quoteVolume < 0) continue;
        const previous = tickerRef.current.get(symbol);
        if (previous && receivedAt - previous.at < 900) continue;
        tickerRef.current.set(symbol, { price, quoteVolume, change24h: change24h ?? 0, at: receivedAt });
        accepted = true;
      }
      if (accepted) setRefresh((value) => value + 1);
      return accepted;
    };
    const loadSnapshot = async () => {
      const base = contractType === 'usdt-m' ? 'https://fapi.binance.com/fapi/v1/ticker/24hr' : 'https://dapi.binance.com/dapi/v1/ticker/24hr';
      try {
        const response = await fetch(base, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Binance ticker snapshot returned HTTP ${response.status}`);
        const payload: unknown = await response.json();
        if (!Array.isArray(payload)) throw new Error('Unexpected Binance ticker snapshot format');
        const receivedAt = Date.now();
        const accepted = ingest(payload as TickerMessage[], receivedAt);
        if (accepted) setRadarState({ phase: 'live', message: 'Live Binance all-market ticker', updatedAt: receivedAt });
      } catch (error) {
        if (disposed) return;
        const message = error instanceof Error ? error.message : 'Binance ticker snapshot failed';
        setRadarState((current) => current.updatedAt != null && Date.now() - current.updatedAt < 15_000
          ? current
          : { phase: 'error', message, updatedAt: current.updatedAt });
      }
    };
    const connect = () => {
      if (disposed) return;
      try {
        socket = new WebSocket(WS_ENDPOINTS[contractType]);
      } catch (error) {
        setRadarState({ phase: 'error', message: error instanceof Error ? error.message : 'Unable to open Binance ticker stream', updatedAt: null });
        retryTimer = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
        return;
      }
      socket.onopen = () => {
        retryDelay = 1_000;
        setRadarState({ phase: 'live', message: 'Live all-market WebSocket ticker', updatedAt: Date.now() });
      };
      socket.onmessage = (event) => {
        let payload: unknown;
        try {
          payload = JSON.parse(String(event.data));
        } catch {
          setRadarState({ phase: 'error', message: 'Invalid Binance all-market ticker message', updatedAt: Date.now() });
          return;
        }
        if (!Array.isArray(payload)) {
          setRadarState({ phase: 'error', message: 'Unexpected Binance all-market ticker format', updatedAt: Date.now() });
          return;
        }
        const receivedAt = Date.now();
        if (ingest(payload as TickerMessage[], receivedAt)) {
          setRadarState({ phase: 'live', message: 'Live all-market WebSocket ticker', updatedAt: receivedAt });
        }
      };
      socket.onerror = () => setRadarState((current) => ({ ...current, phase: 'error', message: 'Binance ticker stream error' }));
      socket.onclose = () => {
        if (disposed) return;
        setRadarState((current) => current.phase === 'error'
          ? current
          : { ...current, phase: 'disconnected', message: 'Ticker disconnected; reconnecting…' });
        retryTimer = window.setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      };
    };
    connect();
    void loadSnapshot();
    snapshotTimer = window.setInterval(() => void loadSnapshot(), 15_000);
    refreshTimer = window.setInterval(() => setRefresh((value) => value + 1), 2_000);
    return () => {
      disposed = true;
      if (retryTimer != null) window.clearTimeout(retryTimer);
      if (refreshTimer != null) window.clearInterval(refreshTimer);
      if (snapshotTimer != null) window.clearInterval(snapshotTimer);
      socket?.close();
    };
  }, [contractType, symbols]);

  useEffect(() => {
    if (!symbols.length) {
      setHistoryState({ phase: 'loading', message: 'Waiting for Binance perpetual markets…', loaded: 0, total: 0, updatedAt: null });
      return;
    }

    let disposed = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    candlesRef.current.clear();
    setRefresh((value) => value + 1);
    const loadCandles = async () => {
      controller = new AbortController();
      const signal = controller.signal;
      const queue = [...symbols];
      let cursor = 0;
      let loaded = 0;
      let failed = 0;
      let rateLimited = false;
      const interval = encodeURIComponent(toKlineInterval(timeframe));
      setHistoryState({ phase: 'loading', message: `Loading ${timeframe} candles for ${symbols.length} markets…`, loaded: 0, total: symbols.length, updatedAt: null });

      const worker = async () => {
        while (!disposed && !signal.aborted) {
          const item = queue[cursor++];
          if (!item) return;
          try {
            const response = await fetch(`${endpoint(contractType)}?symbol=${encodeURIComponent(item.symbol)}&interval=${interval}&limit=${HISTORY_LIMIT}`, { signal, cache: 'no-store' });
            if (response.status === 418 || response.status === 429) {
              rateLimited = true;
              controller?.abort();
              return;
            }
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const parsed = parseKlines(await response.json());
            if (parsed.length < 23) throw new Error(`Only ${parsed.length} valid candles received`);
            candlesRef.current.set(item.symbol, parsed);
            loaded += 1;
          } catch (error) {
            if (signal.aborted || disposed) return;
            failed += 1;
          }
          if ((loaded + failed) % 10 === 0 || loaded + failed === symbols.length) {
            setHistoryState((current) => ({ ...current, loaded: loaded + failed, total: symbols.length }));
            setRefresh((value) => value + 1);
          }
          await new Promise((resolve) => window.setTimeout(resolve, REQUEST_GAP_MS));
        }
      };

      await Promise.all(Array.from({ length: Math.min(WORKER_COUNT, symbols.length) }, () => worker()));
      if (disposed) return;
      if (rateLimited) {
        setHistoryState({ phase: 'error', message: 'Binance rate limit reached; candle scan stopped. Wait before retrying.', loaded, total: symbols.length, updatedAt: null });
        return;
      }
      const updatedAt = Date.now();
      const phase = failed === 0 ? 'live' : loaded > 0 ? 'degraded' : 'error';
      const message = failed === 0
        ? `${timeframe} candle scan complete · ${loaded}/${symbols.length} markets`
        : `${timeframe} candles loaded for ${loaded}/${symbols.length}; ${failed} markets unavailable`;
      setHistoryState({ phase, message, loaded, total: symbols.length, updatedAt });
      timer = window.setTimeout(() => void loadCandles(), HISTORY_REFRESH_MS);
    };

    void loadCandles();
    return () => {
      disposed = true;
      if (timer != null) window.clearTimeout(timer);
      controller?.abort();
    };
  }, [contractType, symbols, timeframe]);

  const oiBySymbol = useMemo(() => new Map(openInterestMarkets.map((market) => [market.symbol, market])), [openInterestMarkets]);
  const markets = useMemo(() => {
    const now = Date.now();
    return symbols.map((item) => {
      const oi = oiBySymbol.get(item.symbol);
      const freshOi = oi && now - oi.updatedAt <= 180_000 ? oi : undefined;
      const ticker = tickerRef.current.get(item.symbol);
      const freshTicker = ticker && now - ticker.at <= 30_000 ? ticker : undefined;
      return calculateMarket(item, candlesRef.current.get(item.symbol) ?? [], freshTicker, freshOi);
    });
  }, [oiBySymbol, refresh, symbols, timeframe]);

  return { markets, radarState, historyState, timeframe, setTimeframe };
}
