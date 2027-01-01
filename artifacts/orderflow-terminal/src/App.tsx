import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Route, Router as WouterRouter, Switch } from "wouter";
import {
  Activity,
  ArrowDownUp,
  BarChart3,
  BellRing,
  BookOpen,
  ChevronDown,
  CircleHelp,
  Crosshair,
  Expand,
  Flame,
  Grid2X2,
  LayoutPanelLeft,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Sun,
  Target,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import AbsorptionVisualizer from "@/components/absorption-visualizer";
import AbsorptionShieldOverlay from "@/components/absorption-shield-overlay";
import AuctionDesk from "@/components/auction-desk";
import DomVisualizer from "@/components/dom-visualizer";
import {
  TradeSetupCard,
  TrapToTriggerOverlay,
} from "@/components/trap-to-trigger";
import ExecutionFlowPanel from "@/components/execution-flow-panel";
import FootprintClusterChart from "@/components/footprint-cluster-chart";
import { IcebergRadar } from "@/components/iceberg-radar";
import LimitBoxAlertControl from "@/components/LimitBoxAlertControl";
import LiquidationAnalytics from "@/components/liquidation-analytics";
import MarketProfilePanel from "@/components/market-profile-panel";
import MarketRegimeDetector from "@/components/market-regime-detector";
import MultiTimeframeBias from "@/components/multi-timeframe-bias";
import MoveRadar from "@/components/move-radar";
import OpenInterestScreener from "@/components/open-interest-screener";
import PriceScaleOverlay from "@/components/price-scale-overlay";
import PoiLiveRead from "@/components/poi-live-read";
import PoiDepthLimitBadgesOverlay from "@/components/poi-depth-limit-badges";
import SpoofingDetectionPanel from "@/components/spoofing-detection-panel";
import VolumeProfile3D from "@/components/volume-profile-3d";
import OrderflowConfluencePanel from "@/orderflow/OrderflowConfluencePanel";
import OrderflowStatusBadge from "@/orderflow/OrderflowStatusBadge";
import OrderflowTelemetryPanels from "@/orderflow/OrderflowTelemetryPanels";
import { buildOrderflowSnapshot } from "@/orderflow/telemetryAdapter";
import { evaluateOrderflowSignal } from "@/orderflow/tierEngine";
import { routeSignal } from "@/orderflow/riskRouter";
import { useOrderflowTelemetry } from "@/orderflow/useOrderflowTelemetry";
import type { EvaluatedSignal } from "@/orderflow/types";
import type { IcebergAlert } from "@/hooks/use-iceberg-engine";
import {
  buildActiveAbsorptionPois,
  useAbsorptionShield,
} from "@/hooks/useAbsorptionShield";
import {
  useBinanceMarket,
  useMarketPulse,
  useOpenInterest,
  usePerpetualSymbols,
  type AggressiveTradeFlow,
  type Candle,
  type ContractType,
  type DepthLevel,
  type LevelExecution,
  type Liquidation,
  type MarketStatus,
  type SymbolInfo,
  type Trade,
  type TradeFeedMode,
} from "@/hooks/use-binance-market";
import { usePerpetualBias } from "@/hooks/use-perpetual-bias";
import { detectTrapToTriggerSetup } from "@/lib/trapToTrigger";
import { evaluateSetupConfluence } from "@/lib/setupConfluence";
import type { LimitBoxValues } from "@/types/limitBoxAlerts";
import {
  analyzeAbsorption,
  buildSwingLiquidity,
  buildVolumeProfile,
  buildVwapBands,
  detectFlowEvents,
  stackedImbalance,
  type AbsorptionZone,
  type FlowEvent,
  type SwingLiquidity,
} from "@/utils/orderflow";
import { analyzeSwingOrderFlow } from "@/utils/swing-orderflow";
import PatternAlertPopup from "@/components/alerts/PatternAlertPopup";
import {
  normalizeTimeframe,
  useDivergenceAlerts,
} from "@/hooks/useDivergenceAlerts";

const timeframes = [
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "6h",
  "12h",
  "1d",
  "3d",
  "1w",
  "1M",
];
const fmt = (value: number | null | undefined, digits = 2) =>
  value == null || !Number.isFinite(value)
    ? "—"
    : value.toLocaleString("en-US", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
const compact = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value)
    ? "—"
    : value >= 1e9
      ? `${(value / 1e9).toFixed(2)}B`
      : value >= 1e6
        ? `${(value / 1e6).toFixed(2)}M`
        : value >= 1e3
          ? `${(value / 1e3).toFixed(2)}K`
          : value.toFixed(2);

function Tip({ children }: { children: string }) {
  return (
    <span className="tip" title={children}>
      <CircleHelp size={12} />
    </span>
  );
}

function Panel({
  title,
  hint,
  children,
  className = "",
  id,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={`panel ${className}`}>
      <div className="panel-head">
        <div className="panel-title">
          {title}
          {hint && <Tip>{hint}</Tip>}
        </div>
        {children && <span className="panel-rule" />}
      </div>
      {children}
    </section>
  );
}

function StatusPill({
  status,
  onReconnect,
}: {
  status: MarketStatus;
  onReconnect: () => void;
}) {
  const label =
    status === "connected"
      ? "LIVE"
      : status === "connecting"
        ? "CONNECTING"
        : status === "paused"
          ? "PAUSED"
          : status === "error"
            ? "ERROR"
            : "DISCONNECTED";
  return (
    <button
      className={`status-pill ${status}`}
      onClick={onReconnect}
      data-testid="button-reconnect"
      title="Reconnect public market streams"
    >
      <span className="status-dot" />
      {label}
      <span className="status-divider" />
      <RotateCcw size={12} />
    </button>
  );
}

function FeedLatency({
  latencyMs,
  status,
}: {
  latencyMs: number | null;
  status: MarketStatus;
}) {
  const unavailable = status !== "connected" || latencyMs == null;
  const level = unavailable
    ? "unavailable"
    : latencyMs <= 50
      ? "low"
      : latencyMs <= 150
        ? "medium"
        : "high";
  const value = unavailable
    ? "—"
    : `~${Math.round(latencyMs).toLocaleString("en-US")} ms`;
  return (
    <span
      className={`feed-latency ${level}`}
      data-testid="feed-latency"
      title="Approximate Binance event-to-browser delay, corrected using Binance server time. Actual network latency depends on your connection and location."
    >
      <span>LATENCY</span>
      <strong>{value}</strong>
    </span>
  );
}

function StreamHealth({
  status,
  lastMessageAt,
}: {
  status: MarketStatus;
  lastMessageAt: number | null;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const ageMs = lastMessageAt == null ? null : Math.max(0, now - lastMessageAt);
  const stale = status === "connected" && (ageMs == null || ageMs > 5_000);
  const label =
    status === "paused"
      ? "feed paused"
      : stale
        ? "data stale"
        : ageMs == null
          ? "awaiting stream"
          : `updated ${Math.max(0, Math.round(ageMs / 1_000))}s ago`;
  return (
    <span
      className={`stream-health ${stale ? "stale" : ""}`}
      title="Public stream freshness. A stale feed should not be used for time-sensitive decisions."
    >
      <i />
      {label}
    </span>
  );
}

function SymbolPicker({
  symbol,
  symbols,
  favorites,
  contractType,
  onSelect,
  onFavorite,
}: {
  symbol: string;
  symbols: ReturnType<typeof usePerpetualSymbols>["symbols"];
  favorites: string[];
  contractType: ContractType;
  onSelect: (symbol: string) => void;
  onFavorite: (symbol: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const filtered = useMemo(
    () =>
      symbols
        .filter((item) => item.symbol.includes(query.toUpperCase()))
        .slice(0, 14),
    [symbols, query],
  );
  const topVolume = symbols.slice(0, 4);
  const favoriteSymbols = favorites
    .map((item) => symbols.find((candidate) => candidate.symbol === item))
    .filter((item): item is (typeof symbols)[number] => Boolean(item))
    .slice(0, 4);
  const shortcut = (item: string) => (
    <button
      key={item}
      className={item === symbol ? "active" : ""}
      onClick={() => {
        onSelect(item);
        setOpen(false);
      }}
      data-testid={`button-symbol-${item}`}
    >
      {item.replace("USDT", "")}
    </button>
  );
  const quoteLabel = contractType === "usdt-m" ? "USDT-M" : "COIN-M";
  return (
    <div className="symbol-picker">
      <button
        className="symbol-button"
        onClick={() => setOpen((value) => !value)}
        data-testid="button-symbol-picker"
      >
        <span className="symbol-mark">B</span>
        <span>
          <strong>{symbol}</strong>
          <small>{quoteLabel} Perpetual</small>
        </span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="symbol-popover">
          <div className="search-wrap">
            <Search size={14} />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Search ${quoteLabel} perpetuals`}
              data-testid="input-symbol-search"
            />
            <button
              onClick={() => setOpen(false)}
              data-testid="button-close-symbol-picker"
            >
              <X size={13} />
            </button>
          </div>
          {favoriteSymbols.length > 0 && (
            <div className="shortcut-block">
              <span>FAVORITES</span>
              <div className="shortcut-row">
                {favoriteSymbols.map((item) => shortcut(item.symbol))}
              </div>
            </div>
          )}
          <div className="shortcut-block">
            <span>TOP VOLUME</span>
            <div className="shortcut-row">
              {topVolume.length ? (
                topVolume.map((item) => shortcut(item.symbol))
              ) : (
                <span className="empty-small">Waiting for Binance pairs</span>
              )}
            </div>
          </div>
          <div className="symbol-list">
            {filtered.length ? (
              filtered.map((item) => (
                <div className="symbol-row" key={item.symbol}>
                  <button
                    onClick={() => {
                      onSelect(item.symbol);
                      setOpen(false);
                    }}
                    data-testid={`button-select-symbol-${item.symbol}`}
                  >
                    <strong>{item.baseAsset}</strong>
                    <span>/ {item.quoteAsset}</span>
                  </button>
                  <button
                    className={`star ${favorites.includes(item.symbol) ? "selected" : ""}`}
                    onClick={() => onFavorite(item.symbol)}
                    data-testid={`button-favorite-${item.symbol}`}
                  >
                    <Star
                      size={13}
                      fill={
                        favorites.includes(item.symbol)
                          ? "currentColor"
                          : "none"
                      }
                    />
                  </button>
                </div>
              ))
            ) : (
              <div className="empty-small">
                {symbols.length
                  ? "No perpetual matches"
                  : "Loading Binance symbols…"}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

type ScreenSort = "volume" | "spike" | "gainers" | "losers" | "pressure";

function VolumeScreener({
  symbols,
  selected,
  onSelect,
}: {
  symbols: SymbolInfo[];
  selected: string;
  onSelect: (symbol: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const [sort, setSort] = useState<ScreenSort>("volume");
  const [query, setQuery] = useState("");
  const ranked = useMemo(() => {
    const search = query.trim().toUpperCase();
    const next = symbols.filter(
      (item) =>
        !search ||
        item.symbol.includes(search) ||
        item.baseAsset.includes(search) ||
        item.quoteAsset.includes(search),
    );
    if (sort === "gainers") return next.sort((a, b) => b.change - a.change);
    if (sort === "losers") return next.sort((a, b) => a.change - b.change);
    if (sort === "pressure")
      return next.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
    if (sort === "spike")
      return next.sort((a, b) => b.volumeSpike - a.volumeSpike);
    return next.sort((a, b) => b.volume - a.volume);
  }, [query, sort, symbols]);

  return (
    <section className={`screener ${open ? "is-open" : ""}`}>
      <div className="screener-bar">
        <div className="screener-title">
          <ArrowDownUp size={13} />
          <span>MARKET SCREENER</span>
          <small>
            {symbols.length
              ? `${symbols.length} perpetuals`
              : "Loading markets…"}
          </small>
        </div>
        <label className="screener-search">
          <Search size={12} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search pair"
            aria-label="Search perpetual markets"
          />
        </label>
        <div className="screener-tabs">
          {(
            ["volume", "gainers", "losers", "spike", "pressure"] as ScreenSort[]
          ).map((item) => (
            <button
              key={item}
              title={
                item === "spike"
                  ? "24-hour quote volume compared with the median listed market"
                  : undefined
              }
              className={sort === item ? "active" : ""}
              onClick={() => {
                setSort(item);
                setOpen(true);
              }}
            >
              {item === "volume"
                ? "VOLUME"
                : item === "spike"
                  ? "REL VOL"
                  : item === "gainers"
                    ? "GAINERS"
                    : item === "losers"
                      ? "LOSERS"
                      : "PRESSURE"}
            </button>
          ))}
        </div>
        <button
          className="screener-toggle"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "CLOSE" : "OPEN"}{" "}
          <ChevronDown size={12} className={open ? "rotated" : ""} />
        </button>
      </div>
      {open && (
        <div className="screener-list">
          <div className="screener-columns">
            <span>#</span>
            <span>PERPETUAL</span>
            <span>LAST PRICE</span>
            <span>{sort === "spike" ? "VS MEDIAN" : "24H CHANGE"}</span>
            <span>24H QUOTE VOL</span>
            <span />
          </div>
          <div className="screener-grid">
            {ranked.map((item, index) => (
              <button
                key={item.symbol}
                className={`screener-row ${selected === item.symbol ? "selected" : ""}`}
                onClick={() => onSelect(item.symbol)}
                data-testid={`button-screener-${item.symbol}`}
                title={`Select ${item.symbol}`}
              >
                <span className="screener-rank">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="screener-pair">
                  <strong>{item.baseAsset}</strong>
                  <small>/{item.quoteAsset}</small>
                </span>
                <span className="screener-price">
                  {fmt(item.lastPrice, item.lastPrice > 1000 ? 2 : 4)}
                </span>
                <span
                  className={`screener-change ${item.change >= 0 ? "green" : "red"}`}
                >
                  {sort === "spike"
                    ? `${item.volumeSpike.toFixed(1)}×`
                    : `${item.change >= 0 ? "+" : ""}${item.change.toFixed(2)}%`}
                </span>
                <span className="screener-volume">{compact(item.volume)}</span>
                {item.change >= 0 ? (
                  <TrendingUp size={13} />
                ) : (
                  <TrendingDown size={13} />
                )}
              </button>
            ))}
            {!ranked.length && (
              <div className="screener-empty">
                {symbols.length
                  ? "No matching perpetual markets"
                  : "Waiting for Binance perpetual markets…"}
              </div>
            )}
          </div>
          <div className="screener-footer">
            Showing {ranked.length} of {symbols.length} markets · sorted by{" "}
            {sort === "volume"
              ? "24h quote volume"
              : sort === "spike"
                ? "relative 24h volume"
                : sort === "gainers"
                  ? "24h gain"
                  : sort === "losers"
                    ? "24h loss"
                    : "absolute 24h change"}
          </div>
        </div>
      )}
    </section>
  );
}

const MemoVolumeScreener = memo(VolumeScreener);
const MemoOpenInterestScreener = memo(OpenInterestScreener);
const MemoMoveRadar = memo(MoveRadar);

function TopBar({
  symbol,
  setSymbol,
  interval,
  setInterval,
  favorites,
  onFavorite,
  symbols,
  contractType,
  setContractType,
  status,
  lastMessageAt,
  latencyMs,
  onReconnect,
  paused,
  onPause,
  compactMode,
  onCompact,
  secondaryOpen,
  onSecondary,
  onLiquidation,
  focusLayout,
  onToggleLayout,
}: {
  symbol: string;
  setSymbol: (value: string) => void;
  interval: string;
  setInterval: (value: string) => void;
  favorites: string[];
  onFavorite: (value: string) => void;
  symbols: ReturnType<typeof usePerpetualSymbols>["symbols"];
  contractType: ContractType;
  setContractType: (value: ContractType) => void;
  status: MarketStatus;
  lastMessageAt: number | null;
  latencyMs: number | null;
  onReconnect: () => void;
  paused: boolean;
  onPause: () => void;
  compactMode: boolean;
  onCompact: () => void;
  secondaryOpen: boolean;
  onSecondary: () => void;
  onLiquidation: () => void;
  focusLayout: boolean;
  onToggleLayout: () => void;
}) {
  return (
    <>
      <header className="topbar">
        <div className="brand">
          <div className="brand-orb" aria-hidden="true">
            <span className="brand-orb-core" />
            <span className="brand-orb-ring brand-orb-ring-a" />
            <span className="brand-orb-ring brand-orb-ring-b" />
          </div>
          <div className="brand-copy">
            <strong>CryptoSphere</strong>
            <small>OrdeFlow Terminal</small>
            <small className="brand-market">
              BINANCE / {contractType.toUpperCase()}
            </small>
          </div>
        </div>
        <div className="top-divider" />
        <div className="contract-switch" aria-label="Contract type">
          <button
            className={contractType === "usdt-m" ? "active" : ""}
            onClick={() => setContractType("usdt-m")}
            data-testid="button-contract-usdt"
          >
            USDT-M
          </button>
          <button
            className={contractType === "coin-m" ? "active coin" : ""}
            onClick={() => setContractType("coin-m")}
            data-testid="button-contract-coin"
          >
            COIN-M
          </button>
        </div>
        <SymbolPicker
          {...{
            symbol,
            symbols,
            favorites,
            contractType,
            onSelect: setSymbol,
            onFavorite,
          }}
        />
        <div className="control-group timeframes">
          {timeframes.map((item) => (
            <button
              key={item}
              className={interval === item ? "active" : ""}
              onClick={() => setInterval(item)}
              data-testid={`button-timeframe-${item}`}
            >
              {item}
            </button>
          ))}
        </div>
        <div className="top-actions">
          <button
            className="icon-button"
            onClick={onCompact}
            title="Toggle compact layout"
            data-testid="button-layout-toggle"
          >
            {compactMode ? (
              <LayoutPanelLeft size={15} />
            ) : (
              <Grid2X2 size={15} />
            )}
          </button>
          <button
            className={`icon-button focus-layout-toggle ${focusLayout ? "is-active" : ""}`}
            onClick={onToggleLayout}
            title="Open the separate next-generation workspace preview"
            aria-pressed={focusLayout}
            data-testid="button-focus-layout"
          >
            <LayoutPanelLeft size={15} />
            <span>NEW UI</span>
          </button>
          <button
            className={`icon-button ${secondaryOpen ? "is-active" : ""}`}
            onClick={onSecondary}
            title="Show secondary analysis surfaces"
            aria-expanded={secondaryOpen}
            data-testid="button-secondary-surfaces"
          >
            <SlidersHorizontal size={15} />
          </button>
          <button
            className="icon-button liq-quick-open"
            onClick={onLiquidation}
            title="Open Liquidation Heatmap"
            data-testid="button-open-liquidation"
          >
            <Flame size={14} />
            <span>LIQ</span>
          </button>
          <button
            className={`feed-button ${paused ? "is-paused" : ""}`}
            onClick={onPause}
            data-testid="button-pause-feed"
          >
            {paused ? <Play size={13} /> : <Pause size={13} />}
            {paused ? "Resume" : "Pause feed"}
          </button>
          <FeedLatency latencyMs={latencyMs} status={status} />
          <StatusPill status={status} onReconnect={onReconnect} />
        </div>
      </header>
      <div className="ticker-strip">
        <div className="ticker-label">
          <Activity size={13} /> LIVE BINANCE FEED
        </div>
        <div className="ticker-copy">
          Aggressive flow, liquidity & execution pressure <span>•</span> select
          LIQ for liquidation heatmap
        </div>
        <div className="ticker-right">
          <span className="live-bar" /> stream interval 100ms{" "}
          <StreamHealth status={status} lastMessageAt={lastMessageAt} />
          <span className="ticker-time">
            {new Date().toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}{" "}
            UTC
          </span>
        </div>
      </div>
    </>
  );
}

function FocusedBiasPanel({
  symbol,
  rows,
  error,
}: {
  symbol: string;
  rows: ReturnType<typeof usePerpetualBias>["rows"];
  error: string | null;
}) {
  const frames = ["1D", "4H", "1H", "15m", "5m"] as const;
  const byTimeframe = new Map(
    rows
      .filter((row) => row.symbol === symbol)
      .map((row) => [row.timeframe, row.direction]),
  );
  return (
    <section
      className="focus-panel focus-bias"
      aria-label={`${symbol} multi-timeframe bias`}
    >
      <header className="focus-panel-title">
        <span>MULTI-TIMEFRAME BIAS</span>
        <small>
          {rows.some((row) => row.symbol === symbol) ? "LOCAL" : "WAIT"}
        </small>
      </header>
      {error && (
        <p className="focus-panel-error" role="status">
          {error}
        </p>
      )}
      {frames.map((timeframe) => {
        const direction = byTimeframe.get(timeframe);
        const tone =
          direction === "BULLISH"
            ? "up"
            : direction === "BEARISH"
              ? "down"
              : "neutral";
        return (
          <div className="focus-bias-row" key={timeframe}>
            <span>{timeframe}</span>
            <strong className={tone}>{direction ?? "WAITING"}</strong>
          </div>
        );
      })}
      <small className="focus-panel-note">
        Closed-candle bias · browser-local · public data
      </small>
    </section>
  );
}

function TerminalOverview({
  expanded,
  onToggle,
  onExplore,
}: {
  expanded: boolean;
  onToggle: () => void;
  onExplore: () => void;
}) {
  if (!expanded) {
    return (
      <button
        className="terminal-overview-collapsed"
        onClick={onToggle}
        aria-expanded={false}
      >
        <Activity size={13} />
        <span>TERMINAL OVERVIEW</span>
        <small>Show platform guide</small>
        <ChevronDown size={13} />
      </button>
    );
  }

  return (
    <section
      className="terminal-overview"
      aria-labelledby="terminal-overview-title"
    >
      <div className="terminal-overview-top">
        <div className="terminal-overview-copy">
          <div className="terminal-overview-kicker">
            <span /> BINANCE FUTURES · LIVE MARKET ANALYSIS
          </div>
          <h1 id="terminal-overview-title">
            Understand the market before you trade.
          </h1>
          <p>
            CryptoSphere Orderflow Terminal brings price action, order flow,
            liquidity and risk context into one crypto futures workspace. Use
            these views to research conditions and plan your own decisions—not
            to receive guaranteed trade signals or execute orders.
          </p>
          <div className="terminal-overview-actions">
            <button onClick={onExplore}>
              <BarChart3 size={13} /> EXPLORE THE LIVE CHART{" "}
              <ArrowDownUp size={12} />
            </button>
            <span>
              <ShieldCheck size={12} /> PUBLIC DATA · ANALYSIS ONLY
            </span>
          </div>
        </div>
        <div className="terminal-overview-focus">
          <div className="terminal-overview-focus-icon">
            <Target size={17} />
          </div>
          <div>
            <strong>ONE MARKET. MULTIPLE LENSES.</strong>
            <span>
              Compare structure, aggressive trading, resting liquidity and risk
              before deciding whether a setup fits your plan.
            </span>
          </div>
        </div>
      </div>
      <div className="terminal-overview-features">
        <article>
          <span className="terminal-feature-icon price">
            <BarChart3 size={13} />
          </span>
          <div>
            <strong>PRICE & STRUCTURE</strong>
            <p>Candles, VWAP, volume and market profiles, regime context.</p>
          </div>
        </article>
        <article>
          <span className="terminal-feature-icon flow">
            <Activity size={13} />
          </span>
          <div>
            <strong>ORDER FLOW</strong>
            <p>
              Taker trades, pressure and direction balance, synthetic bars and
              price-level aggregates.
            </p>
          </div>
        </article>
        <article>
          <span className="terminal-feature-icon liquidity">
            <ArrowDownUp size={13} />
          </span>
          <div>
            <strong>LIQUIDITY & EVENTS</strong>
            <p>
              Order book, heatmap, walls, absorption, iceberg estimates,
              liquidations and suspected rapid-pull alerts.
            </p>
          </div>
        </article>
        <article>
          <span className="terminal-feature-icon risk">
            <ShieldCheck size={13} />
          </span>
          <div>
            <strong>TRADE PREPARATION</strong>
            <p>
              Screeners, session context and a risk calculator for reviewing
              size, entry, stop and target.
            </p>
          </div>
        </article>
      </div>
      <div className="terminal-overview-bottom">
        <span>
          <BookOpen size={12} /> Profiles and surveillance flags are estimates;
          public depth does not reveal individual order intent.
        </span>
        <button onClick={onToggle} aria-expanded={true}>
          COLLAPSE OVERVIEW <ChevronDown size={12} />
        </button>
      </div>
    </section>
  );
}

function ModuleRail() {
  const modules = [
    {
      key: "price-action",
      number: "01",
      title: "Primary Price Action",
      detail: "OHLC / VWAP / walls",
    },
    {
      key: "flow-pressure",
      number: "02",
      title: "Cumulative Price Pressure",
      detail: "OHLC flow / delta",
    },
    {
      key: "flow-direction",
      number: "03",
      title: "Candle Direction Balance",
      detail: "buyer vs seller attack",
    },
    {
      key: "market-profile",
      number: "04",
      title: "Market Profile",
      detail: "TPO / Composite / Dynamic",
    },
    {
      key: "execution-flow-lab",
      number: "05",
      title: "Execution Flow Lab",
      detail: "Filters / Synthetic / Orders",
    },
    {
      key: "spoofing-detection",
      number: "06",
      title: "Spoofing Detection",
      detail: "rapid liquidity pulls",
    },
    {
      key: "liquidity-heatmap",
      number: "07",
      title: "Liquidity Heatmap",
      detail: "resting order depth",
    },
    {
      key: "recent-tape",
      number: "08",
      title: "Trade Tape",
      detail: "aggressive executions",
    },
    {
      key: "absorption-visualizer",
      number: "09",
      title: "Absorption Visualizer",
      detail: "traps / price refusal",
    },
    {
      key: "dom-liquidity",
      number: "10",
      title: "DOM Liquidity Walls",
      detail: "passive POI absorption",
    },
    {
      key: "iceberg-radar",
      number: "11",
      title: "Iceberg Liquidity Radar",
      detail: "hidden institutional flow",
    },
    {
      key: "liquidation-analytics",
      number: "12",
      title: "Liquidation Heatmap",
      detail: "exchange force orders / CVD",
    },
    {
      key: "auction-desk",
      number: "13",
      title: "Auction Desk",
      detail: "market profile / simulated bids",
    },
  ];
  const focusModule = (key: string) =>
    document
      .getElementById(key)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  return (
    <nav className="module-rail" aria-label="Terminal modules">
      <div className="module-rail-label">MODULES</div>
      {modules.map((module, index) => (
        <button
          key={module.key}
          className={`module-item ${index < 3 ? "primary" : ""}`}
          onClick={() => focusModule(module.key)}
          data-testid={`button-module-${module.key}`}
        >
          <span className="module-number">{module.number}</span>
          <span className="module-copy">
            <strong>{module.title}</strong>
            <small>{module.detail}</small>
          </span>
          <i className="module-live">LIVE</i>
        </button>
      ))}
    </nav>
  );
}

const MemoModuleRail = memo(ModuleRail);

function Overview({
  symbol,
  price,
  change,
  quoteVolume,
  bids,
  asks,
  candles,
  status,
  onReconnect,
}: {
  symbol: string;
  price: number | null;
  change: number | null;
  quoteVolume: number | null;
  bids: DepthLevel[];
  asks: DepthLevel[];
  candles: Candle[];
  status: MarketStatus;
  onReconnect: () => void;
}) {
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const spread = bestAsk != null && bestBid != null ? bestAsk - bestBid : null;
  const last = candles[candles.length - 1];
  const range = last ? last.high - last.low : null;
  const totalBuy = candles
    .slice(-20)
    .reduce((sum, item) => sum + item.buyVolume, 0);
  const totalSell = candles
    .slice(-20)
    .reduce((sum, item) => sum + item.sellVolume, 0);
  const bias =
    totalBuy + totalSell
      ? ((totalBuy - totalSell) / (totalBuy + totalSell)) * 100
      : null;
  return (
    <div className="overview">
      <div className="price-block">
        <span className="eyebrow">{symbol} · LAST TRADE</span>
        <div className="last-price" data-testid="text-last-price">
          {fmt(price, price && price > 1000 ? 2 : 4)}
        </div>
        <div
          className={`change ${change != null && change >= 0 ? "positive" : "negative"}`}
        >
          {change == null ? "—" : `${change >= 0 ? "+" : ""}${fmt(change)}%`}{" "}
          <span>24h change</span>
        </div>
      </div>
      <div className="metric">
        <span>
          24H VOLUME{" "}
          <Tip>
            Quote volume traded on Binance Futures over the last 24 hours.
          </Tip>
        </span>
        <strong>
          {compact(quoteVolume)} <em>USDT</em>
        </strong>
        <small>rolling session</small>
      </div>
      <div className="metric">
        <span>
          BEST BID{" "}
          <Tip>
            Highest visible resting buy price from the live depth stream.
          </Tip>
        </span>
        <strong className="green">{fmt(bestBid, 2)}</strong>
        <small>top of book</small>
      </div>
      <div className="metric">
        <span>
          BEST ASK{" "}
          <Tip>
            Lowest visible resting sell price from the live depth stream.
          </Tip>
        </span>
        <strong className="red">{fmt(bestAsk, 2)}</strong>
        <small>top of book</small>
      </div>
      <div className="metric">
        <span>
          SPREAD <Tip>The distance between the best ask and best bid.</Tip>
        </span>
        <strong>{spread == null ? "—" : spread.toFixed(2)}</strong>
        <small>
          {price
            ? `${((spread! / price) * 100).toFixed(3)}% of price`
            : "waiting"}
        </small>
      </div>
      <div className="metric">
        <span>
          FLOW BIAS{" "}
          <Tip>
            Buy volume minus sell volume divided by total volume across the last
            20 loaded candles.
          </Tip>
        </span>
        <strong className={bias == null ? "" : bias >= 0 ? "green" : "red"}>
          {bias == null ? "—" : `${bias >= 0 ? "+" : ""}${bias.toFixed(1)}%`}
        </strong>
        <small>last 20 candles</small>
      </div>
      <div className="metric status-metric">
        <span>FEED STATUS</span>
        <strong className={`status-text ${status}`}>{status}</strong>
        <button onClick={onReconnect} data-testid="button-overview-reconnect">
          Reconnect stream
        </button>
      </div>
      <div className="range-note">
        {range ? (
          <>
            <BarChart3 size={14} /> Current candle range <b>{fmt(range, 2)}</b>
          </>
        ) : (
          "Waiting for candle data"
        )}
      </div>
    </div>
  );
}

function MarketPulseBar({
  openInterest,
  fundingRate,
  markPrice,
  nextFundingTime,
  imbalance,
}: ReturnType<typeof useMarketPulse> & {
  imbalance: { bidStack: number; askStack: number; active: boolean };
}) {
  const funding =
    fundingRate == null
      ? "—"
      : `${fundingRate >= 0 ? "+" : ""}${(fundingRate * 100).toFixed(4)}%`;
  const fundingTone =
    fundingRate == null ? "" : fundingRate >= 0 ? "red" : "green";
  const countdown = nextFundingTime
    ? `${Math.max(0, Math.round(((nextFundingTime - Date.now()) / 3_600_000) * 10) / 10)}h`
    : "—";
  const imbalanceLabel = imbalance.active
    ? imbalance.bidStack >= imbalance.askStack
      ? "BUY STACK"
      : "SELL STACK"
    : "BALANCED";
  return (
    <div className="pulse-bar">
      <div className="pulse-label">
        <Crosshair size={13} />
        <span>LIVE DERIVATIVES PULSE</span>
      </div>
      <div className="pulse-metric">
        <span>OPEN INTEREST</span>
        <strong>{compact(openInterest)}</strong>
        <small>contracts</small>
      </div>
      <div className="pulse-metric">
        <span>FUNDING RATE</span>
        <strong className={fundingTone}>{funding}</strong>
        <small>next settlement {countdown}</small>
      </div>
      <div className="pulse-metric">
        <span>MARK PRICE</span>
        <strong>{fmt(markPrice, markPrice && markPrice > 1000 ? 2 : 4)}</strong>
        <small>premium index</small>
      </div>
      <div className="pulse-metric">
        <span>STACKED IMBALANCE</span>
        <strong
          className={
            imbalance.active
              ? imbalance.bidStack >= imbalance.askStack
                ? "green"
                : "red"
              : ""
          }
        >
          {imbalanceLabel}
        </strong>
        <small>
          {Math.max(imbalance.bidStack, imbalance.askStack)} levels ≥ 300%
        </small>
      </div>
      <div className="pulse-status">
        <i /> Binance Futures public metrics refresh every 15s
      </div>
    </div>
  );
}

type RiskLevels = {
  entry: number | null;
  stop: number | null;
  target: number | null;
};
type ChartScale = "linear" | "log";
type IndicatorKey =
  | "icebergOrders"
  | "sessionVwap"
  | "liquidityWalls"
  | "poc"
  | "volumeProfile"
  | "absorptionZones";
type IndicatorVisibility = Record<IndicatorKey, boolean>;
type OverlayLabel = {
  key: string;
  x: number;
  y: number;
  text: string;
  tone: "bull" | "bear" | "amber" | "cyan";
  priority: number;
  width: number;
  rail?: boolean;
  kind?: "absorption" | "wall" | "contact";
  anchorX?: number;
  anchorY?: number;
};
type ChartRectangle = {
  id: number;
  startBar: number;
  endBar: number;
  startPrice: number;
  endPrice: number;
  borderColor: string;
  borderWidth: number;
  borderStyle: "solid" | "dashed" | "dotted";
  fillColor: string;
  fillOpacity: number;
  middleColor: string;
  middleWidth: number;
  middleStyle: "solid" | "dashed" | "dotted";
  showMiddle: boolean;
  extendLeft: boolean;
  extendRight: boolean;
};
type ChartDrawingConfig = {
  enabled: boolean;
  visibleStart: number;
  visibleEnd: number;
  width: number;
  height: number;
  pad: { l: number; r: number; t: number; b: number };
  min: number;
  max: number;
  span: number;
  xStep: number;
  candleCount: number;
};
type DrawingDrag = {
  pointerId: number;
  startX: number;
  startY: number;
  startBar: number;
  startPrice: number;
  rectangle: ChartRectangle;
  mode: "draw" | "move" | "resize";
  handle?: string;
};

function useChartDrawingTools(
  config: ChartDrawingConfig,
  symbol: string,
  interval: string,
) {
  const [drawingTool, setDrawingTool] = useState<"cursor" | "rectangle">(
    "cursor",
  );
  const [rectangles, setRectangles] = useState<ChartRectangle[]>([]);
  const [draft, setDraft] = useState<ChartRectangle | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const configRef = useRef(config);
  const toolRef = useRef(drawingTool);
  const rectanglesRef = useRef(rectangles);
  const draftRef = useRef(draft);
  const selectedIdRef = useRef(selectedId);
  const settingsOpenRef = useRef(settingsOpen);
  const dragRef = useRef<DrawingDrag | null>(null);
  const nextIdRef = useRef(0);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const settingsPanelRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<SVGGElement | null>(null);
  configRef.current = config;
  toolRef.current = drawingTool;
  rectanglesRef.current = rectangles;
  draftRef.current = draft;
  selectedIdRef.current = selectedId;
  settingsOpenRef.current = settingsOpen;

  useEffect(() => {
    setRectangles([]);
    setDraft(null);
    setSelectedId(null);
    setSettingsOpen(false);
    toolRef.current = "cursor";
    setDrawingTool("cursor");
  }, [symbol, interval]);

  useEffect(() => {
    if (!config.enabled) return undefined;
    const surface = document.querySelector<HTMLElement>(".chart-surface");
    const svg = surface?.querySelector<SVGSVGElement>(".candle-svg");
    if (!surface || !svg) return undefined;

    const toolbar = document.createElement("div");
    toolbar.className = "chart-drawing-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Chart drawing tools");
    const cursorButton = document.createElement("button");
    cursorButton.type = "button";
    cursorButton.className = "chart-drawing-tool";
    cursorButton.title = "Cursor / pan";
    cursorButton.setAttribute("aria-label", "Cursor and pan");
    cursorButton.innerHTML =
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m5 3 14 10-7 1-3 7L5 3Z"/></svg>';
    cursorButton.dataset.tool = "cursor";
    const rectangleButton = document.createElement("button");
    rectangleButton.type = "button";
    rectangleButton.className = "chart-drawing-tool";
    rectangleButton.title = "Rectangle";
    rectangleButton.setAttribute("aria-label", "Rectangle drawing tool");
    rectangleButton.innerHTML =
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="14" rx="1"/><path d="M4 12h16"/></svg>';
    rectangleButton.dataset.tool = "rectangle";
    const settingsButton = document.createElement("button");
    settingsButton.type = "button";
    settingsButton.className = "chart-drawing-tool";
    settingsButton.title = "Rectangle settings";
    settingsButton.setAttribute("aria-label", "Rectangle settings");
    settingsButton.setAttribute("aria-expanded", "false");
    settingsButton.hidden = true;
    settingsButton.innerHTML =
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.7 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.7-1l-1.7.7-1.4-2.4 1.4-1.1a8 8 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.7-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.7 1l1.7-.7 1.4 2.4-1.4 1.1a8 8 0 0 1 0 2Z" transform="translate(-1 -1) scale(.96)"/></svg>';
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "chart-drawing-tool danger";
    deleteButton.title = "Delete selected rectangle";
    deleteButton.setAttribute("aria-label", "Delete selected rectangle");
    deleteButton.hidden = true;
    deleteButton.innerHTML =
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"/></svg>';
    const settingsPanel = document.createElement("div");
    settingsPanel.className = "chart-drawing-settings";
    settingsPanel.setAttribute("role", "group");
    settingsPanel.setAttribute("aria-label", "Rectangle properties");
    settingsPanel.innerHTML =
      '<div class="chart-drawing-settings-head"><strong>RECTANGLE SETTINGS</strong><small>STYLE · COORDINATES</small></div><div class="chart-drawing-settings-grid"><label>Border color<input type="color" data-setting="borderColor"></label><label>Fill color<input type="color" data-setting="fillColor"></label><label>Border width<select data-setting="borderWidth"><option value="1">1 px</option><option value="2">2 px</option><option value="3">3 px</option><option value="4">4 px</option></select></label><label>Border style<select data-setting="borderStyle"><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></label><label class="chart-drawing-range">Fill opacity <output data-opacity-output></output><input type="range" min="0" max="100" step="1" data-setting="fillOpacity"></label><label class="chart-drawing-check"><input type="checkbox" data-setting="showMiddle"> Show middle line</label><label>Middle line color<input type="color" data-setting="middleColor"></label><label>Middle line width<select data-setting="middleWidth"><option value="1">1 px</option><option value="2">2 px</option><option value="3">3 px</option></select></label><label>Middle line style<select data-setting="middleStyle"><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></label><label class="chart-drawing-check"><input type="checkbox" data-setting="extendLeft"> Extend left</label><label class="chart-drawing-check"><input type="checkbox" data-setting="extendRight"> Extend right</label><label>Left bar<input type="number" step="0.1" data-setting="startBar"></label><label>Right bar<input type="number" step="0.1" data-setting="endBar"></label><label>Top price<input type="number" step="any" data-setting="startPrice"></label><label>Bottom price<input type="number" step="any" data-setting="endPrice"></label></div>';
    toolbar.append(
      cursorButton,
      rectangleButton,
      settingsButton,
      deleteButton,
      settingsPanel,
    );
    surface.append(toolbar);

    const overlay = document.createElementNS("http://www.w3.org/2000/svg", "g");
    overlay.setAttribute("class", "user-drawing-layer");
    svg.append(overlay);
    toolbarRef.current = toolbar;
    settingsPanelRef.current = settingsPanel;
    overlayRef.current = overlay;

    const pointFromEvent = (event: PointerEvent) => {
      const current = configRef.current;
      const bounds = svg.getBoundingClientRect();
      const rawX =
        ((event.clientX - bounds.left) / bounds.width) * current.width;
      const rawY =
        ((event.clientY - bounds.top) / bounds.height) * current.height;
      const x = Math.max(
        current.pad.l,
        Math.min(current.width - current.pad.r, rawX),
      );
      const y = Math.max(
        current.pad.t,
        Math.min(current.height - current.pad.b, rawY),
      );
      return {
        x,
        y,
        bar: current.visibleStart + (x - current.pad.l) / current.xStep - 0.5,
        price:
          current.max -
          ((y - current.pad.t) /
            (current.height - current.pad.t - current.pad.b)) *
            current.span,
      };
    };
    const consume = (event: PointerEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onPointerDown = (event: PointerEvent) => {
      const eventTarget = event.target instanceof Element ? event.target : null;
      const shapeTarget = eventTarget?.closest("[data-user-drawing]");
      if (shapeTarget && toolRef.current === "cursor") {
        consume(event);
        const id = Number(shapeTarget.getAttribute("data-user-drawing"));
        const rectangle = rectanglesRef.current.find((item) => item.id === id);
        if (!rectangle) return;
        const point = pointFromEvent(event);
        const handle =
          eventTarget
            ?.closest("[data-user-handle]")
            ?.getAttribute("data-user-handle") ?? undefined;
        dragRef.current = {
          pointerId: event.pointerId,
          startX: point.x,
          startY: point.y,
          startBar: point.bar,
          startPrice: point.price,
          rectangle,
          mode: handle ? "resize" : "move",
          handle,
        };
        svg.setPointerCapture(event.pointerId);
        setSelectedId(id);
        selectedIdRef.current = id;
        setSettingsOpen(false);
        settingsOpenRef.current = false;
        draftRef.current = rectangle;
        setDraft(rectangle);
        return;
      }
      if (toolRef.current !== "rectangle") return;
      const current = configRef.current;
      const point = pointFromEvent(event);
      if (
        point.x <= current.pad.l ||
        point.x >= current.width - current.pad.r ||
        point.y <= current.pad.t ||
        point.y >= current.height - current.pad.b
      )
        return;
      consume(event);
      const rectangle: ChartRectangle = {
        id: nextIdRef.current++,
        startBar: point.bar,
        endBar: point.bar,
        startPrice: point.price,
        endPrice: point.price,
        borderColor: "#60a5fa",
        borderWidth: 1,
        borderStyle: "solid",
        fillColor: "#3b82f6",
        fillOpacity: 12,
        middleColor: "#93c5fd",
        middleWidth: 1,
        middleStyle: "solid",
        showMiddle: false,
        extendLeft: false,
        extendRight: false,
      };
      dragRef.current = {
        pointerId: event.pointerId,
        startX: point.x,
        startY: point.y,
        startBar: point.bar,
        startPrice: point.price,
        rectangle,
        mode: "draw",
      };
      svg.setPointerCapture(event.pointerId);
      setSelectedId(null);
      selectedIdRef.current = null;
      setSettingsOpen(false);
      settingsOpenRef.current = false;
      draftRef.current = rectangle;
      setDraft(rectangle);
    };
    const onPointerMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      consume(event);
      const point = pointFromEvent(event);
      let rectangle = drag.rectangle;
      if (drag.mode === "draw") {
        rectangle = { ...rectangle, endBar: point.bar, endPrice: point.price };
      } else if (drag.mode === "move") {
        const barDelta = point.bar - drag.startBar;
        const priceDelta = point.price - drag.startPrice;
        rectangle = {
          ...rectangle,
          startBar: drag.rectangle.startBar + barDelta,
          endBar: drag.rectangle.endBar + barDelta,
          startPrice: drag.rectangle.startPrice + priceDelta,
          endPrice: drag.rectangle.endPrice + priceDelta,
        };
      } else {
        const minimumPriceGap = Math.max(
          configRef.current.span * 0.0001,
          Number.EPSILON,
        );
        rectangle = { ...rectangle };
        if (drag.handle?.includes("w"))
          rectangle.startBar = Math.min(point.bar, rectangle.endBar - 0.25);
        if (drag.handle?.includes("e"))
          rectangle.endBar = Math.max(point.bar, rectangle.startBar + 0.25);
        if (drag.handle?.includes("n"))
          rectangle.startPrice = Math.max(
            point.price,
            rectangle.endPrice + minimumPriceGap,
          );
        if (drag.handle?.includes("s"))
          rectangle.endPrice = Math.min(
            point.price,
            rectangle.startPrice - minimumPriceGap,
          );
      }
      draftRef.current = rectangle;
      setDraft(rectangle);
    };
    const onPointerUp = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      consume(event);
      const point = pointFromEvent(event);
      let rectangle = draftRef.current ?? drag.rectangle;
      if (drag.mode === "draw") {
        rectangle = {
          ...rectangle,
          startBar: Math.min(rectangle.startBar, point.bar),
          endBar: Math.max(rectangle.startBar, point.bar),
          startPrice: Math.max(rectangle.startPrice, point.price),
          endPrice: Math.min(rectangle.startPrice, point.price),
        };
        if (
          Math.abs(point.x - drag.startX) >= 4 &&
          Math.abs(point.y - drag.startY) >= 4
        ) {
          setRectangles((current) => [...current, rectangle]);
          setSelectedId(rectangle.id);
          selectedIdRef.current = rectangle.id;
          setDrawingTool("cursor");
          toolRef.current = "cursor";
        }
      } else {
        if (drag.mode === "move") {
          const barDelta = point.bar - drag.startBar;
          const priceDelta = point.price - drag.startPrice;
          rectangle = {
            ...drag.rectangle,
            startBar: drag.rectangle.startBar + barDelta,
            endBar: drag.rectangle.endBar + barDelta,
            startPrice: drag.rectangle.startPrice + priceDelta,
            endPrice: drag.rectangle.endPrice + priceDelta,
          };
        } else {
          rectangle = { ...drag.rectangle };
          const minimumPriceGap = Math.max(
            configRef.current.span * 0.0001,
            Number.EPSILON,
          );
          if (drag.handle?.includes("w"))
            rectangle.startBar = Math.min(point.bar, rectangle.endBar - 0.25);
          if (drag.handle?.includes("e"))
            rectangle.endBar = Math.max(point.bar, rectangle.startBar + 0.25);
          if (drag.handle?.includes("n"))
            rectangle.startPrice = Math.max(
              point.price,
              rectangle.endPrice + minimumPriceGap,
            );
          if (drag.handle?.includes("s"))
            rectangle.endPrice = Math.min(
              point.price,
              rectangle.startPrice - minimumPriceGap,
            );
        }
        setRectangles((current) =>
          current.map((item) => (item.id === rectangle.id ? rectangle : item)),
        );
      }
      dragRef.current = null;
      draftRef.current = null;
      setDraft(null);
    };
    const onPointerCancel = () => {
      dragRef.current = null;
      draftRef.current = null;
      setDraft(null);
    };
    const selectCursor = () => {
      toolRef.current = "cursor";
      setDrawingTool("cursor");
    };
    const selectRectangle = () => {
      toolRef.current = "rectangle";
      setDrawingTool("rectangle");
    };
    const toggleSettings = () => setSettingsOpen((open) => !open);
    const deleteSelected = () => {
      const id = selectedIdRef.current;
      if (id == null) return;
      setRectangles((current) =>
        current.filter((rectangle) => rectangle.id !== id),
      );
      setSelectedId(null);
      selectedIdRef.current = null;
      setSettingsOpen(false);
      settingsOpenRef.current = false;
    };
    const updateSetting = (event: Event) => {
      const control = event.target;
      if (
        !(control instanceof HTMLInputElement) &&
        !(control instanceof HTMLSelectElement)
      )
        return;
      const key = control.dataset.setting;
      const id = selectedIdRef.current;
      if (!key || id == null) return;
      const value =
        control instanceof HTMLInputElement && control.type === "checkbox"
          ? control.checked
          : control instanceof HTMLInputElement && control.type === "color"
            ? control.value
            : control.value !== "" && Number.isFinite(Number(control.value))
              ? Number(control.value)
              : control.value;
      if (
        typeof value === "string" &&
        control instanceof HTMLInputElement &&
        control.type === "number" &&
        value === ""
      )
        return;
      setRectangles((current) =>
        current.map((rectangle) => {
          if (rectangle.id !== id) return rectangle;
          if (key === "startBar" || key === "endBar") {
            const nextBar = Math.max(
              0,
              Math.min(configRef.current.candleCount - 1, Number(value)),
            );
            const startBar = key === "startBar" ? nextBar : rectangle.startBar;
            const endBar = key === "endBar" ? nextBar : rectangle.endBar;
            return {
              ...rectangle,
              startBar: Math.min(startBar, endBar),
              endBar: Math.max(startBar, endBar),
            };
          }
          if (key === "startPrice" || key === "endPrice") {
            const nextPrice = Number(value);
            const startPrice =
              key === "startPrice" ? nextPrice : rectangle.startPrice;
            const endPrice =
              key === "endPrice" ? nextPrice : rectangle.endPrice;
            return {
              ...rectangle,
              startPrice: Math.max(startPrice, endPrice),
              endPrice: Math.min(startPrice, endPrice),
            };
          }
          return { ...rectangle, [key]: value };
        }),
      );
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSettingsOpen(false);
        if (toolRef.current === "rectangle") selectCursor();
        return;
      }
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest('input, select, textarea, [contenteditable="true"]')
      )
        return;
      deleteSelected();
    };
    cursorButton.addEventListener("click", selectCursor);
    rectangleButton.addEventListener("click", selectRectangle);
    settingsButton.addEventListener("click", toggleSettings);
    deleteButton.addEventListener("click", deleteSelected);
    settingsPanel.addEventListener("input", updateSetting);
    settingsPanel.addEventListener("change", updateSetting);
    document.addEventListener("keydown", onKeyDown);
    svg.addEventListener("pointerdown", onPointerDown, true);
    svg.addEventListener("pointermove", onPointerMove, true);
    svg.addEventListener("pointerup", onPointerUp, true);
    svg.addEventListener("pointercancel", onPointerCancel, true);

    return () => {
      cursorButton.removeEventListener("click", selectCursor);
      rectangleButton.removeEventListener("click", selectRectangle);
      settingsButton.removeEventListener("click", toggleSettings);
      deleteButton.removeEventListener("click", deleteSelected);
      settingsPanel.removeEventListener("input", updateSetting);
      settingsPanel.removeEventListener("change", updateSetting);
      document.removeEventListener("keydown", onKeyDown);
      svg.removeEventListener("pointerdown", onPointerDown, true);
      svg.removeEventListener("pointermove", onPointerMove, true);
      svg.removeEventListener("pointerup", onPointerUp, true);
      svg.removeEventListener("pointercancel", onPointerCancel, true);
      toolbar.remove();
      overlay.remove();
      toolbarRef.current = null;
      settingsPanelRef.current = null;
      overlayRef.current = null;
    };
  }, [config.enabled]);

  useEffect(() => {
    const layer = overlayRef.current;
    if (!layer) return;
    const current = configRef.current;
    const items = draft
      ? [...rectangles.filter((item) => item.id !== draft.id), draft]
      : rectangles;
    const selected = items.find((item) => item.id === selectedId) ?? null;
    layer.replaceChildren();
    items.forEach((item) => {
      const firstBar = Math.min(item.startBar, item.endBar);
      const lastBar = Math.max(item.startBar, item.endBar);
      if (
        (!item.extendLeft && lastBar < current.visibleStart) ||
        (!item.extendRight && firstBar >= current.visibleEnd)
      )
        return;
      const firstX =
        current.pad.l + (firstBar - current.visibleStart + 0.5) * current.xStep;
      const lastX =
        current.pad.l + (lastBar - current.visibleStart + 0.5) * current.xStep;
      const left = item.extendLeft
        ? current.pad.l
        : Math.max(current.pad.l, firstX);
      const right = item.extendRight
        ? current.width - current.pad.r
        : Math.min(current.width - current.pad.r, lastX);
      if (right <= left) return;
      const firstY =
        current.pad.t +
        ((current.max - item.startPrice) / current.span) *
          (current.height - current.pad.t - current.pad.b);
      const lastY =
        current.pad.t +
        ((current.max - item.endPrice) / current.span) *
          (current.height - current.pad.t - current.pad.b);
      if (
        Math.max(firstY, lastY) < current.pad.t ||
        Math.min(firstY, lastY) > current.height - current.pad.b
      )
        return;
      const top = Math.max(current.pad.t, Math.min(firstY, lastY));
      const bottom = Math.min(
        current.height - current.pad.b,
        Math.max(firstY, lastY),
      );
      const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
      group.setAttribute(
        "class",
        `user-drawing-rectangle${selectedId === item.id ? " selected" : ""}`,
      );
      group.setAttribute("data-user-drawing", String(item.id));
      group.setAttribute("pointer-events", "all");
      group.setAttribute("tabindex", "0");
      group.setAttribute("role", "button");
      group.setAttribute(
        "aria-label",
        `Rectangle, left bar ${item.startBar.toFixed(1)}, right bar ${item.endBar.toFixed(1)}, top ${item.startPrice}, bottom ${item.endPrice}`,
      );
      const rectangle = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "rect",
      );
      rectangle.setAttribute("x", String(left));
      rectangle.setAttribute("y", String(top));
      rectangle.setAttribute("width", String(Math.max(1, right - left)));
      rectangle.setAttribute("height", String(Math.max(1, bottom - top)));
      rectangle.setAttribute("class", "user-drawing-rectangle-body");
      rectangle.setAttribute("stroke", item.borderColor);
      rectangle.setAttribute("stroke-width", String(item.borderWidth));
      rectangle.setAttribute("fill", item.fillColor);
      rectangle.setAttribute("fill-opacity", String(item.fillOpacity / 100));
      rectangle.setAttribute(
        "stroke-dasharray",
        item.borderStyle === "dashed"
          ? "6 4"
          : item.borderStyle === "dotted"
            ? "1 4"
            : "none",
      );
      group.append(rectangle);
      if (item.showMiddle) {
        const middle = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "line",
        );
        middle.setAttribute("x1", String(left));
        middle.setAttribute("x2", String(right));
        middle.setAttribute("y1", String((top + bottom) / 2));
        middle.setAttribute("y2", String((top + bottom) / 2));
        middle.setAttribute("class", "user-drawing-rectangle-middle");
        middle.setAttribute("stroke", item.middleColor);
        middle.setAttribute("stroke-width", String(item.middleWidth));
        middle.setAttribute(
          "stroke-dasharray",
          item.middleStyle === "dashed"
            ? "6 4"
            : item.middleStyle === "dotted"
              ? "1 4"
              : "none",
        );
        group.append(middle);
      }
      if (selectedId === item.id) {
        const handles: Array<[string, number, number]> = [
          ["nw", left, top],
          ["n", (left + right) / 2, top],
          ["ne", right, top],
          ["e", right, (top + bottom) / 2],
          ["se", right, bottom],
          ["s", (left + right) / 2, bottom],
          ["sw", left, bottom],
          ["w", left, (top + bottom) / 2],
        ];
        handles.forEach(([position, x, y]) => {
          const handle = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "circle",
          );
          handle.setAttribute("cx", String(x));
          handle.setAttribute("cy", String(y));
          handle.setAttribute("r", "4");
          handle.setAttribute("class", "user-drawing-handle");
          handle.setAttribute("data-user-handle", position);
          group.append(handle);
        });
      }
      layer.append(group);
    });
    toolbarRef.current
      ?.querySelectorAll<HTMLButtonElement>(".chart-drawing-tool")
      .forEach((button) => {
        const active = button.dataset.tool === drawingTool;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
    const selectedRectangle = selected ? { ...selected } : null;
    const settingsButton = toolbarRef.current?.querySelector<HTMLButtonElement>(
      '[aria-label="Rectangle settings"]',
    );
    const deleteButton = toolbarRef.current?.querySelector<HTMLButtonElement>(
      '[aria-label="Delete selected rectangle"]',
    );
    if (settingsButton) {
      settingsButton.hidden = !selectedRectangle;
      settingsButton.classList.toggle(
        "active",
        Boolean(selectedRectangle && settingsOpen),
      );
      settingsButton.setAttribute(
        "aria-expanded",
        String(Boolean(selectedRectangle && settingsOpen)),
      );
    }
    if (deleteButton) deleteButton.hidden = !selectedRectangle;
    const panel = settingsPanelRef.current;
    if (panel) {
      panel.style.display =
        selectedRectangle && settingsOpen ? "block" : "none";
      if (selectedRectangle) {
        const values: Record<string, string | number | boolean> =
          selectedRectangle;
        panel
          .querySelectorAll<HTMLInputElement | HTMLSelectElement>(
            "[data-setting]",
          )
          .forEach((control) => {
            if (document.activeElement === control) return;
            const value = values[control.dataset.setting ?? ""];
            if (
              control instanceof HTMLInputElement &&
              control.type === "checkbox"
            )
              control.checked = value === true;
            else if (value != null) control.value = String(value);
          });
        const opacityOutput = panel.querySelector<HTMLOutputElement>(
          "[data-opacity-output]",
        );
        if (opacityOutput)
          opacityOutput.value = `${selectedRectangle.fillOpacity}%`;
        panel
          .querySelectorAll<HTMLInputElement>(
            '[data-setting="startBar"], [data-setting="endBar"]',
          )
          .forEach((input) => {
            input.max = String(Math.max(0, current.candleCount - 1));
          });
      }
    }
  }, [
    drawingTool,
    rectangles,
    draft,
    selectedId,
    settingsOpen,
    config.enabled,
    config.visibleStart,
    config.visibleEnd,
    config.width,
    config.height,
    config.pad.l,
    config.pad.r,
    config.pad.t,
    config.pad.b,
    config.min,
    config.max,
    config.span,
    config.xStep,
  ]);
}

const defaultIndicatorVisibility: IndicatorVisibility = {
  icebergOrders: true,
  sessionVwap: true,
  liquidityWalls: true,
  poc: true,
  volumeProfile: true,
  absorptionZones: true,
};

const indicatorItems: Array<{
  key: IndicatorKey;
  label: string;
  short: string;
  tone: "bull" | "bear" | "amber" | "cyan";
}> = [
  {
    key: "icebergOrders",
    label: "Iceberg Orders",
    short: "ICEBERG",
    tone: "cyan",
  },
  { key: "sessionVwap", label: "Session VWAP", short: "VWAP", tone: "amber" },
  {
    key: "liquidityWalls",
    label: "Liquidity Walls / DOM Walls",
    short: "DOM WALLS",
    tone: "cyan",
  },
  { key: "poc", label: "POC", short: "POC", tone: "amber" },
  {
    key: "volumeProfile",
    label: "Volume Profile",
    short: "PROFILE",
    tone: "cyan",
  },
  {
    key: "absorptionZones",
    label: "Absorption Zones",
    short: "ABSORPTION",
    tone: "bear",
  },
];

function IndicatorControlPanel({
  visibility,
  onChange,
}: {
  visibility: IndicatorVisibility;
  onChange: (key: IndicatorKey) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const soloAbsorption = () => {
    indicatorItems.forEach(({ key }) => {
      if (key !== "absorptionZones" && visibility[key]) onChange(key);
    });
    if (!visibility.absorptionZones) onChange("absorptionZones");
  };
  return (
    <section
      className={`indicator-controls${expanded ? " expanded" : ""}`}
      aria-label="Chart indicator controls"
    >
      <div className="indicator-controls-head">
        <button
          className="indicator-controls-toggle"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          aria-controls="indicator-control-list"
        >
          <SlidersHorizontal size={13} />
          <span>INDICATORS</span>
          <small>
            {indicatorItems.filter(({ key }) => visibility[key]).length}/
            {indicatorItems.length} ON
          </small>
          <ChevronDown size={13} className={expanded ? "rotated" : ""} />
        </button>
        <button
          className="solo-absorption"
          onClick={soloAbsorption}
          aria-label="Solo Absorption: turn off every indicator except Absorption Zones"
        >
          SOLO ABSORPTION
        </button>
      </div>
      {expanded && (
        <div className="indicator-control-list" id="indicator-control-list">
          {indicatorItems.map(({ key, label, short, tone }) => {
            const on = visibility[key];
            return (
              <button
                key={key}
                className={`indicator-switch ${on ? "on" : "off"} ${tone}`}
                role="switch"
                aria-checked={on}
                onClick={() => onChange(key)}
                data-testid={`switch-indicator-${key}`}
              >
                <span className="indicator-switch-copy">
                  <i />
                  {label}
                  <small>{short}</small>
                </span>
                <span className="switch-state">{on ? "ON" : "OFF"}</span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

function RiskCalculator({
  price,
  levels,
  onChange,
}: {
  price: number | null;
  levels: RiskLevels;
  onChange: (levels: RiskLevels) => void;
}) {
  const [side, setSide] = useState<"long" | "short">("long");
  const [balance, setBalance] = useState(1_000);
  const [riskPct, setRiskPct] = useState(1);
  const [feeBps, setFeeBps] = useState(4);
  const [slippageBps, setSlippageBps] = useState(2);
  const [leverage, setLeverage] = useState(5);
  const entry = levels.entry == null ? "" : String(levels.entry);
  const stop = levels.stop == null ? "" : String(levels.stop);
  const target = levels.target == null ? "" : String(levels.target);
  const entryValue = levels.entry ?? price ?? 0;
  const stopValue = levels.stop ?? 0;
  const targetValue = levels.target ?? 0;
  const risk = Math.abs(entryValue - stopValue);
  const reward = Math.abs(targetValue - entryValue);
  const ratio = risk > 0 && reward > 0 ? reward / risk : null;
  const validDirection =
    side === "long"
      ? stopValue < entryValue && targetValue > entryValue
      : stopValue > entryValue && targetValue < entryValue;
  const riskBudget = Math.max(0, (balance * riskPct) / 100);
  const roundTripCostPerUnit =
    entryValue * ((feeBps + slippageBps) / 10_000) * 2;
  const riskPerUnit = risk + roundTripCostPerUnit;
  const quantity =
    validDirection && riskPerUnit > 0 ? riskBudget / riskPerUnit : null;
  const notional = quantity == null ? null : quantity * entryValue;
  const margin = notional == null ? null : notional / Math.max(1, leverage);
  const estimatedLiquidation =
    validDirection && entryValue > 0
      ? side === "long"
        ? entryValue * (1 - 1 / Math.max(1, leverage) + 0.004)
        : entryValue * (1 + 1 / Math.max(1, leverage) - 0.004)
      : null;
  const setupReady =
    levels.entry != null &&
    levels.stop != null &&
    levels.target != null &&
    validDirection &&
    ratio != null &&
    ratio >= 1;
  const update = (key: keyof RiskLevels, value: string) =>
    onChange({ ...levels, [key]: value === "" ? null : Number(value) });
  const updateNumber = (
    setter: (value: number) => void,
    value: string,
    minimum = 0,
  ) => setter(Math.max(minimum, Number(value) || 0));
  return (
    <Panel
      title="RISK / EXECUTION PLAN"
      hint="Planning tool only. It sizes a hypothetical position from your stated account risk and includes a rough fee/slippage allowance. It does not place orders or know your exchange margin mode."
    >
      <div className="risk-tool">
        <div className="risk-plan-head">
          <div>
            <span className="risk-kicker">STEP 1 · DEFINE THE TRADE</span>
            <strong>
              {setupReady ? "PLAN READY FOR REVIEW" : "COMPLETE THE PLAN"}
            </strong>
          </div>
          <div
            className="risk-side-toggle"
            role="group"
            aria-label="Trade direction"
          >
            <button
              className={side === "long" ? "active long" : ""}
              onClick={() => setSide("long")}
            >
              LONG
            </button>
            <button
              className={side === "short" ? "active short" : ""}
              onClick={() => setSide("short")}
            >
              SHORT
            </button>
          </div>
        </div>
        <div className="risk-input">
          <label>
            ENTRY
            <input
              value={entry}
              onChange={(event) => update("entry", event.target.value)}
              inputMode="decimal"
              placeholder={price ? fmt(price, 2) : "Price"}
            />
          </label>
          <label>
            STOP LOSS
            <input
              value={stop}
              onChange={(event) => update("stop", event.target.value)}
              inputMode="decimal"
              placeholder={side === "long" ? "Below entry" : "Above entry"}
            />
          </label>
          <label>
            TAKE PROFIT
            <input
              value={target}
              onChange={(event) => update("target", event.target.value)}
              inputMode="decimal"
              placeholder={side === "long" ? "Above entry" : "Below entry"}
            />
          </label>
        </div>
        {levels.entry != null &&
          levels.stop != null &&
          levels.target != null &&
          !validDirection && (
            <div className="risk-warning" role="status">
              For a {side}, stop and target must be on the expected side of
              entry.
            </div>
          )}
        <div className="risk-settings">
          <label>
            ACCOUNT USDT
            <input
              value={balance}
              onChange={(event) => updateNumber(setBalance, event.target.value)}
              inputMode="decimal"
            />
          </label>
          <label>
            RISK / TRADE %
            <input
              value={riskPct}
              onChange={(event) =>
                updateNumber(setRiskPct, event.target.value, 0.1)
              }
              inputMode="decimal"
            />
          </label>
          <label>
            LEVERAGE
            <input
              value={leverage}
              onChange={(event) =>
                updateNumber(setLeverage, event.target.value, 1)
              }
              inputMode="numeric"
            />
          </label>
          <label>
            FEE BPS / SIDE
            <input
              value={feeBps}
              onChange={(event) => updateNumber(setFeeBps, event.target.value)}
              inputMode="decimal"
            />
          </label>
          <label>
            SLIPPAGE BPS / SIDE
            <input
              value={slippageBps}
              onChange={(event) =>
                updateNumber(setSlippageBps, event.target.value)
              }
              inputMode="decimal"
            />
          </label>
        </div>
        <div className="risk-metrics">
          <div>
            <span>PLANNED R:R</span>
            <strong className={ratio != null && ratio >= 1 ? "green" : "amber"}>
              {ratio == null ? "—" : `1 : ${ratio.toFixed(2)}`}
            </strong>
          </div>
          <div>
            <span>POSITION SIZE</span>
            <strong>
              {quantity == null ? "—" : `${quantity.toFixed(5)} QTY`}
            </strong>
          </div>
          <div>
            <span>NOTIONAL</span>
            <strong>{compact(notional)} USDT</strong>
          </div>
          <div>
            <span>MAX LOSS</span>
            <strong className="red">
              {riskBudget ? `−${fmt(riskBudget, 2)} USDT` : "—"}
            </strong>
          </div>
          <div>
            <span>EST. MARGIN</span>
            <strong>{compact(margin)} USDT</strong>
          </div>
          <div>
            <span>ROUGH LIQ. LEVEL</span>
            <strong className="muted">{fmt(estimatedLiquidation, 2)}</strong>
          </div>
        </div>
        <div className="risk-result">
          <ShieldCheck size={16} />
          <div>
            <span>EXIT DISCIPLINE</span>
            <strong>
              {setupReady
                ? "STOP · TARGET · SIZE DEFINED"
                : "STOP FIRST · THEN SIZE"}
            </strong>
          </div>
          <small>
            {ratio != null
              ? ratio >= 2
                ? "≥ 1:2 reward target"
                : "below 1:2 — review before entry"
              : "levels and direction required"}
          </small>
        </div>
        <div className="risk-footnote">
          Sizing is hypothetical and rounded. Fees/slippage are estimates;
          liquidation is not an exchange quote. Never treat a public-data proxy
          as execution confirmation.
        </div>
      </div>
    </Panel>
  );
}

function ChartNavigation({
  candles,
  visibleCount,
  onVisibleCount,
  windowEnd,
  onWindowEnd,
}: {
  candles: Candle[];
  visibleCount: number;
  onVisibleCount: (value: number) => void;
  windowEnd: number;
  onWindowEnd: (value: number) => void;
}) {
  const maxEnd = candles.length;
  const canBack = windowEnd > visibleCount;
  const canForward = windowEnd < maxEnd;
  return (
    <div className="chart-navigation">
      <span>
        <Crosshair size={12} /> SYNCED HISTORY{" "}
        <b>
          {Math.min(visibleCount, candles.length)} / {candles.length || "—"}
        </b>
      </span>
      <div>
        <button
          disabled={!canBack}
          onClick={() =>
            onWindowEnd(Math.max(visibleCount, windowEnd - visibleCount))
          }
        >
          ← older
        </button>
        <button onClick={() => onVisibleCount(Math.max(30, visibleCount - 20))}>
          −
        </button>
        <button
          onClick={() => onVisibleCount(Math.min(1000, visibleCount + 20))}
        >
          +
        </button>
        <button
          disabled={!canForward}
          onClick={() =>
            onWindowEnd(Math.min(maxEnd, windowEnd + visibleCount))
          }
        >
          newer →
        </button>
        <button onClick={() => onWindowEnd(maxEnd)}>LATEST</button>
      </div>
    </div>
  );
}

function SwingLiquidityOverlay({
  zones,
  min,
  max,
  pad,
  height,
  width,
  y,
}: {
  zones: SwingLiquidity[];
  min: number;
  max: number;
  pad: { l: number; r: number; t: number; b: number };
  height: number;
  width: number;
  y: (value: number) => number;
}) {
  const span = max - min || 1;
  return (
    <>
      {zones.map((zone) => {
        if (zone.zonePrice < min || zone.zonePrice > max) return null;
        const band = Math.max(span * 0.006, zone.zonePrice * 0.00018);
        const top = y(zone.zonePrice + band);
        const bottom = y(zone.zonePrice - band);
        const tone = zone.side === "bid" ? "bid" : "ask";
        const title = `${zone.swingType === "high" ? "Swing high" : "Swing low"} · ${zone.side === "bid" ? "bid" : "ask"} liquidity ${compact(zone.totalNotional)} USDT · ${zone.levelCount} levels · ${zone.distancePct.toFixed(2)}% from swing`;
        return (
          <g
            key={`swing-liquidity-${zone.side}-${zone.swingTime}`}
            className={`swing-liquidity ${tone}`}
          >
            <title>{title}</title>
            <rect
              x={pad.l}
              y={Math.min(top, bottom)}
              width={width - pad.l - pad.r}
              height={Math.max(3, Math.abs(bottom - top))}
              className="swing-liquidity-zone"
            />
            <line
              x1={pad.l}
              x2={width - pad.r}
              y1={y(zone.zonePrice)}
              y2={y(zone.zonePrice)}
              className="swing-liquidity-line"
            />
            <text
              x={pad.l + 7}
              y={y(zone.zonePrice) + (zone.swingType === "high" ? -7 : 13)}
              className="swing-liquidity-label"
            >
              {zone.swingType === "high" ? "HIGH" : "LOW"}{" "}
              {zone.side === "bid" ? "BID" : "ASK"} ·{" "}
              {compact(zone.totalNotional)} USDT
            </text>
          </g>
        );
      })}
    </>
  );
}

function PoiLimitAmount({
  side,
  target,
  y,
  chartWidth,
  rightPad,
  visible,
  aggressiveFlow,
  tradeFeedMode,
  quoteAsset,
}: {
  side: "bid" | "ask";
  target: number;
  y: number;
  chartWidth: number;
  rightPad: number;
  visible: boolean;
  aggressiveFlow: AggressiveTradeFlow;
  tradeFeedMode: TradeFeedMode;
  quoteAsset: string;
}) {
  const groupRef = useRef<SVGGElement>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const [smoothedTarget, setSmoothedTarget] = useState(target);
  const [displayAmount, setDisplayAmount] = useState(target);
  const displayAmountRef = useRef(target);
  displayAmountRef.current = displayAmount;
  const [motion, setMotion] = useState<"none" | "add" | "pull">("none");
  const previousAmountRef = useRef(target);
  const lastMotionAtRef = useRef(0);
  const motionTimeoutRef = useRef<number | null>(null);
  const pillWidth = 178;
  const pillHeight = 42;
  const pillX = Math.max(4, chartWidth - rightPad - pillWidth - 124);

  useLayoutEffect(() => {
    const group = groupRef.current;
    const svg = group?.ownerSVGElement;
    if (!group || !svg) return;
    const chartHeight = svg.viewBox.baseVal.height;
    const markers = Array.from(
      svg.querySelectorAll<SVGGElement>(
        ".poi-limit-amount:not(.poi-depth-badge)",
      ),
    )
      .map((marker) => ({
        element: marker,
        levelY: Number(marker.dataset.levelY),
        x: Number(marker.dataset.x),
        displayY: Number(marker.dataset.levelY),
      }))
      .filter((marker) => Number.isFinite(marker.levelY))
      .sort((a, b) => a.levelY - b.levelY);
    const minY = 64 + pillHeight / 2;
    const maxY = chartHeight - 36 - pillHeight / 2;
    const minGap = pillHeight + 8;

    for (let index = 1; index < markers.length; index += 1) {
      const previous = markers[index - 1];
      const current = markers[index];
      if (current.displayY - previous.displayY < minGap) {
        current.displayY = previous.displayY + minGap;
      }
    }
    if (markers.length && markers[markers.length - 1].displayY > maxY) {
      const shift = maxY - markers[markers.length - 1].displayY;
      markers.forEach((marker) => {
        marker.displayY += shift;
      });
    }
    if (markers.length && markers[0].displayY < minY) {
      const shift = minY - markers[0].displayY;
      markers.forEach((marker) => {
        marker.displayY += shift;
      });
    }

    markers.forEach((marker) => {
      marker.element.setAttribute(
        "transform",
        `translate(${marker.x} ${marker.displayY - pillHeight / 2})`,
      );
      const leader =
        marker.element.querySelector<SVGPathElement>(".poi-limit-leader");
      const node =
        marker.element.querySelector<SVGCircleElement>(".poi-limit-node");
      const localLevelY = marker.levelY - marker.displayY + pillHeight / 2;
      const isOffset = Math.abs(marker.levelY - marker.displayY) > 2;
      leader?.setAttribute(
        "d",
        `M ${pillWidth} ${pillHeight / 2} H ${pillWidth + 5} V ${localLevelY}`,
      );
      if (leader) leader.style.display = isOffset ? "" : "none";
      if (node) {
        node.setAttribute("cx", String(pillWidth + 5));
        node.setAttribute("cy", String(localLevelY));
        node.style.display = isOffset ? "" : "none";
      }
    });
  }, [chartWidth, pillHeight, pillWidth, rightPad, y]);

  useEffect(() => {
    const samples: Array<{ time: number; value: number }> = [
      { time: Date.now(), value: targetRef.current },
    ];
    const timer = window.setInterval(() => {
      const now = Date.now();
      samples.push({ time: now, value: targetRef.current });
      while (samples.length > 1 && samples[0].time < now - 2_000)
        samples.shift();
      const average =
        samples.reduce((sum, sample) => sum + sample.value, 0) / samples.length;
      setSmoothedTarget(average);
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const start = displayAmountRef.current;
    const startedAt = performance.now();
    let frame = 0;
    const animate = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / 450);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayAmount(start + (smoothedTarget - start) * eased);
      if (progress < 1) frame = requestAnimationFrame(animate);
    };
    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [smoothedTarget]);

  useEffect(() => {
    const previous = previousAmountRef.current;
    const difference = smoothedTarget - previous;
    previousAmountRef.current = smoothedTarget;
    const threshold = Math.max(100_000, Math.abs(previous) * 0.15);
    if (
      Math.abs(difference) < threshold ||
      Date.now() - lastMotionAtRef.current < 1_500
    )
      return;

    lastMotionAtRef.current = Date.now();
    setMotion(difference > 0 ? "add" : "pull");
    if (motionTimeoutRef.current != null)
      window.clearTimeout(motionTimeoutRef.current);
    motionTimeoutRef.current = window.setTimeout(() => setMotion("none"), 650);
  }, [smoothedTarget]);

  useEffect(
    () => () => {
      if (motionTimeoutRef.current != null)
        window.clearTimeout(motionTimeoutRef.current);
    },
    [],
  );

  const formatUsd = (value: number) =>
    value >= 1e6
      ? value >= 1e9
        ? `$${(value / 1e9).toFixed(2)}B`
        : `$${(value / 1e6).toFixed(2)}M`
      : value >= 1e3
        ? `$${(value / 1e3).toFixed(0)}K`
        : `$${Math.round(value)}`;
  const heavy = smoothedTarget >= 1_000_000;
  const isBuy = side === "bid";
  const aggressiveSide = isBuy ? "sell" : "buy";
  const aggressiveAmount = isBuy
    ? aggressiveFlow.sellNotional
    : aggressiveFlow.buyNotional;
  const aggressiveAge =
    aggressiveFlow.lastAggressiveTradeAt == null
      ? Number.POSITIVE_INFINITY
      : Date.now() - aggressiveFlow.lastAggressiveTradeAt;
  const websocketSessionAge =
    aggressiveFlow.websocketConnectedAt == null
      ? Number.NEGATIVE_INFINITY
      : Date.now() - aggressiveFlow.websocketConnectedAt;
  const aggressiveIsLive =
    aggressiveFlow.notionalAvailable &&
    (tradeFeedMode === "rest-fallback"
      ? aggressiveAge >= 0 && aggressiveAge <= 12_000
      : tradeFeedMode === "websocket" &&
        websocketSessionAge >= 5_000 &&
        aggressiveAge >= 0 &&
        aggressiveAge <= 5_000);
  const aggressiveStatus = !aggressiveFlow.notionalAvailable
    ? "NO SIZE"
    : aggressiveIsLive
      ? formatAggressiveUsd(aggressiveAmount)
      : tradeFeedMode === "rest-fallback"
        ? "REST STALE"
        : tradeFeedMode === "error"
          ? "NO FEED"
          : tradeFeedMode === "websocket"
            ? aggressiveFlow.websocketConnectedAt != null &&
              websocketSessionAge < 5_000
              ? "WARMING"
              : "STALE"
            : "WAITING";
  const aggressiveLabel =
    aggressiveSide === "sell" ? "AGG SELL · 5S" : "AGG BUY · 5S";
  const passiveDescription = `${isBuy ? "Buy" : "Sell"} limit visible-depth amount, two-second average: ${formatUsd(displayAmount)} USDT`;
  const aggressiveDescription = aggressiveIsLive
    ? `Aggressive ${aggressiveSide} market-trade notional in the last five seconds: ${formatAggressiveUsd(aggressiveAmount)} ${quoteAsset}`
    : `Aggressive ${aggressiveSide} flow unavailable as live data: ${aggressiveStatus}`;

  return (
    <g
      ref={groupRef}
      className={`poi-limit-amount ${isBuy ? "buy" : "sell"} ${heavy ? "heavy" : ""} ${motion !== "none" ? `is-${motion}` : ""}`}
      transform={`translate(${pillX} ${y - pillHeight / 2})`}
      data-level-y={y}
      data-x={pillX}
      aria-label={`${passiveDescription}. ${aggressiveDescription}.`}
      pointerEvents="none"
    >
      <title>{`${passiveDescription}. ${aggressiveDescription}. Source: Binance aggregate trades; taker side is identified from the buyer-maker flag.`}</title>
      <path className="poi-limit-leader" />
      <circle className="poi-limit-node" r="2.5" />
      <rect
        className="poi-limit-pill"
        width={pillWidth}
        height={pillHeight}
        rx="7"
      />
      <line className="poi-limit-accent" x1="0" y1="5" x2="0" y2="37" />
      <line className="poi-limit-divider" x1="93" y1="7" x2="93" y2="35" />
      <text x="10" y="12" className="poi-limit-label poi-limit-primary-label">
        {isBuy ? "▲ BUY LIMIT · 2S AVG" : "▼ SELL LIMIT · 2S AVG"}
      </text>
      <text x="100" y="12" className="poi-limit-flow-label">
        {aggressiveLabel}
      </text>
      <text x="10" y="33" className="poi-limit-value">
        {visible ? formatUsd(displayAmount) : "$0"}
      </text>
      <text x="100" y="33" className="poi-limit-flow-value">
        {aggressiveStatus}
      </text>
      {aggressiveIsLive && (
        <text x="170" y="33" className="poi-limit-usdt" textAnchor="end">
          {quoteAsset}
        </text>
      )}
      {visible && (
        <text x="88" y="33" className="poi-limit-usdt" textAnchor="end">
          USDT
        </text>
      )}
    </g>
  );
}

function formatAggressiveUsd(value: number) {
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${Math.round(value)}`;
}

function CandleChart({
  symbol,
  candles,
  compactMode,
  interval,
  bids,
  asks,
  trades,
  aggressiveFlow,
  tradeFeedMode,
  quoteAsset,
  levelExecutions,
  price,
  events,
  absorptionZones,
  icebergAlerts,
  visibility,
  poiLimitOverlay,
  onLimitBoxValues,
  hoveredTime,
  onHover,
  onPan,
  onZoom,
  riskLevels,
  onRiskChange,
  visibleStart,
  visibleEnd,
  scaleMode,
  autoFit,
}: {
  symbol: string;
  candles: Candle[];
  compactMode: boolean;
  interval: string;
  bids: DepthLevel[];
  asks: DepthLevel[];
  trades: Trade[];
  aggressiveFlow: AggressiveTradeFlow;
  tradeFeedMode: TradeFeedMode;
  quoteAsset: string;
  levelExecutions: LevelExecution[];
  price: number | null;
  events: FlowEvent[];
  absorptionZones: AbsorptionZone[];
  icebergAlerts: IcebergAlert[];
  visibility: IndicatorVisibility;
  poiLimitOverlay: boolean;
  onLimitBoxValues: (values: {
    symbol: string;
    buy: number | null;
    sell: number | null;
  }) => void;
  hoveredTime: number | null;
  onHover: (time: number | null) => void;
  onPan: (deltaBars: number) => void;
  onZoom: (delta: number) => void;
  riskLevels: RiskLevels;
  onRiskChange: (levels: RiskLevels) => void;
  visibleStart: number;
  visibleEnd: number;
  scaleMode: ChartScale;
  autoFit: boolean;
}) {
  const swingFlowAnalysis = useMemo(
    () =>
      analyzeSwingOrderFlow(candles, buildActiveAbsorptionPois(candles), price),
    [candles, price],
  );
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    lastX: number;
    pinchDistance: number | null;
  } | null>(null);
  const anchoredWallsRef = useRef<{
    symbol: string;
    bid?: { price: number; initialQty: number };
    ask?: { price: number; initialQty: number };
  }>({ symbol });
  const placedLabelsRef = useRef(new Map<string, OverlayLabel>());
  useEffect(() => {
    const node = document.querySelector<SVGSVGElement>(".candle-svg");
    if (!node) return undefined;
    let pinchDistance: number | null = null;
    const distance = (touches: TouchList) =>
      Math.hypot(
        touches[0].clientX - touches[1].clientX,
        touches[0].clientY - touches[1].clientY,
      );
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 2) {
        dragRef.current = null;
        pinchDistance = distance(event.touches);
      }
    };
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 2 || pinchDistance == null) return;
      event.preventDefault();
      const nextDistance = distance(event.touches);
      if (Math.abs(nextDistance - pinchDistance) > 8) {
        onZoom(nextDistance > pinchDistance ? -1 : 1);
        pinchDistance = nextDistance;
      }
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      onZoom(event.deltaY > 0 ? 1 : -1);
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) pinchDistance = null;
    };
    node.addEventListener("touchstart", onTouchStart, { passive: true });
    node.addEventListener("touchmove", onTouchMove, { passive: false });
    node.addEventListener("touchend", onTouchEnd);
    node.addEventListener("touchcancel", onTouchEnd);
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      node.removeEventListener("touchstart", onTouchStart);
      node.removeEventListener("touchmove", onTouchMove);
      node.removeEventListener("touchend", onTouchEnd);
      node.removeEventListener("touchcancel", onTouchEnd);
      node.removeEventListener("wheel", onWheel);
    };
  }, [onZoom]);
  useEffect(() => {
    const node = document.querySelector<SVGSVGElement>(".candle-svg");
    if (!node) return undefined;
    node.querySelector(".collision-overlay-layer")?.remove();
    const layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
    layer.setAttribute("class", "collision-overlay-layer");
    const rail = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rail.setAttribute("class", "chart-annotation-rail");
    rail.setAttribute("x", String(pad.l));
    rail.setAttribute("y", "0");
    rail.setAttribute("width", String(width - pad.l - pad.r));
    rail.setAttribute("height", String(pad.t - 1));
    layer.append(rail);
    placedLabelsRef.current.forEach((label) => {
      const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
      group.setAttribute(
        "class",
        `overlay-badge ${label.tone}${label.rail ? " annotation-rail-badge" : ""}${label.kind ? ` ${label.kind}-annotation` : ""}`,
      );
      group.setAttribute("pointer-events", "none");
      if (label.anchorX != null && label.anchorY != null) {
        const connector = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "line",
        );
        connector.setAttribute("class", `overlay-connector ${label.tone}`);
        connector.setAttribute("x1", String(label.x + label.width / 2));
        connector.setAttribute("y1", String(label.y + 3));
        connector.setAttribute("x2", String(label.anchorX));
        connector.setAttribute("y2", String(label.anchorY));
        group.append(connector);
      }
      const rect = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "rect",
      );
      rect.setAttribute("x", String(label.x));
      rect.setAttribute("y", String(label.y - 12));
      rect.setAttribute("width", String(label.width));
      rect.setAttribute("height", "14");
      rect.setAttribute("rx", "2");
      const text = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "text",
      );
      text.setAttribute("x", String(label.x + 6));
      text.setAttribute("y", String(label.y - 2));
      text.textContent = label.text;
      group.append(rect, text);
      layer.append(group);
    });
    node.append(layer);
    return () => layer.remove();
  }, [
    asks,
    bids,
    candles,
    compactMode,
    levelExecutions,
    visibleEnd,
    visibleStart,
    visibility,
  ]);
  useEffect(() => {
    const nodes = document.querySelectorAll<SVGSVGElement>(".candle-svg");
    const layers: SVGGElement[] = [];
    const visible = candles.slice(visibleStart, visibleEnd);
    const width = 900;
    const height = compactMode ? 300 : 385;
    const pad = { l: 8, r: 52, t: 64, b: 36 };
    const min = visible.length
      ? Math.min(...visible.map((candle) => candle.low))
      : 0;
    const max = visible.length
      ? Math.max(...visible.map((candle) => candle.high))
      : 0;
    const span = max - min || 1;
    const xStep = visible.length ? (width - pad.l - pad.r) / visible.length : 0;
    const y = (value: number) =>
      pad.t + ((max - value) / span) * (height - pad.t - pad.b);
    const addMarker = (
      layer: SVGGElement,
      className: string,
      time: number,
      side: "bid" | "ask",
      value: number,
      label: string,
      detail: string,
    ) => {
      const index = visible.findIndex((candle) => candle.time === time);
      if (index < 0 || value < min || value > max) return;
      const x = pad.l + index * xStep + xStep / 2;
      const markerY =
        side === "ask"
          ? Math.max(pad.t + 8, y(value) - 13)
          : Math.min(height - pad.b - 8, y(value) + 13);
      const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
      group.setAttribute("class", className);
      group.setAttribute("pointer-events", "none");
      const arrow = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      arrow.setAttribute(
        "d",
        side === "ask"
          ? `M ${x - 5} ${markerY - 5} L ${x + 5} ${markerY - 5} L ${x} ${markerY + 2} Z`
          : `M ${x - 5} ${markerY + 5} L ${x + 5} ${markerY + 5} L ${x} ${markerY - 2} Z`,
      );
      const title = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "title",
      );
      title.textContent = detail;
      const text = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "text",
      );
      text.setAttribute("x", String(x + 8));
      text.setAttribute("y", String(markerY + 3));
      text.textContent = label;
      group.append(arrow, title, text);
      layer.append(group);
    };

    nodes.forEach((node) => {
      node.querySelector(".swing-orderflow-overlay-layer")?.remove();
      const layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
      layer.setAttribute("class", "swing-orderflow-overlay-layer");
      const { signal } = swingFlowAnalysis;
      if (signal) {
        addMarker(
          layer,
          `swing-flow-signal ${signal.side}`,
          signal.time,
          signal.side,
          signal.price,
          signal.phase === "forming"
            ? "LIVE CANDIDATE · WAIT CLOSE"
            : "CANDIDATE CLOSED",
          `${signal.phase === "forming" ? "Forming" : "Closed"} ${signal.side === "ask" ? "bearish" : "bullish"} swing candidate. Only one candidate marker is shown. It made a new local extreme at a matching POI after a directional push, with volume pace ${signal.volumeRatio.toFixed(2)}x the full-candle 20-bar median and taker delta ${signal.deltaShare >= 0 ? "+" : ""}${Math.round(signal.deltaShare * 100)}% of volume; rejection wick ${Math.round(signal.rejectionWickShare * 100)}% of range. Compared with the confirmed swing candle at ${new Date(signal.referenceTime).toLocaleString()}. ${signal.phase === "forming" ? "Wait for this candle to close; the candidate can disappear before then." : "The candidate candle has closed, but the swing is not confirmed and the setup can fail."} Binance kline delta is aggregate taker flow, not individual price-level bid/ask footprint data.`,
        );
      }
      node.append(layer);
      layers.push(layer);
    });
    return () => layers.forEach((layer) => layer.remove());
  }, [candles, compactMode, swingFlowAnalysis, visibleEnd, visibleStart]);
  const width = 900;
  const height = compactMode ? 300 : 385;
  const pad = { l: 8, r: 52, t: 64, b: 36 };
  const visible = candles
    .slice(visibleStart, visibleEnd)
    .map((candle) => ({ ...candle, largeBuyVolume: 0, largeSellVolume: 0 }));
  const min = visible.length ? Math.min(...visible.map((c) => c.low)) : 0;
  const max = visible.length ? Math.max(...visible.map((c) => c.high)) : 0;
  const span = max - min || 1;
  const xStep = visible.length ? (width - pad.l - pad.r) / visible.length : 0;
  useChartDrawingTools(
    {
      enabled: visible.length > 0,
      visibleStart,
      visibleEnd,
      width,
      height,
      pad,
      min,
      max,
      span,
      xStep,
      candleCount: candles.length,
    },
    symbol,
    interval,
  );
  const y = (value: number) =>
    pad.t + ((max - value) / span) * (height - pad.t - pad.b);
  const candleWidth = Math.max(3, xStep * 0.56);
  const profile = buildVolumeProfile(visible)
    .map((node) => (visibility.poc ? node : { ...node, isPoc: false }))
    .filter(
      (node) => visibility.volumeProfile || (visibility.poc && node.isPoc),
    );
  const vwap = visibility.sessionVwap ? buildVwapBands(visible) : [];
  const maxProfileVolume = Math.max(1, ...profile.map((node) => node.volume));
  const swingLiquidity = buildSwingLiquidity(visible, bids, asks);
  const averageRange = visible.length
    ? visible.reduce((sum, candle) => sum + candle.high - candle.low, 0) /
      visible.length
    : 0;
  const averagePrice = visible.length
    ? visible.reduce((sum, candle) => sum + candle.close, 0) / visible.length
    : 0;
  const poiPriceBand = Math.max(averageRange * 0.55, averagePrice * 0.0008);
  const currentPrice =
    price ?? trades[0]?.price ?? visible[visible.length - 1]?.close ?? null;
  if (anchoredWallsRef.current.symbol !== symbol)
    anchoredWallsRef.current = { symbol };
  if (visible.length) {
    (["bid", "ask"] as const).forEach((side) => {
      if (anchoredWallsRef.current[side]) return;
      const levels = (side === "bid" ? bids : asks).filter(
        (level) =>
          Number.isFinite(level.price) &&
          Number.isFinite(level.qty) &&
          level.qty > 0,
      );
      const heaviest = levels.reduce<DepthLevel | undefined>(
        (best, level) => (!best || level.qty > best.qty ? level : best),
        undefined,
      );
      if (heaviest)
        anchoredWallsRef.current[side] = {
          price: heaviest.price,
          initialQty: heaviest.qty,
        };
    });
  }
  const walls =
    visibility.liquidityWalls && visible.length
      ? (["bid", "ask"] as const)
          .map((side) => {
            let activeAnchor = anchoredWallsRef.current[side];
            if (!activeAnchor) return undefined;
            const levels = side === "bid" ? bids : asks;
            const anchorPrice = activeAnchor.price;
            let poiLevels = levels.filter(
              (level) =>
                Number.isFinite(level.price) &&
                Number.isFinite(level.qty) &&
                level.qty > 0 &&
                Math.abs(level.price - anchorPrice) <= poiPriceBand,
            );
            if (!poiLevels.length && levels.length) {
              const heaviest = levels.reduce<DepthLevel | undefined>(
                (best, level) => (!best || level.qty > best.qty ? level : best),
                undefined,
              );
              if (heaviest) {
                activeAnchor = {
                  price: heaviest.price,
                  initialQty: heaviest.qty,
                };
                anchoredWallsRef.current[side] = activeAnchor;
                poiLevels = levels.filter(
                  (level) =>
                    Math.abs(level.price - heaviest.price) <= poiPriceBand,
                );
              }
            }
            const qty = poiLevels.reduce(
              (total, level) => total + level.qty,
              0,
            );
            const visibleNotional = poiLevels.reduce(
              (total, level) => total + level.price * level.qty,
              0,
            );
            return {
              price: activeAnchor.price,
              qty,
              visibleNotional,
              side,
              initialQty: activeAnchor.initialQty,
              visible: poiLevels.length > 0,
            };
          })
          .filter(
            (
              wall,
            ): wall is {
              price: number;
              qty: number;
              visibleNotional: number;
              side: DepthLevel["side"];
              initialQty: number;
              visible: boolean;
            } => Boolean(wall),
          )
      : [];
  const barMs =
    visible.length > 1
      ? Math.max(1, visible[1].time - visible[0].time)
      : 60_000;
  const liveCandle = candles[candles.length - 1];
  const wallFlowFor = (wall: (typeof walls)[number]) => {
    const candleTouched =
      wall.visible &&
      Boolean(
        liveCandle &&
        liveCandle.low <= wall.price &&
        liveCandle.high >= wall.price,
      );
    const aggressorSide: Trade["side"] = wall.side === "ask" ? "buy" : "sell";
    const execution = levelExecutions.find(
      (item) =>
        item.price === wall.price &&
        item.side === aggressorSide &&
        item.candleTime === liveCandle?.time,
    );
    const currentQty = wall.visible ? wall.qty : 0;
    return {
      candleTouched,
      contacted: candleTouched,
      executedQty: execution?.qty ?? 0,
      executedNotional: execution?.notional ?? 0,
      estimatedAggressorNotional: execution?.notional ?? 0,
      initialNotional: wall.price * wall.initialQty,
      visibleNotional: wall.visibleNotional,
      currentQty,
      remainingRatio: Math.min(
        1,
        currentQty / Math.max(wall.initialQty, Number.EPSILON),
      ),
    };
  };
  const buyLimitValue = visible.length
    ? (walls.find(
        (wall) => wall.side === "bid" && wall.price >= min && wall.price <= max,
      )?.visibleNotional ?? null)
    : null;
  const sellLimitValue = visible.length
    ? (walls.find(
        (wall) => wall.side === "ask" && wall.price >= min && wall.price <= max,
      )?.visibleNotional ?? null)
    : null;
  useEffect(() => {
    onLimitBoxValues({ symbol, buy: buyLimitValue, sell: sellLimitValue });
  }, [buyLimitValue, onLimitBoxValues, sellLimitValue, symbol]);
  if (!visible.length)
    return (
      <div className="chart-empty">
        <div className="skeleton-line wide" />
        <div className="skeleton-line" />
        <p>Loading live candles from Binance Futures…</p>
      </div>
    );
  const formatCandleTime = (time: number) => {
    const date = new Date(time);
    if (
      interval.endsWith("D") ||
      interval.endsWith("W") ||
      interval.endsWith("M")
    )
      return date.toLocaleDateString([], {
        month: "short",
        day: "2-digit",
        year: "2-digit",
      });
    return date.toLocaleString([], {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  };
  const renderedEvents = events.filter(
    (event) => event.kind === "absorption" && visibility.absorptionZones,
  );
  const eventMap = new Map(renderedEvents.map((event) => [event.time, event]));
  const xForTime = (time: number) => {
    const index = visible.findIndex((candle) => candle.time === time);
    return index < 0 ? null : pad.l + index * xStep + xStep / 2;
  };
  const labelCandidates: OverlayLabel[] = [];
  visible.forEach((candle, index) => {
    const x = pad.l + index * xStep + xStep / 2;
    const iceberg = icebergAlerts.find(
      (alert) =>
        alert.timestamp >= candle.time &&
        alert.timestamp < candle.time + barMs &&
        alert.price >= candle.low &&
        alert.price <= candle.high,
    );
    if (visibility.icebergOrders && iceberg)
      labelCandidates.push({
        key: `ice-${candle.time}`,
        x: x - 30,
        y: Math.max(pad.t + 17, y(candle.high) - 28),
        text: "ICEBERG",
        tone: "cyan",
        priority: 92,
        width: 58,
      });
  });
  if (visibility.absorptionZones)
    absorptionZones.slice(-6).forEach((zone) => {
      const x = xForTime(zone.endTime);
      if (x == null || zone.price < min || zone.price > max) return;
      const buyerTrap = zone.direction === "buyer-trap";
      const labelWidth = 165;
      labelCandidates.push({
        key: `absorption-${zone.id}`,
        x: x - labelWidth / 2,
        y: pad.t / 2,
        text: buyerTrap
          ? `BUY → SELL ABS EST ${compact(zone.absorbedVolume)}`
          : `SELL → BUY ABS EST ${compact(zone.absorbedVolume)}`,
        tone: buyerTrap ? "bear" : "bull",
        priority: 100,
        width: labelWidth,
        rail: true,
        kind: "absorption",
        anchorX: x,
        anchorY: y(zone.price),
      });
    });
  walls.forEach((wall) => {
    if (wall.price < min || wall.price > max) return;
    const flow = wallFlowFor(wall);
    const isBid = wall.side === "bid";
    const wallY = y(wall.price);
    const liveCandleX = liveCandle ? xForTime(liveCandle.time) : null;
    const labelWidth = 250;
    const labelX = isBid ? pad.l + 12 : width - pad.r - labelWidth - 12;
    labelCandidates.push({
      key: `wall-${wall.side}`,
      x: labelX,
      y: pad.t / 2,
      text: wall.visible
        ? `${isBid ? "BUY" : "SELL"} LIMIT ${compact(flow.currentQty)} QTY · ${fmt(wall.price, 2)} · ${compact(flow.visibleNotional)} USDT`
        : bids.length + asks.length
          ? `${isBid ? "BUY" : "SELL"} LEVEL NOT VISIBLE`
          : "LIVE ORDER BOOK UNAVAILABLE",
      tone: isBid ? "bull" : "bear",
      priority: flow.candleTouched ? 96 : 62,
      width: labelWidth,
      rail: true,
      kind: "wall",
      anchorX: liveCandleX ?? labelX + labelWidth / 2,
      anchorY: wallY,
    });
    if (flow.candleTouched) {
      const contactWidth = 200;
      labelCandidates.push({
        key: `wall-contact-${wall.side}`,
        x: isBid ? pad.l + 12 : width - pad.r - contactWidth - 12,
        y: pad.t / 2,
        text: `CANDLE TAP · EXEC ${compact(flow.executedQty)} QTY`,
        tone: isBid ? "bull" : "bear",
        priority: 94,
        width: contactWidth,
        rail: true,
        kind: "contact",
        anchorX: liveCandleX ?? labelX + labelWidth / 2,
        anchorY: wallY,
      });
    }
  });
  const placedLabels = new Map<string, OverlayLabel>();
  const occupiedLabels: Array<{
    x: number;
    y: number;
    width: number;
    height: number;
  }> = [];
  [...labelCandidates]
    .sort((a, b) => b.priority - a.priority)
    .forEach((candidate) => {
      const x = Math.max(
        pad.l + 3,
        Math.min(width - pad.r - candidate.width - 3, candidate.x),
      );
      const offsets = candidate.rail
        ? [0, 16, -16, 32, -32, 48, -48]
        : [0, -17, 17, -34, 34, -51, 51];
      const minY = candidate.rail ? 14 : pad.t + 13;
      const maxY = candidate.rail ? pad.t - 3 : height - pad.b - 4;
      const chosen = offsets.find((offset) => {
        const yPosition = Math.max(minY, Math.min(maxY, candidate.y + offset));
        const box = {
          x,
          y: yPosition - 12,
          width: candidate.width,
          height: 14,
        };
        return occupiedLabels.every(
          (other) =>
            box.x + box.width < other.x ||
            other.x + other.width < box.x ||
            box.y + box.height < other.y ||
            other.y + other.height < box.y,
        );
      });
      if (chosen == null) return;
      const yPosition = Math.max(minY, Math.min(maxY, candidate.y + chosen));
      const placed = { ...candidate, x, y: yPosition };
      placedLabels.set(candidate.key, placed);
      occupiedLabels.push({
        x,
        y: yPosition - 12,
        width: candidate.width,
        height: 14,
      });
    });
  placedLabelsRef.current = placedLabels;
  const particleOffsets = Array.from({ length: 30 }, (_, index) => {
    const angle = (index / 22) * Math.PI * 2;
    const radius = 22 + (index % 5) * 13;
    return {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius * 0.56,
      r: index % 3 === 0 ? 1.8 : 1.05,
      delay: `${(index % 7) * 120}ms`,
    };
  });
  const path = (key: keyof (typeof vwap)[number]) =>
    vwap
      .map(
        (point, index) =>
          `${index ? "L" : "M"} ${pad.l + index * xStep + xStep / 2} ${y(point[key])}`,
      )
      .join(" ");
  const riskLine = (key: keyof RiskLevels, label: string, color: string) => {
    const value = riskLevels[key];
    if (value == null || value < min || value > max) return null;
    return (
      <g
        className="risk-overlay"
        onPointerDown={(event) => {
          (event.currentTarget as SVGElement).setPointerCapture(
            event.pointerId,
          );
          const move = (moveEvent: PointerEvent) => {
            const rect = (
              event.currentTarget.ownerSVGElement as SVGSVGElement
            ).getBoundingClientRect();
            const next =
              max - ((moveEvent.clientY - rect.top) / rect.height) * span;
            onRiskChange({
              ...riskLevels,
              [key]: Math.max(min, Math.min(max, next)),
            });
          };
          const stop = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", stop);
          };
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", stop);
        }}
      >
        <line
          x1={pad.l}
          x2={width - pad.r}
          y1={y(value)}
          y2={y(value)}
          stroke={color}
          strokeWidth="1.5"
          strokeDasharray="5 3"
        />
        <text
          x={pad.l + 5}
          y={y(value) - 4}
          className="risk-label"
          fill={color}
        >
          {label} {fmt(value, 2)}
        </text>
      </g>
    );
  };
  return (
    <div className="chart-wrap">
      <div className="chart-surface">
        <VolumeProfile3D
          profile={profile}
          minPrice={min}
          maxPrice={max}
          chartWidth={width}
          chartHeight={height}
          plotTop={pad.t}
          plotBottom={pad.b}
          axisPadding={pad.r}
        />
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="candle-svg"
          role="img"
          aria-label="Live primary price action candlestick chart"
          onMouseLeave={() => onHover(null)}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            dragRef.current = {
              pointerId: event.pointerId,
              x: event.clientX,
              lastX: event.clientX,
              pinchDistance: null,
            };
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            const dx = event.clientX - drag.lastX;
            if (Math.abs(dx) > 1) {
              onPan(Math.round(-(dx / width) * visible.length));
              drag.lastX = event.clientX;
            }
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
        >
          <defs>
            <linearGradient id="wall-ask-fill" x1="0" x2="1">
              <stop offset="0" stopColor="#ef6f6a" stopOpacity=".03" />
              <stop offset=".58" stopColor="#ef6f6a" stopOpacity=".22" />
              <stop offset="1" stopColor="#ef6f6a" stopOpacity=".02" />
            </linearGradient>
            <linearGradient id="wall-bid-fill" x1="0" x2="1">
              <stop offset="0" stopColor="#46d9b4" stopOpacity=".03" />
              <stop offset=".58" stopColor="#46d9b4" stopOpacity=".25" />
              <stop offset="1" stopColor="#46d9b4" stopOpacity=".02" />
            </linearGradient>
            <filter id="wall-glow">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => (
            <g key={ratio}>
              <line
                x1={pad.l}
                x2={width - pad.r}
                y1={pad.t + ratio * (height - pad.t - pad.b)}
                y2={pad.t + ratio * (height - pad.t - pad.b)}
                className="chart-grid"
              />
              <text
                x={width - pad.r + 8}
                y={pad.t + ratio * (height - pad.t - pad.b) + 4}
                className="axis-label"
              >
                {fmt(max - ratio * span, 0)}
              </text>
            </g>
          ))}
          {profile.map((node, index) => {
            const nodeY = y(node.price);
            const nodeHeight = Math.max(
              3,
              ((height - pad.t - pad.b) / profile.length) * 0.72,
            );
            const nodeWidth = (node.volume / maxProfileVolume) * 76;
            return (
              <rect
                key={`profile-${index}`}
                x={width - pad.r - nodeWidth}
                y={nodeY - nodeHeight / 2}
                width={nodeWidth}
                height={nodeHeight}
                className={node.isPoc ? "profile-node poc" : "profile-node"}
              />
            );
          })}
          <path d={path("upper2")} className="study-band band-outer" />
          <path d={path("upper1")} className="study-band" />
          <path d={path("vwap")} className="study-vwap" />
          <path d={path("lower1")} className="study-band" />
          <path d={path("lower2")} className="study-band band-outer" />
          {walls.map((wall, index) => {
            if (wall.price < min || wall.price > max) return null;
            const flow = wallFlowFor(wall);
            const wallOpacity = Math.max(
              0.32,
              0.88 - (1 - flow.remainingRatio) * 0.46,
            );
            const label = wall.side === "bid" ? "BUYER WALL" : "SELLER WALL";
            const opposingLabel =
              wall.side === "ask" ? "BUY AGGRESSOR" : "SELL AGGRESSOR";
            const wallY = y(wall.price);
            const bandHeight = Math.max(5, height * 0.032);
            const vortexX = width * 0.71;
            const cardX = Math.min(
              width - pad.r - 238,
              Math.max(pad.l + 12, vortexX + 26),
            );
            const cardY = Math.max(
              pad.t + 4,
              Math.min(height - pad.b - 57, wallY - 30),
            );
            const status = flow.contacted
              ? "CONTACT"
              : wall.visible
                ? "WATCHING"
                : "NO VISIBLE DEPTH";
            return (
              <g
                key={`wall-${wall.side}-${wall.price}`}
                className={`chart-wall-group ${wall.side}${flow.contacted ? " is-contacted" : ""}`}
                style={{ opacity: wallOpacity }}
              >
                <rect
                  className="wall-field"
                  x={pad.l}
                  y={wallY - bandHeight / 2}
                  width={width * 0.78}
                  height={bandHeight}
                  rx="5"
                />
                <line
                  x1={pad.l}
                  x2={width - pad.r}
                  y1={wallY}
                  y2={wallY}
                  className="liquidity-wall"
                />
                <text
                  x={pad.l + 10}
                  y={wallY - 11}
                  className="wall-label wall-label-primary"
                >
                  {label}
                </text>
                <text x={pad.l + 10} y={wallY + 9} className="wall-value-label">
                  {compact(flow.initialNotional)} USDT{" "}
                  <tspan className="wall-value-separator">·</tspan>{" "}
                  {compact(flow.visibleNotional)} VISIBLE
                </text>
                {flow.contacted && (
                  <g
                    className="wall-vortex"
                    transform={`translate(${vortexX} ${wallY})`}
                    filter="url(#wall-glow)"
                  >
                    <ellipse rx="45" ry="15" />
                    <ellipse rx="30" ry="10" />
                    <ellipse rx="14" ry="5" />
                    {particleOffsets.map((particle, particleIndex) => (
                      <circle
                        key={particleIndex}
                        cx={particle.x}
                        cy={particle.y}
                        r={particle.r}
                        style={{ animationDelay: particle.delay }}
                      />
                    ))}
                  </g>
                )}{" "}
                <text
                  x={width - pad.r - 7}
                  y={wallY - 6}
                  className="wall-status-label"
                  textAnchor="end"
                >
                  {status} · {fmt(wall.price, 2)}
                </text>{" "}
                {poiLimitOverlay && (
                  <PoiLimitAmount
                    side={wall.side}
                    target={flow.visibleNotional}
                    y={wallY}
                    chartWidth={width}
                    rightPad={pad.r}
                    visible={wall.visible}
                    aggressiveFlow={aggressiveFlow}
                    tradeFeedMode={tradeFeedMode}
                    quoteAsset={quoteAsset}
                  />
                )}
                {flow.contacted && (
                  <>
                    <g className="wall-contact-spark">
                      <circle cx={vortexX} cy={wallY} r="4" />
                      <circle cx={vortexX - 11} cy={wallY - 8} r="1.5" />
                      <circle cx={vortexX + 12} cy={wallY - 11} r="1.4" />
                      <circle cx={vortexX + 16} cy={wallY + 8} r="1.2" />
                    </g>
                    <g
                      className="wall-contact-popup"
                      transform={`translate(${cardX} ${cardY})`}
                    >
                      <rect width="238" height="54" rx="3" />
                      <text x="8" y="12" className="wall-contact-title">
                        {label} CONTACT · ESTIMATE
                      </text>
                      <text x="8" y="25">
                        {opposingLabel}{" "}
                        {compact(flow.estimatedAggressorNotional)} USDT
                      </text>
                      <text x="8" y="37">
                        INITIAL {compact(flow.initialNotional)} · VISIBLE{" "}
                        {compact(flow.visibleNotional)}
                      </text>
                      <text x="8" y="48" className="wall-contact-note">
                        PUBLIC TRADES / DEPTH — NOT INDIVIDUAL ORDER FILL
                      </text>
                    </g>
                  </>
                )}
              </g>
            );
          })}
          {currentPrice != null && (
            <g className="current-price-marker">
              <line
                x1={pad.l}
                x2={width - pad.r}
                y1={y(currentPrice)}
                y2={y(currentPrice)}
              />
              <rect
                x={width - pad.r + 1}
                y={y(currentPrice) - 10}
                width="50"
                height="20"
                rx="2"
              />
              <text
                x={width - pad.r + 26}
                y={y(currentPrice) + 3}
                textAnchor="middle"
              >
                {fmt(currentPrice, currentPrice > 1000 ? 0 : 2)}
              </text>
            </g>
          )}
          {absorptionZones.slice(-6).map((zone) => {
            const x = xForTime(zone.endTime);
            if (x == null || zone.price < min || zone.price > max) return null;
            const buyerTrap = zone.direction === "buyer-trap";
            return (
              <g
                key={`absorption-zone-${zone.id}`}
                className={`chart-absorption-zone ${zone.direction}`}
              >
                <line
                  x1={pad.l}
                  x2={width - pad.r}
                  y1={y(zone.price)}
                  y2={y(zone.price)}
                />
                <circle cx={x} cy={y(zone.price)} r="6" />
                <text
                  x={Math.min(width - pad.r - 128, Math.max(pad.l + 8, x + 9))}
                  y={y(zone.price) - 7}
                >
                  {buyerTrap
                    ? "BUYER ATTACK → SELL ABSORPTION"
                    : "SELLER ATTACK → BUY ABSORPTION"}{" "}
                  · {compact(zone.absorbedVolume)} ABS
                </text>
              </g>
            );
          })}
          {riskLine("entry", "ENTRY", "var(--cyan)")}
          {riskLine("stop", "STOP", "var(--red)")}
          {riskLine("target", "TARGET", "var(--green)")}
          {visible.map((candle, index) => {
            const x = pad.l + index * xStep + xStep / 2;
            const bullish = candle.close >= candle.open;
            const color = bullish ? "var(--green)" : "var(--red)";
            const event = eventMap.get(candle.time);
            const institutional =
              candle.largeBuyVolume > 0 || candle.largeSellVolume > 0;
            const iceberg = icebergAlerts.find(
              (alert) =>
                alert.timestamp >= candle.time &&
                alert.timestamp < candle.time + barMs &&
                alert.price >= candle.low &&
                alert.price <= candle.high,
            );
            return (
              <g
                key={candle.time}
                className={`candle${iceberg ? " iceberg-candle" : ""}`}
                onMouseEnter={() => onHover(candle.time)}
              >
                <rect
                  className="candle-hit-area"
                  x={pad.l + index * xStep}
                  y={pad.t}
                  width={xStep}
                  height={height - pad.t - pad.b}
                />
                {institutional && (
                  <>
                    <polygon
                      className="institution-diamond"
                      points={`${x},${Math.max(9, y(candle.high) - 16)} ${x + 6},${Math.max(9, y(candle.high) - 10)} ${x},${Math.max(9, y(candle.high) - 4)} ${x - 6},${Math.max(9, y(candle.high) - 10)}`}
                    />
                    <text
                      className="institution-badge"
                      x={x + 10}
                      y={Math.max(13, y(candle.high) - 8)}
                    >
                      INST
                    </text>
                  </>
                )}
                {iceberg && (
                  <>
                    <rect
                      className="iceberg-pillar"
                      x={x - Math.max(4, candleWidth * 0.8)}
                      y={Math.max(pad.t + 3, y(candle.high) - 7)}
                      width={Math.max(8, candleWidth * 1.6)}
                      height={Math.max(34, y(candle.low) - y(candle.high) + 14)}
                      rx="2"
                    />
                    <ellipse
                      className="iceberg-aura"
                      cx={x}
                      cy={y((candle.high + candle.low) / 2)}
                      rx={Math.max(14, candleWidth * 1.7)}
                      ry={Math.max(30, (y(candle.low) - y(candle.high)) * 0.65)}
                    />
                    <rect
                      className="iceberg-badge"
                      x={Math.max(pad.l, x - 29)}
                      y={Math.max(pad.t + 4, y(candle.high) - 26)}
                      width="58"
                      height="14"
                      rx="2"
                    />
                    <text
                      className="iceberg-banner"
                      x={x}
                      y={Math.max(pad.t + 14, y(candle.high) - 16)}
                      textAnchor="middle"
                    >
                      ICEBERG
                    </text>
                  </>
                )}
                {event?.kind === "absorption" && (
                  <circle
                    className="absorption-mark"
                    cx={x}
                    cy={y(event.price)}
                    r="6"
                  />
                )}
                {event?.kind.startsWith("sweep") && (
                  <text
                    className="sweep-label"
                    x={x}
                    y={
                      event.kind === "sweep-high"
                        ? y(event.price) - 8
                        : y(event.price) + 14
                    }
                  >
                    SWEEP
                  </text>
                )}
                <line
                  x1={x}
                  x2={x}
                  y1={y(candle.high)}
                  y2={y(candle.low)}
                  stroke={color}
                  strokeWidth="1"
                />
                <rect
                  x={x - candleWidth / 2}
                  y={Math.min(y(candle.open), y(candle.close))}
                  width={candleWidth}
                  height={Math.max(
                    1.5,
                    Math.abs(y(candle.open) - y(candle.close)),
                  )}
                  fill={color}
                  opacity=".9"
                />
              </g>
            );
          })}
          {hoveredTime != null &&
            visible.map((candle, index) =>
              candle.time === hoveredTime ? (
                <line
                  key={`primary-crosshair-${candle.time}`}
                  className="flow-crosshair"
                  x1={pad.l + index * xStep + xStep / 2}
                  x2={pad.l + index * xStep + xStep / 2}
                  y1={pad.t}
                  y2={height - pad.b}
                />
              ) : null,
            )}
          {visible.map((candle, index) => (
            <text
              key={`time-${candle.time}`}
              className="time-label"
              x={pad.l + index * xStep + xStep / 2}
              y={height - 9}
              textAnchor="middle"
            >
              {index % Math.max(1, Math.ceil(visible.length / 7)) === 0
                ? formatCandleTime(candle.time)
                : ""}
            </text>
          ))}
        </svg>
      </div>
      <div className="chart-legend">
        <span>
          <i className="legend-green" /> bullish candle
        </span>
        <span>
          <i className="legend-red" /> bearish candle
        </span>
        <span>
          <i className="legend-amber" /> INST flow
        </span>
        <span>
          <i className="legend-cyan" /> ICEBERG / VWAP
        </span>
        <span>
          <i className="legend-absorption" /> absorption zones
        </span>
        <span>
          <Tip>
            Primary candles are live Binance klines; walls use the visible depth
            book.
          </Tip>{" "}
          DATA: LIVE
        </span>
      </div>
    </div>
  );
}

