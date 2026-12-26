import { useEffect, useMemo, useRef, useState } from "react";
import {
  BINANCE_FUTURES_ENDPOINTS,
  type ContractType,
} from "@/hooks/use-binance-market";

export type TimedValue = { time: number; value: number };

export type OrderflowTelemetry = {
  openInterestHistory: TimedValue[];
  fundingHistory: TimedValue[];
  openInterest: number | null;
  oiDeltaPct: number | null;
  oiSlopePerMinute: number | null;
  oiZScore: number | null;
  fundingRate: number | null;
  fundingMean: number | null;
  fundingExtreme: boolean;
  crowdingBias: "LONGS CROWDED" | "SHORTS CROWDED" | "NEUTRAL";
  updatedAt: number | null;
  error: string | null;
};

const EMPTY_TELEMETRY: OrderflowTelemetry = {
  openInterestHistory: [],
  fundingHistory: [],
  openInterest: null,
  oiDeltaPct: null,
  oiSlopePerMinute: null,
  oiZScore: null,
  fundingRate: null,
  fundingMean: null,
  fundingExtreme: false,
  crowdingBias: "NEUTRAL",
  updatedAt: null,
  error: null,
};
const POLL_INTERVAL_MS = 15_000;
const MAX_OI_POINTS = 240;
const MAX_FUNDING_POINTS = 120;
const FUNDING_EXTREME_FLOOR = 0.0005;

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) {
    throw new Error(`Binance request failed (${response.status}): ${url}`);
  }
  return (await response.json()) as T;
}

function appendPoint(points: TimedValue[], point: TimedValue, limit: number) {
  const byTime = new Map(points.map((entry) => [entry.time, entry]));
  byTime.set(point.time, point);
  return [...byTime.values()]
    .sort((a, b) => a.time - b.time)
    .slice(-limit);
}

function average(values: number[]) {
  return values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;
}

function calculateOiStats(points: TimedValue[]) {
  const latest = points[points.length - 1];
  if (!latest) return { deltaPct: null, slopePerMinute: null, zScore: null };
  const fiveMinutesAgo = latest.time - 5 * 60_000;
  const baseline =
    [...points].reverse().find((point) => point.time <= fiveMinutesAgo) ??
    points.find((point) => point.time < latest.time);
  const elapsedMinutes = baseline
    ? (latest.time - baseline.time) / 60_000
    : 0;
  const deltaPct =
    baseline && baseline.value > 0 && elapsedMinutes >= 1
      ? ((latest.value - baseline.value) / baseline.value) * 100
      : null;
  const slopePerMinute =
    baseline && elapsedMinutes >= 1
      ? (latest.value - baseline.value) / elapsedMinutes
      : null;
  const prior = points.slice(-31, -1).map((point) => point.value);
  const mean = average(prior);
  const variance =
    mean == null || !prior.length
      ? null
      : prior.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
        prior.length;
  const standardDeviation =
    variance != null ? Math.sqrt(variance) : null;
  const zScore =
    mean != null &&
    standardDeviation != null &&
    standardDeviation > 0 &&
    prior.length >= 5
      ? (latest.value - mean) / standardDeviation
      : null;
  return { deltaPct, slopePerMinute, zScore };
}

