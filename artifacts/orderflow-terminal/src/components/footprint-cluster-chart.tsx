import { useMemo, useState } from 'react';
import { Activity, Maximize2, Minimize2, Radio, SlidersHorizontal } from 'lucide-react';
import type { Candle, ContractType, Trade, TradeFeedMode, TradeHistoryStatus } from '@/hooks/use-binance-market';

type Props = {
  symbol: string;
  interval: string;
  candles: Candle[];
  trades: Trade[];
  feedMode: TradeFeedMode;
  tradeHistoryStatus: TradeHistoryStatus;
  tradeHistoryMessage: string | null;
  contractType: ContractType;
  quoteAsset: string;
  contractSize: number | null;
  tickSize?: number | null;
};

type PriceLevel = { price: number; bid: number; ask: number; bidCount: number; askCount: number };
type CandleFlow = { bid: number; ask: number; count: number; levels: Map<number, PriceLevel> };
type Imbalance = { side: 'bid' | 'ask'; volume: number; average: number; ratio: number };
type SelectedCluster = { candleTime: number; price: number };

const IMBALANCE_MULTIPLE = 2.5;

const formatVolume = (value: number) => value >= 1_000_000
  ? `${(value / 1_000_000).toFixed(2)}M`
  : value >= 10_000 ? `${(value / 1_000).toFixed(1)}K`
    : value >= 1_000 ? `${(value / 1_000).toFixed(2)}K`
      : value.toLocaleString('en-US', { maximumFractionDigits: 3 });
const formatDelta = (value: number) => value > 0
  ? `+${formatVolume(value)}`
  : value < 0 ? `−${formatVolume(Math.abs(value))}` : '0';
const decimalPlaces = (value: number) => {
  const text = value.toString().toLowerCase();
  const [coefficient, exponentText] = text.split('e');
  const fractionDigits = coefficient.split('.')[1]?.length ?? 0;
  return Math.min(10, Math.max(0, fractionDigits - Number(exponentText ?? 0)));
};
const candleTimeLabel = (time: number) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const clusterKey = (candleTime: number, price: number) => `${candleTime}:${price}`;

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

function volumeAtPrice(trade: Trade, contractType: ContractType, contractSize: number | null) {
  if (contractType === 'coin-m') {
    return contractSize != null && Number.isFinite(contractSize) && contractSize > 0
      ? trade.qty * contractSize
      : trade.qty;
  }
  return trade.notional;
}

function isValidVolume(value: number) {
  return Number.isFinite(value) && value >= 0;
}

