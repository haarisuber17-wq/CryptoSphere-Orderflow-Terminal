import type { Candle } from '@/hooks/use-binance-market';

type SwingPoi = {
  side: 'bid' | 'ask';
  price: number;
  zoneLow: number;
  zoneHigh: number;
  createdAt: number;
};

export type SwingFlowTemplate = {
  time: number;
  side: 'bid' | 'ask';
  price: number;
  volumeRatio: number;
  delta: number;
  deltaShare: number;
  rejectionWickShare: number;
};

export type SwingFlowSignal = {
  time: number;
  side: 'bid' | 'ask';
  price: number;
  volumeRatio: number;
  delta: number;
  deltaShare: number;
  rejectionWickShare: number;
  elapsedFraction: number;
  referenceTime: number;
  phase: 'forming' | 'closed';
  matchedBy: 'both';
};

export type SwingFlowAnalysis = {
  templates: SwingFlowTemplate[];
  signal: SwingFlowSignal | null;
};

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle] ?? 0
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function isValidCandle(candle: Candle): boolean {
  return [
    candle.time,
    candle.open,
    candle.high,
    candle.low,
    candle.close,
    candle.volume,
    candle.delta,
    candle.buyVolume,
    candle.sellVolume,
  ].every(Number.isFinite) && candle.high >= candle.low && candle.volume >= 0;
}

function rejectionWickShare(candle: Candle, side: 'bid' | 'ask'): number {
  const range = candle.high - candle.low;
  if (range <= 0) return 0;
  const wick = side === 'ask'
    ? candle.high - Math.max(candle.open, candle.close)
    : Math.min(candle.open, candle.close) - candle.low;
  return Math.max(0, wick) / range;
}

export function analyzeSwingOrderFlow(
  candles: readonly Candle[],
  pois: readonly SwingPoi[],
  currentPrice: number | null,
): SwingFlowAnalysis {
  const validCandles = candles.filter(isValidCandle).slice(-241);
  const completed = validCandles.slice(0, -1).slice(-240);
  const templates: SwingFlowTemplate[] = [];

  for (let index = 20; index < completed.length - 1; index += 1) {
    const candle = completed[index];
    const previous = completed[index - 1];
    const next = completed[index + 1];
    if (!candle || !previous || !next || candle.volume <= 0) continue;

    const isHigh = candle.high >= previous.high && candle.high > next.high;
    const isLow = candle.low <= previous.low && candle.low < next.low;
    if (isHigh === isLow) continue;

    const side = isHigh ? 'ask' : 'bid';
    const priorCandles = completed.slice(index - 20, index);
    const baseline = median(priorCandles.map((item) => item.volume));
    const averageRange = median(priorCandles.map((item) => item.high - item.low));
    if (baseline <= 0 || averageRange <= 0) continue;

    const reversalFound = completed
      .slice(index + 1, Math.min(completed.length, index + 9))
      .some((reversal) => side === 'ask'
        ? reversal.close <= candle.high - averageRange * 1.25
        : reversal.close >= candle.low + averageRange * 1.25);
    if (!reversalFound) continue;

    templates.push({
      time: candle.time,
      side,
      price: isHigh ? candle.high : candle.low,
      volumeRatio: candle.volume / baseline,
      delta: candle.delta,
      deltaShare: candle.delta / candle.volume,
      rejectionWickShare: rejectionWickShare(candle, side),
    });
  }

  const evaluateCandidate = (
    candidate: Candle | undefined,
    phase: SwingFlowSignal['phase'],
  ): SwingFlowSignal | null => {
    if (!candidate || candidate.volume <= 0) return null;
    const candidateIndex = validCandles.findIndex((item) => item.time === candidate.time);
    if (candidateIndex < 20) return null;

    const priorCandles = validCandles.slice(candidateIndex - 20, candidateIndex);
    const baseline = median(priorCandles.map((item) => item.volume));
    const averageRange = median(priorCandles.map((item) => item.high - item.low));
    const priorImpulseCandles = priorCandles.slice(-3);
    const recentCandles = priorCandles.slice(-5);
    if (baseline <= 0 || averageRange <= 0) return null;

    const priorImpulse = (priorImpulseCandles[2]?.close ?? 0) -
      (priorImpulseCandles[0]?.open ?? 0);
    const priorHigh = Math.max(...recentCandles.map((item) => item.high));
    const priorLow = Math.min(...recentCandles.map((item) => item.low));
    const intervalMs = candidate.time -
      (priorCandles[priorCandles.length - 1]?.time ?? candidate.time);
    const elapsedFraction = phase === 'closed'
      ? 1
      : Math.min(
        1,
        Math.max(0.1, intervalMs > 0 ? (Date.now() - candidate.time) / intervalMs : 0.1),
      );
    const volumeRatio = candidate.volume / (baseline * elapsedFraction);
    const deltaShare = candidate.delta / candidate.volume;

    const priorTemplates = templates
      .filter((template) => template.time < candidate.time)
      .reverse();
    for (const template of priorTemplates) {
      const newExtreme = template.side === 'ask'
        ? candidate.high > priorHigh
        : candidate.low < priorLow;
      const impulseIntoSwing = template.side === 'ask'
        ? priorImpulse >= averageRange * 0.5
        : priorImpulse <= -averageRange * 0.5;
      if (!newExtreme || !impulseIntoSwing) continue;

      const poiPrice = phase === 'forming' ? currentPrice : candidate.close;
      if (poiPrice == null) continue;
      const poi = pois.find((item) =>
        item.side === template.side &&
        item.createdAt <= candidate.time &&
        candidate.low <= item.zoneHigh &&
        candidate.high >= item.zoneLow &&
        poiPrice >= item.zoneLow &&
        poiPrice <= item.zoneHigh);
      if (!poi) continue;

      const wickShare = rejectionWickShare(candidate, template.side);
      const volumeMatch = volumeRatio >= Math.max(1.5, template.volumeRatio * 0.8);
      const deltaMatch = Math.abs(template.deltaShare) >= 0.08 &&
        Math.sign(deltaShare) === Math.sign(template.deltaShare) &&
        Math.abs(deltaShare) >= Math.abs(template.deltaShare) * 0.6;
      const candleRejects = template.side === 'ask'
        ? candidate.close < candidate.open
        : candidate.close > candidate.open;
      const rejectionMatch = candleRejects &&
        wickShare >= Math.max(0.2, template.rejectionWickShare * 0.6);
      if (!volumeMatch || !deltaMatch || !rejectionMatch) continue;

      return {
        time: candidate.time,
        side: template.side,
        price: template.side === 'ask' ? candidate.high : candidate.low,
        volumeRatio,
        delta: candidate.delta,
        deltaShare,
        rejectionWickShare: wickShare,
        elapsedFraction,
        referenceTime: template.time,
        phase,
        matchedBy: 'both',
      };
    }

    return null;
  };

  const liveCandle = validCandles[validCandles.length - 1];
  const closedCandle = validCandles[validCandles.length - 2];
  const signal = evaluateCandidate(liveCandle, 'forming') ??
    evaluateCandidate(closedCandle, 'closed');
  return { templates, signal };
}
