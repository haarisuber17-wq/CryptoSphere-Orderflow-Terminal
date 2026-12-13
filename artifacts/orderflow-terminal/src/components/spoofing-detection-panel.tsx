import { useMemo, useState } from 'react';
import type { DepthBookChange, Trade, TradeFeedMode } from '@/hooks/use-binance-market';
import { useSpoofingDetection, type SpoofingSideFilter } from '@/hooks/use-spoofing-detection';

type SpoofingDetectionPanelProps = {
  symbol: string;
  depthChanges: DepthBookChange[];
  trades: Trade[];
  feedMode: TradeFeedMode;
};

function compact(value: number) {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(2)}K`;
  return value.toFixed(2);
}

function formatPrice(value: number) {
  return value.toLocaleString('en-US', { maximumFractionDigits: value >= 1_000 ? 2 : 7 });
}

function formatTime(value: number) {
  return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

const FEED_LABELS: Record<TradeFeedMode, string> = {
  waiting: 'WAITING FOR FLOW',
  websocket: 'WS LIVE',
  'rest-fallback': 'REST BACKUP · LAGGED',
  error: 'TRADE FEED ERROR',
};

export default function SpoofingDetectionPanel({ symbol, depthChanges, trades, feedMode }: SpoofingDetectionPanelProps) {
  const [minimumNotional, setMinimumNotional] = useState(1_000_000);
  const [windowMs, setWindowMs] = useState(2_000);
  const [minimumCancelRatio, setMinimumCancelRatio] = useState(0.95);
  const [side, setSide] = useState<SpoofingSideFilter>('all');
  const { signals, now } = useSpoofingDetection({
    symbol,
    depthChanges,
    trades,
    feedMode,
    minimumNotional,
    windowMs,
    minimumCancelRatio,
  });

  const visibleSignals = useMemo(
    () => signals.filter((signal) => side === 'all' || signal.side === side).slice(0, 24),
    [signals, side],
  );
  const recentSignals = signals.filter((signal) => now - signal.time <= 60_000);
  const pulledNotional = recentSignals.reduce((total, signal) => total + signal.pulledNotional, 0);
  const averageCancelRatio = recentSignals.length
    ? recentSignals.reduce((total, signal) => total + signal.cancelRatio, 0) / recentSignals.length
    : null;

  return (
    <div className="spoofing-detection-panel">
      <div className="spoofing-intro">
        <div>
          <strong>{symbol} <span>·</span> L2 LIQUIDITY SURVEILLANCE</strong>
          <small>FLAG LARGE LEVEL ADDS THAT DISAPPEAR QUICKLY WITH LITTLE MATCHED EXECUTION</small>
        </div>
        <span className={`spoofing-feed-badge ${feedMode}`}><i /> {FEED_LABELS[feedMode]}</span>
      </div>

      <div className="spoofing-method-note">
        <strong>HEURISTIC SIGNAL · NOT PROOF OF INTENT</strong>
        <span>Public depth is aggregated and has no order IDs. This tracks rapid liquidity pulls; it cannot confirm who placed or cancelled an order.</span>
      </div>

      <div className="spoofing-controls">
        <label>
          <span>MIN ADDED NOTIONAL</span>
          <select value={minimumNotional} onChange={(event) => setMinimumNotional(Number(event.currentTarget.value))} aria-label="Spoofing detection minimum notional">
            <option value={100_000}>100K USDT</option>
            <option value={250_000}>250K USDT</option>
            <option value={500_000}>500K USDT</option>
            <option value={1_000_000}>1M USDT</option>
            <option value={2_500_000}>2.5M USDT</option>
          </select>
        </label>
        <label>
          <span>ADD → PULL WINDOW</span>
          <select value={windowMs} onChange={(event) => setWindowMs(Number(event.currentTarget.value))} aria-label="Spoofing detection time window">
            <option value={1_000}>1 SEC</option>
            <option value={2_000}>2 SEC</option>
            <option value={5_000}>5 SEC</option>
            <option value={10_000}>10 SEC</option>
          </select>
        </label>
        <label>
          <span>MIN CANCEL SHARE</span>
          <select value={minimumCancelRatio} onChange={(event) => setMinimumCancelRatio(Number(event.currentTarget.value))} aria-label="Spoofing detection cancellation ratio">
            <option value={0.8}>80%</option>
            <option value={0.9}>90%</option>
            <option value={0.95}>95%</option>
          </select>
        </label>
        <label>
          <span>BOOK SIDE</span>
          <select value={side} onChange={(event) => setSide(event.currentTarget.value as SpoofingSideFilter)} aria-label="Spoofing detection side">
            <option value="all">BIDS + ASKS</option>
            <option value="bid">BIDS</option>
            <option value="ask">ASKS</option>
          </select>
        </label>
      </div>

      <div className="spoofing-stats">
        <div><span>FLAGS · LAST 60S</span><strong>{recentSignals.length}</strong></div>
        <div><span>SUSPECTED PULL · 60S</span><strong>{compact(pulledNotional)} <i>USDT</i></strong></div>
        <div><span>AVG CANCEL SHARE</span><strong>{averageCancelRatio == null ? '—' : `${(averageCancelRatio * 100).toFixed(0)}%`}</strong></div>
        <div><span>DEPTH CHANGES BUFFERED</span><strong>{depthChanges.length.toLocaleString()}</strong></div>
      </div>

      <div className="spoofing-signal-table">
        <div className="spoofing-table-heading">
          <strong>SUSPECTED RAPID LIQUIDITY PULLS</strong>
          <span>{visibleSignals.length} shown · execution matching is approximate</span>
        </div>
        <div className="spoofing-table-scroll">
          <div className="spoofing-row spoofing-table-head"><span>SIDE / PRICE</span><span>PULLED</span><span>MATCHED</span><span>CANCEL</span><span>AGE</span><span>TRADE FEED</span></div>
          {visibleSignals.length ? visibleSignals.map((signal) => (
            <div className="spoofing-row spoofing-signal-row" key={signal.id}>
              <span className="spoofing-level"><b className={signal.side}>{signal.side.toUpperCase()}</b><strong>{formatPrice(signal.price)}</strong></span>
              <strong className="spoofing-pulled">{compact(signal.pulledNotional)} <small>USDT</small></strong>
              <span>{compact(signal.executedNotional)} <small>USDT</small></span>
              <strong className={signal.cancelRatio >= 0.9 ? 'high-cancel' : ''}>{(signal.cancelRatio * 100).toFixed(0)}%</strong>
              <span>{(signal.durationMs / 1_000).toFixed(1)}s</span>
              <span className={signal.feedMode === 'rest-fallback' ? 'lagged-feed' : ''}>{signal.feedMode === 'rest-fallback' ? 'REST · LAGGED' : signal.feedMode === 'websocket' ? 'WS' : 'DEGRADED'}</span>
            </div>
          )) : (
            <div className="spoofing-empty">
              <strong>NO QUALIFYING PULLS DETECTED</strong>
              <span>Large additions must be followed by a fast size reduction with little matched trade volume.</span>
            </div>
          )}
        </div>
      </div>

      <div className="spoofing-footnote">
        <strong>DATA LIMITATION</strong>
        <span>{feedMode === 'rest-fallback' ? 'Trade prints are on REST backup and may be delayed, lowering confidence. ' : ''}A pull can be legitimate cancellation or an unobserved fill; treat flags as review prompts, not trading instructions.</span>
      </div>
    </div>
  );
}