type FlowKind = "pressure" | "direction";
type FlowCandle = Candle & {
  flowOpen: number;
  flowHigh: number;
  flowLow: number;
  flowClose: number;
  score: number;
};

function buildFlowCandles(candles: Candle[], kind: FlowKind): FlowCandle[] {
  let running = 0;
  return candles.slice(-70).map((candle) => {
    const score =
      kind === "pressure"
        ? candle.delta
        : Math.max(-1, Math.min(1, candle.directionBias));
    const flowOpen = running;
    running += score;
    const flowClose = running;
    const wick =
      kind === "pressure"
        ? Math.max(
            Math.abs(score) * 0.16,
            (candle.buyVolume + candle.sellVolume) * 0.002,
          )
        : Math.abs(score) * 0.08;
    return {
      ...candle,
      flowOpen,
      flowClose,
      flowHigh: Math.max(flowOpen, flowClose) + wick,
      flowLow: Math.min(flowOpen, flowClose) - wick,
      score,
    };
  });
}

function FlowReadout({ candles, kind }: { candles: Candle[]; kind: FlowKind }) {
  const items = candles.slice(-20);
  const value =
    kind === "pressure"
      ? items.reduce((sum, item) => sum + item.delta, 0)
      : items.reduce((sum, item) => sum + item.directionBias, 0);
  const positive = value >= 0;
  const label =
    kind === "pressure"
      ? positive
        ? "BUYERS DOMINANT"
        : "SELLERS DOMINANT"
      : positive
        ? "BUYERS ATTACKING"
        : "SELLERS ATTACKING";
  const detail =
    kind === "pressure"
      ? `${positive ? "+" : "−"}${compact(Math.abs(value))} base volume delta`
      : `${positive ? "+" : "−"}${Math.abs(value).toFixed(1)} direction balance`;
  return (
    <div className={`flow-readout ${positive ? "buy-read" : "sell-read"}`}>
      <span className="flow-readout-dot" />
      <div>
        <strong>{label}</strong>
        <small>{detail}</small>
      </div>
      <span className="flow-readout-help">
        {kind === "pressure" ? "Who is dominant?" : "Who is attacking?"}
      </span>
    </div>
  );
}

