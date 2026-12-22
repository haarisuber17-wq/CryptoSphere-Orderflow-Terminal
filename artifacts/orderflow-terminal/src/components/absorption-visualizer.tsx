import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Bell, BellOff, Radio, Volume2 } from 'lucide-react';
import AbsorptionWall from '@/components/absorption-wall';
import type { Candle, DepthLevel, LevelExecution, Trade, TradeFeedMode } from '@/hooks/use-binance-market';
import { analyzeAbsorption, type AbsorptionDirection, type AbsorptionZone } from '@/utils/orderflow';

type AbsorptionVisualizerProps = {
  candles: Candle[];
  trades: Trade[];
  depth: DepthLevel[];
  levelExecutions: LevelExecution[];
  price: number | null;
  feedMode: TradeFeedMode;
};

const compactFlow = (value: number | null | undefined) => {
  if (value == null || !Number.isFinite(value)) return '—';
  const absolute = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  if (absolute >= 1e9) return `${sign}${(absolute / 1e9).toFixed(2)}B`;
  if (absolute >= 1e6) return `${sign}${(absolute / 1e6).toFixed(2)}M`;
  if (absolute >= 1e3) return `${sign}${(absolute / 1e3).toFixed(2)}K`;
  return `${sign}${absolute.toFixed(2)}`;
};

const priceFlow = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? '—' : value.toLocaleString('en-US', { minimumFractionDigits: value > 1000 ? 2 : 4, maximumFractionDigits: value > 1000 ? 2 : 4 });
const durationFlow = (durationMs: number) => durationMs >= 3_600_000 ? `${(durationMs / 3_600_000).toFixed(1)}h` : durationMs >= 60_000 ? `${Math.round(durationMs / 60_000)}m` : `${Math.max(1, Math.round(durationMs / 1_000))}s`;
const directionTitle = (direction: AbsorptionDirection) => direction === 'buyer-trap' ? 'BUYER ATTACK' : 'SELLER ATTACK';

function buildLiveZone(candles: Candle[], price: number | null, depth: DepthLevel[]): AbsorptionZone | null {
  const candle = candles[candles.length - 1];
  if (!candle) return null;

  const totalVolume = candle.buyVolume + candle.sellVolume;
  if (totalVolume <= 0) return null;

  const delta = candle.buyVolume - candle.sellVolume;
  const directionalImbalance = Math.abs(delta) / totalVolume;
  if (directionalImbalance < 0.1) return null;

  const direction: AbsorptionDirection = delta > 0 ? 'buyer-trap' : 'seller-trap';
  const attackVolume = direction === 'buyer-trap' ? candle.buyVolume : candle.sellVolume;
  const counterVolume = direction === 'buyer-trap' ? candle.sellVolume : candle.buyVolume;
  const currentPrice = price ?? candle.close;
  const previous = candles.slice(-21, -1);
  const averageRange = previous.length
    ? previous.reduce((sum, item) => sum + Math.max(item.high - item.low, Math.abs(item.close - item.open)), 0) / previous.length
    : 0;
  const barMs = candles.length > 1
    ? Math.max(1, candle.time - candles[candles.length - 2].time)
    : 60_000;
  const elapsed = Math.max(0.08, Math.min(1, (Date.now() - candle.time) / barMs));
  const expectedMove = Math.max(averageRange * Math.sqrt(elapsed), candle.open * 0.00005);
  const directionalMove = direction === 'buyer-trap'
    ? currentPrice - candle.open
    : candle.open - currentPrice;
  const heldShare = Math.max(0, Math.min(1, 1 - Math.max(0, directionalMove) / expectedMove));
  const heldPercent = Math.round(heldShare * 100);
  const attackNotional = attackVolume * currentPrice;
  const zonePrice = direction === 'buyer-trap' ? candle.high : candle.low;
  const passiveSide: DepthLevel['side'] = direction === 'buyer-trap' ? 'ask' : 'bid';
  const visibleDepth = depth
    .filter((level) => level.side === passiveSide && Math.abs(level.price - zonePrice) <= Math.max(averageRange * 0.75, zonePrice * 0.0007))
    .slice(0, 12);
  const probabilityLabel = heldPercent >= 80 ? 'HIGH PROXY' : heldPercent >= 60 ? 'MEDIUM PROXY' : 'EARLY PROXY';

  return {
    id: `live-${direction}-${candle.time}`,
    direction,
    label: direction === 'buyer-trap' ? 'LIVE BUYER PRESSURE' : 'LIVE SELLER PRESSURE',
    price: zonePrice,
    startTime: candle.time,
    endTime: candle.time,
    durationMs: Math.max(0, Date.now() - candle.time),
    attackVolume,
    absorbedVolume: attackVolume * heldShare,
    attackNotional,
    absorbedNotional: attackNotional * heldShare,
    notionalSource: 'candle-derived',
    visibleDepthQty: visibleDepth.reduce((sum, level) => sum + level.qty, 0),
    visibleDepthNotional: visibleDepth.reduce((sum, level) => sum + level.price * level.qty, 0),
    visibleDepthLevels: visibleDepth.length,
    delta,
    deltaImbalanceRatio: attackVolume / Math.max(counterVolume, Number.EPSILON),
    priceResponsePct: (currentPrice - candle.open) / Math.max(candle.open, 1) * 100,
    probability: Math.round(attackVolume / totalVolume * 100),
    probabilityLabel,
  };
}

