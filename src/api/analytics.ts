/**
 * Analytics API
 *
 * Scanner-based extensions that reuse the existing TradingViewClient and the
 * column "|timeframe" suffix convention already used by the TA module.
 * No new dependencies, no new hosts — every method posts to scanner.tradingview.com.
 *
 * Powers: get_indicators, check_condition, scan_watchlist, market_breadth,
 *         relative_strength, earnings_calendar.
 */

import type { TradingViewClient } from "./client.js";
import type { ScreenerRequest, Filter } from "./types.js";
import type { Cache } from "../utils/cache.js";
import type { RateLimiter } from "../utils/rateLimit.js";

// ---- Timeframes (mirror api/ta.ts) ---------------------------------------
export type Timeframe =
  | "1" | "3" | "5" | "15" | "30" | "45" | "60" | "120" | "180" | "240"
  | "1D" | "1W" | "1M";
export const VALID_TIMEFRAMES: Timeframe[] = [
  "1", "3", "5", "15", "30", "45", "60", "120", "180", "240", "1D", "1W", "1M",
];

// ---- Indicator presets ----------------------------------------------------
// Curated TradingView scanner column groups. Custom columns always allowed.
export const INDICATOR_SETS: Record<string, string[]> = {
  price: ["close", "change", "volume", "VWAP", "gap"],
  oscillators: [
    "RSI", "RSI7", "Stoch.K", "Stoch.D", "CCI20", "ADX", "ADX+DI", "ADX-DI",
    "AO", "Mom", "MACD.macd", "MACD.signal", "W.R", "BBPower", "UO",
  ],
  moving_averages: [
    "EMA10", "EMA20", "EMA50", "EMA100", "EMA200",
    "SMA10", "SMA20", "SMA50", "SMA100", "SMA200", "HullMA9", "VWMA",
  ],
  volatility: ["ATR", "BB.upper", "BB.lower", "Volatility.D", "Volatility.W", "Volatility.M"],
};
// "all" = union of every set above
INDICATOR_SETS.all = Array.from(
  new Set(Object.values(INDICATOR_SETS).flat())
);

const NUMERIC_OPERATORS = ["greater", "less", "greater_or_equal", "less_or_equal", "equal", "not_equal"] as const;
type NumericOperator = (typeof NUMERIC_OPERATORS)[number];

function suffix(field: string, tf?: Timeframe): string {
  // Daily/base columns need no suffix; any other timeframe uses TradingView's "|tf".
  if (!tf || tf === "1D") return field;
  return `${field}|${tf}`;
}

function num(v: any): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}

function rowToObject(symbol: string, columns: string[], d: (number | string | null)[]) {
  const o: Record<string, any> = { symbol };
  columns.forEach((c, i) => { o[c] = d[i]; });
  return o;
}

export class AnalyticsClient {
  constructor(
    private client: TradingViewClient,
    private cache: Cache,
    private rateLimiter: RateLimiter
  ) {}

  private cached<T>(key: string): T | null { return this.cache.get(key); }
  private store<T>(key: string, v: T): T { this.cache.set(key, v); return v; }

  /** Fetch a set of column values for explicit tickers (symbols.tickers pattern). */
  private async fetchColumns(symbols: string[], columns: string[]) {
    const request: ScreenerRequest = {
      filter: [],
      columns,
      sort: { sortBy: "name", sortOrder: "asc" },
      range: [0, symbols.length],
      options: { lang: "en" },
      symbols: { query: { types: [] }, tickers: symbols },
    };
    await this.rateLimiter.acquire();
    return this.client.scanStocks(request);
  }

