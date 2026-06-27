/**
 * Analytics tools — thin MCP wrappers around AnalyticsClient.
 */
import { AnalyticsClient, type Timeframe } from "../api/analytics.js";
import type { Cache } from "../utils/cache.js";
import type { RateLimiter } from "../utils/rateLimit.js";

export class AnalyticsTool {
  private api: AnalyticsClient;
  constructor(client: any, cache: Cache, rateLimiter: RateLimiter) {
    this.api = new AnalyticsClient(client, cache, rateLimiter);
  }
  getIndicators(i: { symbols: string[]; indicators?: string[]; timeframe?: Timeframe }) { return this.api.getIndicators(i); }
  checkCondition(i: { symbol: string; field: string; operator: any; value: number; timeframe?: Timeframe }) { return this.api.checkCondition(i); }
  scanWatchlist(i: { symbols: string[]; columns?: string[]; ta_timeframe?: Timeframe }) { return this.api.scanWatchlist(i); }
  marketBreadth(i: { market?: string; universe?: number }) { return this.api.marketBreadth(i); }
  relativeStrength(i: { symbols: string[]; benchmark?: string }) { return this.api.relativeStrength(i); }
  earningsCalendar(i: { symbols?: string[]; market?: string; within_days?: number }) { return this.api.earningsCalendar(i); }
}
