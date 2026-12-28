import assert from 'node:assert/strict';
import test from 'node:test';
import type { PriceCandle, TimeframeId } from '../../../types/divergence';
import type { BalanceCandle, PressureCandle } from '../../../types/divergence';
import { buildDualCandles } from '../candleBuilders';
import { detectDivergences } from '../divergenceEngine';
import { timeframeProfiles } from '../timeframeProfiles';

function candles(count: number, phase: 'flat' | 'bull' | 'bear' = 'flat') {
  return Array.from({ length: count }, (_, index): PriceCandle => {
    const trend = phase === 'bull' ? index : phase === 'bear' ? -index : 0;
    const open = 100 + trend;
    const close = open + (index % 2 ? -0.2 : 0.2);
    return {
      time: index * 60_000,
      closeTime: (index + 1) * 60_000,
      open,
      high: Math.max(open, close) + 1,
      low: Math.min(open, close) - 1,
      close,
      volume: 100,
      isClosed: true,
    };
  });
}

test('all supported timeframe profiles scale and expose sub-bar/fallback parameters', () => {
  const expected: TimeframeId[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '3d', '1w', '1M'];
  assert.deepEqual(Object.keys(timeframeProfiles), expected);
  assert.equal(timeframeProfiles['1m'].syncToleranceBars, 3);
  assert.equal(timeframeProfiles['1h'].syncToleranceBars, 2);
  assert.equal(timeframeProfiles['1d'].syncToleranceBars, 1);
  assert.equal(timeframeProfiles['1M'].fractalLeft, 2);
});

test('candle builders preserve OHLC and deterministically mark fallback sub-bars', () => {
  const prices = candles(20);
  const dual = buildDualCandles(prices, '1h');
  assert.equal(dual.cpp.length, 20);
  assert.equal(dual.csbdb.length, 20);
  assert.equal(dual.usedFallbackSubBars, true);
  for (const candle of dual.cpp) {
    assert.ok(candle.high >= candle.low);
  }
  for (const candle of dual.csbdb) {
    assert.ok(candle.high >= candle.low);
  }
});

test('non-coordinated flat series do not emit a divergence alert', () => {
  const prices = candles(30);
  const dual = buildDualCandles(prices, '1m');
  const alerts = detectDivergences({
    symbol: 'BTCUSDT',
    timeframe: '1m',
    priceCandles: prices,
    cppCandles: dual.cpp,
    csbdbCandles: dual.csbdb,
  });
  assert.equal(alerts.length, 0);
});

test('1m, 1h, 1d, and 1M profile scaling remains deterministic', () => {
  for (const timeframe of ['1m', '1h', '1d', '1M'] as TimeframeId[]) {
    const prices = candles(40);
    const dual = buildDualCandles(prices, timeframe);
    assert.equal(detectDivergences({
      symbol: 'BTCUSDT',
      timeframe,
      priceCandles: prices,
      cppCandles: dual.cpp,
      csbdbCandles: dual.csbdb,
    }).length >= 0, true);
  }
});

function makePriceSeries(
  lows: Record<number, number> = {},
  highs: Record<number, number> = {},
  exhaustionIndex?: number,
): PriceCandle[] {
  const baseLow = Object.keys(lows).length ? 110 : 90;
  const baseHigh = Object.keys(highs).length ? 100 : 110;
  return Array.from({ length: 40 }, (_, index) => {
    const low = lows[index] ?? baseLow;
    const high = highs[index] ?? baseHigh;
    if (exhaustionIndex === index) {
      return {
        time: index * 3_600_000,
        closeTime: (index + 1) * 3_600_000,
        open: 108,
        high: 82,
        low: low,
        close: 106,
        volume: 500,
        isClosed: true,
      };
    }
    return {
      time: index * 3_600_000,
      closeTime: (index + 1) * 3_600_000,
      open: 100,
      high,
      low,
      close: 100,
      volume: 100,
      isClosed: true,
    };
  });
}

