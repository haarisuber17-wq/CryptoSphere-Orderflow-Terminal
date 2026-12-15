import { logger } from "../../lib/logger";
import { BIAS_ENGINE_CONFIG } from "./config";
import {
  candleFreshnessLimit,
  evaluateBiasMarket,
  createBiasState,
  type BiasAnalysisCache,
} from "./engine";
import { BinanceBiasMarketData } from "./market-data";
import {
  BIAS_TIMEFRAMES,
  type BiasContractType,
  type BiasMarketSnapshot,
  type BiasRow,
  type BiasTimeframeStore,
} from "./types";

interface MarketState {
  snapshot: BiasMarketSnapshot;
  state: BiasTimeframeStore;
  rows: Map<string, BiasRow>;
  analysisCache: BiasAnalysisCache;
}

type BiasListener = (rows: readonly BiasRow[]) => void;
type RemovalListener = (contractType: BiasContractType, symbol: string) => void;

function marketKey(
  market: Pick<BiasMarketSnapshot, "contractType" | "symbol">,
): string {
  return `${market.contractType}:${market.symbol}`;
}

function rowKey(row: Pick<BiasRow, "symbol" | "timeframe">): string {
  return `${row.symbol}:${row.timeframe}`;
}

export class BiasEngineService {
  private readonly marketData = new BinanceBiasMarketData();
  private readonly markets = new Map<string, MarketState>();
  private readonly listeners = new Set<BiasListener>();
  private readonly removalListeners = new Set<RemovalListener>();
  private readonly pendingEvaluations = new Set<string>();
  private staleTimer: ReturnType<typeof setInterval> | null = null;
  private evaluationTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;

  constructor() {
    this.marketData.subscribe((snapshot, evaluate) => {
      this.receiveSnapshot(snapshot, evaluate);
    });
    this.marketData.subscribeRemovals((contractType, symbol) => {
      this.removeMarket(contractType, symbol);
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.staleTimer = setInterval(() => this.reconcileStaleMarkets(), 5_000);
    void this.marketData.start().catch((error: unknown) => {
      logger.error(
        { error },
        "Failed to start Binance multi-timeframe bias data service",
      );
    });
  }

  stop(): void {
    this.started = false;
    if (this.staleTimer) clearInterval(this.staleTimer);
    this.staleTimer = null;
    if (this.evaluationTimer) clearTimeout(this.evaluationTimer);
    this.evaluationTimer = null;
    this.pendingEvaluations.clear();
    this.marketData.stop();
  }

  getRows(): BiasRow[] {
    return [...this.markets.values()]
      .flatMap((market) => [...market.rows.values()])
      .sort(
        (left, right) =>
          left.symbol.localeCompare(right.symbol) ||
          BIAS_TIMEFRAMES.indexOf(left.timeframe) -
            BIAS_TIMEFRAMES.indexOf(right.timeframe),
      );
  }

  subscribe(listener: BiasListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeRemovals(listener: RemovalListener): () => void {
    this.removalListeners.add(listener);
    return () => this.removalListeners.delete(listener);
  }

  private receiveSnapshot(
    snapshot: BiasMarketSnapshot,
    shouldEvaluate: boolean,
  ): void {
    const key = marketKey(snapshot);
    let market = this.markets.get(key);
    if (!market) {
      market = {
        snapshot,
        state: createBiasState(),
        rows: new Map(),
        analysisCache: new Map(),
      };
      this.markets.set(key, market);
      shouldEvaluate = true;
    } else {
      market.snapshot = snapshot;
    }

    if (shouldEvaluate) this.scheduleEvaluation(key);
  }

  private scheduleEvaluation(key: string): void {
    this.pendingEvaluations.add(key);
    if (this.evaluationTimer) return;
    this.evaluationTimer = setTimeout(() => {
      this.evaluationTimer = null;
      const keys = [...this.pendingEvaluations];
      this.pendingEvaluations.clear();
      for (const pendingKey of keys) {
        const market = this.markets.get(pendingKey);
        if (market) this.evaluate(market);
      }
    }, 100);
  }

  private evaluate(market: MarketState): void {
    const evaluations = evaluateBiasMarket(
      market.snapshot,
      market.state,
      Date.now(),
      BIAS_ENGINE_CONFIG,
      market.analysisCache,
    );
    const changed: BiasRow[] = [];
    for (const evaluation of evaluations) {
      const row = evaluation.row;
      const key = rowKey(row);
      const previous = market.rows.get(key);
      market.rows.set(key, row);
      if (!previous || previous.direction !== row.direction) changed.push(row);
    }
    if (changed.length) {
      for (const listener of this.listeners) listener(changed);
    }
  }

  private removeMarket(contractType: BiasContractType, symbol: string): void {
    const key = `${contractType}:${symbol}`;
    this.markets.delete(key);
    this.pendingEvaluations.delete(key);
    const symbolStillActive = [...this.markets.values()].some(
      (market) => market.snapshot.symbol === symbol,
    );
    if (symbolStillActive) return;
    for (const listener of this.removalListeners)
      listener(contractType, symbol);
  }

  private reconcileStaleMarkets(): void {
    const now = Date.now();
    for (const [key, market] of this.markets) {
      const feedStale =
        !market.snapshot.feed.connected ||
        market.snapshot.feed.lastMessageAt == null ||
        now - market.snapshot.feed.lastMessageAt >
          BIAS_ENGINE_CONFIG.staleAfterMs;
      const staleTimeframes = BIAS_TIMEFRAMES.filter((timeframe) => {
        const lastCandleAt = market.snapshot.feed.lastCandleAt[timeframe];
        const source = market.snapshot.feed.candleSource[timeframe];
        return (
          source == null ||
          lastCandleAt == null ||
          now -
            lastCandleAt >
            candleFreshnessLimit(
              market.snapshot,
              timeframe,
              now,
              BIAS_ENGINE_CONFIG,
            )
        );
      });
      const stateNeedsNeutralization = (
        timeframe: (typeof BIAS_TIMEFRAMES)[number],
      ) => {
        const state = market.state[timeframe];
        return (
          state.direction !== "NEUTRAL" ||
          state.candidate !== "NEUTRAL" ||
          state.candidateBars > 0 ||
          state.invalidation != null
        );
      };
      const needsNeutralization = feedStale
        ? BIAS_TIMEFRAMES.some(stateNeedsNeutralization)
        : staleTimeframes.some(stateNeedsNeutralization);
      if (needsNeutralization) {
        this.scheduleEvaluation(key);
      }
    }
  }
}

export const biasEngineService = new BiasEngineService();
