import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { formatPoiTimeframe, formatPoiUsd } from "@/lib/poiLimitEngine";
import { usePoiLimitAlerts } from "@/hooks/usePoiLimitAlerts";
import type {
  PoiBadgeRect,
  PoiDepthSnapshotStatus,
  PoiLimitAlertOptions,
  PoiHeavyLimitLevel,
} from "@/types/poiLimitAlerts";

export interface PoiLimitBadgesOverlayProps extends PoiLimitAlertOptions {
  depthStatus?: PoiDepthSnapshotStatus;
  depthError?: string | null;
}

interface PlacedBadge {
  level: DisplayPoiLimitLevel;
  anchorY: number;
  x: number;
  top: number;
  width: number;
  height: number;
  offscale: "above" | "below" | null;
}

interface DisplayPoiLimitLevel extends PoiHeavyLimitLevel {
  isNearPrice?: boolean;
}

const MAX_BADGE_WIDTH = 264;
const BADGE_HEIGHT = 56;
const OUTER_BADGE_SCALE = 0.85;
const BADGE_GAP = 7;
const AVERAGE_WINDOW_MS = 2_000;
const AVERAGE_SAMPLE_INTERVAL_MS = 500;
const PLOT_TOP = 64;
const SELL_LANE_TOP = 2;
const PLOT_BOTTOM = 36;
const RIGHT_AXIS_PADDING = 52;
const MINIMUM_OUTER_DISTANCE_PCT = 0.003;

function sameRects(left: readonly PoiBadgeRect[], right: readonly PoiBadgeRect[]) {
  return (
    left.length === right.length &&
    left.every((rect, index) => {
      const other = right[index];
      return (
        other != null &&
        Math.abs(rect.x - other.x) < 0.5 &&
        Math.abs(rect.y - other.y) < 0.5 &&
        Math.abs(rect.width - other.width) < 0.5 &&
        Math.abs(rect.height - other.height) < 0.5
      );
    })
  );
}

