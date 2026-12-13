import type { Trade } from '@/hooks/use-binance-market';

export type ExecutionSideFilter = 'all' | 'buy' | 'sell';
export type SyntheticBarMode = 'quote' | 'base' | 'count';

export type SyntheticTradeBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  qty: number;
  notional: number;
  buyNotional: number;
  sellNotional: number;
  tradeCount: number;
  measure: number;
  progress: number;
  complete: boolean;
};

export type AggregatedMarketOrder = {
  price: number;
  side: Trade['side'];
  qty: number;
  notional: number;
  tradeCount: number;
  firstTime: number;
  lastTime: number;
};

export function filterExecutionTrades(
  trades: Trade[],
  now: number,
  windowSeconds: number,
  side: ExecutionSideFilter,
  minimumNotional: number,
) {
  const cutoff = now - Math.max(1, windowSeconds) * 1000;
  return trades
    .filter((trade) =>
      trade.time >= cutoff
      && trade.notional >= minimumNotional
      && (side === 'all' || trade.side === side),
    )
    .sort((a, b) => a.time - b.time);
}

function tradeMeasure(trade: Trade, mode: SyntheticBarMode) {
  return mode === 'quote' ? trade.notional : mode === 'base' ? trade.qty : 1;
}

export function buildSyntheticTradeBars(
  trades: Trade[],
  mode: SyntheticBarMode,
  target: number,
  maxBars = 24,
): SyntheticTradeBar[] {
  if (!Number.isFinite(target) || target <= 0) return [];

  const bars: SyntheticTradeBar[] = [];
  let current: SyntheticTradeBar | null = null;
  let currentMeasure = 0;

  const finishBar = (complete: boolean) => {
    if (!current) return;
    current.complete = complete;
    current.progress = Math.min(1, currentMeasure / target);
    bars.push(current);
    current = null;
    currentMeasure = 0;
  };

  [...trades].sort((a, b) => a.time - b.time).forEach((trade) => {
    if (!current) {
      current = {
        time: trade.time,
        open: trade.price,
        high: trade.price,
        low: trade.price,
        close: trade.price,
        qty: 0,
        notional: 0,
        buyNotional: 0,
        sellNotional: 0,
        tradeCount: 0,
        measure: 0,
        progress: 0,
        complete: false,
      };
    }

    current.high = Math.max(current.high, trade.price);
    current.low = Math.min(current.low, trade.price);
    current.close = trade.price;
    current.qty += trade.qty;
    current.notional += trade.notional;
    current.tradeCount += 1;
    if (trade.side === 'buy') current.buyNotional += trade.notional;
    else current.sellNotional += trade.notional;
    currentMeasure += tradeMeasure(trade, mode);
    current.measure = currentMeasure;

    if (currentMeasure >= target) finishBar(true);
  });

  finishBar(false);
  return bars.slice(-Math.max(1, maxBars));
}

export function aggregateMarketOrders(
  trades: Trade[],
  priceStep: number,
): AggregatedMarketOrder[] {
  if (!Number.isFinite(priceStep) || priceStep <= 0) return [];

  const groups = new Map<string, AggregatedMarketOrder>();
  trades.forEach((trade) => {
    const price = Number((Math.round(trade.price / priceStep) * priceStep).toPrecision(12));
    const key = `${trade.side}:${price}`;
    const current = groups.get(key);
    if (current) {
      current.qty += trade.qty;
      current.notional += trade.notional;
      current.tradeCount += 1;
      current.firstTime = Math.min(current.firstTime, trade.time);
      current.lastTime = Math.max(current.lastTime, trade.time);
    } else {
      groups.set(key, {
        price,
        side: trade.side,
        qty: trade.qty,
        notional: trade.notional,
        tradeCount: 1,
        firstTime: trade.time,
        lastTime: trade.time,
      });
    }
  });

  return [...groups.values()].sort((a, b) => b.notional - a.notional);
}