export function useOrderflowTelemetry(
  symbol: string,
  contractType: ContractType,
  paused: boolean,
): OrderflowTelemetry {
  const [raw, setRaw] = useState(EMPTY_TELEMETRY);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const { rest } = BINANCE_FUTURES_ENDPOINTS[contractType];
    const prefix = contractType === "usdt-m" ? "fapi" : "dapi";
    const encodedSymbol = encodeURIComponent(symbol);
    setRaw(EMPTY_TELEMETRY);

    const loadHistory = async () => {
      const [oiResult, fundingResult] = await Promise.allSettled([
        getJson<Array<{ sumOpenInterest?: unknown; timestamp?: unknown }>>(
          `${rest}/futures/data/openInterestHist?symbol=${encodedSymbol}&period=5m&limit=30`,
          controller.signal,
        ),
        getJson<Array<{ fundingRate?: unknown; fundingTime?: unknown }>>(
          `${rest}/${prefix}/v1/fundingRate?symbol=${encodedSymbol}&limit=30`,
          controller.signal,
        ),
      ]);
      if (cancelled) return;
      setRaw((current) => {
        const openInterestHistory =
          oiResult.status === "fulfilled"
            ? oiResult.value
                .map((item) => ({
                  time: Number(item.timestamp),
                  value: Number(item.sumOpenInterest),
                }))
                .filter(
                  (item) =>
                    Number.isFinite(item.time) &&
                    Number.isFinite(item.value) &&
                    item.value > 0,
                )
                .slice(-MAX_OI_POINTS)
            : current.openInterestHistory;
        const fundingHistory =
          fundingResult.status === "fulfilled"
            ? fundingResult.value
                .map((item) => ({
                  time: Number(item.fundingTime),
                  value: Number(item.fundingRate),
                }))
                .filter(
                  (item) =>
                    Number.isFinite(item.time) && Number.isFinite(item.value),
                )
                .slice(-MAX_FUNDING_POINTS)
            : current.fundingHistory;
        const failures = [
          oiResult.status === "rejected" ? "OI history unavailable" : null,
          fundingResult.status === "rejected"
            ? "Funding history unavailable"
            : null,
        ].filter(Boolean);
        return {
          ...current,
          openInterestHistory,
          fundingHistory,
          error: failures.length ? failures.join("; ") : current.error,
        };
      });
    };

    const loadLatest = async () => {
      const [oiResult, premiumResult] = await Promise.allSettled([
        getJson<{ openInterest?: unknown }>(
          `${rest}/${prefix}/v1/openInterest?symbol=${encodedSymbol}`,
          controller.signal,
        ),
        getJson<{
          lastFundingRate?: unknown;
          markPrice?: unknown;
          nextFundingTime?: unknown;
        }>(
          `${rest}/${prefix}/v1/premiumIndex?symbol=${encodedSymbol}`,
          controller.signal,
        ),
      ]);
      if (cancelled) return;
      const updatedAt = Date.now();
      setRaw((current) => {
        const oiValue =
          oiResult.status === "fulfilled"
            ? Number(oiResult.value.openInterest)
            : null;
        const oiValid = oiValue != null && Number.isFinite(oiValue) && oiValue > 0;
        const openInterestHistory = oiValid
          ? appendPoint(
              current.openInterestHistory,
              { time: updatedAt, value: oiValue },
              MAX_OI_POINTS,
            )
          : current.openInterestHistory;
        const fundingValue =
          premiumResult.status === "fulfilled"
            ? Number(premiumResult.value.lastFundingRate)
            : null;
        const fundingValid =
          fundingValue != null && Number.isFinite(fundingValue);
        const lastFundingPoint =
          current.fundingHistory[current.fundingHistory.length - 1];
        const fundingHistory =
          fundingValid &&
          (lastFundingPoint == null || lastFundingPoint.value !== fundingValue)
            ? appendPoint(
                current.fundingHistory,
                { time: updatedAt, value: fundingValue },
                MAX_FUNDING_POINTS,
              )
            : current.fundingHistory;
        const latestFunding = fundingHistory[fundingHistory.length - 1]?.value ?? null;
        const fundingMean = average(
          fundingHistory.slice(-30).map((point) => point.value),
        );
        const fundingExtreme =
          latestFunding != null &&
          Math.abs(latestFunding) >= FUNDING_EXTREME_FLOOR;
        const stats = calculateOiStats(openInterestHistory);
        const failures = [
          oiResult.status === "rejected" ? "Current OI request failed" : null,
          premiumResult.status === "rejected"
            ? "Current funding request failed"
            : null,
        ].filter(Boolean);
        const priorError =
          current.error?.split("; ").filter((message) =>
            message.includes("history unavailable"),
          ) ?? [];
        return {
          ...current,
          openInterestHistory,
          fundingHistory,
          openInterest: oiValid
            ? oiValue
            : (current.openInterest ?? null),
          oiDeltaPct: stats.deltaPct,
          oiSlopePerMinute: stats.slopePerMinute,
          oiZScore: stats.zScore,
          fundingRate: latestFunding,
          fundingMean,
          fundingExtreme,
          crowdingBias:
            latestFunding == null || !fundingExtreme
              ? "NEUTRAL"
              : latestFunding > 0
                ? "LONGS CROWDED"
                : "SHORTS CROWDED",
          updatedAt,
          error: [...priorError, ...failures].join("; ") || null,
        };
      });
    };

    void loadHistory();
    void loadLatest();
    const timer = window.setInterval(() => {
      if (!pausedRef.current) void loadLatest();
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [contractType, symbol]);

  const stats = useMemo(
    () => calculateOiStats(raw.openInterestHistory),
    [raw.openInterestHistory],
  );
  return useMemo(
    () => ({
      ...raw,
      oiDeltaPct: stats.deltaPct,
      oiSlopePerMinute: stats.slopePerMinute,
      oiZScore: stats.zScore,
    }),
    [raw, stats],
  );
}
