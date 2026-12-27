import { useMemo } from "react";
import type { OrderflowTelemetry, TimedValue } from "./useOrderflowTelemetry";

function compact(value: number | null) {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (Math.abs(value) >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (Math.abs(value) >= 1e3) return `${(value / 1e3).toFixed(2)}K`;
  return value.toFixed(2);
}

function signed(value: number | null, digits = 2) {
  return value == null || !Number.isFinite(value)
    ? "—"
    : `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;
}

const OI_CANDLE_INTERVAL_MS = 5 * 60_000;

function OpenInterestChart({ points }: { points: TimedValue[] }) {
  const width = 900;
  const height = 150;
  const pad = { left: 10, right: 12, top: 12, bottom: 12 };
  const bars = useMemo(() => {
    const groups = new Map<number, TimedValue[]>();
    for (const point of points) {
      const candleTime =
        Math.floor(point.time / OI_CANDLE_INTERVAL_MS) * OI_CANDLE_INTERVAL_MS;
      const group = groups.get(candleTime) ?? [];
      group.push(point);
      groups.set(candleTime, group);
    }
    let previousClose: number | null = null;
    return [...groups.entries()]
      .sort(([a], [b]) => a - b)
      .slice(-48)
      .map(([time, samples]) => {
        const close = samples[samples.length - 1]!.value;
        const open = previousClose ?? samples[0]!.value;
        previousClose = close;
        return {
          time,
          open,
          high: Math.max(open, ...samples.map((sample) => sample.value)),
          low: Math.min(open, ...samples.map((sample) => sample.value)),
          close,
        };
      });
  }, [points]);
  if (!bars.length) {
    return <div className="of-empty-chart">Collecting live and historical open-interest samples…</div>;
  }
  const min = Math.min(...bars.map((bar) => bar.low));
  const max = Math.max(...bars.map((bar) => bar.high));
  const span = max - min || Math.max(Math.abs(max) * 0.001, 1);
  const plotHeight = height - pad.top - pad.bottom;
  const step = (width - pad.left - pad.right) / bars.length;
  const y = (value: number) => pad.top + ((max - value) / span) * plotHeight;
  const candleWidth = Math.max(3, step * 0.56);
  return (
    <svg
      className="of-chart-svg"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="Rolling open-interest candlestick chart"
    >
      {[0, 0.25, 0.5, 0.75, 1].map((ratio) => (
        <line
          key={ratio}
          className="of-chart-grid"
          x1={pad.left}
          x2={width - pad.right}
          y1={pad.top + ratio * plotHeight}
          y2={pad.top + ratio * plotHeight}
        />
      ))}
      {bars.map((bar, index) => {
        const x = pad.left + index * step + step / 2;
        const rising = bar.close >= bar.open;
        const color = rising ? "var(--green)" : "var(--red)";
        return (
          <g key={bar.time} className="of-oi-candle">
            <line
              x1={x}
              x2={x}
              y1={y(bar.high)}
              y2={y(bar.low)}
              stroke={color}
              strokeWidth="1"
            />
            <rect
              x={x - candleWidth / 2}
              y={Math.min(y(bar.open), y(bar.close))}
              width={candleWidth}
              height={Math.max(1.5, Math.abs(y(bar.open) - y(bar.close)))}
              fill={color}
              opacity=".9"
            />
          </g>
        );
      })}
    </svg>
  );
}

function FundingChart({ points }: { points: TimedValue[] }) {
  const width = 900;
  const height = 100;
  const pad = { left: 10, right: 12, top: 10, bottom: 10 };
  const data = points.slice(-36);
  if (!data.length) {
    return <div className="of-empty-chart">Collecting funding-rate history…</div>;
  }
  const min = Math.min(0, ...data.map((point) => point.value));
  const max = Math.max(0, ...data.map((point) => point.value));
  const span = max - min || 0.0001;
  const x = (index: number) =>
    pad.left +
    (index / Math.max(1, data.length - 1)) * (width - pad.left - pad.right);
  const y = (value: number) =>
    pad.top + ((max - value) / span) * (height - pad.top - pad.bottom);
  const path = data
    .map((point, index) => `${index ? "L" : "M"}${x(index)},${y(point.value)}`)
    .join(" ");
  return (
    <svg
      className="of-funding-svg"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="Rolling funding-rate history chart"
    >
      <line
        className="of-chart-zero"
        x1={pad.left}
        x2={width - pad.right}
        y1={y(0)}
        y2={y(0)}
      />
      <path d={path} className="of-funding-line" />
    </svg>
  );
}

export default function OrderflowTelemetryPanels({
  symbol,
  interval,
  telemetry,
}: {
  symbol: string;
  interval: string;
  telemetry: OrderflowTelemetry;
}) {
  return (
    <>
      <section className="panel of-telemetry-panel" id="open-interest-chart">
        <div className="panel-head">
          <div className="panel-title">OPEN INTEREST · ROLLING CANDLES</div>
          <span className="panel-rule" />
        </div>
        <div className="of-telemetry-head">
          <span className="instrument-label">
            {symbol} <small>· {interval}</small>
          </span>
          <span className="live-tag">
            <i /> {telemetry.openInterest == null ? "CONNECTING" : "LIVE"}
          </span>
        </div>
        <OpenInterestChart points={telemetry.openInterestHistory} />
        <div className="of-metrics-row">
          <div><span>LIVE OI</span><strong>{compact(telemetry.openInterest)}</strong></div>
          <div><span>5M ΔOI</span><strong className={telemetry.oiDeltaPct == null ? "" : telemetry.oiDeltaPct >= 0 ? "green" : "red"}>{signed(telemetry.oiDeltaPct)}%</strong></div>
          <div><span>SLOPE / MIN</span><strong>{compact(telemetry.oiSlopePerMinute)}</strong></div>
          <div><span>OI Z-SCORE</span><strong>{signed(telemetry.oiZScore)}</strong></div>
          <small>{telemetry.openInterestHistory.length} samples · OI units are exchange contracts</small>
        </div>
        {telemetry.error && <div className="of-telemetry-error" role="status">{telemetry.error}</div>}
      </section>
      <section className="panel of-telemetry-panel" id="funding-rate-module">
        <div className="panel-head">
          <div className="panel-title">FUNDING RATE · CROWDING CONTEXT</div>
          <span className="panel-rule" />
        </div>
        <div className="of-telemetry-head">
          <span className="instrument-label">
            {symbol} <small>· rolling settlement history</small>
          </span>
          <span className={`of-crowding ${telemetry.crowdingBias === "NEUTRAL" ? "" : "extreme"}`}>
            {telemetry.crowdingBias}
          </span>
        </div>
        <FundingChart points={telemetry.fundingHistory} />
        <div className="of-metrics-row">
          <div><span>LIVE RATE</span><strong className={telemetry.fundingRate == null ? "" : telemetry.fundingRate >= 0 ? "red" : "green"}>{telemetry.fundingRate == null ? "—" : `${signed(telemetry.fundingRate * 100, 4)}%`}</strong></div>
          <div><span>ROLLING MEAN</span><strong>{telemetry.fundingMean == null ? "—" : `${signed(telemetry.fundingMean * 100, 4)}%`}</strong></div>
          <div><span>EXTREME</span><strong className={telemetry.fundingExtreme ? "amber" : ""}>{telemetry.fundingExtreme ? "YES" : "NO"}</strong></div>
          <small>{telemetry.fundingHistory.length} funding observations · contrarian context only</small>
        </div>
      </section>
    </>
  );
}
