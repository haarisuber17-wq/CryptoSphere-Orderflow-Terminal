import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Candle, DepthLevel } from "@/hooks/use-binance-market";

type Props = {
  enabled: boolean;
  candles: readonly Candle[];
  bids: readonly DepthLevel[];
  asks: readonly DepthLevel[];
  currentPrice: number | null;
  priceTickSize: number | null;
  compactMode: boolean;
};

type Cluster = {
  id: string;
  side: "bid" | "ask";
  price: number;
  notional: number;
  desiredY: number;
};

type PositionedCluster = Cluster & {
  level: number;
  displayY: number;
};

const WIDTH = 900;
const PADDING = { left: 8, right: 52, top: 64, bottom: 36 };
const BADGE_WIDTH = 150;
const BADGE_HEIGHT = 38;
const BADGE_X = 360;
const BADGE_GAP = BADGE_HEIGHT + 5;

function median(values: readonly number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function clusterLevels(
  levels: readonly DepthLevel[],
  side: "bid" | "ask",
  currentPrice: number,
  minPrice: number,
  maxPrice: number,
  tickSize: number | null,
) {
  const eligible = levels
    .filter(
      (level) =>
        level.side === side &&
        Number.isFinite(level.price) &&
        Number.isFinite(level.qty) &&
        level.price > 0 &&
        level.qty > 0 &&
        level.price >= minPrice &&
        level.price <= maxPrice &&
        (side === "ask"
          ? level.price > currentPrice
          : level.price < currentPrice),
    )
    .sort((a, b) => (side === "ask" ? a.price - b.price : b.price - a.price));
  if (!eligible.length) return [];

  const gap = Math.max(
    (tickSize != null && tickSize > 0 ? tickSize * 3 : 0),
    currentPrice * 0.00001,
  );
  const maxClusterWidth = Math.max(
    gap * 4,
    (tickSize != null && tickSize > 0 ? tickSize * 12 : 0),
  );
  const groups: DepthLevel[][] = [];

  for (const level of eligible) {
    const currentGroup = groups[groups.length - 1];
    const first = currentGroup?.[0];
    const previous = currentGroup?.[currentGroup.length - 1];
    if (
      currentGroup &&
      first &&
      previous &&
      Math.abs(level.price - previous.price) <= gap &&
      Math.abs(level.price - first.price) <= maxClusterWidth
    ) {
      currentGroup.push(level);
    } else {
      groups.push([level]);
    }
  }

  const levelNotionals = eligible.map((level) => level.price * level.qty);
  const qualificationFloor = Math.max(
    median(levelNotionals) * 2.2,
    Math.max(...levelNotionals) * 0.48,
  );

  return groups
    .map((group) => {
      const notional = group.reduce(
        (total, level) => total + level.price * level.qty,
        0,
      );
      const weightedPrice = group.reduce(
        (total, level) => total + level.price * level.price * level.qty,
        0,
      ) / notional;
      const firstPrice = group[0]?.price ?? weightedPrice;
      return {
        id: `${side}:${firstPrice}`,
        side,
        price: weightedPrice,
        notional,
      };
    })
    .filter((cluster) => cluster.notional >= qualificationFloor)
    .sort((a, b) =>
      side === "ask" ? a.price - b.price : b.price - a.price,
    )
    .slice(0, 3);
}

function placeClusters(
  clusters: ReturnType<typeof clusterLevels>,
  side: "bid" | "ask",
  yForPrice: (price: number) => number,
  currentY: number,
  chartHeight: number,
): PositionedCluster[] {
  const firstCenter = PADDING.top + BADGE_HEIGHT / 2;
  const lastCenter = chartHeight - PADDING.bottom - BADGE_HEIGHT / 2;
  const minCenter =
    side === "ask"
      ? firstCenter
      : Math.max(firstCenter, currentY + BADGE_HEIGHT / 2 + 5);
  const maxCenter =
    side === "ask"
      ? Math.min(lastCenter, currentY - BADGE_HEIGHT / 2 - 5)
      : lastCenter;
  if (maxCenter < minCenter) return [];

  const capacity = Math.floor((maxCenter - minCenter) / BADGE_GAP) + 1;
  const chosen = clusters.slice(0, Math.min(3, capacity));
  const positioned = chosen
    .map((cluster, index) => ({
      ...cluster,
      level: index + 1,
      desiredY: yForPrice(cluster.price),
      displayY: yForPrice(cluster.price),
    }))
    .sort((a, b) => a.desiredY - b.desiredY);

  positioned.forEach((cluster, index) => {
    if (index === 0) {
      cluster.displayY = Math.max(minCenter, cluster.desiredY);
      return;
    }
    const previous = positioned[index - 1];
    if (previous) {
      cluster.displayY = Math.max(
        cluster.desiredY,
        previous.displayY + BADGE_GAP,
      );
    }
  });

  const last = positioned[positioned.length - 1];
  if (last && last.displayY > maxCenter) {
    const shift = maxCenter - last.displayY;
    positioned.forEach((cluster) => {
      cluster.displayY += shift;
    });
  }
  const first = positioned[0];
  if (first && first.displayY < minCenter) {
    const shift = minCenter - first.displayY;
    positioned.forEach((cluster) => {
      cluster.displayY += shift;
    });
  }
  return positioned;
}

function formatUsd(value: number) {
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(0)}K`;
  return `$${Math.round(value)}`;
}

function DepthBadge({
  cluster,
  displayY,
}: {
  cluster: PositionedCluster;
  displayY: number;
}) {
  const targetRef = useRef(cluster.notional);
  targetRef.current = cluster.notional;
  const [smoothedTarget, setSmoothedTarget] = useState(cluster.notional);
  const [displayAmount, setDisplayAmount] = useState(cluster.notional);
  const displayAmountRef = useRef(displayAmount);
  displayAmountRef.current = displayAmount;
  const [motion, setMotion] = useState<"none" | "add" | "pull">("none");
  const previousAmountRef = useRef(cluster.notional);
  const lastMotionAtRef = useRef(0);

  useEffect(() => {
    const samples: Array<{ time: number; value: number }> = [
      { time: Date.now(), value: targetRef.current },
    ];
    const timer = window.setInterval(() => {
      const now = Date.now();
      samples.push({ time: now, value: targetRef.current });
      while (samples.length > 1 && samples[0].time < now - 2_000) {
        samples.shift();
      }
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
    ) {
      return;
    }
    lastMotionAtRef.current = Date.now();
    setMotion(difference > 0 ? "add" : "pull");
    const timer = window.setTimeout(() => setMotion("none"), 650);
    return () => window.clearTimeout(timer);
  }, [smoothedTarget]);

  const isBuy = cluster.side === "bid";
  const actualY = cluster.desiredY;
  const offsetY = actualY - displayY + BADGE_HEIGHT / 2;
  const isOffset = Math.abs(actualY - displayY) > 2;
  const pillY = displayY - BADGE_HEIGHT / 2;

  return (
    <g
      className={`poi-limit-amount poi-depth-badge ${isBuy ? "buy" : "sell"}${displayAmount >= 1_000_000 ? " heavy" : ""}${motion !== "none" ? ` is-${motion}` : ""}`}
      transform={`translate(${BADGE_X} ${pillY})`}
      aria-label={`${isBuy ? "Buy" : "Sell"} limit level ${cluster.level}, ${formatUsd(displayAmount)} USDT`}
      data-testid={`poi-depth-badge-${cluster.side}-${cluster.level}`}
    >
      {isOffset && (
        <>
          <path
            className="poi-limit-leader"
            d={`M ${BADGE_WIDTH} ${BADGE_HEIGHT / 2} H ${BADGE_WIDTH + 4} V ${offsetY}`}
          />
          <circle
            className="poi-limit-node"
            cx={BADGE_WIDTH + 4}
            cy={offsetY}
            r="2.5"
          />
        </>
      )}
      <rect
        className="poi-limit-pill"
        width={BADGE_WIDTH}
        height={BADGE_HEIGHT}
        rx="6"
      />
      <line
        className="poi-limit-accent"
        x1="0"
        y1="5"
        x2="0"
        y2={BADGE_HEIGHT - 5}
      />
      <text x="10" y="12" className="poi-limit-label">
        {isBuy ? "▲ BUY" : "▼ SELL"} LIMIT · L{cluster.level} · 2S AVG
      </text>
      <text x="10" y="31" className="poi-limit-value">
        {formatUsd(displayAmount)}
      </text>
      <text
        x={BADGE_WIDTH - 9}
        y="31"
        className="poi-limit-usdt"
        textAnchor="end"
      >
        USDT
      </text>
    </g>
  );
}

export default function PoiDepthLimitBadgesOverlay({
  enabled,
  candles,
  bids,
  asks,
  currentPrice,
  priceTickSize,
  compactMode,
}: Props) {
  const [svg, setSvg] = useState<SVGSVGElement | null>(null);

  useLayoutEffect(() => {
    if (!enabled) {
      setSvg(null);
      return undefined;
    }
    const findChartSvg = () => {
      const next = document.querySelector<SVGSVGElement>(
        "#price-action .chart-surface .candle-svg",
      );
      setSvg((current) => (current === next ? current : next));
    };
    findChartSvg();
    const observer = new MutationObserver(findChartSvg);
    observer.observe(document.querySelector("#price-action") ?? document.body, {
      childList: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [enabled]);

  const visible = candles.filter(
    (candle) =>
      Number.isFinite(candle.low) &&
      Number.isFinite(candle.high) &&
      candle.high >= candle.low,
  );
  const chartHeight = compactMode ? 300 : 385;
  if (!enabled || !svg || !visible.length || currentPrice == null) return null;

  const minPrice = Math.min(...visible.map((candle) => candle.low));
  const maxPrice = Math.max(...visible.map((candle) => candle.high));
  const span = maxPrice - minPrice || 1;
  const yForPrice = (value: number) =>
    PADDING.top +
    ((maxPrice - value) / span) *
      (chartHeight - PADDING.top - PADDING.bottom);
  const currentY = yForPrice(currentPrice);
  const clusters = [
    ...clusterLevels(
      asks,
      "ask",
      currentPrice,
      minPrice,
      maxPrice,
      priceTickSize,
    ),
    ...clusterLevels(
      bids,
      "bid",
      currentPrice,
      minPrice,
      maxPrice,
      priceTickSize,
    ),
  ];
  const badges = [
    ...placeClusters(
      clusters.filter((cluster) => cluster.side === "ask"),
      "ask",
      yForPrice,
      currentY,
      chartHeight,
    ),
    ...placeClusters(
      clusters.filter((cluster) => cluster.side === "bid"),
      "bid",
      yForPrice,
      currentY,
      chartHeight,
    ),
  ];

  return createPortal(
    <g className="poi-depth-limit-badges" pointerEvents="none">
      {badges.map((cluster) => (
        <DepthBadge
          key={cluster.id}
          cluster={cluster}
          displayY={cluster.displayY}
        />
      ))}
    </g>,
    svg,
  );
}
