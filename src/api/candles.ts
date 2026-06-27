/**
 * Candlestick API
 *
 * Detects TradingView-native candlestick patterns (Candle.* scanner columns)
 * and gates them by trend context: a bullish reversal only counts as a BUY
 * setup when it prints into weakness (pullback / oversold), and a bearish
 * reversal only as a SELL setup when it prints into strength. Reuses the
 * scanner client — no new dependencies.
 *
 * Powers: candle_patterns, scan_reversals.
 *
 * Not covered (scanner has no column): piercing line, dark cloud cover,
 * rising/falling three methods — those need raw OHLC bars from a data source.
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

type Dir = "bullish" | "bearish" | "neutral";
type Kind = "reversal" | "continuation" | "indecision";
interface PatternMeta { col: string; label: string; dir: Dir; kind: Kind; reliability: number; }

// Catalog of TradingView-native candlestick columns (verified against the live scanner).
const PATTERNS: Record<string, PatternMeta> = {
  // bullish reversals
  hammer: { col: "Candle.Hammer", label: "Hammer", dir: "bullish", kind: "reversal", reliability: 0.6 },
  inverted_hammer: { col: "Candle.InvertedHammer", label: "Inverted Hammer", dir: "bullish", kind: "reversal", reliability: 0.55 },
  bullish_engulfing: { col: "Candle.Engulfing.Bullish", label: "Bullish Engulfing", dir: "bullish", kind: "reversal", reliability: 0.8 },
  morning_star: { col: "Candle.MorningStar", label: "Morning Star", dir: "bullish", kind: "reversal", reliability: 0.85 },
  three_white_soldiers: { col: "Candle.3WhiteSoldiers", label: "Three White Soldiers", dir: "bullish", kind: "reversal", reliability: 0.85 },
  bullish_harami: { col: "Candle.Harami.Bullish", label: "Bullish Harami", dir: "bullish", kind: "reversal", reliability: 0.5 },
  bullish_harami_cross: { col: "Candle.HaramiCross.Bullish", label: "Bullish Harami Cross", dir: "bullish", kind: "reversal", reliability: 0.55 },
  bullish_abandoned_baby: { col: "Candle.AbandonedBaby.Bullish", label: "Bullish Abandoned Baby", dir: "bullish", kind: "reversal", reliability: 0.9 },
  bullish_kicking: { col: "Candle.Kicking.Bullish", label: "Bullish Kicking", dir: "bullish", kind: "reversal", reliability: 0.8 },
  dragonfly_doji: { col: "Candle.Doji.Dragonfly", label: "Dragonfly Doji", dir: "bullish", kind: "reversal", reliability: 0.5 },
  bullish_tristar: { col: "Candle.TriStar.Bullish", label: "Bullish Tri-Star", dir: "bullish", kind: "reversal", reliability: 0.6 },
  long_lower_shadow: { col: "Candle.LongShadow.Lower", label: "Long Lower Shadow", dir: "bullish", kind: "reversal", reliability: 0.4 },
  white_marubozu: { col: "Candle.Marubozu.White", label: "White Marubozu", dir: "bullish", kind: "continuation", reliability: 0.5 },
  // bearish reversals
  hanging_man: { col: "Candle.HangingMan", label: "Hanging Man", dir: "bearish", kind: "reversal", reliability: 0.6 },
  shooting_star: { col: "Candle.ShootingStar", label: "Shooting Star", dir: "bearish", kind: "reversal", reliability: 0.65 },
  bearish_engulfing: { col: "Candle.Engulfing.Bearish", label: "Bearish Engulfing", dir: "bearish", kind: "reversal", reliability: 0.8 },
  evening_star: { col: "Candle.EveningStar", label: "Evening Star", dir: "bearish", kind: "reversal", reliability: 0.85 },
  three_black_crows: { col: "Candle.3BlackCrows", label: "Three Black Crows", dir: "bearish", kind: "reversal", reliability: 0.85 },
  bearish_harami: { col: "Candle.Harami.Bearish", label: "Bearish Harami", dir: "bearish", kind: "reversal", reliability: 0.5 },
  bearish_harami_cross: { col: "Candle.HaramiCross.Bearish", label: "Bearish Harami Cross", dir: "bearish", kind: "reversal", reliability: 0.55 },
  bearish_abandoned_baby: { col: "Candle.AbandonedBaby.Bearish", label: "Bearish Abandoned Baby", dir: "bearish", kind: "reversal", reliability: 0.9 },
  bearish_kicking: { col: "Candle.Kicking.Bearish", label: "Bearish Kicking", dir: "bearish", kind: "reversal", reliability: 0.8 },
  gravestone_doji: { col: "Candle.Doji.Gravestone", label: "Gravestone Doji", dir: "bearish", kind: "reversal", reliability: 0.5 },
  bearish_tristar: { col: "Candle.TriStar.Bearish", label: "Bearish Tri-Star", dir: "bearish", kind: "reversal", reliability: 0.6 },
  long_upper_shadow: { col: "Candle.LongShadow.Upper", label: "Long Upper Shadow", dir: "bearish", kind: "reversal", reliability: 0.4 },
  black_marubozu: { col: "Candle.Marubozu.Black", label: "Black Marubozu", dir: "bearish", kind: "continuation", reliability: 0.5 },
  // indecision
  doji: { col: "Candle.Doji", label: "Doji", dir: "neutral", kind: "indecision", reliability: 0.3 },
  spinning_top_white: { col: "Candle.SpinningTop.White", label: "Spinning Top (White)", dir: "neutral", kind: "indecision", reliability: 0.3 },
  spinning_top_black: { col: "Candle.SpinningTop.Black", label: "Spinning Top (Black)", dir: "neutral", kind: "indecision", reliability: 0.3 },
};

const PATTERN_KEYS = Object.keys(PATTERNS);
const BULLISH_REVERSALS = PATTERN_KEYS.filter((k) => PATTERNS[k].dir === "bullish" && PATTERNS[k].kind === "reversal");
const BEARISH_REVERSALS = PATTERN_KEYS.filter((k) => PATTERNS[k].dir === "bearish" && PATTERNS[k].kind === "reversal");

const CONTEXT_COLS = ["close", "change", "RSI", "SMA20", "SMA50"];

function num(v: any): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}
function suffix(field: string, tf: Timeframe): string {
  return tf === "1D" ? field : `${field}|${tf}`;
}
function clamp(n: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, n)); }
function round(n: number, p = 1): number { const f = Math.pow(10, p); return Math.round(n * f) / f; }

interface Context {
  close: number | null; change: number | null; rsi: number | null;
  sma20: number | null; sma50: number | null;
  below_sma20: boolean; below_sma50: boolean;
  above_sma20: boolean; above_sma50: boolean;
  oversold: boolean; overbought: boolean; trend: string;
}

function buildContext(o: Record<string, any>, tf: Timeframe): Context {
  const close = num(o[suffix("close", tf)]);
  const change = num(o[suffix("change", tf)]);
  const rsi = num(o[suffix("RSI", tf)]);
  const sma20 = num(o[suffix("SMA20", tf)]);
  const sma50 = num(o[suffix("SMA50", tf)]);
  const below_sma20 = close !== null && sma20 !== null && close < sma20;
  const below_sma50 = close !== null && sma50 !== null && close < sma50;
  const above_sma20 = close !== null && sma20 !== null && close > sma20;
  const above_sma50 = close !== null && sma50 !== null && close > sma50;
  const oversold = rsi !== null && rsi < 45;
  const overbought = rsi !== null && rsi > 55;
  let trend = "mixed";
  if (above_sma20 && above_sma50) trend = "uptrend";
  else if (below_sma20 && below_sma50) trend = "downtrend";
  else if (below_sma20) trend = "pullback";
  return { close, change, rsi, sma20, sma50, below_sma20, below_sma50, above_sma20, above_sma50, oversold, overbought, trend };
}

/**
 * Strength 0-100 for an actionable reversal: pattern reliability scaled by how
 * favourable the context is, and whether the current bar is already confirming.
 */
