import { useMemo, useState } from 'react';
import { Activity, Layers3, Radio, SlidersHorizontal } from 'lucide-react';
import type { Candle, Trade, TradeFeedMode, TradeHistoryStatus } from '@/hooks/use-binance-market';

type Props = {
  symbol: string;
  interval: string;
  candles: Candle[];
  trades: Trade[];
  feedMode: TradeFeedMode;
  tradeHistoryStatus: TradeHistoryStatus;
  tradeHistoryMessage: string | null;
  tickSize?: number | null;
};

type PriceLevel = { price: number; bid: number; ask: number };
type CandleFlow = { bid: number; ask: number; count: number; levels: Map<number, PriceLevel> };

const formatQty = (value: number) => value === 0 ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: 8 });
const formatVolume = (value: number) => value >= 1_000_000
  ? `${(value / 1_000_000).toFixed(2)}M`
  : value >= 10_000 ? `${(value / 1_000).toFixed(1)}K`
    : value >= 1_000 ? `${(value / 1_000).toFixed(2)}K`
      : value.toLocaleString('en-US', { maximumFractionDigits: 3 });
const decimalPlaces = (value: number) => {
  const text = value.toString().toLowerCase();
  const [coefficient, exponentText] = text.split('e');
  const fractionDigits = coefficient.split('.')[1]?.length ?? 0;
  return Math.min(10, Math.max(0, fractionDigits - Number(exponentText ?? 0)));
};
const intervalLabel = (time: number) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function findTickSize(prices: number[]) {
  const ordered = [...new Set(prices)].sort((a, b) => a - b);
  let smallest = Number.POSITIVE_INFINITY;
  for (let index = 1; index < ordered.length; index += 1) {
    const difference = ordered[index] - ordered[index - 1];
    if (difference > 0) smallest = Math.min(smallest, difference);
  }
  if (Number.isFinite(smallest)) return smallest;
  const price = ordered[0];
  return price > 0 ? 10 ** (Math.floor(Math.log10(price)) - 5) : 0;
}

function feedLabel(mode: TradeFeedMode) {
  if (mode === 'websocket') return 'AGGTRADE · WEBSOCKET';
  if (mode === 'rest-fallback') return 'AGGTRADE · REST BACKUP';
  if (mode === 'error') return 'TRADE FEED ERROR';
  return 'WAITING FOR AGGTRADES';
}

