import { useEffect, useMemo, useRef, useState } from 'react';
import type { Candle } from '@/hooks/use-binance-market';
import {
  buildMarketProfile,
  type MarketProfileBin,
  type MarketProfileMode,
} from '@/utils/market-profile';
import MarketProfile3D from '@/components/market-profile-3d';

type MarketProfilePanelProps = {
  candles: Candle[];
  symbol: string;
};

const EMPTY_BINS: MarketProfileBin[] = [];
const PROFILE_MODES: Array<{ key: MarketProfileMode; label: string; detail: string }> = [
  { key: 'tpo', label: 'TPO / MARKET PROFILE', detail: 'Time at price' },
  { key: 'composite', label: 'COMPOSITE', detail: 'Multiple sessions' },
  { key: 'dynamic', label: 'DYNAMIC', detail: 'Rolling live range' },
];

function formatPrice(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', { maximumFractionDigits: value >= 1000 ? 2 : 5 });
}

function formatVolume(value: number) {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(2)}K`;
  return value.toFixed(2);
}

function bracketLetter(index: number) {
  if (index < 26) return String.fromCharCode(65 + index);
  if (index < 52) return String.fromCharCode(97 + index - 26);
  return String(index + 1);
}

function formatUtcTime(time: number) {
  return new Date(time).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  });
}

export default function MarketProfilePanel({ candles, symbol }: MarketProfilePanelProps) {
  const latestCandlesRef = useRef(candles);
  const [profileCandles, setProfileCandles] = useState(candles);
  const [mode, setMode] = useState<MarketProfileMode>('tpo');
  const [sessionStartHour, setSessionStartHour] = useState(0);
  const [bracketMinutes, setBracketMinutes] = useState(30);
  const [compositeSessions, setCompositeSessions] = useState(3);
  const [lookbackHours, setLookbackHours] = useState(24);
  const [rowCount, setRowCount] = useState(36);
  const [valueAreaPercent, setValueAreaPercent] = useState(70);
  latestCandlesRef.current = candles;

  useEffect(() => {
    const timer = window.setInterval(() => {
      const latest = latestCandlesRef.current;
      setProfileCandles((current) => current === latest ? current : latest);
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  const profile = useMemo(
    () => buildMarketProfile(profileCandles, {
      mode,
      sessionStartHour,
      bracketMinutes,
      compositeSessions,
      lookbackHours,
      rowCount,
      valueAreaPercent,
    }),
    [profileCandles, mode, sessionStartHour, bracketMinutes, compositeSessions, lookbackHours, rowCount, valueAreaPercent],
  );
  const bins = profile?.bins ?? EMPTY_BINS;
  const descendingBins = useMemo(() => [...bins].reverse(), [bins]);
  const poc = bins.find((bin) => bin.isPoc);
  const valueAreaBins = bins.filter((bin) => bin.inValueArea);
  const valueAreaLow = valueAreaBins[0]?.low ?? null;
  const valueAreaHigh = valueAreaBins[valueAreaBins.length - 1]?.high ?? null;
  const maxVolume = Math.max(1, ...bins.map((bin) => bin.volume));
  const sessionLabel = mode === 'tpo'
    ? `SESSION ${String(sessionStartHour).padStart(2, '0')}:00 UTC`
    : mode === 'composite'
      ? `${compositeSessions} UTC SESSIONS`
      : `ROLLING ${lookbackHours}H`;
  const slotCount = profile?.periodCount ?? 0;
  const bracketMs = bracketMinutes * 60 * 1000;
  const limitedHistory = Boolean(profile && profile.coverageStartTime > profile.startTime);
  const availableHours = profile
    ? Math.max(0, Math.round((profile.endTime - profile.coverageStartTime) / (60 * 60 * 1000)))
    : 0;
  const coverageNotice = !profile
    ? 'WAITING FOR MARKET DATA'
    : mode === 'composite'
      ? limitedHistory
        ? `LIMITED HISTORY · ${profile.availableSessions}/${compositeSessions} SESSIONS`
        : `${profile.availableSessions} UTC SESSIONS LOADED`
      : mode === 'dynamic'
        ? limitedHistory
          ? `LIMITED HISTORY · ${availableHours < 1 ? '<1' : availableHours}H OF ${lookbackHours}H`
          : `ROLLING ${lookbackHours}H WINDOW`
        : limitedHistory
          ? 'PARTIAL SESSION HISTORY'
          : 'SESSION HISTORY LOADED';

  return (
    <div className="market-profile-panel">
      <div className="market-profile-intro">
        <div>
          <strong>{symbol} <span>·</span> {sessionLabel}</strong>
          <small>LIVE MARKET STRUCTURE · AUTO-UPDATES WITH EACH CANDLE</small>
        </div>
        <span className="market-profile-live"><i /> LIVE PROFILE</span>
      </div>

      <div className="market-profile-mode-tabs" role="tablist" aria-label="Market profile type">
        {PROFILE_MODES.map((item) => (
          <button
            key={item.key}
            className={mode === item.key ? 'active' : ''}
            onClick={() => setMode(item.key)}
            role="tab"
            aria-selected={mode === item.key}
            data-testid={`market-profile-mode-${item.key}`}
          >
            <strong>{item.label}</strong>
            <small>{item.detail}</small>
          </button>
        ))}
      </div>

      <div className="market-profile-controls" aria-label="Market profile settings">
        {(mode === 'tpo' || mode === 'composite') && (
          <label>
            <span>SESSION OPEN · UTC</span>
            <select value={sessionStartHour} onChange={(event) => setSessionStartHour(Number(event.currentTarget.value))} aria-label="Session open in UTC">
              <option value={0}>00:00</option>
              <option value={8}>08:00</option>
              <option value={16}>16:00</option>
            </select>
          </label>
        )}
        {mode === 'tpo' && (
          <label>
            <span>TPO BRACKET</span>
            <select value={bracketMinutes} onChange={(event) => setBracketMinutes(Number(event.currentTarget.value))} aria-label="TPO time bracket">
              <option value={15}>15 MIN</option>
              <option value={30}>30 MIN</option>
              <option value={60}>1 HOUR</option>
            </select>
          </label>
        )}
        {mode === 'composite' && (
          <label>
            <span>COMBINE SESSIONS</span>
            <select value={compositeSessions} onChange={(event) => setCompositeSessions(Number(event.currentTarget.value))} aria-label="Composite session count">
              <option value={2}>2 SESSIONS</option>
              <option value={3}>3 SESSIONS</option>
              <option value={5}>5 SESSIONS</option>
              <option value={10}>10 SESSIONS</option>
            </select>
          </label>
        )}
        {mode === 'dynamic' && (
          <label>
            <span>ROLLING WINDOW</span>
            <select value={lookbackHours} onChange={(event) => setLookbackHours(Number(event.currentTarget.value))} aria-label="Dynamic profile rolling window">
              <option value={6}>6 HOURS</option>
              <option value={12}>12 HOURS</option>
              <option value={24}>24 HOURS</option>
              <option value={72}>3 DAYS</option>
              <option value={168}>7 DAYS</option>
            </select>
          </label>
        )}
        <label>
          <span>PRICE ROWS</span>
          <select value={rowCount} onChange={(event) => setRowCount(Number(event.currentTarget.value))} aria-label="Profile price rows">
            <option value={24}>24 ROWS</option>
            <option value={36}>36 ROWS</option>
            <option value={48}>48 ROWS</option>
          </select>
        </label>
        <label>
          <span>VALUE AREA</span>
          <select value={valueAreaPercent} onChange={(event) => setValueAreaPercent(Number(event.currentTarget.value))} aria-label="Value area percentage">
            <option value={68}>68%</option>
            <option value={70}>70%</option>
            <option value={80}>80%</option>
          </select>
        </label>
      </div>

      <div className="market-profile-metrics">
        <div><span>POINT OF CONTROL</span><strong className="poc-value">{formatPrice(poc?.price)}</strong></div>
        <div><span>VALUE AREA · VAL / VAH</span><strong>{formatPrice(valueAreaLow)} <i>—</i> {formatPrice(valueAreaHigh)}</strong></div>
        <div><span>PROFILE RANGE</span><strong>{formatPrice(profile?.sessionLow)} <i>—</i> {formatPrice(profile?.sessionHigh)}</strong></div>
        <div><span>{mode === 'tpo' ? 'TOTAL TPO' : 'BASE VOLUME'}</span><strong>{mode === 'tpo' ? (profile?.totalTpo ?? 0).toLocaleString() : formatVolume(profile?.totalVolume ?? 0)}</strong></div>
      </div>

      {mode === 'tpo' && profile?.initialBalanceHigh != null && profile.initialBalanceLow != null && (
        <div className="market-profile-initial-balance">
          <span>INITIAL BALANCE · FIRST 60 MIN</span>
          <strong>{formatPrice(profile.initialBalanceLow)} <i>—</i> {formatPrice(profile.initialBalanceHigh)}</strong>
        </div>
      )}

      <div className={`market-profile-visuals ${mode === 'tpo' ? 'tpo-mode' : ''}`}>
        <div className="market-profile-ladder-wrap">
          <div className="market-profile-legend">
            <span><i className="mp-legend-poc" /> POC</span>
            <span><i className="mp-legend-value" /> VALUE AREA</span>
            {mode !== 'tpo' && <><span><i className="mp-legend-buy" /> BUY</span><span><i className="mp-legend-sell" /> SELL</span></>}
          </div>
          <div
            className={`market-profile-ladder ${mode === 'tpo' ? 'tpo-ladder' : ''}`}
            style={mode === 'tpo' ? { minWidth: `${110 + Math.max(1, slotCount) * 12}px` } : undefined}
          >
            <div className="market-profile-ladder-head">
              <span>PRICE</span>
              {mode === 'tpo' ? (
                <div className="market-profile-tpo-cells" style={{ gridTemplateColumns: `repeat(${Math.max(1, slotCount)}, 12px)` }}>
                  {Array.from({ length: slotCount }, (_, index) => (
                    <span key={index} title={`${formatUtcTime((profile?.startTime ?? 0) + index * bracketMs)} UTC`}>
                      {bracketLetter(index)}
                    </span>
                  ))}
                </div>
              ) : <span className="market-profile-activity-title">BUY / SELL ACTIVITY</span>}
              <span>LEVEL</span>
            </div>
            {descendingBins.length ? descendingBins.map((bin) => (
              <div
                key={bin.price}
                className={`market-profile-row${bin.isPoc ? ' is-poc' : ''}${bin.inValueArea ? ' in-value-area' : ''}`}
                title={`${formatPrice(bin.low)} – ${formatPrice(bin.high)} · ${bin.tpoCount} TPO · ${formatVolume(bin.volume)} volume`}
              >
                <span className="market-profile-price">{formatPrice(bin.price)}</span>
                {mode === 'tpo' ? (
                  <div className="market-profile-tpo-cells" style={{ gridTemplateColumns: `repeat(${Math.max(1, slotCount)}, 12px)` }}>
                    {Array.from({ length: slotCount }, (_, index) => (
                      <span key={index} className={bin.bracketSlots.includes(index) ? 'has-tpo' : ''}>
                        {bin.bracketSlots.includes(index) ? bracketLetter(index) : ''}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="market-profile-volume-track">
                    <div className="market-profile-volume-fill" style={{ width: `${(bin.volume / maxVolume) * 100}%` }}>
                      <span className="market-profile-buy-fill" style={{ width: `${bin.volume > 0 ? (bin.buyVolume / bin.volume) * 100 : 50}%` }} />
                      <span className="market-profile-sell-fill" style={{ width: `${bin.volume > 0 ? (bin.sellVolume / bin.volume) * 100 : 50}%` }} />
                    </div>
                  </div>
                )}
                <span className={`market-profile-row-value${bin.isPoc ? ' poc-value' : ''}`}>
                  {mode === 'tpo' ? bin.tpoCount : formatVolume(bin.volume)}
                </span>
              </div>
            )) : (
              <div className="market-profile-empty">
                <strong>WAITING FOR PROFILE DATA</strong>
                <span>Connect the live market feed to build price-at-time distribution.</span>
              </div>
            )}
          </div>
          <div className="market-profile-ladder-foot">
            <span>{mode === 'tpo' ? `${slotCount} TIME BRACKETS · ${bracketMinutes}M` : `${rowCount} PRICE BINS`}</span>
            <span>VALUE AREA {valueAreaPercent}%</span>
          </div>
        </div>

        <div className="market-profile-depth-card">
          <div className="market-profile-depth-head">
            <span><i /> 3D {mode === 'tpo' ? 'TPO DISTRIBUTION' : 'VOLUME DISTRIBUTION'}</span>
            <small>WEBGL · INTERACTIVE</small>
          </div>
          <MarketProfile3D bins={bins} mode={mode} />
          <div className="market-profile-depth-legend">
            {mode === 'tpo'
              ? <span><i className="mp-legend-tpo" /> TPO FREQUENCY</span>
              : <><span><i className="mp-legend-buy" /> BUY FLOW</span><span><i className="mp-legend-sell" /> SELL FLOW</span></>}
            <span><i className="mp-legend-poc" /> POC</span>
          </div>
        </div>
      </div>

      <div className="market-profile-footnote">
        <span>{coverageNotice}</span>
        <span>TPOs and volume are distributed across each candle's high–low range; exact tick-level history is not available in this feed.</span>
      </div>
    </div>
  );
}
