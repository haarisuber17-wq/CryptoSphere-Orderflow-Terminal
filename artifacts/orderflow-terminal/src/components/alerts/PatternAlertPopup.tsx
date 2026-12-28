import { BellRing, VolumeX, X } from 'lucide-react';
import type { DivergenceAlert } from '@/types/divergence';

export interface PatternAlertPopupProps {
  alert: DivergenceAlert;
  usedFallbackSubBars?: boolean;
  onAcknowledge: (alert: DivergenceAlert) => void;
  onMuteTimeframe: (timeframe: DivergenceAlert['timeframe']) => void;
  onClose?: (alert: DivergenceAlert) => void;
}

export default function PatternAlertPopup({
  alert,
  usedFallbackSubBars = false,
  onAcknowledge,
  onMuteTimeframe,
  onClose,
}: PatternAlertPopupProps) {
  const bullish = alert.bias === 'BULLISH';
  const badgeLabel = alert.studyStrength
    ? `${alert.studyStrength.strong} STRONGER`
    : alert.bias;
  const badgeTone = alert.studyStrength
    ? 'pattern-neutral'
    : bullish
      ? 'pattern-bullish'
      : alert.bias === 'BEARISH'
        ? 'pattern-bearish'
        : 'pattern-neutral';
  return (
    <aside className="pattern-alert-popup" role="alert" aria-live="assertive">
      <button
        type="button"
        className="pattern-alert-close"
        aria-label="Close alert"
        onClick={() => onClose?.(alert)}
      >
        <X size={14} />
      </button>
      <div className="pattern-alert-head">
        <span className="pattern-alert-icon"><BellRing size={16} /></span>
        <div>
          <div className="pattern-alert-title-row">
            <strong>{alert.patternName}</strong>
            <span className="pattern-alert-tf">{alert.timeframe}</span>
          </div>
          <span className="pattern-alert-symbol">{alert.symbol}</span>
        </div>
      </div>
      <div className="pattern-alert-badges">
        <span className={badgeTone}>{badgeLabel}</span>
        <span>{alert.category}</span>
        <span>CONF {alert.isClosedConfirmation ? 'CLOSED' : 'LIVE'}</span>
      </div>
      <p>{alert.summary}</p>
      <div className="pattern-alert-metrics">
        <div><span>Coordination</span><b>{alert.coordinationScore}/100</b></div>
        <div><span>Invalidation</span><b>{alert.invalidationLevel?.toPrecision(7) ?? 'N/A'}</b></div>
      </div>
      {usedFallbackSubBars && (
        <div className="pattern-alert-fallback">
          Synthetic sub-bars were used because lower-timeframe/aggTrade data was unavailable.
        </div>
      )}
      <div className="pattern-alert-actions">
        <button type="button" onClick={() => onAcknowledge(alert)}>Acknowledge</button>
        <button type="button" onClick={() => onMuteTimeframe(alert.timeframe)}>
          <VolumeX size={12} /> Mute TF
        </button>
      </div>
    </aside>
  );
}