  // ---- get_indicators -----------------------------------------------------
  async getIndicators(input: {
    symbols: string[];
    indicators?: string[]; // explicit columns OR set names (price|oscillators|moving_averages|volatility|all)
    timeframe?: Timeframe;
  }) {
    const { symbols, indicators = ["price", "oscillators"], timeframe = "1D" } = input;
    if (!symbols?.length) throw new Error("At least one symbol is required");
    if (symbols.length > 50) throw new Error("Maximum 50 symbols allowed");
    if (!VALID_TIMEFRAMES.includes(timeframe)) {
      throw new Error(`Invalid timeframe '${timeframe}'. Valid: ${VALID_TIMEFRAMES.join(", ")}`);
    }

    // Resolve set names into concrete columns; pass through anything unknown as a raw column.
    const resolved: string[] = [];
    for (const tok of indicators) {
      if (INDICATOR_SETS[tok]) resolved.push(...INDICATOR_SETS[tok]);
      else resolved.push(tok);
    }
    const fields = Array.from(new Set(resolved));
    const cacheKey = JSON.stringify({ t: "indicators", symbols: [...symbols].sort(), fields, timeframe });
    const hit = this.cached<any>(cacheKey);
    if (hit) return hit;

    const columns = ["name", ...fields.map((f) => suffix(f, timeframe))];
    const resp = await this.fetchColumns(symbols, columns);

    const result = {
      timeframe,
      fields,
      symbols: resp.data.map((item) => {
        const values: Record<string, number | string | null> = {};
        fields.forEach((f, i) => { values[f] = item.d[i + 1] ?? null; }); // +1 to skip "name"
        return { symbol: item.s, values };
      }),
    };
    return this.store(cacheKey, result);
  }

  // ---- check_condition ----------------------------------------------------
  async checkCondition(input: {
    symbol: string;
    field: string;
    operator: NumericOperator;
    value: number;
    timeframe?: Timeframe;
  }) {
    const { symbol, field, operator, value, timeframe = "1D" } = input;
    if (!symbol) throw new Error("symbol is required");
    if (!(NUMERIC_OPERATORS as readonly string[]).includes(operator)) {
      throw new Error(`Unsupported operator '${operator}'. Supported: ${NUMERIC_OPERATORS.join(", ")}. ` +
        `For crossovers or set membership use screen_stocks filters.`);
    }
    if (!VALID_TIMEFRAMES.includes(timeframe)) {
      throw new Error(`Invalid timeframe '${timeframe}'. Valid: ${VALID_TIMEFRAMES.join(", ")}`);
    }

    const col = suffix(field, timeframe);
    const resp = await this.fetchColumns([symbol], ["name", col]);
    if (!resp.data.length) {
      return { symbol, field, timeframe, triggered: false, actual: null, error: "symbol not found or no data" };
    }
    const actual = num(resp.data[0].d[1]);
    let triggered = false;
    if (actual !== null) {
      switch (operator) {
        case "greater": triggered = actual > value; break;
        case "less": triggered = actual < value; break;
        case "greater_or_equal": triggered = actual >= value; break;
        case "less_or_equal": triggered = actual <= value; break;
        case "equal": triggered = actual === value; break;
        case "not_equal": triggered = actual !== value; break;
      }
    }
    return { symbol, field, timeframe, operator, threshold: value, actual, triggered, checked_at: new Date().toISOString() };
  }

  // ---- scan_watchlist -----------------------------------------------------
  async scanWatchlist(input: {
    symbols: string[];
    columns?: string[];
    ta_timeframe?: Timeframe;
  }) {
    const { symbols, ta_timeframe = "1D" } = input;
    if (!symbols?.length) throw new Error("At least one symbol is required");
    if (symbols.length > 100) throw new Error("Maximum 100 symbols allowed");
    if (!VALID_TIMEFRAMES.includes(ta_timeframe)) {
      throw new Error(`Invalid ta_timeframe '${ta_timeframe}'. Valid: ${VALID_TIMEFRAMES.join(", ")}`);
    }

    const base = input.columns ?? [
      "close", "change", "volume", "RSI", "ATR", "VWAP", "SMA50", "SMA200",
    ];
    const taCol = suffix("Recommend.All", ta_timeframe);
    const columns = Array.from(new Set(["name", ...base, taCol]));
    const cacheKey = JSON.stringify({ t: "watchlist", symbols: [...symbols].sort(), columns });
    const hit = this.cached<any>(cacheKey);
    if (hit) return hit;

    const resp = await this.fetchColumns(symbols, columns);
    const rows = resp.data.map((item) => {
      const row = rowToObject(item.s, columns, item.d);
      const score = num(row[taCol]);
      row.ta_signal =
        score === null ? "n/a"
        : score <= -0.5 ? "strong_sell" : score <= -0.1 ? "sell"
        : score < 0.1 ? "neutral" : score < 0.5 ? "buy" : "strong_buy";
      delete row["name"];
      return row;
    });
    return this.store(cacheKey, { count: rows.length, ta_timeframe, rows });
  }