function findLiveWall(zone: AbsorptionZone, candle: Candle | undefined, depth: DepthLevel[], levelExecutions: LevelExecution[]) {
  const side: DepthLevel['side'] = zone.direction === 'buyer-trap' ? 'ask' : 'bid';
  const nearest = depth
    .filter((level) => level.side === side && level.qty > 0)
    .reduce<DepthLevel | null>((best, level) => !best || Math.abs(level.price - zone.price) < Math.abs(best.price - zone.price) ? level : best, null);
  if (!nearest || Math.abs(nearest.price - zone.price) > zone.price * 0.0007) return null;
  const aggressorSide: Trade['side'] = side === 'ask' ? 'buy' : 'sell';
  const execution = levelExecutions.find((item) => item.price === nearest.price && item.side === aggressorSide && item.candleTime === candle?.time);
  return {
    side,
    price: nearest.price,
    qty: nearest.qty,
    notional: nearest.price * nearest.qty,
    touched: Boolean(candle && candle.low <= nearest.price && candle.high >= nearest.price),
    executedQty: execution?.qty ?? 0,
    executedNotional: execution?.notional ?? 0,
  };
}

function CurrentFlowPanel({
  candle,
  zone,
  price,
  feedMode,
  liveWall,
  depthAvailable,
}: {
  candle: Candle | undefined;
  zone: AbsorptionZone | null;
  price: number | null;
  feedMode: TradeFeedMode;
  liveWall: ReturnType<typeof findLiveWall> | null;
  depthAvailable: boolean;
}) {
  const buyVolume = candle?.buyVolume ?? 0;
  const sellVolume = candle?.sellVolume ?? 0;
  const totalVolume = buyVolume + sellVolume;
  const delta = buyVolume - sellVolume;
  const feedLabel = feedMode === 'websocket' ? 'WEBSOCKET LIVE'
    : feedMode === 'rest-fallback' ? 'REST BACKUP'
      : feedMode === 'error' ? 'FEED STALE'
        : 'WAITING FOR FLOW';

  return <section className="absorption-live-panel" data-testid="absorption-current-panel">
    <div className="absorption-live-panel-head">
      <span><i className={feedMode === 'websocket' || feedMode === 'rest-fallback' ? 'is-live' : ''} /> CURRENT LIVE CANDLE</span>
      <small>{feedLabel}{candle ? ` · ${new Date(candle.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}</small>
    </div>
    <div className="absorption-live-totals">
      <div><span>AGGRESSIVE BUY</span><strong className="green">{compactFlow(buyVolume)} qty</strong><small>{totalVolume ? `${(buyVolume / totalVolume * 100).toFixed(0)}% OF CANDLE` : 'NO VOLUME'}</small></div>
      <div><span>AGGRESSIVE SELL</span><strong className="red">{compactFlow(sellVolume)} qty</strong><small>{totalVolume ? `${(sellVolume / totalVolume * 100).toFixed(0)}% OF CANDLE` : 'NO VOLUME'}</small></div>
      <div><span>LIVE DELTA</span><strong className={delta >= 0 ? 'green' : 'red'}>{delta >= 0 ? '+' : '−'}{compactFlow(Math.abs(delta))} qty</strong></div>
      <div><span>LAST PRICE</span><strong>{priceFlow(price ?? candle?.close)}</strong></div>
    </div>
    {zone
      ? <AbsorptionWall zone={zone} price={price} depthAvailable={depthAvailable} liveWall={liveWall} mode="live" />
      : <div className="absorption-live-wait">
          <strong>{candle ? 'NO CLEAR AGGRESSOR DOMINANCE' : 'WAITING FOR LIVE CANDLE'}</strong>
          <span>{candle ? 'Buyer and seller activity is balanced; a hold percentage is withheld until one side leads.' : 'Live absorption will appear when current-candle volume arrives.'}</span>
        </div>}
  </section>;
}

export default function AbsorptionVisualizer({ candles, trades, depth, levelExecutions, price, feedMode }: AbsorptionVisualizerProps) {
  const analysis = useMemo(() => analyzeAbsorption(candles, trades, depth), [candles, depth, trades]);
  const liveZone = useMemo(() => buildLiveZone(candles, price, depth), [candles, depth, price]);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const lastAlertRef = useRef<string | null>(null);

  const playPing = () => {
    const context = audioContextRef.current;
    if (!context) return;
    try {
      if (context.state === 'suspended') void context.resume();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(760, context.currentTime);
      oscillator.frequency.exponentialRampToValueAtTime(520, context.currentTime + .12);
      gain.gain.setValueAtTime(.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(.045, context.currentTime + .012);
      gain.gain.exponentialRampToValueAtTime(.0001, context.currentTime + .16);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + .18);
    } catch {
      // Audio is an enhancement; silent browsers keep the visual alert.
    }
  };

  const primeAudio = () => {
    if (typeof window === 'undefined' || !window.AudioContext) return;
    try {
      audioContextRef.current ??= new window.AudioContext();
      setAudioReady(true);
      playPing();
    } catch {
      setAudioReady(false);
    }
  };

  useEffect(() => {
    const zoneId = analysis.strongest?.id ?? null;
    if (alertsEnabled && zoneId && lastAlertRef.current && lastAlertRef.current !== zoneId) playPing();
    lastAlertRef.current = zoneId;
  }, [alertsEnabled, analysis.strongest?.id]);

  const strongest = analysis.strongest;
  const latestCandle = candles[candles.length - 1];
  const currentLiveWall = useMemo(
    () => liveZone ? findLiveWall(liveZone, latestCandle, depth, levelExecutions) : null,
    [depth, latestCandle, levelExecutions, liveZone],
  );
  const historyLiveWall = useMemo(
    () => strongest ? findLiveWall(strongest, latestCandle, depth, levelExecutions) : null,
    [depth, latestCandle, levelExecutions, strongest],
  );

  return <section id="absorption-visualizer" className="panel absorption-panel" data-testid="absorption-visualizer">
    <div className="panel-head">
      <div className="panel-title"><Radio size={12} /> ORDER FLOW ABSORPTION / DIVERGENCE</div>
      <div className="absorption-head-actions">
        <span className="absorption-live"><i /> LIVE FLOW + HISTORY</span>
        <button className={`absorption-alert-toggle${alertsEnabled ? ' enabled' : ''}`} onClick={() => { if (!alertsEnabled) primeAudio(); setAlertsEnabled((enabled) => !enabled); }} aria-pressed={alertsEnabled} aria-label={alertsEnabled ? 'Disable absorption alerts' : 'Enable absorption alerts'} data-testid="button-absorption-alerts">{alertsEnabled ? <Bell size={12} /> : <BellOff size={12} />}{alertsEnabled ? 'ALERTS ON' : 'ALERTS OFF'}</button>
      </div>
    </div>
    <div className="absorption-summary"><Activity size={12} /><span>AGGRESSIVE DELTA VS PRICE RESPONSE</span><strong>{liveZone ? `${directionTitle(liveZone.direction)} · ${priceFlow(liveZone.price)}` : 'NO CLEAR LIVE DOMINANCE'}</strong><span className="summary-cvd">12-BAR CVD <b className={analysis.rollingCvd >= 0 ? 'green' : 'red'}>{compactFlow(analysis.rollingCvd)} qty</b></span></div>
    <div className="absorption-body">
      <CurrentFlowPanel candle={latestCandle} zone={liveZone} price={price} feedMode={feedMode} liveWall={currentLiveWall} depthAvailable={depth.length > 0} />
      <section className="absorption-history-panel" data-testid="absorption-history-panel">
        <div className="absorption-live-panel-head"><span><i /> RECENT / HISTORICAL ZONES</span><small>{analysis.zones.length} detected · candle-window proxy</small></div>
        {strongest
          ? <AbsorptionWall zone={strongest} price={price} depthAvailable={depth.length > 0} liveWall={historyLiveWall} mode="history" />
          : <div className="absorption-live-wait"><strong>NO DETECTED HISTORICAL ZONE</strong><span>Zones appear after aggressive flow stalls against the recent candle range.</span></div>}
        {analysis.zones.length > 0 && <div className="absorption-history"><div className="absorption-history-head"><span>DETECTED ZONES / LAST 8</span><span>historical proxy · not confirmation</span></div><div className="absorption-history-list">{analysis.zones.map((zone) => <div className={`absorption-zone-row ${zone.direction}`} key={zone.id} data-testid={`absorption-zone-${zone.id}`}><i /><div><strong>{directionTitle(zone.direction)} · {priceFlow(zone.price)}</strong><small>{new Date(zone.endTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {compactFlow(zone.absorbedVolume)} est. · {durationFlow(zone.durationMs)}</small></div><span>{zone.probability}%</span></div>)}</div></div>}
      </section>
    </div>
    <div className="absorption-footnote"><Volume2 size={11} /> <b>Live % held:</b> current-candle taker buy/sell flow vs price response; history zones use rolling candles. Both are estimates, not order-specific passive-fill confirmation. Current public depth is shown separately.{audioReady && alertsEnabled ? ' Audio cue armed after this interaction.' : ''}</div>
  </section>;
}