import { useCallback, useEffect, useRef, useState } from "react";
import {
  BIAS_ENGINE_CONFIG,
} from "../../../api-server/src/services/bias/config";
import {
  createBiasState,
  evaluateBiasMarket,
  type BiasAnalysisCache,
} from "../../../api-server/src/services/bias/engine";
import {
  emptyCandleStore,
  mergeCandles,
} from "../../../api-server/src/services/bias/timeframes";
import type {
  BiasCandle,
  BiasCandleSource,
  BiasContractType,
  BiasFlowSnapshot,
  BiasRow,
  BiasTimeframe,
} from "../../../api-server/src/services/bias/types";
import { BINANCE_FUTURES_ENDPOINTS, type ContractType } from "./use-binance-market";

export const BIAS_TIMEFRAMES = [
  "1m",
  "3m",
  "5m",
  "15m",
  "1H",
  "4H",
  "1D",
  "1W",
  "1M",
] as const satisfies readonly BiasTimeframe[];

export type { BiasTimeframe, BiasRow };

const BINANCE_INTERVALS: Record<BiasTimeframe, string> = {
  "1m": "1m",
  "3m": "3m",
  "5m": "5m",
  "15m": "15m",
  "1H": "1h",
  "4H": "4h",
  "1D": "1d",
  "1W": "1w",
  "1M": "1M",
};
const HISTORY_LIMIT = 240;
const REFRESH_INTERVAL_MS = 15_000;

