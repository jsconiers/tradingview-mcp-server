/**
 * Candlestick tools — thin MCP wrappers around CandleClient.
 */
import { CandleClient, type Timeframe } from "../api/candles.js";
import type { RateLimiter } from "../utils/rateLimit.js";

export class CandleTool {
  private api: CandleClient;
  constructor(client: any, rateLimiter: RateLimiter) {
    this.api = new CandleClient(client, rateLimiter);
  }
  candlePatterns(i: { symbols: string[]; timeframe?: Timeframe; include?: "all" | "bullish" | "bearish" | "reversal" }) { return this.api.candlePatterns(i); }
  scanReversals(i: { direction?: "bullish" | "bearish"; timeframe?: Timeframe; symbols?: string[]; market?: string; universe?: number; min_strength?: number; min_price?: number; min_avg_volume?: number; limit?: number }) { return this.api.scanReversals(i); }
}
