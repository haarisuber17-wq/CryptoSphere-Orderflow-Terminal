export type TimeframeId =
  | '1m'
  | '3m'
  | '5m'
  | '15m'
  | '30m'
  | '1h'
  | '2h'
  | '4h'
  | '6h'
  | '12h'
  | '1d'
  | '3d'
  | '1w'
  | '1M';

export interface PriceCandle {
  time: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  isClosed: boolean;
}

export interface SubBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  buyVolume: number;
  sellVolume: number;
}

export interface PressureCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  delta: number;
  cumulativePressure: number;
}

export interface BalanceCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  netBalance: number;
  cumulativeBalance: number;
}

export interface PivotPoint {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

export type PatternId =
  | 'REG_BULL'
  | 'REG_BEAR'
  | 'HID_BULL'
  | 'HID_BEAR'
  | 'EXHAUSTION_BULL'
  | 'TRIPLE_BULL'
  | 'TRIPLE_BEAR'
  | 'TRAP_BEAR'
  | 'CPP_STRONGER'
  | 'CSBDB_STRONGER';

export interface DivergenceAlert {
  id: string;
  symbol: string;
  timeframe: TimeframeId;
  patternId: PatternId;
  patternName: string;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  category: 'REVERSAL' | 'CONTINUATION' | 'EXHAUSTION' | 'TRAP' | 'STUDY_DIVERGENCE';
  studyStrength?: {
    strong: 'CPP' | 'CSBDB';
    weak: 'CPP' | 'CSBDB';
  };
  coordinationScore: number;
  matchedBarTime: number;
  isClosedConfirmation: boolean;
  invalidationLevel: number | null;
  summary: string;
  pivots: {
    price: PivotPoint[];
    cpp: PivotPoint[];
    csbdb: PivotPoint[];
  };
}
