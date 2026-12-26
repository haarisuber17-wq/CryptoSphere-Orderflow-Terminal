import { ChevronDown, ShieldCheck } from "lucide-react";
import type { RiskRoute } from "./riskRouter";
import type { EvaluatedSignal } from "./types";

function strengthFor(signal: EvaluatedSignal | null) {
  if (!signal) return { label: "WAITING", tone: "waiting" };
  if (signal.tier === "PRIME_5_OF_5") return { label: "STRONG", tone: "strong" };
  if (signal.tier === "SECONDARY_3_TO_4") return { label: "MEDIUM", tone: "medium" };
  return { label: "LOW", tone: "low" };
}

export default function OrderflowStatusBadge({
  signal,
  route,
}: {
  signal: EvaluatedSignal | null;
  route: RiskRoute | null;
}) {
  const strength = strengthFor(signal);
  const matched = signal?.matchingFactors ?? null;
  const criteriaScore = matched == null ? null : Math.round((matched / 5) * 100);

  return (
    <div className="of-top-badge-row">
      <details className={`of-top-badge ${strength.tone}`}>
        <summary>
          <span className="of-top-badge-name">5-METRIC FLOW</span>
          <b>{matched == null ? "—/5" : `${matched}/5`}</b>
          <span className="of-top-badge-strength">{strength.label}</span>
          <ChevronDown size={13} />
        </summary>
        <div className="of-top-badge-popover">
          <div className="of-top-badge-title">
            <ShieldCheck size={15} />
            <strong>ORDERFLOW CONFLUENCE</strong>
            <span className={`of-route ${route?.status.toLowerCase() ?? "idle"}`}>
              {route?.status.replace("_", " ") ?? "WAITING"}
            </span>
          </div>
          <div className="of-top-badge-metrics">
            <div>
              <span>CRITERIA MATCHED</span>
              <strong>{matched == null ? "Waiting for POI setup" : `${matched} / 5`}</strong>
            </div>
            <div>
              <span>STRENGTH</span>
              <strong className={`of-badge-strength ${strength.tone}`}>{strength.label}</strong>
            </div>
            <div>
              <span>CONFLUENCE SCORE</span>
              <strong>{criteriaScore == null ? "—" : `${criteriaScore}%`}</strong>
            </div>
            <div>
              <span>WIN PROBABILITY</span>
              <strong>Not calibrated</strong>
            </div>
          </div>
          <p>
            Score is the share of matching criteria, not a measured win rate.
            A reliable win probability requires historical backtesting.
          </p>
          {signal && (
            <div className="of-top-badge-factors">
              {signal.factors.map((factor) => (
                <div key={factor.key} className={factor.matched ? "matched" : ""}>
                  <i>{factor.matched ? "✓" : "·"}</i>
                  <span>{factor.label}</span>
                  <b>{factor.available ? factor.direction : "WAIT"}</b>
                </div>
              ))}
            </div>
          )}
          <button
            type="button"
            className="of-top-badge-link"
            onClick={() =>
              document
                .getElementById("orderflow-confluence")
                ?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
          >
            OPEN CONFLUENCE PANEL
          </button>
        </div>
      </details>
    </div>
  );
}
