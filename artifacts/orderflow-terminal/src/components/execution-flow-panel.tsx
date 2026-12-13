import { useEffect, useMemo, useState } from 'react';
import type { Trade, TradeFeedMode } from '@/hooks/use-binance-market';
import {
  aggregateMarketOrders,
  buildSyntheticTradeBars,
  filterExecutionTrades,
  type ExecutionSideFilter,
  type SyntheticBarMode,
  type SyntheticTradeBar,
} from '@/utils/execution-flow';

type ExecutionFlowPanelProps = {
  trades: Trade[];
  symbol: string;
  feedMode: TradeFeedMode;
  feedError: string | null;
};

type ExecutionView = 'filters' | 'synthetic' | 'aggregated';

const EXECUTION_VIEWS: Array<{ key: ExecutionView; title: string; note: string }> = [
  { key: 'filters', title: 'TRADE FILTERS', note: 'Find prints' },
  { key: 'synthetic', title: 'SYNTHETIC VOLUME', note: 'Build activity bars' },
  { key: 'aggregated', title: 'AGGREGATED ORDERS', note: 'Group by price' },
];

function formatPrice(value: number) {
  const digits = value >= 1_000 ? 2 : value >= 1 ? 4 : 7;
  return value.toLocaleString('en-US', { maximumFractionDigits: digits });
}

function compact(value: number) {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(2)}K`;
  return value.toFixed(2);
}

function formatTime(time: number) {
  return new Date(time).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getSyntheticMeasureLabel(mode: SyntheticBarMode) {
  return mode === 'quote' ? 'USDT NOTIONAL' : mode === 'base' ? 'BASE QTY' : 'AGGTRADE PRINTS';
}

function SyntheticBarsPlot({ bars, symbol, mode }: { bars: SyntheticTradeBar[]; symbol: string; mode: SyntheticBarMode }) {
  if (!bars.length) {
    return <div className="execution-empty"><strong>WAITING FOR LIVE AGGTRADES</strong><span>Filtered prints will build synthetic bars as they arrive.</span></div>;
  }

  const width = 780;
  const height = 238;
  const left = 54;
  const right = 12;
  const top = 14;
  const priceBottom = 174;
  const volumeBottom = 216;
  const low = Math.min(...bars.map((bar) => bar.low));
  const high = Math.max(...bars.map((bar) => bar.high));
  const range = high - low || Math.max(Math.abs(high) * 0.001, 1);
  const maxMeasure = Math.max(1, ...bars.map((bar) => bar.measure));
  const plotWidth = width - left - right;
  const slotWidth = plotWidth / bars.length;
  const yForPrice = (price: number) => top + ((high - price) / range) * (priceBottom - top);
  const gridRatios = [0, 0.5, 1];

  return (
    <div className="execution-synthetic-chart-wrap">
      <div className="execution-chart-caption">
        <span>{symbol} · {bars.length} BARS</span>
        <span>{bars.filter((bar) => bar.complete).length} CLOSED <i /> {bars.some((bar) => !bar.complete) ? '1 FORMING' : 'ALL CLOSED'}</span>
      </div>
      <svg className="execution-synthetic-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${symbol} ${mode} synthetic volume candles`}>
        <defs>
          <linearGradient id="execution-volume-gradient" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#46d9b4" stopOpacity=".76" />
            <stop offset="1" stopColor="#46d9b4" stopOpacity=".12" />
          </linearGradient>
        </defs>
        {gridRatios.map((ratio) => {
          const y = top + ratio * (priceBottom - top);
          const price = high - ratio * range;
          return <g key={ratio}>
            <line x1={left} x2={width - right} y1={y} y2={y} className="execution-chart-grid" />
            <text x={left - 7} y={y + 3} textAnchor="end" className="execution-chart-price">{formatPrice(price)}</text>
          </g>;
        })}
        <line x1={left} x2={width - right} y1={priceBottom + 8} y2={priceBottom + 8} className="execution-chart-separator" />
        {bars.map((bar, index) => {
          const x = left + index * slotWidth + slotWidth / 2;
          const bodyWidth = Math.max(2, Math.min(15, slotWidth * 0.48));
          const openY = yForPrice(bar.open);
          const closeY = yForPrice(bar.close);
          const bodyY = Math.min(openY, closeY);
          const bodyHeight = Math.max(1.5, Math.abs(openY - closeY));
          const bullish = bar.close >= bar.open;
          const color = bullish ? '#35ff78' : '#ff4165';
          const volumeHeight = (bar.measure / maxMeasure) * 31;
          const labelEvery = Math.max(1, Math.ceil(bars.length / 7));
          const tooltip = `${formatTime(bar.time)} · O ${formatPrice(bar.open)} H ${formatPrice(bar.high)} L ${formatPrice(bar.low)} C ${formatPrice(bar.close)} · ${compact(bar.measure)} ${getSyntheticMeasureLabel(mode)} · ${bar.tradeCount} aggTrade prints${bar.complete ? '' : ` · ${Math.round(bar.progress * 100)}% of target`}`;
          return <g key={`${bar.time}-${index}`} className={bar.complete ? 'execution-synthetic-candle' : 'execution-synthetic-candle forming'}>
            <title>{tooltip}</title>
            <line x1={x} x2={x} y1={yForPrice(bar.high)} y2={yForPrice(bar.low)} stroke={color} strokeWidth="1" />
            <rect x={x - bodyWidth / 2} y={bodyY} width={bodyWidth} height={bodyHeight} rx="1" fill={color} opacity={bar.complete ? '.88' : '.55'} />
            <rect x={x - Math.min(8, slotWidth * 0.28)} y={volumeBottom - volumeHeight} width={Math.min(16, slotWidth * 0.56)} height={Math.max(1, volumeHeight)} rx="1" fill={bullish ? 'url(#execution-volume-gradient)' : '#ff4165'} opacity={bullish ? '.8' : '.48'} />
            {index % labelEvery === 0 && <text x={x} y={height - 5} textAnchor="middle" className="execution-chart-time">{formatTime(bar.time).slice(0, 5)}</text>}
          </g>;
        })}
        <text x={left} y={priceBottom + 23} className="execution-chart-axis-note">{getSyntheticMeasureLabel(mode)}</text>
      </svg>
    </div>
  );
}