function strengthFor(meta: PatternMeta, ctx: Context, direction: "bullish" | "bearish"): number {
  let s = meta.reliability * 60; // base 0-54

  if (direction === "bullish") {
    if (ctx.below_sma50) s += 12; else if (ctx.below_sma20) s += 7;
    if (ctx.rsi !== null) {
      if (ctx.rsi < 25) s += 18; else if (ctx.rsi < 35) s += 12; else if (ctx.rsi < 45) s += 6;
    }
    if (ctx.change !== null) s += ctx.change > 0 ? 10 : -6; // early follow-through vs none
  } else {
    if (ctx.above_sma50) s += 12; else if (ctx.above_sma20) s += 7;
    if (ctx.rsi !== null) {
      if (ctx.rsi > 75) s += 18; else if (ctx.rsi > 65) s += 12; else if (ctx.rsi > 55) s += 6;
    }
    if (ctx.change !== null) s += ctx.change < 0 ? 10 : -6;
  }
  return round(clamp(s, 0, 100), 0);
}

export class CandleClient {
  constructor(
    private client: TradingViewClient,
    private rateLimiter: RateLimiter
  ) {}

  private async fetchTickers(symbols: string[], columns: string[]) {
    const request: ScreenerRequest = {
      filter: [], columns,
      sort: { sortBy: "name", sortOrder: "asc" },
      range: [0, symbols.length], options: { lang: "en" },
      symbols: { query: { types: [] }, tickers: symbols },
    };
    await this.rateLimiter.acquire();
    return this.client.scanStocks(request);
  }

