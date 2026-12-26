import type { EvaluatedSignal } from "./types";
import type { RiskRoute } from "./riskRouter";

const FACTOR_LABELS = [
  "Price reaction / POI",
  "CPP divergence / absorption",
  "CSDB balance / delta flip",
  "Open-interest surge / unwind",
  "Funding extreme / crowding",
];

const TIER_LABELS = {
  PRIME_5_OF_5: "PRIME · 5/5",
  SECONDARY_3_TO_4: "SECONDARY · 3–4/5",
  NO_TRADE: "NO TRADE",
};

export default function OrderflowConfluencePanel({
  signal,
  route,
  history,
  maxPositionUsd,
  onMaxPositionUsdChange,
}: {
  signal: EvaluatedSignal | null;
  route: RiskRoute | null;
  history: EvaluatedSignal[];
  maxPositionUsd: number;
  onMaxPositionUsdChange: (value: number) => void;
}) {
  const factorByKey = new Map(signal?.factors.map((factor) => [factor.key, factor]));
  const factorKeys = ["price-poi", "cpp", "csdb", "open-interest", "funding"] as const;
  return (
    <section className="panel of-confluence-panel" id="orderflow-confluence">
      <div className="panel-head">
        <div className="panel-title">5-METRIC ORDERFLOW CONFLUENCE</div>
        <span className="panel-rule" />
      </div>
      <div className="of-confluence-summary">
        <div>
          <span>DIRECTION</span>
          <strong className={`of-direction ${signal?.direction.toLowerCase() ?? "neutral"}`}>
            {signal?.direction ?? "NEUTRAL"}
          </strong>
        </div>
        <div>
          <span>TIER</span>
          <strong className={`of-tier ${signal?.tier.toLowerCase() ?? "no-trade"}`}>
            {signal
              ? `${TIER_LABELS[signal.tier]} · ${signal.matchingFactors}/5`
              : "WAITING"}
          </strong>
        </div>
        <div>
          <span>RISK MULTIPLIER</span>
          <strong>{signal ? `${signal.riskMultiplier.toFixed(1)}×` : "—"}</strong>
        </div>
        <div>
          <span>ROUTE / ALERT</span>
          <strong className={`of-route ${route?.status.toLowerCase() ?? "idle"}`}>
            {route?.status.replace("_", " ") ?? "WAITING FOR CLOSED BAR + POI"}
          </strong>
          {route && route.status !== "IGNORE" && (
            <small className="of-route-cap">
              POSITION CAP ${route.maxPositionUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}
            </small>
          )}
        </div>
        <label className="of-position-cap">
          <span>MAX POSITION USD</span>
          <input
            type="number"
            min="0"
            step="100"
            value={maxPositionUsd}
            onChange={(event) => {
              const next = Number(event.currentTarget.value);
              if (Number.isFinite(next) && next >= 0) onMaxPositionUsdChange(next);
            }}
          />
        </label>
      </div>
      <div className="of-factor-list">
        {factorKeys.map((key, index) => {
          const factor = factorByKey.get(key);
          return (
            <div className={`of-factor-row ${factor?.matched ? "matched" : ""}`} key={key}>
              <span className={`of-factor-check ${factor?.matched ? "checked" : ""}`}>
                {factor?.matched ? "✓" : "·"}
              </span>
              <strong>{FACTOR_LABELS[index]}</strong>
              <small>{factor?.detail ?? "Waiting for a confirmed POI setup."}</small>
              <b className={`of-factor-direction ${factor?.direction.toLowerCase() ?? "neutral"}`}>
                {factor?.available ? factor.direction : "WAIT"}
              </b>
            </div>
          );
        })}
      </div>
      <div className="of-signal-log" aria-label="Recent orderflow signal evaluations">
        <div className="of-signal-log-head"><strong>RECENT EVALUATIONS</strong><span>NO-TRADE results remain logged</span></div>
        {history.length ? history.slice(0, 6).map((item) => (
          <div className="of-signal-log-row" key={`${item.symbol}:${item.interval}:${item.barTime}`}>
            <time>{new Date(item.barTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
            <span>{item.symbol} · {item.interval}</span>
            <b className={`of-tier ${item.tier.toLowerCase()}`}>{TIER_LABELS[item.tier]}</b>
            <small>{item.direction} · {item.matchingFactors}/5</small>
          </div>
        )) : <div className="of-empty-log">Signals evaluate only after a bar closes near an order block or FVG.</div>}
      </div>
      <p className="of-confluence-note">
        Analytical alerts only; no order is submitted. OI/funding are public-feed proxies.
      </p>
    </section>
  );
}