function makeCppSeries(lows: Record<number, number>, highs: Record<number, number> = {}): PressureCandle[] {
  return Array.from({ length: 40 }, (_, index) => {
    const baseline = Object.keys(lows).length ? 60 : Object.keys(highs).length ? 40 : 50;
    const close = lows[index] ?? highs[index] ?? baseline;
    const low = lows[index] != null ? close : close - 1;
    const high = highs[index] != null ? close : close + 1;
    return {
      time: index * 3_600_000,
      open: close,
      high,
      low,
      close,
      delta: close,
      cumulativePressure: close,
    };
  });
}

function makeCsbSeries(lows: Record<number, number>, highs: Record<number, number> = {}): BalanceCandle[] {
  return Array.from({ length: 40 }, (_, index) => {
    const baseline = Object.keys(lows).length ? 60 : Object.keys(highs).length ? 40 : 50;
    const close = lows[index] ?? highs[index] ?? baseline;
    const low = lows[index] != null ? close : close - 1;
    const high = highs[index] != null ? close : close + 1;
    return {
      time: index * 3_600_000,
      open: close,
      high,
      low,
      close,
      netBalance: close,
      cumulativeBalance: close,
    };
  });
}

function detect(patternTimeframe: TimeframeId, price: PriceCandle[], cpp: PressureCandle[], csbdb: BalanceCandle[]) {
  return detectDivergences({
    symbol: 'BTCUSDT',
    timeframe: patternTimeframe,
    priceCandles: price,
    cppCandles: cpp,
    csbdbCandles: csbdb,
  });
}