  // ---- market_breadth -----------------------------------------------------
  async marketBreadth(input: { market?: string; universe?: number; }) {
    const market = input.market ?? "america";
    const universe = Math.min(Math.max(input.universe ?? 500, 50), 2000);
    const cacheKey = JSON.stringify({ t: "breadth", market, universe });
    const hit = this.cached<any>(cacheKey);
    if (hit) return hit;

    const columns = ["name", "sector", "close", "change", "SMA50", "SMA200", "volume"];
    const request: ScreenerRequest = {
      filter: [{ left: "is_primary", operation: "equal", right: true }],
      columns,
      sort: { sortBy: "market_cap_basic", sortOrder: "desc" },
      range: [0, universe],
      options: { lang: "en" },
      symbols: { query: { types: [] }, tickers: [] },
      markets: [market],
    };
    await this.rateLimiter.acquire();
    const resp = await this.client.scanStocks(request);

    let adv = 0, dec = 0, unch = 0, aboveSma50 = 0, aboveSma200 = 0, changeSum = 0, counted = 0;
    const sectors: Record<string, { count: number; changeSum: number; aboveSma50: number }> = {};

    for (const item of resp.data) {
      const o = rowToObject(item.s, columns, item.d);
      const change = num(o.change);
      const close = num(o.close);
      const sma50 = num(o.SMA50);
      const sma200 = num(o.SMA200);
      const sector = (o.sector as string) || "Unknown";
      if (change === null) continue;
      counted++;
      changeSum += change;
      if (change > 0.0001) adv++; else if (change < -0.0001) dec++; else unch++;
      if (close !== null && sma50 !== null && close > sma50) aboveSma50++;
      if (close !== null && sma200 !== null && close > sma200) aboveSma200++;
      const s = (sectors[sector] ??= { count: 0, changeSum: 0, aboveSma50: 0 });
      s.count++; s.changeSum += change;
      if (close !== null && sma50 !== null && close > sma50) s.aboveSma50++;
    }

    const pct = (n: number) => (counted ? Math.round((n / counted) * 1000) / 10 : 0);
    const sectorRotation = Object.entries(sectors)
      .map(([sector, s]) => ({
        sector,
        count: s.count,
        avg_change_pct: Math.round((s.changeSum / s.count) * 100) / 100,
        pct_above_sma50: Math.round((s.aboveSma50 / s.count) * 1000) / 10,
      }))
      .sort((a, b) => b.avg_change_pct - a.avg_change_pct);

    const result = {
      market,
      sampled: counted,
      advancers: adv, decliners: dec, unchanged: unch,
      advance_decline_ratio: dec ? Math.round((adv / dec) * 100) / 100 : null,
      pct_advancing: pct(adv),
      pct_above_sma50: pct(aboveSma50),
      pct_above_sma200: pct(aboveSma200),
      avg_change_pct: counted ? Math.round((changeSum / counted) * 100) / 100 : 0,
      sector_rotation: sectorRotation,
    };
    return this.store(cacheKey, result);
  }