function FlowTimeAxis({
  candles,
  interval,
}: {
  candles: Candle[];
  interval: string;
}) {
  const count = Math.min(7, candles.length);
  const labels = Array.from({ length: count }, (_, index) => {
    const candleIndex =
      count === 1
        ? 0
        : Math.round((index * (candles.length - 1)) / (count - 1));
    const date = new Date(candles[candleIndex].time);
    const text =
      interval.endsWith("D") || interval.endsWith("W") || interval.endsWith("M")
        ? date.toLocaleDateString([], { month: "short", day: "2-digit" })
        : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return { time: candles[candleIndex].time, text };
  });
  return (
    <div className="flow-time-axis" aria-label="Candle timestamps">
      {labels.map((label) => (
        <span key={label.time}>{label.text}</span>
      ))}
    </div>
  );
}

function FlowCandleChart({
  candles,
  kind,
  compactMode,
  hoveredTime,
  onHover,
  visibleStart,
  visibleEnd,
}: {
  candles: Candle[];
  kind: FlowKind;
  compactMode: boolean;
  hoveredTime: number | null;
  onHover: (time: number | null) => void;
  visibleStart: number;
  visibleEnd: number;
}) {
  const width = 900;
  const height = compactMode ? 300 : 385;
  const pad = { l: 8, r: 50, t: 16, b: 36 };
  const items = buildFlowCandles(
    candles
      .slice(visibleStart, visibleEnd)
      .map((candle) => ({ ...candle, largeBuyVolume: 0, largeSellVolume: 0 })),
    kind,
  );
  if (!items.length)
    return (
      <div className="flow-chart-empty">
        <div className="skeleton-line wide" />
        <p>Waiting for live trade flow…</p>
      </div>
    );
  const min = Math.min(...items.map((item) => item.flowLow));
  const max = Math.max(...items.map((item) => item.flowHigh));
  const span = max - min || 1;
  const xStep = (width - pad.l - pad.r) / items.length;
  const y = (value: number) =>
    pad.t + ((max - value) / span) * (height - pad.t - pad.b);
  const candleWidth = Math.max(3, xStep * 0.56);
  const baseline = y(0);
  const xForTime = (time: number) => {
    const index = items.findIndex((item) => item.time === time);
    return index < 0 ? null : pad.l + index * xStep + xStep / 2;
  };
  return (
    <div className="flow-chart-wrap">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="flow-candle-svg"
        role="img"
        aria-label={
          kind === "pressure"
            ? "Cumulative price pressure candle chart"
            : "Cumulative sub-bar direction balance candle chart"
        }
        onMouseLeave={() => onHover(null)}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((ratio) => (
          <g key={ratio}>
            <line
              x1={pad.l}
              x2={width - pad.r}
              y1={pad.t + ratio * (height - pad.t - pad.b)}
              y2={pad.t + ratio * (height - pad.t - pad.b)}
              className="flow-grid"
            />
            <text
              x={width - pad.r + 7}
              y={pad.t + ratio * (height - pad.t - pad.b) + 3}
              className="axis-label"
            >
              {kind === "pressure"
                ? compact(max - ratio * span)
                : (max - ratio * span).toFixed(1)}
            </text>
          </g>
        ))}
        <line
          x1={pad.l}
          x2={width - pad.r}
          y1={baseline}
          y2={baseline}
          className="flow-zero"
        />
        {items.map((item, index) => {
          const x = pad.l + index * xStep + xStep / 2;
          const bullish = item.flowClose >= item.flowOpen;
          const color = bullish ? "var(--green)" : "var(--red)";
          const large = item.largeBuyVolume > 0 || item.largeSellVolume > 0;
          const selected = item.time === hoveredTime;
          return (
            <g
              key={item.time}
              className={`flow-candle${selected ? " selected" : ""}`}
              aria-label={`${new Date(item.time).toLocaleTimeString()} · ${bullish ? "buyers" : "sellers"} · ${kind === "pressure" ? `delta ${fmt(item.score, 3)}` : `balance ${item.score.toFixed(2)}`}`}
            >
              <rect
                className="flow-hit-area"
                data-testid={`flow-hit-${kind}-${item.time}`}
                x={pad.l + index * xStep}
                y={pad.t}
                width={xStep}
                height={height - pad.t - pad.b}
                onMouseEnter={() => onHover(item.time)}
              />
              <line
                x1={x}
                x2={x}
                y1={y(item.flowHigh)}
                y2={y(item.flowLow)}
                stroke={color}
                strokeWidth="1.2"
              />
              <rect
                x={x - candleWidth / 2}
                y={Math.min(y(item.flowOpen), y(item.flowClose))}
                width={candleWidth}
                height={Math.max(
                  2,
                  Math.abs(y(item.flowOpen) - y(item.flowClose)),
                )}
                fill={color}
                opacity=".92"
              />
              {large && (
                <circle
                  cx={x}
                  cy={Math.max(7, y(item.flowHigh) - 5)}
                  r="3"
                  fill="var(--amber)"
                  stroke="#11161c"
                  strokeWidth="1.5"
                />
              )}
            </g>
          );
        })}
        {hoveredTime != null &&
          items.map((item, index) =>
            item.time === hoveredTime ? (
              <line
                key={`crosshair-${item.time}`}
                className="flow-crosshair"
                x1={pad.l + index * xStep + xStep / 2}
                x2={pad.l + index * xStep + xStep / 2}
                y1={pad.t}
                y2={height - pad.b}
              />
            ) : null,
          )}
      </svg>
      <div className="flow-chart-foot">
        <span>
          <i className="legend-green" /> buyers
        </span>
        <span>
          <i className="legend-red" /> sellers
        </span>
        <span>
          <i className="legend-amber" /> large-flow proxy
        </span>
        <span className="flow-chart-note">
          Each candle = selected timeframe bar
        </span>
      </div>
    </div>
  );
}

