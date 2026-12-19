import { useEffect, useMemo, useState } from "react";
import type { ContractType } from "@/hooks/use-binance-market";
import { isPoiTimeframe } from "@/lib/poiLimitEngine";
import type {
  PoiDepthSnapshotState,
  PoiLimitLevel,
  PoiLevelSide,
} from "@/types/poiLimitAlerts";

const EMPTY_LEVELS: readonly PoiLimitLevel[] = [];
const REFRESH_INTERVAL_MS = 10_000;
const REQUEST_TIMEOUT_MS = 8_000;
const DEPTH_LIMIT = 1_000;

interface SnapshotResponse {
  bids?: unknown;
  asks?: unknown;
}

function parseDepthSide(
  input: unknown,
  side: PoiLevelSide,
  symbol: string,
  timeframe: PoiDepthSnapshotState["levels"][number]["timeframe"],
  contractType: ContractType,
  contractSize: number | null,
): PoiLimitLevel[] {
  if (!Array.isArray(input)) {
    throw new Error(`Binance depth snapshot is missing ${side} levels`);
  }

  return input.flatMap((row: unknown): PoiLimitLevel[] => {
    if (!Array.isArray(row) || row.length < 2) return [];
    const values = row as unknown[];
    const price = Number(values[0]);
    const quantity = Number(values[1]);
    const sizeUsd =
      contractType === "usdt-m"
        ? price * quantity
        : (contractSize ?? 0) * quantity;
    if (
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(sizeUsd) ||
      sizeUsd <= 0
    ) {
      return [];
    }

    return [
      {
        id: `${symbol}:${side}:${price}`,
        side,
        price,
        sizeUsd,
        timeframe,
        source: "cached",
      },
    ];
  });
}

function mergeSnapshotWithLiveLevels(
  snapshotLevels: readonly PoiLimitLevel[],
  liveLevels: readonly PoiLimitLevel[],
): PoiLimitLevel[] {
  const liveBids = liveLevels.filter((level) => level.side === "buy");
  const liveAsks = liveLevels.filter((level) => level.side === "sell");
  const lowestLiveBid =
    liveBids.length > 0
      ? Math.min(...liveBids.map((level) => level.price))
      : Number.POSITIVE_INFINITY;
  const highestLiveAsk =
    liveAsks.length > 0
      ? Math.max(...liveAsks.map((level) => level.price))
      : 0;
  const deepSnapshotLevels = snapshotLevels.filter((level) =>
    level.side === "buy"
      ? level.price < lowestLiveBid
      : level.price > highestLiveAsk,
  );
  return [...liveLevels, ...deepSnapshotLevels];
}

