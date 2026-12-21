import { useEffect, useState } from "react";
import { Pause, Play, Radio, RotateCcw } from "lucide-react";
import type {
  ContractType,
  DepthBookChange,
  DepthLevel,
  MarketStatus,
  Trade,
  TradeFeedMode,
} from "@/hooks/use-binance-market";
import type {
  AbsorptionState,
  ActiveAbsorptionPoi,
} from "@/hooks/useAbsorptionShield";
import PoiInteractionScene from "@/components/poi-interaction-scene";

type Props = {
  symbol: string;
  interval: string;
  contractType: ContractType;
  price: number | null;
  priceTickSize: number | null;
  trades: readonly Trade[];
  bids: readonly DepthLevel[];
  asks: readonly DepthLevel[];
  depthChanges: readonly DepthBookChange[];
  pois: readonly ActiveAbsorptionPoi[];
  states: ReadonlyMap<string, AbsorptionState>;
  status: MarketStatus;
  tradeFeedMode: TradeFeedMode;
};

const WINDOW_MS = 5_000;
const PLAYBACK_WINDOW_MS = 15_000;
const PLOT = { left: 28, right: 824, top: 34, bottom: 338 };
const CHART_WIDTH = 900;
const CHART_HEIGHT = 398;
type Playback = { start: number; end: number; cursor: number; speed: number; playing: boolean };
type FeedEvent = {
  key: string;
  time: number;
  title: string;
  detail: string;
  quantity: number;
  tone: "buy" | "sell";
  change: number | null;
};

const formatPrice = (value: number | null, digits = 2) =>
  value == null || !Number.isFinite(value)
    ? "—"
    : value.toLocaleString("en-US", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });

const formatCompact = (value: number) => {
  const absolute = Math.abs(value);
  if (absolute >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (absolute >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (absolute >= 1e3) return `${(value / 1e3).toFixed(2)}K`;
  return value.toFixed(2);
};

const relativeTime = (time: number, reference: number) => {
  const seconds = Math.max(0, Math.floor((reference - time) / 1_000));
  return seconds ? `${seconds}s ago` : "now";
};

function priceDistance(price: number, poi: ActiveAbsorptionPoi) {
  if (price >= poi.zoneLow && price <= poi.zoneHigh) return 0;
  return Math.min(Math.abs(price - poi.zoneLow), Math.abs(price - poi.zoneHigh));
}

function PoiChart({
  trades,
  poi,
  price,
  symbol,
  aggressiveSide,
  priceLabel,
  windowStart,
  windowEnd,
}: {
  trades: readonly Trade[];
  poi: ActiveAbsorptionPoi | null;
  price: number | null;
  symbol: string;
  aggressiveSide: Trade["side"] | null;
  priceLabel: string;
  windowStart: number;
  windowEnd: number;
}) {
  const visible = trades.slice(-72);
  const values = visible.map((trade) => trade.price);
  if (poi) values.push(poi.zoneLow, poi.zoneHigh);
  if (price != null) values.push(price);
  const rawMin = values.length ? Math.min(...values) : 0;
  const rawMax = values.length ? Math.max(...values) : 1;
  const range = Math.max(rawMax - rawMin, Math.abs(rawMax) * 0.0005, 1);
  const min = rawMin - range * 0.1;
  const max = rawMax + range * 0.1;
  const y = (value: number) =>
    PLOT.bottom - ((value - min) / (max - min)) * (PLOT.bottom - PLOT.top);
  const timeRange = Math.max(1, windowEnd - windowStart);
  const points = visible.map((trade, index) => ({
    trade,
    x: PLOT.left + Math.max(0, Math.min(1, (trade.time - windowStart) / timeRange)) * (PLOT.right - PLOT.left),
    y: y(trade.price),
    index,
  }));
  const trajectory = points
    .map((point) => `${point.x},${point.y}`)
    .join(" ");
  const arrowPoints = points.length > 3
    ? [0.35, 0.62, 0.86]
        .map((ratio) => Math.min(points.length - 2, Math.floor((points.length - 1) * ratio)))
        .filter((index, indexList, all) => all.indexOf(index) === indexList)
    : [];
  const zoneTop = poi ? y(poi.zoneHigh) : 0;
  const zoneBottom = poi ? y(poi.zoneLow) : 0;
  const zoneLabel = poi
    ? `${poi.side.toUpperCase()} POI · ${poi.kind.replace("-", " ").toUpperCase()}`
    : "WAITING FOR NEARBY POI";

  return (
    <svg
      className="poi-live-chart"
      viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
      role="img"
      aria-label={`${symbol} aggregate-trade price path with current point of interest`}
    >
      {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
        const gridY = PLOT.top + ratio * (PLOT.bottom - PLOT.top);
        const level = max - ratio * (max - min);
        return (
          <g key={ratio}>
            <line
              x1={PLOT.left}
              x2={PLOT.right}
              y1={gridY}
              y2={gridY}
              className="poi-live-grid"
            />
            <text x="892" y={gridY + 3} textAnchor="end" className="poi-live-axis">
              {formatPrice(level, level >= 1000 ? 0 : 4)}
            </text>
          </g>
        );
      })}
      <defs>
        <marker
          id="poi-live-flow-arrow"
          markerWidth="7"
          markerHeight="7"
          refX="3.5"
          refY="3.5"
          orient="auto"
        >
          <path d="M0 0L7 3.5L0 7Z" className="poi-live-flow-arrow-head" />
        </marker>
      </defs>
      {poi && (
        <>
          <rect
            x={PLOT.left}
            y={zoneTop}
            width={PLOT.right - PLOT.left}
            height={Math.max(4, zoneBottom - zoneTop)}
            className={`poi-live-zone ${poi.side}`}
          />
          <line
            x1={PLOT.left}
            x2={PLOT.right}
            y1={y(poi.price)}
            y2={y(poi.price)}
            className={`poi-live-zone-line ${poi.side}`}
          />
          <rect
            x={PLOT.left + 8}
            y={Math.max(PLOT.top + 4, Math.min(PLOT.bottom - 27, zoneTop + 5))}
            width="206"
            height="22"
            rx="3"
            className={`poi-live-zone-tag ${poi.side}`}
          />
          <text
            x={PLOT.left + 17}
            y={Math.max(PLOT.top + 19, Math.min(PLOT.bottom - 12, zoneTop + 20))}
            className="poi-live-zone-label"
          >
            {zoneLabel}
          </text>
        </>
      )}
      {points.length > 1 && <polyline points={trajectory} className="poi-live-trajectory" />}
      {points.map(({ trade, x, y: pointY, index }) => (
        <circle
          key={`${trade.id}-${trade.time}`}
          cx={x}
          cy={pointY}
          r={index === points.length - 1 ? 3.4 : 2.2}
          className={`poi-live-trade-dot ${trade.side}`}
        />
      ))}
      {aggressiveSide && arrowPoints.length > 0 && (
        <g className={`poi-live-pressure-arrows ${aggressiveSide}`}>
          {arrowPoints.map((index) => {
            const start = points[index];
            const end = points[index + 1];
            return (
              <line
                key={index}
                x1={start.x}
                x2={end.x}
                y1={start.y}
                y2={end.y}
                markerEnd="url(#poi-live-flow-arrow)"
              />
            );
          })}
        </g>
      )}
      {price != null && (
        <>
          <line
            x1={PLOT.left}
            x2={PLOT.right}
            y1={y(price)}
            y2={y(price)}
            className="poi-live-price-line"
          />
          <rect
            x={PLOT.right - 174}
            y={Math.max(PLOT.top, Math.min(PLOT.bottom - 20, y(price) - 10))}
            width="168"
            height="19"
            rx="3"
            className="poi-live-price-tag"
          />
          <text
            x={PLOT.right - 165}
            y={Math.max(PLOT.top + 13, Math.min(PLOT.bottom - 7, y(price) + 3))}
            className="poi-live-price-label"
          >
            {priceLabel} {formatPrice(price)}
          </text>
        </>
      )}
      {[0, 1, 2, 3].map((index) => {
        const ratio = index / 3;
        const x = PLOT.left + ratio * (PLOT.right - PLOT.left);
        const tickTime = windowStart + ratio * (windowEnd - windowStart);
        const label = new Date(tickTime).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
        return <text key={index} x={x} y="365" textAnchor={index === 0 ? "start" : index === 3 ? "end" : "middle"} className="poi-live-time">{label}</text>;
      })}
      {!visible.length && (
        <text x="424" y="185" textAnchor="middle" className="poi-live-empty">
          Waiting for aggregate-trade prints…
        </text>
      )}
    </svg>
  );
}