function finiteNumber(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseKline(value: unknown, now: number): BiasCandle | null {
  if (!Array.isArray(value) || value.length < 11) return null;
  const time = finiteNumber(value[0]);
  const open = finiteNumber(value[1]);
  const high = finiteNumber(value[2]);
  const low = finiteNumber(value[3]);
  const close = finiteNumber(value[4]);
  const volume = finiteNumber(value[5]);
  const closeTime = finiteNumber(value[6]);
  const buyVolume = finiteNumber(value[9]);
  if (
    time == null ||
    open == null ||
    high == null ||
    low == null ||
    close == null ||
    volume == null ||
    closeTime == null ||
    buyVolume == null
  ) {
    return null;
  }
  const sellVolume = Math.max(0, volume - buyVolume);
  return {
    time,
    closeTime,
    open,
    high,
    low,
    close,
    volume,
    delta: buyVolume - sellVolume,
    buyVolume,
    closed: closeTime < now,
  };
}

function emptyFlow(): BiasFlowSnapshot {
  return {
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
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function usePerpetualBias(
  symbol: string,
  contractType: ContractType,
) {
  const [rows, setRows] = useState<BiasRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshAction = useRef<() => void>(() => {});
  const refresh = useCallback(() => refreshAction.current(), []);

  useEffect(() => {
    const controller = new AbortController();
    const candles = emptyCandleStore();
    const states = createBiasState();
    const analysisCache: BiasAnalysisCache = new Map();
    const flow = emptyFlow();
    const lastCandleAt = Object.fromEntries(
      BIAS_TIMEFRAMES.map((timeframe) => [timeframe, null]),
    ) as Record<BiasTimeframe, number | null>;
    const candleSource = Object.fromEntries(
      BIAS_TIMEFRAMES.map((timeframe) => [timeframe, null]),
    ) as Record<BiasTimeframe, BiasCandleSource | null>;
    const prefix = contractType === "usdt-m" ? "fapi" : "dapi";
    const rest = BINANCE_FUTURES_ENDPOINTS[contractType].rest;
    let cancelled = false;
    let inFlight = false;
    let refreshTimer: number | undefined;

    setRows([]);
    setError(null);
    setIsRefreshing(false);

    const fetchJson = async (url: string): Promise<unknown> => {
      const response = await fetch(url, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    };

    const fetchCandles = async (
      timeframe: BiasTimeframe,
      limit: number,
    ): Promise<{ timeframe: BiasTimeframe; candles: BiasCandle[] }> => {
      const url = new URL(`${rest}/${prefix}/v1/klines`);
      url.searchParams.set("symbol", symbol);
      url.searchParams.set("interval", BINANCE_INTERVALS[timeframe]);
      url.searchParams.set("limit", String(limit));
      const payload = await fetchJson(url.toString());
      if (!Array.isArray(payload)) {
        throw new TypeError("Binance returned an invalid candle payload");
      }
      const now = Date.now();
      const parsed = payload
        .map((item) => parseKline(item, now))
        .filter((candle): candle is BiasCandle => candle != null);
      if (!parsed.length) {
        throw new Error("Binance returned no valid candles");
      }
      return { timeframe, candles: parsed };
    };

    const refreshData = async (initial: boolean) => {
      if (cancelled || inFlight) return;
      inFlight = true;
      setIsRefreshing(true);
      const failures: string[] = [];
      let updatedTimeframes = 0;
      const observedAt = Date.now();
      try {
        const candleResults = await Promise.allSettled(
          BIAS_TIMEFRAMES.map((timeframe) =>
            fetchCandles(timeframe, initial ? HISTORY_LIMIT : 2),
          ),
        );
        if (cancelled) return;
        candleResults.forEach((result, index) => {
          const timeframe = BIAS_TIMEFRAMES[index]!;
          if (result.status === "rejected") {
            failures.push(`${timeframe} candles: ${errorText(result.reason)}`);
            return;
          }
          candles[timeframe] = mergeCandles(
            candles[timeframe],
            result.value.candles,
          );
          lastCandleAt[timeframe] = observedAt;
          candleSource[timeframe] = "REST";
          updatedTimeframes += 1;
        });

        const [oiResult, fundingResult] = await Promise.allSettled([
          fetchJson(
            `${rest}/${prefix}/v1/openInterest?symbol=${encodeURIComponent(symbol)}`,
          ),
          fetchJson(
            `${rest}/${prefix}/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`,
          ),
        ]);
        if (cancelled) return;
        if (oiResult.status === "fulfilled") {
          const oiPayload = oiResult.value as { openInterest?: unknown };
          const openInterest = finiteNumber(oiPayload.openInterest);
          if (openInterest != null && openInterest > 0) {
            const previousAt = flow.openInterestObservedAt;
            const previousValue = flow.openInterest;
            const comparisonFresh =
              previousAt != null &&
              previousValue != null &&
              observedAt - previousAt <=
                BIAS_ENGINE_CONFIG.openInterestMaxComparisonWindowMs;
            flow.openInterest = openInterest;
            flow.openInterestChangePct = comparisonFresh
              ? ((openInterest - previousValue) / previousValue) * 100
              : null;
            flow.openInterestPreviousObservedAt = comparisonFresh
              ? previousAt
              : null;
            flow.openInterestObservedAt = observedAt;
          } else {
            failures.push("Open interest: Binance returned an invalid value");
          }
        } else {
          failures.push(`Open interest: ${errorText(oiResult.reason)}`);
        }

        if (fundingResult.status === "fulfilled") {
          const fundingPayload = fundingResult.value as {
            lastFundingRate?: unknown;
          };
          const fundingRate = finiteNumber(fundingPayload.lastFundingRate);
          if (fundingRate != null) {
            flow.fundingRate = fundingRate;
            flow.fundingObservedAt = observedAt;
          } else {
            failures.push("Funding rate: Binance returned an invalid value");
          }
        } else {
          failures.push(`Funding rate: ${errorText(fundingResult.reason)}`);
        }

        const feed = {
          connected: updatedTimeframes > 0,
          lastMessageAt: updatedTimeframes > 0 ? observedAt : null,
          lastCandleAt,
          candleSource,
        };
        const market = { symbol, contractType: contractType as BiasContractType, candles, flow, feed };
        const evaluations = evaluateBiasMarket(
          market,
          states,
          observedAt,
          BIAS_ENGINE_CONFIG,
          analysisCache,
        );
        setRows(evaluations.map((evaluation) => evaluation.row));
        setError(
          failures.length
            ? `Partial Binance data: ${failures.join("; ")}`
            : null,
        );
      } catch (reason) {
        if (!cancelled) {
          console.error("Failed to refresh selected-symbol bias data", reason);
          setError(`Unable to refresh bias data: ${errorText(reason)}`);
        }
      } finally {
        inFlight = false;
        if (!cancelled) setIsRefreshing(false);
      }
    };

    refreshAction.current = () => {
      void refreshData(false);
    };
    void refreshData(true);
    refreshTimer = window.setInterval(
      () => void refreshData(false),
      REFRESH_INTERVAL_MS,
    );

    return () => {
      cancelled = true;
      controller.abort();
      if (refreshTimer != null) window.clearInterval(refreshTimer);
      refreshAction.current = () => {};
    };
  }, [contractType, symbol]);

  return { rows, refresh, isRefreshing, error };
}
