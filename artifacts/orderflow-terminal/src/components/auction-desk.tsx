import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Clock3,
  Gavel,
  Radio,
  Sparkles,
  Target,
  Zap,
} from "lucide-react";
import type { Candle, MarketStatus } from "@/hooks/use-binance-market";

type AuctionDeskProps = {
  symbol: string;
  price: number | null;
  candles: Candle[];
  status: MarketStatus;
};

type ProfileRow = {
  price: number;
  buyVolume: number;
  sellVolume: number;
  volume: number;
};

type LocalBid = {
  id: number;
  price: number;
  time: string;
};

const sampleProfileWeights = [
  0.17, 0.24, 0.32, 0.45, 0.58, 0.74, 0.91, 1, 0.86, 0.71, 0.57, 0.43,
  0.34, 0.26, 0.19,
];

function formatPrice(value: number | null, digits = 2) {
  return value == null || !Number.isFinite(value)
    ? "—"
    : value.toLocaleString("en-US", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
}

function compactVolume(value: number) {
  return value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(2)}M`
    : value >= 1_000
      ? `${(value / 1_000).toFixed(1)}K`
      : value.toFixed(0);
}

function buildProfile(candles: Candle[], referencePrice: number | null) {
  const recent = candles.slice(-72);
  if (recent.length < 3) {
    const anchor = referencePrice ?? 0;
    const step = anchor > 0 ? anchor * 0.00018 : 0;
    const rows = sampleProfileWeights.map((weight, index) => ({
      price: anchor > 0 ? anchor + (7 - index) * step : 0,
      buyVolume: weight * (index % 3 === 0 ? 0.42 : 0.58),
      sellVolume: weight * (index % 3 === 0 ? 0.58 : 0.42),
      volume: weight,
    }));
    const pocIndex = 7;
    return {
      rows,
      poc: anchor > 0 ? rows[pocIndex]!.price : null,
      vah: anchor > 0 ? rows[3]!.price : null,
      val: anchor > 0 ? rows[11]!.price : null,
      totalVolume: 0,
      delta: 0,
      isSample: true,
    };
  }

  const low = Math.min(...recent.map((candle) => candle.low));
  const high = Math.max(...recent.map((candle) => candle.high));
  const step = (high - low) / 15 || Math.max(referencePrice ?? 1, 1) * 0.00001;
  const rows: ProfileRow[] = Array.from({ length: 15 }, (_, index) => ({
    price: low + step * (index + 0.5),
    buyVolume: 0,
    sellVolume: 0,
    volume: 0,
  }));

  for (const candle of recent) {
    const typicalPrice = (candle.high + candle.low + candle.close) / 3;
    const index = Math.max(
      0,
      Math.min(rows.length - 1, Math.floor((typicalPrice - low) / step)),
    );
    rows[index]!.buyVolume += candle.buyVolume;
    rows[index]!.sellVolume += candle.sellVolume;
    rows[index]!.volume += candle.volume;
  }

  const pocIndex = rows.reduce(
    (bestIndex, row, index) =>
      row.volume > rows[bestIndex]!.volume ? index : bestIndex,
    0,
  );
  const totalVolume = rows.reduce((sum, row) => sum + row.volume, 0);
  let valueAreaVolume = rows[pocIndex]!.volume;
  let lowerIndex = pocIndex;
  let upperIndex = pocIndex;
  while (valueAreaVolume < totalVolume * 0.7) {
    const lowerVolume = rows[lowerIndex - 1]?.volume ?? -1;
    const upperVolume = rows[upperIndex + 1]?.volume ?? -1;
    if (lowerVolume < 0 && upperVolume < 0) break;
    if (upperVolume > lowerVolume) {
      upperIndex += 1;
      valueAreaVolume += rows[upperIndex]!.volume;
    } else {
      lowerIndex -= 1;
      valueAreaVolume += rows[lowerIndex]!.volume;
    }
  }
  const buyVolume = rows.reduce((sum, row) => sum + row.buyVolume, 0);
  const sellVolume = rows.reduce((sum, row) => sum + row.sellVolume, 0);

  return {
    rows,
    poc: rows[pocIndex]!.price,
    vah: rows[upperIndex]!.price,
    val: rows[lowerIndex]!.price,
    totalVolume,
    delta: buyVolume - sellVolume,
    isSample: false,
  };
}

function MarketAuction({
  symbol,
  price,
  candles,
  status,
}: AuctionDeskProps) {
  const referencePrice = price ?? candles[candles.length - 1]?.close ?? null;
  const profile = useMemo(
    () => buildProfile(candles, referencePrice),
    [candles, referencePrice],
  );
  const maxSideVolume = Math.max(
    1,
    ...profile.rows.flatMap((row) => [row.buyVolume, row.sellVolume]),
  );
  const buyVolume = candles
    .slice(-72)
    .reduce((sum, candle) => sum + candle.buyVolume, 0);
  const sellVolume = candles
    .slice(-72)
    .reduce((sum, candle) => sum + candle.sellVolume, 0);
  const totalFlow = buyVolume + sellVolume;
  const buyShare = totalFlow > 0 ? (buyVolume / totalFlow) * 100 : 50;
  const deltaPercent =
    totalFlow > 0 ? ((buyVolume - sellVolume) / totalFlow) * 100 : 0;
  const acceptingAbove =
    referencePrice != null && profile.vah != null && referencePrice > profile.vah;
  const acceptingBelow =
    referencePrice != null && profile.val != null && referencePrice < profile.val;
  const auctionState = acceptingAbove
    ? "ACCEPTING ABOVE VALUE"
    : acceptingBelow
      ? "TESTING LOWER VALUE"
      : "BALANCED · IN VALUE";

  return (
    <div className="auction-market-view">
      <div className="auction-metrics">
        <article className="auction-metric-card auction-metric-state">
          <span className="auction-overline">
            <Activity size={12} /> AUCTION STATE
          </span>
          <strong>{auctionState}</strong>
          <small>
            {profile.isSample
              ? "Waiting for enough market bars"
              : "Based on current price vs. value area"}
          </small>
        </article>
        <article className="auction-metric-card">
          <span className="auction-overline">
            <Target size={12} /> POINT OF CONTROL
          </span>
          <strong className="auction-price-value">
            {formatPrice(profile.poc)}
          </strong>
          <small>Highest traded candle-volume node</small>
        </article>
        <article className="auction-metric-card">
          <span className="auction-overline">
            <BarChart3 size={12} /> VALUE AREA · 70%
          </span>
          <strong className="auction-price-value">
            {formatPrice(profile.vah)} <i>—</i> {formatPrice(profile.val)}
          </strong>
          <small>VAH upper · VAL lower</small>
        </article>
        <article className="auction-metric-card auction-metric-delta">
          <span className="auction-overline">
            {profile.delta >= 0 ? (
              <ArrowUpRight size={12} />
            ) : (
              <ArrowDownRight size={12} />
            )}
            72-BAR VOLUME DELTA
          </span>
          <strong className={profile.delta >= 0 ? "auction-up" : "auction-down"}>
            {profile.isSample
              ? "—"
              : `${profile.delta >= 0 ? "+" : ""}${compactVolume(profile.delta)}`}
          </strong>
          <small>{profile.isSample ? "No candle data yet" : `${symbol} · candle-derived`}</small>
        </article>
      </div>

      <div className="auction-market-grid">
        <section className="auction-card auction-profile-card">
          <header className="auction-card-head">
            <div>
              <span className="auction-card-kicker">SESSION STRUCTURE</span>
              <h3>Volume profile</h3>
            </div>
            <span
              className={`auction-feed-tag ${status === "connected" ? "is-connected" : ""}`}
            >
              <i />
              {profile.isSample ? "SAMPLE PROFILE" : "72-BAR PROFILE"}
            </span>
          </header>
          <div className="auction-profile-legend">
            <span><i className="auction-legend-buy" /> BUY VOLUME</span>
            <span><i className="auction-legend-sell" /> SELL VOLUME</span>
            <span className="auction-profile-source">
              {profile.isSample ? "ILLUSTRATIVE · NOT LIVE DATA" : "CANDLE-VOLUME PROXY"}
            </span>
          </div>
          <div className="auction-profile-chart">
            <div className="auction-profile-axis">
              <span>PRICE</span>
              <span>SELL PRESSURE</span>
              <span>BUY PRESSURE</span>
            </div>
            <div className="auction-profile-rows">
              {[...profile.rows].reverse().map((row, index) => {
                const isPoc = row.price === profile.poc;
                const isValueArea =
                  profile.vah != null &&
                  profile.val != null &&
                  row.price >= profile.val &&
                  row.price <= profile.vah;
                return (
                  <div
                    className={`auction-profile-row${isPoc ? " is-poc" : ""}${isValueArea ? " in-value" : ""}`}
                    key={`${index}-${row.price}`}
                  >
                    <span className="auction-profile-price">
                      {profile.isSample && referencePrice == null
                        ? "—"
                        : formatPrice(row.price, 1)}
                    </span>
                    <div className="auction-profile-track">
                      <i
                        className="auction-profile-sell"
                        style={{
                          width: `${Math.max(2, (row.sellVolume / maxSideVolume) * 46)}%`,
                          opacity: 0.45 + (row.sellVolume / maxSideVolume) * 0.55,
                        }}
                      />
                      <i
                        className="auction-profile-buy"
                        style={{
                          width: `${Math.max(2, (row.buyVolume / maxSideVolume) * 46)}%`,
                          opacity: 0.45 + (row.buyVolume / maxSideVolume) * 0.55,
                        }}
                      />
                    </div>
                    <span className="auction-profile-volume">
                      {profile.isSample ? "SAMPLE" : compactVolume(row.volume)}
                    </span>
                    {isPoc && <b className="auction-poc-tag">POC</b>}
                    {row.price === profile.vah && <b className="auction-va-tag">VAH</b>}
                    {row.price === profile.val && <b className="auction-va-tag">VAL</b>}
                  </div>
                );
              })}
            </div>
            <div className="auction-profile-current">
              <span><i /> LAST TRADE</span>
              <strong>{formatPrice(referencePrice)}</strong>
            </div>
          </div>
          <footer className="auction-profile-foot">
            <span>72 BARS</span>
            <span>VAH <b>{formatPrice(profile.vah)}</b></span>
            <span>POC <b>{formatPrice(profile.poc)}</b></span>
            <span>VAL <b>{formatPrice(profile.val)}</b></span>
            <span>{profile.totalVolume ? compactVolume(profile.totalVolume) : "—"} VOL</span>
          </footer>
        </section>

        <aside className="auction-card auction-read-card">
          <header className="auction-card-head">
            <div>
              <span className="auction-card-kicker">ORDERFLOW READ</span>
              <h3>Who controls value?</h3>
            </div>
            <span className={`auction-direction ${deltaPercent >= 0 ? "is-buy" : "is-sell"}`}>
              {deltaPercent >= 0 ? "BUYERS" : "SELLERS"}
            </span>
          </header>

          <div className="auction-control-score">
            <div className="auction-control-numbers">
              <span>BUYERS <b>{Math.round(buyShare)}%</b></span>
              <span>SELLERS <b>{Math.round(100 - buyShare)}%</b></span>
            </div>
            <div
              className="auction-control-track"
              role="img"
              aria-label={`${Math.round(buyShare)} percent buy volume and ${Math.round(100 - buyShare)} percent sell volume`}
            >
              <i style={{ width: `${buyShare}%` }} />
            </div>
          </div>

          <div className="auction-readouts">
            <div>
              <span>ACCEPTANCE</span>
              <b className={acceptingAbove ? "auction-up" : "auction-neutral"}>
                {acceptingAbove
                  ? "Above value"
                  : acceptingBelow
                    ? "Below value"
                    : "Inside value"}
              </b>
            </div>
            <div>
              <span>DELTA BIAS</span>
              <b className={deltaPercent >= 0 ? "auction-up" : "auction-down"}>
                {profile.isSample
                  ? "Waiting for flow"
                  : `${deltaPercent >= 0 ? "+" : ""}${deltaPercent.toFixed(1)}%`}
              </b>
            </div>
            <div>
              <span>VALUE MAGNET</span>
              <b>{profile.isSample ? "—" : formatPrice(profile.poc)}</b>
            </div>
          </div>

          <div className="auction-thesis">
            <span className="auction-thesis-icon"><Sparkles size={14} /></span>
            <p>
              {profile.isSample
                ? "Live candle data will populate the profile and acceptance read."
                : acceptingAbove
                  ? "Price is holding above value. Watch for acceptance before treating a breakout as sustained."
                  : acceptingBelow
                    ? "Price is probing below value. Watch for responsive buying or continued acceptance lower."
                    : "Price is rotating inside value. The point of control is the current fair-value reference."}
            </p>
          </div>
          <div className="auction-read-foot">
            <span><i className="auction-pulse-dot" /> {status.toUpperCase()}</span>
            <span>ANALYTICS ONLY · NOT A TRADE SIGNAL</span>
          </div>
        </aside>
      </div>
    </div>
  );
}

function LiveBidding({ symbol, price }: Pick<AuctionDeskProps, "symbol" | "price">) {
  const [secondsLeft, setSecondsLeft] = useState(179);
  const [bidStep, setBidStep] = useState(25);
  const [localBids, setLocalBids] = useState<LocalBid[]>([]);
  const referencePrice = price != null && Number.isFinite(price) ? price : null;
  const openingBid = referencePrice == null ? null : referencePrice * 0.9995;
  const currentBid =
    localBids[0]?.price ?? openingBid;
  const bidActivity = useMemo(() => {
    if (openingBid == null) return localBids;
    const simulated = [0.72, 0.79, 0.86, 0.93].map((factor, index) => ({
      id: -(index + 1),
      price: openingBid - bidStep * (4 - index),
      time: `${String(11 + index).padStart(2, "0")}:${String(42 + index * 2).padStart(2, "0")}:${String(18 + index * 7).padStart(2, "0")}`,
    }));
    return [...localBids, ...simulated].slice(0, 5);
  }, [bidStep, localBids, openingBid]);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = window.setInterval(
      () => setSecondsLeft((remaining) => Math.max(0, remaining - 1)),
      1_000,
    );
    return () => window.clearInterval(timer);
  }, [secondsLeft]);

  const placeLocalBid = () => {
    if (currentBid == null || secondsLeft <= 0) return;
    const nextBid = currentBid + bidStep;
    const now = new Date();
    const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
    setLocalBids((current) => [
      { id: Date.now(), price: nextBid, time },
      ...current,
    ]);
  };

  const minutes = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const seconds = String(secondsLeft % 60).padStart(2, "0");

  return (
    <div className="auction-live-view">
      <div className="auction-live-grid">
        <section className="auction-card auction-live-lot">
          <div className="auction-lot-glow" aria-hidden="true" />
          <header className="auction-card-head">
            <div>
              <span className="auction-card-kicker">LOT 001 · PERPETUAL SESSION</span>
              <h3>{symbol} liquidity auction</h3>
            </div>
            <span className="auction-simulation-tag"><i /> SIMULATION</span>
          </header>
          <div className="auction-lot-stage">
            <div className="auction-lot-orb"><span>{symbol.slice(0, 3)}</span></div>
            <div className="auction-lot-copy">
              <span className="auction-lot-label">REFERENCE MARKET PRICE</span>
              <strong>{formatPrice(referencePrice)}</strong>
              <small>{symbol} · public market reference</small>
            </div>
            <div className="auction-lot-timer">
              <span><Clock3 size={12} /> ROUND CLOSES IN</span>
              <strong className={secondsLeft <= 20 ? "is-ending" : ""}>
                {minutes}:{seconds}
              </strong>
            </div>
          </div>
          <div className="auction-bid-summary">
            <div>
              <span>OPENING BID</span>
              <strong>{formatPrice(openingBid)}</strong>
            </div>
            <div className="auction-bid-current">
              <span>HIGHEST SIMULATED BID</span>
              <strong>{formatPrice(currentBid)}</strong>
            </div>
            <div>
              <span>LOCAL BIDS</span>
              <strong>{localBids.length.toString().padStart(2, "0")}</strong>
            </div>
          </div>
          <div className="auction-bid-control">
            <label htmlFor="auction-bid-step">BID INCREMENT</label>
            <div className="auction-bid-step-wrap">
              <span>$</span>
              <select
                id="auction-bid-step"
                value={bidStep}
                onChange={(event) => setBidStep(Number(event.target.value))}
                aria-label="Simulated bid increment"
              >
                {[5, 10, 25, 50, 100].map((step) => (
                  <option key={step} value={step}>{step.toFixed(2)} USDT</option>
                ))}
              </select>
            </div>
            <button
              className="auction-bid-button"
              onClick={placeLocalBid}
              disabled={openingBid == null || secondsLeft <= 0}
            >
              <Gavel size={15} />
              {secondsLeft <= 0 ? "ROUND CLOSED" : "PLACE SIMULATED BID"}
              <span>+{bidStep} USDT</span>
            </button>
          </div>
          <div className="auction-safety-note">
            <Zap size={12} />
            Demo only — bids stay in this browser. No wallet, exchange order, or funds are involved.
          </div>
        </section>

        <aside className="auction-card auction-bid-feed">
          <header className="auction-card-head">
            <div>
              <span className="auction-card-kicker">LIVE ACTIVITY</span>
              <h3>Bid stream</h3>
            </div>
            <span className="auction-stream-status"><Radio size={12} /> LOCAL DEMO</span>
          </header>
          <div className="auction-bid-feed-label">
            <span>PARTICIPANT</span><span>BID PRICE</span><span>TIME</span>
          </div>
          <div className="auction-bid-rows">
            {bidActivity.length ? (
              bidActivity.map((bid) => {
                const isYou = bid.id > 0;
                return (
                  <div
                    className={`auction-bid-row${isYou ? " is-yours" : ""}`}
                    key={bid.id}
                  >
                    <span className="auction-bid-user">
                      <i>{isYou ? "Y" : String.fromCharCode(65 + Math.abs(bid.id) % 20)}</i>
                      {isYou ? "YOU" : `TRADER-${String(Math.abs(bid.id) + 14).padStart(2, "0")}`}
                    </span>
                    <strong>{formatPrice(bid.price)}</strong>
                    <time>{bid.time}</time>
                  </div>
                );
              })
            ) : (
              <div className="auction-bid-empty">
                <Gavel size={17} />
                <span>Market reference is needed to start the demo round.</span>
              </div>
            )}
          </div>
          <div className="auction-bid-feed-foot">
            <span><i className="auction-pulse-dot" /> ACTIVITY IS SIMULATED</span>
            <span>{localBids.length} YOUR BIDS</span>
          </div>
        </aside>
      </div>
    </div>
  );
}

export default function AuctionDesk(props: AuctionDeskProps) {
  const [mode, setMode] = useState<"market" | "bidding">("market");

  return (
    <section className="auction-desk" id="auction-desk" aria-label="Auction desk">
      <header className="auction-desk-head">
        <div className="auction-title-group">
          <span className="auction-title-icon"><Gavel size={16} /></span>
          <div>
            <div className="auction-title-kicker">
              <span className="auction-pulse-dot" /> AUCTION INTELLIGENCE
              <span className="auction-title-separator">/</span> {props.symbol}
            </div>
            <h2>Auction Desk <span>Read value. Track every bid.</span></h2>
          </div>
        </div>
        <div className="auction-desk-status">
          <span className={`auction-market-status ${props.status}`}>
            <i /> {props.status === "connected" ? "MARKET FEED LIVE" : props.status.toUpperCase()}
          </span>
          <span className="auction-desk-price">{formatPrice(props.price)}</span>
        </div>
      </header>

      <div className="auction-mode-switch" role="tablist" aria-label="Auction mode">
        <button
          className={mode === "market" ? "active" : ""}
          onClick={() => setMode("market")}
          role="tab"
          aria-selected={mode === "market"}
          aria-controls="auction-market-panel"
        >
          <BarChart3 size={14} />
          MARKET AUCTION
          <small>VALUE · ACCEPTANCE · DELTA</small>
        </button>
        <button
          className={mode === "bidding" ? "active" : ""}
          onClick={() => setMode("bidding")}
          role="tab"
          aria-selected={mode === "bidding"}
          aria-controls="auction-bidding-panel"
        >
          <Gavel size={14} />
          LIVE BIDDING
          <small>LOTS · TIMER · BID STREAM</small>
        </button>
        <div className={`auction-tab-glider ${mode === "bidding" ? "to-bidding" : ""}`} />
      </div>

      <div className="auction-panel-content">
        <div
          id="auction-market-panel"
          role="tabpanel"
          hidden={mode !== "market"}
        >
          <MarketAuction {...props} />
        </div>
        <div
          id="auction-bidding-panel"
          role="tabpanel"
          hidden={mode !== "bidding"}
        >
          <LiveBidding symbol={props.symbol} price={props.price} />
        </div>
      </div>
      <footer className="auction-desk-foot">
        <span><Zap size={11} /> MARKET AUCTION PROFILE IS A CANDLE-VOLUME PROXY</span>
        <span>EDUCATIONAL VISUALIZATION · NO AUTO EXECUTION</span>
      </footer>
    </section>
  );
}