  private classifyRow(o: Record<string, any>, tf: Timeframe, keys: string[]) {
    const ctx = buildContext(o, tf);
    const fired = [] as Array<any>;
    for (const key of keys) {
      const meta = PATTERNS[key];
      const v = num(o[suffix(meta.col, tf)]);
      if (v !== 1) continue;

      let setup: "buy" | "sell" | null = null;
      let strength: number | null = null;
      let confirmation: string | null = null;

      if (meta.kind === "reversal" && meta.dir === "bullish") {
        if (ctx.below_sma20 || ctx.oversold) {
          setup = "buy";
          strength = strengthFor(meta, ctx, "bullish");
          confirmation = ctx.change !== null && ctx.change > 0 ? "early (bar already green)" : "pending (needs next bar up)";
        }
      } else if (meta.kind === "reversal" && meta.dir === "bearish") {
        if (ctx.above_sma20 || ctx.overbought) {
          setup = "sell";
          strength = strengthFor(meta, ctx, "bearish");
          confirmation = ctx.change !== null && ctx.change < 0 ? "early (bar already red)" : "pending (needs next bar down)";
        }
      }

      fired.push({
        pattern: key, label: meta.label, direction: meta.dir, kind: meta.kind,
        reliability: meta.reliability, setup, strength, confirmation,
      });
    }
    fired.sort((a, b) => (b.strength ?? -1) - (a.strength ?? -1));
    return { ctx, fired };
  }

  // ---- candle_patterns ----------------------------------------------------
  async candlePatterns(input: { symbols: string[]; timeframe?: Timeframe; include?: "all" | "bullish" | "bearish" | "reversal"; }) {
    const { symbols } = input;
    const tf = input.timeframe ?? "1D";
    const include = input.include ?? "all";
    if (!symbols?.length) throw new Error("At least one symbol is required");
    if (symbols.length > 50) throw new Error("Maximum 50 symbols allowed");
    if (!VALID_TIMEFRAMES.includes(tf)) throw new Error(`Invalid timeframe '${tf}'.`);

    const keys = PATTERN_KEYS.filter((k) => {
      const m = PATTERNS[k];
      if (include === "all") return true;
      if (include === "reversal") return m.kind === "reversal";
      return m.dir === include;
    });

    const columns = ["name", ...CONTEXT_COLS.map((c) => suffix(c, tf)), ...keys.map((k) => suffix(PATTERNS[k].col, tf))];
    const resp = await this.fetchTickers(symbols, columns);

    const rows = resp.data.map((item) => {
      const o: Record<string, any> = {};
      columns.forEach((c, i) => { o[c] = item.d[i]; });
      const { ctx, fired } = this.classifyRow(o, tf, keys);
      return {
        symbol: item.s,
        context: { trend: ctx.trend, rsi: ctx.rsi !== null ? round(ctx.rsi, 1) : null, close: ctx.close, change: ctx.change, below_sma20: ctx.below_sma20, below_sma50: ctx.below_sma50 },
        patterns: fired,
      };
    });
    return { timeframe: tf, include, count: rows.length, rows };
  }

