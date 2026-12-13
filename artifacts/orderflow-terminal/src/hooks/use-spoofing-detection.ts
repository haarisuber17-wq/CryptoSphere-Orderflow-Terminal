import { useEffect, useRef, useState } from 'react';
import type { DepthBookChange, Trade, TradeFeedMode } from '@/hooks/use-binance-market';

export type SpoofingSideFilter = 'all' | 'bid' | 'ask';

export type SpoofingSignal = {
  id: string;
  side: 'bid' | 'ask';
  price: number;
  addedNotional: number;
  pulledNotional: number;
  executedNotional: number;
  cancelRatio: number;
  durationMs: number;
  time: number;
  feedMode: TradeFeedMode;
};

type SpoofingCandidate = {
  id: string;
  side: 'bid' | 'ask';
  price: number;
  addedQty: number;
  remainingQty: number;
  cancelledQty: number;
  executedQty: number;
  addedAt: number;
  alerted: boolean;
};

type PendingPull = {
  candidateId: string;
  key: string;
  time: number;
  matchWindowMs: number;
  remainingQty: number;
  executedQty: number;
};

type ExecutionPrint = {
  time: number;
  qty: number;
};

function levelKey(side: 'bid' | 'ask', price: number) {
  return `${side}:${price}`;
}

export function useSpoofingDetection({
  symbol,
  depthChanges,
  trades,
  feedMode,
  minimumNotional,
  windowMs,
  minimumCancelRatio,
}: {
  symbol: string;
  depthChanges: DepthBookChange[];
  trades: Trade[];
  feedMode: TradeFeedMode;
  minimumNotional: number;
  windowMs: number;
  minimumCancelRatio: number;
}) {
  const [signals, setSignals] = useState<SpoofingSignal[]>([]);
  const [now, setNow] = useState(Date.now());
  const candidatesRef = useRef(new Map<string, SpoofingCandidate[]>());
  const candidateByIdRef = useRef(new Map<string, SpoofingCandidate>());
  const pendingPullsRef = useRef<PendingPull[]>([]);
  const executionsRef = useRef(new Map<string, ExecutionPrint[]>());
  const seenTradeIdsRef = useRef(new Set<number>());
  const seenTradeIdOrderRef = useRef<number[]>([]);
  const lastSignalAtByLevelRef = useRef(new Map<string, number>());
  const lastDepthChangeIdRef = useRef(0);
  const candidateSequenceRef = useRef(0);

  useEffect(() => {
    candidatesRef.current.clear();
    candidateByIdRef.current.clear();
    pendingPullsRef.current = [];
    executionsRef.current.clear();
    seenTradeIdsRef.current.clear();
    seenTradeIdOrderRef.current = [];
    lastSignalAtByLevelRef.current.clear();
    lastDepthChangeIdRef.current = 0;
    candidateSequenceRef.current = 0;
    setSignals([]);
  }, [symbol]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const currentTime = Date.now();
    const matchWindowMs = feedMode === 'rest-fallback' ? 7_000 : 1_500;
    const candidates = candidatesRef.current;
    const candidateById = candidateByIdRef.current;
    const pendingPulls = pendingPullsRef.current;
    const executions = executionsRef.current;
    const lastSignalAtByLevel = lastSignalAtByLevelRef.current;
    const detected: SpoofingSignal[] = [];

    const findCandidate = (id: string) => candidateById.get(id);

    const matchExecution = (key: string, time: number, qty: number) => {
      let unmatchedQty = qty;
      for (const pending of pendingPulls) {
        if (pending.key !== key || time < pending.time - pending.matchWindowMs || time > pending.time + pending.matchWindowMs) continue;
        const candidate = findCandidate(pending.candidateId);
        if (!candidate || time < candidate.addedAt - 250) continue;
        const matchedQty = Math.min(unmatchedQty, pending.remainingQty);
        pending.remainingQty -= matchedQty;
        pending.executedQty += matchedQty;
        unmatchedQty -= matchedQty;
        if (unmatchedQty <= 0) break;
      }

      if (unmatchedQty <= 0 || time < currentTime - 10_000) return;
      const queue = executions.get(key) ?? [];
      queue.push({ time, qty: unmatchedQty });
      executions.set(key, queue);
    };

    const consumeBufferedExecution = (key: string, candidate: SpoofingCandidate, time: number, qty: number, allowedWindowMs: number) => {
      const queue = executions.get(key) ?? [];
      let remainingQty = qty;
      for (const print of queue) {
        if (print.qty <= 0 || print.time < time - allowedWindowMs || print.time > time + 1_000 || print.time < candidate.addedAt - 250) continue;
        const matchedQty = Math.min(remainingQty, print.qty);
        print.qty -= matchedQty;
        remainingQty -= matchedQty;
        if (remainingQty <= 0) break;
      }
      executions.set(key, queue.filter((print) => print.qty > 0));
      return qty - remainingQty;
    };

    for (const trade of trades) {
      if (trade.symbol !== symbol || seenTradeIdsRef.current.has(trade.id)) continue;
      seenTradeIdsRef.current.add(trade.id);
      seenTradeIdOrderRef.current.push(trade.id);
      if (seenTradeIdOrderRef.current.length > 4_000) {
        const oldestId = seenTradeIdOrderRef.current.shift();
        if (oldestId != null) seenTradeIdsRef.current.delete(oldestId);
      }
      if (trade.time < currentTime - 10_000) continue;
      const side = trade.side === 'buy' ? 'ask' : 'bid';
      matchExecution(levelKey(side, trade.price), trade.time, trade.qty);
    }

    for (const change of depthChanges) {
      if (change.id <= lastDepthChangeIdRef.current) continue;
      lastDepthChangeIdRef.current = change.id;
      if (change.symbol !== symbol || currentTime - change.time > 15_000) continue;
      const key = levelKey(change.side, change.price);
      const deltaQty = change.qty - change.previousQty;

      if (deltaQty > 0 && deltaQty * change.price >= minimumNotional) {
        const candidate: SpoofingCandidate = {
          id: `${symbol}:${change.id}:${++candidateSequenceRef.current}`,
          side: change.side,
          price: change.price,
          addedQty: deltaQty,
          remainingQty: deltaQty,
          cancelledQty: 0,
          executedQty: 0,
          addedAt: change.time,
          alerted: false,
        };
        const queue = candidates.get(key) ?? [];
        queue.push(candidate);
        candidates.set(key, queue);
        candidateById.set(candidate.id, candidate);
        continue;
      }

      if (deltaQty >= 0) continue;
      let reductionQty = -deltaQty;
      const queue = candidates.get(key) ?? [];
      for (const candidate of queue) {
        if (reductionQty <= 0) break;
        if (candidate.remainingQty <= 0) continue;
        const attributedQty = Math.min(candidate.remainingQty, reductionQty);
        const matchedQty = consumeBufferedExecution(key, candidate, change.time, attributedQty, matchWindowMs);
        candidate.remainingQty -= attributedQty;
        reductionQty -= attributedQty;
        pendingPulls.push({
          candidateId: candidate.id,
          key,
          time: change.time,
          matchWindowMs,
          remainingQty: attributedQty - matchedQty,
          executedQty: matchedQty,
        });
      }
    }

    const unsettledPulls: PendingPull[] = [];
    for (const pending of pendingPulls) {
      if (currentTime < pending.time + pending.matchWindowMs) {
        unsettledPulls.push(pending);
        continue;
      }
      const candidate = findCandidate(pending.candidateId);
      if (!candidate) continue;
      candidate.executedQty += pending.executedQty;
      candidate.cancelledQty += pending.remainingQty;
      const totalRemovedQty = candidate.executedQty + candidate.cancelledQty;
      const cancelRatio = totalRemovedQty ? candidate.cancelledQty / totalRemovedQty : 0;
      const durationMs = pending.time - candidate.addedAt;
      if (
        !candidate.alerted
        && durationMs >= 0
        && durationMs <= windowMs
        && candidate.cancelledQty * candidate.price >= minimumNotional
        && cancelRatio >= minimumCancelRatio
      ) {
        candidate.alerted = true;
        const signalKey = levelKey(candidate.side, candidate.price);
        const lastSignalAt = lastSignalAtByLevel.get(signalKey) ?? 0;
        if (pending.time - lastSignalAt >= 10_000) {
          lastSignalAtByLevel.set(signalKey, pending.time);
          detected.push({
            id: candidate.id,
            side: candidate.side,
            price: candidate.price,
            addedNotional: candidate.addedQty * candidate.price,
            pulledNotional: candidate.cancelledQty * candidate.price,
            executedNotional: candidate.executedQty * candidate.price,
            cancelRatio,
            durationMs,
            time: pending.time,
            feedMode,
          });
        }
      }
    }
    pendingPullsRef.current = unsettledPulls.slice(-1_000);

    for (const [key, queue] of candidates) {
      const active = queue.filter((candidate) => currentTime - candidate.addedAt <= Math.max(windowMs * 4, 30_000));
      queue.filter((candidate) => !active.includes(candidate)).forEach((candidate) => candidateById.delete(candidate.id));
      if (active.length) candidates.set(key, active);
      else candidates.delete(key);
    }
    for (const [key, queue] of executions) {
      const recent = queue.filter((print) => print.qty > 0 && currentTime - print.time <= 10_000);
      if (recent.length) executions.set(key, recent.slice(-100));
      else executions.delete(key);
    }
    for (const [key, time] of lastSignalAtByLevel) {
      if (currentTime - time > 60_000) lastSignalAtByLevel.delete(key);
    }

    setSignals((current) => {
      const recent = current.filter((signal) => currentTime - signal.time <= 10 * 60_000);
      if (!detected.length && recent.length === current.length) return current;
      return [...detected.slice().reverse(), ...recent].slice(0, 100);
    });
  }, [depthChanges, trades, feedMode, minimumNotional, windowMs, minimumCancelRatio, now, symbol]);

  return { signals, now };
}