export default function FootprintClusterChart({ symbol, interval, candles, trades, feedMode, tradeHistoryStatus, tradeHistoryMessage, tickSize }: Props) {
  const [barCount, setBarCount] = useState(12);
  const [ticksPerRow, setTicksPerRow] = useState(1);
  const bars = useMemo(() => candles.slice(-barCount), [barCount, candles]);
  const starts = useMemo(() => bars.map((candle) => candle.time), [bars]);
  const candlesByTime = useMemo(() => {
    const result = new Map<number, CandleFlow>();
    for (const candle of bars) result.set(candle.time, { bid: 0, ask: 0, count: 0, levels: new Map() });
    for (const trade of trades) {
      let low = 0;
      let high = starts.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (starts[middle] <= trade.time) low = middle + 1;
        else high = middle;
      }
      const candleTime = starts[low - 1];
      if (candleTime == null) continue;
      const flow = result.get(candleTime);
      if (!flow) continue;
      if (trade.side === 'sell') flow.bid += trade.qty;
      else flow.ask += trade.qty;
      flow.count += 1;
      const level = flow.levels.get(trade.price) ?? { price: trade.price, bid: 0, ask: 0 };
      if (trade.side === 'sell') level.bid += trade.qty;
      else level.ask += trade.qty;
      flow.levels.set(trade.price, level);
    }
    return result;
  }, [bars, starts, trades]);

  const observedPrices = useMemo(
    () => bars.flatMap((candle) => [...(candlesByTime.get(candle.time)?.levels.keys() ?? [])]),
    [bars, candlesByTime],
  );
  const inferredTick = useMemo(() => findTickSize(observedPrices), [observedPrices]);
  const baseTick = tickSize != null && Number.isFinite(tickSize) && tickSize > 0 ? tickSize : inferredTick;
  const rawStep = baseTick > 0 ? baseTick * ticksPerRow : 0;
  const observedLow = observedPrices.length ? Math.min(...observedPrices) : 0;
  const observedHigh = observedPrices.length ? Math.max(...observedPrices) : 0;
  const targetStep = observedPrices.length > 1 ? (observedHigh - observedLow) / 34 : 0;
  const step = rawStep > 0 ? Math.max(rawStep, baseTick * Math.ceil(targetStep / baseTick)) : 0;
  const groupedLevels = useMemo(() => {
    if (!step) return [];
    const levels = new Set<number>();
    for (const price of observedPrices) levels.add(Number((Math.round(price / step) * step).toPrecision(12)));
    return [...levels].sort((a, b) => b - a);
  }, [observedPrices, step]);
  const groupedByTime = useMemo(() => {
    const result = new Map<number, Map<number, PriceLevel>>();
    if (!step) return result;
    for (const [candleTime, flow] of candlesByTime) {
      const levels = new Map<number, PriceLevel>();
      for (const item of flow.levels.values()) {
        const price = Number((Math.round(item.price / step) * step).toPrecision(12));
        const level = levels.get(price) ?? { price, bid: 0, ask: 0 };
        level.bid += item.bid;
        level.ask += item.ask;
        levels.set(price, level);
      }
      result.set(candleTime, levels);
    }
    return result;
  }, [candlesByTime, step]);
  const maximumCellVolume = useMemo(() => {
    let maximum = 0;
    for (const levels of groupedByTime.values()) {
      for (const level of levels.values()) maximum = Math.max(maximum, level.bid + level.ask);
    }
    return maximum;
  }, [groupedByTime]);
  const availableBars = bars.filter((candle) => (candlesByTime.get(candle.time)?.count ?? 0) > 0).length;
  const priceDigits = step > 0 ? decimalPlaces(step) : 2;
  const actualTickGrouping = baseTick > 0 ? Math.max(1, Math.round(step / baseTick)) : null;

  const getCell = (candleTime: number, rowPrice: number) => {
    return groupedByTime.get(candleTime)?.get(rowPrice) ?? null;
  };

  return <section className="footprint-shell" aria-label={`${symbol} ${interval} bid ask footprint chart`}>
    <div className="footprint-intro">
      <div>
        <div className="footprint-kicker"><span className="footprint-live-dot" /> TRADE-BY-TRADE CLUSTERS <span>·</span> {symbol} <span>·</span> {interval}</div>
        <p>Bid-hit and ask-lift volume grouped at traded prices. Every cell is derived from Binance aggregate trades, not reconstructed from candle OHLC.</p>
      </div>
      <div className={`footprint-feed ${feedMode}`}><Radio size={12} /><span>{feedLabel(feedMode)}</span></div>
    </div>

    <div className="footprint-toolbar">
      <div className="footprint-toolbar-label"><Layers3 size={13} /><span>PRICE-LEVEL CLUSTERS</span><small>{trades.length.toLocaleString()} aggTrades · {tradeHistoryStatus === 'loading' ? 'history loading' : tradeHistoryStatus === 'complete' ? 'recent history loaded' : tradeHistoryStatus === 'partial' ? 'partial history' : 'history unavailable'}</small></div>
      <div className="footprint-controls">
        <label><SlidersHorizontal size={12} /><span>Ticks / row</span>
          <select value={ticksPerRow} onChange={(event) => setTicksPerRow(Number(event.target.value))} aria-label="Ticks per cluster row">
            {[1, 2, 4, 8, 16].map((value) => <option key={value} value={value}>{value}×</option>)}
          </select>
        </label>
        <div className="footprint-bars-toggle" role="group" aria-label="Footprint candles shown">
          {[8, 12, 16].map((value) => <button key={value} className={barCount === value ? 'active' : ''} onClick={() => setBarCount(value)} aria-pressed={barCount === value}>{value}</button>)}
        </div>
      </div>
    </div>

    {availableBars > 0 ? <div className="footprint-table-scroll">
      <table className="footprint-table">
        <thead>
          <tr>
            <th className="footprint-price-head">PRICE</th>
            {bars.map((candle) => {
              const flow = candlesByTime.get(candle.time);
              const delta = (flow?.ask ?? 0) - (flow?.bid ?? 0);
              return <th key={candle.time} className={`footprint-candle-head ${flow?.count ? '' : 'no-data'}`}>
                <time>{intervalLabel(candle.time)}</time>
                <span>{flow?.count ? `${flow.count} prints` : 'NO TICK DATA'}</span>
                {flow?.count ? <b className={delta > 0 ? 'ask-delta' : delta < 0 ? 'bid-delta' : ''}>{delta > 0 ? '+' : ''}{formatVolume(delta)}</b> : null}
              </th>;
            })}
          </tr>
        </thead>
        <tbody>
          {groupedLevels.map((rowPrice) => <tr key={rowPrice}>
            <th className="footprint-price">{rowPrice.toLocaleString('en-US', { minimumFractionDigits: priceDigits, maximumFractionDigits: priceDigits })}</th>
            {bars.map((candle) => {
              const level = getCell(candle.time, rowPrice);
              const total = (level?.bid ?? 0) + (level?.ask ?? 0);
              const intensity = maximumCellVolume > 0 ? total / maximumCellVolume : 0;
              if (!level) return <td key={candle.time} className="footprint-cell empty"><span>·</span></td>;
              return <td key={candle.time} className="footprint-cell">
                <div className="footprint-cell-volume" style={{ opacity: 0.38 + intensity * 0.62 }}>
                  <span className="bid-volume">{formatQty(level.bid)}</span>
                  <i>/</i>
                  <span className="ask-volume">{formatQty(level.ask)}</span>
                </div>
                <small>{formatVolume(total)}</small>
                <div className="footprint-cell-meter"><i style={{ width: `${total ? level.bid / total * 100 : 0}%` }} /><b style={{ width: `${total ? level.ask / total * 100 : 0}%` }} /></div>
              </td>;
            })}
          </tr>)}
        </tbody>
        <tfoot>
          <tr>
            <th className="footprint-price">TOTAL</th>
            {bars.map((candle) => {
              const flow = candlesByTime.get(candle.time);
              const delta = (flow?.ask ?? 0) - (flow?.bid ?? 0);
              return <td key={candle.time} className="footprint-total">
                {flow?.count ? <><span><b className="bid-volume">{formatVolume(flow.bid)}</b><b className="ask-volume">{formatVolume(flow.ask)}</b></span><small>Σ {formatVolume(flow.bid + flow.ask)} · Δ {delta > 0 ? '+' : ''}{formatVolume(delta)}</small></> : <span className="footprint-missing">tick data unavailable</span>}
              </td>;
            })}
          </tr>
        </tfoot>
      </table>
    </div> : <div className="footprint-empty">
      <Activity size={18} />
      <strong>{feedMode === 'error' ? 'Trade data is unavailable' : 'Collecting live trade-by-price data'}</strong>
      <span>{feedMode === 'error' ? 'Check the trade feed status above and reconnect the market stream.' : 'Real clusters will appear as aggregate trades arrive. No candle-volume estimate is substituted.'}</span>
    </div>}

    <div className="footprint-legend">
      <span><i className="bid-swatch" /> BID HIT <small>aggressive sell</small></span>
      <span><i className="ask-swatch" /> ASK LIFT <small>aggressive buy</small></span>
      <span className="footprint-legend-note">Rows group at least {actualTickGrouping ?? 'auto'} tick{actualTickGrouping === 1 ? '' : 's'} · {availableBars}/{bars.length} candles have captured trades</span>
    </div>
    <div className={`footprint-disclaimer history-${tradeHistoryStatus}`}>{tradeHistoryMessage ?? (tradeHistoryStatus === 'loading'
      ? 'Loading real Binance aggTrades for the most recent 16 candles. Uncaptured price levels remain blank; no OHLC volume is substituted.'
      : tradeHistoryStatus === 'complete'
        ? 'Recent 16-candle footprint uses Binance aggTrades. Older candles without captured trade-by-price data remain unavailable; candle OHLC is never used to invent clusters.'
        : tradeHistoryStatus === 'partial'
          ? 'Historical aggTrade backfill was partial. Only received trade prints are shown; missing price levels are not estimated from OHLC.'
          : 'Historical trade data is unavailable. Reconnect or retry; no candle-volume estimate is substituted.')}</div>
  </section>;
}
