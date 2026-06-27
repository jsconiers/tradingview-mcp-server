/**
 * PCS entry confirmation (ASD 0DTE put-credit-spread strategy, Step 2)
 *
 * Evaluates the two intraday technical conditions on SPX:
 *   (a) trend:    price above the daily 2-period SMA  ==  SPX up on the day
 *                 (algebraic identity: close > SMA(close,2)  <=>  close > prior close)
 *   (b) momentum: fast EMA above slow EMA on the intraday timeframe
 *                 (default EMA20 > EMA40 on the 1-minute)
 *
 * Both readings come from one scan via mixed |tf column suffixes.
 * Does NOT evaluate ASD (Step 1, manual) or the credit floor (Step 3, options chain).
 */

import type { TradingViewClient } from "./client.js";
import type { ScreenerRequest } from "./types.js";
import type { RateLimiter } from "../utils/rateLimit.js";

function num(v: any): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}

const SPX_FALLBACKS = ["CBOE:SPX", "SPCFD:SPX"];

/** Map common S&P 500 index aliases to a scanner-resolvable symbol. TradingView's
 * scanner returns no rows for "SP:SPX" or a bare "SPX"; the index resolves at CBOE:SPX. */
function normalizeSpxSymbol(sym?: string): string {
  if (!sym) return "CBOE:SPX";
  const s = sym.trim().toUpperCase();
  if (s === "SP:SPX" || s === "SPX" || s === "$SPX" || s === "INDEX:SPX" || s === "TVC:SPX") {
    return "CBOE:SPX";
  }
  return sym;
}

export class PcsClient {
  constructor(
    private client: TradingViewClient,
    private rateLimiter: RateLimiter
  ) {}

  async confirm(input: { symbol?: string; fast_ema?: number; slow_ema?: number; ema_timeframe?: string; }) {
    const symbol = normalizeSpxSymbol(input.symbol);
    const fast = input.fast_ema ?? 20;
    const slow = input.slow_ema ?? 40;
    const tf = input.ema_timeframe ?? "1";
    const tfSuffix = tf === "1D" ? "" : `|${tf}`;
    const fastCol = `EMA${fast}${tfSuffix}`;
    const slowCol = `EMA${slow}${tfSuffix}`;

    const columns = ["name", "close", "change", fastCol, slowCol];
    const buildRequest = (ticker: string): ScreenerRequest => ({
      filter: [],
      columns,
      sort: { sortBy: "name", sortOrder: "asc" },
      range: [0, 1],
      options: { lang: "en" },
      symbols: { query: { types: [] }, tickers: [ticker] },
    });

    // Try the resolved symbol, then near-identical fallbacks (CBOE:SPX -> SPCFD:SPX).
    const candidates = [symbol, ...SPX_FALLBACKS.filter((s) => s !== symbol)];
    let row: any = undefined;
    let usedSymbol = symbol;
    for (const ticker of candidates) {
      await this.rateLimiter.acquire();
      const resp = await this.client.scanStocks(buildRequest(ticker));
      if (resp.data && resp.data[0]) { row = resp.data[0]; usedSymbol = ticker; break; }
    }
    if (!row) {
      throw new Error(
        `No data returned for ${symbol} (tried ${candidates.join(", ")}). ` +
        `Use a scanner-resolvable index symbol such as CBOE:SPX.`
      );
    }

    const o: Record<string, any> = {};
    columns.forEach((c, i) => { o[c] = row.d[i]; });

    const price = num(o.close);
    const dailyChange = num(o.change);
    const fastVal = num(o[fastCol]);
    const slowVal = num(o[slowCol]);

    const trendUp = dailyChange !== null && dailyChange > 0;
    const momentumUp = fastVal !== null && slowVal !== null && fastVal > slowVal;
    const go = trendUp && momentumUp;

    const fmt = (n: number | null) => n === null ? "n/a" : n.toFixed(2);
    const reasons = [
      trendUp
        ? `trend OK: SPX +${fmt(dailyChange)}% on the day (price above daily 2SMA)`
        : `trend FAIL: SPX ${fmt(dailyChange)}% on the day (not above daily 2SMA)`,
      momentumUp
        ? `momentum OK: EMA${fast} (${fmt(fastVal)}) > EMA${slow} (${fmt(slowVal)}) on ${tf}m`
        : `momentum FAIL: EMA${fast} (${fmt(fastVal)}) <= EMA${slow} (${fmt(slowVal)}) on ${tf}m`,
    ];

    return {
      symbol: usedSymbol,
      as_of: new Date().toISOString(),
      price,
      daily_change_pct: dailyChange,
      trend_up: trendUp,
      ema_timeframe: tf,
      fast_ema: fast,
      fast_ema_value: fastVal,
      slow_ema: slow,
      slow_ema_value: slowVal,
      momentum_up: momentumUp,
      verdict: go ? "GO" : "SKIP",
      reasons,
      note: "Step-2 technical confirmation only. Gate this on a positive-ASD day (Step 1, manual), and confirm the ATM 5-wide 0DTE credit is >= $1.80 on the live SPX chain (Step 3) before entering.",
    };
  }
}
