import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import type {
  Candle,
  ContractType,
  DepthLevel,
} from "@/hooks/use-binance-market";
import {
  useOuterPoiLiquidityScanner,
  type OuterPoiLiquidityCluster,
} from "@/hooks/useOuterPoiLiquidityScanner";
import "./outer-poi-overlay.css";

export const OUTER_POI_CHART_WIDTH = 900;
export const OUTER_POI_CHART_PADDING = { l: 8, r: 52, t: 64, b: 36 };

type Props = {
  symbol: string;
  candles: Candle[];
  bids: DepthLevel[];
  asks: DepthLevel[];
  markPrice: number | null;
  contractType: ContractType;
  contractSize: number | null;
  interval: string;
  priceTickSize: number | null;
  visibleStart: number;
  visibleEnd: number;
  baselineWindow?: number;
  swingLookback?: number;
  innerDomExclusionBand?: number;
  minSpikeMultiplier?: number;
  highlightMaxMultiplier?: number;
  poiLimitsEnabled: boolean;
  alertsEnabled: boolean;
  reservedNearPriceRects?: DOMRect[];
};

type Rect = { x: number; y: number; width: number; height: number };

type PlacedCluster = OuterPoiLiquidityCluster & {
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  badgeWidth: number;
  badgeHeight: number;
  badgeVisible: boolean;
  yOffset: number;
  levelSegments: Array<{ x1: number; x2: number }>;
  zoneX: number;
  zoneWidth: number;
  zoneTop: number;
  zoneHeight: number;
  zoneVisible: boolean;
};

const BADGE_HEIGHT = 34;
const BADGE_WIDTH = 150;
const COLLISION_GAP = 6;
const EMPTY_RECTS: DOMRect[] = [];