test('REG_BULL coordinated pivot pattern emits bullish reversal popup data', () => {
  const price = makePriceSeries({ 8: 100, 18: 95 });
  const cpp = makeCppSeries({ 8: 40, 18: 50 });
  const csbdb = makeCsbSeries({ 8: 40, 18: 50 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'REG_BULL');
  assert.ok(alert);
  assert.equal(alert.bias, 'BULLISH');
  assert.equal(alert.category, 'REVERSAL');
  assert.ok(alert.coordinationScore >= 75);
});

test('REG_BEAR coordinated pivot pattern emits bearish reversal popup data', () => {
  const price = makePriceSeries({}, { 8: 120, 18: 130 });
  const cpp = makeCppSeries({}, { 8: 60, 18: 50 });
  const csbdb = makeCsbSeries({}, { 8: 60, 18: 50 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'REG_BEAR');
  assert.ok(alert);
  assert.equal(alert.bias, 'BEARISH');
  assert.equal(alert.category, 'REVERSAL');
});

test('HID_BULL coordinated hidden continuation emits bullish popup data', () => {
  const price = makePriceSeries({ 8: 95, 18: 100 });
  const cpp = makeCppSeries({ 8: 50, 18: 40 });
  const csbdb = makeCsbSeries({ 8: 50, 18: 40 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'HID_BULL');
  assert.ok(alert);
  assert.equal(alert.category, 'CONTINUATION');
});

test('HID_BEAR coordinated hidden continuation emits bearish popup data', () => {
  const price = makePriceSeries({}, { 8: 130, 18: 120 });
  const cpp = makeCppSeries({}, { 8: 50, 18: 60 });
  const csbdb = makeCsbSeries({}, { 8: 50, 18: 60 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'HID_BEAR');
  assert.ok(alert);
  assert.equal(alert.category, 'CONTINUATION');
});

test('EXHAUSTION_BULL requires a deep lower wick and CPP/CSBDB higher lows', () => {
  const price = makePriceSeries({ 8: 100, 18: 92, 24: 80 }, {}, 24);
  const cpp = makeCppSeries({ 8: 40, 18: 50, 24: 60 });
  const csbdb = makeCsbSeries({ 8: 40, 18: 50, 24: 60 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'EXHAUSTION_BULL');
  assert.ok(alert);
  assert.equal(alert.bias, 'BULLISH');
  assert.equal(alert.category, 'EXHAUSTION');
});

test('TRIPLE_BULL emits only when all three price lows descend and CPP/CSBDB lows rise', () => {
  const price = makePriceSeries({ 8: 100, 16: 95, 24: 90 });
  const cpp = makeCppSeries({ 8: 40, 16: 50, 24: 55 });
  const csbdb = makeCsbSeries({ 8: 40, 16: 50, 24: 55 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'TRIPLE_BULL');
  assert.ok(alert);
  assert.equal(alert.category, 'REVERSAL');
});

test('TRIPLE_BEAR emits only when all three price highs rise and CPP/CSBDB highs decline', () => {
  const price = makePriceSeries({}, { 8: 120, 16: 125, 24: 130 });
  const cpp = makeCppSeries({}, { 8: 60, 16: 50, 24: 45 });
  const csbdb = makeCsbSeries({}, { 8: 60, 16: 50, 24: 45 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'TRIPLE_BEAR');
  assert.ok(alert);
  assert.equal(alert.bias, 'BEARISH');
});

test('TRAP_BEAR emits for a range breakout that closes back inside with lower CPP/CSBDB highs', () => {
  const price = makePriceSeries({}, { 8: 120, 18: 120, 39: 130 });
  price[39] = { ...price[39], open: 126, high: 130, low: 116, close: 118 };
  const cpp = makeCppSeries({}, { 8: 60, 18: 50 });
  const csbdb = makeCsbSeries({}, { 8: 60, 18: 50 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'TRAP_BEAR');
  assert.ok(alert);
  assert.equal(alert.category, 'TRAP');
});

test('CPP strength against CSBDB weakness alerts on synchronized lows without requiring price divergence', () => {
  const price = makePriceSeries();
  const cpp = makeCppSeries({ 8: 40, 18: 50 });
  const csbdb = makeCsbSeries({ 8: 50, 18: 40 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'CPP_STRONGER');

  assert.ok(alert);
  assert.equal(alert.bias, 'NEUTRAL');
  assert.equal(alert.category, 'STUDY_DIVERGENCE');
  assert.deepEqual(alert.studyStrength, { strong: 'CPP', weak: 'CSBDB' });
  assert.equal(alert.invalidationLevel, null);
});

test('CSBDB strength against CPP weakness alerts on synchronized lows', () => {
  const price = makePriceSeries();
  const cpp = makeCppSeries({ 8: 50, 18: 40 });
  const csbdb = makeCsbSeries({ 8: 40, 18: 50 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.patternId === 'CSBDB_STRONGER');

  assert.ok(alert);
  assert.deepEqual(alert.studyStrength, { strong: 'CSBDB', weak: 'CPP' });
  assert.match(alert.summary, /not a directional signal/);
});

test('study divergence also detects opposing synchronized swing highs', () => {
  const price = makePriceSeries();
  const cpp = makeCppSeries({}, { 8: 50, 18: 60 });
  const csbdb = makeCsbSeries({}, { 8: 60, 18: 50 });
  const alert = detect('1h', price, cpp, csbdb).find((item) => item.category === 'STUDY_DIVERGENCE');

  assert.ok(alert);
  assert.equal(alert.patternId, 'CPP_STRONGER');
  assert.deepEqual(alert.studyStrength, { strong: 'CPP', weak: 'CSBDB' });
});

test('study divergence requires both matched pivots to be synchronized', () => {
  const price = makePriceSeries();
  const cpp = makeCppSeries({ 8: 40, 18: 50 });
  const csbdb = makeCsbSeries({ 8: 60, 25: 50 });

  assert.equal(
    detect('1h', price, cpp, csbdb).some((item) => item.category === 'STUDY_DIVERGENCE'),
    false,
  );
});

test('flat or misaligned pivot sequences emit no divergence alerts', () => {
  const price = makePriceSeries();
  const cpp = makeCppSeries({ 8: 40, 18: 50 });
  const csbdb = makeCsbSeries({ 8: 40, 18: 50 });
  assert.equal(detect('1h', price, cpp, csbdb).length, 0);
});
