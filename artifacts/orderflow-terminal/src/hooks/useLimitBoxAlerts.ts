import { useCallback, useEffect, useRef, useState } from 'react';
import { HindiSpeechQueue, LimitBoxAlertEngine } from '@/lib/limitBoxAlertEngine';
import type { AbsorptionState } from '@/hooks/useAbsorptionShield';
import { formatSetupPrice, type TrapToTriggerSetup } from '@/lib/trapToTrigger';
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
  absorptionStates: ReadonlyMap<string, AbsorptionState>,
  tradeSetup: TrapToTriggerSetup | null,
) {
  const [config, setConfigState] = useState<LimitBoxAlertConfig>(DEFAULT_CONFIG);
  const [snapshot, setSnapshot] = useState(() => emptySnapshot(symbol));
  const [speechMessage, setSpeechMessage] = useState<string | null>(null);
  const engineRef = useRef<LimitBoxAlertEngine | null>(null);
  if (!engineRef.current) engineRef.current = new LimitBoxAlertEngine();
  const queueRef = useRef<HindiSpeechQueue | null>(null);
  if (!queueRef.current) queueRef.current = new HindiSpeechQueue(setSpeechMessage);
  const absorptionSidesRef = useRef({
    symbol,
    sides: new Set<AbsorptionState['side']>(),
  });
  const lastSetupRef = useRef<{ symbol: string; id: string | null }>({
    symbol,
    id: null,
  });
  const latestRef = useRef({
    symbol,
    getBoxValues,
    config,
    readoutEnabled,
    absorptionStates,
    tradeSetup,
  });
  latestRef.current = {
    symbol,
    getBoxValues,
    config,
    readoutEnabled,
    absorptionStates,
    tradeSetup,
  };

  const setConfig = useCallback((updates: Partial<LimitBoxAlertConfig>) => {
    setConfigState((current) => ({ ...current, ...updates }));
  }, []);
  const testVoice = useCallback(() => {
    if (!latestRef.current.config.voiceEnabled) return;
    queueRef.current?.enqueueText(
      `voice-test:${Date.now()}`,
      'हिंदी वॉइस अलर्ट चालू हैं।',
    );
  }, []);

  useEffect(() => {
    engineRef.current?.reset(symbol);
    queueRef.current?.clear();
    absorptionSidesRef.current = { symbol, sides: new Set() };
    lastSetupRef.current = { symbol, id: null };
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

      const activeSides = new Set<AbsorptionState['side']>();
      current.absorptionStates.forEach((state) => {
        if (state.active) activeSides.add(state.side);
      });
      const previous = absorptionSidesRef.current;
      if (previous.symbol === current.symbol) {
        activeSides.forEach((side) => {
          if (previous.sides.has(side) || !current.config.voiceEnabled) return;
          const label = side === 'bid' ? 'बाय एब्ज़ॉर्प्शन' : 'सेल एब्ज़ॉर्प्शन';
          queueRef.current?.enqueueText(
            `absorption:${current.symbol}:${side}:${Date.now()}`,
            `अभी ${current.symbol} में ${label} हो रहा है।`,
          );
        });
      }
      absorptionSidesRef.current = { symbol: current.symbol, sides: activeSides };

      const setup = current.tradeSetup;
      const lastSetup = lastSetupRef.current;
      if (lastSetup.symbol !== current.symbol) {
        lastSetupRef.current = { symbol: current.symbol, id: null };
      } else if (setup?.symbol === current.symbol && setup.status === 'ready') {
        if (lastSetup.id !== setup.id && current.config.voiceEnabled) {
          const direction = setup.side === 'buy' ? 'बाय' : 'सेल';
          queueRef.current?.enqueueText(
            `trade-setup:${setup.id}`,
            `अभी ${current.symbol} में संभावित ${direction} सेटअप बना है। एंट्री ${formatSetupPrice(setup.entryPrice)}। स्टॉप लॉस ${formatSetupPrice(setup.stopPrice)}। लक्ष्य ${formatSetupPrice(setup.targetPrice)}।`,
          );
        }
        lastSetupRef.current = { symbol: current.symbol, id: setup.id };
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => () => queueRef.current?.dispose(), []);

  return { config, setConfig, snapshot, speechMessage, testVoice };
}
