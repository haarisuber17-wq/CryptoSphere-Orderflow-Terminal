import { useCallback, useEffect, useRef, useState } from 'react';

const BIAS_API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '') ?? '';

function getBiasApiUrl(path = ''): string {
  if (import.meta.env.PROD && !BIAS_API_BASE_URL) {
    throw new Error(
      'VITE_API_BASE_URL must point to the deployed bias API in production',
    );
  }
  return `${BIAS_API_BASE_URL}/api/bias${path}`;
}

export const BIAS_TIMEFRAMES = [
  '1m',
  '3m',
  '5m',
  '15m',
  '1H',
  '4H',
  '1D',
  '1W',
  '1M',
] as const;

export type BiasTimeframe = (typeof BIAS_TIMEFRAMES)[number];
export type BiasDirection = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface BiasRow {
  symbol: string;
  timeframe: BiasTimeframe;
  direction: BiasDirection;
}

interface BiasRemoval {
  symbol: string;
  contractType: 'usdt-m' | 'coin-m';
}

const timeframes = new Set<string>(BIAS_TIMEFRAMES);

function isBiasRow(value: unknown): value is BiasRow {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.symbol === 'string' &&
    timeframes.has(String(row.timeframe)) &&
    (row.direction === 'BULLISH' ||
      row.direction === 'BEARISH' ||
      row.direction === 'NEUTRAL')
  );
}

function parseRows(payload: string): BiasRow[] | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!Array.isArray(parsed) || !parsed.every(isBiasRow)) {
      throw new TypeError('Bias stream sent an invalid row payload');
    }
    return parsed;
  } catch (error) {
    console.error('Unable to read the multi-timeframe bias stream', error);
    return null;
  }
}

function neutralize(rows: readonly BiasRow[]): BiasRow[] {
  return rows.map((row) => ({ ...row, direction: 'NEUTRAL' }));
}

export function usePerpetualBias() {
  const [rows, setRows] = useState<BiasRow[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshInFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setIsRefreshing(true);
    try {
      const response = await fetch(getBiasApiUrl(), { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`Bias snapshot request returned HTTP ${response.status}`);
      }
      const payload = parseRows(await response.text());
      if (payload) setRows(payload);
    } catch (error) {
      console.error('Unable to refresh the multi-timeframe bias snapshot', error);
    } finally {
      refreshInFlight.current = false;
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let stream: EventSource;
    try {
      stream = new EventSource(getBiasApiUrl('/stream'));
    } catch (error) {
      console.error(
        'Unable to connect to the multi-timeframe bias stream',
        error,
      );
      return;
    }
    const applySnapshot = (event: Event) => {
      const payload = parseRows((event as MessageEvent<string>).data);
      if (payload) setRows(payload);
    };
    const applyUpdate = (event: Event) => {
      const payload = parseRows((event as MessageEvent<string>).data);
      if (!payload) return;
      setRows((current) => {
        const byKey = new Map(
          current.map((row) => [`${row.symbol}:${row.timeframe}`, row]),
        );
        for (const row of payload) {
          byKey.set(`${row.symbol}:${row.timeframe}`, row);
        }
        return [...byKey.values()].sort(
          (left, right) =>
            left.symbol.localeCompare(right.symbol) ||
            BIAS_TIMEFRAMES.indexOf(left.timeframe) -
              BIAS_TIMEFRAMES.indexOf(right.timeframe),
        );
      });
    };
    const removeMarket = (event: Event) => {
      let removal: BiasRemoval;
      try {
        const parsed: unknown = JSON.parse(
          (event as MessageEvent<string>).data,
        );
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          typeof (parsed as Record<string, unknown>).symbol !== 'string' ||
          ((parsed as Record<string, unknown>).contractType !== 'usdt-m' &&
            (parsed as Record<string, unknown>).contractType !== 'coin-m')
        ) {
          throw new TypeError('Bias stream sent an invalid market removal');
        }
        removal = parsed as BiasRemoval;
      } catch (error) {
        console.error('Unable to read a bias market removal', error);
        return;
      }
      setRows((current) =>
        current.filter((row) => row.symbol !== removal.symbol),
      );
    };

    stream.addEventListener('snapshot', applySnapshot);
    stream.addEventListener('update', applyUpdate);
    stream.addEventListener('remove', removeMarket);
    stream.onerror = () => {
      setRows((current) =>
        current.every((row) => row.direction === 'NEUTRAL')
          ? current
          : neutralize(current),
      );
    };
    return () => {
      stream.close();
    };
  }, []);

  return { rows, refresh, isRefreshing };
}
