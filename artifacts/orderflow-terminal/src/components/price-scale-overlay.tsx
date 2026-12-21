import { useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Candle } from "@/hooks/use-binance-market";

type Props = {
  enabled: boolean;
  candles: readonly Candle[];
  visibleStart: number;
  visibleEnd: number;
  compactMode: boolean;
  currentPrice: number | null;
  priceTickSize: number | null;
};

const PAD = { t: 64, b: 36 };
const TICK_RATIOS = [0, 0.25, 0.5, 0.75, 1];

function priceDigits(value: number, tickSize: number | null): number {
  if (tickSize != null && Number.isFinite(tickSize) && tickSize > 0) {
    let scaledTick = tickSize;
    let digits = 0;
    while (
      digits < 12 &&
      Math.abs(scaledTick - Math.round(scaledTick)) >
        Number.EPSILON * Math.max(1, Math.abs(scaledTick)) * 8
    ) {
      scaledTick *= 10;
      digits += 1;
    }
    return digits;
  }
  if (Math.abs(value) >= 100) return 2;
  if (Math.abs(value) >= 1) return 4;
  if (Math.abs(value) >= 0.01) return 6;
  return 8;
}

function formatPrice(value: number, tickSize: number | null): string {
  const digits = priceDigits(value, tickSize);
  return value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export default function PriceScaleOverlay({
  enabled,
  candles,
  visibleStart,
  visibleEnd,
  compactMode,
  currentPrice,
  priceTickSize,
}: Props) {
  const height = compactMode ? 300 : 385;
  const visible = useMemo(
    () =>
      candles
        .slice(visibleStart, visibleEnd)
        .filter(
          (candle) =>
            Number.isFinite(candle.high) &&
            Number.isFinite(candle.low) &&
            candle.high >= candle.low,
        ),
    [candles, visibleEnd, visibleStart],
  );
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!enabled || visible.length < 2) {
      setPortalTarget(null);
      return;
    }
    const surface = document.querySelector<HTMLElement>(".chart-surface");
    setPortalTarget(surface);
  }, [enabled, visible.length]);

  if (!enabled || visible.length < 2 || !portalTarget) return null;

  const min = Math.min(...visible.map((candle) => candle.low));
  const max = Math.max(...visible.map((candle) => candle.high));
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return null;

  const latestCandle = visible[visible.length - 1];
  const displayPrice =
    currentPrice != null && Number.isFinite(currentPrice)
      ? currentPrice
      : latestCandle?.close ?? null;
  const currentRatio =
    displayPrice != null ? (max - displayPrice) / span : null;
  const plotHeight = height - PAD.t - PAD.b;
  const currentVisible =
    currentRatio != null &&
    currentRatio >= 0 &&
    currentRatio <= 1;
  const currentY = currentVisible
    ? PAD.t + currentRatio * plotHeight
    : null;

  return createPortal(
    <div className="price-scale-overlay" aria-label="Price scale in USDT">
      <div
        className="price-scale-rail"
        style={{
          top: `${(PAD.t / height) * 100}%`,
          bottom: `${(PAD.b / height) * 100}%`,
        }}
      />
      {TICK_RATIOS.map((ratio) => {
        const tickY = PAD.t + ratio * plotHeight;
        if (currentY != null && Math.abs(tickY - currentY) < 14) return null;
        const value = max - ratio * span;
        return (
          <div
            className="price-scale-label"
            key={ratio}
            data-testid="price-scale-tick"
            style={{ top: `${(tickY / height) * 100}%` }}
          >
            {formatPrice(value, priceTickSize)}
          </div>
        );
      })}
      {currentY != null && displayPrice != null && (
        <div
          className="price-scale-current"
          style={{ top: `${(currentY / height) * 100}%` }}
          aria-label={`Current price ${formatPrice(displayPrice, priceTickSize)}`}
          data-testid="price-scale-current"
        >
          {formatPrice(displayPrice, priceTickSize)}
        </div>
      )}
    </div>,
    portalTarget,
  );
}
