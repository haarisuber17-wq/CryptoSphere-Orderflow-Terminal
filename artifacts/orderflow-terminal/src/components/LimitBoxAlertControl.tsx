import { useState } from 'react';
import { BellRing, ChevronDown } from 'lucide-react';
import { useLimitBoxAlerts } from '@/hooks/useLimitBoxAlerts';
import type { AbsorptionState } from '@/hooks/useAbsorptionShield';
import type { TrapToTriggerSetup } from '@/lib/trapToTrigger';
import { formatLimitUsd } from '@/lib/limitBoxAlertEngine';
import type { LimitAlertSensitivity, LimitBoxAlertConfig, LimitBoxValues } from '@/types/limitBoxAlerts';

const sensitivityOptions: Array<{ value: LimitAlertSensitivity; label: string }> = [
  { value: 'normal', label: 'Normal · 2.5×' },
  { value: 'high', label: 'High spike · 3.5×' },
  { value: 'extreme', label: 'Extreme · 5×' },
];

const manualOptions = [
  { value: 100_000, label: '$100k' },
  { value: 150_000, label: '$150k' },
  { value: 200_000, label: '$200k' },
  { value: 300_000, label: '$300k' },
  { value: 400_000, label: '$400k' },
  { value: 500_000, label: '$500k' },
  { value: 1_000_000, label: '$1M+' },
];

function BaselineReadout({ label, current, baseline, next, warm }: {
  label: string;
  current: number | null;
  baseline: number | null;
  next: number | null;
  warm: boolean;
}) {
  return <div className="limit-alert-readout-row">
    <span>{label}</span>
    <span>NOW {formatLimitUsd(current)}</span>
    <span>BASE {formatLimitUsd(baseline)}</span>
    <span>NEXT {formatLimitUsd(next)}</span>
    {!warm && <small>WARMING UP</small>}
  </div>;
}

export default function LimitBoxAlertControl({ symbol, getBoxValues, absorptionStates, tradeSetup }: {
  symbol: string;
  getBoxValues: () => LimitBoxValues;
  absorptionStates: ReadonlyMap<string, AbsorptionState>;
  tradeSetup: TrapToTriggerSetup | null;
}) {
  const [open, setOpen] = useState(false);
  const [customUsd, setCustomUsd] = useState('');
  const { config, setConfig, snapshot, speechMessage, testVoice } = useLimitBoxAlerts(symbol, getBoxValues, open, absorptionStates, tradeSetup);
  const updateManualCustom = () => {
    const value = Number(customUsd);
    if (Number.isFinite(value) && value > 0) setConfig({ manualThresholdUsd: value });
  };
  const active = config.buyEnabled || config.sellEnabled;
  const manualSelected = !manualOptions.some((option) => option.value === config.manualThresholdUsd);

  return <div className="limit-alert-control">
    <button
      className={`poi-limit-toggle limit-alert-trigger${active ? ' active' : ''}`}
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((value) => !value)}
      title="Configure adaptive alerts for the chart's Buy Limit and Sell Limit boxes"
      data-testid="button-limit-alert-settings"
    >
      <BellRing size={12} /> ALERTS <span>{active ? 'ON' : 'OFF'}</span><ChevronDown size={11} />
    </button>
    {open && <div className="limit-alert-popover" role="dialog" aria-label="Limit box alert settings">
      <div className="limit-alert-popover-title">
        <strong>LIMIT BOX SPIKE ALERTS</strong>
        <small>Resting chart-box liquidity only</small>
      </div>
      <label className="limit-alert-check">
        <input type="checkbox" checked={config.buyEnabled} onChange={(event) => setConfig({ buyEnabled: event.target.checked })} />
        <span>Buy Limit alerts</span>
      </label>
      <label className="limit-alert-check">
        <input type="checkbox" checked={config.sellEnabled} onChange={(event) => setConfig({ sellEnabled: event.target.checked })} />
        <span>Sell Limit alerts</span>
      </label>
      <label className="limit-alert-check">
        <input type="checkbox" checked={config.voiceEnabled} onChange={(event) => setConfig({ voiceEnabled: event.target.checked })} />
        <span>Female Hindi voice when available (includes absorption)</span>
      </label>
      <button className="limit-alert-test-voice" type="button" onClick={testVoice} disabled={!config.voiceEnabled}>TEST VOICE</button>
      <label className="limit-alert-field">
        <span>Mode</span>
        <select value={config.mode} onChange={(event) => setConfig({ mode: event.target.value as LimitBoxAlertConfig['mode'] })}>
          <option value="adaptive">Auto (Adaptive)</option>
          <option value="manual">Manual Fixed USD</option>
        </select>
      </label>
      {config.mode === 'adaptive'
        ? <label className="limit-alert-field">
            <span>Sensitivity</span>
            <select value={config.sensitivity} onChange={(event) => setConfig({ sensitivity: event.target.value as LimitAlertSensitivity })}>
              {sensitivityOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        : <div className="limit-alert-field">
            <label htmlFor="limit-alert-manual-threshold">Fixed USD trigger</label>
            <select id="limit-alert-manual-threshold" value={manualSelected ? 'custom' : String(config.manualThresholdUsd)} onChange={(event) => {
              if (event.target.value !== 'custom') setConfig({ manualThresholdUsd: Number(event.target.value) });
            }}>
              {manualOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              {manualSelected && <option value="custom">Custom · {formatLimitUsd(config.manualThresholdUsd)}</option>}
              {!manualSelected && <option value="custom">Custom USD…</option>}
            </select>
            <div className="limit-alert-custom-input">
              <input
                type="number"
                min="1"
                step="1000"
                value={customUsd}
                onChange={(event) => setCustomUsd(event.target.value)}
                onBlur={updateManualCustom}
                onKeyDown={(event) => { if (event.key === 'Enter') updateManualCustom(); }}
                placeholder="Custom USD"
                aria-label="Custom alert threshold in USD"
              />
              <button type="button" onClick={updateManualCustom}>SET</button>
            </div>
          </div>}
      <div className="limit-alert-baselines">
        <BaselineReadout label="BUY" current={snapshot.buy.currentValueUsd} baseline={snapshot.buy.medianUsd} next={snapshot.buy.nextTriggerUsd} warm={snapshot.buy.warm} />
        <BaselineReadout label="SELL" current={snapshot.sell.currentValueUsd} baseline={snapshot.sell.medianUsd} next={snapshot.sell.nextTriggerUsd} warm={snapshot.sell.warm} />
      </div>
      <div className="limit-alert-footnote">
        {snapshot.buy.warm && snapshot.sell.warm
          ? `Adaptive baseline · ${snapshot.buy.sampleCount} / ${snapshot.warmupSamplesRequired} samples`
          : `Baseline warm-up · ${Math.min(snapshot.buy.sampleCount, snapshot.sell.sampleCount)} / ${snapshot.warmupSamplesRequired} samples`}
      </div>
      {speechMessage && <div className="limit-alert-speech-status" role="status">{speechMessage}</div>}
      <div className="limit-alert-scope">Limit alerts monitor chart boxes; voice also announces new confirmed absorption signals.</div>
    </div>}
  </div>;
}