export function usePoiLimitDepthSnapshot({
  symbol,
  contractType,
  contractSize,
  timeframe,
  liveLevels,
  enabled,
}: {
  symbol: string;
  contractType: ContractType;
  contractSize: number | null;
  timeframe: string;
  liveLevels?: readonly PoiLimitLevel[];
  enabled: boolean;
}): PoiDepthSnapshotState {
  const [snapshot, setSnapshot] = useState<{
    symbol: string;
    contractType: ContractType;
    levels: PoiLimitLevel[];
    status: PoiDepthSnapshotState["status"];
    error: string | null;
    updatedAt: number | null;
  }>({
    symbol: "",
    contractType,
    levels: [],
    status: "disabled",
    error: null,
    updatedAt: null,
  });
  const activeTimeframe = isPoiTimeframe(timeframe) ? timeframe : null;
  const activeSymbol = symbol.trim();
  const contractSizeReady =
    contractType === "usdt-m" ||
    (contractSize != null && Number.isFinite(contractSize) && contractSize > 0);

  useEffect(() => {
    if (!enabled || !activeSymbol || !activeTimeframe) {
      setSnapshot({
        symbol: activeSymbol,
        contractType,
        levels: [],
        status: "disabled",
        error: null,
        updatedAt: null,
      });
      return;
    }
    if (!contractSizeReady) {
      setSnapshot({
        symbol: activeSymbol,
        contractType,
        levels: [],
        status: "loading",
        error: null,
        updatedAt: null,
      });
      return;
    }

    let disposed = false;
    let timer: number | undefined;
    let requestTimeout: number | undefined;
    let controller: AbortController | null = null;
    setSnapshot((current) =>
      current.symbol === activeSymbol &&
      current.contractType === contractType &&
      current.levels.length > 0
        ? { ...current, status: "live", error: null }
        : {
            symbol: activeSymbol,
            contractType,
            levels: [],
            status: "loading",
            error: null,
            updatedAt: null,
          },
    );

    const loadSnapshot = async () => {
      const requestController = new AbortController();
      let timedOut = false;
      controller = requestController;
      requestTimeout = window.setTimeout(() => {
        timedOut = true;
        requestController.abort();
      }, REQUEST_TIMEOUT_MS);
      try {
        const api =
          contractType === "usdt-m"
            ? "https://fapi.binance.com/fapi/v1/depth"
            : "https://dapi.binance.com/dapi/v1/depth";
        const response = await fetch(
          `${api}?symbol=${encodeURIComponent(activeSymbol)}&limit=${DEPTH_LIMIT}`,
          { cache: "no-store", signal: requestController.signal },
        );
        if (!response.ok) {
          throw new Error(
            `Binance depth snapshot failed (${response.status} ${response.statusText})`,
          );
        }

        const rawPayload: unknown = await response.json();
        if (typeof rawPayload !== "object" || rawPayload === null) {
          throw new Error("Binance returned an invalid depth snapshot");
        }
        const payload = rawPayload as SnapshotResponse;
        const bids = parseDepthSide(
          payload.bids,
          "buy",
          activeSymbol,
          activeTimeframe,
          contractType,
          contractSize,
        );
        const asks = parseDepthSide(
          payload.asks,
          "sell",
          activeSymbol,
          activeTimeframe,
          contractType,
          contractSize,
        );
        if (!bids.length || !asks.length) {
          throw new Error(
            "Binance depth snapshot contained no usable levels for both sides",
          );
        }
        if (disposed) return;
        setSnapshot({
          symbol: activeSymbol,
          contractType,
          levels: [...bids, ...asks],
          status: "live",
          error: null,
          updatedAt: Date.now(),
        });
      } catch (error) {
        if (
          disposed ||
          (!timedOut && error instanceof Error && error.name === "AbortError")
        ) {
          return;
        }
        const message =
          timedOut
            ? "Binance depth snapshot timed out"
            : error instanceof Error
              ? error.message
              : "Unknown depth snapshot error";
        setSnapshot((current) => {
          if (
            current.symbol !== activeSymbol ||
            current.contractType !== contractType
          ) {
            return current;
          }
          return {
            ...current,
            status: current.levels.length ? "stale" : "unavailable",
            error: message,
          };
        });
      } finally {
        if (requestTimeout != null) window.clearTimeout(requestTimeout);
        requestTimeout = undefined;
        controller = null;
        if (!disposed) {
          timer = window.setTimeout(
            () => void loadSnapshot(),
            REFRESH_INTERVAL_MS,
          );
        }
      }
    };

    void loadSnapshot();
    return () => {
      disposed = true;
      if (timer != null) window.clearTimeout(timer);
      if (requestTimeout != null) window.clearTimeout(requestTimeout);
      controller?.abort();
    };
  }, [
    activeSymbol,
    activeTimeframe,
    contractSize,
    contractSizeReady,
    contractType,
    enabled,
  ]);

  return useMemo(() => {
    const isCurrentSnapshot =
      snapshot.symbol === activeSymbol &&
      snapshot.contractType === contractType;
    const currentLevels =
      isCurrentSnapshot && snapshot.levels.length
        ? snapshot.levels
        : EMPTY_LEVELS;
    const status = !enabled || !activeTimeframe
      ? "disabled"
      : !contractSizeReady
        ? "loading"
      : isCurrentSnapshot
        ? snapshot.status
        : "loading";
    return {
      levels: mergeSnapshotWithLiveLevels(
        currentLevels,
        liveLevels ?? EMPTY_LEVELS,
      ),
      status,
      error: isCurrentSnapshot ? snapshot.error : null,
      updatedAt: isCurrentSnapshot ? snapshot.updatedAt : null,
    };
  }, [
    activeSymbol,
    activeTimeframe,
    contractSizeReady,
    contractType,
    enabled,
    liveLevels,
    snapshot,
  ]);
}
