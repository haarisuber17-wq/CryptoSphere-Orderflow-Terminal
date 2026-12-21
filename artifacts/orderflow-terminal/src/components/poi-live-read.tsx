import type {
  Candle,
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

type Props = {
  symbol: string;
  interval: string;
  contractType: ContractType;
  candles: readonly Candle[];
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
const PLOT = { left: 28, right: 824, top: 34, bottom: 338 };
const CHART_WIDTH = 900;
const CHART_HEIGHT = 398;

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

function priceDistance(price: number, poi: ActiveAbsorptionPoi) {
  if (price >= poi.zoneLow && price <= poi.zoneHigh) return 0;
  return Math.min(Math.abs(price - poi.zoneLow), Math.abs(price - poi.zoneHigh));
}

function PoiChart({
  candles,
  poi,
  price,
  symbol,
  aggressiveSide,
}: {
  candles: readonly Candle[];
  poi: ActiveAbsorptionPoi | null;
  price: number | null;
  symbol: string;
  aggressiveSide: Trade["side"] | null;
}) {
  const visible = candles.slice(-32);
  const values = visible.flatMap((candle) => [candle.low, candle.high]);
  if (poi) values.push(poi.zoneLow, poi.zoneHigh);
  if (price != null) values.push(price);
  const rawMin = values.length ? Math.min(...values) : 0;
  const rawMax = values.length ? Math.max(...values) : 1;
  const range = Math.max(rawMax - rawMin, Math.abs(rawMax) * 0.0005, 1);
  const min = rawMin - range * 0.1;
  const max = rawMax + range * 0.1;
  const y = (value: number) =>
    PLOT.bottom - ((value - min) / (max - min)) * (PLOT.bottom - PLOT.top);
  const slot = visible.length ? (PLOT.right - PLOT.left) / visible.length : 0;
  const candleWidth = Math.max(3, Math.min(12, slot * 0.5));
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
      aria-label={`${symbol} price chart with current point of interest`}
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
      {visible.map((candle, index) => {
        const x = PLOT.left + (index + 0.5) * slot;
        const bullish = candle.close >= candle.open;
        const top = y(Math.max(candle.open, candle.close));
        const bodyHeight = Math.max(1.5, Math.abs(y(candle.open) - y(candle.close)));
        return (
          <g
            key={`${candle.time}-${index}`}
            className={`poi-live-candle ${bullish ? "up" : "down"}`}
          >
            <line x1={x} x2={x} y1={y(candle.high)} y2={y(candle.low)} />
            <rect
              x={x - candleWidth / 2}
              y={top}
              width={candleWidth}
              height={bodyHeight}
              rx="1"
            />
          </g>
        );
      })}
      {poi && aggressiveSide && price != null && (
        <g className={`poi-live-pressure-arrows ${aggressiveSide}`}>
          {[0, 1, 2].map((index) => {
            const x = PLOT.left + (index + 1) * ((PLOT.right - PLOT.left) / 4);
            const priceY = y(price);
            const startY =
              aggressiveSide === "buy"
                ? Math.min(PLOT.bottom - 8, priceY + 54)
                : Math.max(PLOT.top + 8, priceY - 54);
            const endY =
              aggressiveSide === "buy"
                ? Math.max(PLOT.top + 8, priceY + 17)
                : Math.min(PLOT.bottom - 8, priceY - 17);
            return (
              <line
                key={index}
                x1={x}
                x2={x}
                y1={startY}
                y2={endY}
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
            LAST PRICE {formatPrice(price)}
          </text>
        </>
      )}
      {!visible.length && (
        <text x="424" y="185" textAnchor="middle" className="poi-live-empty">
          Waiting for candle data…
        </text>
      )}
    </svg>
  );
}

export default function PoiLiveRead({
  symbol,
  interval,
  contractType,
  candles,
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
  const poi = nearbyPois[0] ?? null;
  const poiState = poi ? states.get(poi.key) : undefined;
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
      trade.time >= now - WINDOW_MS &&
      trade.time <= now &&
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
  const totalNotional = buyNotional + sellNotional;
  const buyPercent = totalNotional ? (buyNotional / totalNotional) * 100 : null;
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
  const tradePriceMin = sortedTrades.length
    ? Math.min(...sortedTrades.map((trade) => trade.price))
    : 0;
  const tradePriceMax = sortedTrades.length
    ? Math.max(...sortedTrades.map((trade) => trade.price))
    : 0;
  const isLive =
    contractType === "usdt-m" &&
    status === "connected" &&
    tradeFeedMode === "websocket";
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
  const inPoi =
    price != null &&
    poi != null &&
    price >= poi.zoneLow &&
    price <= poi.zoneHigh;
  const pressureText =
    contractType !== "usdt-m"
      ? "USDT-M POI DATA REQUIRED"
      : !isLive
        ? "TRADE FEED NOT LIVE"
        : !poi
          ? "NO NEARBY POI"
          : poiState?.active
            ? inPoi
              ? poi.side === "ask"
                ? "SELLER ABSORBING BUYS"
                : "BUYER ABSORBING SELLS"
              : poi.side === "ask"
                ? "RECENT SELLER ABSORPTION"
                : "RECENT BUYER ABSORPTION"
            : inPoi && totalNotional > 0 && buyNotional > sellNotional
              ? "BUYERS PRESSING · CHECK RESPONSE"
              : inPoi && totalNotional > 0 && sellNotional > buyNotional
                ? "SELLERS PRESSING · CHECK RESPONSE"
                : "WATCHING POI TEST";
  const pressureTone = poiState?.active
    ? "amber"
    : buyNotional > sellNotional
      ? "buy"
      : sellNotional > buyNotional
        ? "sell"
        : "neutral";

  const visibleLiquidity = poi
    ? (poi.side === "ask" ? asks : bids)
        .filter(
          (level) =>
            level.price >= poi.zoneLow &&
            level.price <= poi.zoneHigh &&
            level.qty > 0,
        )
        .reduce((sum, level) => sum + level.price * level.qty, 0)
    : 0;
  const recentDepthChanges = poi
    ? depthChanges.filter(
        (change) =>
          change.time >= now - WINDOW_MS &&
          change.time <= now &&
          change.side === poi.side &&
          change.price >= poi.zoneLow &&
          change.price <= poi.zoneHigh,
      )
    : [];
  const depthAdded = recentDepthChanges.reduce(
    (sum, change) =>
      sum + Math.max(0, change.qty - change.previousQty) * change.price,
    0,
  );
  const depthRemoved = recentDepthChanges.reduce(
    (sum, change) =>
      sum + Math.max(0, change.previousQty - change.qty) * change.price,
    0,
  );
  const liquidityText = poiState?.refilling
    ? "REFILLING · DEFENSE RELOADING"
    : recentDepthChanges.length === 0
      ? visibleLiquidity > 0
        ? "NO RECENT CHANGE · VISIBLE"
        : "NO VISIBLE DEPTH"
      : depthAdded > depthRemoved * 1.15
        ? "VISIBLE DEPTH ADDING"
        : depthRemoved > depthAdded * 1.15
          ? "VISIBLE DEPTH REDUCING"
          : visibleLiquidity > 0
            ? "VISIBLE DEPTH HOLDING"
            : "NO VISIBLE DEPTH";

  const isAbovePoi = price != null && poi != null && price > poi.zoneHigh;
  const isBelowPoi = price != null && poi != null && price < poi.zoneLow;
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

  return (
    <section className="poi-live-read" aria-label="POI live read" data-testid="poi-live-read">
      <header className="poi-live-head">
        <div>
          <strong>POI LIVE READ</strong>
          <span>PRICE ACTION / POINT OF INTEREST</span>
        </div>
        <div className="poi-live-head-right">
          <span className="poi-live-instrument">{symbol} · {interval}</span>
          <span className={`poi-live-feed ${isLive ? "connected" : "stale"}`}>
            <i /> {feedLabel}
          </span>
        </div>
      </header>

      <div className="poi-live-body">
        <div className="poi-live-chart-column">
          <div className="poi-live-chart-title">
            <div>
              <strong>PRICE ACTION / POINT OF INTEREST</strong>
              <span>
                {poi
                  ? `${poi.side.toUpperCase()} POI · ${poi.kind.replace("-", " ")} · ${formatPrice(poi.zoneLow)} – ${formatPrice(poi.zoneHigh)}`
                  : "Waiting for a nearby active POI"}
              </span>
            </div>
            <span className="poi-live-window">
              LAST 5 SECONDS · {recentTrades.length} PRINTS
            </span>
          </div>
          <PoiChart
            candles={candles}
            poi={poi}
            price={price}
            symbol={symbol}
            aggressiveSide={aggressiveSide}
          />
          <div className="poi-live-legend">
            <span><i className="buy" /> BUY MARKET ORDERS</span>
            <span>
              <i className="sell" /> {poi ? poi.side.toUpperCase() : "NEAR-PRICE"} LIMIT LIQUIDITY
            </span>
            <span><i className="amber" /> PRICE RESPONSE: {responseLabel}</span>
          </div>
        </div>

        <aside className="poi-live-summary">
          <div className={`poi-live-signal ${pressureTone}`} role="status">
            <span>CURRENT READ</span>
            <strong>{pressureText}</strong>
            <small>
              {poiState?.active
                ? `${poiState.multiplier.toFixed(1)}× normal opposing flow at this POI`
                : inPoi
                  ? "Pressure and price response are shown separately."
                  : "Read is based on visible trades and order-book depth."}
            </small>
          </div>

          <div className="poi-live-metric">
            <div className="poi-live-label-row">
              <span>AGGRESSIVE FLOW · 5s</span>
              <b>{buyPercent == null ? "—" : `${Math.round(buyPercent)}% BUY`}</b>
            </div>
            <div className={`poi-live-flow-track${buyPercent == null ? " empty" : ""}`}>
              <i style={{ width: `${buyPercent ?? 0}%` }} />
            </div>
            <div className="poi-live-flow-labels">
              <span>BUY {formatCompact(buyNotional)} USDT</span>
              <span>SELL {formatCompact(sellNotional)} USDT</span>
            </div>
          </div>

          <div className="poi-live-metric">
            <div className="poi-live-label-row">
              <span>PRICE RESPONSE TO FLOW</span>
              <b>{responseLabel}</b>
            </div>
            <div className="poi-live-response">
              {sortedTrades.length > 1 ? (
                <svg viewBox="0 0 330 48" role="img" aria-label="Recent trade price response">
                  <path
                    d={sortedTrades
                      .map((trade, index) => {
                        const x =
                          4 + (index / (sortedTrades.length - 1)) * 322;
                        const priceSpan = tradePriceMax - tradePriceMin;
                        const y =
                          41 -
                          ((trade.price - tradePriceMin) / (priceSpan || 1)) *
                            34;
                        return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
                      })
                      .join(" ")}
                  />
                </svg>
              ) : (
                <span>Waiting for recent POI trades</span>
              )}
            </div>
            <small>
              {priceResponse == null
                ? "No recent prints in the selected price area."
                : `${priceResponse >= 0 ? "+" : ""}${formatPrice(priceResponse)} net price change`}
            </small>
          </div>

          <div className="poi-live-liquidity">
            <div>
              <span>{poi?.side === "bid" ? "BID" : "ASK"} LIQUIDITY</span>
              <strong>{poi ? formatCompact(visibleLiquidity) : "—"}</strong>
            </div>
            <b className={poiState?.refilling ? "refilling" : ""}>{liquidityText}</b>
          </div>

          <div className="poi-live-evidence">
            <section className="breakout">
              <strong>BREAKOUT EVIDENCE</strong>
              <span>{breakoutText}</span>
            </section>
            <section className="rejection">
              <strong>REJECTION EVIDENCE</strong>
              <span>{rejectionText}</span>
            </section>
          </div>
        </aside>
      </div>

      <footer className="poi-live-foot">
        <span><i className="buy" /> Aggressive orders show who is crossing the spread</span>
        <span><i className="sell" /> Visible depth can be cancelled or replenished</span>
        <strong>Evidence, not a guaranteed prediction</strong>
      </footer>
    </section>
  );
}