  // ---- scan_reversals -----------------------------------------------------
  async scanReversals(input: { direction?: "bullish" | "bearish"; timeframe?: Timeframe; symbols?: string[]; market?: string; universe?: number; min_strength?: number; min_price?: number; min_avg_volume?: number; limit?: number; }) {
    const direction = input.direction ?? "bullish";
    const tf = input.timeframe ?? "1D";
    const minStrength = input.min_strength ?? 0;
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
    if (!VALID_TIMEFRAMES.includes(tf)) throw new Error(`Invalid timeframe '${tf}'.`);

    const keys = direction === "bullish" ? BULLISH_REVERSALS : BEARISH_REVERSALS;
    const candleCols = keys.map((k) => suffix(PATTERNS[k].col, tf));
    const ctxCols = CONTEXT_COLS.map((c) => suffix(c, tf));

    let data: Array<{ s: string; d: (number | string | null)[] }>;
    let columns: string[];

    if (input.symbols?.length) {
      if (input.symbols.length > 100) throw new Error("Maximum 100 symbols allowed");
      columns = ["name", ...ctxCols, ...candleCols];
      const resp = await this.fetchTickers(input.symbols, columns);
      data = resp.data;
    } else {
      // Market mode: narrow to pullbacks (bullish) or rallies (bearish), then check candles.
      const market = input.market ?? "america";
      const universe = Math.min(Math.max(input.universe ?? 800, 100), 3000);
      columns = ["name", ...ctxCols, ...candleCols];
      const filter: Filter[] = [{ left: "is_primary", operation: "equal", right: true }];
      if (direction === "bullish") {
        filter.push({ left: suffix("RSI", tf), operation: "less", right: 50 });
        filter.push({ left: suffix("close", tf), operation: "less", right: suffix("SMA20", tf) });
      } else {
        filter.push({ left: suffix("RSI", tf), operation: "greater", right: 50 });
        filter.push({ left: suffix("close", tf), operation: "greater", right: suffix("SMA20", tf) });
      }
      const minPrice = input.min_price ?? 5;
      const minAvgVol = input.min_avg_volume ?? 500000;
      if (minPrice > 0) filter.push({ left: "close", operation: "egreater", right: minPrice });
      if (minAvgVol > 0) filter.push({ left: "average_volume_10d_calc", operation: "egreater", right: minAvgVol });
      const request: ScreenerRequest = {
        filter, columns,
        sort: { sortBy: "relative_volume_10d_calc", sortOrder: "desc" },
        range: [0, universe], options: { lang: "en" },
        symbols: { query: { types: [] }, tickers: [] }, markets: [market],
      };
      await this.rateLimiter.acquire();
      const resp = await this.client.scanStocks(request);
      data = resp.data;
    }

    const setups: Array<any> = [];
    for (const item of data) {
      const o: Record<string, any> = {};
      columns.forEach((c, i) => { o[c] = item.d[i]; });
      const { ctx, fired } = this.classifyRow(o, tf, keys);
      const actionable = fired.filter((f) => f.setup !== null && (f.strength ?? 0) >= minStrength);
      if (!actionable.length) continue;
      const best = actionable[0];
      setups.push({
        symbol: item.s,
        setup: best.setup,
        top_pattern: best.label,
        strength: best.strength,
        confirmation: best.confirmation,
        trend: ctx.trend,
        rsi: ctx.rsi !== null ? round(ctx.rsi, 1) : null,
        change: ctx.change,
        all_patterns: actionable.map((f) => f.label),
      });
    }
    setups.sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0));
    return {
      direction, timeframe: tf,
      mode: input.symbols?.length ? "symbols" : "market",
      count: setups.length,
      results: setups.slice(0, limit),
    };
  }
}