  // ---- relative_strength --------------------------------------------------
  async relativeStrength(input: { symbols: string[]; benchmark?: string; }) {
    const { symbols } = input;
    const benchmark = input.benchmark ?? "SP:SPX";
    if (!symbols?.length) throw new Error("At least one symbol is required");
    if (symbols.length > 50) throw new Error("Maximum 50 symbols allowed");

    const horizons = ["Perf.W", "Perf.1M", "Perf.3M", "Perf.6M", "Perf.Y", "Perf.YTD"];
    const columns = ["name", ...horizons];
    const all = Array.from(new Set([benchmark, ...symbols]));
    const resp = await this.fetchColumns(all, columns);

    const bySymbol: Record<string, Record<string, number | null>> = {};
    for (const item of resp.data) {
      const vals: Record<string, number | null> = {};
      horizons.forEach((h, i) => { vals[h] = num(item.d[i + 1]); });
      bySymbol[item.s] = vals;
    }
    const bench = bySymbol[benchmark] ?? {};

    const rows = symbols.map((sym) => {
      const v = bySymbol[sym] ?? {};
      const rs: Record<string, number | null> = {};
      let sum = 0, n = 0;
      for (const h of horizons) {
        const a = v[h], b = bench[h];
        if (a !== null && a !== undefined && b !== null && b !== undefined) {
          const diff = Math.round((a - b) * 100) / 100;
          rs[h] = diff; sum += diff; n++;
        } else rs[h] = null;
      }
      return { symbol: sym, rs_vs_benchmark: rs, rs_score: n ? Math.round((sum / n) * 100) / 100 : null };
    });
    rows.sort((a, b) => (b.rs_score ?? -Infinity) - (a.rs_score ?? -Infinity));
    return { benchmark, horizons, ranked: rows };
  }

  // ---- earnings_calendar --------------------------------------------------
  async earningsCalendar(input: {
    symbols?: string[];
    market?: string;
    within_days?: number;
  }) {
    const dateCol = "earnings_release_next_trading_date_fq";
    const columns = ["name", dateCol, "earnings_release_next_date", "market_cap_basic"];
    const toDays = (epochSec: number | null) => {
      if (epochSec === null) return null;
      const ms = epochSec * 1000;
      return Math.round((ms - Date.now()) / 86400000);
    };
    const iso = (epochSec: number | null) =>
      epochSec === null ? null : new Date(epochSec * 1000).toISOString().slice(0, 10);

    if (input.symbols?.length) {
      if (input.symbols.length > 100) throw new Error("Maximum 100 symbols allowed");
      const resp = await this.fetchColumns(input.symbols, columns);
      const rows = resp.data.map((item) => {
        const next = num(item.d[1]) ?? num(item.d[2]);
        return { symbol: item.s, next_earnings: iso(next), days_until: toDays(next) };
      }).sort((a, b) => (a.days_until ?? 1e9) - (b.days_until ?? 1e9));
      return { mode: "symbols", count: rows.length, rows };
    }

    // Screen mode: upcoming earnings within N days across a market.
    const market = input.market ?? "america";
    const withinDays = Math.min(Math.max(input.within_days ?? 7, 1), 90);
    const now = Math.floor(Date.now() / 1000);
    const until = now + withinDays * 86400;
    const filter: Filter[] = [
      { left: "is_primary", operation: "equal", right: true },
      { left: dateCol, operation: "in_range", right: [now, until] },
    ];
    const request: ScreenerRequest = {
      filter,
      columns,
      sort: { sortBy: dateCol, sortOrder: "asc" },
      range: [0, 100],
      options: { lang: "en" },
      symbols: { query: { types: [] }, tickers: [] },
      markets: [market],
    };
    await this.rateLimiter.acquire();
    const resp = await this.client.scanStocks(request);
    const rows = resp.data.map((item) => {
      const next = num(item.d[1]) ?? num(item.d[2]);
      return { symbol: item.s, next_earnings: iso(next), days_until: toDays(next) };
    });
    return { mode: "screen", market, within_days: withinDays, count: rows.length, rows };
  }
}