export default function ExecutionFlowPanel({ trades, symbol, feedMode, feedError }: ExecutionFlowPanelProps) {
  const [view, setView] = useState<ExecutionView>('filters');
  const [side, setSide] = useState<ExecutionSideFilter>('all');
  const [minimumNotional, setMinimumNotional] = useState(0);
  const [windowSeconds, setWindowSeconds] = useState(60);
  const [syntheticMode, setSyntheticMode] = useState<SyntheticBarMode>('quote');
  const [syntheticTarget, setSyntheticTarget] = useState('100000');
  const [priceStep, setPriceStep] = useState(0.1);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const filteredTrades = useMemo(
    () => filterExecutionTrades(trades, now, windowSeconds, side, minimumNotional),
    [trades, now, windowSeconds, side, minimumNotional],
  );
  const syntheticBars = useMemo(
    () => buildSyntheticTradeBars(filteredTrades, syntheticMode, Number(syntheticTarget)),
    [filteredTrades, syntheticMode, syntheticTarget],
  );
  const aggregatedOrders = useMemo(
    () => aggregateMarketOrders(filteredTrades, priceStep),
    [filteredTrades, priceStep],
  );

  const buyNotional = filteredTrades.reduce((sum, trade) => sum + (trade.side === 'buy' ? trade.notional : 0), 0);
  const sellNotional = filteredTrades.reduce((sum, trade) => sum + (trade.side === 'sell' ? trade.notional : 0), 0);
  const totalNotional = buyNotional + sellNotional;
  const netFlow = totalNotional > 0 ? ((buyNotional - sellNotional) / totalNotional) * 100 : null;
  const maxAggregatedNotional = Math.max(1, ...aggregatedOrders.map((order) => order.notional));
  const sideLabel = side === 'all' ? 'ALL TAKERS' : side === 'buy' ? 'BUY TAKERS' : 'SELL TAKERS';
  const targetLabel = syntheticMode === 'quote' ? 'TARGET · USDT' : syntheticMode === 'base' ? 'TARGET · BASE QTY' : 'TARGET · AGGTRADE PRINTS';
  const feedLabel = feedMode === 'websocket' ? 'WS LIVE' : feedMode === 'rest-fallback' ? 'REST BACKUP' : feedMode === 'error' ? 'FEED ERROR' : 'WAITING FOR FLOW';

  return (
    <div className="execution-flow-panel">
      <div className="execution-lab-intro">
        <div>
          <strong>{symbol} <span>·</span> PUBLIC AGGTRADE STREAM</strong>
          <small>FILTER, RE-BUCKET AND INSPECT LIVE TAKER ACTIVITY</small>
        </div>
        <span className={`execution-live-badge ${feedMode}`} title={feedError ?? undefined}><i /> {feedLabel}</span>
      </div>

      <div className="execution-view-tabs" role="tablist" aria-label="Execution analysis view">
        {EXECUTION_VIEWS.map((item) => (
          <button
            key={item.key}
            className={view === item.key ? 'active' : ''}
            onClick={() => setView(item.key)}
            role="tab"
            aria-selected={view === item.key}
            data-testid={`execution-view-${item.key}`}
          >
            <strong>{item.title}</strong>
            <small>{item.note}</small>
          </button>
        ))}
      </div>

      <div className="execution-filter-bar" aria-label="Trade filters">
        <label>
          <span>TAKER SIDE</span>
          <select value={side} onChange={(event) => setSide(event.currentTarget.value as ExecutionSideFilter)} aria-label="Filter by taker side">
            <option value="all">ALL SIDES</option>
            <option value="buy">BUY TAKER</option>
            <option value="sell">SELL TAKER</option>
          </select>
        </label>
        <label>
          <span>MIN PRINT · USDT</span>
          <select value={minimumNotional} onChange={(event) => setMinimumNotional(Number(event.currentTarget.value))} aria-label="Minimum trade notional">
            <option value={0}>ALL SIZES</option>
            <option value={1_000}>1K+</option>
            <option value={5_000}>5K+</option>
            <option value={25_000}>25K+</option>
            <option value={100_000}>100K+</option>
          </select>
        </label>
        <label>
          <span>LOOKBACK</span>
          <select value={windowSeconds} onChange={(event) => setWindowSeconds(Number(event.currentTarget.value))} aria-label="Trade filter lookback">
            <option value={15}>15 SEC</option>
            <option value={60}>1 MIN</option>
            <option value={300}>5 MIN</option>
            <option value={900}>15 MIN</option>
          </select>
        </label>
        {view === 'synthetic' && (
          <>
            <label>
              <span>BAR BASIS</span>
              <select value={syntheticMode} onChange={(event) => {
                const nextMode = event.currentTarget.value as SyntheticBarMode;
                setSyntheticMode(nextMode);
                setSyntheticTarget(nextMode === 'quote' ? '100000' : nextMode === 'base' ? '1' : '100');
              }} aria-label="Synthetic bar basis">
                <option value="quote">QUOTE VOLUME</option>
                <option value="base">BASE VOLUME</option>
                <option value="count">AGGTRADE COUNT</option>
              </select>
            </label>
            <label>
              <span>{targetLabel}</span>
              <input
                type="number"
                min="1"
                step={syntheticMode === 'quote' ? '10000' : '1'}
                value={syntheticTarget}
                onChange={(event) => setSyntheticTarget(event.currentTarget.value)}
                aria-label={targetLabel}
              />
            </label>
          </>
        )}
        {view === 'aggregated' && (
          <label>
            <span>PRICE BUCKET</span>
            <select value={priceStep} onChange={(event) => setPriceStep(Number(event.currentTarget.value))} aria-label="Aggregate orders price bucket">
              <option value={0.0001}>0.0001</option>
              <option value={0.001}>0.001</option>
              <option value={0.01}>0.01</option>
              <option value={0.1}>0.1</option>
              <option value={1}>1.00</option>
              <option value={10}>10.00</option>
            </select>
          </label>
        )}
      </div>

      <div className="execution-filter-summary">
        <span>{filteredTrades.length.toLocaleString()} FILTERED / {trades.length.toLocaleString()} BUFFERED PRINTS</span>
        <span>{sideLabel} · LAST {windowSeconds < 60 ? `${windowSeconds}S` : `${windowSeconds / 60}M`}</span>
      </div>

      <div className="execution-flow-stats">
        <div><span>TAKER BUY</span><strong className="buy-text">{compact(buyNotional)} <i>USDT</i></strong></div>
        <div><span>TAKER SELL</span><strong className="sell-text">{compact(sellNotional)} <i>USDT</i></strong></div>
        <div><span>NET FLOW</span><strong className={netFlow == null ? '' : netFlow >= 0 ? 'buy-text' : 'sell-text'}>{netFlow == null ? '—' : `${netFlow >= 0 ? '+' : ''}${netFlow.toFixed(1)}%`}</strong></div>
        <div><span>LARGE PRINTS</span><strong>{filteredTrades.filter((trade) => trade.isLarge).length}</strong></div>
      </div>

      {view === 'filters' && (
        <div className="execution-trade-table-wrap">
          <div className="execution-table-heading"><strong>FILTERED MARKET PRINTS</strong><span>Newest first · max 40 rows</span></div>
          <div className="execution-table-scroll">
            <div className="execution-trade-table execution-trade-head"><span>TIME</span><span>TAKER</span><span>PRICE</span><span>NOTIONAL</span><span>QTY</span></div>
            {filteredTrades.length ? filteredTrades.slice(-40).reverse().map((trade) => (
              <div className="execution-trade-table execution-trade-row" key={`${trade.id}-${trade.time}`}>
                <span>{formatTime(trade.time)}</span>
                <b className={trade.side === 'buy' ? 'buy-text' : 'sell-text'}>{trade.side.toUpperCase()}</b>
                <span>{formatPrice(trade.price)}</span>
                <strong>{compact(trade.notional)}</strong>
                <span>{trade.qty.toFixed(4)}</span>
              </div>
            )) : <div className="execution-empty compact"><strong>NO MATCHING PRINTS</strong><span>Try a longer lookback or a lower minimum size.</span></div>}
          </div>
        </div>
      )}

      {view === 'synthetic' && (
        <div className="execution-synthetic-view">
          <div className="execution-table-heading">
            <strong>SYNTHETIC {syntheticMode === 'quote' ? 'QUOTE-VOLUME' : syntheticMode === 'base' ? 'BASE-VOLUME' : 'TRADE-COUNT'} BARS</strong>
            <span>Each bar closes after reaching its target · last bar may still be forming</span>
          </div>
          <SyntheticBarsPlot bars={syntheticBars} symbol={symbol} mode={syntheticMode} />
          <div className="execution-synthetic-legend"><span><i className="buy-swatch" /> Close above open</span><span><i className="sell-swatch" /> Close below open</span><span>Filtered stream only</span></div>
        </div>
      )}

      {view === 'aggregated' && (
        <div className="execution-orders-view">
          <div className="execution-table-heading">
            <strong>PRICE-LEVEL TAKER AGGREGATES</strong>
            <span>{aggregatedOrders.length} side / price buckets · sorted by notional</span>
          </div>
          <div className="execution-order-table execution-order-head"><span>PRICE</span><span>TAKER FLOW</span><span>NOTIONAL</span><span>PRINTS</span></div>
          <div className="execution-order-list">
            {aggregatedOrders.length ? aggregatedOrders.slice(0, 24).map((order) => (
              <div className="execution-order-row" key={`${order.side}-${order.price}`}>
                <strong>{formatPrice(order.price)}</strong>
                <span className={`execution-order-side ${order.side}`}>
                  <i style={{ width: `${(order.notional / maxAggregatedNotional) * 100}%` }} />
                  <b>{order.side === 'buy' ? 'BUY TAKER' : 'SELL TAKER'}</b>
                </span>
                <span className="execution-order-notional">{compact(order.notional)} <small>USDT</small></span>
                <span className="execution-order-count">{order.tradeCount}</span>
              </div>
            )) : <div className="execution-empty compact"><strong>NO AGGREGATED ORDERS</strong><span>Wait for prints or widen the lookback.</span></div>}
          </div>
        </div>
      )}

      <div className="execution-flow-footnote">
        <strong>PUBLIC AGGTRADE DATA</strong>
        <span>{feedMode === 'rest-fallback' ? 'REST polling is active because no WebSocket trade frames have arrived recently. ' : ''}Aggregates are grouped stream prints, not identified parent orders. Synthetic bars use the live rolling buffer only (max 2,000 prints); no historical tick replay is implied.</span>
      </div>
    </div>
  );
}
