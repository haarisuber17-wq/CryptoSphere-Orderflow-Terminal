import { useEffect, useMemo, useRef, useState } from "react";

export interface StructuralPoiOverlayProps {
  width: number;
  height: number;
  currentPrice: number;
  priceToY: (price: number) => number;
  orderBook: VerifiedLiveOrderBook;
  activePois: readonly StructuralPoi[];
  nearPriceBaselines: NearPriceBaselines;
  exclusionRects: readonly OverlayRect[];
  minDistancePct?: number;
  minMultiplier?: number;
  maxMultiplier?: number;
}

export interface VerifiedLiveOrderBook {
  status: "live" | "stale" | "loading" | "unavailable";
  bids: readonly VerifiedDepthLevel[];
  asks: readonly VerifiedDepthLevel[];
}

export interface VerifiedDepthLevel {
  price: number;
  quantity: number;
  verifiedLive: boolean;
  stale: boolean;
}

export interface StructuralPoi {
  id: string;
  kind: "order-block" | "fvg" | "breaker-block";
  price: number;
  zoneLow: number;
  zoneHigh: number;
  lastSwingHigh?: number;
  lastSwingLow?: number;
}

export interface NearPriceBaselines {
  buyLimit2sAvgUsdt: number;
  sellLimit2sAvgUsdt: number;
  buyBadgeRect?: OverlayRect;
  sellBadgeRect?: OverlayRect;
}

export interface OverlayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LiquidityBadge {
  key: string;
  kind: "buy" | "sell";
  price: number;
  notional: number;
  x: number;
  y: number;
  anchorY: number;
  width: number;
  height: number;
  barRatio: number;
  exiting?: boolean;
}

interface LiquidityCandidate
  extends Omit<LiquidityBadge, "x" | "y" | "barRatio" | "notional"> {
  notional: number;
  minNotional: number;
  maxNotional: number;
}

const NEAR_BADGE_WIDTH = 264;
const NEAR_BADGE_HEIGHT = 56;
const OUTER_BADGE_WIDTH = Math.round(NEAR_BADGE_WIDTH * 0.85);
const OUTER_BADGE_HEIGHT = Math.round(NEAR_BADGE_HEIGHT * 0.85);
const BADGE_GAP = 7;
const EXIT_ANIMATION_MS = 140;
const AVERAGE_WINDOW_MS = 2_000;
const AVERAGE_SAMPLE_INTERVAL_MS = 500;
const DEFAULT_MIN_DISTANCE_PCT = 0.003;
const DEFAULT_MIN_MULTIPLIER = 2;
const DEFAULT_MAX_MULTIPLIER = 3;

function isFinitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function formatUsdt(value: number): string {
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
}

