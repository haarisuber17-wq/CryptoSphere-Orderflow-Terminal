import { useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { TrapToTriggerSetup } from "@/lib/trapToTrigger";
import { formatSetupPrice } from "@/lib/trapToTrigger";
import type { SetupConfluence } from "@/lib/setupConfluence";

type Props = {
  enabled: boolean;
  candles: readonly {
    time: number;
    high: number;
    low: number;
  }[];
  visibleStart: number;
  visibleEnd: number;
  compactMode: boolean;
  setup: TrapToTriggerSetup | null;
};

const CHART_WIDTH = 900;
const PAD = { l: 8, r: 52, t: 64, b: 36 };

export function TradeSetupCard({
  setup,
  confluence,
}: {
  setup: TrapToTriggerSetup | null;
  confluence: SetupConfluence;
}) {
  const ready = setup?.status === "ready";
  const noTrade = setup?.status === "no-trade";
  const direction = setup?.side === "buy" ? "BUY" : "SELL";
  const scoreTone =
    confluence.status === "review"
      ? "positive"
      : confluence.status === "weak"
        ? "caution"
        : "blocked";

  return (
    <section
      className={`trap-setup-card ${ready ? setup.side : noTrade ? "no-trade" : "idle"}`}
      aria-live="polite"
      aria-label="Trap-to-Trigger setup status"
    >
      <div className="trap-setup-heading">
        <span className="trap-setup-light" />
        <strong>{ready ? `${direction} SETUP` : noTrade ? "NO TRADE" : "TRAP-TO-TRIGGER"}</strong>
        <span className="trap-setup-context">
          {ready
            ? `${setup.absorptionMultiplier.toFixed(1)}× ABSORPTION · ${setup.poiKind.replace("-", " ").toUpperCase()}`
            : noTrade
              ? "RISK GATE BLOCKED"
              : "SCANNING SWEEP + RECLAIM"}
        </span>
      </div>
      {setup ? (
        <div className="trap-setup-grid">
          <div><span>ENTRY</span><strong>{formatSetupPrice(setup.entryPrice)}</strong></div>
          <div><span>INVALIDATION</span><strong>{formatSetupPrice(setup.stopPrice)}</strong></div>
          <div><span>TARGET</span><strong>{formatSetupPrice(setup.targetPrice)}</strong></div>
          <div><span>R:R</span><strong>{setup.rewardRisk == null ? "—" : `${setup.rewardRisk.toFixed(2)}R`}</strong></div>
          {noTrade && <p className="trap-setup-reason">{setup.reason}</p>}
        </div>
      ) : (
        <p className="trap-setup-wait">
          No confirmed sweep, reclaim, and matching absorption yet. No setup is being suggested.
        </p>
      )}
      <div className={`setup-confluence ${scoreTone}`} data-testid="setup-confluence">
        <div className="setup-confluence-head">
          <div>
            <span>LIVE CONFLUENCE · NOT WIN PROBABILITY</span>
            <strong>{confluence.score == null ? "—" : `${confluence.score}/100`}</strong>
          </div>
          <span className="setup-confluence-state">
            {confluence.status === "review"
              ? "REVIEW ONLY"
              : confluence.status === "weak"
                ? "WEAK"
                : confluence.status === "blocked"
                  ? "BLOCKED"
                  : "SCANNING"}
          </span>
        </div>
        {confluence.score != null && (
          <>
            <div
              className="setup-confluence-meter"
              role="meter"
              aria-label="Live setup confluence score"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={confluence.score}
            >
              <span style={{ width: `${confluence.score}%` }} />
            </div>
            <div className="setup-confluence-factors">
              {confluence.factors.map((factor) => (
                <div key={factor.label} title={factor.detail}>
                  <span>{factor.label}</span>
                  <strong>
                    {factor.score == null
                      ? "—"
                      : `${factor.score}/${factor.maximum}`}
                  </strong>
                  <small>{factor.detail}</small>
                </div>
              ))}
            </div>
          </>
        )}
        <p className="setup-confluence-reason" role="status" aria-live="polite">
          {confluence.reason}
        </p>
      </div>
      <div className="trap-setup-footnote">
        Heuristic from live public data · unvalidated · no execution
      </div>
    </section>
  );
}

export function TrapToTriggerOverlay({
  enabled,
  candles,
  visibleStart,
  visibleEnd,
  compactMode,
  setup,
}: Props) {
  const height = compactMode ? 300 : 385;
  const visibleCandles = useMemo(
    () => candles.slice(visibleStart, visibleEnd),
    [candles, visibleEnd, visibleStart],
  );
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!enabled || visibleCandles.length < 2) {
      setPortalTarget(null);
      return;
    }
    const surface = document.querySelector<HTMLElement>(".chart-surface");
    const svg = surface?.querySelector<SVGSVGElement>(".candle-svg");
    if (!surface || !svg) return;
    setPortalTarget(surface);
  }, [enabled, visibleCandles.length]);

  const marker = useMemo(() => {
    if (!enabled || !setup || visibleCandles.length < 2) return null;
    const index = visibleCandles.findIndex(
      (candle) => candle.time === setup.candleTime,
    );
    if (index < 0) return null;
    const min = Math.min(...visibleCandles.map((candle) => candle.low));
    const max = Math.max(...visibleCandles.map((candle) => candle.high));
    const span = max - min;
    if (!Number.isFinite(span) || span <= 0) return null;
    const plotHeight = height - PAD.t - PAD.b;
    const y = (price: number) => PAD.t + ((max - price) / span) * plotHeight;
    const isInPlot = (priceY: number) =>
      priceY >= PAD.t && priceY <= height - PAD.b;
    const step = (CHART_WIDTH - PAD.l - PAD.r) / visibleCandles.length;
    const candle = visibleCandles[index];
    if (!candle) return null;
    const x = PAD.l + index * step + step / 2;
    const highY = y(candle.high);
    const lowY = y(candle.low);
    return {
      x,
      highY,
      lowY,
      entryY: y(setup.entryPrice),
      stopY: y(setup.stopPrice),
      targetY: setup.targetPrice == null ? null : y(setup.targetPrice),
      entryVisible: isInPlot(y(setup.entryPrice)),
      stopVisible: isInPlot(y(setup.stopPrice)),
      targetVisible:
        setup.targetPrice != null && isInPlot(y(setup.targetPrice)),
      width: Math.max(5, step * 0.72),
    };
  }, [enabled, height, setup, visibleCandles]);

  if (!enabled || !setup || !marker || !portalTarget) return null;

  const direction = setup.side === "buy" ? "buy" : "sell";
  const markerY =
    direction === "buy"
      ? Math.min(height - PAD.b - 10, marker.lowY + 10)
      : Math.max(PAD.t + 10, marker.highY - 10);

  return createPortal(
    <div className="trap-setup-overlay" aria-hidden="true">
      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${height}`}
        preserveAspectRatio="none"
        width="100%"
        height="100%"
      >
        <g className={`trap-trigger-marker ${direction} ${setup.status}`}>
          <rect
            className="trap-trigger-candle"
            x={marker.x - marker.width / 2}
            y={Math.max(PAD.t, marker.highY - 4)}
            width={marker.width}
            height={Math.max(8, Math.min(height - PAD.b, marker.lowY + 4) - Math.max(PAD.t, marker.highY - 4))}
            rx="3"
          />
          <circle className="trap-trigger-pulse" cx={marker.x} cy={markerY} r="9" />
          <path
            className="trap-trigger-diamond"
            d={`M ${marker.x} ${markerY - 5} L ${marker.x + 5} ${markerY} L ${marker.x} ${markerY + 5} L ${marker.x - 5} ${markerY} Z`}
          />
          {marker.entryVisible && <line className="trap-trigger-entry" x1={marker.x - 8} x2={marker.x + 8} y1={marker.entryY} y2={marker.entryY} />}
          {marker.stopVisible && <line className="trap-trigger-stop" x1={marker.x - 6} x2={marker.x + 6} y1={marker.stopY} y2={marker.stopY} />}
          {marker.targetVisible && marker.targetY != null && (
            <line className="trap-trigger-target" x1={marker.x - 6} x2={marker.x + 6} y1={marker.targetY} y2={marker.targetY} />
          )}
        </g>
      </svg>
    </div>,
    portalTarget,
  );
}