function formatUsd(value: number): string {
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(0)}K`;
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

function fullUsd(value: number): string {
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function sourceLabel(cluster: OuterPoiLiquidityCluster): string {
  if (cluster.source === "dom") {
    return `HEAVY ${cluster.side.toUpperCase()} LIMIT`;
  }
  if (cluster.source === "swing") {
    return `SWING ${cluster.side.toUpperCase()} WALL`;
  }
  if (cluster.source === "session") {
    return `PREV SESSION ${cluster.side === "ask" ? "HIGH" : "LOW"}`;
  }
  return `OUTER ${cluster.side.toUpperCase()} ${cluster.source.toUpperCase()}`;
}

function toLocalRect(
  rect: DOMRect,
  chartRect: DOMRect,
  viewWidth: number,
  viewHeight: number,
): Rect {
  return {
    x:
      ((rect.left - chartRect.left) / Math.max(chartRect.width, 1)) * viewWidth,
    y:
      ((rect.top - chartRect.top) / Math.max(chartRect.height, 1)) * viewHeight,
    width: (rect.width / Math.max(chartRect.width, 1)) * viewWidth,
    height: (rect.height / Math.max(chartRect.height, 1)) * viewHeight,
  };
}

function intersects(a: Rect, b: Rect): boolean {
  return !(
    a.x + a.width + COLLISION_GAP <= b.x ||
    b.x + b.width + COLLISION_GAP <= a.x ||
    a.y + a.height + COLLISION_GAP <= b.y ||
    b.y + b.height + COLLISION_GAP <= a.y
  );
}

function lineSegmentsAvoiding(
  start: number,
  end: number,
  y: number,
  obstacles: Rect[],
): Array<{ x1: number; x2: number }> {
  let segments = [{ x1: start, x2: end }];
  for (const obstacle of obstacles) {
    if (obstacle.y > y + 2 || obstacle.y + obstacle.height < y - 2) {
      continue;
    }
    const cutStart = obstacle.x - COLLISION_GAP;
    const cutEnd = obstacle.x + obstacle.width + COLLISION_GAP;
    segments = segments.flatMap(({ x1, x2 }) => {
      if (cutEnd <= x1 || cutStart >= x2) return [{ x1, x2 }];
      const result: Array<{ x1: number; x2: number }> = [];
      if (cutStart - x1 > 2) result.push({ x1, x2: cutStart });
      if (x2 - cutEnd > 2) result.push({ x1: cutEnd, x2 });
      return result;
    });
  }
  return segments;
}

function sameRects(left: DOMRect[], right: DOMRect[]): boolean {
  return (
    left.length === right.length &&
    left.every((rect, index) => {
      const other = right[index];
      return (
        other != null &&
        Math.abs(rect.left - other.left) < 0.5 &&
        Math.abs(rect.top - other.top) < 0.5 &&
        Math.abs(rect.width - other.width) < 0.5 &&
        Math.abs(rect.height - other.height) < 0.5
      );
    })
  );
}

function getAnchorX(
  cluster: OuterPoiLiquidityCluster,
  candles: Candle[],
  xStep: number,
  width: number,
  padLeft: number,
  padRight: number,
  scaleX: number,
): number {
  if (cluster.source === "dom") {
    return padLeft + 2;
  }
  const index =
    cluster.sourceTime == null
      ? -1
      : candles.findIndex((candle) => candle.time === cluster.sourceTime);
  return index < 0
    ? width - padRight - 230 * scaleX
    : padLeft + index * xStep + xStep / 2;
}

export default function OuterPoiLiquidityOverlay({
  symbol,
  candles,
  bids,
  asks,
  markPrice,
  contractType,
  contractSize,
  interval,
  priceTickSize,
  visibleStart,
  visibleEnd,
  baselineWindow,
  swingLookback,
  innerDomExclusionBand,
  minSpikeMultiplier = 2,
  highlightMaxMultiplier = 4,
  poiLimitsEnabled,
  alertsEnabled,
  reservedNearPriceRects = EMPTY_RECTS,
}: Props) {
  const scanStart = Math.max(0, visibleStart - 1_000);
  const scanCandles = useMemo(
    () => candles.slice(scanStart, visibleEnd),
    [candles, scanStart, visibleEnd],
  );
  const chartVisibleStart = visibleStart - scanStart;
  const chartVisibleCandles = scanCandles.slice(
    chartVisibleStart,
    chartVisibleStart + Math.max(0, visibleEnd - visibleStart),
  );
  const { clusters } = useOuterPoiLiquidityScanner({
    symbol,
    candles: scanCandles,
    bids,
    asks,
    markPrice,
    contractType,
    contractSize,
    interval,
    priceTickSize,
    baselineWindow,
    swingLookback,
    innerDomExclusionBand,
    minSpikeMultiplier,
    highlightMaxMultiplier,
    enabled: poiLimitsEnabled,
    alertsEnabled,
  });

  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [chartRect, setChartRect] = useState<DOMRect | null>(null);
  const [reservedRects, setReservedRects] = useState<DOMRect[]>([]);
  const sourceSvgRef = useRef<SVGSVGElement | null>(null);
  const measureRef = useRef<() => void>(() => undefined);
  const previousYRef = useRef(new Map<string, number>());
  const viewWidth = chartRect?.width ?? OUTER_POI_CHART_WIDTH;
  const viewHeight = chartRect?.height ?? 385;

  useLayoutEffect(() => {
    const root = document.querySelector<HTMLElement>("#price-action");
    if (!root) return undefined;
    let activeSvg: SVGSVGElement | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const measure = () => {
      const svg = activeSvg;
      if (!svg) return;
      const bounds = svg.getBoundingClientRect();
      setChartRect((current) =>
        current &&
        Math.abs(current.left - bounds.left) < 0.5 &&
        Math.abs(current.top - bounds.top) < 0.5 &&
        Math.abs(current.width - bounds.width) < 0.5 &&
        Math.abs(current.height - bounds.height) < 0.5
          ? current
          : bounds,
      );
      const measured = Array.from(
        svg.querySelectorAll<SVGGraphicsElement>(
          ".poi-limit-amount, .current-price-marker rect, .profile-node, .wall-label, .wall-value-label, .wall-status-label, .wall-contact-popup, .overlay-badge",
        ),
      )
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0);
      const viewBox = svg.viewBox.baseVal;
      const profileX = viewBox.width - OUTER_POI_CHART_PADDING.r - 76;
      const profileY = OUTER_POI_CHART_PADDING.t;
      const profileWidth = 76;
      const profileHeight = Math.max(
        0,
        viewBox.height - OUTER_POI_CHART_PADDING.t - OUTER_POI_CHART_PADDING.b,
      );
      if (bounds.width > 0 && bounds.height > 0) {
        measured.push(
          new DOMRect(
            bounds.left + (profileX / viewBox.width) * bounds.width,
            bounds.top + (profileY / viewBox.height) * bounds.height,
            (profileWidth / viewBox.width) * bounds.width,
            (profileHeight / viewBox.height) * bounds.height,
          ),
        );
      }

      const candleGroups = svg.querySelectorAll<SVGGElement>(".candle");
      const activeCandle = candleGroups[candleGroups.length - 1];
      const wick = activeCandle?.querySelector<SVGLineElement>("line");
      if (wick) {
        const wickRect = wick.getBoundingClientRect();
        if (wickRect.width > 0 && wickRect.height > 0) measured.push(wickRect);
      }
      setReservedRects((current) =>
        sameRects(current, measured) ? current : measured,
      );
    };
    measureRef.current = measure;

    const attach = () => {
      const surface = root.querySelector<HTMLElement>(".chart-surface");
      const svg = surface?.querySelector<SVGSVGElement>(".candle-svg");
      if (!surface || !svg) return;
      setPortalTarget(surface);
      if (activeSvg !== svg) {
        resizeObserver?.disconnect();
        activeSvg = svg;
        sourceSvgRef.current = svg;
        resizeObserver = new ResizeObserver(measure);
        resizeObserver.observe(svg);
      }
      measure();
    };
    const mutationObserver = new MutationObserver(attach);
    mutationObserver.observe(root, {
      attributes: true,
      attributeFilter: ["height", "transform", "width", "x", "y"],
      childList: true,
      subtree: true,
    });
    attach();

    return () => {
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      sourceSvgRef.current = null;
      measureRef.current = () => undefined;
    };
  }, []);

  useLayoutEffect(() => {
    measureRef.current();
  }, [clusters, poiLimitsEnabled, reservedNearPriceRects]);

  const placedClusters = useMemo(() => {
    if (!chartRect || chartRect.width <= 0 || chartRect.height <= 0) return [];
    const sourceSvg = sourceSvgRef.current;
    const bounds = sourceSvg?.getBoundingClientRect();
    const box = sourceSvg?.viewBox.baseVal;
    if (!bounds || !box || box.width <= 0 || box.height <= 0) return [];

    const scaleX = bounds.width / box.width;
    const scaleY = bounds.height / box.height;
    const padding = {
      l: OUTER_POI_CHART_PADDING.l * scaleX,
      r: OUTER_POI_CHART_PADDING.r * scaleX,
      t: OUTER_POI_CHART_PADDING.t * scaleY,
      b: OUTER_POI_CHART_PADDING.b * scaleY,
    };
    const width = bounds.width;
    const height = bounds.height;
    const plotCandles = chartVisibleCandles;
    const minPrice = plotCandles.length
      ? Math.min(...plotCandles.map((candle) => candle.low))
      : 0;
    const maxPrice = plotCandles.length
      ? Math.max(...plotCandles.map((candle) => candle.high))
      : 0;
    const span = maxPrice - minPrice || 1;
    const plotHeight = height - padding.t - padding.b;
    const xStep = plotCandles.length
      ? (width - padding.l - padding.r) / plotCandles.length
      : 0;
    const obstacles = [...reservedRects, ...reservedNearPriceRects].map(
      (rect) => toLocalRect(rect, bounds, width, height),
    );
    const occupied: Rect[] = [...obstacles];
    const badgeWidth = Math.min(BADGE_WIDTH, Math.max(112, width * 0.38));
    const badgeX = padding.l + 10;
    const plotTop = padding.t + 4;
    const plotBottom = height - padding.b - BADGE_HEIGHT - 4;
    const placed: PlacedCluster[] = [];

    for (const cluster of clusters) {
      if (
        cluster.price < minPrice ||
        cluster.price > maxPrice ||
        !plotCandles.length
      ) {
        continue;
      }
      const anchorY =
        padding.t + ((maxPrice - cluster.price) / span) * plotHeight;
      const anchorX = getAnchorX(
        cluster,
        plotCandles,
        xStep,
        width,
        padding.l,
        padding.r,
        scaleX,
      );
      const desiredY = anchorY - BADGE_HEIGHT / 2;
      const offsets = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -6, 6];
      const selectedY = offsets
        .map((offset) => desiredY + offset * (BADGE_HEIGHT + 8))
        .find((candidateY) => {
          if (candidateY < plotTop || candidateY > plotBottom) return false;
          const candidateRect = {
            x: badgeX,
            y: candidateY,
            width: badgeWidth,
            height: BADGE_HEIGHT,
          };
          return occupied.every(
            (obstacle) => !intersects(candidateRect, obstacle),
          );
        });
      const badgeVisible = selectedY != null;
      const badgeY =
        selectedY ?? Math.max(plotTop, Math.min(plotBottom, desiredY));

      const badgeRect = {
        x: badgeX,
        y: badgeY,
        width: badgeWidth,
        height: BADGE_HEIGHT,
      };
      if (badgeVisible) occupied.push(badgeRect);
      const previousY = previousYRef.current.get(cluster.key);
      const profileX = width - padding.r - 76 * scaleX;
      const zoneY1 =
        padding.t + ((maxPrice - cluster.zoneHigh) / span) * plotHeight;
      const zoneY2 =
        padding.t + ((maxPrice - cluster.zoneLow) / span) * plotHeight;
      const zoneTop = Math.max(padding.t, Math.min(zoneY1, zoneY2));
      const zoneBottom = Math.min(height - padding.b, Math.max(zoneY1, zoneY2));
      const zoneWidth = 30 * scaleX;
      const zoneX = Math.max(
        padding.l,
        Math.min(profileX - zoneWidth, anchorX - zoneWidth / 2),
      );
      const zoneRect = {
        x: zoneX,
        y: zoneTop,
        width: zoneWidth,
        height: Math.max(4, zoneBottom - zoneTop),
      };
      const levelSegments = lineSegmentsAvoiding(
        Math.min(anchorX, profileX),
        Math.max(anchorX, profileX),
        anchorY,
        occupied,
      );
      placed.push({
        ...cluster,
        x: badgeX,
        y: badgeY,
        anchorX,
        anchorY,
        badgeWidth,
        badgeHeight: BADGE_HEIGHT,
        badgeVisible,
        yOffset: previousY == null ? 6 : previousY - badgeY,
        levelSegments,
        zoneX,
        zoneWidth,
        zoneTop,
        zoneHeight: Math.max(4 * scaleY, zoneBottom - zoneTop),
        zoneVisible: occupied.every(
          (obstacle) => !intersects(zoneRect, obstacle),
        ),
      });
    }
    previousYRef.current = new Map(
      placed.map((cluster) => [cluster.key, cluster.y]),
    );
    return placed;
  }, [
    chartRect,
    chartVisibleCandles,
    clusters,
    reservedNearPriceRects,
    reservedRects,
  ]);

  if (!portalTarget || !poiLimitsEnabled) return null;

  return createPortal(
    <svg
      className="outer-poi-overlay-svg"
      viewBox={`0 0 ${viewWidth} ${viewHeight}`}
      preserveAspectRatio="none"
      aria-label="Outer point-of-interest liquidity overlay"
      data-spike-count={clusters.length}
    >
      {placedClusters.map((cluster) => {
        const label = sourceLabel(cluster);
        const ratioLabel =
          cluster.tier === "extreme"
            ? `${cluster.spikeRatio.toFixed(1)}x+`
            : `${cluster.spikeRatio.toFixed(1)}x`;
        const leaderStartX = cluster.x + cluster.badgeWidth;
        const leaderBendX =
          cluster.anchorX >= leaderStartX
            ? leaderStartX + 14
            : leaderStartX - 14;
        const leaderPath = `M ${leaderStartX} ${cluster.y + cluster.badgeHeight / 2} H ${leaderBendX} V ${cluster.anchorY} H ${cluster.anchorX}`;
        const tooltip = [
          `${symbol} ${label}`,
          `Price: ${cluster.price.toLocaleString("en-US", { maximumFractionDigits: 8 })}`,
          `Notional: ${fullUsd(cluster.notionalUsd)}`,
          `Local baseline: ${fullUsd(cluster.baselineNotionalUsd)}`,
          `Spike ratio: ${cluster.spikeRatio.toFixed(2)}x`,
          `Source: ${cluster.source}`,
        ].join("\n");

        return (
          <g
            key={cluster.key}
            className={`outer-poi-cluster ${cluster.source} ${cluster.side} ${cluster.tier} ${cluster.lifecycle}`}
            aria-label={`${label} ${formatUsd(cluster.notionalUsd)} ${ratioLabel}`}
          >
            <rect
              className="outer-poi-zone"
              x={cluster.zoneX}
              y={cluster.zoneTop}
              width={cluster.zoneWidth}
              height={cluster.zoneHeight}
              visibility={cluster.zoneVisible ? "visible" : "hidden"}
            />
            {cluster.badgeVisible && (
              <path className="outer-poi-leader" d={leaderPath} />
            )}
            {cluster.levelSegments.map((segment, index) => (
              <line
                key={`${cluster.key}-level-${index}`}
                className="outer-poi-level"
                x1={segment.x1}
                x2={segment.x2}
                y1={cluster.anchorY}
                y2={cluster.anchorY}
              />
            ))}
            <circle
              className="outer-poi-anchor"
              cx={cluster.anchorX}
              cy={cluster.anchorY}
              r={cluster.tier === "extreme" ? 5 : 3.5}
            />
            {cluster.tier === "extreme" && (
              <circle
                className="outer-poi-pulse-ring"
                cx={cluster.anchorX}
                cy={cluster.anchorY}
                r="9"
              />
            )}
            <foreignObject
              className="outer-poi-foreign"
              x={cluster.x}
              y={cluster.y}
              width={cluster.badgeWidth}
              height={cluster.badgeHeight}
              style={{ pointerEvents: "auto" }}
              visibility={cluster.badgeVisible ? "visible" : "hidden"}
            >
              <div
                className="outer-poi-pill"
                title={tooltip}
                role="note"
                tabIndex={0}
                aria-label={tooltip.replaceAll("\n", ". ")}
                onPointerDown={(event) => event.stopPropagation()}
                style={
                  { "--poi-y-offset": `${cluster.yOffset}px` } as CSSProperties
                }
              >
                <span className="outer-poi-tag">{label}</span>
                <span className="outer-poi-value">
                  <strong>{formatUsd(cluster.notionalUsd)}</strong>
                  <b>{ratioLabel}</b>
                </span>
              </div>
            </foreignObject>
          </g>
        );
      })}
    </svg>,
    portalTarget,
  );
}