function overlaps(a: OverlayRect, b: OverlayRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function isValidRect(rect: OverlayRect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function areBadgesEqual(
  current: readonly LiquidityBadge[],
  next: readonly LiquidityBadge[],
): boolean {
  return (
    current.length === next.length &&
    current.every((badge, index) => {
      const other = next[index];
      return (
        other != null &&
        badge.key === other.key &&
        badge.kind === other.kind &&
        badge.price === other.price &&
        badge.notional === other.notional &&
        badge.x === other.x &&
        badge.y === other.y &&
        badge.anchorY === other.anchorY &&
        badge.barRatio === other.barRatio &&
        badge.exiting === other.exiting
      );
    })
  );
}

function getLiveBucketNotional(
  poi: StructuralPoi,
  side: "buy" | "sell",
  levels: readonly VerifiedDepthLevel[],
  currentPrice: number,
): number {
  return levels.reduce((total, level) => {
    if (
      level.verifiedLive !== true ||
      level.stale !== false ||
      !isFinitePositive(level.price) ||
      !isFinitePositive(level.quantity) ||
      level.price < poi.zoneLow ||
      level.price > poi.zoneHigh ||
      (side === "sell" && level.price <= currentPrice) ||
      (side === "buy" && level.price >= currentPrice)
    ) {
      return total;
    }
    return total + level.price * level.quantity;
  }, 0);
}

function layoutBadges(
  candidates: readonly LiquidityBadge[],
  width: number,
  height: number,
  exclusions: readonly OverlayRect[],
  priceToY: (price: number) => number,
): LiquidityBadge[] {
  const occupied = exclusions.filter(isValidRect).map((rect) => ({ ...rect }));
  const laidOut: LiquidityBadge[] = [];
  const sorted = [...candidates].sort(
    (a, b) => a.anchorY - b.anchorY || a.key.localeCompare(b.key),
  );

  for (const badge of sorted) {
    const projectedY = priceToY(badge.price);
    if (!Number.isFinite(projectedY) || projectedY < 0 || projectedY > height) {
      continue;
    }
    const baseX = Math.min(
      width - badge.width - 12,
      Math.max(8, width - badge.width - 36),
    );
    const baseY = projectedY - badge.height / 2;
    const horizontalOffsets = [0, -16, -32, -48, -64, -80, -96, -112];
    const verticalOffsets: number[] = [0];
    for (let step = 1; step <= Math.ceil(height / (badge.height + BADGE_GAP)); step += 1) {
      const offset = step * (badge.height + BADGE_GAP);
      verticalOffsets.push(-offset, offset);
    }

    let placed: LiquidityBadge | undefined;
    for (const horizontalOffset of horizontalOffsets) {
      for (const verticalOffset of verticalOffsets) {
        const x = baseX + horizontalOffset;
        const y = baseY + verticalOffset;
        const rect = { x, y, width: badge.width, height: badge.height };
        if (
          x < 0 ||
          y < 0 ||
          x + badge.width > width ||
          y + badge.height > height ||
          occupied.some((other) => overlaps(rect, other))
        ) {
          continue;
        }
        placed = { ...badge, x, y };
        occupied.push(rect);
        break;
      }
      if (placed) break;
    }

    if (placed) {
      laidOut.push({ ...placed, anchorY: projectedY });
    }
  }
  return laidOut;
}

export function StructuralPoiLiquidityOverlay({
  width,
  height,
  currentPrice,
  priceToY,
  orderBook,
  activePois,
  nearPriceBaselines,
  exclusionRects,
  minDistancePct = DEFAULT_MIN_DISTANCE_PCT,
  minMultiplier = DEFAULT_MIN_MULTIPLIER,
  maxMultiplier = DEFAULT_MAX_MULTIPLIER,
}: StructuralPoiOverlayProps) {
  const [renderedBadges, setRenderedBadges] = useState<LiquidityBadge[]>([]);
  const [averageNotionals, setAverageNotionals] = useState(
    new Map<string, number>(),
  );
  const renderedBadgesRef = useRef<LiquidityBadge[]>([]);
  const rawCandidatesRef = useRef<LiquidityCandidate[]>([]);
  const samplesRef = useRef<Array<{ timestamp: number; values: Map<string, number> }>>([]);
  const exitTimersRef = useRef(new Map<string, number>());

  const rawCandidates = useMemo(() => {
    if (
      orderBook.status !== "live" ||
      !isFinitePositive(currentPrice) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0 ||
      !Number.isFinite(minDistancePct) ||
      minDistancePct < 0 ||
      !Number.isFinite(minMultiplier) ||
      !Number.isFinite(maxMultiplier) ||
      minMultiplier < 0 ||
      maxMultiplier < minMultiplier
    ) {
      return [];
    }

    const found: LiquidityCandidate[] = [];
    for (const poi of activePois) {
      if (
        !poi.id ||
        !["order-block", "fvg", "breaker-block"].includes(poi.kind) ||
        !isFinitePositive(poi.price) ||
        !isFinitePositive(poi.zoneLow) ||
        !isFinitePositive(poi.zoneHigh) ||
        poi.zoneLow > poi.price ||
        poi.zoneHigh < poi.price
      ) {
        continue;
      }

      const isSell = poi.price > currentPrice;
      const isBuy = poi.price < currentPrice;
      if (!isSell && !isBuy) continue;

      const side = isSell ? "sell" : "buy";
      const baseline = isSell
        ? nearPriceBaselines.sellLimit2sAvgUsdt
        : nearPriceBaselines.buyLimit2sAvgUsdt;
      if (!isFinitePositive(baseline)) continue;

      const lowerBound = baseline * minMultiplier;
      const upperBound = baseline * maxMultiplier;
      const swingBound =
        side === "sell"
          ? poi.lastSwingHigh
          : poi.lastSwingLow;
      const validSwingBound = isFinitePositive(swingBound ?? Number.NaN);
      const priceBoundary =
        side === "sell"
          ? Math.max(
              currentPrice * (1 + minDistancePct),
              validSwingBound ? swingBound ?? currentPrice : currentPrice,
            )
          : Math.min(
              currentPrice * (1 - minDistancePct),
              validSwingBound ? swingBound ?? currentPrice : currentPrice,
            );
      if (
        (side === "sell" && poi.price <= priceBoundary) ||
        (side === "buy" && poi.price >= priceBoundary)
      ) {
        continue;
      }

      const notional = getLiveBucketNotional(
        poi,
        side,
        side === "sell" ? orderBook.asks : orderBook.bids,
        currentPrice,
      );
      found.push({
        key: `${poi.id}:${side}`,
        kind: side,
        price: poi.price,
        notional,
        minNotional: lowerBound,
        maxNotional: upperBound,
        anchorY: priceToY(poi.price),
        width: OUTER_BADGE_WIDTH,
        height: OUTER_BADGE_HEIGHT,
      });
    }

    return found;
  }, [
    activePois,
    currentPrice,
    height,
    maxMultiplier,
    minDistancePct,
    minMultiplier,
    nearPriceBaselines.buyLimit2sAvgUsdt,
    nearPriceBaselines.sellLimit2sAvgUsdt,
    orderBook,
    priceToY,
    width,
  ]);
  rawCandidatesRef.current = rawCandidates;

  useEffect(() => {
    const sample = () => {
      const timestamp = Date.now();
      const values = new Map(
        rawCandidatesRef.current.map((candidate) => [
          candidate.key,
          candidate.notional,
        ]),
      );
      samplesRef.current.push({ timestamp, values });
      samplesRef.current = samplesRef.current.filter(
        (entry) => timestamp - entry.timestamp <= AVERAGE_WINDOW_MS,
      );

      const averages = new Map<string, number>();
      for (const candidate of rawCandidatesRef.current) {
        const samples = samplesRef.current
          .map((entry) => entry.values.get(candidate.key))
          .filter((value): value is number => value != null);
        if (samples.length) {
          averages.set(
            candidate.key,
            samples.reduce((sum, value) => sum + value, 0) / samples.length,
          );
        }
      }
      setAverageNotionals(averages);
    };

    sample();
    const timer = window.setInterval(sample, AVERAGE_SAMPLE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const candidates = useMemo(() => {
    const eligible = rawCandidates.flatMap((candidate) => {
      const average = averageNotionals.get(candidate.key);
      if (
        average == null ||
        candidate.notional < candidate.minNotional ||
        candidate.notional > candidate.maxNotional
      ) {
        return [];
      }
      return [{ ...candidate, notional: average }];
    });
    const strongestBySide = (side: "buy" | "sell") =>
      eligible
        .filter((badge) => badge.kind === side)
        .sort(
          (a, b) =>
            (side === "sell" ? a.price - b.price : b.price - a.price) ||
            a.key.localeCompare(b.key),
        )
        .slice(0, 3);
    const selected = [...strongestBySide("sell"), ...strongestBySide("buy")];
    const maxNotional = Math.max(0, ...selected.map((badge) => badge.notional));
    return selected.map((badge) => ({
      ...badge,
      x: 0,
      y: 0,
      barRatio: maxNotional > 0 ? badge.notional / maxNotional : 0,
    }));
  }, [averageNotionals, rawCandidates]);

  const exclusions = useMemo(
    () => [
      ...exclusionRects,
      ...(nearPriceBaselines.buyBadgeRect
        ? [nearPriceBaselines.buyBadgeRect]
        : []),
      ...(nearPriceBaselines.sellBadgeRect
        ? [nearPriceBaselines.sellBadgeRect]
        : []),
    ],
    [
      exclusionRects,
      nearPriceBaselines.buyBadgeRect,
      nearPriceBaselines.sellBadgeRect,
    ],
  );

  const exitingRects = renderedBadges
    .filter((badge) => badge.exiting)
    .map(({ x, y, width: badgeWidth, height: badgeHeight }) => ({
      x,
      y,
      width: badgeWidth,
      height: badgeHeight,
    }));
  const placedBadges = useMemo(
    () =>
      layoutBadges(
        candidates,
        width,
        height,
        [...exclusions, ...exitingRects],
        priceToY,
      ),
    [candidates, exclusions, exitingRects, height, priceToY, width],
  );

  useEffect(() => {
    const nextByKey = new Map(placedBadges.map((badge) => [badge.key, badge]));
    const previous = renderedBadgesRef.current;
    const next = [...placedBadges];

    for (const badge of placedBadges) {
      const timer = exitTimersRef.current.get(badge.key);
      if (timer != null) {
        window.clearTimeout(timer);
        exitTimersRef.current.delete(badge.key);
      }
    }

    for (const badge of previous) {
      if (nextByKey.has(badge.key)) continue;
      if (badge.exiting) {
        next.push(badge);
        continue;
      }
      const exitingBadge = { ...badge, exiting: true };
      next.push(exitingBadge);
      const timer = window.setTimeout(() => {
        exitTimersRef.current.delete(badge.key);
        setRenderedBadges((current) => {
          const updated = current.filter((entry) => entry.key !== badge.key);
          renderedBadgesRef.current = updated;
          return updated;
        });
      }, EXIT_ANIMATION_MS);
      exitTimersRef.current.set(badge.key, timer);
    }

    if (areBadgesEqual(previous, next)) return;
    renderedBadgesRef.current = next;
    setRenderedBadges(next);
  }, [placedBadges]);

  useEffect(
    () => () => {
      for (const timer of exitTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      exitTimersRef.current.clear();
    },
    [],
  );

  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }

  return (
    <>
      <style>
        {`
          .structural-poi-liquidity-badge {
            box-sizing: border-box;
            display: flex;
            flex-direction: column;
            justify-content: center;
            gap: 2px;
            width: 224px;
            height: 48px;
            padding: 5px 10px 6px;
            overflow: hidden;
            color: #f5f8fa;
            background: rgba(8, 15, 19, 0.72);
            border: 1px solid currentColor;
            border-radius: 10px;
            font-family: Inter, ui-sans-serif, system-ui, sans-serif;
            line-height: 1;
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.22);
          }
          .structural-poi-liquidity-badge--sell { color: #ff4778; }
          .structural-poi-liquidity-badge--buy { color: #00d58a; }
          .structural-poi-liquidity-badge__header {
            display: flex;
            align-items: center;
            gap: 5px;
            color: currentColor;
            font-size: 10px;
            font-weight: 750;
            letter-spacing: 0.055em;
            white-space: nowrap;
          }
          .structural-poi-liquidity-badge__triangle { font-size: 9px; }
          .structural-poi-liquidity-badge__content {
            display: flex;
            align-items: baseline;
            gap: 6px;
            min-width: 0;
          }
          .structural-poi-liquidity-badge__value {
            color: #f4f7f8;
            font-size: 17px;
            font-weight: 800;
            letter-spacing: -0.035em;
            white-space: nowrap;
          }
          .structural-poi-liquidity-badge__unit {
            color: #8d9ba0;
            font-size: 9px;
            font-weight: 700;
            letter-spacing: 0.04em;
          }
          .structural-poi-liquidity-badge__track {
            width: 100%;
            height: 2px;
            overflow: hidden;
            background: rgba(190, 204, 207, 0.16);
            border-radius: 2px;
          }
          .structural-poi-liquidity-badge__fill {
            height: 100%;
            background: currentColor;
            border-radius: inherit;
          }
          .structural-poi-liquidity-badge--exiting {
            animation: structural-poi-liquidity-exit 140ms ease-out forwards;
          }
          @keyframes structural-poi-liquidity-exit {
            to { opacity: 0; transform: translateX(5px); }
          }
        `}
      </style>
      <svg
        aria-hidden="true"
        className="structural-poi-liquidity-overlay"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          overflow: "hidden",
          pointerEvents: "none",
        }}
      >
        {renderedBadges.map((badge) => {
          const isNudged =
            Math.abs(badge.y + badge.height / 2 - badge.anchorY) > 1 ||
            Math.abs(
              badge.x -
                Math.min(width - badge.width - 12, Math.max(8, width - badge.width - 36)),
            ) > 1;
          const color = badge.kind === "sell" ? "#ff4778" : "#00d58a";
          return (
            <g key={badge.key} className={badge.exiting ? "structural-poi-liquidity-badge--exiting" : undefined}>
              {isNudged && (
                <line
                  x1={badge.x}
                  y1={badge.y + badge.height / 2}
                  x2={Math.max(0, badge.x - 18)}
                  y2={badge.anchorY}
                  stroke={color}
                  strokeOpacity="0.62"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
              )}
              <foreignObject
                x={badge.x}
                y={badge.y}
                width={badge.width}
                height={badge.height}
                style={{ overflow: "visible", pointerEvents: "none" }}
              >
                <div
                  className={`structural-poi-liquidity-badge structural-poi-liquidity-badge--${badge.kind}`}
                >
                  <div className="structural-poi-liquidity-badge__header">
                    <span className="structural-poi-liquidity-badge__triangle">
                      {badge.kind === "sell" ? "▼" : "▲"}
                    </span>
                    <span>{badge.kind === "sell" ? "SELL LIMIT" : "BUY LIMIT"} · 2S AVG</span>
                  </div>
                  <div className="structural-poi-liquidity-badge__content">
                    <span className="structural-poi-liquidity-badge__value">
                      {formatUsdt(badge.notional)}
                    </span>
                    <span className="structural-poi-liquidity-badge__unit">USDT</span>
                  </div>
                  <div className="structural-poi-liquidity-badge__track">
                    <div
                      className="structural-poi-liquidity-badge__fill"
                      style={{ width: `${Math.min(1, badge.barRatio) * 100}%` }}
                    />
                  </div>
                </div>
              </foreignObject>
            </g>
          );
        })}
      </svg>
    </>
  );
}
