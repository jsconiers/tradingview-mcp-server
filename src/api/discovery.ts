/**
 * Discovery API (Tier A)
 *
 * Scanner-based screening utilities. All reuse the existing TradingViewClient
 * scan endpoints — no new dependencies, no new hosts.
 *
 * Powers: premarket_movers, volume_surge, near_extremes, dividend_calendar,
 *         scan_conditions, sector_deep_dive, market_pulse.
 */

import type { TradingViewClient } from "./client.js";
import type { ScreenerRequest, Filter } from "./types.js";
import type { RateLimiter } from "../utils/rateLimit.js";

export type Timeframe =
  | "1" | "3" | "5" | "15" | "30" | "45" | "60" | "120" | "180" | "240"
  | "1D" | "1W" | "1M";
export const VALID_TIMEFRAMES: Timeframe[] = [
  "1", "3", "5", "15", "30", "45", "60", "120", "180", "240", "1D", "1W", "1M",
];

const NUMERIC_OPERATORS = ["greater", "less", "greater_or_equal", "less_or_equal", "equal", "not_equal"] as const;
type NumericOperator = (typeof NUMERIC_OPERATORS)[number];

function num(v: any): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}

function suffix(field: string, tf?: Timeframe): string {
  if (!tf || tf === "1D") return field;
  return `${field}|${tf}`;
}

function rowToObject(symbol: string, columns: string[], d: (number | string | null)[]) {
  const o: Record<string, any> = { symbol };
  columns.forEach((c, i) => { o[c] = d[i]; });
  return o;
}

function round(n: number, p = 2): number {
  const f = Math.pow(10, p);
  return Math.round(n * f) / f;
}

function compare(actual: number, op: NumericOperator, value: number): boolean {
  switch (op) {
    case "greater": return actual > value;
    case "less": return actual < value;
    case "greater_or_equal": return actual >= value;
    case "less_or_equal": return actual <= value;
    case "equal": return actual === value;
    case "not_equal": return actual !== value;
  }
}

export class DiscoveryClient {
  constructor(
    private client: TradingViewClient,
    private rateLimiter: RateLimiter
  ) {}

  private async scanMarket(market: string, filter: Filter[], columns: string[], sortBy: string, sortOrder: "asc" | "desc", limit: number) {
    const request: ScreenerRequest = {
      filter,
      columns,
      sort: { sortBy, sortOrder },
      range: [0, limit],
      options: { lang: "en" },
      symbols: { query: { types: [] }, tickers: [] },
      markets: [market],
    };
    await this.rateLimiter.acquire();
    return this.client.scanStocks(request);
  }

  private async fetchTickers(symbols: string[], columns: string[]) {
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

  // ---- premarket_movers (time-gated 4:00-9:30 ET) -------------------------
  async premarketMovers(input: { market?: string; direction?: "up" | "down"; min_change?: number; min_price?: number; min_avg_volume?: number; limit?: number; }) {
    const market = input.market ?? "america";
    const direction = input.direction ?? "up";
    const minChange = input.min_change ?? 2;
    const minPrice = input.min_price ?? 5;
    const minAvgVol = input.min_avg_volume ?? 500000;
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);

    const columns = ["name", "close", "change", "premarket_change", "premarket_close", "premarket_volume", "gap", "relative_volume_10d_calc"];
    const filter: Filter[] = [
      { left: "is_primary", operation: "equal", right: true },
      direction === "up"
        ? { left: "premarket_change", operation: "greater", right: minChange }
        : { left: "premarket_change", operation: "less", right: -minChange },
    ];
    if (minPrice > 0) filter.push({ left: "close", operation: "egreater", right: minPrice });
    if (minAvgVol > 0) filter.push({ left: "average_volume_10d_calc", operation: "egreater", right: minAvgVol });
    const resp = await this.scanMarket(market, filter, columns, "premarket_change", direction === "up" ? "desc" : "asc", limit);
    const rows = resp.data.map((item) => {
      const o = rowToObject(item.s, columns, item.d);
      delete o["name"];
      return o;
    });
    return { market, direction, min_change: minChange, count: rows.length, note: "Premarket fields are only populated 4:00-9:30 ET.", rows };
  }

  // ---- volume_surge -------------------------------------------------------
  async volumeSurge(input: { market?: string; min_rel_volume?: number; min_price?: number; min_avg_volume?: number; limit?: number; }) {
    const market = input.market ?? "america";
    const minRel = input.min_rel_volume ?? 2;
    const minPrice = input.min_price ?? 5;
    const minAvgVol = input.min_avg_volume ?? 500000;
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);

