import { useCallback, useEffect, useRef, useState } from 'react';
import { HindiSpeechQueue, LimitBoxAlertEngine } from '@/lib/limitBoxAlertEngine';
import type {
  LimitBoxAlertConfig,
  LimitBoxAlertSnapshot,
  LimitBoxValues,
} from '@/types/limitBoxAlerts';

const DEFAULT_CONFIG: LimitBoxAlertConfig = {
  buyEnabled: true,
  sellEnabled: true,
  voiceEnabled: true,
  mode: 'adaptive',
  sensitivity: 'normal',
  manualThresholdUsd: 100_000,
};

function emptySnapshot(symbol: string): LimitBoxAlertSnapshot {
  const baseline = (side: 'buy' | 'sell') => ({
    symbol,
    side,
    currentValueUsd: null,
    medianUsd: null,
    meanUsd: null,
    standardDeviationUsd: null,
    sampleCount: 0,
    warm: false,
    nextTriggerUsd: null,
  });
  return {
    buy: baseline('buy'),
    sell: baseline('sell'),
    events: [],
    warmupSamplesRequired: 24,
  };
}

export function useLimitBoxAlerts(
  symbol: string,
  getBoxValues: () => LimitBoxValues,
  readoutEnabled: boolean,
) {
  const [config, setConfigState] = useState<LimitBoxAlertConfig>(DEFAULT_CONFIG);
  const [snapshot, setSnapshot] = useState(() => emptySnapshot(symbol));
  const [speechMessage, setSpeechMessage] = useState<string | null>(null);
  const engineRef = useRef<LimitBoxAlertEngine | null>(null);
  if (!engineRef.current) engineRef.current = new LimitBoxAlertEngine();
  const queueRef = useRef<HindiSpeechQueue | null>(null);
  if (!queueRef.current) queueRef.current = new HindiSpeechQueue(setSpeechMessage);
  const latestRef = useRef({ symbol, getBoxValues, config, readoutEnabled });
  latestRef.current = { symbol, getBoxValues, config, readoutEnabled };

  const setConfig = useCallback((updates: Partial<LimitBoxAlertConfig>) => {
    setConfigState((current) => ({ ...current, ...updates }));
  }, []);

  useEffect(() => {
    engineRef.current?.reset(symbol);
    queueRef.current?.clear();
    setSnapshot(emptySnapshot(symbol));
  }, [symbol]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const current = latestRef.current;
      const values = current.getBoxValues();
      const next = engineRef.current!.update(
        current.symbol,
        {
          buy: values.symbol === current.symbol ? values.buy : null,
          sell: values.symbol === current.symbol ? values.sell : null,
        },
        current.config,
      );
      if (current.readoutEnabled) setSnapshot(next);
      if (current.config.voiceEnabled) {
        next.events.forEach((event) => queueRef.current?.enqueue(event));
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => () => queueRef.current?.dispose(), []);

  return { config, setConfig, snapshot, speechMessage };
}