function intersects(a: PoiBadgeRect, b: PoiBadgeRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function getBadgeDimensions(level: DisplayPoiLimitLevel, chartWidth: number) {
  const designWidth = Math.min(
    MAX_BADGE_WIDTH,
    Math.max(170, chartWidth * 0.22),
  );
  const scale = level.isNearPrice ? 1 : OUTER_BADGE_SCALE;
  return {
    designWidth,
    scale,
    width: Math.round(designWidth * scale),
    height: Math.round(BADGE_HEIGHT * scale),
  };
}

function placeBadges(
  levels: readonly DisplayPoiLimitLevel[],
  currentPrice: number,
  priceToY: (price: number) => number,
  width: number,
  height: number,
  reservedRects: readonly PoiBadgeRect[],
): PlacedBadge[] {
  const placed: PlacedBadge[] = [];
  const occupied: PoiBadgeRect[] = [...reservedRects];
  const currentY = priceToY(currentPrice);

  const sorted = levels
    .map((level) => {
      const mappedY = priceToY(level.price);
      const {
        width: badgeWidth,
        height: badgeHeight,
      } = getBadgeDimensions(level, width);
      return {
        level,
        anchorY: Math.max(PLOT_TOP, Math.min(height - PLOT_BOTTOM, mappedY)),
        width: badgeWidth,
        height: badgeHeight,
        offscale:
          mappedY < PLOT_TOP
            ? ("above" as const)
            : mappedY > height - PLOT_BOTTOM
              ? ("below" as const)
              : null,
      };
    })
    .filter(
      (item) =>
        Number.isFinite(item.anchorY),
    )
    .sort((a, b) => a.anchorY - b.anchorY);

  const sellLevels = sorted
    .filter(({ level }) => level.side === "sell")
    .sort((a, b) => b.level.price - a.level.price);
  let sellTop = SELL_LANE_TOP;
  for (const item of sellLevels) {
    const rightEdge = width - RIGHT_AXIS_PADDING - 4;
    const x = rightEdge - item.width;
    const maxTop = Math.min(
      height - PLOT_BOTTOM - item.height,
      currentY - BADGE_GAP - item.height,
    );
    let top = sellTop;
    while (top <= maxTop) {
      const candidate = {
        x,
        y: top,
        width: item.width,
        height: item.height,
      };
      if (!occupied.some((rect) => intersects(candidate, rect))) {
        occupied.push(candidate);
        placed.push({
          level: item.level,
          anchorY: item.anchorY,
          x,
          top,
          width: item.width,
          height: item.height,
          offscale: item.offscale,
        });
        sellTop = top + item.height + BADGE_GAP;
        break;
      }
      top += item.height + BADGE_GAP;
    }
  }

  const buyLevels = sorted
    .filter(({ level }) => level.side === "buy")
    .sort((a, b) => b.level.price - a.level.price);
  let buyTop = currentY + BADGE_GAP;
  for (const item of buyLevels) {
    const rightEdge = width - RIGHT_AXIS_PADDING - 4;
    const x = rightEdge - item.width;
    const maxTop = height - PLOT_BOTTOM - item.height;
    let top = buyTop;
    while (top <= maxTop) {
      const candidate = {
        x,
        y: top,
        width: item.width,
        height: item.height,
      };
      if (!occupied.some((rect) => intersects(candidate, rect))) {
        occupied.push(candidate);
        placed.push({
          level: item.level,
          anchorY: item.anchorY,
          x,
          top,
          width: item.width,
          height: item.height,
          offscale: item.offscale,
        });
        buyTop = top + item.height + BADGE_GAP;
        break;
      }
      top += item.height + BADGE_GAP;
    }
  }
  return placed.sort((a, b) => a.level.price - b.level.price);
}

function formatExactPrice(price: number): string {
  return price.toLocaleString("en-US", { maximumFractionDigits: 10 });
}

export function PoiLimitBadgesOverlay(
  props: PoiLimitBadgesOverlayProps,
) {
  const {
    symbol,
    currentPrice,
    levels,
    priceToY,
    chartWidth,
    chartHeight,
    reservedBadgeRects = [],
    enabled = true,
    depthStatus = "disabled",
    depthError = null,
  } = props;
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [measuredRects, setMeasuredRects] = useState<PoiBadgeRect[]>([]);
  const [averageSizes, setAverageSizes] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const badgeLevelsRef = useRef<readonly DisplayPoiLimitLevel[]>([]);
  const samplesRef = useRef<
    Array<{ timestamp: number; sizes: ReadonlyMap<string, number> }>
  >([]);

  const ready =
    enabled !== false &&
    typeof symbol === "string" &&
    symbol.trim().length > 0 &&
    typeof currentPrice === "number" &&
    Number.isFinite(currentPrice) &&
    Array.isArray(levels) &&
    typeof priceToY === "function" &&
    typeof chartWidth === "number" &&
    Number.isFinite(chartWidth) &&
    chartWidth > 0 &&
    typeof chartHeight === "number" &&
    Number.isFinite(chartHeight) &&
    chartHeight > 0;

  const liveOrderBookLevels = useMemo(
    () =>
      (levels ?? []).filter(
        (level) =>
          level.source === "order-book" &&
          Number.isFinite(level.price) &&
          level.price > 0 &&
          Number.isFinite(level.sizeUsd) &&
          level.sizeUsd > 0,
      ),
    [levels],
  );

  const nearestLimitLevels = useMemo(() => {
    if (
      typeof currentPrice !== "number" ||
      !Number.isFinite(currentPrice) ||
      currentPrice <= 0 ||
      !liveOrderBookLevels.length
    ) {
      return [];
    }

    return (["buy", "sell"] as const).flatMap((side) => {
      const nearestLevels = liveOrderBookLevels
        .filter(
          (level) =>
            level.side === side &&
            level.source !== "swing" &&
            Number.isFinite(level.price) &&
            level.price > 0 &&
            Number.isFinite(level.sizeUsd) &&
            level.sizeUsd > 0 &&
            (side === "buy"
              ? level.price < currentPrice
              : level.price > currentPrice),
        )
        .sort((a, b) =>
          side === "buy" ? b.price - a.price : a.price - b.price,
        );
      const nearestLevel = nearestLevels[0];
      if (!nearestLevel) {
        return [];
      }

      const toleranceUsd = Math.max(
        props.tickSize != null &&
          Number.isFinite(props.tickSize) &&
          props.tickSize > 0
          ? props.tickSize
          : 0,
        currentPrice * 0.0005,
      );
      return [
        {
          ...nearestLevel,
          key: `${symbol}|near|${side}`,
          side,
          baselineUsd: nearestLevel.sizeUsd,
          baselineMultiple: 1,
          toleranceUsd,
          isNearPrice: true,
        },
      ];
    });
  }, [currentPrice, liveOrderBookLevels, props.tickSize, symbol]);
  const nearLevelsBySide = useMemo(
    () => ({
      buy: nearestLimitLevels.find((level) => level.side === "buy"),
      sell: nearestLimitLevels.find((level) => level.side === "sell"),
    }),
    [nearestLimitLevels],
  );
  const minimumSizeUsdBySide = useMemo(() => {
    const minimumForSide = (level: DisplayPoiLimitLevel | undefined) =>
      level
        ? (averageSizes.get(level.key) ?? level.sizeUsd) * 3
        : Number.POSITIVE_INFINITY;
    return {
      buy: minimumForSide(nearLevelsBySide.buy),
      sell: minimumForSide(nearLevelsBySide.sell),
    };
  }, [averageSizes, nearLevelsBySide]);
  const alertState = usePoiLimitAlerts({
    ...props,
    levels: liveOrderBookLevels,
    minimumOuterDistancePct: Math.max(
      props.minimumOuterDistancePct ?? 0,
      MINIMUM_OUTER_DISTANCE_PCT,
    ),
    minimumSizeUsdBySide,
  });
  const nearLimitBadges = useMemo(
    () =>
      nearestLimitLevels.map((level) => ({
        ...level,
        baselineUsd:
          alertState.baseline.medianUsd || level.baselineUsd,
        baselineMultiple:
          alertState.baseline.medianUsd > 0
            ? level.sizeUsd / alertState.baseline.medianUsd
            : 1,
      })),
    [alertState.baseline.medianUsd, nearestLimitLevels],
  );
  const displayedLevels = useMemo(
    () => {
      const farLimitBadges = alertState.badges.filter((level) => {
        const nearLevel = nearLevelsBySide[level.side];
        if (!nearLevel) return false;
        const nearAverage =
          averageSizes.get(nearLevel.key) ?? nearLevel.sizeUsd;
        const levelAverage = averageSizes.get(level.key) ?? level.sizeUsd;
        return levelAverage >= nearAverage * 3;
      });
      return [...nearLimitBadges, ...farLimitBadges];
    },
    [alertState.badges, averageSizes, nearLevelsBySide, nearLimitBadges],
  );
  badgeLevelsRef.current = displayedLevels;

  useEffect(() => {
    samplesRef.current = [];
    setAverageSizes(new Map());

    const sample = () => {
      const timestamp = Date.now();
      const sizes = new Map(
        badgeLevelsRef.current.map((level) => [level.key, level.sizeUsd]),
      );
      samplesRef.current.push({ timestamp, sizes });
      samplesRef.current = samplesRef.current.filter(
        (entry) => timestamp - entry.timestamp <= AVERAGE_WINDOW_MS,
      );

      const averages = new Map<string, number>();
      for (const level of badgeLevelsRef.current) {
        const values = samplesRef.current
          .map((entry) => entry.sizes.get(level.key))
          .filter((value): value is number => value != null);
        if (values.length) {
          averages.set(
            level.key,
            values.reduce((total, value) => total + value, 0) / values.length,
          );
        }
      }
      setAverageSizes(averages);
    };

    sample();
    const timer = window.setInterval(sample, AVERAGE_SAMPLE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [symbol]);

  useLayoutEffect(() => {
    if (!ready) {
      setPortalTarget(null);
      return;
    }
    setPortalTarget(
      document.querySelector<HTMLElement>("#price-action .chart-surface"),
    );
  }, [ready]);

  useLayoutEffect(() => {
    if (!portalTarget || !chartWidth || !chartHeight) return;
    const svg = portalTarget.querySelector<SVGSVGElement>(".candle-svg");
    if (!svg) return;

    const measure = () => {
      const bounds = svg.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return;

      const nextRects = Array.from(
        svg.querySelectorAll<SVGGraphicsElement>(".current-price-marker rect"),
      )
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => ({
          x: ((rect.left - bounds.left) / bounds.width) * chartWidth,
          y: ((rect.top - bounds.top) / bounds.height) * chartHeight,
          width: (rect.width / bounds.width) * chartWidth,
          height: (rect.height / bounds.height) * chartHeight,
        }));
      setMeasuredRects((current) =>
        sameRects(current, nextRects) ? current : nextRects,
      );
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, [
    chartHeight,
    chartWidth,
    currentPrice,
    levels,
    portalTarget,
  ]);

  const collisionRects = useMemo(
    () => [...measuredRects, ...reservedBadgeRects],
    [measuredRects, reservedBadgeRects],
  );
  const placedBadges = useMemo(() => {
    if (!ready || !priceToY || !chartWidth || !chartHeight) return [];
    return placeBadges(
      displayedLevels,
      currentPrice,
      priceToY,
      chartWidth,
      chartHeight,
      collisionRects,
    );
  }, [
    alertState.badges,
    chartHeight,
    chartWidth,
    collisionRects,
    currentPrice,
    displayedLevels,
    priceToY,
    ready,
  ]);

  if (!ready || !chartWidth || !chartHeight || !portalTarget) return null;

  const rootStyle: CSSProperties = {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "hidden",
    pointerEvents: "none",
    zIndex: 5,
    fontFamily: '"JetBrains Mono", ui-monospace, monospace',
  };
  const controlStyle: CSSProperties = {
    position: "absolute",
    top: 30,
    left: 6,
    display: "flex",
    alignItems: "center",
    gap: 4,
    padding: 4,
    border: "1px solid rgba(112, 132, 132, 0.35)",
    borderRadius: 5,
    background: "rgba(9, 14, 14, 0.94)",
    pointerEvents: "auto",
    whiteSpace: "nowrap",
  };
  const controlButtonStyle: CSSProperties = {
    border: "1px solid rgba(112, 132, 132, 0.36)",
    borderRadius: 3,
    padding: "3px 5px",
    color: "#b8c5c5",
    background: "#0d1414",
    font: "600 9px/1.2 'JetBrains Mono', ui-monospace, monospace",
    cursor: "pointer",
  };
  const warmupSecondsRemaining = Math.ceil(
    Math.max(
      0,
      (props.baselineWarmupMs ?? 25_000) -
        (Date.now() - (alertState.baseline.startedAt ?? Date.now())),
    ) / 1_000,
  );
  const aboveCount = alertState.badges.filter(
    (level) => typeof currentPrice === "number" && level.price > currentPrice,
  ).length;
  const belowCount = alertState.badges.filter(
    (level) => typeof currentPrice === "number" && level.price < currentPrice,
  ).length;
  const statusLabel = !alertState.baseline.warmedUp
    ? `BASE ${alertState.baseline.sampleCount} · ${warmupSecondsRemaining}s`
    : aboveCount + belowCount
      ? `UP ${aboveCount} / DOWN ${belowCount}`
      : "NO HEAVY LEVELS";
  const depthStatusLabel =
    depthStatus === "disabled"
      ? ""
      : depthStatus === "live"
        ? " · DEEP SNAP"
        : depthStatus === "stale"
          ? " · DEEP STALE"
          : depthStatus === "unavailable"
            ? " · DEEP ERROR"
            : " · DEEP LOAD";
  const svgStyle: CSSProperties = {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  };

  return createPortal(
    <div
      aria-label={`${symbol} passive limit POI overlay`}
      className="poi-limit-badges-overlay"
      data-baseline-median-usd={alertState.baseline.medianUsd}
      data-baseline-threshold-usd={alertState.baseline.thresholdUsd}
      data-baseline-samples={alertState.baseline.sampleCount}
      data-heavy-level-count={alertState.badges.length}
      data-near-limit-count={nearLimitBadges.length}
      data-depth-status={depthStatus}
      style={rootStyle}
    >
      <svg
        aria-hidden="true"
        height={chartHeight}
        style={svgStyle}
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        width={chartWidth}
      >
        {placedBadges.map(({
          level,
          anchorY,
          x,
          top,
          offscale,
        }) => {
          const {
            designWidth,
            scale,
            height: badgeHeight,
          } = getBadgeDimensions(level, chartWidth);
          const localLevelY = (anchorY - top) / scale;
          const isOffset =
            Math.abs(anchorY - top - badgeHeight / 2) > 2 || offscale != null;
          const averageSizeUsd = averageSizes.get(level.key) ?? level.sizeUsd;
          const nearReference = nearLevelsBySide[level.side];
          const nearReferenceUsd = nearReference
            ? averageSizes.get(nearReference.key) ?? nearReference.sizeUsd
            : 0;
          const barRatio = level.isNearPrice
            ? 1
            : nearReferenceUsd > 0
              ? averageSizeUsd / (nearReferenceUsd * 3)
              : 0;
          const label = `${level.side.toUpperCase()} LIMIT · 2S AVG`;
          const tooltip =
            `${label} · ${formatExactPrice(level.price)} · ${formatPoiUsd(averageSizeUsd)} · ` +
            `${level.isNearPrice ? "nearest resting limit" : "structural POI limit"} · ` +
            `${formatPoiTimeframe(level.timeframe)}` +
            (offscale ? ` · outside visible candle range (${offscale})` : "");
          return (
            <g
              key={level.key}
              className={`poi-limit-amount ${level.side} heavy${level.isNearPrice ? " near-limit-poi" : ""}`}
              transform={`translate(${x} ${top}) scale(${scale})`}
              data-level-y={anchorY}
              data-x={x}
              pointerEvents="none"
            >
              <title>{tooltip}</title>
              <path
                className="poi-limit-leader"
                d={`M ${designWidth} ${BADGE_HEIGHT / 2} H ${designWidth + 7} V ${localLevelY}`}
                style={{ display: isOffset ? "inline" : "none" }}
              />
              <circle
                className="poi-limit-node"
                cx={designWidth + 7}
                cy={localLevelY}
                r="2.5"
                style={{ display: isOffset ? "inline" : "none" }}
              />
              <rect
                className="poi-limit-pill"
                width={designWidth}
                height={BADGE_HEIGHT}
                rx="11"
              />
              <path
                className="poi-limit-direction"
                d={level.side === "sell" ? "M 9 7 L 16 7 L 12.5 13 Z" : "M 9 13 L 16 13 L 12.5 7 Z"}
              />
              <text
                x="22"
                y="15"
                className="poi-limit-label"
              >
                {label}
              </text>
              <text x="9" y="39" className="poi-limit-value">
                {formatPoiUsd(averageSizeUsd)}
              </text>
              <text
                x={designWidth - 10}
                y="37"
                textAnchor="end"
                className="poi-limit-usdt"
              >
                USDT
              </text>
              <rect
                className="poi-limit-depth-track"
                x="9"
                y="47"
                width={designWidth - 18}
                height="3"
                rx="1.5"
              />
              <rect
                className="poi-limit-depth-fill"
                x="9"
                y="47"
                width={(designWidth - 18) * Math.max(0, Math.min(1, barRatio))}
                height="3"
                rx="1.5"
              />
            </g>
          );
        })}
      </svg>

      <div aria-label="POI alert settings" style={controlStyle}>
        <button
          aria-pressed={alertState.badgesEnabled}
          onClick={() => alertState.setBadgesEnabled(!alertState.badgesEnabled)}
          style={{
            ...controlButtonStyle,
            color: alertState.badgesEnabled ? "#00e676" : "#879393",
          }}
          type="button"
        >
          BADGES {alertState.badgesEnabled ? "ON" : "OFF"}
        </button>
        <button
          aria-pressed={alertState.voiceEnabled}
          onClick={() => alertState.setVoiceEnabled(!alertState.voiceEnabled)}
          style={{
            ...controlButtonStyle,
            color: alertState.voiceEnabled ? "#00e676" : "#879393",
          }}
          type="button"
        >
          VOICE {alertState.voiceEnabled ? "ON" : "OFF"}
        </button>
        <button
          onClick={alertState.resetBaseline}
          style={controlButtonStyle}
          type="button"
        >
          RESET
        </button>
        <span
          aria-live="polite"
          style={{
            color:
              depthStatus === "stale" || depthStatus === "unavailable"
                ? "#f0a27a"
                : alertState.baseline.warmedUp
                  ? "#91a4a4"
                  : "#c79c58",
            font: "8px/1.2 'JetBrains Mono', ui-monospace, monospace",
          }}
          title={`Median ${formatPoiUsd(alertState.baseline.medianUsd)} · threshold ${formatPoiUsd(alertState.baseline.thresholdUsd)} · ${alertState.baseline.sampleCount} samples · depth ${depthStatus}${depthError ? ` · ${depthError}` : ""}`}
        >
          {statusLabel}{depthStatusLabel}
        </span>
      </div>

    </div>,
    portalTarget,
  );
}