function FlowDetailCard({
  candles,
  hoveredTime,
}: {
  candles: Candle[];
  hoveredTime: number | null;
}) {
  const pressureItems = useMemo(
    () => buildFlowCandles(candles, "pressure"),
    [candles],
  );
  const directionItems = useMemo(
    () => buildFlowCandles(candles, "direction"),
    [candles],
  );
  const candle =
    hoveredTime == null
      ? undefined
      : candles.find((item) => item.time === hoveredTime);
  const pressure =
    hoveredTime == null
      ? undefined
      : pressureItems.find((item) => item.time === hoveredTime);
  const direction =
    hoveredTime == null
      ? undefined
      : directionItems.find((item) => item.time === hoveredTime);
  const large = candle
    ? candle.largeBuyVolume > 0 || candle.largeSellVolume > 0
    : false;
  const directionScore = direction?.score ?? candle?.directionBias ?? null;
  return (
    <div
      className={`flow-detail-card${candle ? " has-selection" : ""}`}
      aria-live="polite"
      data-testid="flow-detail-card"
    >
      <div className="flow-detail-heading">
        <span>SELECTED FLOW BAR</span>
        {candle ? (
          <time>
            {new Date(candle.time).toLocaleString([], {
              month: "short",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        ) : (
          <em>Hover a candle to inspect</em>
        )}
      </div>
      {candle ? (
        <div className="flow-detail-grid">
          <div>
            <span>BUY VOLUME</span>
            <strong className="green">{compact(candle.buyVolume)}</strong>
          </div>
          <div>
            <span>SELL VOLUME</span>
            <strong className="red">{compact(candle.sellVolume)}</strong>
          </div>
          <div>
            <span>DELTA</span>
            <strong className={candle.delta >= 0 ? "green" : "red"}>
              {candle.delta >= 0 ? "+" : "−"}
              {compact(Math.abs(candle.delta))}
            </strong>
          </div>
          <div>
            <span>CUM. PRESSURE</span>
            <strong
              className={pressure && pressure.flowClose >= 0 ? "green" : "red"}
            >
              {pressure
                ? `${pressure.flowClose >= 0 ? "+" : "−"}${compact(Math.abs(pressure.flowClose))}`
                : "—"}
            </strong>
          </div>
          <div>
            <span>DIRECTION BALANCE</span>
            <strong
              className={
                directionScore != null && directionScore >= 0 ? "green" : "red"
              }
            >
              {directionScore == null
                ? "—"
                : `${directionScore >= 0 ? "+" : "−"}${Math.abs(directionScore).toFixed(2)}`}
            </strong>
          </div>
          <div>
            <span>LARGE-FLOW PROXY</span>
            <strong className={large ? "amber" : "muted"}>
              {large ? "YES" : "NO"}
            </strong>
          </div>
        </div>
      ) : (
        <div className="flow-detail-placeholder">
          Move across either candle panel to synchronize the crosshair and
          reveal buy/sell execution detail.
        </div>
      )}
    </div>
  );
}

function CandleCountdown({
  interval,
  candleTime,
}: {
  interval: string;
  candleTime: number | null;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const candleCloseAt =
    candleTime == null
      ? null
      : (() => {
          const count = Number.parseInt(interval, 10);
          if (interval.endsWith("M")) {
            const date = new Date(candleTime);
            date.setUTCMonth(date.getUTCMonth() + count, 1);
            date.setUTCHours(0, 0, 0, 0);
            return date.getTime();
          }
          const unit = interval.endsWith("W")
            ? 604_800_000
            : interval.endsWith("D")
              ? 86_400_000
              : interval.endsWith("h")
                ? 3_600_000
                : 60_000;
          return candleTime + count * unit;
        })();
  const closeAt =
    candleCloseAt != null && candleCloseAt > now
      ? candleCloseAt
      : (() => {
          const count = Number.parseInt(interval, 10);
          if (interval.endsWith("M")) {
            const date = new Date(now);
            date.setUTCMonth(date.getUTCMonth() + count, 1);
            date.setUTCHours(0, 0, 0, 0);
            return date.getTime();
          }
          if (interval.endsWith("W")) {
            const date = new Date(now);
            date.setUTCHours(0, 0, 0, 0);
            date.setUTCDate(
              date.getUTCDate() + ((8 - date.getUTCDay()) % 7 || 7),
            );
            return date.getTime();
          }
          const unit = interval.endsWith("D")
            ? 86_400_000
            : interval.endsWith("h")
              ? 3_600_000
              : 60_000;
          return (Math.floor(now / (unit * count)) + 1) * unit * count;
        })();
  const secondsLeft =
    closeAt == null ? null : Math.max(0, Math.ceil((closeAt - now) / 1000));
  const days = secondsLeft == null ? 0 : Math.floor(secondsLeft / 86_400);
  const hours =
    secondsLeft == null ? 0 : Math.floor((secondsLeft % 86_400) / 3_600);
  const minutes =
    secondsLeft == null ? 0 : Math.floor((secondsLeft % 3_600) / 60);
  const seconds = secondsLeft == null ? 0 : secondsLeft % 60;
  const time =
    secondsLeft == null
      ? "--:--"
      : days
        ? `${days}d ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
        : hours
          ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
          : `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;

  return (
    <span
      className="candle-countdown"
      aria-label={`Current ${interval} candle closes in ${time}`}
    >
      <small>BAR CLOSE</small>
      <strong>{time}</strong>
    </span>
  );
}

function CandleTimeReadout({ time }: { time: number | null }) {
  if (time == null) return null;
  const date = new Date(time);
  const dateLabel = date.toLocaleDateString([], {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const timeLabel = date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return (
    <span
      className="candle-hover-time"
      role="status"
      aria-label={`Hovered candle opens ${dateLabel} at ${timeLabel} local time`}
    >
      <small>CANDLE OPEN</small>
      <strong>{dateLabel}</strong>
      <time dateTime={date.toISOString()}>
        {timeLabel}
        <span> LOCAL</span>
      </time>
    </span>
  );
}

function Heatmap({
  bids,
  asks,
  price,
}: {
  bids: DepthLevel[];
  asks: DepthLevel[];
  price: number | null;
}) {
  const levels = [...asks.slice(0, 18).reverse(), ...bids.slice(0, 18)];
  const maxQty = Math.max(1, ...levels.map((item) => item.qty));
  const [hover, setHover] = useState<DepthLevel | null>(null);
  return (
    <div className="heatmap-wrap">
      {hover && (
        <div className="heatmap-hover">
          <strong>
            {hover.side === "bid" ? "Bid liquidity" : "Ask liquidity"}
          </strong>
          <span>
            {fmt(hover.price, 2)} · {compact(hover.qty)} contracts
          </span>
        </div>
      )}
      <div className="heatmap-grid">
        {levels.length ? (
          levels.map((item, index) => (
            <button
              key={`${item.side}-${item.price}-${index}`}
              className={`heat-row ${item.side}`}
              onMouseEnter={() => setHover(item)}
              onMouseLeave={() => setHover(null)}
              data-testid={`heatmap-level-${item.side}-${index}`}
            >
              <span className="heat-price">{fmt(item.price, 2)}</span>
              <span className="heat-track">
                <i
                  style={{
                    width: `${Math.max(5, (item.qty / maxQty) * 100)}%`,
                  }}
                />
              </span>
              <span className="heat-qty">{compact(item.qty)}</span>
            </button>
          ))
        ) : (
          <div className="empty-state">
            <BookOpen size={20} />
            <span>Depth levels will appear when the stream connects.</span>
          </div>
        )}
      </div>
      {price && (
        <div
          className="price-marker"
          style={{
            top: `${(asks.length / Math.max(1, levels.length)) * 100}%`,
          }}
        >
          <span /> {fmt(price, 2)}
        </div>
      )}
      <div className="heat-legend">
        <span>
          <i className="ask-swatch" /> ask liquidity
        </span>
        <span>
          <i className="bid-swatch" /> bid liquidity
        </span>
        <span>
          <Tip>
            Bars show relative resting quantity across the visible order book.
            This is not executed volume.
          </Tip>{" "}
          hover a row for detail
        </span>
      </div>
    </div>
  );
}

function Orderbook({ bids, asks }: { bids: DepthLevel[]; asks: DepthLevel[] }) {
  const bidTotal = bids.slice(0, 15).reduce((sum, item) => sum + item.qty, 0);
  const askTotal = asks.slice(0, 15).reduce((sum, item) => sum + item.qty, 0);
  const total = bidTotal + askTotal;
  const ratio = total ? (bidTotal / total) * 100 : null;
  return (
    <Panel
      title="ORDERBOOK IMBALANCE"
      hint="Visible depth is grouped from the live depth@100ms stream. Imbalance compares the top 15 bid and ask levels."
    >
      <div className="imbalance-head">
        <strong>{ratio == null ? "—" : `${ratio.toFixed(1)}%`}</strong>
        <span>bid-side share</span>
        <b className={ratio != null && ratio > 50 ? "green" : "red"}>
          {ratio == null ? "—" : ratio > 50 ? "BUY WALL" : "SELL WALL"}
        </b>
      </div>
      <div className="imbalance-track">
        <i style={{ width: `${ratio ?? 50}%` }} />
      </div>
      <div className="imbalance-labels">
        <span>
          Bids <b>{compact(bidTotal)}</b>
        </span>
        <span>
          Asks <b>{compact(askTotal)}</b>
        </span>
      </div>
    </Panel>
  );
}

function Tape({ trades }: { trades: Trade[] }) {
  return (
    <Panel
      title="RECENT TRADE TAPE"
      hint="Each row is one aggregate trade from Binance. Buy means the taker lifted the ask; sell means the taker hit the bid."
    >
      <div className="tape-head">
        <span>TIME</span>
        <span>SIDE</span>
        <span>PRICE</span>
        <span>SIZE</span>
      </div>
      <div className="tape">
        {trades.length ? (
          trades.slice(0, 22).map((trade) => (
            <div className="tape-row" key={trade.id}>
              <span>
                {new Date(trade.time).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}
              </span>
              <b className={trade.side === "buy" ? "green" : "red"}>
                {trade.side.toUpperCase()}
              </b>
              <span>{fmt(trade.price, 2)}</span>
              <strong>{trade.qty.toFixed(4)}</strong>
            </div>
          ))
        ) : (
          <div className="empty-state compact-empty">
            <Activity size={18} />
            <span>Trade tape is waiting for live aggTrade messages.</span>
          </div>
        )}
      </div>
    </Panel>
  );
}

function HeavyFlow({
  trades,
  liquidations,
}: {
  trades: Trade[];
  liquidations: Liquidation[];
}) {
  const largeTrades = trades.filter((trade) => trade.isLarge).slice(0, 8);
  return (
    <Panel
      title="LARGE-FLOW / LIQUIDATION RADAR"
      hint="Large aggressive prints are a size proxy. Liquidations come from Binance's public forceOrder stream. Neither identifies an institution."
    >
      <div className="large-flow-note">
        INSTITUTIONAL-SIZE PROXY{" "}
        <Tip>
          Unusually large taker trades relative to the current stream baseline.
        </Tip>
        <span className="radar-count">{liquidations.length} liquidations</span>
      </div>
      <div className="large-flow-list">
        {largeTrades.length || liquidations.length ? (
          [
            ...largeTrades.map((trade) => (
              <div className="large-flow-row" key={`large-${trade.id}`}>
                <span className={`large-flow-badge ${trade.side}`}>
                  {trade.side === "buy" ? "BUY" : "SELL"}
                </span>
                <strong>{compact(trade.notional)} USDT</strong>
                <span>{fmt(trade.price, 2)}</span>
                <time>
                  {new Date(trade.time).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}
                </time>
              </div>
            )),
            ...liquidations.slice(0, 4).map((order) => (
              <div
                className="large-flow-row liquidation-row"
                key={`liquidation-${order.id}`}
              >
                <span className="large-flow-badge liquidation">LIQ</span>
                <strong>{compact(order.notional)} USDT</strong>
                <span>{fmt(order.price, 2)}</span>
                <time>
                  {new Date(order.time).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}
                </time>
              </div>
            )),
          ]
        ) : (
          <div className="empty-small">
            Large prints and liquidations will appear here as they arrive.
          </div>
        )}
      </div>
    </Panel>
  );
}

function AppShell() {
  const [symbol, setSymbol] = useState("BTCUSDT");
  const [contractType, setContractType] = useState<ContractType>("usdt-m");
  const [biasSymbol, setBiasSymbol] = useState("BTCUSDT");
  const biasData = usePerpetualBias(biasSymbol, contractType);
  const [interval, setInterval] = useState("5m");
  const [overviewExpanded, setOverviewExpanded] = useState(true);
  const [hoveredTime, setHoveredTime] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [compactMode, setCompactMode] = useState(false);
  const [focusPreviewOpen, setFocusPreviewOpen] = useState(false);
  const [rightPanelTab, setRightPanelTab] = useState<"book" | "flow" | "plan">(
    "book",
  );
  const [secondaryOpen, setSecondaryOpen] = useState(false);
  const [favorites, setFavorites] = useState<string[]>(["BTCUSDT", "ETHUSDT"]);
  const [visibleCount, setVisibleCount] = useState(70);
  const [windowEnd, setWindowEnd] = useState(0);
  const [chartFullscreen, setChartFullscreen] = useState(false);
  const [poiLimitOverlay, setPoiLimitOverlay] = useState(true);
  const [showPoiWatchBadges, setShowPoiWatchBadges] = useState(true);
  const [showPoiDepthBadges, setShowPoiDepthBadges] = useState(true);
  const [icebergAlerts, setIcebergAlerts] = useState<IcebergAlert[]>([]);
  const [maxPositionUsd, setMaxPositionUsd] = useState(10_000);
  const [latestOrderflowSignal, setLatestOrderflowSignal] =
    useState<EvaluatedSignal | null>(null);
  const [orderflowSignalLog, setOrderflowSignalLog] = useState<EvaluatedSignal[]>(
    [],
  );
  const processedOrderflowBarRef = useRef("");
  useEffect(() => {
    setLatestOrderflowSignal(null);
  }, [contractType, interval, symbol]);
  const limitBoxValuesRef = useRef<LimitBoxValues>({
    symbol: "",
    buy: null,
    sell: null,
  });
  const [riskLevels, setRiskLevels] = useState<RiskLevels>({
    entry: null,
    stop: null,
    target: null,
  });
  const [indicatorVisibility, setIndicatorVisibility] =
    useState<IndicatorVisibility>(defaultIndicatorVisibility);
  const { symbols } = usePerpetualSymbols(contractType);
  const openInterestData = useOpenInterest(symbols, contractType);
  useEffect(() => {
    if (
      !symbols.length ||
      symbols.some((item) => item.symbol === biasSymbol)
    ) {
      return;
    }
    const selected = symbols.find((item) => item.symbol === symbol);
    setBiasSymbol(selected?.symbol ?? symbols[0]!.symbol);
  }, [biasSymbol, symbol, symbols]);
  const currentSymbolInfo = symbols.find((item) => item.symbol === symbol);
  const quoteAsset =
    currentSymbolInfo?.quoteAsset ??
    (contractType === "usdt-m" ? "USDT" : "USD");
  const {
    candles,
    bids,
    asks,
    depthChanges,
    trades,
    tradeHistory,
    tradeHistoryStatus,
    tradeHistoryMessage,
    aggressiveFlow,
    tradeFeedMode,
    tradeFeedError,
    levelExecutions,
    liquidations,
    price,
    change,
    quoteVolume,
    status,
    lastMessageAt,
    latencyMs,
    reconnect,
  } = useBinanceMarket(
    symbol,
    interval,
    paused,
    contractType,
    currentSymbolInfo?.contractSize ?? null,
  );
  const divergenceTimeframe = normalizeTimeframe(interval);
  const {
    alerts: divergenceAlerts,
    usedFallbackSubBars: divergenceUsedFallback,
    acknowledge: acknowledgeDivergence,
    muteTimeframe: muteDivergenceTimeframe,
  } = useDivergenceAlerts(
    symbol,
    divergenceTimeframe,
    candles,
    [divergenceTimeframe],
  );
  const publishLimitBoxValues = useCallback(
    (values: { symbol: string; buy: number | null; sell: number | null }) => {
      limitBoxValuesRef.current = values;
    },
    [],
  );
  const getLimitBoxValues = useCallback(() => limitBoxValuesRef.current, []);
  const priceTickSize = currentSymbolInfo?.priceTickSize ?? null;
  const absorptionShield = useAbsorptionShield({
    symbol,
    interval,
    contractType,
    candles,
    bids,
    asks,
    trades: tradeHistory,
    currentPrice: price,
    priceTickSize,
    marketStatus: status,
    tradeFeedMode,
    lastMessageAt,
    enabled: poiLimitOverlay,
  });
  const trapToTrigger = useMemo(
    () =>
      detectTrapToTriggerSetup({
        symbol,
        candles,
        pois: absorptionShield.pois,
        states: absorptionShield.states,
        currentPrice: price,
        priceTickSize,
      }),
    [
      absorptionShield.pois,
      absorptionShield.states,
      candles,
      price,
      priceTickSize,
      symbol,
    ],
  );
  const setupConfluence = useMemo(
    () =>
      evaluateSetupConfluence({
        setup: trapToTrigger,
        candles,
        bids,
        asks,
        marketStatus: status,
        tradeFeedMode,
        lastMessageAt,
      }),
    [asks, bids, candles, lastMessageAt, status, tradeFeedMode, trapToTrigger],
  );
  const pulse = useMarketPulse(symbol, contractType);
  const orderflowPois = useMemo(
    () => buildActiveAbsorptionPois(candles),
    [candles],
  );
  const orderflowTelemetry = useOrderflowTelemetry(
    symbol,
    contractType,
    paused,
  );
  const orderflowSnapshot = useMemo(
    () =>
      buildOrderflowSnapshot({
        symbol,
        interval,
        candles,
        pois: orderflowPois,
        telemetry: orderflowTelemetry,
      }),
    [
      candles,
      interval,
      orderflowPois,
      orderflowTelemetry,
      symbol,
    ],
  );
  useEffect(() => {
    if (
      !orderflowSnapshot ||
      !orderflowSnapshot.barClosed ||
      !orderflowSnapshot.nearPoi
    ) {
      return;
    }
    const barKey = `${symbol}:${interval}:${orderflowSnapshot.barTime}`;
    if (processedOrderflowBarRef.current === barKey) return;
    processedOrderflowBarRef.current = barKey;
    const signal = evaluateOrderflowSignal(orderflowSnapshot);
    setLatestOrderflowSignal(signal);
    setOrderflowSignalLog((current) => [signal, ...current].slice(0, 20));
  }, [interval, orderflowSnapshot, symbol]);
  const orderflowRoute = useMemo(
    () =>
      latestOrderflowSignal
        ? routeSignal(
            latestOrderflowSignal,
            maxPositionUsd,
            maxPositionUsd,
          )
        : null,
    [latestOrderflowSignal, maxPositionUsd],
  );
  const events = useMemo(() => detectFlowEvents(candles), [candles]);
  const absorptionAnalysis = useMemo(
    () => analyzeAbsorption(candles, trades, [...bids, ...asks]),
    [asks, bids, candles, trades],
  );
  const imbalance = useMemo(() => stackedImbalance(bids, asks), [asks, bids]);
  const effectiveEnd =
    windowEnd === 0
      ? candles.length
      : Math.min(candles.length, Math.max(visibleCount, windowEnd));
  const effectiveStart = Math.max(0, effectiveEnd - visibleCount);
  const toggleFavorite = (value: string) =>
    setFavorites((items) =>
      items.includes(value)
        ? items.filter((item) => item !== value)
        : [...items, value],
    );
  const changeInterval = (value: string) => {
    setHoveredTime(null);
    setWindowEnd(0);
    setInterval(value);
  };
  const selectSymbol = useCallback((value: string) => {
    setHoveredTime(null);
    setWindowEnd(0);
    setSymbol(value);
  }, []);
  const changeContract = (value: ContractType) => {
    setContractType(value);
    setHoveredTime(null);
    setWindowEnd(0);
    setSymbol(value === "usdt-m" ? "BTCUSDT" : "BTCUSD_PERP");
  };
  const bestBid = bids[0]?.price;
  const bestAsk = asks[0]?.price;
  useEffect(() => {
    if (!chartFullscreen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setChartFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chartFullscreen]);
  const panChart = (deltaBars: number) => {
    setWindowEnd((current) => {
      const end = current === 0 ? candles.length : current;
      return Math.max(visibleCount, Math.min(candles.length, end + deltaBars));
    });
  };
  const zoomChart = (delta: number) => {
    setVisibleCount((current) => {
      const next = Math.max(30, Math.min(1000, current + delta * 10));
      setWindowEnd((end) =>
        end === 0 ? 0 : Math.max(next, Math.min(candles.length, end)),
      );
      return next;
    });
  };
  const toggleIndicator = (key: IndicatorKey) =>
    setIndicatorVisibility((current) => ({ ...current, [key]: !current[key] }));
  const openLiquidationModule = () => {
    setFocusPreviewOpen(false);
    setChartFullscreen(false);
    setSecondaryOpen(true);
    window.setTimeout(
      () =>
        document
          .getElementById("liquidation-analytics")
          ?.scrollIntoView({ behavior: "smooth", block: "start" }),
      100,
    );
  };
  const exploreLiveChart = () =>
    document
      .getElementById("price-action")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  const openFocusPreview = () => {
    setFocusPreviewOpen(true);
    window.setTimeout(
      () =>
        document
          .getElementById("nextgen-preview")
          ?.scrollIntoView({ behavior: "smooth", block: "start" }),
      100,
    );
  };

  return (
    <main
      className={`${compactMode ? "terminal compact" : "terminal"}${chartFullscreen ? " chart-fullscreen" : ""}${secondaryOpen ? " secondary-open" : ""}`}
    >
      <TopBar
        {...{
          symbol,
          setSymbol: selectSymbol,
          interval,
          setInterval: changeInterval,
          favorites,
          onFavorite: toggleFavorite,
          symbols,
          contractType,
          setContractType: changeContract,
          status,
          lastMessageAt,
          latencyMs,
          onReconnect: reconnect,
          paused,
          onPause: () => setPaused((value) => !value),
          compactMode,
          onCompact: () => setCompactMode((value) => !value),
          secondaryOpen,
          onSecondary: () => setSecondaryOpen((value) => !value),
          onLiquidation: openLiquidationModule,
          focusLayout: focusPreviewOpen,
          onToggleLayout: openFocusPreview,
        }}
      />
      <OrderflowStatusBadge
        signal={latestOrderflowSignal}
        route={orderflowRoute}
      />
      <details
        id="nextgen-preview"
        className="focus-preview"
        open={focusPreviewOpen}
        onToggle={(event) => setFocusPreviewOpen(event.currentTarget.open)}
      >
        <summary className="focus-preview-summary">
          NEXT-GENERATION WORKSPACE PREVIEW{" "}
          <small>Separate layout · shared live market data</small>
          <ChevronDown size={14} />
        </summary>
        {focusPreviewOpen && (
          <>
            <div className="focus-preview-marketbar">
              <div>
                <strong>{symbol}</strong>
                <span>
                  {contractType.toUpperCase()} PERPETUAL · {interval}
                </span>
              </div>
              <strong className={change != null && change >= 0 ? "up" : "down"}>
                {fmt(price, price && price > 1000 ? 2 : 4)}
              </strong>
              <span className={change != null && change >= 0 ? "up" : "down"}>
                {change == null
                  ? "—"
                  : `${change >= 0 ? "+" : ""}${fmt(change)}%`}
              </span>
              <div className="focus-preview-timeframes">
                {["1m", "5m", "15m", "1h", "4h"].map((item) => (
                  <button
                    key={item}
                    className={interval === item ? "active" : ""}
                    onClick={() => changeInterval(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
              <span className={`focus-feed-state ${status}`}>
                <i />
                {status.toUpperCase()}
              </span>
            </div>
            <div className="focus-shell">
              <nav className="focus-rail" aria-label="Terminal navigation">
                <div className="focus-rail-brand" aria-hidden="true">
                  C
                </div>
                <button
                  className="active"
                  aria-label="Trade workspace"
                  title="Trade workspace"
                  onClick={() =>
                    document
                      .getElementById("price-action")
                      ?.scrollIntoView({ behavior: "smooth", block: "start" })
                  }
                >
                  <Activity size={17} />
                </button>
                <button
                  aria-label="All markets and analytics"
                  title="Return to original dashboard"
                  onClick={() => {
                    setFocusPreviewOpen(false);
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                >
                  <ArrowDownUp size={17} />
                </button>
                <button
                  aria-label="Liquidation analytics"
                  title="Liquidation analytics"
                  onClick={openLiquidationModule}
                >
                  <Flame size={17} />
                </button>
                <button
                  aria-label="Trade plan"
                  title="Trade plan"
                  onClick={() => setRightPanelTab("plan")}
                >
                  <ShieldCheck size={17} />
                </button>
                <span className="focus-rail-spacer" />
                <button
                  aria-label="Return to original dashboard"
                  title="Return to original dashboard"
                  onClick={() => {
                    setFocusPreviewOpen(false);
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                >
                  <Grid2X2 size={16} />
                </button>
              </nav>
              <aside className="focus-left">
                <section className="focus-panel focus-setup">
                  <header className="focus-panel-title">
                    <span>LIVE SETUP / CONFLUENCE</span>
                    <small>
                      {status === "connected"
                        ? "PUBLIC FEED"
                        : status.toUpperCase()}
                    </small>
                  </header>
                  <TradeSetupCard
                    setup={trapToTrigger}
                    confluence={setupConfluence}
                  />
                </section>
                <FocusedBiasPanel
                  symbol={biasSymbol}
                  rows={biasData.rows}
                  error={biasData.error}
                />
                <div className="focus-regime">
                  <MarketRegimeDetector
                    {...{
                      symbol,
                      candles,
                      bids,
                      asks,
                      trades,
                      liquidations,
                      status,
                      price,
                      lastMessageAt,
                      pulse,
                    }}
                  />
                </div>
                <div className="focus-risk-note">
                  <ShieldCheck size={13} />
                  <span>
                    Analysis only. No account connection or order execution.
                  </span>
                </div>
              </aside>
              <section className="focus-center">
                <div className="focus-price-strip">
                  <div>
                    <span className="focus-symbol">{symbol}</span>
                    <small>
                      {contractType.toUpperCase()} PERPETUAL · {interval}
                    </small>
                  </div>
                  <strong
                    className={change != null && change >= 0 ? "up" : "down"}
                  >
                    {fmt(price, price && price > 1000 ? 2 : 4)}
                  </strong>
                  <span
                    className={change != null && change >= 0 ? "up" : "down"}
                  >
                    {change == null
                      ? "—"
                      : `${change >= 0 ? "+" : ""}${fmt(change)}%`}
                  </span>
                  <span className={`focus-feed-state ${status}`}>
                    <i />
                    {status.toUpperCase()}
                  </span>
                </div>
                <Panel
                  id="price-action"
                  title="PRIMARY PRICE ACTION"
                  hint="Live Binance futures candles, orderbook liquidity, volume profile, VWAP and setup overlays."
                >
                  <div className="focus-chart-toolbar">
                    <span>
                      {symbol} · {interval}{" "}
                      <small>
                        {candles.length
                          ? `${candles.length} candles`
                          : "waiting for candles"}
                      </small>
                    </span>
                    <div>
                      <button
                        className={poiLimitOverlay ? "selected" : ""}
                        onClick={() => setPoiLimitOverlay((value) => !value)}
                        aria-pressed={poiLimitOverlay}
                      >
                        POI {poiLimitOverlay ? "ON" : "OFF"}
                      </button>
                      <button
                        className={showPoiDepthBadges ? "selected" : ""}
                        onClick={() => setShowPoiDepthBadges((value) => !value)}
                        aria-pressed={showPoiDepthBadges}
                      >
                        DEPTH {showPoiDepthBadges ? "ON" : "OFF"}
                      </button>
                      <CandleCountdown
                        interval={interval}
                        candleTime={candles[candles.length - 1]?.time ?? null}
                      />
                    </div>
                  </div>
                  <ChartNavigation
                    candles={candles}
                    visibleCount={visibleCount}
                    onVisibleCount={(value) => {
                      setVisibleCount(value);
                      setWindowEnd(0);
                    }}
                    windowEnd={effectiveEnd}
                    onWindowEnd={setWindowEnd}
                  />
                  <CandleChart
                    symbol={symbol}
                    candles={candles}
                    compactMode={compactMode}
                    interval={interval}
                    bids={bids}
                    asks={asks}
                    trades={trades}
                    aggressiveFlow={aggressiveFlow}
                    tradeFeedMode={tradeFeedMode}
                    quoteAsset={quoteAsset}
                    levelExecutions={levelExecutions}
                    price={price}
                    events={events}
                    absorptionZones={
                      indicatorVisibility.absorptionZones
                        ? absorptionAnalysis.zones
                        : []
                    }
                    icebergAlerts={
                      indicatorVisibility.icebergOrders ? icebergAlerts : []
                    }
                    visibility={indicatorVisibility}
                    poiLimitOverlay={poiLimitOverlay}
                    onLimitBoxValues={publishLimitBoxValues}
                    hoveredTime={hoveredTime}
                    onHover={setHoveredTime}
                    onPan={panChart}
                    onZoom={zoomChart}
                    riskLevels={riskLevels}
                    onRiskChange={setRiskLevels}
                    visibleStart={effectiveStart}
                    visibleEnd={effectiveEnd}
                    scaleMode="linear"
                    autoFit
                  />
                  <PoiDepthLimitBadgesOverlay
                    enabled={
                      showPoiDepthBadges &&
                      poiLimitOverlay &&
                      indicatorVisibility.liquidityWalls
                    }
                    candles={candles.slice(effectiveStart, effectiveEnd)}
                    bids={bids}
                    asks={asks}
                    currentPrice={
                      price ??
                      trades[0]?.price ??
                      candles[candles.length - 1]?.close ??
                      null
                    }
                    priceTickSize={priceTickSize}
                    compactMode={compactMode}
                  />
                  <PriceScaleOverlay
                    enabled
                    candles={candles}
                    visibleStart={effectiveStart}
                    visibleEnd={effectiveEnd}
                    compactMode={compactMode}
                    currentPrice={price ?? trades[0]?.price ?? null}
                    priceTickSize={priceTickSize}
                  />
                  <TrapToTriggerOverlay
                    enabled={poiLimitOverlay && contractType === "usdt-m"}
                    candles={candles}
                    visibleStart={effectiveStart}
                    visibleEnd={effectiveEnd}
                    compactMode={compactMode}
                    setup={trapToTrigger}
                  />
                  <div className="chart-study-strip">
                    <span>
                      <i className="study-line vwap-line" /> SESSION VWAP
                    </span>
                    <span>
                      <i className="study-line wall-line" /> LIQUIDITY WALLS
                    </span>
                    <span>
                      <i className="study-line poc-line" /> POC / VOLUME PROFILE
                    </span>
                  </div>
                </Panel>
                <div className="focus-pulse">
                  <MarketPulseBar {...pulse} imbalance={imbalance} />
                </div>
                <div className="focus-advanced-link">
                  <span>
                    ORDER FLOW · FOOTPRINT · PROFILES · SPOOFING · ICEBERG
                  </span>
                  <button
                    onClick={() => {
                      setFocusPreviewOpen(false);
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                  >
                    RETURN TO ORIGINAL DASHBOARD <ArrowDownUp size={12} />
                  </button>
                </div>
              </section>
              <aside className="focus-right">
                <div
                  className="focus-right-tabs"
                  role="tablist"
                  aria-label="Execution data panels"
                >
                  <button
                    role="tab"
                    aria-selected={rightPanelTab === "book"}
                    className={rightPanelTab === "book" ? "active" : ""}
                    onClick={() => setRightPanelTab("book")}
                  >
                    ORDERBOOK
                  </button>
                  <button
                    role="tab"
                    aria-selected={rightPanelTab === "flow"}
                    className={rightPanelTab === "flow" ? "active" : ""}
                    onClick={() => setRightPanelTab("flow")}
                  >
                    FLOW TAPE
                  </button>
                  <button
                    role="tab"
                    aria-selected={rightPanelTab === "plan"}
                    className={rightPanelTab === "plan" ? "active" : ""}
                    onClick={() => setRightPanelTab("plan")}
                  >
                    PLAN
                  </button>
                </div>
                <div className="focus-right-content">
                  {rightPanelTab === "book" && (
                    <>
                      <Orderbook {...{ bids, asks }} />
                      <Panel
                        title="LIVE DEPTH"
                        hint="Visible Binance futures depth; displayed size can change or be cancelled."
                      >
                        <Heatmap {...{ bids, asks, price }} />
                      </Panel>
                    </>
                  )}
                  {rightPanelTab === "flow" && (
                    <>
                      <div id="recent-tape">
                        <Tape trades={trades} />
                      </div>
                      <HeavyFlow trades={trades} liquidations={liquidations} />
                    </>
                  )}
                  {rightPanelTab === "plan" && (
                    <div id="risk-execution">
                      <RiskCalculator
                        price={price}
                        levels={riskLevels}
                        onChange={setRiskLevels}
                      />
                    </div>
                  )}
                </div>
              </aside>
              <footer className="focus-footer">
                <span>
                  <i className={`focus-footer-dot ${status}`} /> BINANCE PUBLIC
                  DATA
                </span>
                <span>
                  LATENCY{" "}
                  <b>
                    {status === "connected" && latencyMs != null
                      ? `~${Math.round(latencyMs)} ms`
                      : "—"}
                  </b>
                </span>
                <span>
                  OPEN INTEREST <b>{compact(pulse.openInterest)}</b>
                </span>
                <span>
                  FUNDING{" "}
                  <b>
                    {pulse.fundingRate == null
                      ? "—"
                      : `${(pulse.fundingRate * 100).toFixed(4)}%`}
                  </b>
                </span>
                <span>NO AUTO EXECUTION</span>
              </footer>
            </div>
          </>
        )}
      </details>
      <div className="workspace">
        <TerminalOverview
          expanded={overviewExpanded}
          onToggle={() => setOverviewExpanded((value) => !value)}
          onExplore={exploreLiveChart}
        />
        <AuctionDesk
          symbol={symbol}
          price={price}
          candles={candles}
          status={status}
        />
        <div className="terminal-body">
          <div className="main-grid">
            <div className="left-column flow-panel-stack">
              <MemoVolumeScreener
                symbols={symbols}
                selected={symbol}
                onSelect={selectSymbol}
              />
              <MemoOpenInterestScreener
                symbols={symbols}
                contractType={contractType}
                selected={symbol}
                onSelect={selectSymbol}
                markets={openInterestData.markets}
                feed={openInterestData.feed}
              />
              <MemoMoveRadar
                symbols={symbols}
                contractType={contractType}
                selected={symbol}
                onSelect={selectSymbol}
                openInterestMarkets={openInterestData.markets}
              />
              <MultiTimeframeBias
                symbol={biasSymbol}
                symbolOptions={symbols.map((item) => item.symbol)}
                onSelectSymbol={setBiasSymbol}
                {...biasData}
              />
              <IndicatorControlPanel
                visibility={indicatorVisibility}
                onChange={toggleIndicator}
              />
              <PoiLiveRead
                symbol={symbol}
                interval={interval}
                contractType={contractType}
                price={price}
                priceTickSize={priceTickSize}
                trades={tradeHistory}
                bids={bids}
                asks={asks}
                depthChanges={depthChanges}
                pois={absorptionShield.pois}
                states={absorptionShield.states}
                status={status}
                tradeFeedMode={tradeFeedMode}
              />
              <ChartNavigation
                candles={candles}
                visibleCount={visibleCount}
                onVisibleCount={(value) => {
                  setVisibleCount(value);
                  setWindowEnd(0);
                }}
                windowEnd={effectiveEnd}
                onWindowEnd={setWindowEnd}
              />
              <Panel
                id="price-action"
                title="Coin Price Chart (e.g., BTC/USDT Perpetual)"
                hint="Live OHLC price action with volume profile, point of control and visible orderbook liquidity walls."
              >
                <div className="flow-module-head price-chart-head">
                  <div className="price-chart-symbol-controls">
                    <span className="instrument-label">
                      {symbol} <small>· {interval}</small>
                    </span>
                    <div
                      className="control-group timeframes chart-timeframes"
                      role="group"
                      aria-label="Chart timeframes"
                    >
                      {timeframes.map((item) => (
                        <button
                          key={item}
                          className={interval === item ? "active" : ""}
                          onClick={() => setInterval(item)}
                          aria-label={`${item} chart timeframe`}
                          aria-pressed={interval === item}
                          data-testid={`chart-timeframe-${item}`}
                        >
                          {item}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="chart-header-actions">
                    <span className="chart-inline-meta">
                      <span className="legend-green" /> BULL{" "}
                      <span className="legend-red" /> BEAR
                    </span>
                    <span className="live-tag">
                      <i /> LIVE
                    </span>
                    <CandleTimeReadout time={hoveredTime} />
                    <CandleCountdown
                      interval={interval}
                      candleTime={candles[candles.length - 1]?.time ?? null}
                    />
                    <button
                      className={`poi-limit-toggle ${poiLimitOverlay ? "active" : ""}`}
                      onClick={() => setPoiLimitOverlay((value) => !value)}
                      aria-pressed={poiLimitOverlay}
                      title="Toggle POI limit order amounts on the price chart"
                      data-testid="toggle-poi-limit-overlay"
                    >
                      POI LIMITS <span>{poiLimitOverlay ? "ON" : "OFF"}</span>
                    </button>
                    <button
                      className={`poi-watch-toggle ${showPoiWatchBadges ? "active" : ""}`}
                      onClick={() => setShowPoiWatchBadges((value) => !value)}
                      aria-pressed={showPoiWatchBadges}
                      title="Show or hide POI WATCH BID/ASK badges"
                      aria-label={
                        showPoiWatchBadges
                          ? "Hide POI watch badges"
                          : "Show POI watch badges"
                      }
                      data-testid="toggle-poi-watch-badges"
                    >
                      POI WATCH <span>{showPoiWatchBadges ? "ON" : "OFF"}</span>
                    </button>
                    <button
                      className={`poi-limit-toggle ${showPoiDepthBadges ? "active" : ""}`}
                      onClick={() => setShowPoiDepthBadges((value) => !value)}
                      aria-pressed={showPoiDepthBadges}
                      title="Show or hide the additional three bid and ask depth badges"
                      aria-label={
                        showPoiDepthBadges
                          ? "Hide additional depth badges"
                          : "Show additional depth badges"
                      }
                      data-testid="toggle-poi-depth-badges"
                    >
                      DEPTH 3× <span>{showPoiDepthBadges ? "ON" : "OFF"}</span>
                    </button>
                    <LimitBoxAlertControl
                      symbol={symbol}
                      getBoxValues={getLimitBoxValues}
                      absorptionStates={absorptionShield.states}
                      tradeSetup={trapToTrigger}
                    />
                    <button
                      className="chart-fullscreen-button"
                      onClick={() => setChartFullscreen((value) => !value)}
                      title={
                        chartFullscreen
                          ? "Restore terminal layout"
                          : "Expand chart"
                      }
                      data-testid={
                        chartFullscreen
                          ? "button-chart-restore"
                          : "button-chart-fullscreen"
                      }
                    >
                      {chartFullscreen ? (
                        <Minimize2 size={13} />
                      ) : (
                        <Expand size={13} />
                      )}
                      {chartFullscreen ? "RESTORE" : "FULLSCREEN"}
                    </button>
                  </div>
                </div>
                <div className="flow-module-subtitle">
                  OHLC price action · volume profile / POC · DOM liquidity walls
                </div>
                <TradeSetupCard
                  setup={trapToTrigger}
                  confluence={setupConfluence}
                />
                <CandleChart
                  symbol={symbol}
                  candles={candles}
                  compactMode={compactMode}
                  interval={interval}
                  bids={bids}
                  asks={asks}
                  trades={trades}
                  aggressiveFlow={aggressiveFlow}
                  tradeFeedMode={tradeFeedMode}
                  quoteAsset={quoteAsset}
                  levelExecutions={levelExecutions}
                  price={price}
                  events={events}
                  absorptionZones={
                    indicatorVisibility.absorptionZones
                      ? absorptionAnalysis.zones
                      : []
                  }
                  icebergAlerts={
                    indicatorVisibility.icebergOrders ? icebergAlerts : []
                  }
                  visibility={indicatorVisibility}
                  poiLimitOverlay={poiLimitOverlay}
                  onLimitBoxValues={publishLimitBoxValues}
                  hoveredTime={hoveredTime}
                  onHover={setHoveredTime}
                  onPan={panChart}
                  onZoom={zoomChart}
                  riskLevels={riskLevels}
                  onRiskChange={setRiskLevels}
                  visibleStart={effectiveStart}
                  visibleEnd={effectiveEnd}
                  scaleMode="linear"
                  autoFit
                />
                <PoiDepthLimitBadgesOverlay
                  enabled={
                    showPoiDepthBadges &&
                    poiLimitOverlay &&
                    indicatorVisibility.liquidityWalls
                  }
                  candles={candles.slice(effectiveStart, effectiveEnd)}
                  bids={bids}
                  asks={asks}
                  currentPrice={
                    price ??
                    trades[0]?.price ??
                    candles[candles.length - 1]?.close ??
                    null
                  }
                  priceTickSize={priceTickSize}
                  compactMode={compactMode}
                />
                <PriceScaleOverlay
                  enabled
                  candles={candles}
                  visibleStart={effectiveStart}
                  visibleEnd={effectiveEnd}
                  compactMode={compactMode}
                  currentPrice={price ?? trades[0]?.price ?? null}
                  priceTickSize={priceTickSize}
                />
                <TrapToTriggerOverlay
                  enabled={poiLimitOverlay && contractType === "usdt-m"}
                  candles={candles}
                  visibleStart={effectiveStart}
                  visibleEnd={effectiveEnd}
                  compactMode={compactMode}
                  setup={trapToTrigger}
                />
                <div className="chart-study-strip">
                  <span>
                    <i className="study-line vwap-line" /> SESSION VWAP
                  </span>
                  <span>
                    <i className="study-line wall-line" /> LIQUIDITY WALLS
                  </span>
                  <span>
                    <i className="study-line poc-line" /> POC / 3D BUY-SELL
                    PROFILE
                  </span>
                  <span className="chart-study-note">
                    Green = buy pressure; red = sell pressure
                  </span>
                </div>
              </Panel>
              <Panel
                id="flow-pressure"
                title="CUMULATIVE CANDLE / PRICE PRESSURE"
                hint="The running aggressive-volume balance. Green means buyers are dominant; red means sellers are dominant."
              >
                <div className="flow-module-head">
                  <span className="instrument-label">
                    {symbol} <small>· {interval}</small>
                  </span>
                  <span className="live-tag">
                    <i /> LIVE
                  </span>
                </div>
                <div className="flow-module-subtitle">
                  OHLC structural pressure flow · buyer initiation vs seller
                  rejection and range activity
                </div>
                <FlowCandleChart
                  candles={candles}
                  kind="pressure"
                  compactMode={compactMode}
                  hoveredTime={hoveredTime}
                  onHover={setHoveredTime}
                  visibleStart={effectiveStart}
                  visibleEnd={effectiveEnd}
                />
                <FlowReadout candles={candles} kind="pressure" />
              </Panel>
              <Panel
                id="flow-direction"
                title="CUMULATIVE CANDLE-DIRECTION BALANCE"
                hint="The running direction of sub-bar aggression. Green means buyers are attacking the current market; red means sellers are attacking."
              >
                <div className="flow-module-head">
                  <span className="instrument-label">
                    {symbol} <small>· {interval}</small>
                  </span>
                  <span className="live-tag">
                    <i /> LIVE
                  </span>
                </div>
                <div className="flow-module-subtitle">
                  Sub-bar attack balance · separate from cumulative price
                  pressure
                </div>
                <FlowCandleChart
                  candles={candles}
                  kind="direction"
                  compactMode={compactMode}
                  hoveredTime={hoveredTime}
                  onHover={setHoveredTime}
                  visibleStart={effectiveStart}
                  visibleEnd={effectiveEnd}
                />
                <FlowTimeAxis
                  candles={candles.slice(effectiveStart, effectiveEnd)}
                  interval={interval}
                />
                <FlowReadout candles={candles} kind="direction" />
              </Panel>
              <OrderflowTelemetryPanels
                symbol={symbol}
                interval={interval}
                telemetry={orderflowTelemetry}
              />
              <OrderflowConfluencePanel
                signal={latestOrderflowSignal}
                route={orderflowRoute}
                history={orderflowSignalLog}
                maxPositionUsd={maxPositionUsd}
                onMaxPositionUsdChange={setMaxPositionUsd}
              />
              <Panel
                id="footprint-cluster"
                title="LIVE BID / ASK FOOTPRINT & CLUSTER CHART"
                hint="Per-price bid-hit and ask-lift volumes aggregated from Binance public aggTrade prints. Price levels without captured trade data remain blank; older candle OHLC is not used to invent clusters."
              >
                <FootprintClusterChart
                  symbol={symbol}
                  interval={interval}
                  candles={candles}
                  trades={tradeHistory}
                  feedMode={tradeFeedMode}
                  tradeHistoryStatus={tradeHistoryStatus}
                  tradeHistoryMessage={tradeHistoryMessage}
                  contractType={contractType}
                  quoteAsset={quoteAsset}
                  contractSize={currentSymbolInfo?.contractSize ?? null}
                  tickSize={priceTickSize}
                />
              </Panel>
              <Panel
                id="market-profile"
                title="TPO / COMPOSITE / DYNAMIC PROFILE"
                hint="Time-at-price TPOs, combined session volume and configurable rolling profiles. Values are estimated from available candle OHLC ranges."
              >
                <MarketProfilePanel candles={candles} symbol={symbol} />
              </Panel>
              <Panel
                id="execution-flow-lab"
                title="EXECUTION FLOW LAB"
                hint="Filter public aggregate trades, build synthetic activity bars and inspect taker volume grouped by price. The live trade buffer is limited to 2,000 aggregate prints."
              >
                <ExecutionFlowPanel
                  trades={tradeHistory}
                  symbol={symbol}
                  feedMode={tradeFeedMode}
                  feedError={tradeFeedError}
                />
              </Panel>
              <Panel
                id="spoofing-detection"
                title="SPOOFING DETECTION RADAR"
                hint="Heuristic alerts for large displayed liquidity additions that are rapidly pulled with little matched execution. Aggregate depth cannot prove intent."
              >
                <SpoofingDetectionPanel
                  symbol={symbol}
                  depthChanges={depthChanges}
                  trades={tradeHistory}
                  feedMode={tradeFeedMode}
                />
              </Panel>
              <FlowDetailCard candles={candles} hoveredTime={hoveredTime} />
              <AbsorptionVisualizer
                candles={candles}
                trades={trades}
                depth={[...bids, ...asks]}
                levelExecutions={levelExecutions}
                price={price}
                feedMode={tradeFeedMode}
              />
              <DomVisualizer
                bids={bids}
                asks={asks}
                price={price}
                symbol={symbol}
              />
              <IcebergRadar
                symbols={symbols}
                symbol={symbol.toLowerCase()}
                onSymbolChange={(value) => selectSymbol(value.toUpperCase())}
                onAlert={(alert) =>
                  setIcebergAlerts((current) =>
                    [
                      alert,
                      ...current.filter((item) => item.id !== alert.id),
                    ].slice(0, 80),
                  )
                }
              />
              <div className="lower-grid">
                <Panel
                  title="SESSION READ"
                  hint="A compact read of the current loaded candle set."
                >
                  <div className="session-read">
                    <div>
                      <span>Loaded candles</span>
                      <b>{candles.length || "—"}</b>
                    </div>
                    <div>
                      <span>Range high</span>
                      <b>
                        {candles.length
                          ? fmt(
                              Math.max(...candles.map((item) => item.high)),
                              2,
                            )
                          : "—"}
                      </b>
                    </div>
                    <div>
                      <span>Range low</span>
                      <b>
                        {candles.length
                          ? fmt(Math.min(...candles.map((item) => item.low)), 2)
                          : "—"}
                      </b>
                    </div>
                    <div>
                      <span>Top of book</span>
                      <b>
                        {bestBid && bestAsk
                          ? `${fmt(bestBid, 1)} / ${fmt(bestAsk, 1)}`
                          : "—"}
                      </b>
                    </div>
                  </div>
                </Panel>
                <HeavyFlow trades={trades} liquidations={liquidations} />
                <RiskCalculator
                  price={price}
                  levels={riskLevels}
                  onChange={setRiskLevels}
                />
              </div>
            </div>
            <aside className="right-column secondary-dock">
              <Panel
                id="liquidity-heatmap"
                title="LIQUIDITY HEATMAP"
                hint="A real-time visual of resting bid and ask quantity from the Binance depth stream. Use hover for row details."
              >
                <Heatmap {...{ bids, asks, price }} />
              </Panel>
              <Orderbook {...{ bids, asks }} />
              <div id="recent-tape">
                <Tape trades={trades} />
              </div>
            </aside>
          </div>
        </div>
        <div className="secondary-surfaces">
          <div className="secondary-rail-wrap">
            <MemoModuleRail />
          </div>
          <LiquidationAnalytics
            symbol={symbol}
            contractType={contractType}
            candles={candles}
            binanceLiquidations={liquidations}
            binanceStatus={status}
            binanceLastMessageAt={lastMessageAt}
            binanceLatencyMs={latencyMs}
            price={price}
            enabled={secondaryOpen && !paused}
          />
          <MarketRegimeDetector
            {...{
              symbol,
              candles,
              bids,
              asks,
              trades,
              liquidations,
              status,
              price,
              lastMessageAt,
              pulse,
            }}
          />
          <Overview
            {...{
              symbol,
              price,
              change,
              quoteVolume,
              bids,
              asks,
              candles,
              status,
              onReconnect: reconnect,
            }}
          />
          <MarketPulseBar {...pulse} imbalance={imbalance} />
        </div>
      </div>
      <footer className="disclaimer">
        <span>
          <Sun size={13} /> Public market data only
        </span>
        <span>
          Analytics, not financial advice. Binance streams can disconnect or
          arrive delayed. No execution, account, or private endpoints are used.
        </span>
        <span className="footer-brand">
          CryptoSphere OrdeFlow Terminal / v0.1
        </span>
      </footer>
      <AbsorptionShieldOverlay
        enabled={poiLimitOverlay && contractType === "usdt-m"}
        showWatchBadges={showPoiWatchBadges}
        candles={candles}
        visibleStart={effectiveStart}
        visibleEnd={effectiveEnd}
        compactMode={compactMode}
        currentPrice={price}
        pois={absorptionShield.pois}
        states={absorptionShield.states}
        bids={bids}
        asks={asks}
        trades={trades}
      />
      {divergenceAlerts.slice(0, 1).map((alert) => (
        <PatternAlertPopup
          key={`${alert.id}:${divergenceUsedFallback}`}
          alert={alert}
          usedFallbackSubBars={divergenceUsedFallback}
          onAcknowledge={acknowledgeDivergence}
          onMuteTimeframe={muteDivergenceTimeframe}
          onClose={acknowledgeDivergence}
        />
      ))}
    </main>
  );
}

export default function App() {
  return (
    <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
      <Switch>
        <Route path="/" component={AppShell} />
      </Switch>
    </WouterRouter>
  );
}