export default function PoiLiveRead({
  symbol,
  interval,
  contractType,
  price,
  priceTickSize,
  trades,
  bids,
  asks,
  depthChanges,
  pois,
  states,
  status,
  tradeFeedMode,
}: Props) {
  const now = Date.now();
  const [scenarioSide, setScenarioSide] = useState<"ask" | "bid" | null>(null);
  const [playback, setPlayback] = useState<Playback | null>(null);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const replayTimes = [
    ...trades.filter((trade) => trade.symbol === symbol).map((trade) => trade.time),
    ...depthChanges.filter((change) => change.symbol === symbol).map((change) => change.time),
  ].filter((time) => Number.isFinite(time) && time >= now - PLAYBACK_WINDOW_MS && time <= now);
  const replayStart = replayTimes.length ? Math.min(...replayTimes) : now;
  const replayEnd = replayTimes.length ? Math.max(...replayTimes) : now;
  const canReplay = contractType === "usdt-m" && replayTimes.length > 1 && replayEnd > replayStart;

  useEffect(() => {
    if (!playback?.playing) return;
    const timer = window.setInterval(() => {
      setPlayback((current) => {
        if (!current?.playing) return current;
        const cursor = Math.min(current.end, current.cursor + 100 * current.speed);
        return { ...current, cursor, playing: cursor < current.end };
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [playback?.playing]);
  useEffect(() => {
    setPlayback(null);
    setScenarioSide(null);
  }, [symbol, interval]);

  const proximityLimit =
    price == null ? 0 : Math.max(price * 0.004, (priceTickSize ?? 0) * 20);
  const nearbyPois =
    price == null
      ? []
      : pois
          .filter((poi) => priceDistance(price, poi) <= proximityLimit)
          .sort((a, b) => {
            const distanceDifference =
              priceDistance(price, a) - priceDistance(price, b);
            if (distanceDifference) return distanceDifference;
            const activeDifference =
              Number(states.get(b.key)?.active) - Number(states.get(a.key)?.active);
            if (activeDifference) return activeDifference;
            return Number(b.kind === "depth-wall") - Number(a.kind === "depth-wall");
          });
  const nearestPoi = nearbyPois[0] ?? null;
  const activeSide = scenarioSide ?? nearestPoi?.side ?? "ask";
  const poi = scenarioSide
    ? nearbyPois.find((item) => item.side === scenarioSide) ?? null
    : nearestPoi;
  const poiState = poi ? states.get(poi.key) : undefined;
  const effectiveNow = playback?.cursor ?? now;
  const isReplaying = playback != null;
  const priceTrailStart = Math.max(
    effectiveNow - PLAYBACK_WINDOW_MS,
    playback?.start ?? effectiveNow - PLAYBACK_WINDOW_MS,
  );
  const priceTrailTrades = Array.from(
    new Map(
      trades
        .filter((trade) =>
          trade.symbol === symbol &&
          trade.time >= priceTrailStart &&
          trade.time <= effectiveNow,
        )
        .map((trade) => [trade.id, trade]),
    ).values(),
  )
    .sort((a, b) => a.time - b.time || a.id - b.id)
    .slice(-72);
  const priceTrailWindowStart = playback
    ? playback.start
    : priceTrailTrades[0]?.time ?? priceTrailStart;
  const priceTrailWindowEnd = playback
    ? playback.end
    : priceTrailTrades[priceTrailTrades.length - 1]?.time ?? effectiveNow;
  const localTradeBand =
    poi ??
    (price == null
      ? null
      : {
          zoneLow: price - Math.max(price * 0.0008, priceTickSize ?? 0),
          zoneHigh: price + Math.max(price * 0.0008, priceTickSize ?? 0),
        });
  const recentTrades = trades.filter(
    (trade) =>
      trade.symbol === symbol &&
      trade.time >= effectiveNow - WINDOW_MS &&
      trade.time <= effectiveNow &&
      (localTradeBand == null ||
        (trade.price >= localTradeBand.zoneLow &&
          trade.price <= localTradeBand.zoneHigh)),
  );
  const buyNotional = recentTrades
    .filter((trade) => trade.side === "buy")
    .reduce((sum, trade) => sum + trade.notional, 0);
  const sellNotional = recentTrades
    .filter((trade) => trade.side === "sell")
    .reduce((sum, trade) => sum + trade.notional, 0);
  const buyQty = recentTrades
    .filter((trade) => trade.side === "buy")
    .reduce((sum, trade) => sum + trade.qty, 0);
  const sellQty = recentTrades
    .filter((trade) => trade.side === "sell")
    .reduce((sum, trade) => sum + trade.qty, 0);
  const totalNotional = buyNotional + sellNotional;
  const sortedTrades = [...recentTrades].sort((a, b) => a.time - b.time);
  const firstTrade = sortedTrades[0];
  const lastTrade = sortedTrades[sortedTrades.length - 1];
  const priceResponse =
    firstTrade && lastTrade ? lastTrade.price - firstTrade.price : null;
  const responseThreshold = Math.max(
    priceTickSize != null && priceTickSize > 0 ? priceTickSize * 2 : 0,
    price != null ? price * 0.00003 : 0,
  );
  const responseLabel =
    priceResponse == null
      ? "WAITING FOR TRADES"
      : Math.abs(priceResponse) <= responseThreshold
        ? "LOW PRICE PROGRESS"
        : priceResponse > 0
          ? "PRICE MOVING UP"
          : "PRICE MOVING DOWN";
  const aggressiveSide =
    totalNotional > 0
      ? buyNotional > sellNotional
        ? "buy"
        : sellNotional > buyNotional
          ? "sell"
          : null
      : null;
  const attackSide: Trade["side"] | null = poi
    ? poi.side === "ask" ? "buy" : "sell"
    : aggressiveSide;
  const attackTrades = attackSide
    ? recentTrades.filter((trade) => trade.side === attackSide)
    : [];
  const attackQty = attackTrades.reduce((sum, trade) => sum + trade.qty, 0);
  const attackNotional = attackTrades.reduce((sum, trade) => sum + trade.notional, 0);
  const isLive =
    contractType === "usdt-m" &&
    status === "connected" &&
    tradeFeedMode === "websocket";
  const tradeFeedAvailable = contractType === "usdt-m" &&
    (tradeFeedMode === "websocket" || tradeFeedMode === "rest-fallback");
  const tapeDataAvailable = tradeFeedAvailable || isReplaying;
  const feedLabel =
    contractType !== "usdt-m"
      ? "USDT-M ONLY"
      : isLive
        ? "LIVE TRADES"
        : tradeFeedMode === "rest-fallback"
          ? "REST FALLBACK"
          : status === "connected"
            ? "WAITING FOR TRADES"
            : status.toUpperCase();
  const analysisPrice = isReplaying ? lastTrade?.price ?? price : price;
  const inPoi =
    analysisPrice != null &&
    poi != null &&
    analysisPrice >= poi.zoneLow &&
    analysisPrice <= poi.zoneHigh;
  const pressureTone = !isReplaying && poiState?.active
    ? "amber"
    : buyNotional > sellNotional
      ? "buy"
      : sellNotional > buyNotional
        ? "sell"
        : "neutral";

  const visibleDepthNotional = poi && contractType === "usdt-m"
    ? (poi.side === "ask" ? asks : bids)
        .filter(
          (level) =>
            level.price >= poi.zoneLow &&
            level.price <= poi.zoneHigh &&
            level.qty > 0,
        )
        .reduce((sum, level) => sum + level.price * level.qty, 0)
    : null;
  const visibleDepthQty = poi
    ? (poi.side === "ask" ? asks : bids)
        .filter(
          (level) =>
            level.price >= poi.zoneLow &&
            level.price <= poi.zoneHigh &&
            level.qty > 0,
        )
        .reduce((sum, level) => sum + level.qty, 0)
    : 0;
  const wallReferenceQty = poi
    ? (poi.side === "ask" ? asks : bids)
        .filter(
          (level) =>
            level.price >= poi.zoneLow &&
            level.price <= poi.zoneHigh &&
            level.qty > 0,
        )
        .reduce((maximum, level) => Math.max(maximum, level.qty), 0)
    : 0;
  const recentDepthChanges = poi
    ? depthChanges.filter(
        (change) =>
          change.time >= effectiveNow - WINDOW_MS &&
          change.time <= effectiveNow &&
          change.symbol === symbol &&
          change.side === poi.side &&
          change.price >= poi.zoneLow &&
          change.price <= poi.zoneHigh,
      )
    : [];
  const depthAddedQty = recentDepthChanges.reduce(
    (sum, change) => sum + Math.max(0, change.qty - change.previousQty),
    0,
  );
  const depthRemovedQty = recentDepthChanges.reduce(
    (sum, change) => sum + Math.max(0, change.previousQty - change.qty),
    0,
  );
  const liquidityText = isReplaying
    ? recentDepthChanges.length === 0
      ? "NO RECORDED WALL CHANGE"
      : depthAddedQty > depthRemovedQty * 1.15
        ? "RECORDED DEPTH ADDED"
        : depthRemovedQty > depthAddedQty * 1.15
          ? "RECORDED DEPTH REDUCED"
          : "RECORDED DEPTH MIXED"
    : poiState?.refilling
      ? "REFILLING · DEFENSE RELOADING"
      : recentDepthChanges.length === 0
        ? visibleDepthQty > 0
          ? "NO RECENT CHANGE · VISIBLE"
          : "NO VISIBLE DEPTH"
        : depthAddedQty > depthRemovedQty * 1.15
          ? "VISIBLE DEPTH ADDING"
          : depthRemovedQty > depthAddedQty * 1.15
            ? "VISIBLE DEPTH REDUCING"
            : visibleDepthQty > 0
              ? "VISIBLE DEPTH HOLDING"
              : "NO VISIBLE DEPTH";

  const isAbovePoi = analysisPrice != null && poi != null && analysisPrice > poi.zoneHigh;
  const isBelowPoi = analysisPrice != null && poi != null && analysisPrice < poi.zoneLow;
  const breakoutText = !poi
    ? "No nearby POI to assess"
    : poi.side === "ask"
      ? isAbovePoi && buyNotional > sellNotional
        ? "Above ask POI · watch for a sustained hold"
        : "Needs ask liquidity consumed + price hold above"
      : isBelowPoi && sellNotional > buyNotional
        ? "Below bid POI · watch for a sustained hold"
        : "Needs bid liquidity consumed + price hold below";
  const rejectionText = !poi
    ? "No nearby POI to assess"
    : poi.side === "ask"
      ? isBelowPoi && sellNotional > buyNotional
        ? "Below ask POI · rejection evidence present"
        : "Needs buyer push to fade + price slip below"
      : isAbovePoi && buyNotional > sellNotional
        ? "Above bid POI · rejection evidence present"
        : "Needs seller push to fade + price lift above";
  const attackLabel = !tapeDataAvailable || attackTrades.length === 0
    ? "WAITING FOR AGGRESSION"
    : attackSide === "buy"
      ? "AGGRESSIVE BUYERS"
      : "AGGRESSIVE SELLERS";
  const decisionLabel = isReplaying
    ? "EVENT PLAYBACK · LIVE BOOK NOT REPLAYED"
    : !tradeFeedAvailable
      ? "WAITING FOR TRADE FEED"
    : !poi
      ? "NO NEARBY POI TO ASSESS"
      : poiState?.active
        ? poi.side === "ask" ? "SELLERS ABSORBING BUYS" : "BUYERS ABSORBING SELLS"
        : isAbovePoi && (poi.side === "ask" ? buyNotional > sellNotional : sellNotional > buyNotional)
          ? "BREAKOUT EVIDENCE · NEEDS HOLD"
          : isBelowPoi && (poi.side === "ask" ? sellNotional > buyNotional : buyNotional > sellNotional)
            ? "REJECTION EVIDENCE"
            : "EVIDENCE STILL DEVELOPING";
  const aggressionShare = totalNotional > 0 ? attackNotional / totalNotional * 100 : 0;
  const totalDepthChange = depthAddedQty + depthRemovedQty;
  const progressBaseline = Math.max(
    responseThreshold * 4,
    poi ? poi.zoneHigh - poi.zoneLow : 0,
    1e-9,
  );
  const progressShare = priceResponse == null
    ? 0
    : Math.min(100, Math.abs(priceResponse) / progressBaseline * 100);
  const playbackTime = new Date(playback?.cursor ?? now).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const eventWindowStart = effectiveNow - PLAYBACK_WINDOW_MS;
  const seenMicrostructureTradeIds = new Set<number>();
  const microstructureTrades: FeedEvent[] = trades
    .filter((trade) =>
      trade.symbol === symbol &&
      trade.time >= eventWindowStart &&
      trade.time <= effectiveNow &&
      (localTradeBand == null ||
        (trade.price >= localTradeBand.zoneLow && trade.price <= localTradeBand.zoneHigh)),
    )
    .filter((trade) => {
      if (seenMicrostructureTradeIds.has(trade.id)) return false;
      seenMicrostructureTradeIds.add(trade.id);
      return true;
    })
    .map((trade) => ({
      key: `trade-${trade.id}`,
      time: trade.time,
      title: trade.side === "buy" ? "BUY AGGTRADE" : "SELL AGGTRADE",
      detail: `${formatPrice(trade.price)} · ${relativeTime(trade.time, effectiveNow)}`,
      quantity: trade.qty,
      tone: trade.side,
      change: null,
    }));
  const microstructureDepth: FeedEvent[] = depthChanges
    .filter((change) =>
      change.symbol === symbol &&
      change.time >= eventWindowStart &&
      change.time <= effectiveNow &&
      change.side === (poi?.side ?? activeSide) &&
      (localTradeBand == null ||
        (change.price >= localTradeBand.zoneLow && change.price <= localTradeBand.zoneHigh)),
    )
    .map((change) => {
      const difference = change.qty - change.previousQty;
      return {
        key: `depth-${change.id}`,
        time: change.time,
        title: `${change.side.toUpperCase()} DEPTH ${difference > 0 ? "ADDED" : "REDUCED"}`,
        detail: `${formatPrice(change.price)} · ${relativeTime(change.time, effectiveNow)}`,
        quantity: Math.abs(difference),
        tone: change.side === "ask" ? "sell" as const : "buy" as const,
        change: difference,
      };
    });
  const microstructureEvents = [...microstructureTrades, ...microstructureDepth]
    .sort((a, b) => b.time - a.time)
    .slice(0, 5);
  const togglePlayback = () => {
    if (!canReplay) return;
    if (playback?.playing) {
      setPlayback({ ...playback, playing: false });
    } else if (playback && playback.cursor < playback.end) {
      setPlayback({ ...playback, playing: true });
    } else {
      setPlayback({
        start: replayStart,
        end: replayEnd,
        cursor: replayStart,
        speed: playbackSpeed,
        playing: true,
      });
    }
  };
  const scrubPlayback = (cursor: number) => {
    const current = playback ?? {
      start: replayStart,
      end: replayEnd,
      cursor: replayEnd,
      speed: playbackSpeed,
      playing: false,
    };
    setPlayback({ ...current, cursor, playing: false });
  };
  const resetPlayback = () => setPlayback(null);
  const setSpeed = (speed: number) => {
    setPlaybackSpeed(speed);
    setPlayback((current) => current ? { ...current, speed } : current);
  };
  const resolutionHoldSide = poi?.side === "bid" ? "BUYERS" : "SELLERS";

  return (
    <section className="poi-live-read poi-interaction-engine" aria-label="POI liquidity interaction" data-testid="poi-live-read">
      <header className="poi-engine-head">
        <div className="poi-engine-title">
          <span className="poi-engine-mark">◇</span>
          <div>
            <strong>POI Liquidity Interaction</strong>
            <small>See the fight at the level: incoming market orders vs resting limit liquidity</small>
          </div>
        </div>
        <div className="poi-engine-badges">
          <span className={`poi-engine-feed ${isLive ? "live" : "stale"}`}><i />{isLive ? "LIVE TAPE" : feedLabel}</span>
          {poi && (
            <span className={`poi-engine-wall-badge ${poi.side}`}>
              <i />
              {poi.side === "ask" ? "RESISTANCE · SELL LIMIT WALL" : "SUPPORT · BUY LIMIT WALL"}
            </span>
          )}
          <span className="poi-engine-symbol">{symbol}</span>
        </div>
      </header>

      <div className="poi-engine-body">
        <div className="poi-engine-metrics">
          <article className={`poi-engine-metric price ${activeSide}`}>
            <span>POI PRICE</span>
            <strong>{poi ? formatPrice(poi.price) : "—"}</strong>
            <small>{poi ? `${poi.side === "ask" ? "RESISTANCE" : "SUPPORT"} · ${inPoi ? "PRICE IN ZONE" : "PRICE OUTSIDE ZONE"} · ${formatPrice(poi.zoneLow)}–${formatPrice(poi.zoneHigh)}` : `No nearby ${activeSide === "ask" ? "resistance" : "support"} POI`}</small>
          </article>
          <article className={`poi-engine-metric wall ${activeSide}`}>
            <span>{poi?.side === "bid" ? "RESTING BID LIQUIDITY" : "RESTING ASK LIQUIDITY"}</span>
            <strong>{poi ? `${formatCompact(visibleDepthQty)} QTY` : "—"}</strong>
            <small>{poiState?.refilling && !isReplaying ? "WALL REFILLING · HEURISTIC" : `${visibleDepthNotional == null ? "" : `${formatCompact(visibleDepthNotional)} USDT · `}${liquidityText} · ${isReplaying ? "replay" : "last 5s"}`}</small>
          </article>
          <article className={`poi-engine-metric flow ${attackSide ?? "neutral"}`}>
            <span>{attackSide === "sell" ? "AGGRESSIVE SELL FLOW" : "AGGRESSIVE BUY FLOW"}</span>
            <strong>{tapeDataAvailable ? `${formatCompact(attackQty)} QTY` : "—"}</strong>
            <div className="poi-engine-flow-meter"><i style={{ width: `${aggressionShare}%` }} /></div>
            <small>{tapeDataAvailable ? `${attackTrades.length} aggTrade prints · ${attackLabel}` : "Trade feed not available"}</small>
          </article>
          <article className={`poi-engine-metric interpretation ${pressureTone}`}>
            <span>LIVE INTERPRETATION</span>
            <strong>{decisionLabel}</strong>
            <small>{isReplaying ? "Tape replay · book snapshot remains live" : `${poiState?.active ? "Opposing-flow proxy" : "Tape + depth"} · ${responseLabel.toLowerCase()}`}</small>
          </article>
        </div>

        <div className="poi-engine-controls">
          <div className="poi-scenario-controls" role="group" aria-label="POI scenario">
            <span>SCENARIO</span>
            <button className={`ask ${activeSide === "ask" ? "active" : ""}`} onClick={() => setScenarioSide("ask")} aria-pressed={activeSide === "ask"}>
              <i /> SELL WALL · RESISTANCE
            </button>
            <button className={`bid ${activeSide === "bid" ? "active" : ""}`} onClick={() => setScenarioSide("bid")} aria-pressed={activeSide === "bid"}>
              <i /> BUY WALL · SUPPORT
            </button>
          </div>
          <div className="poi-replay-controls">
            <span>PLAYBACK</span>
            <button onClick={togglePlayback} disabled={!canReplay} aria-label={playback?.playing ? "Pause event playback" : "Play recent event tape"}>
              {playback?.playing ? <Pause size={11} /> : <Play size={11} />}
              {playback?.playing ? "PAUSE" : playback && playback.cursor >= playback.end ? "REPLAY" : "PLAY"}
            </button>
            <input
              aria-label="Recent event tape playback position"
              type="range"
              min={playback?.start ?? replayStart}
              max={playback?.end ?? replayEnd}
              step="50"
              value={playback?.cursor ?? replayEnd}
              disabled={!canReplay}
              onChange={(event) => scrubPlayback(Number(event.target.value))}
            />
            <select
              aria-label="Playback speed"
              value={playbackSpeed}
              onChange={(event) => setSpeed(Number(event.target.value))}
            >
              {[0.5, 1, 2].map((speed) => <option key={speed} value={speed}>{speed.toFixed(1)}x</option>)}
            </select>
            <small>{playback ? playbackTime : "LIVE"}</small>
            {playback && <button className="poi-replay-reset" onClick={resetPlayback} aria-label="Return to live tape"><RotateCcw size={11} /></button>}
          </div>
          <div className="poi-engine-source"><i />{isLive ? "TRADE TAPE + ORDER BOOK DEPTH" : `${feedLabel} + ORDER BOOK DEPTH`}</div>
        </div>

        <div className="poi-interaction-layout">
          <section className="poi-cross-section" aria-label="Live point of interest cross-section">
            <header className="poi-section-head">
              <div><strong>LIVE POI CROSS-SECTION</strong><small>{symbol} · {interval} · {poi ? `${poi.side === "ask" ? "SELL" : "BUY"} WALL ${formatPrice(poi.price)}` : "WAITING FOR A MATCHING WALL"}</small></div>
              <span className={isLive ? "live" : "stale"}><i />{isLive ? "LIVE" : feedLabel}</span>
            </header>
            <div className="poi-cross-plot">
              <PoiChart
                trades={priceTrailTrades}
                poi={poi}
                price={analysisPrice}
                symbol={symbol}
                aggressiveSide={aggressiveSide}
                priceLabel={isReplaying ? "TAPE PRICE" : "LAST PRICE"}
                windowStart={priceTrailWindowStart}
                windowEnd={priceTrailWindowEnd}
              />
              {poi ? <div className={`poi-cross-wall ${poi.side}`}>
                <span className="poi-wall-label">{poi.side === "ask" ? "LIMIT SELL WALL" : "LIMIT BUY WALL"}</span>
                <PoiInteractionScene
                  side={poi.side}
                  attackSide={attackSide}
                  attackQty={attackQty}
                  attackCount={attackTrades.length}
                  wallQty={visibleDepthQty}
                  wallReferenceQty={wallReferenceQty}
                  refilling={Boolean(poiState?.refilling && !isReplaying)}
                  feedLive={isLive}
                  replaying={Boolean(playback?.playing)}
                />
                <span className={`poi-impact-callout ${attackTrades.length ? "active" : ""}`}>
                  {attackTrades.length ? `${attackLabel} · ${formatCompact(attackQty)} QTY` : isReplaying ? "REPLAYING CAPTURED TAPE" : "WAITING FOR AGGRESSIVE TEST"}
                </span>
              </div> : <div className="poi-cross-empty">No nearby {activeSide === "ask" ? "resistance" : "support"} POI in the selected range</div>}
              <span className="poi-cross-now">{isReplaying ? "TAPE REPLAY" : "NOW"}</span>
            </div>
            <footer className="poi-cross-foot">
              <span>{poi ? `${formatPrice(poi.zoneLow)}–${formatPrice(poi.zoneHigh)} ${poi.side === "ask" ? "RESISTANCE" : "SUPPORT"} ZONE` : "No matching zone captured"}</span>
              <span>{priceTrailTrades.length} AGGTRADE PRINTS · 15S PRICE PATH · {isReplaying ? "TAPE PLAYBACK" : "DEPTH SNAPSHOT LIVE"}</span>
            </footer>
          </section>

          <aside className="poi-microstructure">
            <header className="poi-section-head">
              <div><strong>MICROSTRUCTURE FEED</strong><small>{isReplaying ? "RECENT TAPE PLAYBACK" : "LATEST EVENTS · 15s BUFFER"}</small></div>
              <span>{microstructureEvents.length} EVENTS</span>
            </header>
            <div className="poi-event-list">
              {microstructureEvents.length ? microstructureEvents.map((event) => (
                <article className={`poi-event ${event.tone}`} key={event.key}>
                  <i className={event.change == null ? "trade" : "depth"} />
                  <div><strong>{event.title}</strong><small>{event.detail}</small></div>
                  <b>{event.change == null ? "" : event.change > 0 ? "+" : "−"}{formatCompact(event.quantity)} QTY</b>
                </article>
              )) : <div className="poi-events-empty">{tradeFeedAvailable ? "No matching events in the recent capture window." : "Waiting for captured Binance trade and depth events."}</div>}
            </div>
            <div className={`poi-absorption-callout ${poiState?.active && !isReplaying ? "active" : ""}`}>
              <span><i />{poiState?.active && !isReplaying ? "ABSORPTION PROXY ACTIVE" : isReplaying ? "EVENT PLAYBACK" : "EVIDENCE DEVELOPING"}</span>
              <small>{poiState?.active && !isReplaying ? `${poiState.multiplier.toFixed(1)}× opposing-flow estimate · heuristic only` : "Public tape + visible book; no individual order tracking"}</small>
            </div>
            <div className="poi-evidence-mix">
              <strong>EVIDENCE MIX</strong>
              <div><span>Aggression</span><i><b style={{ width: `${aggressionShare}%` }} /></i><small>{attackTrades.length}</small></div>
              <div><span>Depth change</span><i><b className="depth" style={{ width: `${totalDepthChange ? depthAddedQty / totalDepthChange * 100 : 0}%` }} /></i><small>{recentDepthChanges.length}</small></div>
              <div><span>Price progress</span><i><b className="progress" style={{ width: `${progressShare}%` }} /></i><small>{priceResponse == null ? "—" : formatPrice(priceResponse)}</small></div>
            </div>
            <div className="poi-micro-note">DEPTH REDUCTIONS MAY BE EXECUTIONS OR CANCELLATIONS · NOT INDIVIDUAL ORDER TRACKING</div>
          </aside>
        </div>

        <section className="poi-resolutions">
          <header><strong>TWO WAYS THE POI CAN RESOLVE</strong><small>SAME LOGIC MIRRORED AT SUPPORT</small></header>
          <div>
            <article className="hold">
              <div className="poi-outcome-arrow" aria-hidden="true"><i /><b /></div>
              <section><strong>WALL HOLDS · ABSORPTION / REJECTION</strong><small>{poi?.side === "bid" ? "Sell pressure fades, bid depth holds, price lifts above support." : "Buy pressure fades, ask depth holds, price slips below resistance."}</small><em>{isReplaying ? "TAPE REPLAY · LIVE STATE NOT REPLAYED" : poiState?.active ? `${resolutionHoldSide} · ABSORPTION PROXY` : rejectionText}</em></section>
            </article>
            <article className="breakout">
              <div className="poi-outcome-arrow" aria-hidden="true"><i /><b /></div>
              <section><strong>WALL CONSUMED · ACCEPTANCE / BREAKOUT</strong><small>{poi?.side === "bid" ? "Bid depth reduces and price holds below support." : "Ask depth reduces and price holds above resistance."}</small><em>{isReplaying ? "TAPE REPLAY · LIVE STATE NOT REPLAYED" : breakoutText}</em></section>
            </article>
          </div>
        </section>
        <footer className="poi-engine-foot">
          <span><i />{isReplaying ? "15-second captured event tape · order book remains live" : `${feedLabel} · ${status.toUpperCase()} MARKET STATUS`}</span>
          <strong>Evidence, not a guaranteed prediction · public aggregate data only</strong>
        </footer>
      </div>
    </section>
  );
}