export default function FootprintClusterChart({
  symbol,
  interval,
  candles,
  trades,
  feedMode,
  tradeHistoryStatus,
  tradeHistoryMessage,
  contractType,
  quoteAsset,
  contractSize,
  tickSize,
}: Props) {
  const [barCount, setBarCount] = useState(4);
  const [ticksPerRow, setTicksPerRow] = useState(1);
  const [selectedCell, setSelectedCell] = useState<SelectedCluster | null>(null);
  const [expanded, setExpanded] = useState(false);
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
      const candleIndex = low - 1;
      const candleTime = starts[candleIndex];
      if (candleTime == null) continue;
      const nextCandleTime = starts[candleIndex + 1];
      if (nextCandleTime != null && trade.time >= nextCandleTime) continue;
      const flow = result.get(candleTime);
      if (!flow) continue;
      const volume = volumeAtPrice(trade, contractType, contractSize);
      if (!isValidVolume(volume)) continue;
      flow.count += 1;
      const level = flow.levels.get(trade.price) ?? {
        price: trade.price,
        bid: 0,
        ask: 0,
        bidCount: 0,
        askCount: 0,
      };
      if (trade.side === 'sell') {
        flow.bid += volume;
        level.bid += volume;
        level.bidCount += 1;
      } else {
        flow.ask += volume;
        level.ask += volume;
        level.askCount += 1;
      }
      flow.levels.set(trade.price, level);
    }
    return result;
  }, [bars, contractSize, contractType, starts, trades]);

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
    if (!step || !observedPrices.length) return [];
    const highBucket = Math.round(observedHigh / step);
    const lowBucket = Math.round(observedLow / step);
    const levelCount = highBucket - lowBucket + 1;
    if (!Number.isFinite(levelCount) || levelCount <= 0 || levelCount > 500) return [];
    return Array.from({ length: levelCount }, (_, index) =>
      Number(((highBucket - index) * step).toPrecision(12)),
    );
  }, [observedHigh, observedLow, observedPrices.length, step]);
  const groupedByTime = useMemo(() => {
    const result = new Map<number, Map<number, PriceLevel>>();
    if (!step) return result;
    for (const [candleTime, flow] of candlesByTime) {
      const levels = new Map<number, PriceLevel>();
      for (const item of flow.levels.values()) {
        const price = Number((Math.round(item.price / step) * step).toPrecision(12));
        const level = levels.get(price) ?? { price, bid: 0, ask: 0, bidCount: 0, askCount: 0 };
        level.bid += item.bid;
        level.ask += item.ask;
        level.bidCount += item.bidCount;
        level.askCount += item.askCount;
        levels.set(price, level);
      }
      result.set(candleTime, levels);
    }
    return result;
  }, [candlesByTime, step]);

  const imbalanceByCell = useMemo(() => {
    const result = new Map<string, Imbalance>();
    for (const candle of bars) {
      const levels = groupedByTime.get(candle.time);
      if (!levels) continue;
      groupedLevels.forEach((price, index) => {
        const level = levels.get(price);
        if (!level) return;
        const neighborPrices = groupedLevels.slice(Math.max(0, index - 2), index)
          .concat(groupedLevels.slice(index + 1, index + 3));
        const neighbors = neighborPrices.map((neighborPrice) => levels.get(neighborPrice));
        const candidates: Imbalance[] = [];
        for (const side of ['bid', 'ask'] as const) {
          const nearbyVolumes = neighbors
            .map((neighbor) => neighbor?.[side] ?? 0)
            .filter((volume) => volume > 0);
          if (nearbyVolumes.length < 2 || level[side] <= 0) continue;
          const average = nearbyVolumes.reduce((sum, volume) => sum + volume, 0) / nearbyVolumes.length;
          const ratio = level[side] / average;
          if (ratio >= IMBALANCE_MULTIPLE) candidates.push({ side, volume: level[side], average, ratio });
        }
        const strongest = candidates.sort((a, b) => b.ratio - a.ratio)[0];
        if (strongest) result.set(clusterKey(candle.time, price), strongest);
      });
    }
    return result;
  }, [bars, groupedByTime, groupedLevels]);

  const defaultSelection = useMemo(() => {
    let strongest: { selected: SelectedCluster; imbalance: Imbalance } | null = null;
    for (const candle of bars) {
      for (const [price, level] of groupedByTime.get(candle.time) ?? []) {
        const imbalance = imbalanceByCell.get(clusterKey(candle.time, price));
        if (imbalance && (!strongest || imbalance.ratio > strongest.imbalance.ratio)) {
          strongest = { selected: { candleTime: candle.time, price }, imbalance };
        }
      }
    }
    if (strongest) return strongest.selected;
    const latestCandle = bars[bars.length - 1];
    if (!latestCandle) return null;
    const latestLevels = groupedByTime.get(latestCandle.time);
    let highestVolume = 0;
    let selected: SelectedCluster | null = null;
    for (const [price, level] of latestLevels ?? []) {
      const volume = level.bid + level.ask;
      if (volume > highestVolume) {
        highestVolume = volume;
        selected = { candleTime: latestCandle.time, price };
      }
    }
    return selected;
  }, [bars, groupedByTime, imbalanceByCell]);

  const selected = selectedCell && groupedByTime.get(selectedCell.candleTime)?.has(selectedCell.price)
    ? selectedCell
    : defaultSelection;
  const selectedCandle = selected ? bars.find((candle) => candle.time === selected.candleTime) ?? null : null;
  const selectedLevel = selected ? groupedByTime.get(selected.candleTime)?.get(selected.price) ?? null : null;
  const selectedImbalance = selected ? imbalanceByCell.get(clusterKey(selected.candleTime, selected.price)) ?? null : null;
  const latestCandle = bars[bars.length - 1] ?? null;
  const latestFlow = latestCandle ? candlesByTime.get(latestCandle.time) ?? null : null;
  const latestDelta = (latestFlow?.ask ?? 0) - (latestFlow?.bid ?? 0);
  const availableBars = bars.filter((candle) => (candlesByTime.get(candle.time)?.count ?? 0) > 0).length;
  const priceDigits = step > 0 ? decimalPlaces(step) : 2;
  const actualTickGrouping = baseTick > 0 ? Math.max(1, Math.round(step / baseTick)) : null;
  const volumeUnit = contractType === 'coin-m' && !(contractSize != null && contractSize > 0)
    ? 'CONTRACTS'
    : `${quoteAsset} NOTIONAL`;
  const cellWidth = 154;
  const tableMinWidth = 78 + bars.length * cellWidth;
  const feedFresh = feedMode === 'websocket' || feedMode === 'rest-fallback';

  return <section className={`footprint-shell${expanded ? ' is-expanded' : ''}`} aria-label={`${symbol} ${interval} bid ask footprint chart`}>
    <header className="footprint-intro">
      <div className="footprint-title-copy">
        <div className="footprint-kicker"><span className={`footprint-live-dot ${feedFresh ? 'is-live' : ''}`} /> LIVE PRICE-LEVEL FOOTPRINT <span>·</span> {symbol} <span>·</span> {interval}</div>
        <p>Every row is a traded price level. Bid shows market sells; Ask shows market buys; net Δ is Ask − Bid. Values are {volumeUnit.toLowerCase()}.</p>
      </div>
      <div className="footprint-header-actions">
        <div className={`footprint-feed ${feedMode}`}><Radio size={12} /><span>{feedLabel(feedMode)}</span></div>
        <button className="footprint-expand" onClick={() => setExpanded((value) => !value)} aria-pressed={expanded} title={expanded ? 'Restore footprint chart' : 'Expand footprint chart'}>
          {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          <span>{expanded ? 'RESTORE' : 'EXPAND'}</span>
        </button>
      </div>
    </header>

    <div className="footprint-toolbar">
      <div className="footprint-toolbar-label"><SlidersHorizontal size={13} /><span>PRICE-LEVEL CLUSTERS</span><small>{trades.length.toLocaleString()} aggTrades · {tradeHistoryStatus === 'loading' ? 'history loading' : tradeHistoryStatus === 'complete' ? 'recent history loaded' : tradeHistoryStatus === 'partial' ? 'partial history' : 'history unavailable'}</small></div>
      <div className="footprint-controls">
        <label><span>Ticks / row</span>
          <select value={ticksPerRow} onChange={(event) => setTicksPerRow(Number(event.target.value))} aria-label="Ticks per cluster row">
            {[1, 2, 4, 8, 16].map((value) => <option key={value} value={value}>{value}×</option>)}
          </select>
        </label>
        <div className="footprint-bars-toggle" role="group" aria-label="Footprint candles shown">
          {[4, 8, 12, 16].map((value) => <button key={value} className={barCount === value ? 'active' : ''} onClick={() => setBarCount(value)} aria-pressed={barCount === value}>{value}</button>)}
        </div>
      </div>
    </div>

    {availableBars > 0 ? <div className="footprint-main">
      <div className="footprint-table-scroll">
        <table className="footprint-table" style={{ minWidth: `${tableMinWidth}px` }}>
          <thead>
            <tr>
              <th className="footprint-price-head"><span>PRICE</span><small>{quoteAsset}</small></th>
              {bars.map((candle, index) => {
                const flow = candlesByTime.get(candle.time);
                const delta = (flow?.ask ?? 0) - (flow?.bid ?? 0);
                const isLatest = index === bars.length - 1;
                const candleState = isLatest
                  ? feedMode === 'websocket' ? 'LIVE' : feedMode === 'rest-fallback' ? 'REST' : feedMode === 'error' ? 'STALE' : 'WAIT'
                  : 'CLOSED';
                return <th key={candle.time} className={`footprint-candle-head${isLatest ? ' latest' : ''}${flow?.count ? '' : ' no-data'}`}>
                  <div className="footprint-candle-top">
                    <time>{candleTimeLabel(candle.time)}</time>
                    <span className={`footprint-candle-state ${isLatest ? feedMode : ''}`}>{isLatest && feedFresh && <i />}{candleState}</span>
                  </div>
                  <div className="footprint-ohlc">
                    <span>O <b>{candle.open.toLocaleString('en-US', { maximumFractionDigits: priceDigits })}</b></span>
                    <span>H <b>{candle.high.toLocaleString('en-US', { maximumFractionDigits: priceDigits })}</b></span>
                    <span>L <b>{candle.low.toLocaleString('en-US', { maximumFractionDigits: priceDigits })}</b></span>
                    <span>C <b>{candle.close.toLocaleString('en-US', { maximumFractionDigits: priceDigits })}</b></span>
                  </div>
                  <b className={`footprint-candle-delta ${delta > 0 ? 'ask-delta' : delta < 0 ? 'bid-delta' : ''}`}>NET Δ {formatDelta(delta)}</b>
                  <div className="footprint-column-labels"><span>BID HIT</span><span>ASK LIFT</span><span>Δ</span></div>
                </th>;
              })}
            </tr>
          </thead>
          <tbody>
            {groupedLevels.map((rowPrice) => <tr key={rowPrice}>
              <th className="footprint-price">{rowPrice.toLocaleString('en-US', { minimumFractionDigits: priceDigits, maximumFractionDigits: priceDigits })}</th>
              {bars.map((candle) => {
                const level = groupedByTime.get(candle.time)?.get(rowPrice);
                if (!level) return <td key={candle.time} className="footprint-cell empty"><span>—</span></td>;
                const delta = level.ask - level.bid;
                const total = level.bid + level.ask;
                const imbalance = imbalanceByCell.get(clusterKey(candle.time, rowPrice));
                const selectedClass = selected?.candleTime === candle.time && selected.price === rowPrice ? ' selected' : '';
                const imbalanceClass = imbalance ? ` abnormal-${imbalance.side}` : '';
                const label = `${symbol} ${interval} ${candleTimeLabel(candle.time)} at ${rowPrice.toLocaleString('en-US', { minimumFractionDigits: priceDigits, maximumFractionDigits: priceDigits })}; bid hit ${formatVolume(level.bid)} ${volumeUnit.toLowerCase()} from ${level.bidCount} trades; ask lift ${formatVolume(level.ask)} ${volumeUnit.toLowerCase()} from ${level.askCount} trades; net delta ${formatDelta(delta)}${imbalance ? `; abnormal ${imbalance.side} volume ${imbalance.ratio.toFixed(1)} times nearby average` : ''}`;
                return <td key={candle.time} className={`footprint-cell${selectedClass}${imbalanceClass}`}>
                  <button className="footprint-cluster-button" onClick={() => setSelectedCell({ candleTime: candle.time, price: rowPrice })} title={label} aria-label={label}>
                    <span className="bid-volume">{formatVolume(level.bid)}</span>
                    <span className="ask-volume">{formatVolume(level.ask)}</span>
                    <span className={`footprint-level-delta ${delta > 0 ? 'ask-delta' : delta < 0 ? 'bid-delta' : ''}`}>{formatDelta(delta)}</span>
                    <span className="footprint-cell-meter"><i style={{ width: `${total ? level.bid / total * 100 : 0}%` }} /><b style={{ width: `${total ? level.ask / total * 100 : 0}%` }} /></span>
                    {imbalance && <small className={`footprint-imbalance-badge ${imbalance.side}`}>{imbalance.ratio.toFixed(1)}× {imbalance.side.toUpperCase()}</small>}
                  </button>
                </td>;
              })}
            </tr>)}
          </tbody>
          <tfoot>
            <tr>
              <th className="footprint-price footprint-total-label">CANDLE<br />TOTAL</th>
              {bars.map((candle) => {
                const flow = candlesByTime.get(candle.time);
                const delta = (flow?.ask ?? 0) - (flow?.bid ?? 0);
                return <td key={candle.time} className={`footprint-total${candle === latestCandle ? ' latest' : ''}`}>
                  {flow?.count
                    ? <><div><span>BID <b className="bid-volume">{formatVolume(flow.bid)}</b></span><span>ASK <b className="ask-volume">{formatVolume(flow.ask)}</b></span></div><strong className={delta > 0 ? 'ask-delta' : delta < 0 ? 'bid-delta' : ''}>NET Δ {formatDelta(delta)}</strong></>
                    : <span className="footprint-missing">No captured trades</span>}
                </td>;
              })}
            </tr>
          </tfoot>
        </table>
      </div>

      <aside className="footprint-inspector" aria-label="Selected footprint cluster details">
        <section className="footprint-inspector-card">
          <div className="footprint-inspector-head"><span>SELECTED CLUSTER</span><span className={`footprint-alert-pill${selectedImbalance ? ` ${selectedImbalance.side}` : ''}`}>{selectedImbalance ? `ABNORMAL ${selectedImbalance.side.toUpperCase()}` : 'PRICE LEVEL'}</span></div>
          {selected && selectedLevel && selectedCandle ? <>
            <div className="footprint-selected-price">{selected.price.toLocaleString('en-US', { minimumFractionDigits: priceDigits, maximumFractionDigits: priceDigits })}<small>{candleTimeLabel(selectedCandle.time)} candle</small></div>
            {selectedImbalance ? <>
              <div className={`footprint-selected-amount ${selectedImbalance.side}`}><span>{selectedImbalance.side.toUpperCase()} VOLUME</span><strong>{formatVolume(selectedImbalance.volume)} <small>{volumeUnit}</small></strong></div>
              <div className="footprint-local-average"><span>LOCAL AVG</span><b>{formatVolume(selectedImbalance.average)}</b><em>{selectedImbalance.ratio.toFixed(1)}× nearby average</em></div>
            </> : <div className="footprint-selected-amount neutral"><span>LEVEL TOTAL</span><strong>{formatVolume(selectedLevel.bid + selectedLevel.ask)} <small>{volumeUnit}</small></strong></div>}
            <div className="footprint-inspector-sides">
              <div><small>BID HIT</small><strong>{formatVolume(selectedLevel.bid)}</strong><em>{selectedLevel.bidCount} market sells</em></div>
              <div><small>ASK LIFT</small><strong>{formatVolume(selectedLevel.ask)}</strong><em>{selectedLevel.askCount} market buys</em></div>
            </div>
            <div className="footprint-selected-delta"><span>LEVEL NET DELTA</span><strong className={selectedLevel.ask > selectedLevel.bid ? 'ask-delta' : selectedLevel.ask < selectedLevel.bid ? 'bid-delta' : ''}>{formatDelta(selectedLevel.ask - selectedLevel.bid)}</strong><small>Ask − Bid · {selectedLevel.ask > selectedLevel.bid ? 'more aggressive buying' : selectedLevel.ask < selectedLevel.bid ? 'more aggressive selling' : 'balanced flow'}</small></div>
          </> : <p className="footprint-inspector-empty">Waiting for trade-by-price data. No candle-volume estimate is substituted.</p>}
        </section>

        <section className="footprint-inspector-card">
          <div className="footprint-inspector-head"><span>LATEST CANDLE DELTA</span><span className={`footprint-candle-state ${feedMode}`}>{feedFresh ? 'FORMING' : feedMode === 'error' ? 'STALE' : 'WAITING'}</span></div>
          <div className={`footprint-live-delta ${latestDelta > 0 ? 'ask-delta' : latestDelta < 0 ? 'bid-delta' : ''}`}>{formatDelta(latestDelta)}</div>
          <p>Live totals update as aggregate trades arrive. The latest candle is incomplete until it closes.</p>
          <div className="footprint-live-totals"><div><small>BID HIT</small><b>{formatVolume(latestFlow?.bid ?? 0)}</b></div><div><small>ASK LIFT</small><b>{formatVolume(latestFlow?.ask ?? 0)}</b></div><div><small>PRINTS</small><b>{(latestFlow?.count ?? 0).toLocaleString()}</b></div></div>
        </section>

        <section className="footprint-inspector-card footprint-howto">
          <div className="footprint-inspector-head"><span>HOW TO READ</span><span>PER PRICE LEVEL</span></div>
          <p><b className="bid-volume">Bid</b> = sellers hitting the bid</p>
          <p><b className="ask-volume">Ask</b> = buyers lifting the ask</p>
          <p><b>Net Δ</b> = Ask volume − Bid volume</p>
          <p className="footprint-warning">Highlight = one side is at least {IMBALANCE_MULTIPLE}× the average of nearby traded levels. Large displayed volume is not proof of absorption or a reversal.</p>
        </section>
      </aside>
    </div> : <div className="footprint-empty">
      <Activity size={18} />
      <strong>{feedMode === 'error' ? 'Trade data is unavailable' : 'Collecting live trade-by-price data'}</strong>
      <span>{tradeHistoryMessage ?? (feedMode === 'error' ? 'Check the trade feed status above and reconnect the market stream.' : 'Real clusters will appear as aggregate trades arrive. No candle-volume estimate is substituted.')}</span>
    </div>}

    <footer className="footprint-footer">
      <span><i className={feedFresh ? 'is-live' : ''} /> {feedFresh ? 'PUBLIC BINANCE AGGTRADES' : feedLabel(feedMode)}</span>
      <span>Highlight: ≥ {IMBALANCE_MULTIPLE}× nearby average</span>
      <span>Rows: {actualTickGrouping ?? 'auto'} tick{actualTickGrouping === 1 ? '' : 's'} · {availableBars}/{bars.length} candles with prints</span>
      <span className="footprint-disclaimer">{tradeHistoryMessage ?? (tradeHistoryStatus === 'loading'
        ? 'Loading recent Binance aggTrades. Uncaptured levels remain blank; no OHLC volume is substituted.'
        : tradeHistoryStatus === 'complete'
          ? 'Trade-by-price values come from Binance aggTrades; displayed candles use captured prints only.'
          : tradeHistoryStatus === 'partial'
            ? 'Historical aggTrade backfill is partial; only received prints are shown.'
            : 'Historical trade data is unavailable; no candle-volume estimate is substituted.')}</span>
    </footer>
  </section>;
}