    const columns = ["name", "close", "change", "volume", "relative_volume_10d_calc", "average_volume_10d_calc", "market_cap_basic"];
    const filter: Filter[] = [
      { left: "is_primary", operation: "equal", right: true },
      { left: "relative_volume_10d_calc", operation: "egreater", right: minRel },
    ];
    if (minPrice > 0) filter.push({ left: "close", operation: "egreater", right: minPrice });
    if (minAvgVol > 0) filter.push({ left: "average_volume_10d_calc", operation: "egreater", right: minAvgVol });
    const resp = await this.scanMarket(market, filter, columns, "relative_volume_10d_calc", "desc", limit);
    const rows = resp.data.map((item) => {
      const o = rowToObject(item.s, columns, item.d);
      delete o["name"];
      return o;
    });
    return { market, min_rel_volume: minRel, count: rows.length, rows };
  }

  // ---- near_extremes ------------------------------------------------------
  async nearExtremes(input: { market?: string; direction?: "high" | "low"; basis?: "52w" | "all"; within_pct?: number; universe?: number; limit?: number; }) {
    const market = input.market ?? "america";
    const direction = input.direction ?? "high";
    const basis = input.basis ?? "52w";
    const withinPct = input.within_pct ?? 2;
    const universe = Math.min(Math.max(input.universe ?? 1000, 100), 3000);
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);

    const highCol = basis === "all" ? "High.All" : "price_52_week_high";
    const lowCol = basis === "all" ? "Low.All" : "price_52_week_low";
    const refCol = direction === "high" ? highCol : lowCol;
    const columns = ["name", "close", "change", refCol, "volume", "relative_volume_10d_calc", "market_cap_basic"];

    const filter: Filter[] = [{ left: "is_primary", operation: "equal", right: true }];
    const resp = await this.scanMarket(market, filter, columns, "market_cap_basic", "desc", universe);

    const rows = resp.data.map((item) => {
      const o = rowToObject(item.s, columns, item.d);
      const close = num(o.close);
      const ref = num(o[refCol]);
      let distance_pct: number | null = null;
      if (close !== null && ref !== null && ref !== 0) {
        distance_pct = direction === "high"
          ? round(((ref - close) / ref) * 100)   // % below the high (0 = at high)
          : round(((close - ref) / ref) * 100);  // % above the low (0 = at low)
      }
      return {
        symbol: o.symbol, close, change: num(o.change),
        [direction === "high" ? "fifty_two_or_all_high" : "fifty_two_or_all_low"]: ref,
        distance_pct,
        relative_volume: num(o.relative_volume_10d_calc),
      };
    })
      .filter((r) => r.distance_pct !== null && r.distance_pct >= 0 && r.distance_pct <= withinPct)
      .sort((a, b) => (a.distance_pct as number) - (b.distance_pct as number))
      .slice(0, limit);

    return { market, direction, basis, within_pct: withinPct, sampled: universe, count: rows.length, rows };
  }

  // ---- dividend_calendar --------------------------------------------------
  async dividendCalendar(input: { symbols?: string[]; market?: string; within_days?: number; }) {
    const upCol = "ex_dividend_date_upcoming";
    const altCol = "dividend_ex_date_upcoming";
    const recentCol = "ex_dividend_date_recent";
    const columns = ["name", upCol, altCol, recentCol, "dividends_yield_current", "continuous_dividend_payout"];

    const toDays = (e: number | null) => e === null ? null : Math.round((e * 1000 - Date.now()) / 86400000);
    const iso = (e: number | null) => e === null ? null : new Date(e * 1000).toISOString().slice(0, 10);

    if (input.symbols?.length) {
      if (input.symbols.length > 100) throw new Error("Maximum 100 symbols allowed");
      const resp = await this.fetchTickers(input.symbols, columns);
      const rows = resp.data.map((item) => {
        const o = rowToObject(item.s, columns, item.d);
        const next = num(o[upCol]) ?? num(o[altCol]);
        return {
          symbol: o.symbol,
          next_ex_date: iso(next),
          days_until: toDays(next),
          last_ex_date: iso(num(o[recentCol])),
          dividend_yield: num(o["dividends_yield_current"]),
          payout_streak_years: num(o["continuous_dividend_payout"]),
        };
      }).sort((a, b) => (a.days_until ?? 1e9) - (b.days_until ?? 1e9));
      return { mode: "symbols", count: rows.length, rows };
    }

    const market = input.market ?? "america";
    const within = Math.min(Math.max(input.within_days ?? 14, 1), 90);
    const now = Math.floor(Date.now() / 1000);
    const until = now + within * 86400;
    const filter: Filter[] = [
      { left: "is_primary", operation: "equal", right: true },
      { left: upCol, operation: "in_range", right: [now, until] },
    ];
    const resp = await this.scanMarket(market, filter, columns, upCol, "asc", 100);
    const rows = resp.data.map((item) => {
      const o = rowToObject(item.s, columns, item.d);
      const next = num(o[upCol]) ?? num(o[altCol]);
      return {
        symbol: o.symbol,
        next_ex_date: iso(next),
        days_until: toDays(next),
        dividend_yield: num(o["dividends_yield_current"]),
        payout_streak_years: num(o["continuous_dividend_payout"]),
      };
    });
    return { mode: "screen", market, within_days: within, count: rows.length, rows };
  }

  // ---- scan_conditions ----------------------------------------------------
  async scanConditions(input: {
    symbols: string[];
    conditions: Array<{ field: string; operator: NumericOperator; value: number; timeframe?: Timeframe }>;
  }) {
    const { symbols, conditions } = input;
    if (!symbols?.length) throw new Error("At least one symbol is required");
    if (symbols.length > 50) throw new Error("Maximum 50 symbols allowed");
    if (!conditions?.length) throw new Error("At least one condition is required");
    if (conditions.length > 12) throw new Error("Maximum 12 conditions allowed");
    for (const c of conditions) {
      if (!(NUMERIC_OPERATORS as readonly string[]).includes(c.operator)) {
        throw new Error(`Unsupported operator '${c.operator}'. Supported: ${NUMERIC_OPERATORS.join(", ")}.`);
      }
      if (c.timeframe && !VALID_TIMEFRAMES.includes(c.timeframe)) {
        throw new Error(`Invalid timeframe '${c.timeframe}'.`);
      }
    }

    const colKey = (c: { field: string; timeframe?: Timeframe }) => suffix(c.field, c.timeframe);
    const cols = Array.from(new Set(conditions.map(colKey)));
    const columns = ["name", ...cols];
    const resp = await this.fetchTickers(symbols, columns);

    const rows = resp.data.map((item) => {
      const o = rowToObject(item.s, columns, item.d);
      const results = conditions.map((c) => {
        const actual = num(o[colKey(c)]);
        const triggered = actual !== null ? compare(actual, c.operator, c.value) : false;
        return { field: c.field, timeframe: c.timeframe ?? "1D", operator: c.operator, threshold: c.value, actual, triggered };
      });
      return {
        symbol: o.symbol,
        all_triggered: results.every((r) => r.triggered),
        any_triggered: results.some((r) => r.triggered),
        results,
      };
    });
    return { count: rows.length, conditions: conditions.length, checked_at: new Date().toISOString(), rows };
  }

  // ---- sector_deep_dive ---------------------------------------------------
  async sectorDeepDive(input: { sector: string; market?: string; sort_by?: string; sort_order?: "asc" | "desc"; min_price?: number; min_avg_volume?: number; limit?: number; }) {
    const market = input.market ?? "america";
    const sortBy = input.sort_by ?? "Perf.1M";
    const sortOrder = input.sort_order ?? "desc";
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
    if (!input.sector) throw new Error("sector is required (e.g. 'Technology Services', 'Finance', 'Electronic Technology')");
    const minPrice = input.min_price ?? 5;
    const minAvgVol = input.min_avg_volume ?? 500000;

    const columns = ["name", "close", "change", "Perf.W", "Perf.1M", "Perf.3M", "RSI", "SMA50", "SMA200", "relative_volume_10d_calc", "market_cap_basic"];
    const filter: Filter[] = [
      { left: "is_primary", operation: "equal", right: true },
      { left: "sector", operation: "equal", right: input.sector },
    ];
    if (minPrice > 0) filter.push({ left: "close", operation: "egreater", right: minPrice });
    if (minAvgVol > 0) filter.push({ left: "average_volume_10d_calc", operation: "egreater", right: minAvgVol });
    const resp = await this.scanMarket(market, filter, columns, sortBy, sortOrder, limit);

    let above50 = 0, counted = 0, changeSum = 0;
    const rows = resp.data.map((item) => {
      const o = rowToObject(item.s, columns, item.d);
      const close = num(o.close), sma50 = num(o.SMA50), change = num(o.change);
      if (change !== null) { counted++; changeSum += change; }
      if (close !== null && sma50 !== null && close > sma50) above50++;
      return {
        symbol: o.symbol, close, change,
        perf_w: num(o["Perf.W"]), perf_1m: num(o["Perf.1M"]), perf_3m: num(o["Perf.3M"]),
        rsi: num(o.RSI), above_sma50: close !== null && sma50 !== null ? close > sma50 : null,
        relative_volume: num(o.relative_volume_10d_calc),
      };
    });
    return {
      sector: input.sector, market, sort_by: sortBy, count: rows.length,
      summary: { avg_change_pct: counted ? round(changeSum / counted) : 0, pct_above_sma50: rows.length ? round((above50 / rows.length) * 100, 1) : 0 },
      rows,
    };
  }

  // ---- market_pulse -------------------------------------------------------
  async marketPulse(input: { symbols?: string[] }) {
    const basket = input.symbols ?? [
      "SP:SPX", "TVC:IXIC", "TVC:DJI", "TVC:RUT",
      "TVC:VIX", "TVC:DXY", "TVC:US10Y", "TVC:GOLD", "NYMEX:CL1!", "CRYPTO:BTCUSD",
    ];
    const columns = ["name", "close", "change", "Perf.W", "Perf.1M", "Perf.YTD", "RSI"];
    const resp = await this.fetchTickers(basket, columns);
    const rows = resp.data.map((item) => {
      const o = rowToObject(item.s, columns, item.d);
      return {
        symbol: o.symbol, name: o.name, close: num(o.close), change: num(o.change),
        perf_w: num(o["Perf.W"]), perf_1m: num(o["Perf.1M"]), perf_ytd: num(o["Perf.YTD"]), rsi: num(o.RSI),
      };
    });
    return { as_of: new Date().toISOString(), count: rows.length, assets: rows };
  }
}
