import type {
  BalanceCandle,
  DivergenceAlert,
  PatternId,
  PivotPoint,
  PressureCandle,
  PriceCandle,
  TimeframeId,
} from '@/types/divergence';
import { timeframeProfiles } from './timeframeProfiles';
import { detectPivots, rollingAtr } from './pivots';

export interface DivergenceEngineInput {
  symbol: string;
  timeframe: TimeframeId;
  priceCandles: PriceCandle[];
  cppCandles: PressureCandle[];
  csbdbCandles: BalanceCandle[];
  preview?: boolean;
}

type PivotSeries = PivotPoint[];

const patternNames: Record<PatternId, string> = {
  REG_BULL: 'Regular Bullish Divergence',
  REG_BEAR: 'Regular Bearish Divergence',
  HID_BULL: 'Hidden Bullish Divergence',
  HID_BEAR: 'Hidden Bearish Divergence',
  EXHAUSTION_BULL: 'Exhaustion Bullish Divergence',
  TRIPLE_BULL: 'Triple Bullish Divergence',
  TRIPLE_BEAR: 'Triple Bearish Divergence',
  TRAP_BEAR: 'Range Expansion Failure / Trap',
  CPP_STRONGER: 'CPP Strength / CSBDB Weakness',
  CSBDB_STRONGER: 'CSBDB Strength / CPP Weakness',
};

