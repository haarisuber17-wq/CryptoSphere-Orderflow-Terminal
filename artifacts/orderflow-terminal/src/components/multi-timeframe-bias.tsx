import { RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BIAS_TIMEFRAMES,
  type BiasRow,
  type BiasTimeframe,
} from "@/hooks/use-perpetual-bias";

const ROW_HEIGHT = 28;
const VIEWPORT_HEIGHT = 416;
const OVERSCAN_ROWS = 8;
const FILTERS = ["ALL", "LONG", "SHORT", "NEUTRAL"] as const;

type BiasFilter = (typeof FILTERS)[number];
type TimeframeFilter = BiasTimeframe | "ALL";

export default function MultiTimeframeBias({
  symbol,
  symbolOptions,
  onSelectSymbol,
  rows,
  refresh,
  isRefreshing,
  error,
}: {
  symbol: string;
  symbolOptions: string[];
  onSelectSymbol: (symbol: string) => void;
  rows: BiasRow[];
  refresh: () => void;
  isRefreshing: boolean;
  error: string | null;
}) {
  const [filter, setFilter] = useState<BiasFilter>("ALL");
  const [timeframeFilter, setTimeframeFilter] = useState<TimeframeFilter>("ALL");
  const [searchText, setSearchText] = useState(symbol);
  const [scrollTop, setScrollTop] = useState(0);
  const viewportRef = useRef<HTMLDivElement>(null);
  const filteredRows = useMemo(() => {
    return rows.filter((row) => {
      const directionMatches =
        filter === "ALL" ||
        (filter === "LONG" && row.direction === "BULLISH") ||
        (filter === "SHORT" && row.direction === "BEARISH") ||
        (filter === "NEUTRAL" && row.direction === "NEUTRAL");
      const timeframeMatches =
        timeframeFilter === "ALL" || row.timeframe === timeframeFilter;
      return directionMatches && timeframeMatches;
    });
  }, [filter, rows, timeframeFilter]);
  const windowed = useMemo(() => {
    const first = Math.max(
      0,
      Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS,
    );
    const visible = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + OVERSCAN_ROWS * 2;
    return { first, rows: filteredRows.slice(first, first + visible) };
  }, [filteredRows, scrollTop]);

  useEffect(() => {
    viewportRef.current?.scrollTo(0, 0);
    setScrollTop(0);
  }, [filter, timeframeFilter]);

  useEffect(() => {
    setSearchText(symbol);
  }, [symbol]);

  return (
    <section
      className="bias-view"
      aria-label={`${symbol} multi-timeframe bias`}
    >
      <div className="bias-controls">
        <div className="bias-control-main">
          <div
            className="bias-filters"
            role="group"
            aria-label="Filter by bias direction"
          >
            {FILTERS.map((item) => (
              <button
                key={item}
                type="button"
                className={filter === item ? `active ${item.toLowerCase()}` : ""}
                aria-pressed={filter === item}
                onClick={() => setFilter(item)}
              >
                {item}
              </button>
            ))}
          </div>
          <span className="bias-local-mode">BROWSER · {symbol} ONLY</span>
          <div className="bias-actions">
            <label className="bias-search">
              <Search size={12} aria-hidden="true" />
              <input
                type="search"
                list="bias-symbol-options"
                value={searchText}
                onChange={(event) => {
                  const nextSymbol = event.currentTarget.value.toUpperCase();
                  setSearchText(nextSymbol);
                  if (symbolOptions.includes(nextSymbol)) {
                    onSelectSymbol(nextSymbol);
                  }
                }}
                placeholder="Search pair"
                aria-label="Search a perpetual pair for bias"
              />
              <datalist id="bias-symbol-options">
                {symbolOptions.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </label>
            <button
              type="button"
              className={`bias-refresh${isRefreshing ? " is-refreshing" : ""}`}
              onClick={() => void refresh()}
              disabled={isRefreshing}
              aria-label="Refresh bias data"
              aria-busy={isRefreshing}
              title={isRefreshing ? "Refreshing bias data…" : "Refresh bias data"}
              data-testid="bias-refresh"
            >
              <RefreshCw size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div
          className="bias-timeframe-filters"
          role="group"
          aria-label="Filter bias by timeframe"
        >
          <button
            type="button"
            className={timeframeFilter === "ALL" ? "active" : ""}
            aria-pressed={timeframeFilter === "ALL"}
            onClick={() => setTimeframeFilter("ALL")}
          >
            ALL TF
          </button>
          {BIAS_TIMEFRAMES.map((timeframe) => (
            <button
              key={timeframe}
              type="button"
              className={timeframeFilter === timeframe ? "active" : ""}
              aria-pressed={timeframeFilter === timeframe}
              onClick={() => setTimeframeFilter(timeframe)}
            >
              {timeframe}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <div className="bias-error" role="alert">
          {error}
        </div>
      )}
      <div
        className="bias-table"
        role="table"
        aria-label="Multi-timeframe bias rows"
      >
        <div className="bias-row bias-heading" role="row">
          <span role="columnheader">SYMBOL</span>
          <span role="columnheader">TIMEFRAME</span>
          <span role="columnheader">BIAS</span>
        </div>
        <div
          className="bias-viewport"
          ref={viewportRef}
          style={{ height: VIEWPORT_HEIGHT }}
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          role="rowgroup"
        >
          <div
            className="bias-rows"
            style={{
              height: Math.max(ROW_HEIGHT, filteredRows.length * ROW_HEIGHT),
            }}
          >
            {filteredRows.length === 0 && (
              <div className="bias-empty" role="status">
                {rows.length === 0
                  ? "Waiting for bias data…"
                  : "No markets match the selected filters."}
              </div>
            )}
            {windowed.rows.map((row, index) => (
              <div
                className="bias-row"
                key={`${row.symbol}:${row.timeframe}`}
                role="row"
                style={{
                  transform: `translateY(${(windowed.first + index) * ROW_HEIGHT}px)`,
                }}
              >
                <span role="cell">{row.symbol}</span>
                <span role="cell">{row.timeframe}</span>
                <span
                  className={`bias-direction ${row.direction.toLowerCase()}`}
                  role="cell"
                >
                  {row.direction}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
