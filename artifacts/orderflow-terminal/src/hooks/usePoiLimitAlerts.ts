import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  aggregatePoiDepthLevels,
  createPoiHitSpeech,
  didPriceEnterPoi,
  getAdaptivePoiBaseline,
  getPoiBaselineSamples,
  getPoiSnapshotSignature,
  isValidPoiLevel,
  selectHeavyPoiLevels,
} from "@/lib/poiLimitEngine";
import {
  type PoiAdaptiveBaseline,
  type PoiHeavyLimitLevel,
  type PoiLimitAlertOptions,
  type PoiLimitAlertsState,
  type PoiLimitLevel,
} from "@/types/poiLimitAlerts";

const EMPTY_LEVELS: readonly PoiLimitLevel[] = [];
const EMPTY_SAMPLES: readonly number[] = [];
const FEMALE_VOICE_HINTS =
  /female|woman|kalpana|heera|swara|asha|neerja|lekha|sangeeta/i;

interface LevelHitState {
  armed: boolean;
  lastFiredAt: number;
  price: number;
}

function chooseHindiVoice(
  voices: readonly SpeechSynthesisVoice[],
): SpeechSynthesisVoice | undefined {
  const hindiVoices = voices.filter((voice) => /^hi(?:-|_)?in$/i.test(voice.lang));
  return (
    hindiVoices.find((voice) => FEMALE_VOICE_HINTS.test(voice.name)) ??
    hindiVoices[0] ??
    voices.find((voice) => /^hi(?:-|_)/i.test(voice.lang))
  );
}