const patternNarratives: Record<PatternId, { bullish: string; bearish: string; neutral?: string }> = {
  REG_BULL: {
    bullish: 'Potential reversal higher: price is making lower lows while CPP and CSBDB make higher lows.',
    bearish: '',
  },
  REG_BEAR: {
    bullish: '',
    bearish: 'Potential reversal lower: price is making higher highs while CPP and CSBDB make lower highs.',
  },
  HID_BULL: {
    bullish: 'Potential bullish continuation: a higher price low is supported by CPP and CSBDB lower lows.',
    bearish: '',
  },
  HID_BEAR: {
    bullish: '',
    bearish: 'Potential bearish continuation: a lower price high is aligned with CPP and CSBDB higher highs.',
  },
  EXHAUSTION_BULL: {
    bullish: 'Potential climatic reversal: a deep lower wick and extreme low coincide with higher CPP/CSBDB lows.',
    bearish: '',
  },
  TRIPLE_BULL: {
    bullish: 'High-conviction bullish reversal setup: three descending price lows meet rising CPP/CSBDB accumulation.',
    bearish: '',
  },
  TRIPLE_BEAR: {
    bullish: '',
    bearish: 'High-conviction bearish reversal setup: three rising price highs meet declining CPP/CSBDB strength.',
  },
  TRAP_BEAR: {
    bullish: '',
    bearish: 'Bull-trap risk: price breaks above range but closes back inside while CPP/CSBDB show lower highs.',
  },
  CPP_STRONGER: {
    bullish: '',
    bearish: '',
    neutral: 'CPP is strengthening while CSBDB is weakening on synchronized swing pivots.',
  },
  CSBDB_STRONGER: {
    bullish: '',
    bearish: '',
    neutral: 'CSBDB is strengthening while CPP is weakening on synchronized swing pivots.',
  },
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

const EPS = 1e-12;

function withinSync(
  a: PivotPoint,
  b: PivotPoint,
  tolerance: number,
  maxTimeDeltaMs?: number,
) {
  const indexDelta = Math.abs(a.index - b.index);
  if (indexDelta > tolerance) return false;
  if (maxTimeDeltaMs != null && Math.abs(a.time - b.time) > maxTimeDeltaMs) return false;
  return true;
}

function findPair(
  series: PivotSeries,
  kind: PivotPoint['kind'],
  recentIndex: number,
): [PivotPoint, PivotPoint] | null {
  const candidates = series.filter((pivot) => pivot.kind === kind && pivot.index <= recentIndex);
  if (candidates.length < 2) return null;
  return [candidates[candidates.length - 2], candidates[candidates.length - 1]];
}

function findThree(
  series: PivotSeries,
  kind: PivotPoint['kind'],
  recentIndex: number,
): [PivotPoint, PivotPoint, PivotPoint] | null {
  const candidates = series.filter((pivot) => pivot.kind === kind && pivot.index <= recentIndex);
  if (candidates.length < 3) return null;
  return [candidates[candidates.length - 3], candidates[candidates.length - 2], candidates[candidates.length - 1]];
}

function findSynchronizedPivots(
  firstSeries: PivotSeries,
  secondSeries: PivotSeries,
  kind: PivotPoint['kind'],
  tolerance: number,
  maxTimeDeltaMs?: number,
) {
  const firstPivots = firstSeries.filter((pivot) => pivot.kind === kind);
  const secondPivots = secondSeries.filter((pivot) => pivot.kind === kind);
  const matches: Array<{ first: PivotPoint; second: PivotPoint }> = [];
  let firstIndex = 0;
  let secondIndex = 0;

  while (firstIndex < firstPivots.length && secondIndex < secondPivots.length) {
    const first = firstPivots[firstIndex];
    const second = secondPivots[secondIndex];
    if (withinSync(first, second, tolerance, maxTimeDeltaMs)) {
      matches.push({ first, second });
      firstIndex += 1;
      secondIndex += 1;
    } else if (first.index < second.index) {
      firstIndex += 1;
    } else {
      secondIndex += 1;
    }
  }

  return matches;
}

function nearestPivot(series: PivotSeries, kind: PivotPoint['kind'], index: number) {
  const candidates = series.filter((pivot) => pivot.kind === kind);
  if (!candidates.length) return null;
  return candidates.reduce((best, pivot) =>
    Math.abs(pivot.index - index) < Math.abs(best.index - index) ? pivot : best,
  );
}

function invalidation(
  timeframe: TimeframeId,
  level: number,
  atr: number,
  side: 'BULLISH' | 'BEARISH',
) {
  const relativeBuffer = timeframe === '1m' ? 0.001 : timeframe === '1M' || timeframe === '1w' ? 0.015 : timeframe.startsWith('1') ? 0.005 : 0.0075;
  const buffer = Math.max(level * relativeBuffer, atr * 0.25);
  return side === 'BULLISH' ? level - buffer : level + buffer;
}

export function detectDivergences(
  inputOrSymbol: DivergenceEngineInput | string,
  timeframeArg?: TimeframeId,
  priceCandlesArg?: PriceCandle[],
  cppCandlesArg?: PressureCandle[],
  csbdbCandlesArg?: BalanceCandle[],
  preview = false,
): DivergenceAlert[] {
  const input: DivergenceEngineInput =
    typeof inputOrSymbol === 'string'
      ? {
          symbol: inputOrSymbol,
          timeframe: timeframeArg!,
          priceCandles: priceCandlesArg ?? [],
          cppCandles: cppCandlesArg ?? [],
          csbdbCandles: csbdbCandlesArg ?? [],
          preview,
        }
      : inputOrSymbol;

  const { symbol, timeframe, priceCandles, cppCandles, csbdbCandles } = input;
  if (!priceCandles.length) return [];
  const profile = timeframeProfiles[timeframe];
  const pricePivots = detectPivots(priceCandles, timeframe, input.preview);
  const cppPivots = detectPivots(cppCandles, timeframe, input.preview);
  const csbPivots = detectPivots(csbdbCandles, timeframe, input.preview);
  const priceAtr = rollingAtr(priceCandles, 14);
  const alerts: DivergenceAlert[] = [];

  const makeAlert = (
    patternId: PatternId,
    bias: DivergenceAlert['bias'],
    category: DivergenceAlert['category'],
    matchedPivot: PivotPoint,
    pivots: DivergenceAlert['pivots'],
    baseLevel: number | null,
    studyStrength?: DivergenceAlert['studyStrength'],
  ) => {
    const atr = priceAtr[matchedPivot.index] || rollingAtr(priceCandles, 14).at(-1) || 0;
    const closed = priceCandles[matchedPivot.index]?.isClosed !== false;
    const latestCppIndex = pivots.cpp.at(-1)?.index ?? matchedPivot.index;
    const latestCsbIndex = pivots.csbdb.at(-1)?.index ?? matchedPivot.index;
    const cppSync = 1 - clamp(Math.abs(matchedPivot.index - latestCppIndex) / Math.max(1, profile.syncToleranceBars), 0, 1);
    const csbSync = 1 - clamp(Math.abs(matchedPivot.index - latestCsbIndex) / Math.max(1, profile.syncToleranceBars), 0, 1);
    const confirmation = closed ? 20 : 12;
    const coordinationScore = clamp(Math.round(55 + confirmation + 12.5 * cppSync + 12.5 * csbSync), 0, 100);
    const narrative = bias === 'BULLISH'
      ? patternNarratives[patternId].bullish
      : bias === 'BEARISH'
        ? patternNarratives[patternId].bearish
        : patternNarratives[patternId].neutral ?? '';
    alerts.push({
      id: `${symbol}:${timeframe}:${patternId}:${matchedPivot.time}:${closed}`,
      symbol,
      timeframe,
      patternId,
      patternName: patternNames[patternId],
      bias,
      category,
      coordinationScore,
      matchedBarTime: matchedPivot.time,
      isClosedConfirmation: closed,
      invalidationLevel: baseLevel === null || bias === 'NEUTRAL'
        ? null
        : invalidation(timeframe, baseLevel, atr, bias),
      summary: studyStrength
        ? `${narrative} This is a study-strength disagreement, not a directional signal.`
        : `${narrative} Coordinated across Price, CPP, and CSBDB.`,
      studyStrength,
      pivots,
    });
  };

  const addPairPattern = (
    patternId: PatternId,
    bias: Exclude<DivergenceAlert['bias'], 'NEUTRAL'>,
    category: DivergenceAlert['category'],
    kind: PivotPoint['kind'],
    cppKind: PivotPoint['kind'],
    csbKind: PivotPoint['kind'],
  ) => {
    const pricePair = findPair(pricePivots, kind, pricePivots.filter((p) => p.kind === kind).at(-1)?.index ?? -1);
    if (!pricePair) return;
    const [priceA, priceB] = pricePair;
    const cppPair = findPair(cppPivots, cppKind, priceB.index);
    const csbPair = findPair(csbPivots, csbKind, priceB.index);
    if (!cppPair || !csbPair) return;
    if (!withinSync(priceB, cppPair[1], profile.syncToleranceBars, profile.maxTimeDeltaMs)) return;
    if (!withinSync(priceB, csbPair[1], profile.syncToleranceBars, profile.maxTimeDeltaMs)) return;
    if (!withinSync(cppPair[1], csbPair[1], profile.syncToleranceBars, profile.maxTimeDeltaMs)) return;

    if (kind === 'LOW') {
      const priceDescending = bias === 'BULLISH'
        ? patternId === 'REG_BULL'
          ? priceB.price < priceA.price
          : priceB.price > priceA.price
        : false;
      if (!priceDescending) return;
      if (patternId === 'REG_BULL' && !(cppPair[1].price > cppPair[0].price && csbPair[1].price > csbPair[0].price)) return;
      if (patternId === 'HID_BULL' && !(cppPair[1].price < cppPair[0].price && csbPair[1].price < csbPair[0].price)) return;
    } else {
      const priceAscending = bias === 'BEARISH'
        ? patternId === 'REG_BEAR'
          ? priceB.price > priceA.price
          : priceB.price < priceA.price
        : false;
      if (!priceAscending) return;
      if (patternId === 'REG_BEAR' && !(cppPair[1].price < cppPair[0].price && csbPair[1].price < csbPair[0].price)) return;
      if (patternId === 'HID_BEAR' && !(cppPair[1].price > cppPair[0].price && csbPair[1].price > csbPair[0].price)) return;
    }

    makeAlert(patternId, bias, category, priceB, {
      price: [priceA, priceB],
      cpp: cppPair,
      csbdb: csbPair,
    }, kind === 'LOW' ? priceB.price : priceB.price);
  };

  addPairPattern('REG_BULL', 'BULLISH', 'REVERSAL', 'LOW', 'LOW', 'LOW');
  addPairPattern('REG_BEAR', 'BEARISH', 'REVERSAL', 'HIGH', 'HIGH', 'HIGH');
  addPairPattern('HID_BULL', 'BULLISH', 'CONTINUATION', 'LOW', 'LOW', 'LOW');
  addPairPattern('HID_BEAR', 'BEARISH', 'CONTINUATION', 'HIGH', 'HIGH', 'HIGH');

  for (const kind of ['LOW', 'HIGH'] as const) {
    const synced = findSynchronizedPivots(
      cppPivots,
      csbPivots,
      kind,
      profile.syncToleranceBars,
      profile.maxTimeDeltaMs,
    );
    if (synced.length < 2) continue;

    const previous = synced[synced.length - 2];
    const current = synced[synced.length - 1];
    const cppChange = current.first.price - previous.first.price;
    const csbdbChange = current.second.price - previous.second.price;
    if (Math.abs(cppChange) <= EPS || Math.abs(csbdbChange) <= EPS || cppChange * csbdbChange >= 0) continue;

    const cppStronger = cppChange > 0;
    const patternId = cppStronger ? 'CPP_STRONGER' : 'CSBDB_STRONGER';
    const matchedPivot = current.first.time >= current.second.time ? current.first : current.second;
    makeAlert(patternId, 'NEUTRAL', 'STUDY_DIVERGENCE', matchedPivot, {
      price: [],
      cpp: [previous.first, current.first],
      csbdb: [previous.second, current.second],
    }, null, {
      strong: cppStronger ? 'CPP' : 'CSBDB',
      weak: cppStronger ? 'CSBDB' : 'CPP',
    });
  }

  // Exhaustion reversal: deep wick and CPP/CSBDB higher lows.
  for (let index = 1; index < priceCandles.length; index += 1) {
    const first = priceCandles[index - 1];
    const second = priceCandles[index];
    if (!second || second.low >= first.low) continue;
    const atr = priceAtr[index] || 1e-12;
    const lowerWick = Math.max(0, Math.min(second.open, second.close) - second.low);
    const body = Math.max(Math.abs(second.close - second.open), EPS);
    const extreme = (first.low - second.low) / atr >= profile.exhaustionAtrMult;
    const wickHeavy = lowerWick >= 2 * body;
    if (!extreme || !wickHeavy) continue;
    const cppLow = nearestPivot(cppPivots, 'LOW', index);
    const csbLow = nearestPivot(csbPivots, 'LOW', index);
    const priorCpp = findPair(cppPivots, 'LOW', index);
    const priorCsb = findPair(csbPivots, 'LOW', index);
    if (!cppLow || !csbLow || !priorCpp || !priorCsb) continue;
    if (!withinSync({ index, time: second.time, price: second.low, kind: 'LOW' }, cppLow, profile.syncToleranceBars, profile.maxTimeDeltaMs)) continue;
    if (!withinSync({ index, time: second.time, price: second.low, kind: 'LOW' }, csbLow, profile.syncToleranceBars, profile.maxTimeDeltaMs)) continue;
    if (!(priorCpp[1].price > priorCpp[0].price && priorCsb[1].price > priorCsb[0].price)) continue;
    const pivot = { index, time: second.time, price: second.low, kind: 'LOW' as const };
    makeAlert('EXHAUSTION_BULL', 'BULLISH', 'EXHAUSTION', pivot, {
      price: [pivot],
      cpp: priorCpp,
      csbdb: priorCsb,
    }, second.low);
  }

  // Triple pivots, ordered and progressively diverging.
  const triplePriceLows = findThree(pricePivots, 'LOW', pricePivots.at(-1)?.index ?? -1);
  if (triplePriceLows) {
    const [p1, p2, p3] = triplePriceLows;
    if (p3.price < p2.price && p2.price < p1.price) {
      const cpp = findThree(cppPivots, 'LOW', p3.index);
      const csb = findThree(csbPivots, 'LOW', p3.index);
      if (cpp && csb &&
          cpp[2].price > cpp[1].price && cpp[1].price > cpp[0].price &&
          csb[2].price > csb[1].price && csb[1].price > csb[0].price &&
          withinSync(p3, cpp[2], profile.syncToleranceBars, profile.maxTimeDeltaMs) &&
          withinSync(p3, csb[2], profile.syncToleranceBars, profile.maxTimeDeltaMs)) {
        makeAlert('TRIPLE_BULL', 'BULLISH', 'REVERSAL', p3, { price: [p1, p2, p3], cpp, csbdb: csb }, p3.price);
      }
    }
  }

  const triplePriceHighs = findThree(pricePivots, 'HIGH', pricePivots.at(-1)?.index ?? -1);
  if (triplePriceHighs) {
    const [p1, p2, p3] = triplePriceHighs;
    if (p3.price > p2.price && p2.price > p1.price) {
      const cpp = findThree(cppPivots, 'HIGH', p3.index);
      const csb = findThree(csbPivots, 'HIGH', p3.index);
      if (cpp && csb &&
          cpp[2].price < cpp[1].price && cpp[1].price < cpp[0].price &&
          csb[2].price < csb[1].price && csb[1].price < csb[0].price &&
          withinSync(p3, cpp[2], profile.syncToleranceBars, profile.maxTimeDeltaMs) &&
          withinSync(p3, csb[2], profile.syncToleranceBars, profile.maxTimeDeltaMs)) {
        makeAlert('TRIPLE_BEAR', 'BEARISH', 'REVERSAL', p3, { price: [p1, p2, p3], cpp, csbdb: csb }, p3.price);
      }
    }
  }

  // Failed range breakout: close back inside/below prior range with CPP/CSBDB lower highs.
  if (priceCandles.length >= 3) {
    const current = priceCandles.at(-1)!;
    const prior = priceCandles.slice(0, -1);
    const rangeHigh = Math.max(...prior.map((candle) => candle.high));
    const atr = priceAtr.at(-1) || 1;
    if (current.high - rangeHigh >= profile.trapBreakoutAtrMult * atr && current.close <= rangeHigh) {
      const cppHigh = findPair(cppPivots, 'HIGH', cppPivots.at(-1)?.index ?? -1);
      const csbHigh = findPair(csbPivots, 'HIGH', csbPivots.at(-1)?.index ?? -1);
      if (cppHigh && csbHigh &&
          cppHigh[1].price < cppHigh[0].price &&
          csbHigh[1].price < csbHigh[0].price &&
          withinSync(cppHigh[1], csbHigh[1], profile.syncToleranceBars, profile.maxTimeDeltaMs)) {
        const pivot = {
          index: priceCandles.length - 1,
          time: current.time,
          price: current.high,
          kind: 'HIGH' as const,
        };
        makeAlert('TRAP_BEAR', 'BEARISH', 'TRAP', pivot, {
          price: [pivot],
          cpp: cppHigh,
          csbdb: csbHigh,
        }, rangeHigh);
      }
    }
  }

  return alerts;
}

export const detectDivergencePatterns = detectDivergences;
