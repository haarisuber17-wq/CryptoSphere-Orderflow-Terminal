export type LimitBoxSide = 'buy' | 'sell';
export type LimitAlertMode = 'adaptive' | 'manual';
export type LimitAlertSensitivity = 'normal' | 'high' | 'extreme';
export type LimitAlertTier = 'normal' | 'high' | 'extreme' | 'manual';

export type LimitBoxValues = {
  symbol: string;
  buy: number | null;
  sell: number | null;
};

export type LimitBoxAlertConfig = {
  buyEnabled: boolean;
  sellEnabled: boolean;
  voiceEnabled: boolean;
  mode: LimitAlertMode;
  sensitivity: LimitAlertSensitivity;
  manualThresholdUsd: number;
};

export type LimitBoxBaselineStats = {
  symbol: string;
  side: LimitBoxSide;
  currentValueUsd: number | null;
  medianUsd: number | null;
  meanUsd: number | null;
  standardDeviationUsd: number | null;
  sampleCount: number;
  warm: boolean;
  nextTriggerUsd: number | null;
};

export type LimitBoxAlertEvent = {
  id: string;
  symbol: string;
  side: LimitBoxSide;
  valueUsd: number;
  thresholdUsd: number;
  tier: LimitAlertTier;
  multiplier: number | null;
  timestamp: number;
};

export type LimitBoxAlertSnapshot = {
  buy: LimitBoxBaselineStats;
  sell: LimitBoxBaselineStats;
  events: LimitBoxAlertEvent[];
  warmupSamplesRequired: number;
};

export type LimitBoxAlertQueueItem = {
  id: string;
  text: string;
  event: LimitBoxAlertEvent;
};