function validPrice(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function usePoiLimitAlerts(
  options: PoiLimitAlertOptions,
): PoiLimitAlertsState {
  const {
    symbol,
    currentPrice,
    levels,
    priceToY,
    chartWidth,
    chartHeight,
    tickSize,
    enabled = true,
    minimumSizeUsdBySide,
    baselineWarmupMs = 25_000,
    minimumBaselineSamples = 20,
    maximumBaselineSamples = 2_000,
    adaptiveMultiplier = 3,
    minimumOuterDistancePct = 0,
    hitTolerancePct = 0.0005,
    rearmDistancePct = 0.001,
    cooldownMs = 90_000,
    maxLevelsPerSide = 3,
  } = options;
  const activeSymbol = symbol?.trim() ?? "";
  const inputLevels = levels ?? EMPTY_LEVELS;
  const observedLevels = useMemo(
    () =>
      aggregatePoiDepthLevels(
        inputLevels,
        validPrice(currentPrice) ? currentPrice : 0,
        tickSize,
      ),
    [currentPrice, inputLevels, tickSize],
  );
  const ready =
    enabled &&
    activeSymbol.length > 0 &&
    validPrice(currentPrice) &&
    levels !== undefined &&
    typeof priceToY === "function" &&
    Number.isFinite(chartWidth) &&
    (chartWidth ?? 0) > 0 &&
    Number.isFinite(chartHeight) &&
    (chartHeight ?? 0) > 0;
  const snapshotSignature = useMemo(
    () => getPoiSnapshotSignature(observedLevels),
    [observedLevels],
  );
  const safeMaximumSamples = Math.min(
    10_000,
    Math.max(20, Number.isFinite(maximumBaselineSamples) ? maximumBaselineSamples : 2_000),
  );
  const safeMinimumSamples = Math.min(
    safeMaximumSamples,
    Math.max(1, Number.isFinite(minimumBaselineSamples) ? minimumBaselineSamples : 20),
  );
  const safeWarmupMs = Math.max(
    0,
    Number.isFinite(baselineWarmupMs) ? baselineWarmupMs : 25_000,
  );
  const safeCooldownMs = Math.max(
    0,
    Number.isFinite(cooldownMs) ? cooldownMs : 90_000,
  );
  const safeTolerancePct =
    Number.isFinite(hitTolerancePct) && hitTolerancePct > 0
      ? hitTolerancePct
      : 0.0005;
  const safeOuterDistancePct =
    Number.isFinite(minimumOuterDistancePct) && minimumOuterDistancePct >= 0
      ? minimumOuterDistancePct
      : 0;
  const safeRearmDistancePct =
    Number.isFinite(rearmDistancePct) && rearmDistancePct > 0
      ? rearmDistancePct
      : 0.001;

  const [revision, setRevision] = useState(0);
  const [badgesEnabled, setBadgesEnabled] = useState(true);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const symbolRef = useRef<string | null>(null);
  const sampleSignatureRef = useRef("");
  const baselineStartedAtRef = useRef<number | null>(null);
  const samplesRef = useRef<number[]>([]);
  const hitStatesRef = useRef(new Map<string, LevelHitState>());
  const previousPriceRef = useRef<{ symbol: string; price: number } | null>(null);
  const previousDisplayedRef = useRef<{
    symbol: string;
    levels: Map<string, PoiHeavyLimitLevel>;
  } | null>(null);
  const enqueueSpeechRef = useRef<(text: string) => boolean>(() => false);

  useEffect(() => {
    if (!activeSymbol) return;

    let changed = false;
    if (symbolRef.current !== activeSymbol) {
      symbolRef.current = activeSymbol;
      sampleSignatureRef.current = "";
      baselineStartedAtRef.current = Date.now();
      samplesRef.current = [];
      hitStatesRef.current.clear();
      previousPriceRef.current = null;
      previousDisplayedRef.current = null;
      changed = true;
    }

    if (ready && snapshotSignature !== sampleSignatureRef.current) {
      const newSamples = getPoiBaselineSamples(observedLevels);
      sampleSignatureRef.current = snapshotSignature;
      if (newSamples.length) {
        samplesRef.current = [...samplesRef.current, ...newSamples].slice(
          -safeMaximumSamples,
        );
        changed = true;
      }
    }

    if (changed) setRevision((value) => value + 1);
  }, [
    activeSymbol,
    observedLevels,
    ready,
    safeMaximumSamples,
    snapshotSignature,
  ]);

  const currentSamples =
    symbolRef.current === activeSymbol ? samplesRef.current : EMPTY_SAMPLES;
  const baselineStartedAt =
    symbolRef.current === activeSymbol ? baselineStartedAtRef.current : null;
  const elapsedMs =
    baselineStartedAt == null ? 0 : Date.now() - baselineStartedAt;
  const warmupComplete =
    ready &&
    currentSamples.length >= safeMinimumSamples &&
    elapsedMs >= safeWarmupMs;
  const baseline: PoiAdaptiveBaseline = useMemo(
    () =>
      getAdaptivePoiBaseline(
        currentSamples,
        adaptiveMultiplier,
        baselineStartedAt,
        warmupComplete,
      ),
    [
      adaptiveMultiplier,
      baselineStartedAt,
      currentSamples,
      revision,
      warmupComplete,
    ],
  );

  useEffect(() => {
    if (!ready || warmupComplete || !activeSymbol || !currentSamples.length) {
      return;
    }
    const timer = window.setInterval(() => {
      setRevision((value) => value + 1);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [activeSymbol, currentSamples.length, ready, warmupComplete]);

  const heavyLevels = useMemo(
    () => {
      if (
        !ready ||
        !validPrice(currentPrice) ||
        (!baseline.warmedUp && !minimumSizeUsdBySide)
      ) {
        return [];
      }
      const visibleLevels = observedLevels.filter((level) => {
        if (!isValidPoiLevel(level)) return false;
        const y = priceToY?.(level.price);
        return typeof y === "number" && Number.isFinite(y);
      });
      return selectHeavyPoiLevels(
        activeSymbol,
        currentPrice,
        visibleLevels,
        baseline,
        tickSize,
        maxLevelsPerSide,
        safeTolerancePct,
        safeOuterDistancePct,
        minimumSizeUsdBySide,
      );
    },
    [
      activeSymbol,
      baseline,
      chartHeight,
      chartWidth,
      currentPrice,
      maxLevelsPerSide,
      minimumSizeUsdBySide,
      observedLevels,
      priceToY,
      ready,
      safeTolerancePct,
      safeOuterDistancePct,
      tickSize,
    ],
  );
  const displayedLevels = badgesEnabled ? heavyLevels : [];

  useEffect(() => {
    if (!voiceEnabled || typeof window === "undefined" || !window.speechSynthesis) {
      enqueueSpeechRef.current = () => false;
      return;
    }

    const synthesis = window.speechSynthesis;
    const queue: string[] = [];
    let speaking = false;
    let disposed = false;

    const speakNext = () => {
      if (disposed || speaking || !queue.length) return;
      const text = queue.shift();
      if (!text) return;

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "hi-IN";
      utterance.rate = 1;
      utterance.volume = 1;
      const voice = chooseHindiVoice(synthesis.getVoices());
      if (voice) utterance.voice = voice;
      speaking = true;

      const finish = () => {
        speaking = false;
        speakNext();
      };
      utterance.onend = finish;
      utterance.onerror = finish;
      synthesis.speak(utterance);
    };

    enqueueSpeechRef.current = (text) => {
      if (disposed) return false;
      queue.push(text);
      speakNext();
      return true;
    };

    return () => {
      disposed = true;
      queue.length = 0;
      enqueueSpeechRef.current = () => false;
      synthesis.cancel();
    };
  }, [activeSymbol, voiceEnabled]);

  useEffect(() => {
    const currentDisplayed = new Map(
      displayedLevels.map((level) => [level.key, level]),
    );
    if (!activeSymbol || !validPrice(currentPrice)) {
      previousDisplayedRef.current = {
        symbol: activeSymbol,
        levels: currentDisplayed,
      };
      return;
    }

    const previous = previousPriceRef.current;
    previousPriceRef.current = { symbol: activeSymbol, price: currentPrice };

    const previousDisplayed = previousDisplayedRef.current;
    const displayedAtPreviousPrice =
      previousDisplayed?.symbol === activeSymbol
        ? previousDisplayed.levels
        : new Map<string, PoiHeavyLimitLevel>();
    const levelsToCheck = new Map(currentDisplayed);
    for (const [key, level] of displayedAtPreviousPrice) {
      if (!levelsToCheck.has(key)) levelsToCheck.set(key, level);
    }

    if (
      !ready ||
      !previous ||
      previous.symbol !== activeSymbol ||
      previous.price === currentPrice
    ) {
      previousDisplayedRef.current = {
        symbol: activeSymbol,
        levels: currentDisplayed,
      };
      return;
    }

    const now = Date.now();
    for (const state of hitStatesRef.current.values()) {
      const resetDistance = Math.max(
        tickSize != null && Number.isFinite(tickSize) && tickSize > 0
          ? tickSize * 2
          : 0,
        state.price * safeRearmDistancePct,
      );
      if (!state.armed && Math.abs(currentPrice - state.price) > resetDistance) {
        state.armed = true;
      }
    }

    if (!voiceEnabled || !badgesEnabled || !levelsToCheck.size) {
      previousDisplayedRef.current = {
        symbol: activeSymbol,
        levels: currentDisplayed,
      };
      return;
    }

    for (const level of levelsToCheck.values()) {
      const state =
        hitStatesRef.current.get(level.key) ??
        { armed: true, lastFiredAt: 0, price: level.price };
      state.price = level.price;
      const tolerance = Math.max(
        tickSize != null && Number.isFinite(tickSize) && tickSize > 0
          ? tickSize
          : 0,
        level.price * safeTolerancePct,
      );
      const entered = didPriceEnterPoi(
        previous.price,
        currentPrice,
        level.price,
        tolerance,
      );

      if (
        state.armed &&
        entered &&
        now - state.lastFiredAt >= safeCooldownMs
      ) {
        const speechAccepted = enqueueSpeechRef.current(
          createPoiHitSpeech({
            symbol: activeSymbol,
            side: level.side,
            price: level.price,
            sizeUsd: level.sizeUsd,
            timeframe: level.timeframe,
            timestamp: now,
          }),
        );
        if (speechAccepted) {
          state.armed = false;
          state.lastFiredAt = now;
        }
      }
      hitStatesRef.current.set(level.key, state);
    }

    if (hitStatesRef.current.size > 1_000) {
      const oldestKeys = [...hitStatesRef.current.keys()].slice(
        0,
        hitStatesRef.current.size - 1_000,
      );
      for (const key of oldestKeys) hitStatesRef.current.delete(key);
    }
    previousDisplayedRef.current = {
      symbol: activeSymbol,
      levels: currentDisplayed,
    };
  }, [
    activeSymbol,
    badgesEnabled,
    currentPrice,
    displayedLevels,
    ready,
    safeCooldownMs,
    safeRearmDistancePct,
    safeTolerancePct,
    tickSize,
    voiceEnabled,
  ]);

  const resetBaseline = useCallback(() => {
    if (!activeSymbol) return;
    symbolRef.current = activeSymbol;
    baselineStartedAtRef.current = Date.now();
    samplesRef.current = [];
    sampleSignatureRef.current = "";
    hitStatesRef.current.clear();
    previousDisplayedRef.current = null;
    previousPriceRef.current =
      validPrice(currentPrice) && ready
        ? { symbol: activeSymbol, price: currentPrice }
        : null;
    if (ready) {
      const samples = getPoiBaselineSamples(observedLevels);
      samplesRef.current = samples.slice(-safeMaximumSamples);
      sampleSignatureRef.current = snapshotSignature;
    }
    setRevision((value) => value + 1);
  }, [
    activeSymbol,
    currentPrice,
    observedLevels,
    ready,
    safeMaximumSamples,
    snapshotSignature,
  ]);

  return {
    badges: displayedLevels,
    baseline,
    badgesEnabled,
    voiceEnabled,
    setBadgesEnabled,
    setVoiceEnabled,
    resetBaseline,
  };
}
