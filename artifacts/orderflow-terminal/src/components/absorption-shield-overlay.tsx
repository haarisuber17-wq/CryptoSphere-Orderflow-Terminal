import { useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Candle } from "@/hooks/use-binance-market";
import type {
  AbsorptionState,
  ActiveAbsorptionPoi,
} from "@/hooks/useAbsorptionShield";

type Props = {
  enabled: boolean;
  showWatchBadges: boolean;
  candles: readonly Candle[];
  visibleStart: number;
  visibleEnd: number;
  compactMode: boolean;
  currentPrice: number | null;
  pois: readonly ActiveAbsorptionPoi[];
  states: ReadonlyMap<string, AbsorptionState>;
};

type Rect = { x: number; y: number; width: number; height: number };
type ShieldLayout = {
  poi: ActiveAbsorptionPoi;
  state: AbsorptionState;
  mode: "active" | "exiting" | "watching";
  lineY: number;
  lineSegments: Array<{ x1: number; x2: number }>;
  badge: Rect | null;
};

const CHART_WIDTH = 900;
const PAD = { l: 8, r: 52, t: 64, b: 36 };
const BADGE_WIDTH = 194;
const BADGE_HEIGHT = 24;
const EMPTY_RECTS: Rect[] = [];

function intersects(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function sameRects(a: readonly Rect[], b: readonly Rect[]): boolean {
  return (
    a.length === b.length &&
    a.every((rect, index) => {
      const other = b[index];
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

function findBadge(
  lineY: number,
  height: number,
  obstacles: readonly Rect[],
  occupied: readonly Rect[],
): Rect | null {
  const maxX = CHART_WIDTH - PAD.r - BADGE_WIDTH - 8;
  const xCandidates: number[] = [];
  for (let x = maxX; x >= PAD.l + 8; x -= 24) xCandidates.push(x);

  const yCandidates: number[] = [];
  for (let distance = 0; distance <= height; distance += BADGE_HEIGHT + 8) {
    if (distance === 0) {
      yCandidates.push(lineY - BADGE_HEIGHT / 2);
      continue;
    }
    yCandidates.push(
      lineY - BADGE_HEIGHT / 2 - distance,
      lineY - BADGE_HEIGHT / 2 + distance,
    );
  }

  for (const y of yCandidates) {
    if (y < PAD.t + 2 || y + BADGE_HEIGHT > height - PAD.b - 2) continue;
    for (const x of xCandidates) {
      const candidate = {
        x,
        y,
        width: BADGE_WIDTH,
        height: BADGE_HEIGHT,
      };
      if (
        !obstacles.some((rect) => intersects(candidate, rect)) &&
        !occupied.some((rect) => intersects(candidate, rect))
      ) {
        return candidate;
      }
    }
  }
  return null;
}

function availableLineSegments(
  y: number,
  startX: number,
  endX: number,
  obstacles: readonly Rect[],
): Array<{ x1: number; x2: number }> {
  const cuts = obstacles
    .filter((rect) => y >= rect.y - 2 && y <= rect.y + rect.height + 2)
    .map((rect) => ({
      start: Math.max(startX, rect.x - 2),
      end: Math.min(endX, rect.x + rect.width + 2),
    }))
    .filter((cut) => cut.end > cut.start)
    .sort((a, b) => a.start - b.start);
  const segments: Array<{ x1: number; x2: number }> = [];
  let cursor = startX;
  for (const cut of cuts) {
    if (cut.start > cursor + 8) {
      segments.push({ x1: cursor, x2: cut.start });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (endX > cursor + 8) segments.push({ x1: cursor, x2: endX });
  return segments;
}

export default function AbsorptionShieldOverlay({
  enabled,
  showWatchBadges,
  candles,
  visibleStart,
  visibleEnd,
  compactMode,
  currentPrice,
  pois,
  states,
}: Props) {
  const height = compactMode ? 300 : 385;
  const visibleCandles = useMemo(
    () => candles.slice(visibleStart, visibleEnd).filter((candle) =>
      Number.isFinite(candle.high) &&
      Number.isFinite(candle.low) &&
      candle.high >= candle.low,
    ),
    [candles, visibleEnd, visibleStart],
  );
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [obstacles, setObstacles] = useState<Rect[]>(EMPTY_RECTS);

  useLayoutEffect(() => {
    if (!enabled) {
      setPortalTarget(null);
      setObstacles(EMPTY_RECTS);
      return;
    }
    const surface = document.querySelector<HTMLElement>(".chart-surface");
    const svg = surface?.querySelector<SVGSVGElement>(".candle-svg");
    if (!surface || !svg) return;
    setPortalTarget(surface);

    const measure = () => {
      const svgBounds = svg.getBoundingClientRect();
      if (!svgBounds.width || !svgBounds.height) return;
      const rects: Rect[] = [];
      const selectors = [
        ".candle line",
        ".candle rect:not(.candle-hit-area)",
        ".poi-limit-amount",
        ".current-price-marker",
        ".profile-node",
        ".wall-contact-popup",
        ".wall-label",
        ".wall-value-label",
        ".wall-status-label",
      ];
      for (const element of svg.querySelectorAll<SVGGraphicsElement>(
        selectors.join(","),
      )) {
        const bounds = element.getBoundingClientRect();
        if (!bounds.width && !bounds.height) continue;
        const x = ((bounds.left - svgBounds.left) / svgBounds.width) * CHART_WIDTH;
        const y = ((bounds.top - svgBounds.top) / svgBounds.height) * height;
        const width = (bounds.width / svgBounds.width) * CHART_WIDTH;
        const elementHeight = (bounds.height / svgBounds.height) * height;
        rects.push({
          x: x - 2,
          y: y - 2,
          width: Math.max(4, width + 4),
          height: Math.max(4, elementHeight + 4),
        });
      }

      for (const path of svg.querySelectorAll<SVGPathElement>(
        'path[class*="vwap"], path[class*="study-band"]',
      )) {
        try {
          const length = path.getTotalLength();
          for (let distance = 0; distance <= length; distance += 5) {
            const point = path.getPointAtLength(distance);
            rects.push({
              x: point.x - 3,
              y: point.y - 3,
              width: 6,
              height: 6,
            });
          }
        } catch (error) {
          console.warn("Unable to measure chart indicator for shield layout.", error);
        }
      }

      for (const text of svg.querySelectorAll<SVGTextElement>("text")) {
        const bounds = text.getBoundingClientRect();
        const x = ((bounds.left - svgBounds.left) / svgBounds.width) * CHART_WIDTH;
        if (x < CHART_WIDTH - PAD.r - 3) continue;
        const y = ((bounds.top - svgBounds.top) / svgBounds.height) * height;
        rects.push({
          x: x - 2,
          y: y - 2,
          width: Math.max(4, (bounds.width / svgBounds.width) * CHART_WIDTH + 4),
          height: Math.max(4, (bounds.height / svgBounds.height) * height + 4),
        });
      }

      setObstacles((current) => (sameRects(current, rects) ? current : rects));
    };

    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(svg);
    return () => resizeObserver.disconnect();
  }, [enabled, height, visibleCandles]);

  const layouts = useMemo(() => {
    if (!enabled || visibleCandles.length < 2) return [];
    const min = Math.min(...visibleCandles.map((candle) => candle.low));
    const max = Math.max(...visibleCandles.map((candle) => candle.high));
    const span = max - min;
    if (!Number.isFinite(span) || span <= 0) return [];
    const priceToY = (price: number) =>
      PAD.t + ((max - price) / span) * (height - PAD.t - PAD.b);
    const occupied: Rect[] = [];
    const layouts: ShieldLayout[] = [];
    const entries = pois
      .map((poi) => {
        const state = states.get(poi.key);
        return {
          poi,
          state: state ?? {
            side: poi.side,
            multiplier: 0,
            active: false,
            refilling: false,
          },
          mode: state == null
            ? "watching" as const
            : state.active
              ? "active" as const
              : "exiting" as const,
        };
      })
      .filter((entry) => {
        const y = priceToY(
          entry.poi.kind === "depth-wall"
            ? entry.poi.price
            : entry.poi.side === "bid"
              ? entry.poi.zoneLow
              : entry.poi.zoneHigh,
        );
        return y >= PAD.t && y <= height - PAD.b;
      });
    const activeSignals = entries
      .filter((entry) => entry.mode !== "watching")
      .sort((a, b) => {
        const ay = priceToY(a.poi.side === "bid" ? a.poi.zoneLow : a.poi.zoneHigh);
        const by = priceToY(b.poi.side === "bid" ? b.poi.zoneLow : b.poi.zoneHigh);
        return ay - by || a.poi.key.localeCompare(b.poi.key);
      });
    const latestPrice =
      currentPrice != null && Number.isFinite(currentPrice)
        ? currentPrice
        : visibleCandles[visibleCandles.length - 1]?.close ?? 0;
    const watchPois = entries
      .filter(
        (entry) =>
          entry.mode === "watching" &&
          (entry.poi.side === "bid"
            ? entry.poi.zoneLow <= latestPrice
            : entry.poi.zoneHigh >= latestPrice),
      )
      .sort(
        (a, b) =>
          Number(b.poi.kind === "depth-wall") -
            Number(a.poi.kind === "depth-wall") ||
          Math.abs(a.poi.price - latestPrice) -
            Math.abs(b.poi.price - latestPrice) ||
          b.poi.createdAt - a.poi.createdAt,
      )
      .slice(0, 8);

    for (const { poi, state, mode } of [...activeSignals, ...watchPois]) {
      const outsideOffset = Math.max(
        (poi.zoneHigh - poi.zoneLow) * 0.08,
        poi.price * 0.00002,
      );
      const linePrice =
        poi.side === "bid"
          ? poi.zoneLow - outsideOffset
          : poi.zoneHigh + outsideOffset;
      const rawLineY = priceToY(linePrice);
      const lineY =
        poi.kind === "depth-wall"
          ? Math.max(PAD.t + 1, Math.min(height - PAD.b - 1, rawLineY))
          : rawLineY;
      if (lineY < PAD.t || lineY > height - PAD.b) continue;

      const badge = findBadge(lineY, height, obstacles, occupied);
      if (badge) occupied.push(badge);
      const lineObstacles = badge ? [...obstacles, ...occupied] : obstacles;
      const lineSegments = availableLineSegments(
        lineY,
        PAD.l,
        CHART_WIDTH - PAD.r - 2,
        lineObstacles,
      );
      layouts.push({ poi, state, mode, lineY, lineSegments, badge });
    }
    return layouts;
  }, [currentPrice, enabled, height, obstacles, pois, states, visibleCandles]);

  if (!enabled || !portalTarget || !layouts.length) return null;

  return createPortal(
    <div className="absorption-shield-overlay" aria-hidden="true">
      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${height}`}
        preserveAspectRatio="none"
        width="100%"
        height="100%"
      >
        {layouts.map(({ poi, state, mode, lineY, lineSegments, badge }) => {
          const direction = poi.side === "bid" ? "bid" : "ask";
          const label =
            mode === "watching"
              ? `POI WATCH • ${direction.toUpperCase()}`
              : `ABSORBED • ${state.multiplier.toFixed(1)}x • ${
                  direction === "bid" ? "BID TRAP" : "ASK TRAP"
                }`;
          const bias =
            direction === "bid"
              ? "SELLERS TRAPPED / UPSIDE REVERSAL BIAS"
              : "BUYERS TRAPPED / DOWNSIDE REVERSAL BIAS";
          return (
            <g
              key={poi.key}
              className={`absorption-shield ${direction} ${mode}${
                state.refilling ? " refilling" : ""
              }`}
            >
              <title>{bias}</title>
              {lineSegments.map((segment, index) => (
                <line
                  key={`${poi.key}-line-${index}`}
                  x1={segment.x1}
                  x2={segment.x2}
                  y1={lineY}
                  y2={lineY}
                  className="absorption-shield-line"
                />
              ))}
              {badge && (mode !== "watching" || showWatchBadges) && (
                <g className="absorption-shield-badge">
                  <rect
                    className="absorption-shield-pill"
                    x={badge.x}
                    y={badge.y}
                    width={badge.width}
                    height={badge.height}
                    rx="7"
                  />
                  <text
                    className="absorption-shield-label"
                    x={badge.x + 9}
                    y={badge.y + 15.5}
                  >
                    {label}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>
    </div>,
    portalTarget,
  );
}
